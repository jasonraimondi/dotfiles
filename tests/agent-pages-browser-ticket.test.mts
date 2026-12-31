import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test, type TestContext } from 'node:test';
import { chrome, decision, focused, label, startBrowser, startPages, until, workstream, type Browser, type Page } from './page-harness.mts';
import { fakeLinear, SHOP, turnOn } from './fake-linear.mts';

const IDEA = 'request-1';
const FIELD = `[id="${IDEA}/ticket/message"]`;
const part = (name: string) => `[id="${IDEA}/ticket/message/${name}"]`;
const pick = (name: string) => `[id="${IDEA}/ticket/${name}"]`;
const teams = [
  { key: 'SHOP', name: 'Shop', states: ['Backlog', 'Todo'], people: ['Kim Park'] },
  { key: 'WARE', name: 'Warehouse', states: ['Icebox', 'Todo'] },
];
const TICKET = { title: 'Show the size of the pot', team: 'SHOP', state: 'Backlog', person: 'Me', text: 'Shoppers ask how big a pot is.' };
const drafting = (changes: object = {}) => workstream(IDEA, {
  name: 'Pot sizes', questions: [{ id: 'ticket', header: 'New ticket', question: 'Create this ticket?', draft: { ...TICKET, teams, ...changes } }],
});
const api = workstream('api', decision);

