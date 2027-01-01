import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test, type TestContext } from 'node:test';
import { tenantKey } from '../agent-pages/tenant.mts';
import { chrome, decision, startBrowser, startPages, until, workstream, type Browser, type Page } from './page-harness.mts';
import { fakeLinear, SHOP, status, turnOn } from './fake-linear.mts';

const IDEA = 'request-1';
const api = workstream('api', decision);
const ticket = (title: string, state = 'Todo', day = 1) => ({ title, state, words: `${title}, please`, history: [{ at: `2026-01-0${day}T03:04:05Z`, state }] });

describe('tickets on this Mac', { skip: !chrome && !process.env.CI && 'no Chrome', concurrency: 2 }, () => {
  let browser: Browser;
  before(async () => { browser = await startBrowser(); });
  after(() => browser?.stop());

  async function setUp(t: TestContext) {
    const folder = mkdtempSync(join(tmpdir(), 'browser-local-ticket-'));
    t.after(() => rmSync(folder, { recursive: true, force: true }));
    const linear = await fakeLinear(t, folder);
    const pages = await startPages(t, linear.env);
    const url = await pages.brief('desk', api);
    const root = new URL('../..', url).href;
    const post = async (to: string, body: object) => assert.equal((await fetch(to, { method: 'POST', body: JSON.stringify(body) })).status, 200);
    const tickets = join(pages.notebook, 'topics', 'ea', 'artifacts', '2026-12-31-0323-tickets', tenantKey('/projects/shop'));
    return {
      linear, pages, url, root,
      choose: (choice: object) => post(`${root}api/linear`, choice),
      save: () => post(`${url}api/message`, { key: 'save-the-idea', mode: 'later', text: 'Pot sizes' }),
      /** What the commands of the EA send. */
      write: (body: object) => post(`${root}ea/api/ticket`, { dir: pages.folder('desk'), ...body }),
      put: (name: string, content: object | string) => {
        mkdirSync(tickets, { recursive: true });
        // A page that reads the list at that moment must not find half a file.
        const whole = join(tickets, `${name}.put`);
        writeFileSync(whole, typeof content === 'string' ? content : JSON.stringify(content));
        renameSync(whole, join(tickets, name));
      },
      read: (number: string) => JSON.parse(readFileSync(join(tickets, `${number}.json`), 'utf8')),
      open: (options = {}) => browser.page(t, url, { width: 390, ...options }),
      count: () => [1, 2, 3, 4].filter((n) => existsSync(join(pages.folder('desk'), 'submissions', `${n}.json`))).length,
      message: (n: number) => pages.submission('desk', n).submission.message,
    };
  }
  const rows = (page: Page) => page.eval(() => [...document.querySelectorAll('.tickets .what')].map((e) => (e as HTMLElement).innerText.replace(/\s+/g, ' ')));
  const buttons = (page: Page) => page.texts('.saved-ideas button');
  const unfold = async (page: Page) => {
    await page.until(() => document.querySelector('.saved-ideas') !== null, true);
    if (!(await buttons(page)).length) await page.click('.saved-ideas > summary');
  };

  test('the setting goes from None to this Mac to Linear and back, and other devices see it', async (t) => {
    const { url } = await setUp(t);
    const [page, other] = await Promise.all([browser.page(t, url, { width: 390, touch: true }), browser.page(t, url)]);
    const picked = (page: Page) => page.eval(() => [...document.querySelectorAll<HTMLInputElement>('#linear [name=tickets]')].filter((e) => e.checked).map((e) => e.parentElement!.textContent));
    assert.deepEqual(await other.texts('#open-tickets'), []);
    await page.click('#header-icons a[aria-label=Settings]');
    await until(() => page.texts('#linear .choices label'), ['Linear', 'On this Mac', 'None']);
    await until(() => picked(page), ['None']);
    await page.click('#tickets-local');
    await until(() => other.texts('#open-tickets'), ['Your tickets 0']);
    await page.eval(() => { (window as any).__old = true; location.reload(); });
    await page.until(() => !('__old' in window) && document.querySelector('#tickets-local') !== null, true);
    await until(() => picked(page), ['On this Mac']);
    assert.deepEqual(await page.texts('#linear-teams'), []);
    await page.click('#linear-on');
    await until(() => page.texts('#linear-teams'), ['Tickets from these teams']);
    assert.deepEqual(await picked(page), ['Linear']);
    await page.click('#tickets-local');
    await until(() => page.texts('#linear-teams'), []);
    await page.click('#linear-off');
    await until(() => other.texts('#open-tickets'), []);
    assert.deepEqual(await picked(page), ['None']);
  });

  test('an idea asks for a short ticket on this Mac once, and the finished card leads to the ticket', async (t) => {
    const { choose, save, open, count, message, write, pages } = await setUp(t);
    await choose({ on: false, isLocal: true });
    await save();
    const [phone, laptop] = await Promise.all([open(), open({ width: 1200 })]);
    for (const page of [phone, laptop]) {
      await unfold(page);
      assert.equal(await page.value('.saved-ideas select'), 'local/short');
      assert.doesNotMatch((await page.texts('.saved-ideas')).join(), /Linear/);
    }
    const lost = phone.fault('api/message', 'lost-reply');
    await phone.click('.saved-ideas button', 'Make a ticket');
    await lost.hit();
    for (const page of [phone, laptop]) await until(() => buttons(page), ['Ticket asked for', 'Start']);
    await phone.idle();
    assert.deepEqual([count(), message(2).mode, message(2).size], [2, 'ticket', 'short']);

    await write({ workstream: IDEA, title: 'Show the size of the pot', text: '' });
    await phone.click('#open-tickets');
    await until(() => rows(phone), ['MAC-1 Show the size of the pot Todo']);
    await pages.brief('desk', api, workstream(IDEA, { name: 'Pot sizes', status: 'done', headline: 'It is MAC-1.', tickets: ['MAC-1'], isTicketCard: true }));
    await phone.until(() => document.querySelector('.saved-ideas') === null, true);
    await phone.eval((id) => { location.hash = id; }, IDEA);
    await until(() => phone.texts('.ticket-states li'), ['MAC-1 Todo']);
    const href = await phone.eval(() => document.querySelector<HTMLAnchorElement>('.ticket-states a')!.href);
    assert.match(await (await fetch(href)).text(), /^MAC-1: Show the size of the pot\n[^]*Pot sizes/);
  });

  test('the list shows the open tickets as text, names a damaged file, and follows the EA', async (t) => {
    const { choose, put, open, write } = await setUp(t);
    put('MAC-1.json', ticket('<img src=x onerror="document.title=1"> **bold**'));
    put('MAC-2.json', ticket('Water the ferns', 'In Progress'));
    put('MAC-3.json', ticket('Old', 'Done'));
    put('MAC-4.json', '{ half');
    await choose({ on: false, isLocal: true });
    const page = await open();
    await page.click('#open-tickets');
    const first = 'MAC-1 <img src=x onerror="document.title=1"> **bold** Todo';
    await until(() => rows(page), ['MAC-2 Water the ferns In Progress', first]);
    assert.equal(await page.eval(() => document.querySelectorAll('.tickets img').length), 0);
    assert.deepEqual(await page.texts('.tickets .about'), ['Cannot be read: MAC-4.json.']);
    await write({ number: 'MAC-2', state: 'Done', text: 'Merged' });
    await until(() => rows(page), [first]);
    put('MAC-4.json', ticket('Mended', 'Todo', 2));
    await page.reload();
    await page.click('#open-tickets');
    await until(() => rows(page), ['MAC-4 Mended Todo', first]);
    assert.deepEqual(await page.texts('.tickets .about'), ['On this Mac and not done. Your EA keeps their state, and you can close one here.']);
  });

  const act = (page: Page) => page.eval(() => document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent);
  const said = (page: Page) => page.eval(() => document.querySelector('.tickets [role=status].sr-only')!.textContent);
  const lines = (page: Page) => page.eval(() => [...document.querySelectorAll('.tickets li')].map((e) => (e as HTMLElement).innerText.replace(/\s+/g, ' ')));

  test('he closes a ticket with keys alone, and Undo brings it back on each device with the state that it had', async (t) => {
    const { choose, put, open, read } = await setUp(t);
    put('MAC-1.json', ticket('Water the ferns', 'In Progress'));
    put('MAC-2.json', ticket('Paint the shed'));
    await choose({ on: false, isLocal: true });
    const [page, other] = await Promise.all([open(), open()]);
    for (const each of [page, other]) await each.click('#open-tickets');
    await until(async () => (await rows(page)).length, 2);
    await page.eval(() => document.querySelector<HTMLElement>('[aria-label="Close MAC-1"]')!.focus());
    await page.press('Enter');
    assert.equal(await act(page), 'Keep MAC-1 open');
    assert.deepEqual(await page.texts('.tickets .closing button'), ['Done', 'Cancel ticket']);
    await page.press('Tab');
    assert.equal(await act(page), 'Done');
    await page.press('Enter');
    await until(() => act(page), 'Undo closing MAC-1');
    assert.equal(await said(page), 'MAC-1 is closed as Done.');
    await until(() => lines(other), ['MAC-2 Paint the shed Todo Start Close']);
    await until(() => page.texts('#open-tickets, .tickets > summary > span:first-child'), ['Your tickets 1', 'Your tickets (1)']);
    assert.deepEqual(await lines(page), ['MAC-1 Water the ferns Closed as Done Undo', 'MAC-2 Paint the shed Todo Start Close'], 'the way back stands in its place');
    await page.press('Enter');
    await until(() => rows(page), ['MAC-1 Water the ferns In Progress', 'MAC-2 Paint the shed Todo']);
    await until(() => act(page), 'Close MAC-1');
    assert.equal(await said(page), 'MAC-1 is open again as In Progress.');
    await until(async () => (await rows(other)).length, 2);
    assert.equal(read('MAC-1').state, 'In Progress');

    await page.click('[aria-label="Close MAC-2"]');
    await page.click('.tickets .closing button', 'Cancel ticket');
    await until(() => act(page), 'Undo closing MAC-2');
    await page.click('.tickets > summary');
    // The browser tells of the fold a moment later, and of nothing when it is open again by then.
    await page.until(() => document.activeElement?.id, 'open-tickets');
    await page.click('#open-tickets');
    await until(() => lines(page), ['MAC-1 Water the ferns In Progress Start Close']);
    assert.equal(read('MAC-2').state, 'Canceled');
  });

  const unheard = 'No reply from the server, so this is perhaps not saved. You can press again.';
  const notClosed = 'Not closed: MAC-1 is Todo. You can press again.';
  /** Counts what the page sends to close a ticket or to take that back. */
  const countPresses = async (page: Page) => {
    await page.eval(() => {
      const { fetch } = window;
      (window as any).presses = 0;
      window.fetch = (...args) => {
        if (String(args[0]).endsWith('api/close-ticket')) (window as any).presses += 1;
        return fetch(...args);
      };
    });
    return () => page.eval(() => (window as any).presses);
  };
  /** One open ticket, and a page that shows the two ways to close it. */
  async function choosing(t: TestContext) {
    const all = await setUp(t);
    all.put('MAC-1.json', ticket('Water the ferns'));
    await all.choose({ on: false, isLocal: true });
    const page = await all.open();
    await page.click('#open-tickets');
    await page.click('[aria-label="Close MAC-1"]');
    const keepsOpen = () => page.eval(() => document.querySelector('.tickets .close')!.getAttribute('aria-disabled') !== 'true');
    return { ...all, page, keepsOpen, presses: await countPresses(page) };
  }

  test('a press that the server did not get is shown as not saved and goes again only when he presses, for a close and for Undo', async (t) => {
    const { page, read, presses, keepsOpen } = await choosing(t);
    const unsent = page.fault('api/close-ticket', 'lost-request');
    await page.click('.tickets .closing button', 'Done');
    await unsent.hit();
    await until(() => said(page), notClosed);
    await page.idle();
    assert.deepEqual([read('MAC-1').state, await presses(), await keepsOpen()], ['Todo', 1, true]);
    await page.click('[aria-label="Keep MAC-1 open"]');
    await until(() => lines(page), ['MAC-1 Water the ferns Todo Start Close']);

    await page.click('[aria-label="Close MAC-1"]');
    await page.click('.tickets .closing button', 'Done');
    await until(() => lines(page), ['MAC-1 Water the ferns Closed as Done Undo']);
    const lost = page.fault('api/close-ticket', 'lost-request');
    await page.click('.tickets button', 'Undo');
    await lost.hit();
    await until(() => lines(page), ['MAC-1 Water the ferns Closed as Done MAC-1 is still closed as Done. You can press again. Undo']);
    await page.idle();
    assert.deepEqual([read('MAC-1').state, await presses()], ['Done', 3]);
    await page.click('.tickets button', 'Undo');
    await until(() => lines(page), ['MAC-1 Water the ferns Todo Start Close']);
  });

  test('a press whose reply was lost closes once however many lists come, and Undo after it stands', async (t) => {
    const { page, read, presses, put, write } = await choosing(t);
    put('MAC-2.json', ticket('Paint the shed'));
    const lost = page.fault('api/close-ticket', 'lost-reply');
    const later = page.fault('api/close-ticket', 'hold', 9);
    await page.click('.tickets .closing button', 'Done');
    await lost.hit();
    for (const state of ['In Progress', 'Todo', 'In Progress']) {
      await write({ number: 'MAC-2', state });
      await until(async () => (await lines(page)).some((line) => line.startsWith(`MAC-2 Paint the shed ${state}`)), true);
    }
    assert.equal(await presses(), 1, 'the page does not press by itself');
    await until(async () => (await lines(page)).includes('MAC-1 Water the ferns Closed as Done Undo'), true);
    assert.equal(await said(page), 'MAC-1 is closed as Done.');
    later.end();
    await page.click('.tickets .undo');
    await until(async () => (await lines(page)).includes('MAC-1 Water the ferns Todo Start Close'), true);
    await write({ number: 'MAC-2', state: 'Todo' });
    await until(async () => (await lines(page)).some((line) => line.startsWith('MAC-2 Paint the shed Todo')), true);
    await page.idle();
    assert.deepEqual([await presses(), read('MAC-1').state, read('MAC-1').history.length], [2, 'Todo', 3]);
  });

  test('a ticket that he opened again elsewhere after a lost reply stays open', async (t) => {
    const { page, read, presses, url } = await choosing(t);
    const lost = page.fault('api/close-ticket', 'lost-reply');
    const later = page.fault('api/close-ticket', 'hold', 9);
    await page.click('.tickets .closing button', 'Done');
    await lost.hit();
    await until(() => page.texts('#open-tickets'), ['Your tickets 0']);
    const press = (body: object) => fetch(`${url}api/close-ticket`, { method: 'POST', headers: { origin: new URL(url).origin }, body: JSON.stringify(body) });
    const { undo } = await (await press({ number: 'MAC-1', state: 'Done', was: 'Todo' })).json();
    assert.equal((await press(undo)).status, 200);
    later.end();
    await until(() => page.texts('#open-tickets'), ['Your tickets 1']);
    await page.idle();
    assert.deepEqual([read('MAC-1').state, read('MAC-1').history.length, await presses()], ['Todo', 3, 1]);
  });

  test('a press that arrives after the page called it not saved still gets its way back', async (t) => {
    const { page, read, presses, url } = await choosing(t);
    const unsent = page.fault('api/close-ticket', 'lost-request');
    await page.click('.tickets .closing button', 'Done');
    await unsent.hit();
    await until(() => said(page), notClosed);
    await page.idle();
    await fetch(`${url}api/close-ticket`, { method: 'POST', headers: { origin: new URL(url).origin }, body: JSON.stringify({ number: 'MAC-1', state: 'Done', was: 'Todo' }) });
    await until(() => lines(page), ['MAC-1 Water the ferns Closed as Done Undo']);
    await page.click('.tickets .undo');
    await until(() => lines(page), ['MAC-1 Water the ferns Todo Start Close']);
    assert.deepEqual([await presses(), read('MAC-1').state], [2, 'Todo']);
  });

  test('after a lost reply the page learns what became of it while Linear has no answer', async (t) => {
    const { linear, root, put, open, choose } = await setUp(t);
    put('MAC-1.json', ticket('Water the ferns'));
    await turnOn(root);
    linear.fail(status(500));
    await choose({ team: SHOP.id, isPicked: true });
    const page = await open();
    await page.click('#open-tickets');
    // This line moves the row when it comes.
    await until(() => page.texts('.tickets .about .late'), ['Linear does not answer. The page tries again by itself.', '']);
    await page.click('[aria-label="Close MAC-1"]');
    const lost = page.fault('api/close-ticket', 'lost-reply');
    await page.click('.tickets .closing button', 'Done');
    await lost.hit();
    await until(() => lines(page), ['MAC-1 Water the ferns Closed as Done Undo']);
  });

  test('while the page does not know whether a press closed the ticket, no button says the opposite', async (t) => {
    const { page, read, keepsOpen } = await choosing(t);
    const asks = page.fault('api/closing', 'hold', 9);
    const lost = page.fault('api/close-ticket', 'lost-reply');
    await page.click('.tickets .closing button', 'Done');
    await lost.hit();
    await asks.hit();
    assert.equal(await said(page), unheard);
    await page.click('[aria-label="Keep MAC-1 open"]');
    assert.deepEqual(await page.texts('.tickets .closing button'), ['Done', 'Cancel ticket']);
    assert.equal(await keepsOpen(), false);
    await page.click('.tickets .closing button', 'Cancel ticket');
    const news = 'You closed it as Done before, so this press changed nothing.';
    await until(() => lines(page), [`MAC-1 Water the ferns Closed as Done ${news} Undo`]);
    assert.equal(await said(page), news);
    asks.end();
    await page.idle();
    assert.deepEqual([await lines(page), read('MAC-1').history.length], [[`MAC-1 Water the ferns Closed as Done ${news} Undo`], 2], 'an answer from before his press says nothing new');
    await page.click('.tickets button', 'Undo');
    await until(() => lines(page), ['MAC-1 Water the ferns Todo Start Close']);
    assert.equal(read('MAC-1').state, 'Todo');
  });

  test('a refusal after a press without a reply is the last word on both', async (t) => {
    const { page, write, keepsOpen } = await choosing(t);
    const asks = page.fault('api/closing', 'hold', 9);
    const unsent = page.fault('api/close-ticket', 'lost-request');
    await page.click('.tickets .closing button', 'Done');
    await unsent.hit();
    await asks.hit();
    const lists = page.fault('api/tickets', 'hold', 9);
    await write({ number: 'MAC-1', state: 'In Progress' });
    await page.click('.tickets .closing button', 'Done');
    const news = 'MAC-1 changed in between and is In Progress now, so nothing was changed here.';
    await until(() => said(page), news);
    lists.end();
    asks.end();
    await until(() => lines(page), [`MAC-1 Water the ferns In Progress Start Close ${news}`]);
    await page.idle();
    assert.deepEqual([await lines(page), await keepsOpen()], [[`MAC-1 Water the ferns In Progress Start Close ${news}`], true]);
  });

  test('a list from before the press does not bring the ticket back, and a browser that focuses no pressed button keeps his place', async (t) => {
    const { choose, put, open, write } = await setUp(t);
    put('MAC-1.json', ticket('Water the ferns'));
    put('MAC-2.json', ticket('Paint the shed'));
    await choose({ on: false, isLocal: true });
    const page = await open();
    await page.click('#open-tickets');
    await until(async () => (await rows(page)).length, 2);
    const old = page.fault('api/tickets', 'hold-reply');
    await write({ number: 'MAC-2', state: 'In Progress' });
    await old.hit();
    const newer = page.fault('api/tickets', 'hold', 9);
    // Safari does the same with a click on any button.
    await page.eval(() => {
      document.addEventListener('mousedown', (e) => { e.preventDefault(); (document.activeElement as HTMLElement).blur(); });
    });
    await page.click('[aria-label="Close MAC-1"]');
    await until(() => act(page), 'Keep MAC-1 open');
    await page.click('.tickets .closing button', 'Done');
    await until(() => act(page), 'Undo closing MAC-1');
    old.end();
    await until(async () => (await lines(page)).toSorted(), ['MAC-1 Water the ferns Closed as Done Undo', 'MAC-2 Paint the shed In Progress Start Close']);
    newer.end();
    await page.idle();
    assert.equal((await lines(page)).length, 2);
  });

  test('what the EA changed in between stays, and the page says so for a close and for Undo', async (t) => {
    const { choose, put, open, read, write } = await setUp(t);
    put('MAC-1.json', ticket('Water the ferns'));
    await choose({ on: false, isLocal: true });
    const page = await open();
    await page.click('#open-tickets');
    await page.click('[aria-label="Close MAC-1"]');
    const held = page.fault('api/close-ticket', 'hold');
    await page.click('.tickets .closing button', 'Cancel ticket');
    await held.hit();
    assert.equal(await page.eval(() => document.querySelectorAll('.tickets .closing [aria-disabled=true]').length), 2);
    await write({ number: 'MAC-1', state: 'In Progress' });
    held.end();
    const news = (state: string) => `MAC-1 changed in between and is ${state} now, so nothing was changed here.`;
    await until(() => lines(page), [`MAC-1 Water the ferns In Progress Start Close ${news('In Progress')}`]);
    assert.deepEqual([await said(page), await act(page), read('MAC-1').state], [news('In Progress'), 'Close MAC-1', 'In Progress']);

    await page.click('[aria-label="Close MAC-1"]');
    await page.click('.tickets .closing button', 'Cancel ticket');
    await until(() => act(page), 'Undo closing MAC-1');
    await write({ number: 'MAC-1', state: 'In Progress', isAsked: true });
    await until(() => lines(page), ['MAC-1 Water the ferns In Progress Start Close']);
    assert.equal(await said(page), 'MAC-1 is open again.');

    await page.click('[aria-label="Close MAC-1"]');
    await page.click('.tickets .closing button', 'Cancel ticket');
    await until(() => act(page), 'Undo closing MAC-1');
    // Changed by hand, so that the page hears nothing of it.
    put('MAC-1.json', { ...read('MAC-1'), state: 'Done', history: [...read('MAC-1').history, { at: new Date().toISOString(), state: 'Done' }] });
    await page.click('.tickets button', 'Undo');
    await until(() => lines(page), [`MAC-1 Water the ferns ${news('Done')}`]);
    assert.equal(await act(page), 'MAC-1 Water the ferns');
    assert.equal(read('MAC-1').state, 'Done');
  });

  test('a double tap closes nothing, the buttons fit a finger and a small phone, and the card follows', async (t) => {
    const { choose, put, open, read, pages } = await setUp(t);
    const long = 'Water the ferns behind the greenhouse and the Donaudampfschifffahrtsgesellschaftskapitän '.repeat(2).trim();
    put('MAC-1.json', ticket(long, 'In Progress'));
    put('MAC-2.json', ticket(long));
    await choose({ on: false, isLocal: true });
    await pages.brief('desk', workstream('ferns', { tickets: ['MAC-1'] }));
    const page = await open({ width: 320, touch: true });
    await page.click('#open-tickets');
    await until(async () => (await rows(page)).length, 2);
    assert.equal(await page.eval(() => new Set([...document.querySelectorAll('.tickets li:last-child button')].map((e) => e.getBoundingClientRect().top)).size), 1, 'Start and Close share a line');
    assert.equal(await page.eval(() => {
      const row = document.querySelector('.tickets li:last-child')!;
      return row.querySelector('.what')!.getBoundingClientRect().bottom <= row.querySelector('.close')!.getBoundingClientRect().top;
    }), true, 'the title has a line of its own');
    await page.tap('[aria-label="Close MAC-1"]');
    await page.until(() => document.querySelector('.tickets .closing button') !== null, true);
    const sizes = await page.eval(() => ({
      small: [...document.querySelectorAll('.tickets li button')].map((e) => e.getBoundingClientRect()).filter((e) => e.height < 44 || e.width < 44 || e.right > innerWidth || e.left < 0).length,
      scrolls: document.documentElement.scrollWidth > innerWidth,
    }));
    assert.deepEqual(sizes, { small: 0, scrolls: false });
    assert.deepEqual(await page.eval(() => [...document.querySelectorAll('.tickets [role=group]')].map((e) => e.getAttribute('aria-label'))), ['Close MAC-1']);
    assert.deepEqual(await page.texts('.tickets .closing p'), ['Is MAC-1 done, or do you cancel it? Its work is open here. An open EA hears of it, or else the next one.']);
    await page.tap('[aria-label="Keep MAC-1 open"]');
    await page.until(() => document.querySelector('.tickets .closing') === null, true);
    assert.equal(read('MAC-1').state, 'In Progress');
    await page.tap('[aria-label="Close MAC-1"]');
    await page.tap('.tickets .closing button', 'Done');
    await page.until(() => document.querySelector('.tickets .undo') !== null, true);
    assert.equal(await page.eval(() => document.documentElement.scrollWidth > innerWidth), false);
    await page.eval(() => { location.hash = 'ferns'; });
    await until(() => page.texts('.ticket-states li'), ['MAC-1 Done The ticket is closed, but work here is open.']);
  });

  test('a start begins work from a ticket on two devices once, and says nothing of Linear', async (t) => {
    const { choose, put, open, count, message } = await setUp(t);
    put('MAC-1.json', ticket('Water the ferns'));
    await choose({ on: false, isLocal: true });
    const [one, two] = await Promise.all([open(), open()]);
    for (const page of [one, two]) {
      await page.click('#open-tickets');
      await page.click('.tickets li button', 'Start');
      assert.equal(await page.eval(() => document.querySelector('[id="ticket/MAC-1/steer/hint"]')!.textContent), 'Your EA reads the ticket and shows you a plan here. Nothing gets built.');
    }
    await Promise.all([one, two].map((page) => page.click('.tickets .composer button', 'Start MAC-1')));
    await until(count, 1);
    assert.deepEqual([message(1).ticket.id, message(1).mode, message(1).text], ['MAC-1', 'plan', 'Work on MAC-1']);
    for (const page of [one, two]) await until(async () => (await rows(page))[0].replace(/ In work.*/, ' in work'), 'MAC-1 Water the ferns Todo in work');
    await one.eval(() => { location.hash = 'request-1'; });
    await one.until(() => document.querySelector('.mine .tag') !== null, true);
    assert.deepEqual(await one.eval(() => [...document.querySelectorAll('.mine .tag')].slice(0, 2).map((e) => [e.tagName, e.textContent])), [['SPAN', 'MAC-1'], ['SPAN', 'Plan first']]);
    await one.idle();
    assert.equal(count(), 1);
  });

  test('a card whose work and ticket disagree says so, without the button that drafts an update for Linear', async (t) => {
    const { choose, put, open, pages } = await setUp(t);
    put('MAC-1.json', ticket('Water the ferns'));
    await choose({ on: false, isLocal: true });
    await pages.brief('desk', workstream('ferns', { tickets: ['MAC-1', 'MAC-9'], tasks: [{ id: 'water', text: 'Water them', state: 'doing' }] }));
    const page = await open();
    await page.eval(() => { location.hash = 'ferns'; });
    await until(() => page.texts('.ticket-states li'), ['MAC-1 Todo Work has begun, but the ticket is still Todo.', 'MAC-9 State not known']);
    assert.deepEqual(await page.texts('.ticket-states button'), []);
  });

  test('a list of Linear on an open page gives way to that of this Mac', async (t) => {
    const { choose, put, open, root } = await setUp(t);
    put('MAC-1.json', ticket('Water the ferns'));
    await turnOn(root, SHOP);
    const page = await open();
    await page.click('#open-tickets');
    await until(async () => (await rows(page)).length, 4);
    await choose({ on: false, isLocal: true });
    await until(() => rows(page), ['MAC-1 Water the ferns Todo']);
    await choose({ on: true });
    await until(async () => (await rows(page)).length, 4);
  });

  const options = (page: Page) => page.eval(() => [...document.querySelectorAll<HTMLOptionElement>('.saved-ideas option')].map((e) => [e.value, e.textContent]));
  const wish = (page: Page, value: string) => page.eval((value) => {
    const select = document.querySelector<HTMLSelectElement>('.saved-ideas select')!;
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  }, value);

  test('with Linear on he sends one idea to this Mac, and the list shows both kinds and what is wrong with each', async (t) => {
    const { root, linear, save, open, message, count, write, put } = await setUp(t);
    await turnOn(root, SHOP);
    await save();
    const [phone, small] = await Promise.all([open({ touch: true }), open({ width: 320, touch: true })]);
    for (const page of [phone, small]) {
      await unfold(page);
      assert.deepEqual(await options(page), [['linear/complete', 'Linear, complete text'], ['linear/short', 'Linear, my words'], ['local/short', 'This Mac, my words'], ['local/complete', 'This Mac, complete text']]);
      assert.equal(await page.value('.saved-ideas select'), 'linear/complete');
      const sizes = await page.eval(() => {
        const tools = document.querySelector('.saved-ideas .composer-tools')!.getBoundingClientRect();
        const parts = [...document.querySelectorAll('.saved-ideas .composer-tools :is(select, button)')].map((e) => e.getBoundingClientRect());
        return { isInside: parts.every((e) => e.left >= tools.left - 1 && e.right <= tools.right + 1), lines: new Set(parts.map((e) => Math.round(e.top + e.height / 2))).size, scrolls: document.documentElement.scrollWidth > innerWidth };
      });
      assert.deepEqual([sizes.isInside, sizes.lines <= 2, sizes.scrolls], [true, true, false], JSON.stringify(sizes));
    }
    await wish(phone, 'local/short');
    await phone.click('.saved-ideas button', 'Make a ticket');
    await until(() => buttons(small), ['Ticket asked for', 'Start']);
    assert.deepEqual([count(), message(2).place, message(2).size], [2, 'local', 'short']);

    await write({ workstream: IDEA, title: 'Show the size of the pot', text: '' });
    await phone.click('#open-tickets');
    await until(async () => (await rows(phone)).map((row) => row.split(' ')[0]), ['SHOP-88', 'MAC-1', 'SHOP-131', 'SHOP-140']);
    assert.equal((await rows(phone))[1], 'MAC-1 Show the size of the pot Todo On this Mac');
    assert.equal((await rows(phone)).filter((row) => row.includes('On this Mac')).length, 1);
    await phone.click('.tickets li:nth-child(2) button', 'Start');
    assert.equal(await phone.eval(() => document.querySelector('[id="ticket/MAC-1/steer/hint"]')!.textContent), 'Your EA reads the ticket and shows you a plan here. Nothing gets built.');

    put('MAC-4.json', '{ half');
    linear.fail(status(500));
    linear.ahead(10 * 60_000);
    await phone.reload();
    const wrong = () => phone.eval(() => [...document.querySelectorAll('.tickets .about .late')].map((e) => e.textContent!.replace(/This is from.*ago\. /, '')));
    await until(wrong, ['Linear does not answer. The page tries again by itself.', 'Cannot be read: MAC-4.json.']);
    assert.equal((await rows(phone)).length, 4);
  });

  test('with None only the idea tells of tickets, and the list comes and goes with the files', async (t) => {
    const { save, open, message, write, put } = await setUp(t);
    await save();
    const page = await open();
    await unfold(page);
    assert.deepEqual([await options(page), await page.texts('#open-tickets'), await page.texts('.tickets')], [[['local/short', 'This Mac, my words'], ['local/complete', 'This Mac, complete text']], [], []]);
    await page.click('.saved-ideas button', 'Make a ticket');
    await until(() => buttons(page), ['Ticket asked for', 'Start']);
    assert.equal(message(2).place, 'local');
    await write({ workstream: IDEA, title: 'Show the size of the pot', text: '' });
    await until(() => page.texts('#open-tickets'), ['Your tickets 1']);
    await write({ number: 'MAC-1', state: 'Done' });
    await until(() => page.texts('#open-tickets'), []);
    put('MAC-1.sync-conflict-20270102-030405-ABCDEFG.json', ticket('Other'));
    await page.reload();
    await page.click('#open-tickets');
    await until(() => page.texts('.tickets .about'), ['A sync kept a second version of MAC-1, which is not in the list: MAC-1.sync-conflict-20270102-030405-ABCDEFG.json.']);
    assert.deepEqual(await rows(page), []);
  });
});
