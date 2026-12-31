import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test, type TestContext } from 'node:test';
import { type Behaviour, fakeClaude, quietDay, shopDay, SUPPORT } from './fake-claude.mts';
import { answer, fakeSlack, SCOPES } from './fake-slack.mts';
import { type Browser, chrome, cleanUp, focused, type Page, questions, startBrowser, startPages, until, workstream } from './page-harness.mts';

const WORKS = /^Works, as robin in Lantern and Fern\. This is the key that was in 1Password on [A-Z][a-z]+ \d+(,| at) \d+:\d\d [AP]M\. If you changed it since, turn Slack off in every repository and on again/;
const NOTHING = /[Nn]othing waits/;
const text = (page: Page) => page.eval(() => (document.querySelector('.inbox') as HTMLElement).innerText);
const button = (page: Page) => page.texts('.top button');
const rows = (page: Page, below = '.inbox > ul') => page.texts(`${below} li .facts strong`);

describe('the Slack page', { concurrency: 4, skip: !chrome && !process.env.CI && 'no Chrome' }, () => {
  let browser: Browser;
  before(async () => { browser = await startBrowser(); });
  after(() => browser?.stop());

  /** A server with a brief and a grill of the shop, a brief of the atlas, and a fake `claude`. Slack is on for the shop. */
  async function setUp(t: TestContext, behaviour: Behaviour = shopDay(), { on = true } = {}) {
    const bin = realpathSync(mkdtempSync(join(tmpdir(), 'slack-page-')));
    cleanUp(t, async () => rmSync(bin, { recursive: true, force: true }));
    const claude = fakeClaude(bin, behaviour);
    const slackApp = await fakeSlack(t, bin);
    const pages = await startPages(t, { ...slackApp.env, AGENT_PAGES_CLAUDE: claude.program });
    const brief = await pages.brief('desk', workstream('a'));
    await pages.round('grill', questions('a'));
    const atlasBrief = await pages.briefIn('/projects/atlas', 'atlas-desk', workstream('b'));
    const [shop, atlas] = [brief, atlasBrief].map((url) => url.replace(/ea\/[^/]+\/$/, ''));
    const root = shop.replace(/t\/[^/]+\/$/, '');
    const choose = (base: string, on: boolean) =>
      fetch(`${base}slack/api/on`, { method: 'POST', headers: { origin: new URL(root).origin }, body: JSON.stringify({ on }) });
    if (on) await choose(shop, true);
    const open = (options = {}, base = shop) => browser.page(t, `${base}slack/`, options);
    return { pages, claude, slackApp, brief, atlasBrief, root, shop, atlas, choose, open };
  }
  const openSettings = (t: TestContext, base: string, options = {}) => browser.page(t, `${base}settings`, { ...options, waitForEventSource: false, before: () => {
    // The harness waits for the content of a page with a stream, which this one is not.
    addEventListener('DOMContentLoaded', () => document.querySelector('main')!.append(Object.assign(document.createElement('i'), { className: 'inbox' })));
  } });
  /** Presses the button and waits until the page has what came of it. */
  async function check(page: Page, name = 'Check now') {
    await page.click('.top button', name);
    await until(async () => /Looking in Slack/.test(await text(page)), false);
    await until(async () => /Not looked yet/.test(await text(page)), false);
  }

  test('the switch in the settings of a tenant brings the tab to its open brief, and off takes it and the list away', async (t) => {
    const { brief, atlasBrief, shop, open, claude } = await setUp(t, shopDay(), { on: false });
    const other = await browser.page(t, atlasBrief);
    const desk = await browser.page(t, brief);
    const slack = await open();
    await until(() => slack.texts('.inbox .none'), ['Slack is off. Turn it on in Settings.']);
    await until(() => slack.texts('#pages a'), ['Briefs', 'Grills 1', 'Later']);
    assert.deepEqual(await slack.texts('#pages [aria-current]'), [], 'no other page counts as this one');
    const settings = await openSettings(t, shop);
    await until(() => settings.texts('#repository-name'), [': shop']);
    await settings.until(() => document.querySelector('#slack')!.getAttribute('aria-disabled'), 'false');
    const refused = settings.fault('api/on', 500);
    await settings.click('#slack');
    await refused.hit();
    await until(() => settings.texts('#slack-problem'), ['Not saved: refused.']);
    await settings.until(() => (document.querySelector('#slack') as HTMLInputElement).checked, false);
    await settings.until(() => document.querySelector('#slack')!.getAttribute('aria-disabled'), 'false');
    await settings.click('#slack');
    await until(() => desk.texts('#pages a'), ['Briefs', 'Slack', 'Grills 1', 'Later']);
    await until(() => slack.texts('#pages [aria-current]'), ['Slack']);
    await check(slack);
    assert.deepEqual(await other.texts('#pages a'), ['Briefs', 'Grills', 'Later'], 'the other tenant has no tab');
    assert.equal((await rows(slack)).length, 3);
    await settings.click('#slack');
    await until(() => slack.texts('.inbox .none'), ['Slack is off. Turn it on in Settings.']);
    await until(() => desk.texts('#pages a'), ['Briefs', 'Grills 1', 'Later']);
    assert.deepEqual(await rows(slack), []);
    assert.equal(claude.starts().length, 1);
  });

  test('a press in one tenant brings the list to the other that has Slack on, which keeps it when the first turns it off', async (t) => {
    const { claude, shop, atlas, choose, open } = await setUp(t);
    await choose(atlas, true);
    const [page, other] = [await open(), await open({}, atlas)];
    for (const tab of [page, other]) await until(async () => /Not looked yet/.test(await text(tab)), true);
    await other.until(() => document.querySelector<HTMLAnchorElement>('#pages [aria-current]')?.pathname === location.pathname, true);
    await check(page);
    for (const tab of [page, other]) await until(() => tab.texts('.inbox h2'), ['Waiting on you (3)']);
    await choose(shop, false);
    await until(() => page.texts('.inbox .none'), ['Slack is off. Turn it on in Settings.']);
    assert.equal((await rows(other)).length, 3);
    await page.click('.inbox .none a');
    await page.until(() => document.querySelector('#repository-name')?.textContent, ': shop');
    assert.equal(claude.starts().length, 1);
  });

  test('an open tab loses the list when the brief of its tenant is moved away, which tells it nothing', async (t) => {
    const { pages, atlas, choose, open } = await setUp(t, shopDay(), { on: false });
    await choose(atlas, true);
    const page = await open({}, atlas);
    await until(async () => /Not looked yet/.test(await text(page)), true);
    await check(page);
    assert.equal((await rows(page)).length, 3);
    // The tab asks once more by itself, 10 seconds after the look began.
    await page.until(() => document.querySelector('.top button')!.getAttribute('aria-disabled'), 'false');
    renameSync(pages.folder('atlas-desk'), pages.folder('moved-desk'));
    await until(() => page.texts('.inbox .none'), ['Slack is off. Turn it on in Settings.']);
    assert.deepEqual(await rows(page), []);
  });

  test('each setting stands in the group of what it changes, and only the heading of the group says how far that reaches', async (t) => {
    const { shop } = await setUp(t);
    const page = await openSettings(t, shop);
    await until(() => page.texts('#slack-app button'), ['Check the key']);
    await page.until(() => document.querySelector('#linear-on')?.getAttribute('aria-disabled'), 'false');
    const groups = () => page.eval(() => [...document.querySelectorAll('main > section')].map((group) => {
      const heading = document.getElementById(group.getAttribute('aria-labelledby')!)!;
      return [heading.textContent, [...group.querySelectorAll('h3')].map((e) => e.textContent), [...group.querySelectorAll('input, button')].map((e) => e.id || (e as HTMLInputElement).name || e.textContent)];
    }));
    assert.deepEqual(await groups(), [
      ['This repository: shop on every device', ['Slack', 'Tickets'], ['slack', 'linear-on', 'tickets-local', 'linear-off']],
      ['All repositories on every device', ['Old EA sessions', 'Your Slack app'], ['close-old', 'Check the key']],
      ['This browser for all repositories, at this address', ['Theme', 'Notifications'], ['scheme', 'scheme', 'scheme', 'notifications']],
    ]);
    assert.deepEqual((await page.texts('main p')).filter((text) => /every device|for (all|this) repositor/i.test(text)), []);
    assert.deepEqual(await page.eval(() => [...new Set([...document.querySelectorAll('main :is(input, button)')].map((e) =>
      document.getElementById(e.closest('[role=group], [role=radiogroup]')?.getAttribute('aria-labelledby') ?? '')?.textContent))]),
    ['Slack', 'Tickets', 'Old EA sessions', 'Your Slack app', 'Theme', 'Notifications']);
    const levels = await page.eval(() => [...document.querySelectorAll('h1, h2, h3, h4')].map((e) => Number(e.tagName[1])));
    assert.deepEqual(levels, [1, 2, 3, 3, 2, 3, 3, 2, 3, 3]);
  });

  test('a late answer about Slack moves no place for tickets that can be pressed, and a press before the answers does nothing', async (t) => {
    const { shop } = await setUp(t);
    const page = await openSettings(t, shop, { width: 390, touch: true });
    await page.until(() => document.querySelector<HTMLInputElement>('#slack')!.checked, true);
    const [slack, app, tickets] = ['api/on', 'api/app', 'api/linear'].map((path) => page.fault(path, 'hold'));
    await page.eval(() => location.reload());
    await Promise.all([slack.hit(), tickets.hit()]);
    const places = () => page.eval(() => [...document.querySelectorAll<HTMLInputElement>('input[name=tickets]')].map((e) => ({
      top: e.getBoundingClientRect().top + scrollY, isPicked: e.checked, isOff: e.getAttribute('aria-disabled') === 'true',
    })));
    const press = async () => {
      await page.click('#tickets-local');
      return (await places()).map(({ isPicked, isOff }) => [isPicked, isOff]);
    };
    const untouched = [[false, true], [false, true], [false, true]];
    assert.deepEqual(await press(), untouched);

    tickets.end();
    await until(() => page.texts('#repository-name'), [': shop']);
    const early = await places();
    slack.end();
    await app.hit();
    await page.until(() => document.querySelector('#linear-off')!.getAttribute('aria-disabled'), 'false');
    const pressable = await places();
    app.end();
    await until(() => page.texts('#slack-app button'), ['Check the key']);
    const tops = (all: typeof early) => all.filter(({ isOff }) => !isOff).map(({ top }) => top);
    const last = tops(await places());
    assert.deepEqual([tops(early), tops(pressable)], [[], last]);
    assert.deepEqual(pressable.map(({ isPicked }) => isPicked), [false, false, true]);
  });

  test('turning Slack on leads to the check of the key, and Back still leaves the settings', async (t) => {
    const { brief, shop } = await setUp(t, shopDay(), { on: false });
    const page = await browser.page(t, brief, { width: 390, touch: true });
    await page.click('#header-icons a[aria-label=Settings]');
    await page.until(() => document.querySelector('#slack')?.getAttribute('aria-disabled'), 'false');
    assert.deepEqual(await page.texts('#slack-app-link, #slack-app *'), []);
    const saving = page.fault('api/on', 'hold');
    await page.click('#slack');
    await saving.hit();
    assert.equal((await page.texts('#slack-app-link')).length, 1, 'the press itself moves what is below, not the answer');
    saving.end();
    await until(() => page.texts('#slack-app button'), ['Check the key']);
    await page.click('#slack-app-link a');
    await page.until(focused, 'slack-app-heading');
    assert.equal(await page.eval(() => {
      const { top, bottom } = document.querySelector('#slack-app-heading')!.getBoundingClientRect();
      return top >= 0 && bottom <= innerHeight;
    }), true);
    await page.click('#back');
    await page.until(() => location.pathname, new URL(brief).pathname);
    assert.ok(brief.startsWith(shop));
  });

  test('the groups fit a narrow phone with a long name of a repository and text of double size', async (t) => {
    const { pages } = await setUp(t);
    const url = await pages.briefIn('/projects/lantern-and-fern-storefront-with-a-very-long-name', 'long-desk', workstream('c'));
    const page = await openSettings(t, url.replace(/ea\/[^/]+\/$/, ''), { width: 320, touch: true });
    await page.until(() => document.querySelector('#repository-name')?.textContent, ': lantern-and-fern-storefront-with-a-very-long-name');
    const isCut = () => page.eval(() => [document.documentElement, ...document.querySelectorAll('main *')].filter((e) => e.getBoundingClientRect().right > innerWidth || e.scrollWidth > innerWidth).map((e) => e.outerHTML));
    assert.deepEqual(await isCut(), []);
    await page.eval(() => {
      for (const size of ['--fs', '--fs-note', '--fs-title', '--small']) {
        const { style } = document.documentElement;
        style.setProperty(size, `${2 * parseFloat(getComputedStyle(document.documentElement).getPropertyValue(size))}px`);
      }
    });
    assert.deepEqual(await isCut(), []);
  });

  test('the settings say when the switch cannot be read, and fit a narrow phone', async (t) => {
    const { shop } = await setUp(t);
    const page = await openSettings(t, shop, { width: 320, touch: true });
    await page.until(() => document.querySelector<HTMLInputElement>('#slack')!.checked, true);
    assert.equal(await page.eval(() => document.documentElement.scrollWidth), 320);
    const silent = page.fault('api/on', 'lost-request');
    await page.eval(() => location.reload());
    await silent.hit();
    await page.until(() => /^This cannot be set now/.test(document.querySelector('#slack-problem')?.textContent ?? ''), true);
    assert.equal(await page.eval(() => document.querySelector('#slack')!.getAttribute('aria-disabled')), 'true');
    const refused = page.fault('api/linear', 500);
    await page.eval(() => location.reload());
    await refused.hit();
    await until(() => page.texts('#linear .problem p'), ['Tickets cannot be set now: refused.']);
  });

  test('the settings check the key only after a press, wait for it on each device, and say what came of it', async (t) => {
    const { shop, atlas, choose, slackApp } = await setUp(t);
    const page = await openSettings(t, shop, { width: 320, touch: true });
    const status = (tab: Page) => tab.texts('#slack-app [role=status]');
    const press = (tab: Page) => tab.texts('#slack-app button');
    await until(() => press(page), ['Check the key']);
    assert.match((await status(page))[0], /^The pages hold no key now/);
    await page.eval(() => { dispatchEvent(new Event('focus')); });
    await page.idle();
    assert.deepEqual(slackApp.reads(), []);

    slackApp.lock();
    await page.click('#slack-app button');
    await until(async () => /^Checking the key/.test((await status(page))[0]), true);
    assert.deepEqual(await press(page), ['Checking…']);
    await page.click('#slack-app button');
    const other = await openSettings(t, shop);
    await until(async () => /^Checking the key/.test((await status(other))[0]), true);
    // A phone loses its connection while it waits, and goes on by itself.
    const lost = page.fault('api/app', 'lost-request');
    await lost.hit();
    slackApp.unlock();
    for (const tab of [page, other]) await until(async () => WORKS.test((await status(tab))[0]), true);
    assert.equal(slackApp.reads().length, 1);
    assert.equal(await page.eval(() => document.activeElement?.textContent), 'Check again', 'the focus stays on the button');

    slackApp.scopes = SCOPES.filter((name) => name !== 'im:history' && name !== 'usergroups:read');
    await page.click('#slack-app button', 'Check again');
    await until(() => page.texts('#slack-app li'), ['im:history', 'usergroups:read']);
    assert.equal(await page.eval(() => document.documentElement.scrollWidth), 320);
    slackApp.setKey('xoxe.xoxp-1-FAKE');
    await page.click('#slack-app button', 'Check again');
    await until(async () => /^This key runs out/.test((await status(page))[0]), true);
    slackApp.setKey(null);
    await page.click('#slack-app button', 'Check again');
    await until(async () => /^The pages got no key from 1Password\. Store .* as the field SLACK_USER_TOKEN of the item dotfiles in the vault Agents/.test((await status(page))[0]), true);

    const off = await openSettings(t, atlas);
    await off.until(() => document.querySelector('#slack')!.getAttribute('aria-disabled'), 'false');
    assert.deepEqual(await off.texts('#slack-app *'), [], 'nothing to check where Slack is off');
    await choose(atlas, true);
    await page.click('#slack');
    await until(() => page.texts('#slack-app *'), []);
  });

  test('a press that fails says so and can be made again, one whose reply is lost goes on, and a pause of Slack takes the button away until it ends', async (t) => {
    const { shop, slackApp } = await setUp(t);
    const page = await openSettings(t, shop);
    await until(() => page.texts('#slack-app button'), ['Check the key']);
    const refused = page.fault('api/app/check', 500);
    await page.click('#slack-app button');
    await refused.hit();
    await until(() => page.texts('#slack-app [role=status]'), ['This cannot be checked now: refused.']);
    slackApp.lock();
    const unheard = page.fault('api/app/check', 'lost-reply');
    await page.click('#slack-app button');
    await unheard.hit();
    await until(async () => /^Checking the key/.test((await page.texts('#slack-app [role=status]'))[0]), true);
    slackApp.unlock();
    await until(async () => WORKS.test((await page.texts('#slack-app [role=status]'))[0]), true);
    slackApp.fault = answer({ ok: false, error: 'ratelimited' }, { 'retry-after': '3' }, 429);
    await page.click('#slack-app button');
    await until(async () => /^Slack asked for a pause until/.test((await page.texts('#slack-app [role=status]'))[0]), true);
    assert.equal(await page.eval(() => document.querySelector('#slack-app button')!.getAttribute('aria-disabled')), 'true');
    await page.until(() => document.querySelector('#slack-app button')!.getAttribute('aria-disabled'), 'false');
    slackApp.fault = null;
    await page.click('#slack-app button');
    await until(async () => WORKS.test((await page.texts('#slack-app [role=status]'))[0]), true);
  });

  test('the settings say each refusal of Slack in plain words, and name an error only when its name is plain', async (t) => {
    const { shop, slackApp } = await setUp(t);
    const page = await openSettings(t, shop, { width: 320, touch: true });
    await until(() => page.texts('#slack-app button'), ['Check the key']);
    for (const [error, text] of [
      ['not_authed', 'Slack does not take this key.'],
      ['no_permission', 'Your Slack workspace does not let this app in.'],
      ['two_factor_setup_required', 'Slack wants you to set up two-factor authentication for your account first.'],
      ['org_login_required', 'Your Slack workspace is being moved into an organization. Check again when that is done.'],
      ['internal_error', 'Slack has a fault of its own now. Check again later.'],
      ['some_new_error', 'Slack refused with an error that the pages do not know: some_new_error.'],
      ['<b>No</b>', 'Slack refused with an error that the pages do not know.'],
      ['a'.repeat(80), `Slack refused with an error that the pages do not know: ${'a'.repeat(80)}.`],
    ]) {
      slackApp.fault = answer({ ok: false, error });
      await page.click('#slack-app button');
      await until(() => page.texts('#slack-app [role=status]'), [text]);
    }
    assert.equal(await page.eval(() => document.documentElement.scrollWidth), 320);
  });

  test('the settings where no repository is listed say once where Slack and Tickets can be set, and show neither', async (t) => {
    const { root } = await setUp(t);
    for (const key of ['no-tenant', 'gone-123456']) {
      const page = await openSettings(t, `${root}t/${key}/`);
      const only = ['Slack and Tickets can be set only for a repository that has a brief or grill on these pages. Open one from the list of all, then its settings.'];
      await until(() => page.texts('#repository :is(p, h3, label)'), only);
      const late = ['api/on', 'api/linear'].map((path) => page.fault(path, 'hold'));
      await page.eval(() => location.reload());
      await Promise.all(late.map((fault) => fault.hit()));
      assert.deepEqual(await page.texts('#repository :is(p, h3, label)'), only, 'nothing shows first and goes away');
      for (const fault of late) fault.end();
      await page.until(() => document.querySelector('#linear')!.childElementCount, 0);
      assert.deepEqual(await page.texts('#repository :is(p, h3, label)'), only);
      assert.deepEqual(await page.eval(() => [...document.querySelectorAll('[role=switch]')].filter((e) => e.checkVisibility()).map((e) => e.id)), ['close-old', 'notifications']);
      assert.deepEqual((await page.texts('.problem p')).filter(Boolean), []);
    }
  });

  test('"Check now" shows who waits on every open device, with one process', async (t) => {
    const { claude, open } = await setUp(t);
    const [page, phone] = [await open(), await open({ width: 390, touch: true })];
    await until(async () => /Not looked yet/.test(await text(page)), true);
    assert.doesNotMatch(await text(page), NOTHING);
    assert.deepEqual(claude.starts(), [], 'opening the page looks at nothing');
    await check(page);
    for (const device of [page, phone]) {
      await until(() => device.texts('.inbox h2'), ['Waiting on you (3)']);
      assert.deepEqual(await device.texts('.inbox > ul li .facts'), [
        'Tobias Lind #support 40 min ago', 'Ines Okafor Direct message 3 h 0 min ago', 'Mara Quist #shop-frontend 25 h 0 min ago',
      ]);
      assert.deepEqual(await device.texts('summary'), ['Read, not waiting on you (2)']);
    }
    assert.equal((await page.texts('.inbox > ul li p:not(.facts)'))[0], 'Asks whether a guest can get a refund without an account.');
    assert.deepEqual(await page.eval(() => {
      const { host, target, rel } = document.querySelector('.inbox li a') as HTMLAnchorElement;
      return [host, target, rel];
    }), ['lantern-and-fern.slack.com', '_blank', 'noreferrer']);
    assert.equal(claude.starts().length, 1);
    assert.deepEqual(await page.texts('#pages .n'), ['1'], 'only Grills has a number');
  });

  test('the fold names who was read and does not wait, and it stays open and focused through a look', async (t) => {
    const { open } = await setUp(t);
    const page = await open();
    await check(page);
    await page.click('#groups a[href="#calm"]');
    await until(() => page.texts('#calm li .facts'), ['Mara Quist #support 5 h 0 min ago', 'Tobias Lind #shop-frontend 10 h 0 min ago']);
    assert.deepEqual(await page.texts('#calm li p:not(.facts)'), []);
    await page.eval(() => (document.querySelector('#calm li a') as HTMLElement).focus());
    await page.eval(() => { (globalThis as any).kept = document.activeElement; });
    await page.until(() => document.querySelector('.top button')!.getAttribute('aria-disabled'), 'false');
    await page.eval(() => (document.querySelector('.top button') as HTMLElement).click());
    await until(async () => /Looking in Slack/.test(await text(page)), true);
    await until(async () => /Looking in Slack/.test(await text(page)), false);
    assert.deepEqual(await page.eval(() => [document.activeElement === (globalThis as any).kept, (document.querySelector('#calm') as HTMLDetailsElement).open]), [true, true]);
  });

  test('it says that nothing waits only after a whole look, and no more when a later one runs or fails', async (t) => {
    const { claude, open } = await setUp(t, quietDay());
    const page = await open();
    await check(page);
    await until(() => page.texts('.none'), ['Nothing waits on you.']);
    claude.set({ ...quietDay(), hangAt: 'start' });
    await page.until(() => document.querySelector('.top button')!.getAttribute('aria-disabled'), 'false');
    await page.click('.top button');
    await until(async () => /Looking in Slack/.test(await text(page)), true);
    assert.doesNotMatch(await text(page), NOTHING);
    await until(() => claude.starts().length, 2);
    process.kill(claude.starts()[1].pid, 'SIGKILL');
    await until(() => page.texts('.problem strong'), ['Slack could not be read.']);
    assert.doesNotMatch(await text(page), NOTHING);
    assert.match((await page.texts('.none'))[0], /^At .*, nothing waited on you\.$/);
  });

  for (const [title, change, words] of [
    ['a search with more hits', { ...quietDay(), search: { number: 1, does: 'more' } }, 'There can be more: Slack had more than one look takes.'],
    ['a thread that was not read', { messages: [...quietDay().messages, ...shopDay().messages.slice(0, 2)], answers: {} }, 'There can be more: 1 thread was not read.'],
  ] as [string, Partial<Behaviour>, string][]) {
    test(`it never says that nothing waits after ${title}`, async (t) => {
      const { open } = await setUp(t, { ...shopDay(), ...change });
      const page = await open();
      await check(page);
      await until(() => page.texts('.more'), [words]);
      assert.deepEqual(await page.texts('.none'), ['No thread that was read waits on you, but the look did not cover all.']);
      assert.doesNotMatch(await text(page), NOTHING);
    });
  }

  test('it never says that nothing waits while Slack did not show who he is', async (t) => {
    const { open } = await setUp(t, { messages: [], answers: {} });
    const page = await open();
    await check(page);
    await until(() => page.texts('.none'), ['No thread was found that waits on you, but it is not sure that the look was for you.']);
    assert.match((await page.texts('.more'))[0], /^Slack did not show who you are, .* Send a direct message, then check again\.$/);
    assert.doesNotMatch(await text(page), NOTHING);
  });

  test('a screen reader hears the start and the result of a look, and not each new age', async (t) => {
    const { open } = await setUp(t);
    const page = await open();
    await until(async () => /Not looked yet/.test(await text(page)), true);
    await page.eval(() => {
      const heard: string[] = (globalThis as any).heard = [];
      for (const region of document.querySelectorAll('.inbox [role="status"]')) {
        new MutationObserver(() => heard.push(region.textContent!)).observe(region, { childList: true, characterData: true, subtree: true });
      }
    });
    await check(page);
    const heard = () => page.eval(() => (globalThis as any).heard as string[]);
    await until(async () => (await heard()).at(-1)?.replace(/at .*?\. /, 'at TIME. '), 'Looked at TIME. 3 threads were waiting on you.');
    assert.match((await heard())[0], /^Looking in Slack…/);
    const before = (await heard()).length;
    await page.eval(() => {
      const real = Date.now;
      Date.now = () => real() + 5 * 60_000;
      (document.querySelector('#groups a[href="#calm"]') as HTMLElement).click();
    });
    await until(async () => /Looked 5 min ago/.test(await text(page)), true);
    assert.equal((await heard()).length, before);
  });

  test('a failed first look shows no list, and one after a good look keeps the old list with its time', async (t) => {
    const { claude, open } = await setUp(t, { ...shopDay(), slack: ['needs-auth'] });
    const page = await open();
    await check(page);
    await until(() => page.texts('.problem strong'), ['Claude is signed out of Slack.']);
    assert.doesNotMatch(await text(page), NOTHING);
    assert.deepEqual([await rows(page), await button(page)], [[], ['Try again']]);
    claude.set(shopDay());
    await page.until(() => document.querySelector('.top button')!.getAttribute('aria-disabled'), 'false');
    await check(page, 'Try again');
    await until(() => page.texts('.inbox h2'), ['Waiting on you (3)']);
    assert.deepEqual(await page.texts('.problem'), []);
    claude.set({ ...shopDay(), search: { number: 4, does: 'skip' } });
    await page.until(() => document.querySelector('.top button')!.getAttribute('aria-disabled'), 'false');
    await check(page);
    await until(async () => (await page.texts('.inbox h2')).map((heading) => heading.replace(/at .* \(/, 'at TIME (')), ['Waited on you at TIME (3)']);
    assert.match((await page.texts('.problem'))[0], /The searches were not complete\. The list below is old\.$/);
    assert.equal((await rows(page)).length, 3);
  });

  test('a press that the server does not take is told, and a lost answer still brings the list', async (t) => {
    const { open } = await setUp(t);
    const page = await open();
    await until(() => button(page), ['Check now']);
    const refused = page.fault('api/check', 500);
    await page.click('.top button');
    await refused.hit();
    await until(() => page.texts('.problem'), ['Slack was not checked: refused.']);
    const lost = page.fault('api/check', 'lost-reply');
    await page.click('.top button');
    await lost.hit();
    await until(async () => (await rows(page)).length, 3);
    assert.deepEqual(await page.texts('.problem'), []);
  });

  test('text of other people is only text', async (t) => {
    const day = shopDay();
    day.messages[0].from = day.messages[1].from = { id: 'U000TOBIAS', name: '<img src=x onerror=alert(1)>Tobias' };
    day.answers[`${SUPPORT.id}/${day.messages[0].ts}`].line = '<b>Asks</b> for [a refund](x)';
    const { open } = await setUp(t, day);
    const page = await open();
    await check(page);
    await until(async () => (await page.texts('.inbox > ul li p:not(.facts)'))[0], '<b>Asks</b> for [a refund](x)');
    assert.deepEqual(await page.eval(() => document.querySelectorAll('.inbox img, .inbox b').length), 0);
  });

  const FIRST = '.inbox > ul li:first-child';
  /** Picks an option by its words, as the list of a browser does. */
  const pick = (page: Page, name: string, option: string) => page.eval((name, option) => {
    const select = [...document.querySelectorAll('select')].find(({ id }) => id.endsWith(`/${name}`))!;
    select.value = [...select.options].find(({ text }) => text === option)!.value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  }, name, option);
  const picked = (page: Page) => page.eval(() => [...document.querySelectorAll('.composer select')].map((select) => (select as HTMLSelectElement).selectedOptions[0].text));
  const place = (page: Page) => page.eval(() => location.pathname + location.hash);
  const sentOn = (pages: { folder(name: string): string }, desk = 'desk') => {
    const folder = join(pages.folder(desk), 'submissions');
    return existsSync(folder) ? readdirSync(folder).filter((name) => name.endsWith('.json')).length : 0;
  };
  const hasNoWideRow = (page: Page) => page.eval(() => document.documentElement.scrollWidth <= innerWidth);

  test('he links a thread to a card that he has: each side leads to the other, and the card can take it back', async (t) => {
    const { brief, pages, open } = await setUp(t);
    const [page, phone] = [await open(), await open({ width: 320, touch: true })];
    await check(page);
    await phone.click(`${FIRST} button`, 'Start or link');
    await until(() => picked(phone), ['shop', 'New work', 'Plan first']);
    assert.equal(await hasNoWideRow(phone), true);
    await pick(phone, 'card', 'a');
    await until(() => picked(phone), ['shop', 'a', 'Auto']);
    await phone.click('.composer button', 'Link to card');
    await until(() => place(phone), `${new URL(brief).pathname}#a`);
    const { message } = pages.submission('desk').submission;
    assert.deepEqual([message.workstream, message.mode, message.text], ['a', 'auto', 'This Slack thread belongs to this work. Read it and tell me what it changes.']);
    await until(async () => (await phone.texts('.threads li a')).map((words) => words.split(',')[0]), ['Slack thread']);
    assert.equal(await hasNoWideRow(phone), true);
    assert.deepEqual(await phone.eval(() => {
      const { host, target, rel } = document.querySelector('.threads a') as HTMLAnchorElement;
      return [host, target, rel];
    }), ['lantern-and-fern.slack.com', '_blank', 'noreferrer']);
    await until(() => page.texts(`${FIRST} .work`), ['In work: a shop']);
    assert.deepEqual(await page.texts(`${FIRST} button`), []);
    assert.equal(await page.eval(() => document.querySelector<HTMLAnchorElement>('.inbox .work a')!.getAttribute('href')), `${new URL(brief).pathname}#a`);
    const refused = phone.fault('api/unlink', 500);
    await phone.click('.threads button', 'Unlink');
    await refused.hit();
    await until(async () => (await phone.texts('.threads [role=status]'))[0] !== '', true);
    assert.equal((await phone.texts('.threads a')).length, 1);
    await phone.click('.threads button', 'Unlink');
    await until(() => phone.texts('.threads'), []);
    await phone.until(focused, 'a/heading');
    await until(() => page.texts(`${FIRST} button`), ['Start or link']);
    assert.deepEqual(await page.texts('.inbox .work'), []);
  });

  test('new work can go to another repository, with his words and mode', async (t) => {
    const { atlasBrief, pages, open } = await setUp(t);
    const page = await open();
    await check(page);
    await page.click(`${FIRST} button`, 'Start or link');
    await pick(page, 'repository', 'atlas');
    await pick(page, 'mode', 'Research');
    await page.click('.composer textarea');
    await page.type('Only guests');
    await page.click('.composer button', 'Start work');
    await until(() => place(page), `${new URL(atlasBrief).pathname}#request-1`);
    const { message } = pages.submission('atlas-desk').submission;
    assert.deepEqual([message.text, message.mode, sentOn(pages)], ['Only guests', 'research', 0]);
  });

  test('a start whose reply is lost is one message, also through a reload', async (t) => {
    const { pages, open, root } = await setUp(t);
    const page = await open();
    await check(page);
    await page.click(`${FIRST} button`, 'Start or link');
    await page.click('.composer textarea');
    await page.type('Only guests');
    const lost = page.fault('api/start', 'lost-reply', Infinity);
    await page.click('.composer button', 'Start work');
    await lost.hit();
    await until(async () => (await page.texts('.composer [role=status]'))[0]?.startsWith('▲ Not sent yet:') || (await page.texts('.composer [role=status]'))[0]?.startsWith('Not sent yet:'), true);
    assert.equal(await page.value('.composer textarea'), 'Only guests');
    const kept = await page.eval(() => JSON.stringify({ ...localStorage }));
    assert.match(kept, /Only guests/);
    assert.equal(kept.includes(new URL(root).pathname.split('/')[1]), false, 'the token stays out of the storage');
    lost.end();
    await page.reload();
    await until(() => page.texts(`${FIRST} .work`), ['In work: Only guests shop']);
    await until(() => page.texts('.composer'), []);
    assert.equal(sentOn(pages), 1);
  });

  test('a refused start keeps his words through a reload, and "Close" takes only an empty form away', async (t) => {
    const { pages, open } = await setUp(t);
    const page = await open();
    await check(page);
    await page.click(`${FIRST} button`, 'Start or link');
    await page.click('.composer button', 'Close');
    assert.match(await page.eval(focused) as string, /^start\/.*\/open$/);
    await page.click(`${FIRST} button`, 'Start or link');
    await page.click('.composer textarea');
    await page.type('Only guests');
    assert.deepEqual(await page.texts('.composer button'), ['Start work']);
    const refused = page.fault('api/start', 409);
    await page.click('.composer button', 'Start work');
    await refused.hit();
    await until(async () => /Not sent: refused/.test((await page.texts('.composer [role=status]'))[0] ?? ''), true);
    await page.reload();
    await until(() => page.eval(() => document.querySelector<HTMLTextAreaElement>('.composer textarea')?.value), 'Only guests');
    assert.equal(sentOn(pages), 0);
  });

  test('a card on an older brief says so and leaves the thread free, and a file that cannot be read is named', async (t) => {
    const { pages, open } = await setUp(t);
    const page = await open();
    await check(page);
    await page.click(`${FIRST} button`, 'Start or link');
    await pick(page, 'card', 'a');
    await page.click('.composer button', 'Link to card');
    await until(() => sentOn(pages), 1);
    const list = await open();
    await until(() => list.texts(`${FIRST} .work`), ['In work: a shop']);
    await pages.brief('next-desk', workstream('a'));
    await until(() => list.texts(`${FIRST} .work`), ['In an older brief: a shop']);
    assert.deepEqual(await list.texts(`${FIRST} button`), ['Start or link']);
    assert.doesNotMatch(await text(list), /cannot be read/);
    writeFileSync(join(pages.folder('next-desk'), 'briefs', '1.json'), '{');
    await list.reload();
    await until(async () => /A file of the brief of shop cannot be read/.test(await text(list)), true);
    await list.click(`${FIRST} button`, 'Start or link');
    await list.click('.composer button', 'Start work');
    await until(async () => /Not sent: briefs\/1\.json of the brief of shop cannot be read/.test((await list.texts('.composer [role=status]'))[0] ?? ''), true);
  });

  test('a card that gets done while he writes is not swapped for new work', async (t) => {
    const { pages, open } = await setUp(t);
    const page = await open();
    await check(page);
    await page.click(`${FIRST} button`, 'Start or link');
    await pick(page, 'card', 'a');
    await page.click('.composer textarea');
    await page.type('Only guests');
    await pages.brief('desk', workstream('a', { status: 'done' }), workstream('c'));
    await until(async () => /a is done or gone\. Pick another card, or new work\./.test((await page.texts('.composer [role=status]'))[0] ?? ''), true);
    assert.deepEqual((await picked(page)).slice(0, 2), ['shop', 'a']);
    await page.click('.composer button', 'Link to card');
    assert.deepEqual([sentOn(pages), await page.value('.composer textarea')], [0, 'Only guests']);
    await pick(page, 'card', 'c');
    await page.click('.composer button', 'Link to card');
    await until(() => sentOn(pages), 1);
    assert.equal(pages.submission('desk').submission.message.workstream, 'c');
  });

  test('a look that moves the thread, or drops it, leaves him his caret and his words', async (t) => {
    const day = shopDay();
    const { claude, open } = await setUp(t, day);
    const page = await open();
    await check(page);
    await page.click(`${FIRST} button`, 'Start or link');
    await page.click('.composer textarea');
    await page.type('Only guests');
    await page.press('ArrowLeft');
    const caret = () => page.eval(() => [document.activeElement!.tagName, (document.activeElement as HTMLTextAreaElement).selectionStart]);
    const again = async () => {
      await page.until(() => document.querySelector('.top button')!.getAttribute('aria-disabled'), 'false');
      const looks = claude.starts().length;
      await page.eval(() => (document.querySelector('.top button') as HTMLElement).click());
      await until(() => claude.starts().length, looks + 1);
      await until(async () => /Looking in Slack/.test(await text(page)), false);
    };
    const refund = `${SUPPORT.id}/${day.messages[0].ts}`;
    claude.set({ ...day, answers: { ...day.answers, [refund]: { waits: false, line: '' } } });
    await again();
    await until(() => page.texts('#calm .composer textarea').then((found) => found.length), 1);
    assert.deepEqual([await caret(), await page.value('.composer textarea')], [['TEXTAREA', 10], 'Only guests']);
    claude.set({ ...day, messages: day.messages.slice(2) });
    await again();
    await until(() => page.texts('.typed'), ['Only guests']);
    await page.click('.thread-tools button', 'Discard');
    await until(() => page.texts('.typed'), []);
  });
});