describe('a ticket from an idea', { skip: !chrome && !process.env.CI && 'no Chrome', concurrency: 2 }, () => {
  let browser: Browser;
  before(async () => { browser = await startBrowser(); });
  after(() => browser?.stop());

  async function setUp(t: TestContext) {
    const folder = mkdtempSync(join(tmpdir(), 'browser-ticket-'));
    t.after(() => rmSync(folder, { recursive: true, force: true }));
    const linear = await fakeLinear(t, folder);
    const pages = await startPages(t, linear.env);
    const url = await pages.brief('desk', api);
    await turnOn(new URL('../..', url).href, SHOP);
    const res = await fetch(`${url}api/message`, { method: 'POST', body: JSON.stringify({ key: 'save-the-idea', mode: 'later', text: 'Pot sizes' }) });
    assert.equal(res.status, 200);
    return {
      pages, url,
      open: (options = {}) => browser.page(t, url, { width: 390, ...options }),
      count: () => [1, 2, 3, 4].filter((n) => existsSync(join(pages.folder('desk'), 'submissions', `${n}.json`))).length,
      message: (n: number) => pages.submission('desk', n).submission.message,
      answer: (n: number) => pages.submission('desk', n).submission.workstreams[0].answers[0],
      handled: (n: number) => pages.write('desk', { kind: 'progress', workstream: IDEA, text: 'Read.', handled: [n] }),
    };
  }
  const unfold = (page: Page) => page.click('.saved-ideas > summary');
  const buttons = (page: Page) => page.texts('.saved-ideas button');
  const choose = (page: Page, selector: string, value: string) => page.eval((selector, value) => {
    const select = document.querySelector<HTMLSelectElement>(selector)!;
    select.focus();
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  }, selector, value);
  const parts = (page: Page) => page.eval((names) => names.map((name) => document.querySelector<HTMLSelectElement>(name)?.value), ['team', 'state', 'person'].map(part));
  const openCard = (page: Page) => page.eval((id) => { location.hash = id; }, IDEA);
  const body = (page: Page) => page.texts('.message .as-written');

  test('a lost reply and a second device leave one request, and the button keeps the focus', async (t) => {
    const { open, count, message, pages, handled } = await setUp(t);
    const [phone, laptop] = await Promise.all([open(), open({ width: 1200 })]);
    for (const page of [phone, laptop]) {
      await page.until(() => document.querySelector('.saved-ideas') !== null, true);
      if (!(await buttons(page)).length) await unfold(page);
      assert.deepEqual(await buttons(page), ['Make a ticket', 'Start']);
      assert.equal(await page.value('.saved-ideas select'), 'linear/complete');
    }
    await choose(phone, '.saved-ideas select', 'linear/short');
    const lost = phone.fault('api/message', 'lost-reply');
    await phone.click('.saved-ideas button', 'Make a ticket');
    await lost.hit();
    for (const page of [phone, laptop]) await until(() => buttons(page), ['Ticket asked for', 'Start']);
    await laptop.click('.saved-ideas button', 'Ticket asked for');
    await phone.idle();
    await laptop.idle();
    assert.deepEqual([count(), message(2).mode, message(2).size, message(2).text], [2, 'ticket', 'short', 'Pot sizes']);
    assert.equal(await phone.eval(() => (document.activeElement as HTMLElement).innerText), 'Ticket asked for');

    await pages.brief('desk', api, drafting());
    await handled(2);
    await until(() => buttons(phone), ['Open its card', 'Start']);
    await phone.click('.saved-ideas button', 'Open its card');
    await until(() => body(phone), [TICKET.title, TICKET.text]);
  });

  test('two devices that press at once with other sizes make one request', async (t) => {
    const { open, count } = await setUp(t);
    const [one, two] = await Promise.all([open(), open()]);
    const holds = [];
    for (const page of [one, two]) {
      await page.until(() => document.querySelector('.saved-ideas') !== null, true);
      if (!(await buttons(page)).length) await unfold(page);
      holds.push(page.fault('api/message', 'hold'));
    }
    await choose(two, '.saved-ideas select', 'linear/short');
    await Promise.all([one, two].map((page) => page.eval(() => {
      const button = [...document.querySelectorAll<HTMLElement>('.saved-ideas button')].find((b) => b.innerText === 'Make a ticket')!;
      button.click();
      button.click();
    })));
    await Promise.all(holds.map((hold) => hold.hit()));
    for (const hold of holds) hold.end();
    for (const page of [one, two]) await until(() => buttons(page), ['Ticket asked for', 'Start']);
    assert.equal(count(), 2);
  });

  test('he edits all of the draft, and exactly what he sees goes out with Submit', async (t) => {
    const { open, pages, answer } = await setUp(t);
    await pages.brief('desk', api, drafting({ text: 'How big?' }));
    const page = await open();
    await openCard(page);
    await until(() => body(page), [TICKET.title, 'How big?']);
    assert.deepEqual(await parts(page), ['SHOP', 'Backlog', 'Me']);
    await choose(page, part('person'), 'Kim Park');
    await choose(page, part('team'), 'WARE');
    assert.deepEqual(await parts(page), ['WARE', 'Icebox', 'Me'], 'the other team has neither that state nor that person');
    await page.click('button', 'Edit');
    assert.equal(await page.eval(focused), `${IDEA}/ticket/message/title`);
    await page.press('End');
    await page.type(' now');
    await page.click(FIELD);
    await page.press('End');
    await page.type(' Mine.');
    await until(() => page.texts('.message .saved'), ['Saved']);
    await page.click(pick('Create the ticket'));
    await until(() => label(page), ['Submit 1 answer']);
    await page.click('#send .primary');
    await until(() => page.eval(() => document.querySelector<HTMLElement>('.item')!.dataset.state), 'sent');
    assert.deepEqual(answer(2).approved, { title: `${TICKET.title} now`, team: 'WARE', state: 'Icebox', person: 'Me', text: 'How big? Mine.' });
  });

  test('a title that he empties is not sent, and "Don\'t create" is', async (t) => {
    const { open, pages, answer, count } = await setUp(t);
    await pages.brief('desk', api, drafting({ title: 'X' }));
    const page = await open();
    await openCard(page);
    await until(() => body(page), ['X', TICKET.text]);
    await page.click('button', 'Edit');
    await page.press('End');
    await page.press('Backspace');
    await page.click(pick('Create the ticket'));
    await page.click('#send .primary');
    await page.until(() => /the new ticket has no title/.test(document.querySelector('#send')!.textContent!), true);
    assert.equal(count(), 1);
    await page.click(`[id="${IDEA}/ticket/Don't create"]`);
    await page.click('#send .primary');
    await until(() => page.eval(() => document.querySelector<HTMLElement>('.item')!.dataset.state), 'sent');
    assert.deepEqual([answer(2).selected, 'approved' in answer(2)], [["Don't create"], false]);
  });

  test('all of a long title is in sight on a phone while he edits it, and Enter puts nothing into it', async (t) => {
    const { open, pages } = await setUp(t);
    const title = 'Show the size of the pot and of the plant below the price, on the page of each product and in the list of all products';
    await pages.brief('desk', api, drafting({ title }));
    const page = await open();
    await openCard(page);
    await until(() => body(page), [title, TICKET.text]);
    await page.click('button', 'Edit');
    await page.press('End');
    await page.press('Enter');
    await page.type(' now');
    assert.equal(await page.value(part('title')), `${title} now`);
    for (const sizing of ['', 'fixed']) {
      const hidden = await page.eval((selector, sizing) => {
        const field = document.querySelector<HTMLElement>(selector)!;
        field.style.setProperty('field-sizing', sizing);
        return [field.scrollHeight - field.clientHeight, field.scrollWidth - field.clientWidth].map((px) => Math.max(0, px));
      }, part('title'), sizing);
      assert.deepEqual(hidden, [0, 0], sizing || 'as the page has it');
    }
  });

  test('what he wrote about the draft stays with the idea after the card has gone', async (t) => {
    const { open, pages, url, handled } = await setUp(t);
    const send = (body: object) => fetch(`${url}api/message`, { method: 'POST', body: JSON.stringify({ workstream: IDEA, ...body }) });
    await send({ key: `ticket-${IDEA}-0`, mode: 'ticket', size: 'complete', text: 'Pot sizes' });
    await pages.brief('desk', api, drafting());
    await handled(2);
    assert.equal((await send({ key: 'about-the-draft', mode: 'auto', text: 'Use the other team' })).status, 200);
    await pages.brief('desk', api);
    const page = await open();
    await page.until(() => document.querySelector('.saved-ideas') !== null, true);
    if (!(await buttons(page)).length) await unfold(page);
    assert.deepEqual([await page.texts('.saved-ideas .mine .formatted'), await page.texts('.saved-ideas .mine .delivery')], [['Use the other team'], ['Sent']]);
    await handled(3);
    await until(() => page.texts('.saved-ideas .mine .delivery'), ['Acted on']);
  });

  test('a title edited on another device comes in, but not into the title that he is typing', async (t) => {
    const { open, pages } = await setUp(t);
    await pages.brief('desk', api, drafting());
    const [one, two] = await Promise.all([open(), open()]);
    for (const page of [one, two]) {
      await openCard(page);
      await until(() => body(page), [TICKET.title, TICKET.text]);
      await page.click('button', 'Edit');
    }
    await one.press('End');
    await one.type('A');
    await until(() => two.value(part('title')), TICKET.title);
    await one.click(`[id="${IDEA}/ticket/edit"]`);
    await two.eval(() => (document.activeElement as HTMLElement).blur());
    await until(() => two.value(part('title')), `${TICKET.title}A`);
  });

  test('the finished card links the ticket, says nothing of its state, and the idea is gone from the list', async (t) => {
    const { open, pages } = await setUp(t);
    const page = await open();
    await page.until(() => document.querySelector('.saved-ideas') !== null, true);
    if (!(await buttons(page)).length) await unfold(page);
    await page.click('.saved-ideas button', 'Make a ticket');
    await until(() => buttons(page), ['Ticket asked for', 'Start']);
    await pages.brief('desk', api, workstream(IDEA, { name: 'Pot sizes', status: 'done', headline: 'The ticket is in Linear.', tickets: ['SHOP-88'], isTicketCard: true }));
    await page.until(() => document.querySelector('.saved-ideas') === null, true);
    await openCard(page);
    await until(() => page.eval(() => [...document.querySelectorAll<HTMLAnchorElement>('.ticket-states a')].map((a) => a.href)), ['https://linear.app/plants/issue/SHOP-88']);
    assert.doesNotMatch((await page.texts('.ticket-states'))[0], /still/);
  });
});
