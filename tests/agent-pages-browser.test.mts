import assert from 'node:assert/strict';
import { appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { dirId } from '../agent-pages/store.mts';
import { tenantPath } from '../agent-pages/tenant.mts';
import { type Browser, chrome, guard, type Page, startBrowser, startPages, terminal, until } from './page-harness.mts';
import { png } from './picture-files.mts';

let browser: Browser;

const options = [{ label: 'Yes', description: 'do it', recommended: true }, { label: 'No', description: 'do not' }];
const question = (id: string) => ({ id, header: id, question: `Question ${id}?`, options });
const questions = (...ids: string[]) => ({ questions: ids.map(question) });
const NOTES = '#q-1-a-notes';
const conflict = (page: Page) => page.texts('.conflict .newer');
const refusal = (page: Page) => page.texts('.actions [role=status]');

const workstream = (id: string, extra = {}) => ({ id, name: id, status: 'waiting-on-you', headline: 'It waits.', ...extra });
const action = (message: string) => ({ actions: [{ id: 'send', text: 'Send it.', message }] });
const decision = { questions: [{ id: 'gate', question: 'Gate?', options: [{ label: 'Yes', recommended: true }, { label: 'No' }] }] };
const MESSAGE = '[id="api/send/message"]';
const itemState = (page: Page) => page.eval(() => document.getElementById('api/send/summary')!.closest('details')!.dataset.state);

// These two run in the page.
const focused = () => document.activeElement?.id || document.activeElement?.className;
const caret = () => (document.activeElement as HTMLTextAreaElement).selectionStart;

describe('pages in a browser', { concurrency: 4, skip: !chrome && !process.env.CI && 'no Chrome' }, () => {
  before(async () => { browser = await startBrowser(); });
  after(() => browser?.stop());

  test('text typed after a save whose reply was lost is no conflict, however often the user pauses', async (t) => {
    const pages = await startPages(t);
    const url = await pages.round('lost', questions('a'));
    const [mine, other] = await Promise.all([browser.page(t, url), browser.page(t, url, { width: 390 })]);
    const lost = mine.fault('api/draft', 'lost-reply');
    await mine.click(NOTES);
    await mine.type('0');
    await lost.hit();
    await until(() => other.value(NOTES), '0');
    for (const pause of [1, 2, 3, 4, 5]) {
      const offline = mine.fault('api/draft', 'lost-request');
      await mine.type(String(pause));
      await offline.hit();
    }
    await mine.type('6');
    await until(() => pages.draft('lost', 'a').notes, '0123456');
    await until(() => other.value(NOTES), '0123456');
    await until(() => mine.texts('#q-1-a .saved'), ['Saved']);
    assert.deepEqual(await conflict(mine), []);
    assert.equal(await mine.eval(caret), 7);
  });

  test('a failed save does not replace a newer answer, and Submit takes the user to the choice', async (t) => {
    const pages = await startPages(t);
    const url = await pages.round('newer', questions('a', 'b', 'c', 'd'));
    const [mine, other] = await Promise.all([browser.page(t, url), browser.page(t, url)]);
    const offline = mine.fault('api/draft', 'lost-request', Infinity);
    await mine.click(NOTES);
    await mine.type('OLD');
    await offline.hit();
    await other.click(NOTES);
    await other.type('NEW');
    await until(() => pages.draft('newer', 'a').notes, 'NEW');
    offline.end();
    await until(() => conflict(mine), ['Newer: NEW']);
    assert.equal(await mine.value(NOTES), 'OLD');
    assert.equal(pages.draft('newer', 'a').notes, 'NEW');
    await mine.click('#q-1-a summary');
    await mine.click('.actions .primary');
    await until(() => refusal(mine), ['Not submitted: choose an answer for Q1']);
    assert.equal(await mine.eval(focused), 'conflict');
    await mine.click('.conflict button', 'Keep mine');
    await until(() => pages.draft('newer', 'a').notes, 'OLD');
  });

  test('text that did not save is there again after a look at another grill', async (t) => {
    const pages = await startPages(t);
    const url = await pages.round('left', questions('a'));
    const elsewhere = await pages.round('elsewhere', questions('z'));
    const mine = await browser.page(t, url);
    const offline = mine.fault('api/draft', 'lost-request', Infinity);
    await mine.click(NOTES);
    await mine.type('kept');
    await offline.hit();
    const go = (address: string) => mine.click(`nav a[href="${new URL(address).hash}"]`);
    await go(elsewhere);
    await mine.until(() => document.querySelector('#q-1-z') !== null, true);
    await go(url);
    await mine.until(() => document.querySelector('#q-1-a') !== null, true);
    assert.equal(await mine.value(NOTES), 'kept');
    offline.end();
    await until(() => pages.draft('left', 'a').notes, 'kept');
  });

  test('a view that fails to load leaves the text and the caret of the user alone, and loads by itself later', async (t) => {
    const pages = await startPages(t);
    const url = await pages.round('view', questions('a'));
    const mine = await browser.page(t, url);
    await mine.click(NOTES);
    await mine.type('half');
    const failed = mine.fault('api/session?', 502, Infinity);
    await pages.round('view', questions('b'));
    await failed.hit();
    await mine.type(' typed');
    // By the time this save arrives, all that the push made the page load has failed, and only a retry is left.
    await until(() => pages.draft('view', 'a').notes, 'half typed');
    failed.end();
    await mine.until(() => document.querySelector('#q-1-b') !== null, true);
    assert.equal(await mine.value(NOTES), 'half typed');
    assert.equal(await mine.eval(caret), 10);
  });

  test('a finished grill that is removed while it is open leaves the page', async (t) => {
    const pages = await startPages(t);
    const url = await pages.round('gone', questions('a'));
    const page = await browser.page(t, url);
    await page.click('.actions .primary');
    await page.until(() => document.querySelector('.fold') !== null, true);
    await pages.done('gone');
    await page.click('[data-group=done] summary');
    const dismissSelector = `li:has(a[href="${new URL(url).hash}"]) .dismiss`;
    await page.click(dismissSelector);
    await until(() => page.texts(dismissSelector), ['Remove?']);
    await page.click(dismissSelector);
    await until(() => page.texts('main .empty'), ['This session is gone.']);
  });

  test('the round the user submits folds to its line, which gets the focus', async (t) => {
    const pages = await startPages(t);
    const url = await pages.round('fold', questions('a', 'b', 'c', 'd', 'e', 'f'));
    const page = await browser.page(t, url);
    await page.click('.actions .primary');
    await page.until(focused, 'fold');
    assert.deepEqual(await page.texts('.question'), []);
  });

  test('a slow Submit does not pull the user back from where he scrolled', async (t) => {
    const pages = await startPages(t);
    const url = await pages.round('slow', questions(...Array.from({ length: 30 }, (_, i) => `p${i}`)));
    const page = await browser.page(t, url, { width: 390 });
    await page.click('.actions .primary');
    await page.until(focused, 'fold');
    // Unfolded again, the past round keeps the page long enough to scroll.
    await page.click('.fold');
    await pages.round('slow', questions('g'));
    await page.click('#q-2-g-notes');
    await page.type('last');
    const slow = page.fault('api/draft', 'hold');
    await page.click('.actions .primary');
    await slow.hit();
    await page.eval(() => scrollTo({ top: 200, behavior: 'instant' }));
    slow.end();
    await page.until(() => document.querySelector('[data-round="2"] .fold') === document.activeElement, true);
    assert.equal(await page.eval(() => scrollY), 200);
  });

  test('a refused Submit keeps the focus on its button, on both pages', async (t) => {
    const pages = await startPages(t);
    const [grill, brief] = await Promise.all([
      pages.round('refused', questions('a')).then((url) => browser.page(t, url)),
      pages.brief('refused-desk', workstream('api', decision)).then((url) => browser.page(t, url)),
    ]);
    await brief.click('[id="api/gate/Yes"]');
    for (const [page, status] of [[grill, '.actions [role=status]'], [brief, '#send .count']] as const) {
      page.fault('api/submit', 503);
      await page.click('.primary');
      await until(() => page.texts(status), ['Not submitted: refused']);
      assert.equal(await page.eval(focused), 'primary');
    }
  });

  test('a workstream that comes back does not take the user out of the one he types in', async (t) => {
    const pages = await startPages(t);
    const a = workstream('a', decision);
    const b = workstream('b', decision);
    const page = await browser.page(t, `${await pages.brief('back', a, b)}#b`);
    await pages.brief('back', a);
    await until(() => page.texts('.workstream h2'), ['a']);
    await page.click('[id="a/gate/notes"]');
    await page.type('half');
    await pages.brief('back', b, a);
    await page.until(() => document.querySelectorAll('#tabs li').length, 2);
    await page.type(' typed');
    assert.equal(await page.eval(focused), 'a/gate/notes');
    assert.equal(await page.value('[id="a/gate/notes"]'), 'half typed');
  });

  test('letters typed into a sent message survive a push in which the agent takes over the sent text', async (t) => {
    const pages = await startPages(t);
    const url = await pages.brief('adopt', workstream('api', action('One')));
    const page = await browser.page(t, url);
    await page.click('[id="api/send/Done"]');
    await page.click('button', 'Edit');
    await page.eval((s) => (document.querySelector(s) as HTMLTextAreaElement).select(), MESSAGE);
    await page.type('Mine');
    await page.click('.primary');
    await until(() => itemState(page), 'sent');
    await page.click('[id="api/send/summary"]');
    await page.click('button', 'Change');
    await until(() => page.texts('.item .saved'), ['Saved']);
    await page.click('button', 'Edit');
    page.fault('api/draft', 'lost-request');
    await page.type(' and more');
    await until(() => page.texts('.message .saved'), ['Not saved: Failed to fetch']);
    await pages.brief('adopt', workstream('api', { ...action('Mine'), headline: 'Taken over.' }));
    await until(() => page.texts('.headline'), ['Taken over.']);
    await until(() => page.texts('.message .saved'), ['Saved']);
    assert.equal(await page.value(MESSAGE), 'Mine and more');
    assert.equal(await itemState(page), 'ready');
  });

  test('Submit refuses to send a message that another page changed since', async (t) => {
    const pages = await startPages(t);
    const url = await pages.brief('stale', workstream('api', action('One')));
    const mine = await browser.page(t, url);
    await mine.click('[id="api/send/Done"]');
    await mine.click('button', 'Edit');
    await mine.type(' mine');
    await mine.click('button', 'Finish editing');
    await until(() => mine.texts('.item .saved'), ['Saved']);
    const other = await browser.page(t, url);
    await until(() => other.texts('.message .formatted'), ['One mine']);
    const behind = mine.fault('api/view', 'hold', Infinity);
    await other.click('button', 'Edit');
    await other.type(' and theirs');
    await other.click('button', 'Finish editing');
    await until(() => other.texts('.item .saved'), ['Saved']);
    await behind.hit();
    await mine.click('.primary');
    behind.end();
    await until(async () => (await mine.texts('#send .count'))[0].startsWith('Not submitted: '), true);
    await until(() => mine.texts('.message .formatted'), ['One mine and theirs']);
    assert.equal(await itemState(mine), 'ready');
  });

  test('a phone names the workstream of the ready answers that it does not show', async (t) => {
    const pages = await startPages(t);
    const url = await pages.brief('phone', workstream('alpha', decision), workstream('beta', decision));
    const page = await browser.page(t, `${url}#beta`, { width: 390 });
    await page.click('[id="beta/gate/Yes"]');
    await page.eval(() => { location.hash = 'alpha'; });
    await until(() => page.texts('.workstream h2'), ['alpha']);
    await until(() => page.texts('#send .count'), ['1 answer in beta ready to submit. Blank items stay open.']);
  });

  test('the save of a field the user leaves moves nothing under his click', async (t) => {
    const pages = await startPages(t);
    const [gate] = decision.questions;
    const checked = (id: string) => (document.getElementById(id) as HTMLInputElement).checked;
    for (const width of [1280, 390]) {
      const url = await pages.brief(`leave-${width}`, workstream('api', { ...action('One'), questions: [gate, { ...gate, id: 'next' }] }));
      const page = await browser.page(t, url, { width });
      await page.click('[id="api/gate/notes"]');
      await page.type('a');
      await page.click('[id="api/next/Yes"]');
      assert.equal(await page.eval(checked, 'api/next/Yes'), true, `from a note to the next decision at ${width}px`);
      await page.click('button', 'Edit');
      await page.type('a');
      await page.click('[id="api/send/Done"]');
      assert.equal(await page.eval(checked, 'api/send/Done'), true, `from the message to Done at ${width}px`);
    }
  });

  test('Submit on a brief says what it sends', async (t) => {
    const pages = await startPages(t);
    const page = await browser.page(t, await pages.brief('label', workstream('a', decision), workstream('b', decision)));
    const label = (text: string) => until(() => page.texts('#send .primary'), [text]);
    await label('Submit');
    await page.click('#overall-notes');
    await page.type('hi');
    await label('Submit your note');
    await page.click('[id="a/gate/Yes"]');
    await label('Submit 1 answer');
    await page.eval(() => { location.hash = 'b'; });
    await page.click('[id="b/gate/notes"]');
    await page.type('why');
    await label('Submit 2 answers');
    await page.click('#send .primary');
    await label('Submit');
  });

  test('a done workstream moves into a fold, and takes neither the caret nor the focus of the user', async (t) => {
    const pages = await startPages(t);
    const [a, b, c] = ['a', 'b', 'c'].map((id) => workstream(id, decision));
    const done = (ws: object) => ({ ...ws, status: 'done' });
    const page = await browser.page(t, await pages.brief('done', done(a), b, c));
    const links = () => page.texts('#drawer li a');
    assert.deepEqual(await page.texts('.workstream h2'), ['b']);
    assert.deepEqual(await links(), ['1 b Waiting on you', '1 c Waiting on you']);
    assert.deepEqual(await page.texts('#done summary'), ['Done 1 1']);

    await page.click('[id="b/gate/notes"]');
    await page.type('half');
    await pages.brief('done', done(a), done(b), c);
    await until(() => page.texts('#done summary'), ['Done 2 1']);
    await page.type(' typed');
    assert.equal(await page.value('[id="b/gate/notes"]'), 'half typed');
    assert.deepEqual(await page.texts('.workstream h2'), ['b']);

    await page.eval(() => document.getElementById('c/tab')!.focus());
    await pages.brief('done', done(a), done(b), done(c));
    await until(links, []);
    assert.equal(await page.eval(() => document.activeElement?.closest('#done')?.firstElementChild === document.activeElement), true);

    await page.click('#done summary');
    await pages.brief('done', done(a), done(b), done({ ...c, headline: 'Shipped.' }));
    await until(links, ['1 a Done', 'b Done 1 ready', '1 c Done']);
    assert.equal(await page.eval(() => document.querySelectorAll('.workstream').length), 1, 'only active workstream is mounted');
    await page.click('#c\\/tab');
    await until(() => page.texts('.workstream .headline'), ['Shipped.']);
  });

  test('a question on a brief shows the answers of other agents, and names them at the option they chose', async (t) => {
    const pages = await startPages(t);
    const panel = [
      { name: 'panel-opus', answer: 'Yes', confidence: 'high', reason: 'cheap', evidence: ['src/a.ts:12'] },
      { name: 'panel-sol', answer: 'Neither' },
    ];
    const page = await browser.page(t, await pages.brief('panel', workstream('a', { questions: [{ ...decision.questions[0], panel }] })));
    assert.deepEqual(await page.texts('.panel li'), ['panel-opushighYes — cheap src/a.ts:12', 'panel-sol Neither']);
    assert.deepEqual(await page.texts('.option:has([value=Yes]) .peer'), ['panel-opus']);
    assert.deepEqual(await page.texts('.option:has([value=No]) .peer'), []);
  });

  test('an answer of another agent that comes late keeps the pick, the note and the sent answer of the user', async (t) => {
    const pages = await startPages(t);
    const [ask] = decision.questions;
    const brief = (extra = {}) =>
      pages.brief('late', workstream('a', { questions: [{ ...ask, ...extra }, { ...ask, id: 'other', ...extra }] }));
    const page = await browser.page(t, await brief());
    await page.click('[id="a/gate/Yes"]');
    await page.click('#send .primary');
    const states = () => page.eval(() => [...document.querySelectorAll<HTMLElement>('.item')].map((e) => e.dataset.state));
    await until(states, ['sent', 'open']);
    await page.click('[id="a/other/No"]');
    const offline = page.fault('api/draft', 'lost-request', Infinity);
    await page.click('[id="a/other/notes"]');
    await page.type('half');
    await offline.hit();
    await brief({ panel: [{ name: 'panel-opus', answer: 'Yes' }] });
    await until(() => page.texts('.panel li'), ['panel-opus Yes']);
    await page.type(' typed');
    assert.deepEqual(await states(), ['sent', 'ready']);
    assert.equal(await page.value('[id="a/other/notes"]'), 'half typed');
    assert.equal(await page.eval(() => (document.getElementById('a/other/No') as HTMLInputElement).checked), true);
    assert.deepEqual(await page.texts('.state.fresh'), []);
    offline.end();
  });

  test('Submit counts what another device saved, and that device disturbs no typing, caret or scroll', async (t) => {
    const pages = await startPages(t);
    const url = await pages.brief('devices', workstream('a', { ...decision, actions: [{ id: 'send', text: 'Send it.' }] }));
    const [mine, other] = await Promise.all([browser.page(t, url, { width: 390 }), browser.page(t, url)]);
    const label = () => mine.texts('#send .primary');
    await other.click('[id="a/gate/Yes"]');
    await until(label, ['Submit 1 answer']);

    const held = mine.fault('api/note', 'hold');
    await mine.click('#overall-notes');
    await mine.type('mine');
    await held.hit();
    const scroll = await mine.eval(() => scrollY);
    assert.ok(scroll > 0);
    await other.click('[id="a/send/notes"]');
    await other.type('abcd');
    await until(label, ['Submit 2 answers']);
    // The label is right from the first letter that the other device saved.
    await until(() => mine.value('[id="a/send/notes"]'), 'abcd');
    assert.deepEqual([await mine.value('#overall-notes'), await mine.eval(caret), await mine.eval(() => scrollY)], ['mine', 4, scroll]);
    held.end();
    await until(() => other.value('#overall-notes'), 'mine');

    await mine.click('[id="a/send/notes"]');
    await mine.eval(() => (document.activeElement as HTMLTextAreaElement).setSelectionRange(2, 2));
    await other.type('ef');
    await until(() => mine.texts('.item:has([id="a/send/notes"]) .saved'), ['Changed on another page. Leave this field to see the change.']);
    assert.equal(await mine.value('[id="a/send/notes"]'), 'abcd', 'focused textarea holds remote update until blur');
    assert.deepEqual([await mine.eval(focused), await mine.eval(caret)], ['a/send/notes', 2]);
    await mine.eval(() => (document.activeElement as HTMLElement).blur());
    await until(() => mine.value('[id="a/send/notes"]'), 'abcdef');
  });

  test('a picture keeps its place before it loads, so loading one moves nothing under the caret of the user', async (t) => {
    const pages = await startPages(t);
    const folder = mkdtempSync(join(tmpdir(), 'browser-pictures-'));
    t.after(() => rmSync(folder, { recursive: true, force: true }));
    const image = join(folder, 'after.png');
    const brief = (shade: number, height: number) => {
      writeFileSync(image, png(1200, height, shade));
      const context = [{ image, label: 'After' }];
      // They give the page the height to scroll, so the browser can hold the field in place.
      const actions = ['one', 'two'].map((id) => ({ id, text: `Do ${id}.` }));
      const concerns = ['three', 'four'].map((id) => ({ id, level: 'low', title: id, proposal: 'Wait.' }));
      return pages.brief('pictures', workstream('a', { actions, questions: [{ ...decision.questions[0], context }], concerns }));
    };
    const page = await browser.page(t, await brief(1, 900), { width: 390 });
    const shown = () => page.eval(() => {
      const img = document.querySelector<HTMLImageElement>('.item img')!;
      return { loaded: img.complete && img.naturalHeight, ratio: Math.round(100 * img.clientWidth / img.clientHeight), alt: img.alt };
    });
    await until(shown, { loaded: 900, ratio: 133, alt: 'After' });
    assert.deepEqual(await page.texts('.item figcaption'), ['After']);

    await page.click('[id="a/gate/notes"]');
    await page.type('half');
    await page.eval(() => (document.activeElement as HTMLTextAreaElement).setSelectionRange(2, 2));
    const place = () => page.eval(() => {
      const field = document.activeElement as HTMLTextAreaElement;
      return [field.id, field.value, field.selectionStart, Math.round(field.getBoundingClientRect().top)];
    });
    const start = await place();
    assert.deepEqual(start.slice(0, 3), ['a/gate/notes', 'half', 2]);
    // One of the same shape, and one of another, which moves what is below it when the push comes but not when it loads.
    for (const [shade, height, ratio] of [[2, 900, 133], [3, 600, 200]]) {
      const old = await page.eval(() => document.querySelector<HTMLImageElement>('.item img')!.src);
      const held = page.fault('api/picture', 'hold');
      await brief(shade, height);
      await held.hit();
      await page.until((src) => document.querySelector<HTMLImageElement>('.item img')!.src !== src, true, old);
      const waiting = await place();
      assert.deepEqual(height === 900 ? waiting : waiting.slice(0, 3), height === 900 ? start : start.slice(0, 3));
      held.end();
      await until(shown, { loaded: height, ratio, alt: 'After' });
      await page.eval(() => new Promise(requestAnimationFrame));
      assert.deepEqual(await place(), waiting);
    }
  });

  test('a picture opens in full in a new tab, and one that does not load shows its label', async (t) => {
    const pages = await startPages(t);
    const folder = mkdtempSync(join(tmpdir(), 'browser-pictures-'));
    t.after(() => rmSync(folder, { recursive: true, force: true }));
    const image = join(folder, 'after.png');
    writeFileSync(image, png(1200, 900, 1));
    const url = await pages.round('picture', questions('a'));
    const page = await browser.page(t, url);
    const broken = page.fault('api/picture', 500, Infinity);
    await pages.round('picture', { questions: [{ ...question('b'), context: [{ image, label: 'After' }] }] });
    await broken.hit();
    await page.until(() => document.querySelector<HTMLImageElement>('.picture img')!.complete, true);
    assert.deepEqual(await page.texts('.picture figcaption'), ['After']);
    const link = await page.eval(() => {
      const a = document.querySelector<HTMLAnchorElement>('.picture a')!;
      return [a.target, a.href === a.querySelector('img')!.src];
    });
    assert.deepEqual(link, ['_blank', true]);
  });

  test('a picture fits the window, takes its space before it loads and is never larger than it is', async (t) => {
    const pages = await startPages(t);
    const folder = mkdtempSync(join(tmpdir(), 'browser-pictures-'));
    t.after(() => rmSync(folder, { recursive: true, force: true }));
    const picture = (label: string, content: Buffer) => {
      const image = join(folder, `${label}.png`);
      writeFileSync(image, content);
      return { image, label };
    };
    const lying = png(1, 1, 1);
    lying.writeUInt32BE(0xffffffff, 20);
    const tall = picture('tall', png(300, 3000, 1));
    const small = picture('small', png(40, 30, 1));
    const context = [tall, small, picture('lying', lying)];
    const boxes = (page: Page) => page.eval(() =>
      [...document.querySelectorAll<HTMLImageElement>('.picture img')].map((img) => [img.alt, img.clientWidth, img.clientHeight]));
    const loaded = (page: Page) => page.until(() =>
      [...document.querySelectorAll<HTMLImageElement>('.picture img')].every((img) => img.complete), true);
    // 591 is 70% of the 844 pixels that the window is high.
    const [tallBox, smallBox, lyingBox] = [['tall', 300, 591], ['small', 40, 30], ['lying', 1, 591]];

    const grill = await browser.page(t, await pages.round('sizes', questions('a')));
    const held = grill.fault('api/picture', 'hold', Infinity);
    await pages.round('sizes', { questions: [{ ...question('b'), context }] });
    await until(() => boxes(grill), [tallBox, smallBox, lyingBox]);
    held.end();
    await loaded(grill);
    assert.deepEqual(await boxes(grill), [tallBox, smallBox, lyingBox]);

    const brief = await browser.page(t, await pages.brief('sizes-desk', workstream('a', {
      images: [tall],
      actions: [{ id: 'send', text: 'Send it.', images: [small] }],
      concerns: [{ id: 'risk', level: 'low', title: 'Risk', proposal: 'Wait.', images: [small] }],
    })));
    await loaded(brief);
    assert.deepEqual(await boxes(brief), [tallBox, smallBox, smallBox]);
    assert.deepEqual(await brief.texts('.workstream > .figures figcaption'), ['tall']);
    assert.deepEqual(await brief.texts('.item figcaption'), ['small', 'small']);
  });

  test('a brief draws from a server that is older than pictures', async (t) => {
    const pages = await startPages(t);
    const context = [{ label: 'The rule', code: 'x' }];
    const brief = (id: string) => pages.brief('older', workstream(id, {
      questions: [{ ...decision.questions[0], context }],
      actions: [{ id: 'send', text: 'Send it.' }],
      concerns: [{ id: 'risk', level: 'low', title: 'Risk', proposal: 'Wait.' }],
    }));
    const page = await browser.page(t, await brief('now'));
    await page.eval(() => {
      const real = window.fetch;
      window.fetch = async (...args) => {
        const res = await real(...args);
        if (!String(args[0]).endsWith('api/view')) return res;
        const view = await res.json();
        return Response.json({ ...view, contexts: { 'later/gate': view.contexts['later/gate'] } });
      };
    });
    await brief('later');
    await until(() => page.texts('[aria-labelledby="later/heading"] .item h4'), ['Send it.', 'Gate?', 'Risk']);
    assert.deepEqual(await page.texts('.item figcaption'), ['The rule']);
  });

  test('the focus on the fold goes to the workstream on the page when the last done one leaves it', async (t) => {
    const pages = await startPages(t);
    const [a, b] = ['a', 'b'].map((id) => workstream(id, decision));
    const page = await browser.page(t, await pages.brief('undone', a, { ...b, status: 'done' }));
    await page.click('#done summary');
    await pages.brief('undone', a, b);
    await page.until(() => document.querySelector('#done') === null, true);
    await page.until(focused, 'a/tab');
  });

  const settled = [{ id: 'gate', decision: 'Drop the retry', reason: 'It never fires.' }, { id: 'name', decision: 'Call it shop' }];
  const REASON = '[id="a/settled/gate/notes"]';
  const vetoBox = '[id="a/settled/gate/veto"]';
  const label = (page: Page) => page.texts('#send .primary');
  const vetoes = (page: Page) => page.texts('.settled li');

  test('"Explain this" on a brief is an answer that leaves the pick and the note, and shows as sent', async (t) => {
    const pages = await startPages(t);
    const url = await pages.brief('explain', workstream('a', {
      ...decision, actions: [{ id: 'send', text: 'Send it.' }], concerns: [{ id: 'risk', level: 'low', title: 'Risk', proposal: 'Wait.' }],
    }));
    const [mine, other] = await Promise.all([browser.page(t, url, { width: 390 }), browser.page(t, url)]);
    assert.deepEqual(
      await other.texts('.item:has([id="a/risk/notes"]) .option span:first-of-type'),
      ['Agree', 'Leave it', 'Talk it through'],
    );
    assert.deepEqual(
      await other.texts('.item:has([id="a/risk/notes"]) .option .desc'),
      ['Agree with the proposal as a plan.', 'Take no action.', 'Discuss it before anything happens.'],
    );
    const pressed = (page: Page) => page.eval(() =>
      [...document.querySelectorAll('[aria-pressed]')].map((e) => e.getAttribute('aria-pressed')));
    assert.deepEqual(await pressed(mine), ['false']);
    await mine.click('[id="a/gate/notes"]');
    await mine.type('what gate?');
    await mine.click('button', 'Explain this');
    assert.deepEqual(await pressed(mine), ['true']);
    await until(() => pressed(other), ['true']);
    assert.deepEqual(await label(other), ['Submit 1 answer']);
    await other.click('[id="a/gate/No"]');
    await until(() => mine.eval(() => (document.getElementById('a/gate/No') as HTMLInputElement).checked), true);
    assert.deepEqual([await pressed(mine), await pressed(other)], [['true'], ['true']]);
    assert.deepEqual(await mine.texts('.tally .waiting'), ['2 waiting on you']);

    await mine.click('#send .primary');
    await until(() => other.texts('.item[data-state=sent] .state'), ['Sent: Asked to explain · what gate?']);
    await other.click('[id="a/gate/summary"]');
    await other.click('.item[data-state=sent] button', 'Change');
    assert.deepEqual(await pressed(other), ['true']);
    await other.click('button', 'Explain this');
    await until(() => pressed(mine), ['false']);
    assert.deepEqual(await label(mine), ['Submit 1 answer']);
  });

  test('a veto counts on the button of each device, goes out with Submit and stays through a push', async (t) => {
    const pages = await startPages(t);
    // The question has the id of a decision.
    const brief = (extra = {}) => pages.brief('veto', workstream('a', { ...decision, settled, ...extra }));
    const url = await brief();
    const [mine, other] = await Promise.all([browser.page(t, url, { width: 390 }), browser.page(t, url)]);
    assert.deepEqual(await mine.texts('.tally .waiting'), ['1 waiting on you']);
    assert.deepEqual(await vetoes(mine), ['Veto Drop the retry — It never fires.', 'Veto Call it shop']);
    await mine.click(vetoBox);
    await mine.until(focused, 'a/settled/gate/notes');
    await mine.type('it fires');
    await until(() => label(other), ['Submit 1 answer']);
    await until(() => other.value(REASON), 'it fires');
    await other.click('[id="a/gate/Yes"]');
    await until(() => label(mine), ['Submit 2 answers']);
    await other.click('#send .primary');
    const sent = 'Vetoed Drop the retry — It never fires. ✓ Sent. Your reason: it fires Change';
    for (const page of [mine, other]) await until(() => vetoes(page), [sent, 'Veto Call it shop']);
    assert.deepEqual(await mine.texts('.tally .nothing'), ['Nothing waits on you']);
    assert.deepEqual(await mine.texts('#send .count'), []);
    assert.deepEqual((await other.texts('#send .count'))[0].match(/^Sent 2 answers at /)?.length, 1);

    await brief({ headline: 'Moved on.' });
    await until(() => mine.texts('.headline'), ['Moved on.']);
    assert.deepEqual(await vetoes(mine), [sent, 'Veto Call it shop']);
    await brief({ settled: [{ ...settled[0], decision: 'Keep one retry' }, settled[1]] });
    await until(() => vetoes(mine), ['Veto Keep one retry — It never fires. Updated', 'Veto Call it shop']);
  });

  test('a push takes neither the caret nor the text of a reason, also when it words the decision again', async (t) => {
    const pages = await startPages(t);
    const brief = (decided: object[], extra = {}) => pages.brief('reason', workstream('a', { settled: decided, ...decision, ...extra }));
    const page = await browser.page(t, await brief(settled), { width: 390 });
    await page.click(vetoBox);
    await page.type('half');
    await page.eval(() => (document.activeElement as HTMLTextAreaElement).setSelectionRange(2, 2));
    await brief([{ id: 'new', decision: 'Use tabs' }, ...settled], { headline: 'One more.' });
    await until(() => page.texts('.headline'), ['One more.']);
    const place = () => page.eval(() => {
      const field = document.activeElement as HTMLTextAreaElement;
      return [field.id, field.value, field.selectionStart];
    });
    assert.deepEqual(await place(), ['a/settled/gate/notes', 'half', 2]);
    assert.deepEqual(await label(page), ['Submit 1 answer']);

    await brief([{ ...settled[0], decision: 'Keep one retry' }], { headline: 'Reworded.' });
    await until(() => page.texts('.headline'), ['Reworded.']);
    assert.deepEqual(await place(), ['a/settled/gate/notes', 'half', 2]);
    await page.type('X');
    assert.deepEqual(await place(), ['a/settled/gate/notes', 'haXlf', 3]);
    assert.deepEqual(await label(page), ['Submit']);
    await page.click(vetoBox);
    assert.equal(await page.value(REASON), 'haXlf');
    await until(() => label(page), ['Submit 1 answer']);
  });

  test('a click lands on a veto and on "Explain this" when it makes the user leave a field that saves', async (t) => {
    const pages = await startPages(t);
    for (const width of [1280, 390]) {
      const [gate] = decision.questions;
      const url = await pages.brief(`press-${width}`, workstream('a', { questions: [gate, { ...gate, id: 'next' }], settled }));
      const page = await browser.page(t, url, { width });
      await page.click('[id="a/gate/notes"]');
      await page.type('a');
      await page.click('.item:has([id="a/next/notes"]) [aria-pressed]');
      assert.equal(await page.eval(() => document.querySelectorAll('[aria-pressed=true]').length), 1, `Explain this at ${width}px`);
      await page.click('[id="a/next/notes"]');
      await page.type('b');
      await page.click(vetoBox);
      await page.type('c');
      await page.click('[id="a/settled/name/veto"]');
      assert.equal(await page.eval(() => document.querySelectorAll('.settled :checked').length), 2, `Veto at ${width}px`);
      await until(() => label(page), ['Submit 4 answers']);
    }
  });

  test('"Explain this" that is taken back after it was sent does not go out with the next answer', async (t) => {
    const pages = await startPages(t);
    const page = await browser.page(t, await pages.brief('unmark', workstream('a', decision)));
    const sent = (text: string) => until(() => page.texts('.item[data-state=sent] .state'), [text]);
    await page.click('button', 'Explain this');
    await page.click('#send .primary');
    await sent('Sent: Asked to explain');
    await page.click('[id="a/gate/summary"]');
    await page.click('button', 'Change');
    await until(() => page.texts('.item .saved'), ['Saved']);
    const save = page.fault('api/draft', 'hold');
    await page.click('button', 'Explain this');
    await save.hit();
    save.end();
    await until(() => page.texts('.item .saved'), ['Saved']);
    await page.click('[id="a/gate/Yes"]');
    await page.click('#send .primary');
    await sent('Sent: Yes');
  });

  test('the reason of a veto that a push cleared shows on each device, and stays when he submits something else', async (t) => {
    const pages = await startPages(t);
    const brief = (words: string) => pages.brief('kept', workstream('a', { ...decision, settled: [{ id: 'gate', decision: words }] }));
    const url = await brief('Drop the retry');
    const mine = await browser.page(t, url);
    await mine.click(vetoBox);
    await mine.type('it fires');
    const before = await browser.page(t, url);
    await until(() => before.value(REASON), 'it fires');
    await brief('Keep one retry');
    const hint = 'Not vetoed, so Submit does not send your reason.';
    // The last save can end before or after the push, and only then does the page say so.
    const shown = async (page: typeof mine) => (await vetoes(page)).map((text) => text.replace(/ Saved$/, ''));
    await until(() => shown(mine), [`Veto Keep one retry Updated ${hint}`]);
    const other = await browser.page(t, url);
    await mine.click('[id="a/gate/Yes"]');
    await mine.click('#send .primary');
    for (const page of [mine, other]) {
      await until(() => page.texts('.item[data-state=sent] .state'), ['Sent: Yes']);
      assert.match((await shown(page))[0], new RegExp(`${hint}$`));
      assert.deepEqual([await page.value(REASON), (await page.texts(REASON)).length], ['it fires', 1]);
    }
  });

  test('a pick does not wrap the row above the notes on a narrow phone', async (t) => {
    const pages = await startPages(t);
    const page = await browser.page(t, await pages.brief('narrow', workstream('a', decision)), { width: 320 });
    const height = () => page.eval(() => document.querySelector('.tools')!.getBoundingClientRect().height);
    const before = await height();
    await page.click('[id="a/gate/Yes"]');
    await page.click('button', 'Explain this');
    assert.deepEqual(await page.texts('.item .tools button'), ['Clear', 'Explain this', 'Attach']);
    assert.equal(await height(), before);
  });

  test('a veto that did not save stays on the page, and Submit does not send without it', async (t) => {
    const pages = await startPages(t);
    const page = await browser.page(t, await pages.brief('unsaved', workstream('a', { settled })));
    const offline = page.fault('api/draft', 'lost-request', Infinity);
    await page.click(vetoBox);
    await offline.hit();
    await until(() => page.texts('.settled .saved:not(:empty)'), ['Not saved: Failed to fetch']);
    await page.click('#send .primary');
    await until(() => page.texts('#send .count'), ['Not submitted: some answers did not save']);
    offline.end();
    await page.click('#send .primary');
    await until(() => vetoes(page), ['Vetoed Drop the retry — It never fires. ✓ Sent Change', 'Veto Call it shop']);
  });

  test('a sent veto that is taken back stays as sent, and the page says so', async (t) => {
    const pages = await startPages(t);
    const page = await browser.page(t, await pages.brief('back-veto', workstream('a', { settled })));
    await page.click(vetoBox);
    await page.click('#send .primary');
    await page.click('.settled button', 'Change');
    await page.until(focused, 'a/settled/gate/veto');
    await until(() => label(page), ['Submit 1 answer']);
    await page.eval(() => document.getElementById('a/settled/gate/veto')!.click());
    assert.deepEqual(await label(page), ['Submit']);
    assert.match((await vetoes(page))[0], /Your sent veto stays\./);
  });

  test('a brief draws from a server that is older than vetoes, and offers no answer that the server would drop', async (t) => {
    const pages = await startPages(t);
    const brief = (id: string) => pages.brief('older-veto', workstream(id, { ...decision, settled }));
    const page = await browser.page(t, await brief('now'));
    assert.equal((await page.texts('[aria-pressed]')).length, 1);
    await page.eval(() => {
      const real = window.fetch;
      window.fetch = async (...args) => {
        const res = await real(...args);
        if (!String(args[0]).endsWith('api/view')) return res;
        const { links: { explain, veto, ...links }, ...view } = await res.json();
        return Response.json({ ...view, links });
      };
    });
    await brief('later');
    await until(() => page.texts('.workstream h2'), ['later']);
    assert.deepEqual([await page.texts('[aria-pressed]'), await vetoes(page)], [[], []]);
    await page.click('[id="later/gate/Yes"]');
    await until(() => label(page), ['Submit 1 answer']);
  });

  const pastFold = '.workstream:not([hidden]) .past';
  const pastEntries = async (page: Page) => (await page.texts(`${pastFold} > ul > li`)).map((text) => text.replace(/^.*?[AP]M /, ''));

  test('past answers stay folded, load when the user opens them, and keep up with each push and device', async (t) => {
    const pages = await startPages(t);
    const gate = (text: string) => ({ questions: [{ ...decision.questions[0], question: text }] });
    const brief = (extra: object) => pages.brief('past', workstream('a', extra), workstream('b', { ...gate('Other?'), settled }));
    const url = await brief({ ...gate('First?'), settled });
    const [mine, other] = await Promise.all([browser.page(t, url), browser.page(t, url, { width: 390 })]);
    assert.deepEqual(await mine.texts('.past'), []);
    await mine.click('[id="a/gate/No"]');
    await mine.click(vetoBox);
    await mine.type('it fires');
    await mine.click('#send .primary');
    await until(() => other.texts('.item[data-state=sent] .state'), ['Sent: No']);
    assert.deepEqual(await other.texts('.past'), [], 'the brief itself shows what was sent');

    await brief({ ...gate('Second?'), settled: [settled[1]] });
    for (const page of [mine, other]) {
      await until(() => page.texts('.past'), ['Past answers 2']);
      await page.click('.past > summary');
      await until(() => pastEntries(page), ['First? Your answer No', 'Drop the retry It never fires. Your answer Vetoed it fires']);
    }
    await mine.click('[id="a/gate/Yes"]');
    await mine.click('#send .primary');
    await until(() => other.texts('.item[data-state=sent] .state'), ['Sent: Yes']);
    await mine.click('#overall-notes');
    await mine.type('half');
    await mine.eval(() => (document.activeElement as HTMLTextAreaElement).setSelectionRange(2, 2));
    await brief({});
    for (const page of [mine, other]) {
      await until(async () => (await pastEntries(page))[0], 'Second? Your answer Yes');
      assert.equal((await pastEntries(page)).length, 3);
      assert.deepEqual(await page.texts('.past > summary'), ['Past answers 3']);
    }
    assert.deepEqual([await mine.eval(focused), await mine.eval(caret), await mine.value('#overall-notes')], ['overall-notes', 2, 'half']);
    await mine.eval(() => { location.hash = 'b'; });
    await until(() => mine.texts('.workstream h2'), ['b']);
    assert.deepEqual(await mine.texts('.past'), [], 'equal ids in another workstream are not mixed in');
  });

  test('past answers that do not load say so, and load with the next push', async (t) => {
    const pages = await startPages(t);
    const brief = (extra: object) => pages.brief('past-lost', workstream('a', extra));
    const page = await browser.page(t, await brief(decision));
    await page.click('[id="a/gate/Yes"]');
    await page.click('#send .primary');
    await until(() => page.texts('.item[data-state=sent] .state'), ['Sent: Yes']);
    await brief({});
    const lost = page.fault('api/past', 'lost-request', Infinity);
    await page.click('.past > summary');
    await until(() => page.texts('.past > p'), ['Not loaded: Failed to fetch']);
    lost.end();
    await brief({ headline: 'Moved on.' });
    await until(() => pastEntries(page), ['Gate? Your answer Yes']);
    assert.deepEqual(await page.texts('.past > p'), []);
  });

  test('a push that adds a past answer does not move what the user reads', async (t) => {
    const pages = await startPages(t);
    const many = Array.from({ length: 30 }, (_, i) => ({ ...decision.questions[0], id: `q${i}`, question: `Number ${i}?` }));
    const brief = (questions: object[]) => pages.brief('past-scroll', workstream('a', { questions }));
    const url = await brief(many);
    const [mine, other] = await Promise.all([browser.page(t, url), browser.page(t, url)]);
    for (const { id } of many) await mine.click(`[id="a/${id}/Yes"]`);
    await mine.click('#send .primary');
    const all30 = async (what: string, count: () => Promise<number>) => {
      try {
        await until(count, 30);
      } catch {
        const bars = await Promise.all([mine, other].map(async (page) => (await page.texts('#send')).join(' ')));
        assert.fail(`${what}: ${await count()} of 30. #send of the page that submits: "${bars[0]}", of the other: "${bars[1]}"`);
      }
    };
    await all30('the other page shows the answers as sent', async () => (await other.texts('.item[data-state=sent]')).length);
    await brief(decision.questions);
    await mine.click('.past > summary');
    await all30('the past answers load', async () => (await pastEntries(mine)).length);
    const top = () => mine.eval(() => {
      const li = [...document.querySelectorAll('.past > ul > li')].find((e) => e.textContent!.includes('Number 15?'))!;
      return Math.round(li.getBoundingClientRect().top);
    });
    await mine.eval(() => [...document.querySelectorAll('.past > ul > li')].find((e) => e.textContent!.includes('Number 15?'))!
      .scrollIntoView({ block: 'center', behavior: 'instant' }));
    const before = await top();
    await other.click('[id="a/gate/Yes"]');
    await other.click('#send .primary');
    await until(() => other.texts('.item[data-state=sent] .state'), ['Sent: Yes']);
    await brief([]);
    await until(async () => (await pastEntries(mine)).length, 31);
    await until(async () => Math.abs(await top() - before) <= 1, true);
  });

  test('a brief draws from a server that is older than past answers and handoffs', async (t) => {
    const pages = await startPages(t);
    const brief = (extra: object) => pages.brief('older-past', workstream('now', { status: 'done', handoff: import.meta.filename, ...extra }));
    const page = await browser.page(t, await brief(decision));
    // Installed before the second brief so no queued load from its events can fetch brief 3 unstripped.
    await page.eval(() => {
      const real = window.fetch;
      window.fetch = async (...args) => {
        const res = await real(...args);
        if (!String(args[0]).endsWith('api/view')) return res;
        const view = await res.json();
        if (view.n < 3) return Response.json(view);
        (window as any).stripped = view.workstreams.map((ws: any) => [Boolean(ws.past), Boolean(ws.handoff)]);
        return Response.json({ ...view, workstreams: view.workstreams.map(({ past, handoff, ...ws }: any) => ws) });
      };
    });
    await page.click('[id="now/gate/Yes"]');
    await page.click('#send .primary');
    await until(() => page.texts('.item[data-state=sent] .state'), ['Sent: Yes']);
    await brief({});
    await until(() => page.texts('.past'), ['Past answers 1']);
    await page.click('.past > summary');
    await until(() => pastEntries(page), ['Gate? Your answer Yes']);
    assert.equal((await page.texts('.handoff')).length, 1);
    await brief({ headline: 'Older server.' });
    await until(() => page.texts('.headline'), ['Older server.']);
    assert.deepEqual(await page.eval(() => (window as any).stripped), [[true, true]]);
    assert.deepEqual([await page.texts('.past'), await page.texts('.handoff')], [[], []]);
  });

  test('a done workstream links its handoff, and copies a prompt that names it', async (t) => {
    const pages = await startPages(t);
    const page = await browser.page(t, await pages.brief('handoff', workstream('a', { status: 'done', handoff: import.meta.filename })), { width: 390 });
    const [link] = await page.eval(() =>
      [...document.querySelectorAll<HTMLAnchorElement>('.handoff a')].map((a) => ({ href: a.href, target: a.target, rel: a.rel })),
    );
    assert.deepEqual([link.target, link.rel], ['_blank', 'noreferrer']);
    assert.match(await (await fetch(link.href)).text(), /a done workstream links its handoff/);
    await page.eval(() => {
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text: string) => { (window as any).copied = text; } } });
    });
    await page.click('.handoff button', 'Copy prompt for next agent');
    await until(() => page.texts('.handoff button'), ['Copy file path', 'Copied']);
    const prompt = await page.eval(() => (window as any).copied as string);
    assert.ok(prompt.startsWith(`Read the handoff at ${import.meta.filename} and carry out the work`), prompt);
    assert.match(prompt, /workstream “a”/);
  });

  test('a question that is unclear and has a pick says that the pick is not sent, and moves nothing above that line', async (t) => {
    const pages = await startPages(t);
    const page = await browser.page(t, await pages.brief('unsent', workstream('a', decision)), { width: 390 });
    const tops = () => page.eval(() => ['.option', '.tools', '.item textarea'].map((s) => document.querySelector(s)!.getBoundingClientRect().top));
    const hint = () => page.texts('.unsent');
    // When Herdr is slow this line comes after the brief, and can take more room.
    await until(async () => (await page.texts('.ea-state .status'))[0] !== '', true);
    await page.click('[id="a/gate/Yes"]');
    const before = await tops();
    assert.deepEqual(await hint(), []);
    await page.click('button', 'Explain this');
    assert.deepEqual(await hint(), ['Marked as unclear, so Submit does not send your pick.']);
    assert.deepEqual(await tops(), before);
    await page.click('button', 'Clear selection');
    assert.deepEqual(await hint(), []);
    await page.click('[id="a/gate/No"]');
    assert.equal((await hint()).length, 1);
    await page.click('#send .primary');
    await until(() => page.texts('.item[data-state=sent] .state'), ['Sent: Asked to explain']);
    assert.deepEqual(await hint(), []);
  });

  for (const picked of [true, false]) {
    test(`a failed save on a brief ${picked ? 'with' : 'without'} a pick does not replace what another device saved since`, async (t) => {
      const pages = await startPages(t);
      const brief = (extra = {}) => pages.brief('newer', workstream('a', { ...decision, ...extra }));
      const url = await brief();
      const [mine, other] = await Promise.all([browser.page(t, url), browser.page(t, url)]);
      const notes = '[id="a/gate/notes"]';
      const saved = () => mine.texts('.item .saved');
      if (picked) {
        await other.click('[id="a/gate/Yes"]');
        await until(() => mine.eval(() => (document.getElementById('a/gate/Yes') as HTMLInputElement).checked), true);
      }
      const lost = mine.fault('api/draft', 'lost-request', Infinity);
      await mine.click(notes);
      await mine.type('OLD');
      await lost.hit();
      await until(saved, ['Not saved: Failed to fetch']);

      await other.click(notes);
      await other.type('NEW');
      await until(async () => (await (await fetch(`${url}api/view`)).json()).drafts['a/gate']?.notes, 'NEW');
      lost.end();

      // Conflict is detected immediately without overwriting Device B.
      await until(() => conflict(mine), ['Newer: NEW']);
      assert.deepEqual(await mine.texts('.conflict button'), ['Keep mine', 'Take theirs']);
      assert.deepEqual([await mine.value(notes), await saved()], ['OLD', ['Not saved: another page has a newer answer.']]);
      assert.equal(await other.value(notes), 'NEW');

      // Keystroke, reconnect, and a new brief push STILL never overwrite Device B's NEW.
      const rejected = mine.fault('api/draft', 'hold');
      await mine.type('ER');
      await rejected.hit();
      rejected.end();
      await mine.eval(() => window.dispatchEvent(new Event('online')));
      await brief({ headline: 'Pushed after conflict.' });
      await until(() => mine.texts('.headline'), ['Pushed after conflict.']);

      const third = await browser.page(t, url);
      assert.deepEqual([await third.value(notes), await other.value(notes)], ['NEW', 'NEW']);
      assert.equal(await mine.value(notes), 'OLDER');
      assert.deepEqual(await conflict(mine), ['Newer: NEW']);

      // Explicit Keep mine saves OLDER against the latest server revision and syncs to Device B on blur.
      await mine.click('.conflict button', 'Keep mine');
      await until(saved, ['Saved']);
      await until(() => other.texts('.item .saved'), ['Changed on another page. Leave this field to see the change.']);
      await other.eval(() => (document.activeElement as HTMLElement).blur());
      await until(() => other.value(notes), 'OLDER');
      assert.deepEqual(await conflict(mine), []);
    });
  }

  test('"Go to session" on a brief focuses the agent pane, reports gone panes, and hides without a pane', async (t) => {
    const pages = await startPages(t);
    const bin = mkdtempSync(join(tmpdir(), 'browser-pane-'));
    t.after(() => rmSync(bin, { recursive: true, force: true }));
    const calls = join(bin, 'calls.log');
    const herdr = join(bin, 'herdr-app');
    writeFileSync(herdr, `#!/bin/sh\necho "$*" >> "${calls}"\nexit 0\n`);
    chmodSync(herdr, 0o755);
    const pane = { host: 'herdr', id: 't42', label: 'Herdr t42', bin: herdr, raise: ['-b', 'dev.herdr.app'] };

    const url = await pages.briefWith('go-brief', { agentPane: pane }, workstream('a', decision));
    const [desktop, mobile] = await Promise.all([browser.page(t, url), browser.page(t, url, { width: 390 })]);
    for (const page of [desktop, mobile]) {
      assert.deepEqual(await page.texts('.top .pane'), ['Agent pane: Herdr t42 Go to session']);
    }
    await desktop.click('.top .pane .go');
    await until(() => (existsSync(calls) ? readFileSync(calls, 'utf8').trim() : ''), 'do agent.focus --terminal t42');
    assert.deepEqual(await desktop.texts('.top .pane .go'), ['Go to session']);

    writeFileSync(herdr, '#!/bin/sh\nexit 1\n');
    await mobile.click('.top .pane .go');
    await until(() => mobile.texts('.top .pane .go'), ['That pane is gone']);

    // Pushing without a pane hides the button without disturbing typing or caret.
    await desktop.click('[id="a/gate/notes"]');
    await desktop.type('half');
    await desktop.eval(() => (document.activeElement as HTMLTextAreaElement).setSelectionRange(2, 2));
    await pages.brief('go-brief', workstream('a', { ...decision, headline: 'Headless.' }));
    await until(() => desktop.texts('.headline'), ['Headless.']);
    assert.deepEqual(await desktop.texts('.top .pane'), []);
    await until(() => mobile.texts('.top .pane'), []);
    await desktop.type('X');
    assert.deepEqual([await desktop.eval(focused), await desktop.value('[id="a/gate/notes"]'), await desktop.eval(caret)], ['a/gate/notes', 'haXlf', 3]);
  });

  test('a brief without an agent pane loads cleanly with no "Go to session" button', async (t) => {
    const pages = await startPages(t);
    const page = await browser.page(t, await pages.brief('no-pane', workstream('a', decision)));
    assert.deepEqual(await page.texts('.top .pane'), []);
    assert.deepEqual(await page.texts('.go'), []);
  });

  test('brief notifications respect settings, skip load/self-save/routine pushes, and focus on click', async (t) => {
    const pages = await startPages(t);
    const a = (extra = {}) => workstream('a', { ...decision, ...extra });
    const b = (extra = {}) => workstream('b', { status: 'on-track', ...extra });
    const url = await pages.brief('notify-brief', a(), b());
    const page = await browser.page(t, url);

    const installSpy = (permission: string) => page.eval((perm) => {
      const sent: { title: string; body: string; tag: string; closed: boolean; click(): void }[] = [];
      (window as any).__notifs = sent;
      (window as any).__focused = 0;
      window.focus = () => { (window as any).__focused += 1; };
      let hidden = false;
      (window as any).__setHidden = (v: boolean) => { hidden = v; };
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
      class FakeNotification {
        static permission = perm;
        onclick: (() => void) | null = null;
        #entry: typeof sent[number];
        constructor(title: string, options: { body?: string; tag?: string } = {}) {
          const entry = {
            title,
            body: options.body ?? '',
            tag: options.tag ?? '',
            closed: false,
            click: () => { this.onclick?.(); },
          };
          this.#entry = entry;
          sent.push(entry);
        }
        close() { this.#entry.closed = true; }
      }
      Object.defineProperty(window, 'Notification', { configurable: true, writable: true, value: FakeNotification });
    }, permission);

    const notifs = () => page.eval(() => (window as any).__notifs.map(({ title, body, tag, closed }: any) => ({ title, body, tag, closed })));

    await installSpy('granted');
    assert.deepEqual(await notifs(), [], 'no notification on initial load');

    // User draft save and submit never notify, even if hidden.
    await page.click('[id="a/gate/Yes"]');
    await until(() => page.texts('.item .saved'), ['Saved']);
    await page.click('#send .primary');
    await until(() => page.texts('.item[data-state=sent] .state'), ['Sent: Yes']);
    assert.deepEqual(await notifs(), []);

    // Routine push (headline + settled + panel, no new/updated waiting items) never notifies even when hidden.
    await page.eval(() => (window as any).__setHidden(true));
    await pages.brief('notify-brief', a({
      headline: 'Routine update.',
      settled: [{ id: 's1', decision: 'Keep it simple' }],
      questions: [{ ...decision.questions[0], panel: [{ name: 'peer', answer: 'Yes' }] }],
    }), b());
    await until(() => page.texts('.headline'), ['Routine update.']);
    assert.deepEqual(await notifs(), []);

    // Visible tab on the same workstream does not notify on a new item in that workstream.
    await page.eval(() => (window as any).__setHidden(false));
    await pages.brief('notify-brief', a({ actions: [{ id: 'act1', text: 'Do act1.' }] }), b());
    await until(() => page.texts('.item h4'), ['Do act1.', 'Gate?']);
    assert.deepEqual(await notifs(), []);

    // Settings switched off suppresses notification even when hidden.
    await page.eval(() => {
      localStorage.setItem('notifications', 'off');
      (window as any).__setHidden(true);
    });
    await pages.brief('notify-brief', a({ actions: [{ id: 'act1', text: 'Do act1.' }, { id: 'act2', text: 'Do act2.' }] }), b());
    await until(() => page.texts('.item h4'), ['Do act1.', 'Do act2.', 'Gate?']);
    assert.deepEqual(await notifs(), []);

    // Turning notifications back on notifies when hidden on a new waiting item, and click focuses + navigates.
    await page.eval(() => localStorage.setItem('notifications', 'on'));
    await pages.brief('notify-brief', a({ actions: [{ id: 'act1', text: 'Do act1.' }, { id: 'act2', text: 'Do act2.' }] }), b({
      status: 'waiting-on-you',
      actions: [{ id: 'ship', text: 'Ship docs.' }],
    }));
    await until(async () => (await notifs()).length, 1);
    const [first] = await notifs();
    assert.equal(first.title, 'notify-brief: waiting on you');
    assert.equal(first.body, '1 item in b.');
    assert.equal(first.tag, new URL(url).pathname);
    assert.equal(first.closed, false);

    // Clicking the notification focuses the window, switches to #b, and closes it.
    await page.eval(() => (window as any).__notifs[0].click());
    await until(() => page.texts('.workstream h2'), ['b']);
    assert.equal(await page.eval(() => (window as any).__focused), 1);
    assert.equal((await notifs())[0].closed, true);

    // Rewording a previously sent item on a hidden tab notifies too.
    await pages.brief('notify-brief', a({
      questions: [{ ...decision.questions[0], question: 'Reworded gate?' }],
      actions: [{ id: 'act1', text: 'Do act1.' }, { id: 'act2', text: 'Do act2.' }],
    }), b({ status: 'waiting-on-you', actions: [{ id: 'ship', text: 'Ship docs.' }] }));
    await until(async () => (await notifs()).length, 2);
    assert.equal((await notifs())[1].body, '1 item in a.');

    // Visible tab on workstream b notifies when a new waiting item arrives in hidden workstream a.
    await page.eval(() => (window as any).__setHidden(false));
    await pages.brief('notify-brief', a({
      questions: [{ ...decision.questions[0], question: 'Reworded gate?' }],
      actions: [{ id: 'act1', text: 'Do act1.' }, { id: 'act2', text: 'Do act2.' }, { id: 'act3', text: 'Do act3.' }],
    }), b({ status: 'waiting-on-you', actions: [{ id: 'ship', text: 'Ship docs.' }] }));
    await until(async () => (await notifs()).length, 3);
    assert.equal((await notifs())[2].body, '1 item in a.');
    await page.eval(() => (window as any).__notifs[2].click());
    await until(() => page.texts('.workstream h2'), ['a']);

    // Graceful when Notification is denied or absent.
    await page.eval(() => { (window as any).__setHidden(true); (window as any).Notification.permission = 'denied'; });
    await pages.brief('notify-brief', a({ headline: 'Denied.' }), b({ actions: [{ id: 'ship2', text: 'Ship again.' }] }));
    await until(() => page.texts('.headline'), ['Denied.']);
    assert.equal((await notifs()).length, 3);

    await page.eval(() => { delete (window as any).Notification; });
    await pages.brief('notify-brief', a({ headline: 'Absent.' }), b({ actions: [{ id: 'ship3', text: 'Ship third.' }] }));
    await until(() => page.texts('.headline'), ['Absent.']);
  });

  test('a push that comes between a move to another workstream and its hashchange does not undo the move', async (t) => {
    const pages = await startPages(t);
    const push = (headline: string) => pages.brief('moves', workstream('a', { headline }), workstream('b', { ...decision, headline }));
    const url = await push('One.');
    const moves: [string, (page: Page) => Promise<unknown>][] = [
      ['a notification', async (page) => {
        await page.eval(() => {
          Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
          (window as any).Notification = class { static permission = 'granted'; constructor() { (window as any).__sent = this; } close() {} };
        });
        await pages.brief('moves', workstream('a'), workstream('b', { ...decision, actions: [{ id: 'new', text: 'New.' }] }));
        await until(() => page.eval(() => '__sent' in window), true);
        await page.eval(() => (window as any).__sent.onclick());
      }],
      ['the count of what waits', (page) => page.click('.tally .waiting')],
      ['the list', (page) => page.click('#drawer a[href="#b"]')],
    ];
    for (const [name, move] of moves) {
      await push('One.');
      const page = await browser.page(t, `${url}#a`, {
        before: () => addEventListener('hashchange', (e) => {
          if (!e.isTrusted) return;
          e.stopImmediatePropagation();
          (window as any).__held = true;
        }),
      });
      await until(() => page.texts('.workstream h2'), ['a']);
      await move(page);
      await until(() => page.eval(() => (window as any).__held), true);
      await push('Two.');
      await until(() => page.texts('.headline'), ['Two.']);
      await page.eval(() => dispatchEvent(new HashChangeEvent('hashchange')));
      assert.deepEqual([await page.texts('.workstream h2'), await page.eval(() => location.hash)], [['b'], '#b'], name);
      await page.close();
    }
  });

  const tenantCircles = (page: Page) => page.eval(() =>
    [...document.querySelectorAll('#tenants a .circle')].map((el) => el.textContent!.trim()));

  async function threeTenantBriefs(pages: Awaited<ReturnType<typeof startPages>>) {
    const atlas = await pages.briefIn('/projects/atlas', 'atlas-desk', workstream('routing', decision));
    const blog = await pages.briefIn('/projects/blog', 'blog-desk', workstream('posts', decision));
    const shop = await pages.briefIn('/projects/shop', 'shop-desk', workstream('checkout', decision));
    return { atlas, blog, shop };
  }

  test('dragging a tenant circle reorders without navigating, survives reload, syncs via SSE, and normal click still navigates', async (t) => {
    const pages = await startPages(t);
    const { blog, shop } = await threeTenantBriefs(pages);
    const [desktop, phone] = await Promise.all([
      browser.page(t, shop),
      browser.page(t, shop, { width: 390 }),
    ]);
    await until(() => tenantCircles(desktop), ['All', 'AT', 'BL', 'SH']);
    await until(() => tenantCircles(phone), ['All', 'AT', 'BL', 'SH']);

    const shopPath = new URL(shop).pathname;
    await desktop.drag('#tenants a[data-tenant^="shop-"]', '#tenants a[data-tenant^="atlas-"]');
    await until(() => tenantCircles(desktop), ['All', 'SH', 'AT', 'BL']);
    assert.equal(await desktop.eval(() => location.pathname), shopPath, 'drag suppresses link navigation');
    await until(() => tenantCircles(phone), ['All', 'SH', 'AT', 'BL']);

    await desktop.reload();
    await until(() => tenantCircles(desktop), ['All', 'SH', 'AT', 'BL']);

    // Normal click without drag navigates immediately to the clicked tenant.
    const blogTenantPath = new URL('../..', blog).pathname;
    await desktop.click('#tenants a[data-tenant^="blog-"]');
    await desktop.until((prefix) => location.pathname.startsWith(prefix), true, blogTenantPath);
  });

  test('Alt+Arrow keys reorder a focused tenant, keep focus, never move past All, and persist', async (t) => {
    const pages = await startPages(t);
    const { shop } = await threeTenantBriefs(pages);
    const [desktop, other] = await Promise.all([browser.page(t, shop), browser.page(t, shop)]);
    await until(() => tenantCircles(desktop), ['All', 'AT', 'BL', 'SH']);

    await desktop.eval(() => document.querySelector<HTMLElement>('#tenants a[data-tenant^="shop-"]')!.focus());
    await desktop.press('ArrowUp', { alt: true });
    await until(() => tenantCircles(desktop), ['All', 'AT', 'SH', 'BL']);
    assert.match(await desktop.eval(() => (document.activeElement as HTMLElement)?.dataset.tenant ?? ''), /^shop-/);

    await desktop.press('ArrowUp', { alt: true });
    await until(() => tenantCircles(desktop), ['All', 'SH', 'AT', 'BL']);
    await desktop.press('ArrowUp', { alt: true });
    assert.deepEqual(await tenantCircles(desktop), ['All', 'SH', 'AT', 'BL'], 'All stays pinned first');
    assert.match(await desktop.eval(() => (document.activeElement as HTMLElement)?.dataset.tenant ?? ''), /^shop-/);
    await until(() => tenantCircles(other), ['All', 'SH', 'AT', 'BL']);

    await desktop.press('ArrowRight', { alt: true });
    await until(() => tenantCircles(desktop), ['All', 'AT', 'SH', 'BL']);
    await until(() => tenantCircles(other), ['All', 'AT', 'SH', 'BL']);

    await desktop.reload();
    await until(() => tenantCircles(desktop), ['All', 'AT', 'SH', 'BL']);
  });

  test('touch dragging on the mobile horizontal tenant strip reorders and syncs to desktop', async (t) => {
    const pages = await startPages(t);
    const { shop } = await threeTenantBriefs(pages);
    const [phone, desktop] = await Promise.all([
      browser.page(t, shop, { width: 390 }),
      browser.page(t, shop),
    ]);
    await until(() => tenantCircles(phone), ['All', 'AT', 'BL', 'SH']);
    const shopPath = new URL(shop).pathname;

    // A quick touch swipe does not start dragging (leaves native touch scrolling unobstructed).
    await phone.drag('#tenants a[data-tenant^="shop-"]', '#tenants a[data-tenant^="atlas-"]', { touch: true });
    assert.deepEqual(await tenantCircles(phone), ['All', 'AT', 'BL', 'SH']);

    // Holding for a long press activates touch drag to reorder and syncs to desktop.
    await phone.drag('#tenants a[data-tenant^="shop-"]', '#tenants a[data-tenant^="atlas-"]', { touch: true, longPressMs: 320 });
    await until(() => tenantCircles(phone), ['All', 'SH', 'AT', 'BL']);
    assert.equal(await phone.eval(() => location.pathname), shopPath, 'touch drag suppresses tap navigation');
    await until(() => tenantCircles(desktop), ['All', 'SH', 'AT', 'BL']);
  });

  test('SSE refresh during active drag does not clobber drag, and failed save re-syncs from server', async (t) => {
    const pages = await startPages(t);
    const { shop } = await threeTenantBriefs(pages);
    const desktop = await browser.page(t, shop);
    await until(() => tenantCircles(desktop), ['All', 'AT', 'BL', 'SH']);

    const held = await desktop.drag('#tenants a[data-tenant^="shop-"]', '#tenants a[data-tenant^="atlas-"]', { hold: true });
    await until(() => tenantCircles(desktop), ['All', 'SH', 'AT', 'BL']);
    assert.deepEqual(
      await desktop.eval(() => [
        document.querySelector('#tenants')!.hasAttribute('data-dragging'),
        document.querySelector('#tenant-drag-ghost') !== null,
        document.querySelector('#tenants a.drag-slot')?.getAttribute('data-tenant')?.startsWith('shop-') ?? false,
      ]),
      [true, true, true],
    );

    // Push a brief update mid-drag so SSE `links` arrives and triggers refreshPages().
    await pages.briefIn('/projects/shop', 'shop-desk', workstream('checkout', { ...decision, headline: 'Updated mid-drag.' }));
    await until(() => desktop.texts('.headline'), ['Updated mid-drag.']);
    assert.equal(await desktop.eval(() => document.querySelector('#tenants')!.hasAttribute('data-dragging')), true);
    assert.deepEqual(await tenantCircles(desktop), ['All', 'SH', 'AT', 'BL']);

    // Fail the reorder POST on drop and confirm the rail re-syncs cleanly back to the server order.
    const failed = desktop.fault('api/tenants/order', 500);
    await held.release();
    await failed.hit();
    await until(() => tenantCircles(desktop), ['All', 'AT', 'BL', 'SH']);
    assert.equal(await desktop.eval(() => document.querySelector('#tenant-drag-ghost')), null);
  });

  test('an older server without a reorder link disables tenant dragging cleanly', async (t) => {
    const pages = await startPages(t);
    const { shop } = await threeTenantBriefs(pages);
    const desktop = await browser.page(t, shop);
    await until(() => tenantCircles(desktop), ['All', 'AT', 'BL', 'SH']);

    await desktop.eval(() => {
      const real = window.fetch;
      window.fetch = async (...args) => {
        const res = await real(...args);
        if (!String(args[0]).endsWith('api/tenants')) return res;
        return Response.json(await res.json());
      };
    });
    await pages.briefIn('/projects/shop', 'shop-desk', workstream('checkout', { ...decision, headline: 'Older server.' }));
    await until(() => desktop.texts('.headline'), ['Older server.']);
    await desktop.until(() => document.querySelector('#tenants')!.hasAttribute('data-reorder'), false);
    await desktop.drag('#tenants a[data-tenant^="shop-"]', '#tenants a[data-tenant^="atlas-"]');
    assert.deepEqual(await tenantCircles(desktop), ['All', 'AT', 'BL', 'SH']);
  });

  test('a single in-flight tenant reorder flushes via sendBeacon on pagehide', async (t) => {
    const pages = await startPages(t);
    const { shop } = await threeTenantBriefs(pages);
    const desktop = await browser.page(t, shop);
    await until(() => tenantCircles(desktop), ['All', 'AT', 'BL', 'SH']);

    await desktop.eval(() => {
      (window as any).__beacons = [];
      const realBeacon = navigator.sendBeacon.bind(navigator);
      navigator.sendBeacon = (url: string | URL, data?: BodyInit | null) => {
        (window as any).__beacons.push(String(url));
        return realBeacon(url, data);
      };
    });

    assert.throws(() => desktop.fault('api/tenants/order', 'hang' as never), TypeError);
    const hung = desktop.fault('api/tenants/order', 'hold');
    await desktop.drag('#tenants a[data-tenant^="shop-"]', '#tenants a[data-tenant^="atlas-"]');
    await hung.hit();
    await desktop.eval(() => window.dispatchEvent(new Event('pagehide')));
    const beacons = await desktop.eval(() => (window as any).__beacons as string[]);
    assert.equal(beacons.length, 1);
    assert.ok(beacons[0].endsWith('/api/tenants/order'));

    const fresh = await browser.page(t, shop);
    await until(() => tenantCircles(fresh), ['All', 'SH', 'AT', 'BL']);
  });

  test('attachments on a brief work via picker, paste and drop, survive pushes and rewords, and never reuse numbers', async (t) => {
    const pages = await startPages(t);
    const shotBytes = [...png(40, 30, 77)];
    const brief = (extra = {}) => pages.brief('attach-brief', workstream('a', {
      ...decision,
      actions: [{ id: 'send', text: 'Send it.' }],
      concerns: [{ id: 'risk', level: 'low', title: 'Risk', proposal: 'Wait.' }],
      ...extra,
    }));
    const url = await brief();
    const [desktop, mobile] = await Promise.all([browser.page(t, url), browser.page(t, url, { width: 390 })]);

    // 1. Attach image via file picker on the question (with NO pick -> counts as 1 answer!).
    await desktop.eval((bytes) => {
      const input = document.querySelector<HTMLInputElement>('.item:has([id="a/gate/notes"]) input[type=file]')!;
      const dt = new DataTransfer();
      dt.items.add(new File([new Uint8Array(bytes)], 'shot.png', { type: 'image/png' }));
      input.files = dt.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }, shotBytes);
    await until(() => desktop.value('[id="a/gate/notes"]'), '[Image #1] ');
    await until(() => desktop.texts('.item:has([id="a/gate/notes"]) .chip a'), ['[Image #1]']);
    await until(() => mobile.texts('.item:has([id="a/gate/notes"]) .chip a'), ['[Image #1]']);
    await until(() => label(desktop), ['Submit 1 answer']);

    // Image thumbnail loads cleanly inside the chip.
    await desktop.until(() => {
      const img = document.querySelector<HTMLImageElement>('.item:has([id="a/gate/notes"]) .chip img');
      return Boolean(img?.complete && img.naturalWidth === 40);
    }, true);

    // 2. Paste screenshot into action notes, then drag-and-drop a text file onto concern notes.
    await desktop.click('[id="a/send/notes"]');
    await desktop.eval((bytes) => {
      const ta = document.getElementById('a/send/notes')!;
      const dt = new DataTransfer();
      dt.items.add(new File([new Uint8Array(bytes)], 'paste.png', { type: 'image/png' }));
      ta.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    }, shotBytes);
    await until(() => desktop.value('[id="a/send/notes"]'), '[Image #2] ');

    await desktop.eval(() => {
      const ta = document.getElementById('a/risk/notes')!;
      const dt = new DataTransfer();
      dt.items.add(new File(['trace line'], 'trace.txt', { type: 'text/plain' }));
      ta.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true }));
    });
    await desktop.until(() => document.getElementById('a/risk/notes')!.classList.contains('dropping'), true);
    await desktop.eval(() => {
      const ta = document.getElementById('a/risk/notes')!;
      const dt = new DataTransfer();
      dt.items.add(new File(['trace line'], 'trace.txt', { type: 'text/plain' }));
      ta.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
    });
    await until(() => desktop.value('[id="a/risk/notes"]'), '[File #3: trace.txt] ');
    assert.equal(await desktop.eval(() => document.getElementById('a/risk/notes')!.classList.contains('dropping')), false);

    // 3. Remove the concern attachment via the chip remove button -> returns focus to textarea and drops Submit count.
    await desktop.click('.item:has([id="a/risk/notes"]) .chip-remove');
    await until(() => desktop.value('[id="a/risk/notes"]'), '');
    assert.equal(await desktop.eval(focused), 'a/risk/notes');
    assert.deepEqual(await desktop.texts('.item:has([id="a/risk/notes"]) .chip'), []);
    await until(() => label(desktop), ['Submit 2 answers']);

    // 4. While typing in question notes, a brief push (including rewording!) keeps focus, caret, text and chip intact.
    await desktop.click('[id="a/gate/notes"]');
    await desktop.type('check');
    await desktop.eval(() => (document.activeElement as HTMLTextAreaElement).setSelectionRange(13, 13));
    await brief({
      headline: 'Reworded.',
      questions: [{ ...decision.questions[0], question: 'Updated gate?' }],
    });
    await until(() => desktop.texts('.headline'), ['Reworded.']);
    await desktop.type('!');
    const place = await desktop.eval(() => {
      const el = document.activeElement as HTMLTextAreaElement;
      return [el.id, el.value, el.selectionStart];
    });
    assert.deepEqual(place, ['a/gate/notes', '[Image #1] ch!eck', 14]);
    await until(() => desktop.texts('.item:has([id="a/gate/notes"]) .chip a'), ['[Image #1]']);

    // 5. Paste onto overall notes, submit, and verify attachments on disk.
    await desktop.click('#overall-notes');
    await desktop.eval(() => {
      const ta = document.getElementById('overall-notes')!;
      const dt = new DataTransfer();
      dt.items.add(new File(['whole'], 'whole.txt', { type: 'text/plain' }));
      ta.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    });
    await until(() => desktop.value('#overall-notes'), '[File #4: whole.txt] ');
    await desktop.click('#send .primary');
    await until(() => desktop.texts('.item[data-state=sent] .state'), [
      'Sent: [Image #2]',
      'Sent: [Image #1] ch!eck',
    ]);
    await until(() => desktop.value('#overall-notes'), '');

    const { submission: sub1 } = pages.submission('attach-brief', 1);
    assert.equal(sub1.attachments.length, 1);
    assert.equal(readFileSync(sub1.attachments[0].path, 'utf8'), 'whole');
    const [ws1] = sub1.workstreams;
    assert.equal(ws1.answers[0].attachments.length, 1);
    assert.deepEqual([...readFileSync(ws1.answers[0].attachments[0].path)], shotBytes);
    assert.equal(ws1.actions[0].attachments.length, 1);
    assert.deepEqual([...readFileSync(ws1.actions[0].attachments[0].path)], shotBytes);

    // 6. After a new brief push and submission, the next attachment number is #5 (never reused!).
    await brief({ headline: 'Next round.' });
    await until(() => desktop.texts('.headline'), ['Next round.']);
    await desktop.eval((bytes) => {
      const input = document.querySelector<HTMLInputElement>('.item:has([id="a/risk/notes"]) input[type=file]')!;
      const dt = new DataTransfer();
      dt.items.add(new File([new Uint8Array(bytes)], 'next.png', { type: 'image/png' }));
      input.files = dt.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }, shotBytes);
    await until(() => desktop.value('[id="a/risk/notes"]'), '[Image #5] ');
  });

  test('a brief draws cleanly from a server that has no attach link', async (t) => {
    const pages = await startPages(t);
    const brief = (id: string) => pages.brief('older-attach', workstream(id, decision));
    const page = await browser.page(t, await brief('now'));
    assert.equal((await page.texts('button.attach')).length, 2);

    await page.eval(() => {
      const real = window.fetch;
      window.fetch = async (...args) => {
        const res = await real(...args);
        if (!String(args[0]).endsWith('api/view')) return res;
        const { links: { attach, ...links }, ...view } = await res.json();
        return Response.json({ ...view, links });
      };
    });
    await brief('later');
    await until(() => page.texts('.workstream h2'), ['later']);
    assert.deepEqual(await page.texts('button.attach'), []);
    assert.deepEqual(await page.texts('.drop-hint'), []);

    // Pasting a file without attach link does nothing and throws no error.
    await page.click('[id="later/gate/notes"]');
    await page.eval(() => {
      const ta = document.getElementById('later/gate/notes')!;
      const dt = new DataTransfer();
      dt.items.add(new File(['x'], 'a.txt', { type: 'text/plain' }));
      ta.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    });
    assert.equal(await page.value('[id="later/gate/notes"]'), '');
  });

  test('brief saves retry automatically after transient faults and lost replies without false conflicts', async (t) => {
    const pages = await startPages(t);
    const url = await pages.brief('retry-brief', workstream('a', decision));
    const [mine, other] = await Promise.all([browser.page(t, url), browser.page(t, url, { width: 390 })]);
    const notes = '[id="a/gate/notes"]';

    // 1. Transient 502 on item draft retries automatically without user typing again.
    const badGateway = mine.fault('api/draft', 502);
    await mine.click(notes);
    await mine.type('auto');
    await badGateway.hit();
    await until(() => mine.texts('.item .saved'), ['Not saved: refused']);
    await until(() => mine.texts('.item .saved'), ['Saved']);
    await until(() => other.value(notes), 'auto');
    assert.deepEqual(await conflict(mine), []);

    // 2. Lost reply followed by more typing causes zero false conflict and preserves caret.
    const lostReply = mine.fault('api/draft', 'lost-reply');
    await mine.type('1');
    await lostReply.hit();
    await until(() => other.value(notes), 'auto1');
    const offline = mine.fault('api/draft', 'lost-request');
    await mine.type('2');
    await offline.hit();
    await mine.type('3');
    await until(() => other.value(notes), 'auto123');
    await until(() => mine.texts('.item .saved'), ['Saved']);
    assert.deepEqual(await conflict(mine), []);
    assert.equal(await mine.eval(caret), 7);

    // 3. Transient 503 on overall submission note retries automatically and syncs.
    const noteFault = mine.fault('api/note', 503);
    await mine.click('#overall-notes');
    await mine.type('whole');
    await noteFault.hit();
    await until(() => mine.texts('#overall .saved'), ['Not saved: refused']);
    await until(() => mine.texts('#overall .saved'), ['Saved']);
    await until(() => other.value('#overall-notes'), 'whole');
  });

  test('brief conflicts support Take theirs and Keep mine across items, edits, vetoes and overall notes, and block Submit until resolved', async (t) => {
    const pages = await startPages(t);
    const url = await pages.brief(
      'resolve-brief',
      workstream('a', {
        ...decision,
        actions: [{ id: 'send', text: 'Send it.', message: 'Original' }],
        settled: [{ id: 's1', decision: 'Drop retries', reason: 'Unused.' }],
      }),
      workstream('b', decision),
    );
    const [mine, other] = await Promise.all([browser.page(t, url), browser.page(t, url, { width: 390 })]);

    const serverView = async () => (await fetch(`${url}api/view`)).json();

    // 1. Conflict on action edited message -> resolve with Take theirs.
    await mine.click('button', 'Edit');
    const editOffline = mine.fault('api/draft', 'lost-request', Infinity);
    await mine.type(' mine');
    await editOffline.hit();
    await other.click('button', 'Edit');
    await other.type(' theirs');
    await other.click('button', 'Finish editing');
    await until(async () => (await serverView()).drafts['a/send']?.edit?.text, 'Original theirs');
    editOffline.end();
    await until(() => mine.texts('.item:has([id="a/send/summary"]) .conflict .newer'), ['Newer: Original theirs']);

    // Collapse the conflicted item and switch to workstream b; Submit must refuse, switch back, open it and focus the conflict!
    await mine.click('[id="a/send/summary"]');
    await mine.eval(() => { location.hash = 'b'; });
    await until(() => mine.texts('.workstream h2'), ['b']);
    await mine.click('[id="b/gate/Yes"]');
    await until(() => mine.texts('#send .primary'), ['Submit 1 answer']);
    await mine.click('#send .primary');
    await until(() => mine.texts('#send .count'), ['Not submitted: choose an answer for Send it.']);
    await until(() => mine.texts('.workstream h2'), ['a']);
    assert.equal(await mine.eval(focused), 'conflict');

    // Take theirs adopts Device B's message and clears conflict.
    await mine.click('.conflict button', 'Take theirs');
    await until(() => conflict(mine), []);
    assert.equal(await mine.value('[id="a/send/message"]'), 'Original theirs');

    // 2. Conflict on settled veto reason -> resolve with Keep mine and sync to Device B.
    await other.click('[id="a/settled/s1/veto"]');
    await other.type('other reason');
    await until(() => mine.value('[id="a/settled/s1/notes"]'), 'other reason');
    const vetoOffline = mine.fault('api/draft', 'lost-request', Infinity);
    await mine.click('[id="a/settled/s1/notes"]');
    await mine.type(' + mine');
    await vetoOffline.hit();
    await other.click('[id="a/settled/s1/notes"]');
    await other.type(' + theirs');
    await until(async () => (await serverView()).drafts['a/settled/s1']?.notes, 'other reason + theirs');
    vetoOffline.end();
    await until(() => mine.texts('.settled .conflict .newer'), ['Newer: other reason + theirs']);
    await mine.click('.settled .conflict button', 'Keep mine');
    await until(() => other.texts('.settled .saved'), ['Changed on another page. Leave this field to see the change.']);
    await other.eval(() => (document.activeElement as HTMLElement).blur());
    await until(() => other.value('[id="a/settled/s1/notes"]'), 'other reason + mine');
    assert.deepEqual(await conflict(mine), []);

    // 3. Conflict on overall submission note -> resolve with Take theirs, then Submit succeeds cleanly!
    const overallOffline = mine.fault('api/note', 'lost-request', Infinity);
    await mine.click('#overall-notes');
    await mine.type('mine overall');
    await overallOffline.hit();
    await other.click('#overall-notes');
    await other.type('theirs overall');
    await until(async () => (await serverView()).notes, 'theirs overall');
    overallOffline.end();
    await until(() => mine.texts('#overall .conflict .newer'), ['Newer: theirs overall']);
    await mine.click('#send .primary');
    await until(() => mine.texts('#send .count'), ['Not submitted: choose an answer for the submission note']);
    await mine.click('#overall .conflict button', 'Take theirs');
    await until(() => conflict(mine), []);
    assert.equal(await mine.value('#overall-notes'), 'theirs overall');

    await mine.click('#send .primary');
    await until(() => mine.value('#overall-notes'), '');
    await other.eval(() => (document.activeElement as HTMLElement).blur());
    await until(() => other.value('#overall-notes'), '');
  });

  test('non-conflicting items on a brief keep saving normally without losing focus, caret, draft or attachments', async (t) => {
    const pages = await startPages(t);
    const shotBytes = [...png(20, 15, 99)];
    const [gate] = decision.questions;
    const url = await pages.brief('non-conflict', workstream('a', {
      questions: [gate, { ...gate, id: 'other', header: 'Other', question: 'Other?' }],
    }));
    const [mine, other] = await Promise.all([browser.page(t, url), browser.page(t, url)]);

    // Trigger conflict on gate.
    const offline = mine.fault('api/draft', 'lost-request', Infinity);
    await mine.click('[id="a/gate/notes"]');
    await mine.type('mine');
    await offline.hit();
    await other.click('[id="a/gate/notes"]');
    await other.type('theirs');
    await until(async () => (await (await fetch(`${url}api/view`)).json()).drafts['a/gate']?.notes, 'theirs');
    offline.end();
    await until(() => conflict(mine), ['Newer: theirs']);

    // While gate is conflicted, edit + attach on the second item without losing focus, caret or attachment.
    await mine.click('[id="a/other/notes"]');
    await mine.type('hello world');
    await mine.eval(() => (document.activeElement as HTMLTextAreaElement).setSelectionRange(5, 5));
    await mine.eval((bytes) => {
      const ta = document.getElementById('a/other/notes')!;
      const dt = new DataTransfer();
      dt.items.add(new File([new Uint8Array(bytes)], 'ok.png', { type: 'image/png' }));
      ta.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    }, shotBytes);
    await until(() => other.value('[id="a/other/notes"]'), 'hello [Image #1] world');
    await until(() => mine.texts('.item:has([id="a/other/notes"]) .saved'), ['Saved']);
    await until(() => other.texts('.item:has([id="a/other/notes"]) .chip a'), ['[Image #1]']);
    assert.equal(await mine.eval(focused), 'a/other/notes');
    assert.equal(await mine.eval(caret), 16);
    // Gate stays conflicted with its unsaved text intact.
    assert.equal(await mine.value('[id="a/gate/notes"]'), 'mine');
    assert.deepEqual(await conflict(mine), ['Newer: theirs']);
  });

  test('clearing a reopened sent answer field by field and picking again on one tab causes no false conflict', async (t) => {
    const pages = await startPages(t);
    const url = await pages.brief('reopen-clear', workstream('a', decision));
    const page = await browser.page(t, url);
    const notes = '[id="a/gate/notes"]';

    await page.click('[id="a/gate/Yes"]');
    await page.click(notes);
    await page.type('orig');
    await page.click('#send .primary');
    await until(() => page.texts('.item[data-state=sent] .state'), ['Sent: Yes · orig']);

    await page.click('[id="a/gate/summary"]');
    await page.click('button', 'Change');
    await until(() => page.texts('.item .saved'), ['Saved']);
    await page.click('button', 'Clear selection');
    await until(() => page.texts('.item .saved'), ['Saved']);
    await page.click(notes);
    await page.eval((s) => (document.querySelector(s) as HTMLTextAreaElement).select(), notes);
    await page.press('Backspace');
    assert.equal(await page.value(notes), '');
    await until(async () => (await (await fetch(`${url}api/view`)).json()).drafts['a/gate'], undefined);

    // Picking another option after the all-blank draft deleted desk.drafts must save cleanly with zero conflict.
    await page.click('[id="a/gate/No"]');
    await until(async () => (await (await fetch(`${url}api/view`)).json()).drafts['a/gate'], { picked: ['No'], notes: '' });
    await until(() => page.texts('.item .saved'), ['Saved']);
    assert.deepEqual(await conflict(page), []);
    assert.equal(await page.eval(() => (document.getElementById('a/gate/No') as HTMLInputElement).checked), true);
  });

  test('reconnecting after clearing a reopened pick does not overwrite another device\'s newly submitted pick', async (t) => {
    const pages = await startPages(t);
    const url = await pages.brief('reconnect-submit', workstream('a', decision));
    const [mine, other] = await Promise.all([browser.page(t, url), browser.page(t, url)]);
    const notes = '[id="a/gate/notes"]';

    await mine.click('[id="a/gate/Yes"]');
    await mine.click(notes);
    await mine.type('orig');
    await mine.click('#send .primary');
    for (const p of [mine, other]) await until(() => p.texts('.item[data-state=sent] .state'), ['Sent: Yes · orig']);

    await mine.click('[id="a/gate/summary"]');
    await mine.click('button', 'Change');
    await until(() => mine.texts('.item .saved'), ['Saved']);
    await mine.click('button', 'Clear selection');
    await until(() => mine.texts('.item .saved'), ['Saved']);
    await until(() => other.eval(() => !(document.getElementById('a/gate/Yes') as HTMLInputElement).checked), true);

    // Device A goes offline and edits notes while Device B picks No and submits.
    const offline = mine.fault('api/draft', 'lost-request', Infinity);
    await mine.click(notes);
    await mine.type(' offline');
    await offline.hit();
    await until(() => mine.texts('.item .saved'), ['Not saved: Failed to fetch']);

    await other.click('[id="a/gate/No"]');
    await other.click('#send .primary');
    await until(() => other.texts('.item[data-state=sent] .state'), ['Sent: No · orig']);

    // Reconnect: Device A adopts Device B's submitted No and saves its own notes without overwriting No with [].
    offline.end();
    await mine.eval(() => window.dispatchEvent(new Event('online')));
    await until(() => mine.texts('.item .saved'), ['Saved']);
    assert.deepEqual(await conflict(mine), []);
    assert.equal(await mine.eval(() => (document.getElementById('a/gate/No') as HTMLInputElement).checked), true);
    assert.deepEqual((await (await fetch(`${url}api/view`)).json()).drafts['a/gate'], { picked: ['No'], notes: 'orig offline' });
    await until(() => other.value(notes), 'orig offline');
    assert.equal(await other.eval(() => (document.getElementById('a/gate/No') as HTMLInputElement).checked), true);
  });

  test('Take theirs after offline Change re-locks without reopening on other devices, and keeps focus inside settled vetoes', async (t) => {
    const pages = await startPages(t);
    const url = await pages.brief('relock-focus', workstream('a', {
      ...decision,
      settled: [
        { id: 's1', decision: 'Drop retries', reason: 'Unused.' },
        { id: 's2', decision: 'Rename flag', reason: 'Clearer.' },
      ],
    }));
    const [mine, other] = await Promise.all([browser.page(t, url), browser.page(t, url)]);
    const serverView = async () => (await fetch(`${url}api/view`)).json();
    const goOffline = () => {
      const draft = mine.fault('api/draft', 'lost-request', Infinity);
      const view = mine.fault('api/view', 'lost-request', Infinity);
      return { hit: () => draft.hit(), end: () => { draft.end(); view.end(); } };
    };

    // 1. Offline Change on a submitted question -> Take theirs re-locks cleanly without saving a new draft.
    await mine.click('[id="a/gate/Yes"]');
    await mine.click('[id="a/gate/notes"]');
    await mine.type('orig');
    await mine.click('#send .primary');
    for (const p of [mine, other]) await until(() => p.texts('.item[data-state=sent] .state'), ['Sent: Yes · orig']);

    await mine.click('[id="a/gate/summary"]');
    const qOffline = goOffline();
    await mine.click('.item button', 'Change');
    await mine.click('[id="a/gate/notes"]');
    await mine.type(' mine');
    await qOffline.hit();

    await other.click('[id="a/gate/summary"]');
    await other.click('.item button', 'Change');
    await other.click('[id="a/gate/notes"]');
    await other.type(' theirs');
    await other.click('#send .primary');
    await until(() => other.texts('.item[data-state=sent] .state'), ['Sent: Yes · orig theirs']);

    qOffline.end();
    await mine.eval(() => window.dispatchEvent(new Event('online')));
    await until(() => mine.texts('.item .conflict .newer'), ['Newer: orig theirs']);
    await mine.click('.item .conflict button', 'Take theirs');
    await until(() => conflict(mine), []);
    await until(() => mine.texts('.item[data-state=sent] .state'), ['Sent: Yes · orig theirs']);
    assert.equal((await serverView()).drafts['a/gate'], undefined);
    assert.deepEqual(await other.texts('.item[data-state=sent] .state'), ['Sent: Yes · orig theirs']);

    // 2. Settled veto re-locked by Take theirs -> re-locks cleanly and moves focus to its Change button.
    await mine.click('[id="a/settled/s1/veto"]');
    await mine.type('orig');
    await mine.click('#send .primary');
    const s1Sent = 'Vetoed Drop retries — Unused. ✓ Sent. Your reason: orig Change';
    for (const p of [mine, other]) await until(async () => (await vetoes(p))[0], s1Sent);

    const s1Offline = goOffline();
    await mine.click('[id="a/settled/s1/change"]');
    await mine.click('[id="a/settled/s1/notes"]');
    await mine.type(' mine');
    await s1Offline.hit();

    await other.click('[id="a/settled/s1/change"]');
    await other.click('[id="a/settled/s1/notes"]');
    await other.type(' theirs');
    await other.click('#send .primary');
    const s1Updated = 'Vetoed Drop retries — Unused. ✓ Sent. Your reason: orig theirs Change';
    await until(async () => (await vetoes(other))[0], s1Updated);

    s1Offline.end();
    await mine.eval(() => window.dispatchEvent(new Event('online')));
    await until(() => mine.texts('.settled .conflict .newer'), ['Newer: orig theirs']);
    await mine.click('.settled .conflict button', 'Take theirs');
    await until(() => conflict(mine), []);
    await until(async () => (await vetoes(mine))[0], s1Updated);
    assert.equal((await serverView()).drafts['a/settled/s1'], undefined);
    assert.equal(await mine.eval(focused), 'a/settled/s1/change');

    // 3. Settled veto unvetoed with no reason by Take theirs -> hides textarea, moves focus to Veto, and does not save on blur.
    await mine.click('[id="a/settled/s2/veto"]');
    await mine.type('orig');
    await until(() => other.value('[id="a/settled/s2/notes"]'), 'orig');

    const s2Offline = goOffline();
    await mine.click('[id="a/settled/s2/notes"]');
    await mine.type(' mine');
    await s2Offline.hit();

    await other.click('[id="a/settled/s2/notes"]');
    await other.eval(() => (document.getElementById('a/settled/s2/notes') as HTMLTextAreaElement).select());
    await other.press('Backspace');
    await other.click('[id="a/settled/s2/veto"]');
    await until(async () => (await serverView()).drafts['a/settled/s2'], undefined);

    s2Offline.end();
    await mine.eval(() => window.dispatchEvent(new Event('online')));
    await until(() => mine.texts('.settled .conflict .newer'), ['Newer: no text']);
    await mine.until(() => (document.getElementById('a/settled/s2/veto') as HTMLInputElement).checked, false);
    await mine.eval(() => {
      const orig = window.fetch;
      (window as any).__draftPosts = 0;
      window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
        const href = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
        if (href.endsWith('/api/draft')) (window as any).__draftPosts += 1;
        return orig(input, init);
      };
    });
    await mine.click('.settled .conflict button', 'Take theirs');
    await until(() => conflict(mine), []);
    assert.equal(await mine.eval(() => (window as any).__draftPosts), 0);
    assert.equal(await mine.eval(() => document.getElementById('a/settled/s2/notes')!.hidden), true);
    assert.equal(await mine.eval(focused), 'a/settled/s2/veto');
  });

  test('a 409 from a newly created draft on another field auto-retries a non-conflicting note save', async (t) => {
    const pages = await startPages(t);
    const url = await pages.brief('retry-on-draft-change', workstream('a', decision));
    const [mine, other] = await Promise.all([browser.page(t, url), browser.page(t, url)]);
    const notes = '[id="a/gate/notes"]';

    await mine.click('[id="a/gate/Yes"]');
    await mine.click(notes);
    await mine.type('orig');
    await mine.click('#send .primary');
    for (const p of [mine, other]) await until(() => p.texts('.item[data-state=sent] .state'), ['Sent: Yes · orig']);

    await mine.click('[id="a/gate/summary"]');
    await mine.click('button', 'Change');
    await until(() => mine.texts('.item .saved'), ['Saved']);
    await mine.click('button', 'Clear selection');
    await until(() => mine.texts('.item .saved'), ['Saved']);
    await mine.click(notes);
    await mine.eval((s) => (document.querySelector(s) as HTMLTextAreaElement).select(), notes);
    await mine.press('Backspace');
    await until(async () => (await (await fetch(`${url}api/view`)).json()).drafts['a/gate'], undefined);
    await until(() => mine.texts('.item .saved'), ['Saved']);
    await until(() => other.texts('.item[data-state=sent] .state'), ['Sent: Yes · orig']);

    const hideView = mine.fault('api/view', 'lost-request', Infinity);
    await other.click('[id="a/gate/summary"]');
    await other.click('button', 'Change');
    await other.click('[id="a/gate/No"]');
    await until(async () => (await (await fetch(`${url}api/view`)).json()).drafts['a/gate'], { picked: ['No'], notes: 'orig' });

    const firstSave = mine.fault('api/draft', 'hold', 1);
    await mine.click(notes);
    await mine.type('mine');
    await firstSave.hit();
    hideView.end();
    firstSave.end();

    await until(() => mine.texts('.item .saved'), ['Saved']);
    assert.deepEqual(await conflict(mine), []);
    assert.deepEqual((await (await fetch(`${url}api/view`)).json()).drafts['a/gate'], { picked: ['No'], notes: 'mine' });
    assert.equal(await mine.eval(() => (document.getElementById('a/gate/No') as HTMLInputElement).checked), true);
  });

  test('Grill desktop parity: h1, landmarks, settled h3 and veto aria-label, desktop Attach + chips remove, keyboard Move, closed-round paste, and unified conflict copy', async (t) => {
    const pages = await startPages(t);
    const url = await pages.round('retry-design', {
      ...questions('a'),
      settledHeading: 'Settled in review',
      settled: [{ id: 'S1', decision: 'Use backoff', reason: 'Avoids spikes.' }],
    });
    const [page, other] = await Promise.all([browser.page(t, url), browser.page(t, url)]);

    // Semantic structure: topic <h1>, #page-header/#drawer-toggle outside <nav>, skip link, real settled <h3>, veto aria-label, and intact #tenants styles.
    assert.deepEqual(await page.texts('main h1'), ['retry-design']);
    assert.deepEqual(await page.eval(() => [
      document.querySelector('a.skip-link')?.getAttribute('href'),
      document.querySelector('nav[aria-label="Sessions"] #page-header'),
      document.querySelector('nav[aria-label="Sessions"] #drawer-toggle'),
      document.querySelector('.settled-heading')?.tagName,
      document.querySelector('.veto-reason')?.getAttribute('aria-label'),
      Boolean(document.querySelector('.veto-reason')?.getAttribute('aria-describedby')),
    ]), ['#main', null, null, 'H3', 'Why veto it?', true]);
    await until(() => page.eval(() => document.querySelector('#tenants a') !== null), true);
    const grillTenantStyle = await page.eval(() => {
      const a = document.querySelector('#tenants a')!;
      const probe = document.createElement('span');
      probe.style.color = 'var(--editor)';
      document.body.append(probe);
      const editorColor = getComputedStyle(probe).color;
      probe.remove();
      const cs = getComputedStyle(a);
      return { display: cs.display, color: cs.color, editorColor };
    });
    assert.equal(grillTenantStyle.display, 'grid');
    assert.equal(grillTenantStyle.color, grillTenantStyle.editorColor);

    // Attach button is visible on desktop, and AttachmentChips supports clickable link + remove x.
    assert.equal(await page.eval(() => document.querySelector('.question .attach')!.checkVisibility()), true);
    await page.click(NOTES);
    await page.eval((selector) => {
      const ta = document.querySelector(selector)!;
      const dt = new DataTransfer();
      dt.items.add(new File(['hello'], 'note.txt', { type: 'text/plain' }));
      ta.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    }, NOTES);
    await until(() => page.texts('.chip a span'), ['[File #1: note.txt]']);
    assert.match(await page.eval(() => document.querySelector<HTMLAnchorElement>('.chip a')!.getAttribute('href') ?? ''), /api\/file/);
    await page.click('.chip-remove');
    await until(() => page.texts('.chip'), []);
    await until(() => page.value(NOTES), '');
    await until(() => other.value(NOTES), '');
    await until(() => page.texts('.question .saved'), ['Saved']);

    // Conflict copy matches Briefs ("Keep mine", "Take theirs").
    const offline = page.fault('api/draft', 'lost-request', Infinity);
    await page.click(NOTES);
    await page.type('mine');
    await offline.hit();
    await other.click(NOTES);
    await other.type('theirs');
    await until(() => pages.draft('retry-design', 'a').notes, 'theirs');
    offline.end();
    await until(() => page.texts('.conflict button'), ['Keep mine', 'Take theirs']);
    await page.click('.conflict button', 'Take theirs');
    await until(() => conflict(page), []);

    // Submit closes the round; pasting into a closed round does not throw; keyboard focus reveals .move on desktop.
    await page.click('.actions .primary');
    await page.until(() => document.querySelector('.fold') !== null, true);
    await page.click('.fold');
    await page.eval((selector) => {
      const ta = document.querySelector(selector)!;
      const dt = new DataTransfer();
      dt.items.add(new File(['nope'], 'closed.txt', { type: 'text/plain' }));
      ta.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    }, NOTES);
    assert.equal(await page.value(NOTES), 'theirs');

    const sessionLink = `#drawer a[href="${new URL(url).hash}"]`;
    await page.eval((sel) => document.querySelector<HTMLElement>(sel)!.focus(), sessionLink);
    await page.until(() => document.querySelector('.move')?.checkVisibility() ?? false, true);
    await page.click('.move');
    await until(() => page.texts('[data-group="done"] summary'), ['Done 1']);
  });

  test('mobile shows active tenant name visibly, allows native touch-action auto on tenant rail, and preserves Brief details state with active-only DOM + conflict border + overall held protection', async (t) => {
    const pages = await startPages(t);
    const { shop } = await threeTenantBriefs(pages);
    await pages.briefIn(
      '/projects/shop',
      'shop-desk',
      workstream('a', {
        ...decision,
        progress: { inFlight: ['Building feature'], done: [], waitingOnOthers: [] },
      }),
      workstream('b', decision),
    );
    const [phone, desktop] = await Promise.all([
      browser.page(t, shop, { width: 390 }),
      browser.page(t, shop),
    ]);

    // Mobile shows the active tenant name visibly, keeps tenant rail styles intact (not beaten by drawer rules), and keeps touch-action: auto.
    await until(() => phone.texts('#tenant'), ['shop']);
    assert.equal(await phone.eval(() => document.querySelector('#tenant')!.checkVisibility()), true);
    const tenantRailStyle = await desktop.eval(() => {
      const a = document.querySelector('#tenants a[data-tenant]')!;
      const probe = document.createElement('span');
      probe.style.color = 'var(--editor)';
      document.body.append(probe);
      const editorColor = getComputedStyle(probe).color;
      probe.remove();
      const cs = getComputedStyle(a);
      return { display: cs.display, color: cs.color, editorColor, touchAction: cs.touchAction };
    });
    assert.equal(tenantRailStyle.display, 'grid');
    assert.equal(tenantRailStyle.color, tenantRailStyle.editorColor);
    assert.equal(tenantRailStyle.touchAction, 'auto');
    assert.equal(
      await phone.eval(() => getComputedStyle(document.querySelector('#tenants a[data-tenant]')!).touchAction),
      'auto',
    );
    assert.equal(
      await phone.eval(() => document.querySelector('#tenants a[data-tenant^="shop-"]')!.getAttribute('title')),
      'shop',
    );

    // Only the active workstream is mounted, and per-workstream <details> state survives workstream switching.
    assert.equal(await desktop.eval(() => document.querySelectorAll('.workstream').length), 1);
    await desktop.click('[data-block="In flight"] summary');
    await desktop.click('[id="a/gate/summary"]');
    assert.equal(await desktop.eval(() => (document.querySelector('[data-block="In flight"]') as HTMLDetailsElement).open), true);
    assert.equal(await desktop.eval(() => (document.querySelector('.item') as HTMLDetailsElement).open), false);

    await desktop.click('#b\\/tab');
    await until(() => desktop.texts('.workstream h2'), ['b']);
    assert.equal(await desktop.eval(() => document.querySelectorAll('.workstream').length), 1);

    await desktop.click('#a\\/tab');
    await until(() => desktop.texts('.workstream h2'), ['a']);
    assert.equal(await desktop.eval(() => (document.querySelector('[data-block="In flight"]') as HTMLDetailsElement).open), true);
    assert.equal(await desktop.eval(() => (document.querySelector('.item') as HTMLDetailsElement).open), false);
    await desktop.click('[id="a/gate/summary"]');

    // Focused #overall-notes holds remote changes until blur.
    await desktop.click('#overall-notes');
    await phone.click('#overall-notes');
    await phone.type('from phone');
    await until(() => desktop.texts('#overall .saved'), ['Changed on another page. Leave this field to see the change.']);
    assert.equal(await desktop.value('#overall-notes'), '');
    await desktop.eval(() => (document.activeElement as HTMLElement).blur());
    await until(() => desktop.value('#overall-notes'), 'from phone');

    // Conflict item uses error border color (distinct from open accent border).
    const openBorder = await desktop.eval(() => getComputedStyle(document.querySelector('.item')!).borderInlineStartColor);
    const offline = desktop.fault('api/draft', 'lost-request', Infinity);
    await desktop.click('[id="a/gate/notes"]');
    await desktop.type('desk');
    await offline.hit();
    await phone.click('[id="a/gate/notes"]');
    await phone.type('mob');
    await until(() => phone.texts('.item .saved'), ['Saved']);
    offline.end();
    await until(() => desktop.texts('.conflict button'), ['Keep mine', 'Take theirs']);
    const conflictBorder = await desktop.eval(() => getComputedStyle(document.querySelector('.item')!).borderInlineStartColor);
    assert.notEqual(conflictBorder, openBorder, 'conflict item border must stand out from open accent border');
  });

  test('SSE asset-version hello auto-reloads a clean tab, shows sticky reload banner on a dirty tab, and displays reconnecting banner during server restart', async (t) => {
    const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'page-reload-')));
    const home = join(scratch, 'home');
    const copy = join(scratch, 'agent-pages');
    cpSync(join(import.meta.dirname, '..', 'agent-pages'), copy, { recursive: true });
    symlinkSync('/usr/bin/true', join(scratch, 'open'));
    symlinkSync('/usr/bin/false', join(scratch, 'hc'));

    const holder = createServer();
    await new Promise<void>((resolve) => holder.listen(0, '127.0.0.1', resolve));
    const port = (holder.address() as { port: number }).port;
    await new Promise((resolve) => holder.close(resolve));

    const startCopyServer = () => guard(join(scratch, 'run-noop'), [
      process.execPath, join(copy, 'serve.mts'),
    ], {
      ...process.env,
      AGENT_PAGES_HOME: home,
      AGENT_PAGES_HOST: '127.0.0.1',
      AGENT_PAGES_URL: '',
      AGENT_PAGES_PORT: String(port),
      PATH: `${scratch}:${process.env.PATH}`,
    });

    let srv = startCopyServer();
    t.after(async () => {
      await srv.stop();
      rmSync(scratch, { recursive: true, force: true });
    });

    await until(() => existsSync(join(home, 'server.json')), true);
    const { token } = JSON.parse(readFileSync(join(home, 'server.json'), 'utf8'));
    const root = `http://127.0.0.1:${port}/${token}/`;
    const deskDir = join(scratch, 'desk');
    const res = await fetch(`${root}ea/api/push`, {
      method: 'POST',
      body: JSON.stringify({
        dir: deskDir,
        tenant: '/projects/shop',
        brief: {
          title: 'Reload Brief',
          asOf: '2026-01-02T03:04:05Z',
          summary: 'Testing asset reload.',
          workstreams: [workstream('a', decision)],
        },
      }),
    });
    assert.equal(res.status, 200);
    const url = `${root}${tenantPath('/projects/shop')}ea/${dirId(deskDir)}/`;

    const [clean, dirty] = await Promise.all([browser.page(t, url), browser.page(t, url)]);
    const cleanFollower = await browser.page(t, url, { context: clean, waitForEventSource: false });
    assert.equal(cleanFollower.eventSourceCount(), 0, 'clean follower shares leader EventSource');
    await clean.eval(() => { (window as any).__beforeReload = true; });
    await cleanFollower.eval(() => { (window as any).__beforeReload = true; });
    await dirty.eval(() => { (window as any).__beforeReload = true; });

    // Hold a save on `dirty` so it has unsaved input when the new server comes up.
    const offline = dirty.fault('api/draft', 'lost-request', Infinity);
    await dirty.click('[id="a/gate/notes"]');
    await dirty.type('unsaved note');
    await offline.hit();

    // Stop server -> both tabs display the reconnecting status banner.
    await srv.stop();
    await until(() => clean.texts('.conn-banner'), ['Reconnecting to server…']);
    await until(() => dirty.texts('.conn-banner'), ['Reconnecting to server…']);

    // Mutate a frontend asset (base.css) so assetVersion() changes, then restart server on the same port.
    appendFileSync(join(copy, 'base.css'), '\n/* wave3-reload-test */\n');
    srv = startCopyServer();

    // Clean leader and its same-context follower both auto-reload; dirty tab keeps unsaved input and shows sticky update banner.
    await clean.until(() => (window as any).__beforeReload === undefined && document.querySelector('.workstream') !== null, true);
    await cleanFollower.until(() => (window as any).__beforeReload === undefined && document.querySelector('.workstream') !== null, true);
    await until(() => dirty.texts('.conn-banner'), []);
    await until(() => dirty.texts('.update-banner span'), ['Update available']);
    assert.equal(await dirty.eval(() => (window as any).__beforeReload), true);
    assert.equal(await dirty.value('[id="a/gate/notes"]'), 'unsaved note');

    // Let dirty save finish, then click the sticky Reload button to accept the update.
    offline.end();
    await until(() => dirty.texts('.item .saved'), ['Saved']);
    await dirty.click('.update-banner button', 'Reload');
    await dirty.until(() => (window as any).__beforeReload === undefined && document.querySelector('.workstream') !== null, true);
  });

  test('typing over a held field raises a conflict instead of overwriting remote edits, and focusing a readOnly submitted textarea does not unlock it', async (t) => {
    const pages = await startPages(t);
    const url = await pages.brief('held-guard', workstream('a', decision));
    const [mine, other] = await Promise.all([browser.page(t, url), browser.page(t, url)]);
    const notes = '[id="a/gate/notes"]';

    // Focus notes on mine, save remote text on other -> mine holds remote text.
    await mine.click(notes);
    await other.click(notes);
    await other.type('remote text');
    await until(() => other.texts('.item .saved'), ['Saved']);
    await until(() => mine.texts('.item .saved'), ['Changed on another page. Leave this field to see the change.']);

    // Typing on mine over the held field must raise a conflict and NEVER overwrite other's remote text!
    await mine.type('local text');
    await until(() => conflict(mine), ['Newer: remote text']);
    assert.equal(await other.value(notes), 'remote text');
    assert.equal((await (await fetch(`${url}api/view`)).json()).drafts['a/gate']?.notes, 'remote text');

    // Resolve with Take theirs and submit, then test readOnly submitted textarea focus on remote update.
    await mine.click('.conflict button', 'Take theirs');
    await until(() => conflict(mine), []);
    await mine.click('#send .primary');
    await until(() => mine.texts('.item[data-state=sent] .state'), ['Sent: remote text']);
    await until(() => other.texts('.item[data-state=sent] .state'), ['Sent: remote text']);

    // Expand submitted item and focus its readOnly textarea on mine.
    await mine.click('[id="a/gate/summary"]');
    await mine.eval((sel) => document.querySelector<HTMLTextAreaElement>(sel)!.focus(), notes);
    assert.equal(await mine.eval((sel) => document.querySelector<HTMLTextAreaElement>(sel)!.readOnly, notes), true);

    // Other changes and resubmits while mine's view is held so mine transitions straight from sent v1 -> sent v2 while focused.
    const pauseView = mine.fault('api/view', 'hold', Infinity);
    await other.click('[id="a/gate/summary"]');
    await other.click('button', 'Change');
    await other.click(notes);
    await other.type(' v2');
    await other.click('#send .primary');
    await until(() => other.texts('.item[data-state=sent] .state'), ['Sent: remote text v2']);
    pauseView.end();
    await until(() => mine.texts('.item[data-state=sent] .state'), ['Sent: remote text v2']);
    assert.equal(await mine.eval((sel) => document.querySelector<HTMLTextAreaElement>(sel)!.readOnly, notes), true);
  });

  test('same-context tabs share a single SSE stream, relay cross-tab updates and reloads, and fail over on leader close', async (t) => {
    const pages = await startPages(t);
    const briefUrl = await pages.brief('shared-sse', workstream('a', decision));
    const grillUrl = await pages.round('shared-grill', questions('a'));

    // Open leader (Brief) and two followers (Brief + Grill) inside the SAME browser context.
    const leader = await browser.page(t, briefUrl);
    assert.equal(leader.eventSourceCount(), 1, 'leader tab opens one EventSource');
    const followerBrief = await browser.page(t, briefUrl, { context: leader, waitForEventSource: false });
    const followerGrill = await browser.page(t, grillUrl, { context: leader, waitForEventSource: false });

    assert.equal(followerBrief.eventSourceCount(), 0, 'same-context Brief follower opens no EventSource');
    assert.equal(followerGrill.eventSourceCount(), 0, 'same-context Grill follower opens no EventSource');

    // Cross-page server pushes reach both follower tabs via BroadcastChannel relay from leader.
    await pages.brief('shared-sse', workstream('a', { ...decision, headline: 'Relayed to follower.' }));
    await until(() => followerBrief.texts('.headline'), ['Relayed to follower.']);
    await pages.round('shared-grill', questions('b'));
    await followerGrill.until(() => document.querySelector('#q-1-b') !== null, true);

    // Closing the leader releases the Web Lock; one follower takes over and receives subsequent pushes.
    await leader.close();
    await until(() => followerBrief.eventSourceCount() + followerGrill.eventSourceCount(), 1);
    await pages.brief('shared-sse', workstream('a', { ...decision, headline: 'After leader failover.' }));
    await until(() => followerBrief.texts('.headline'), ['After leader failover.']);
    await pages.round('shared-grill', questions('c'));
    await followerGrill.until(() => document.querySelector('#q-1-c') !== null, true);
  });

  const blocked = (msg: string, kind = 'permission') => ({ app: 'agy', state: 'blocked', kind, msg });
  function block(pages: Awaited<ReturnType<typeof startPages>>, address: string, status: object, since?: number) {
    pages.herdr.place(address, '/projects/shop');
    pages.herdr.status(address, status, since);
  }
  const rows = (page: Page) => page.texts('#attention li');
  const topOf = (page: Page, selector: string) =>
    page.eval((s) => Math.round(document.querySelector(s)!.getBoundingClientRect().top), selector);

  test('a blocked agent shows on Briefs and Grills with its command as text, and leaves when it goes on', async (t) => {
    const pages = await startPages(t);
    pages.herdr.snapshot(terminal('t7', '/projects/shop', blocked('echo "<img src=x onerror=alert(1)>"'), Date.now() - 125_000));
    const [brief, grill] = await Promise.all([
      browser.page(t, await pages.brief('blocked-brief', workstream('api', decision))),
      browser.page(t, await pages.round('blocked-grill', questions('a')), { width: 390 }),
    ]);
    const row = 'Blocked on permission t7 agy in shop waiting 2m echo "<img src=x onerror=alert(1)>" Go to session';
    for (const page of [brief, grill]) {
      await until(() => rows(page), [row]);
      assert.equal(await page.eval(() => document.querySelectorAll('#attention img').length), 0);
      await until(() => page.eval(() => document.querySelector('#tenants-live')?.textContent), 'Blocked on permission: t7 agy');
    }
    await brief.click('#attention button');
    await until(() => pages.herdr.focused(), ['do agent.focus --terminal t7']);

    pages.herdr.status('t7', { app: 'agy', state: 'working' });
    for (const page of [brief, grill]) {
      await until(() => rows(page), []);
      assert.equal(await page.eval(() => document.querySelector<HTMLElement>('#attention')!.offsetHeight), 0);
    }
  });

  test('a tenant circle counts its blocked agents, also those of a tenant the page does not show', async (t) => {
    const pages = await startPages(t);
    await pages.briefIn('/projects/blog', 'blog-desk', workstream('posts', decision));
    const page = await browser.page(t, await pages.briefIn('/projects/shop', 'shop-desk', workstream('api', decision)));
    pages.herdr.snapshot(terminal('t1', '/projects/blog', blocked('one')), terminal('t2', '/projects/blog', blocked('Which?', 'question')));
    await until(() => page.texts('#tenants .blocked'), ['2', '2']);
    assert.deepEqual(
      await page.eval(() => [...document.querySelectorAll('#tenants a')].map((a) => a.getAttribute('aria-label'))),
      ['All tenants, 2 waiting on you, 2 blocked', 'blog, 1 waiting on you, 2 blocked', 'shop, 1 waiting on you'],
    );
    assert.deepEqual(await rows(page), []);
  });

  test('a banner that comes, grows and goes leaves the field, the caret and the scroll place alone', async (t) => {
    const pages = await startPages(t);
    pages.herdr.snapshot();
    const ids = Array.from({ length: 12 }, (_, i) => `q${i}`);
    for (const width of [1280, 390]) {
      for (const id of ['q0', 'q9']) {
        const page = await browser.page(t, await pages.round(`typing-${width}-${id}`, questions(...ids)), { width });
        const field = `#q-1-${id}-notes`;
        await page.click(field);
        await page.type('abc');
        await page.press('ArrowLeft');
        const top = await topOf(page, field);
        const steady = async (count: number) => {
          await until(async () => (await rows(page)).length, count);
          await page.eval(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
          assert.equal(await page.eval(focused), field.slice(1));
          assert.equal(await page.eval(caret), 2);
          assert.ok(Math.abs(await topOf(page, field) - top) <= 1, `${width} ${id} ${count}: ${top} is now ${await topOf(page, field)}`);
        };
        block(pages, 't1', blocked('one'));
        await steady(1);
        block(pages, 't2', blocked('two'));
        await steady(2);
        await page.type('X');
        assert.equal(await page.value(field), 'abXc');
        await page.press('ArrowLeft');
        pages.herdr.status('t1', null);
        pages.herdr.status('t2', null);
        await steady(0);
        await page.close();
      }
    }
  });

  test('a banner does not move the text that the user reads, at the top of the page or further down', async (t) => {
    const pages = await startPages(t);
    pages.herdr.snapshot();
    const long = workstream('a', { questions: Array.from({ length: 12 }, (_, i) => ({ ...decision.questions[0], id: `q${i}` })) });
    const urls = [
      await pages.round('reading', questions(...Array.from({ length: 12 }, (_, i) => `q${i}`))), await pages.brief('reading-brief', long),
    ];
    for (const width of [1280, 390]) {
      for (const url of urls) {
        for (const from of [0, 700]) {
          const page = await browser.page(t, url, { width });
          // The first list of alerts, which is empty, has to be there before the banner comes.
          await sleep(300);
          await page.eval((y) => scrollTo(0, y), from);
          await page.eval(() => { (window as any).__read = document.elementFromPoint(innerWidth / 2, innerHeight / 2); });
          const top = () => page.eval(() => new Promise<number>((done) => requestAnimationFrame(() => requestAnimationFrame(() =>
            done((window as any).__read.getBoundingClientRect().top)))));
          const before = await top();
          for (const [status, count] of [[blocked('one'), 1], [null, 0]] as const) {
            if (status) block(pages, 't1', status);
            else pages.herdr.status('t1', null);
            await until(async () => (await rows(page)).length, count);
            assert.ok(Math.abs(await top() - before) <= 1, `${width} ${from} ${count}: ${before} is now ${await top()}`);
          }
          await page.close();
        }
      }
    }
  });

  test('the banner stays in view and what sticks below it does not cover it', async (t) => {
    const pages = await startPages(t);
    pages.herdr.snapshot(terminal('t1', '/projects/shop', blocked('one')));
    const url = await pages.round('sticky', questions(...Array.from({ length: 12 }, (_, i) => `q${i}`)));
    for (const [width, bar] of [[1280, '.round > header'], [390, '#drawer-toggle']] as const) {
      const page = await browser.page(t, url, { width });
      await until(async () => (await rows(page)).length, 1);
      await page.eval(() => scrollTo(0, 900));
      await page.until((bar) => {
        const banner = document.querySelector('#attention')!.getBoundingClientRect();
        const other = document.querySelector(bar)!.getBoundingClientRect();
        const covered = document.elementFromPoint(banner.x + banner.width / 2, banner.y + banner.height / 2);
        return scrollY > 500 && banner.top >= 0 && banner.bottom < innerHeight / 2 &&
          (other.top >= banner.bottom - 1 || other.bottom <= banner.top + 1) && Boolean(covered?.closest('#attention'));
      }, true, bar);
    }
  });

  test('tabs of one browser send one notification for each incident, without the command, also after a reload', async (t) => {
    const pages = await startPages(t);
    pages.herdr.snapshot();
    const url = await pages.brief('notify-blocked', workstream('api', decision));
    const first = await browser.page(t, url);
    const tabs = [first, ...await Promise.all([
      browser.page(t, url, { context: first, waitForEventSource: false }),
      browser.page(t, await pages.round('notify-grill', questions('a')), { context: first, waitForEventSource: false }),
    ])];
    const spy = (page: Page) => page.eval(() => {
      (window as any).__sent = [];
      class FakeNotification {
        static permission = 'granted';
        constructor(title: string, { body, tag }: { body: string; tag: string }) { (window as any).__sent.push({ title, body, tag }); }
      }
      Object.defineProperty(window, 'Notification', { configurable: true, value: FakeNotification });
    });
    const sent = async () => (await Promise.all(tabs.map((tab) => tab.eval(() => (window as any).__sent)))).flat()
      .map(({ title, body }) => [title, body]).sort();
    await Promise.all(tabs.map(spy));
    block(pages, 't1', blocked('deploy --key hunter2'), 1_000);
    for (const tab of tabs) await until(async () => (await rows(tab)).length, 1);
    await until(sent, [['Blocked on permission', 't1 agy in shop']]);

    // Every tab has the second alert only after it had its chance to send the first one again.
    block(pages, 't2', blocked('Which?', 'question'), 2_000);
    for (const tab of tabs) await until(async () => (await rows(tab)).length, 2);
    await until(sent, [['Blocked on permission', 't1 agy in shop'], ['Waiting on an answer', 't2 agy in shop']]);
    await sleep(200);
    assert.equal((await sent()).length, 2);

    const later = await browser.page(t, url, { context: first, waitForEventSource: false });
    await spy(later);
    for (const tab of tabs) await tab.close();
    // A new copy of the script knows of no alert, like the page after a reload.
    await later.eval(async () => (await import(new URL('../../attention.js?again', location.href).href)).refreshAttention());
    await sleep(200);
    assert.deepEqual(await later.eval(() => (window as any).__sent), []);
  });

  test('a list of alerts that fails or comes late does not replace a newer one', async (t) => {
    const pages = await startPages(t);
    pages.herdr.snapshot();
    const page = await browser.page(t, await pages.brief('late', workstream('api', decision)));
    block(pages, 't1', blocked('one'));
    await until(async () => (await rows(page)).length, 1);
    const lost = page.fault('api/attention', 500);
    block(pages, 't2', blocked('two'));
    await lost.hit();
    await until(async () => (await rows(page)).length, 2);
    // A held fault would hold the request, and the server would answer it with what is new by then.
    await page.eval(() => {
      const real = window.fetch;
      window.fetch = async (...args) => {
        const res = await real(...args);
        if (!String(args[0]).endsWith('api/attention')) return res;
        window.fetch = real;
        const late = new Response(await res.text());
        await new Promise<void>((release) => { (window as any).__release = release; });
        return late;
      };
    });
    block(pages, 't3', blocked('three'));
    await page.until(() => '__release' in window, true);
    pages.herdr.status('t1', null);
    pages.herdr.status('t2', null);
    const terminals = () => page.texts('#attention li b');
    await until(terminals, ['t3']);
    await page.eval(() => (window as any).__release());
    await sleep(100);
    assert.deepEqual(await terminals(), ['t3']);
  });

  const STEER = '[id="api/steer"]';
  const messagesOf = (page: Page) => page.texts('.workstream .lines .mine .formatted');
  const states = (page: Page) => page.texts('.workstream .lines .delivery');

  test('sending a message leaves half-finished answers and the note as they are', async (t) => {
    const pages = await startPages(t);
    const page = await browser.page(t, await pages.brief('steer', workstream('api', decision)));
    await page.click('[id="api/gate/notes"]');
    await page.type('half an ans');
    await page.click('#overall-notes');
    await page.type('half a no');
    await until(() => page.texts(':is(.item, #overall) .saved'), ['Saved', 'Saved']);
    const saved = readFileSync(join(pages.folder('steer'), 'desk.json'), 'utf8');
    const failing = page.fault('api/draft', 'lost-request', Infinity);
    await page.click('[id="api/gate/notes"]');
    await page.type('wer');
    await failing.hit();
    await page.click('.steer button', 'Message');
    await page.type('How is it going?');
    await page.click('.composer button', 'Send');
    await until(() => messagesOf(page), ['How is it going?']);
    await until(() => states(page), ['Sent']);
    assert.equal(await page.value('[id="api/gate/notes"]'), 'half an answer');
    assert.equal(await page.value('#overall-notes'), 'half a no');
    assert.equal(readFileSync(join(pages.folder('steer'), 'desk.json'), 'utf8'), saved);
    failing.end();
  });

  test('a push, a reply and a second device neither clear a half-typed message nor move its caret', async (t) => {
    const pages = await startPages(t);
    const url = await pages.brief('typing', workstream('api', decision));
    const [mine, other] = await Promise.all([browser.page(t, url, { width: 390 }), browser.page(t, url)]);
    await mine.click('.steer button', 'Message');
    await mine.type('ab');
    await mine.press('ArrowLeft');
    await other.click('.steer button', 'Message');
    await other.type('from the desk');
    await other.click('.composer button', 'Send');
    await until(() => messagesOf(mine), ['from the desk']);
    await pages.write('typing', { kind: 'message', workstream: 'api', text: 'A **reply**' });
    await until(() => mine.texts('.lines .theirs .formatted'), ['A reply']);
    await pages.brief('typing', workstream('api', { ...decision, headline: 'Pushed.' }));
    await until(() => mine.texts('.headline'), ['Pushed.']);
    assert.equal(await mine.eval(focused), 'api/steer');
    assert.equal(await mine.eval(caret), 1);
    await mine.type('X');
    assert.equal(await mine.value(STEER), 'aXb');
    assert.equal(await other.value(STEER), '');
  });

  test('a half-typed message stays in reach when a push drops its workstream, and after a reload', async (t) => {
    const pages = await startPages(t);
    const page = await browser.page(t, await pages.brief('dropped', workstream('api', decision), workstream('web', decision)));
    await page.click('.steer button', 'Message');
    await page.type('half');
    await pages.brief('dropped', workstream('web', decision));
    await until(() => page.texts('.headline'), ['This workstream is no longer on the brief.']);
    await page.type(' typed');
    assert.equal(await page.value(STEER), 'half typed');
    await page.reload();
    await until(() => page.texts('.workstream h2'), ['api']);
    assert.equal(await page.value(STEER), 'half typed');
    await page.click('.composer button', 'Send');
    await until(() => states(page), ['Sent']);
    assert.equal(pages.submission('dropped').submission.message.workstream, 'api');
  });

  test('messages reach the server once and in order when a reply is lost and the next request fails', async (t) => {
    const pages = await startPages(t);
    const page = await browser.page(t, await pages.brief('once', workstream('api', decision)));
    await page.click('.steer button', 'Message');
    const lost = page.fault('api/message', 'lost-reply');
    await page.type('one');
    await page.click('.composer button', 'Send');
    await lost.hit();
    const failing = page.fault('api/message', 503, 2);
    await page.click(STEER);
    await page.type('two');
    await page.click('.composer button', 'Send');
    await page.click(STEER);
    await page.type('three');
    await page.click('.composer button', 'Send');
    await failing.hit();
    await until(() => messagesOf(page), ['one', 'two', 'three']);
    await until(() => states(page), ['Sent', 'Sent', 'Sent']);
    assert.deepEqual([1, 2, 3].map((n) => pages.submission('once', n).submission.message.text), ['one', 'two', 'three']);
    assert.equal(existsSync(join(pages.folder('once'), 'submissions', '4.json')), false);
  });

  test('a message that did not leave its tab is sent by the next one, and a refused one can be edited', async (t) => {
    const pages = await startPages(t);
    const url = await pages.brief('unsent', workstream('api', decision));
    const first = await browser.page(t, url);
    await first.click('.steer button', 'Message');
    const offline = first.fault('api/message', 'lost-request', Infinity);
    await first.type('kept');
    await first.click('.composer button', 'Send');
    await until(() => states(first), ['Not sent yet: no connection. Trying again.']);
    const page = await browser.page(t, url, { context: first, waitForEventSource: false });
    await until(() => states(page), ['Sent']);
    await until(() => states(first), ['Sent']);
    offline.end();
    page.fault('api/message', 400);
    await page.click(STEER);
    await page.type('wrong');
    await page.click('.composer button', 'Send');
    await until(() => states(page), ['Sent', 'Not sent: refused']);
    await page.click('.pending button', 'Edit');
    assert.equal(await page.value(STEER), 'wrong');
    assert.equal(existsSync(join(pages.folder('unsent'), 'submissions', '2.json')), false);
  });

  test('a new request on a phone is a card at once, and the brief that takes its id keeps the card and its text', async (t) => {
    const pages = await startPages(t);
    const url = await pages.brief('request', workstream('api', decision));
    const page = await browser.page(t, url, { width: 390 });
    await page.click('button', 'New request');
    await page.type('Dark <b>icons</b>');
    await page.click('.composer button', 'Send');
    await until(() => page.texts('#drawer-toggle .current'), ['Dark <b>icons</b>']);
    await until(() => messagesOf(page), ['Dark <b>icons</b>']);
    assert.equal(await page.eval(() => document.querySelectorAll('.lines b').length), 0);
    await page.click('[id="request-1/steer"]');
    await page.type('Also ');
    await pages.brief('request', workstream('api', decision), workstream('request-1', { name: 'Icons' }));
    await until(() => page.texts('#drawer-toggle .current'), ['Icons']);
    await page.type('blue');
    assert.equal(await page.value('[id="request-1/steer"]'), 'Also blue');
    assert.deepEqual(await messagesOf(page), ['Dark <b>icons</b>']);
    assert.equal(await page.eval(() => document.querySelectorAll('#drawer [data-id="request-1"]').length), 1);
    assert.equal(await page.eval(() => document.documentElement.scrollWidth <= innerWidth), true);
  });

  test('a request that goes on in another workstream takes the user and his half-typed text there', async (t) => {
    const pages = await startPages(t);
    const page = await browser.page(t, await pages.brief('fold', workstream('api', decision)));
    await page.click('button', 'New request');
    await page.type('Same thing');
    await page.click('.composer button', 'Send');
    await page.click('[id="request-1/steer"]');
    await page.type('ab');
    await page.press('ArrowLeft');
    await pages.write('fold', { kind: 'fold', workstream: 'request-1', into: 'api' });
    await until(() => page.texts('.workstream h2'), ['api']);
    assert.deepEqual(await messagesOf(page), ['Same thing']);
    await page.type('X');
    assert.equal(await page.value(STEER), 'aXb');
  });

  test('an idea saved for later is in the list without an EA, and Start makes it a card', async (t) => {
    const pages = await startPages(t);
    const page = await browser.page(t, await pages.brief('later', workstream('api', decision)), { width: 390 });
    await page.click('button', 'New request');
    await page.eval(() => {
      const select = document.querySelector('.composer select') as HTMLSelectElement;
      select.value = 'later';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await page.click('#new-request');
    await page.type('A widget');
    await page.click('.composer button', 'Send');
    await until(() => page.texts('.saved-ideas .formatted'), ['A widget']);
    assert.equal(await page.eval(() => document.querySelectorAll('#drawer [data-id="request-1"]').length), 0);
    page.fault('api/message', 400);
    await page.click('.saved-ideas button', 'Start');
    await until(() => page.texts('.saved-ideas .late'), ['Not started: refused']);
    await page.click('.saved-ideas button', 'Start');
    await page.until(() => document.querySelector('.saved-ideas') === null, true);
    assert.equal(await page.eval(() => document.querySelectorAll('#drawer [data-id="request-1"]').length), 1);
    assert.equal(pages.submission('later', 2).submission.message.mode, 'auto');
  });

  test('a message says that it was received, for how long nothing happened, and that the EA acted', async (t) => {
    const pages = await startPages(t);
    const page = await browser.page(t, await pages.brief('state', workstream('api', decision)));
    await page.click('.steer button', 'Message');
    await page.type('hi');
    await page.click('.composer button', 'Send');
    await until(() => states(page), ['Sent']);
    const delivered = join(pages.folder('state'), 'submissions', '1.delivered');
    // The server reads the file at any moment, and an empty one counts as received just now.
    writeFileSync(`${delivered}.new`, `${new Date(Date.now() - 12.5 * 60_000).toISOString()}\n`);
    renameSync(`${delivered}.new`, delivered);
    await until(() => states(page), ['Received 12 min ago, no action yet']);
    assert.deepEqual(await page.texts('#drawer [data-status=unread]'), ['Message: Received 12 min ago, no action yet']);
    await pages.write('state', { kind: 'progress', workstream: 'api', text: 'Reading `a.ts`' });
    await until(() => page.texts('.lines .update span'), ['Reading a.ts']);
    assert.deepEqual(await states(page), ['Received 12 min ago, no action yet']);
    await pages.write('state', { kind: 'progress', workstream: 'api', text: 'Done', handled: [1] });
    await until(() => states(page), ['Acted on']);
    assert.deepEqual(await page.texts('#drawer [data-status=unread]'), []);
  });

  test('a long reply leaves the message he types at its place, and the bar does not cover its Send button', async (t) => {
    const pages = await startPages(t);
    const url = await pages.brief('small', workstream('api', decision));
    const page = await browser.page(t, url, { width: 390, height: 480 });
    const isSendInView = () => page.eval(() => {
      const button = document.activeElement!.closest('.composer')!.querySelector('[type=submit]')!;
      const { left, top, bottom } = button.getBoundingClientRect();
      return [top, bottom - 1].every((y) => button.contains(document.elementFromPoint(left + 5, y)));
    });
    await page.click('button', 'New request');
    await until(isSendInView, true);
    await page.click('.composer button', 'Close');
    await page.click('.steer button', 'Message');
    await until(isSendInView, true);
    await page.type('half');
    const place = () => page.eval(() => Math.round(document.activeElement!.getBoundingClientRect().top));
    const before = await place();
    const paragraphs = Array.from({ length: 30 }, (_, i) => `Paragraph ${i} of a long reply that wraps on a phone.`);
    await pages.write('small', { kind: 'message', workstream: 'api', text: paragraphs.join('\n\n') });
    await until(() => page.eval(() => document.querySelectorAll('.lines .theirs p').length), 30);
    assert.equal(await place(), before);
    // Whatever the browser does to hold the page still comes with the next frames.
    await page.eval(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    assert.equal(await place(), before);
    await page.type(' typed');
    assert.equal(await page.value(STEER), 'half typed');
  });

  test('Send comes above the keyboard when it opens, and above the bar when the message field has the focus', async (t) => {
    const pages = await startPages(t);
    const tasks = Array.from({ length: 12 }, (_, i) => ({ id: `t${i}`, text: `Task ${i}`, state: 'todo' }));
    const page = await browser.page(t, await pages.brief('keys', workstream('api', { ...decision, tasks })), { width: 390 });
    const sendEnd = () => page.eval(() => document.querySelector('.workstream .composer [type=submit]')!.getBoundingClientRect().bottom);
    await page.click('.steer button', 'Message');
    await page.eval(() => {
      (document.activeElement as HTMLElement).blur();
      const field = document.querySelector('.workstream .composer textarea')!;
      scrollBy(0, field.getBoundingClientRect().bottom - document.getElementById('send')!.getBoundingClientRect().top + 4);
    });
    const bar = () => page.eval(() => document.getElementById('send')!.getBoundingClientRect().top);
    assert.ok(await sendEnd() > await bar());
    await page.click(STEER);
    assert.ok(await sendEnd() <= await bar());
    // A keyboard makes only the visual viewport smaller.
    await page.eval(() => {
      Object.defineProperty(visualViewport, 'height', { value: 400 });
      visualViewport!.dispatchEvent(new Event('resize'));
    });
    assert.ok(await sendEnd() <= 400);
  });

  test('a request that arrives late, and an idea he starts, leave him where he is with a link to the card', async (t) => {
    const pages = await startPages(t);
    const page = await browser.page(t, await pages.brief('landed', workstream('api', decision)), { width: 390 });
    const shown = () => page.texts('#drawer-toggle .current');
    page.fault('api/message', 'lost-request');
    await page.click('button', 'New request');
    await page.type('Dark icons');
    await page.click('.composer button', 'Send');
    await until(() => page.texts('.landed'), ['Sent: open Dark icons']);
    assert.deepEqual(await shown(), ['api']);
    await page.click('.landed a');
    await until(shown, ['Dark icons']);
    assert.deepEqual(await page.texts('.landed a'), []);

    await page.click('button', 'New request');
    await page.type('A widget');
    await page.eval(() => {
      const select = document.querySelector('.requests select') as HTMLSelectElement;
      select.value = 'later';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await page.click('.requests .composer button', 'Send');
    await until(() => page.texts('.saved-ideas .formatted'), ['A widget']);
    assert.equal(await page.eval(focused), 'new-request/open');
    await page.click('.saved-ideas button', 'Start');
    await until(() => page.texts('.landed'), ['Sent: open A widget']);
    assert.deepEqual(await shown(), ['Dark icons']);
    assert.equal(await page.eval(() => document.activeElement!.closest('.landed') !== null), true);
  });

  test('a request that arrives while he does something else on the page does not move him', async (t) => {
    const pages = await startPages(t);
    const page = await browser.page(t, await pages.brief('busy', workstream('api', decision), workstream('web')));
    const slow = page.fault('api/message', 'hold');
    await page.click('button', 'New request');
    await page.type('Dark icons');
    await page.click('.composer button', 'Send');
    await slow.hit();
    await page.click('#drawer [data-id=web]');
    await until(() => page.texts('.workstream h2'), ['web']);
    slow.end();
    await until(() => page.texts('.landed'), ['Sent: open Dark icons']);
    assert.deepEqual(await page.texts('.workstream h2'), ['web']);
  });

  test('a submit tells of a typed message that it does not send, and leads to it', async (t) => {
    const pages = await startPages(t);
    const url = await pages.brief('left', workstream('api', decision), workstream('web'));
    const page = await browser.page(t, `${url}#web`);
    await page.click('.steer button', 'Message');
    await page.type('not yet');
    await page.click('#drawer [data-id=api]');
    await page.click('[id="api/gate/Yes"]');
    await page.click('button', 'New request');
    await page.type('An idea');
    assert.deepEqual(await page.texts('#send .left'), []);
    await page.click('#send .primary');
    await until(() => page.texts('#send .left'), ['2 messages are typed but not sent: open the new request.']);
    assert.equal(existsSync(join(pages.folder('left'), 'submissions', '2.json')), false);
    await page.click('#send .left a');
    assert.equal(await page.eval(focused), 'new-request');
    await page.click('.requests .composer button', 'Send');
    // Its line above the messages goes when it arrives, which moves what is below.
    await until(() => page.texts('#drawer [data-id=request-2]'), ['An idea Not picked up yet']);
    await until(() => page.texts('.requests .pending'), []);
    await until(() => page.texts('#send .left'), ['1 message is typed but not sent: open web.']);
    await page.click('#send .left a');
    await until(() => page.eval(focused), 'web/steer');
    await page.type('!');
    assert.equal(await page.value('[id="web/steer"]'), 'not yet!');
    await page.click('.workstream .composer button', 'Send');
    await until(() => page.texts('#send .left'), []);
  });

  test('the line about a typed message follows it when the EA folds its request', async (t) => {
    const pages = await startPages(t);
    const page = await browser.page(t, await pages.brief('refold', workstream('api', decision)));
    await page.click('button', 'New request');
    await page.type('Same thing');
    await page.click('.composer button', 'Send');
    await page.click('[id="request-1/steer"]');
    await page.type('half');
    await page.click('#drawer [data-id=api]');
    await page.click('[id="api/gate/Yes"]');
    await page.click('#send .primary');
    await until(() => page.texts('#send .left'), ['1 message is typed but not sent: open Same thing.']);
    await pages.write('refold', { kind: 'fold', workstream: 'request-1', into: 'api' });
    await until(() => page.texts('#send .left'), ['1 message is typed but not sent: open api.']);
    await page.click('#send .left a');
    assert.equal(await page.value(STEER), 'half');
  });

  test('without anything to answer the note and Submit are away, but not what he entered', async (t) => {
    const pages = await startPages(t);
    const page = await browser.page(t, await pages.brief('boxes', workstream('api')));
    const boxes = () => page.eval(() => ['overall', 'send'].filter((id) => document.getElementById(id)!.checkVisibility()));
    assert.deepEqual(await boxes(), []);
    await pages.brief('boxes', workstream('api'), workstream('web', decision));
    await until(boxes, ['overall', 'send']);
    await page.click('#overall-notes');
    await page.type('x');
    await until(() => page.texts('#overall .saved'), ['Saved']);
    await page.click('h1');
    await pages.brief('boxes', workstream('api', { headline: 'Moved on.' }));
    await until(() => page.texts('#drawer li a'), ['api Waiting on you']);
    assert.deepEqual(await boxes(), ['overall', 'send']);
    await page.click('#overall-notes');
    await page.press('Backspace');
    await until(() => JSON.parse(readFileSync(join(pages.folder('boxes'), 'desk.json'), 'utf8')).notes, '');
    await pages.write('boxes', { kind: 'progress', workstream: 'api', text: 'Goes on' });
    await until(() => page.texts('.lines .update span'), ['Goes on']);
    assert.equal(await page.eval(focused), 'overall-notes');
    await page.click('h1');
    await until(boxes, []);
  });

  test('closing a message puts the focus on the button that opened it', async (t) => {
    const pages = await startPages(t);
    const page = await browser.page(t, await pages.brief('close', workstream('api', decision)));
    for (const [button, id] of [['New request', 'new-request/open'], ['Message', 'api/steer/open']]) {
      await page.click('button', button);
      await page.click('.composer button', 'Close');
      assert.equal(await page.eval(focused), id);
    }
  });

  test('a reply tells the user of a workstream he does not see, and a progress update does not', async (t) => {
    const pages = await startPages(t);
    const url = await pages.brief('notify', workstream('api', decision), workstream('web', decision));
    const page = await browser.page(t, url, { before: () => {
      localStorage.setItem('notifications', 'on');
      (window as any).told = [];
      class Fake { static permission = 'granted'; constructor(title: string) { (window as any).told.push(title); } close() {} }
      (window as any).Notification = Fake;
    } });
    await pages.write('notify', { kind: 'progress', workstream: 'web', text: 'Working' });
    await pages.write('notify', { kind: 'message', workstream: 'api', text: 'He sees this one' });
    await until(() => page.texts('.lines .theirs .formatted'), ['He sees this one']);
    assert.deepEqual(await page.eval(() => (window as any).told), []);
    await pages.write('notify', { kind: 'message', workstream: 'web', text: 'Not this one' });
    await page.until(() => (window as any).told, ['web: your EA replied']);
  });

  test('a task in work says for how long, and a screenshot goes with a message', async (t) => {
    const pages = await startPages(t);
    const tasks = [{ id: 'build', text: 'Build it', state: 'doing' }];
    const page = await browser.page(t, await pages.brief('work', workstream('api', { tasks })));
    assert.match((await page.texts('.tasks .after'))[0], /^In work for less than a minute, since .* No update since\.$/);
    await page.click('.steer button', 'Message');
    await page.eval(() => {
      const files = new DataTransfer();
      files.items.add(new File([new Uint8Array([1, 2])], 'shot.png', { type: 'image/png' }));
      document.querySelector('.composer textarea')!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: files, bubbles: true, cancelable: true }));
    });
    await until(() => page.texts('.composer .chip a'), ['[Image #1]']);
    await page.type('see');
    await page.click('.composer button', 'Send');
    await until(() => page.texts('.lines .chip a'), ['[Image #1]']);
    assert.equal(pages.submission('work').submission.message.text, '[Image #1] see');
    assert.equal(existsSync(pages.submission('work').submission.message.attachments[0].path), true);
  });

  test('a message that finds no EA tells how the start goes, until the EA waits for messages', async (t) => {
    const pages = await startPages(t);
    const url = await pages.briefIn(pages.repository('shop'), 'start', workstream('api'));
    const page = await browser.page(t, url, { width: 390 });
    const state = () => page.texts('.ea-state');
    await until(state, ['No EA is open. A message or your answers start one. Start your EA']);
    await page.click('.steer button', 'Message');
    await page.type('go on');
    await page.click('.composer button', 'Send');
    await until(state, ['Starting your EA…']);
    await page.click('.composer textarea');
    await page.type('and more');
    await until(() => JSON.parse(readFileSync(join(pages.folder('start'), 'ea.json'), 'utf8')).terminal, 't9');
    pages.herdr.started({ foreground: { name: 'claude' }, status: { state: 'blocked' } });
    await until(state, ['Your EA waits on a prompt. Answer it in Herdr on your Mac (t9).']);
    const waiters = join(pages.folder('home'), 'waiters', dirId(pages.folder('start')));
    mkdirSync(waiters, { recursive: true });
    const pane = { host: 'herdr', id: 't9', label: 'Herdr t9', raise: [] };
    writeFileSync(join(waiters, `${process.pid}.json`), JSON.stringify({ startedAt: new Date().toISOString(), agentPane: pane }));
    pages.herdr.started({ foreground: { name: 'claude' }, status: { state: 'working' } });
    await page.eval(() => document.dispatchEvent(new Event('visibilitychange')));
    await until(state, ['Your EA is open and gets what you send.']);
    assert.equal(await page.value('.composer textarea'), 'and more');
    assert.equal(pages.herdr.runs().length, 1);
  });

  test('a start that fails says why, and its button tries again', async (t) => {
    const pages = await startPages(t);
    pages.herdr.refuseRuns('no room');
    const page = await browser.page(t, await pages.briefIn(pages.repository('shop'), 'fail', workstream('api')));
    const state = () => page.texts('.ea-state');
    await page.click('.ea-state button', 'Start your EA');
    await until(state, ['Your EA could not start: Herdr refused: no room. Try again']);
    pages.herdr.refuseRuns(null);
    const lost = page.fault('api/start', 'lost-request');
    await page.click('.ea-state button', 'Try again');
    await lost.hit();
    await until(state, ['No connection, so nothing started. Try again']);
    await page.click('.ea-state button', 'Try again');
    await until(() => pages.herdr.runs().length, 2);
    await until(state, ['Starting your EA… Start your EA']);
  });

  test('a repository without a brief takes a first request, and both devices go to the desk it makes', async (t) => {
    const pages = await startPages(t);
    const grill = await pages.round('first', questions('a'), pages.repository('shop'));
    const url = `${grill.split('#')[0]}ea/`;
    const [phone, other] = await Promise.all([browser.page(t, url, { width: 390 }), browser.page(t, url)]);
    assert.deepEqual(await phone.texts('h1'), ['shop']);
    await other.click('button', 'New request');
    await other.type('half a thought');
    await phone.click('button', 'New request');
    await phone.type('Sort the shelves');
    const lost = phone.fault('api/message', 'lost-reply');
    await phone.click('.composer button', 'Send');
    await lost.hit();
    for (const page of [phone, other]) {
      await page.until(() => /\/ea\/[0-9a-f]{12}\//.test(location.pathname), true);
      await until(() => page.texts('.workstream h2'), ['Sort the shelves']);
    }
    await until(() => other.value('#new-request'), 'half a thought');
    await until(() => phone.texts('.lines .mine .formatted'), ['Sort the shelves']);
    await until(() => pages.herdr.runs().length, 1);
  });

  test('work that nobody reads is named, and the button for an EA beside it keeps the focus while one starts', async (t) => {
    const pages = await startPages(t);
    const url = await pages.briefIn(pages.repository('shop'), 'unread', workstream('api', decision));
    const page = await browser.page(t, url, { width: 390 });
    const state = () => page.texts('.ea-state .status');
    await until(state, ['No EA is open. A message or your answers start one.']);
    // Only a page can start an EA, so this one has to be asked for.
    const body = JSON.stringify({ key: 'key-0000001', mode: 'auto', text: 'Hello' });
    assert.equal((await fetch(`${url}api/message`, { method: 'POST', body })).status, 200);
    await until(() => page.texts('#send .unread'), ['No agent has read this yet Copy message for an agent Start your EA']);
    // The line has changed by then, and does not wait for the next time that the page asks by itself.
    assert.deepEqual(await state(), ['No EA is open, so nobody has read what you sent.']);
    await page.click('#send .start-ea');
    await until(() => pages.herdr.runs().length, 1);
    await until(() => page.eval(() => {
      const { activeElement: at } = document;
      return [at!.closest('#send') !== null, at!.className, at!.getAttribute('aria-disabled')];
    }), [true, 'start-ea', 'true']);
    await page.press('Enter');
    await until(state, ['Starting your EA…']);
    pages.herdr.started({ foreground: { name: 'claude' }, status: { state: 'blocked' } });
    await until(state, ['Your EA waits on a prompt. Answer it in Herdr on your Mac (t9).']);
    assert.equal(await page.eval(() => document.activeElement!.id), 'new-request/open');
    assert.equal(pages.herdr.runs().length, 1);
  });

  test('a message while Herdr is down says at once that no EA was started', async (t) => {
    const pages = await startPages(t);
    const page = await browser.page(t, await pages.briefIn(pages.repository('shop'), 'down', workstream('api')));
    const state = () => page.texts('.ea-state .status');
    await until(state, ['No EA is open. A message or your answers start one.']);
    pages.herdr.down();
    const before = Date.now();
    await page.click('.steer button', 'Message');
    await page.type('go on');
    await page.click('.composer button', 'Send');
    await until(state, ['Herdr did not answer, so this page cannot tell whether your EA is open. Anything you send is saved, but no EA starts until this page can tell. Try again later.']);
    assert.ok(Date.now() - before < 8_000, 'the page did not wait for its next look');
  });

  test('an idea saved for later is on the list at once, and starts no EA', async (t) => {
    const pages = await startPages(t);
    const page = await browser.page(t, await pages.briefIn(pages.repository('shop'), 'later', workstream('api')));
    await page.click('button', 'New request');
    await page.type('Paint the door');
    await page.eval(() => {
      const mode = document.querySelector<HTMLSelectElement>('.composer select')!;
      mode.value = 'later';
      mode.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await page.click('.composer button', 'Send');
    await until(() => page.texts('.saved-ideas .formatted'), ['Paint the door']);
    assert.match((await page.texts('.saved-ideas .delivery'))[0], / · Saved$/);
    assert.deepEqual(await page.texts('.ea-state .status'), ['No EA is open. A message or your answers start one.']);
    assert.deepEqual(pages.herdr.runs(), []);
  });

  test('answers whose start fails show as sent, and as read by nobody', async (t) => {
    const pages = await startPages(t);
    pages.herdr.refuseRuns('no room');
    const page = await browser.page(t, await pages.briefIn(pages.repository('shop'), 'answers', workstream('api', decision)), { width: 390 });
    await page.click('[id="api/gate/Yes"]');
    await page.click('#send .primary');
    await until(() => page.texts('.ea-state'), ['Your EA could not start: Herdr refused: no room. Try again']);
    await until(() => page.texts('#send .unread'), ['No agent has read this yet Copy message for an agent Try again']);
    assert.deepEqual(await page.texts('.item[data-state=sent] .state'), ['Sent: Yes']);
    assert.match((await page.texts('#send .count'))[0], /^Sent 1 answer at /);
  });
});
