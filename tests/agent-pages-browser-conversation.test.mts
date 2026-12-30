import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { dirId } from '../agent-pages/store.mts';
import {
  type Browser, caret, chrome, decision, focused, type Page, questions, startBrowser, startPages,
  until, workstream,
} from './page-harness.mts';

let browser: Browser;

describe('conversations in a browser', { concurrency: 4, skip: !chrome && !process.env.CI && 'no Chrome' }, () => {
  before(async () => { browser = await startBrowser(); });
  after(() => browser?.stop());

  const STEER = '[id="api/steer"]';
  const states = (page: Page) => page.texts('.workstream .lines .delivery');
  const messagesOf = (page: Page) => page.texts('.workstream .lines .mine .formatted');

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

  test('a line follows the handover of a full EA, and answers sent during the offer are kept without a second EA', async (t) => {
    const pages = await startPages(t);
    const url = await pages.briefIn(pages.repository('shop'), 'handover', workstream('api', decision));
    const dir = pages.folder('handover');
    const page = await browser.page(t, url, { width: 390 });
    const time = (at: string) => page.eval((ms) => new Date(ms).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }), Date.parse(at));
    const now = new Date().toISOString();
    // The server looks at the handover every 30 seconds, and has to find nothing to change.
    for (const id of ['t5', 't9']) pages.herdr.place(id, dir);
    mkdirSync(join(pages.folder('home'), 'eas'));
    writeFileSync(join(pages.folder('home'), 'eas', `${dirId(dir)}.json`), JSON.stringify({ at: now, pid: process.pid, terminal: 't5' }));
    const hand = { h: 1, from: { pid: process.pid, at: now, terminal: 't5' }, own: false, tokens: 251_700, askedAt: now };
    const put = (more: object, end?: object) => {
      writeFileSync(join(dir, 'handover.json'), JSON.stringify({ ...hand, ...more }));
      if (end) writeFileSync(join(dir, 'handover.1.outcome'), JSON.stringify({ h: 1, from: hand.from, own: false, offered: true, at: now, ...end }));
    };
    const shows = async (expected: string[], selector = '.handover') => {
      await until(async () => {
        await page.eval(() => { document.dispatchEvent(new Event('visibilitychange')); });
        return page.texts(selector);
      }, expected);
    };
    await shows([]);
    put({});
    await shows(['Your EA’s memory is nearly full (about 252,000 tokens). When its helpers are done, a fresh EA replaces it. You need to do nothing.']);
    put({ askedAt: new Date(Date.now() - 61 * 60_000).toISOString() });
    await shows(['Your EA’s memory is nearly full (about 252,000 tokens). When its helpers are done, a fresh EA replaces it. This has already taken more than an hour, because your EA is still busy. You need to do nothing.']);

    put({ offeredAt: now });
    await shows(['A fresh EA is taking over. What you send is kept for it.'], '.ea-state');
    await shows([]);
    await page.click('[id="api/gate/notes"]');
    await page.type('go on');
    await page.click('#send .primary');
    await until(() => existsSync(join(dir, 'submissions', '1.json')), true);
    await shows(['A fresh EA is taking over. What you send is kept for it.'], '.ea-state');
    assert.deepEqual(pages.herdr.runs(), []);

    const to = { pid: process.pid, at: now, terminal: 't9' };
    put({ offeredAt: now, launchedAt: now, to: 't9' }, { outcome: 'taken', to });
    await shows([`A fresh EA took over at ${await time(now)}.`]);
    const earlier = new Date(Date.now() - 11 * 60_000).toISOString();
    put({ offeredAt: now, launchedAt: now, to: 't9' }, { outcome: 'taken', to, at: earlier });
    await shows([`A fresh EA took over at ${await time(earlier)}. It has written nothing here yet. Look at it in Herdr on your Mac (t9).`]);
    writeFileSync(join(dir, 'handover.1.said'), '');
    put({ offeredAt: now, launchedAt: now, to: 't9' }, { outcome: 'taken', to });
    await shows([`A fresh EA took over at ${await time(now)}. The old one does nothing more. You can close its tab in Herdr on your Mac (t5).`]);
    put({ offeredAt: now }, { outcome: 'called off', why: 'the fresh EA closed before it was ready' });
    await shows([`The change to a fresh EA failed at ${await time(now)}: the fresh EA closed before it was ready. Your EA goes on as before, and this page does not try again with it. You need to do nothing.`]);
    put({}, { outcome: 'called off', offered: false, why: 'the memory of the EA was cut to about 60,000 tokens first' });
    await shows([]);
    writeFileSync(join(dir, 'handover.1.outcome'), '');
    await shows([`This page cannot tell which EA works here, because it cannot read the file ${join(dir, 'handover.1.outcome')}. What you send is kept, but no EA reads it until you repair this on your Mac. First close each tab in Herdr that has an EA of this desk. Only then move all files named handover.* out of that folder. Your next message then starts a new EA.`], '.ea-state .status');
    assert.equal(await page.eval(() => document.documentElement.scrollWidth), 390);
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
