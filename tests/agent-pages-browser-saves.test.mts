import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, test, type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { numbered } from '../agent-pages/ea/server.mts';
import { claimRound } from '../agent-pages/grill/server.mts';
import {
  action, type Browser, caret, chrome, conflict, decision, focused, NOTES, type Page, type Pages, questions, settled,
  startBrowser, startPages, until, update, vetoBox, vetoes, workstream,
  confirmEnd,
} from './page-harness.mts';
import { png } from './picture-files.mts';

let browser: Browser;

describe('saves and conflicts in a browser', { concurrency: 4, skip: !chrome && !process.env.CI && 'no Chrome' }, () => {
  before(async () => { browser = await startBrowser(); });
  after(() => browser?.stop());

  const refusal = (page: Page) => page.texts('.actions [role=status]');
  const MESSAGE = '[id="api/send/message"]';
  const itemState = (page: Page) => page.eval(() => document.getElementById('api/send/summary')!.closest('details')!.dataset.state);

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
    await until(() => page.texts('.message .saved'), ['Not saved yet: no connection. Trying again…']);
    await pages.brief('adopt', workstream('api', { ...action('Mine'), headline: 'Taken over.' }));
    await until(() => page.texts('.headline'), ['Taken over.']);
    await until(() => page.texts('.message .saved'), ['Saved']);
    assert.equal(await page.value(MESSAGE), 'Mine and more');
    assert.equal(await itemState(page), 'ready');
  });

  test('a comment that two devices edit is a conflict, and Submit approves only the text that the page shows', async (t) => {
    const pages = await startPages(t);
    const url = await pages.brief('drafts', workstream('shop', update('One')));
    const [mine, other] = await Promise.all([browser.page(t, url), browser.page(t, url, { width: 390 })]);
    const stateOf = (page: Page) => page.eval(() => document.querySelector<HTMLElement>('.item')!.dataset.state);
    const field = '[id="shop/update/message"]';
    await mine.click('[id="shop/update/Post only"]');
    await until(() => stateOf(mine), 'ready');
    await mine.click('button', 'Edit');
    await other.click('button', 'Edit');
    const behind = other.fault('api/view', 'hold', Infinity);
    await mine.type(' mine');
    await until(() => mine.texts('.message .saved'), ['Saved']);
    await behind.hit();
    await other.type(' theirs');
    behind.end();
    await until(() => conflict(other), ['Newer: One mine']);
    await other.click('.primary');
    await until(async () => (await other.texts('#send .count'))[0].startsWith('Not submitted: '), true);
    assert.equal(numbered(join(pages.folder('drafts'), 'submissions')).length, 0);
    await other.click('.conflict button', 'Keep mine');
    await until(() => mine.texts('.message .saved'), ['Changed on another page. Leave this field to see the change.']);
    assert.equal(await mine.value(field), 'One mine');
    await mine.click('.primary');
    await until(async () => (await mine.texts('#send .count'))[0].startsWith('Not submitted: '), true);
    assert.equal(numbered(join(pages.folder('drafts'), 'submissions')).length, 0);
    await until(() => mine.value(field), 'One theirs');
    await mine.click('.primary');
    await until(() => stateOf(mine), 'sent');
    assert.equal(pages.submission('drafts').submission.workstreams[0].answers[0].approved.comment, 'One theirs');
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
    await until(() => mine.texts('.item .saved'), ['Not saved yet: refused. Trying again…']);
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
    await until(() => mine.texts('#overall .saved'), ['Not saved yet: refused. Trying again…']);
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

  test('"Take theirs" on the submission note stands when the reply to the save before it is slow', async (t) => {
    const pages = await startPages(t);
    const url = await pages.brief('note', workstream('a', decision));
    const [mine, other] = await Promise.all([browser.page(t, url), browser.page(t, url)]);
    const slow = mine.fault('api/note', 'hold-reply');
    await mine.click('#overall-notes');
    await mine.type('m');
    await slow.hit();
    await until(() => other.value('#overall-notes'), 'm');
    await other.click('#overall-notes');
    await other.type('!');
    await until(() => conflict(mine), ['Newer: m!']);
    await mine.click('#overall .conflict button', 'Take theirs');
    await until(() => conflict(mine), []);
    slow.end();
    // Longer than the reply takes to arrive.
    await sleep(1_000);
    assert.equal(await mine.value('#overall-notes'), 'm!');
    await mine.click('#send .primary');
    await until(() => existsSync(join(pages.folder('note'), 'submissions', '1.json')), true);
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
    await until(() => page.texts('.item[data-state=sent] .state'), ['✓ Sent: Yes · orig']);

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
    for (const p of [mine, other]) await until(() => p.texts('.item[data-state=sent] .state'), ['✓ Sent: Yes · orig']);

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
    await until(() => mine.texts('.item .saved'), ['Not saved yet: no connection. Trying again…']);

    await other.click('[id="a/gate/No"]');
    await other.click('#send .primary');
    await until(() => other.texts('.item[data-state=sent] .state'), ['✓ Sent: No · orig']);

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
    for (const p of [mine, other]) await until(() => p.texts('.item[data-state=sent] .state'), ['✓ Sent: Yes · orig']);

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
    await until(() => other.texts('.item[data-state=sent] .state'), ['✓ Sent: Yes · orig theirs']);

    qOffline.end();
    await mine.eval(() => window.dispatchEvent(new Event('online')));
    await until(() => mine.texts('.item .conflict .newer'), ['Newer: orig theirs']);
    await mine.click('.item .conflict button', 'Take theirs');
    await until(() => conflict(mine), []);
    await until(() => mine.texts('.item[data-state=sent] .state'), ['✓ Sent: Yes · orig theirs']);
    assert.equal((await serverView()).drafts['a/gate'], undefined);
    assert.deepEqual(await other.texts('.item[data-state=sent] .state'), ['✓ Sent: Yes · orig theirs']);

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
    for (const p of [mine, other]) await until(() => p.texts('.item[data-state=sent] .state'), ['✓ Sent: Yes · orig']);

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
    await until(() => other.texts('.item[data-state=sent] .state'), ['✓ Sent: Yes · orig']);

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
    await until(() => mine.texts('.item[data-state=sent] .state'), ['✓ Sent: remote text']);
    await until(() => other.texts('.item[data-state=sent] .state'), ['✓ Sent: remote text']);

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
    await until(() => other.texts('.item[data-state=sent] .state'), ['✓ Sent: remote text v2']);
    pauseView.end();
    await until(() => mine.texts('.item[data-state=sent] .state'), ['✓ Sent: remote text v2']);
    assert.equal(await mine.eval((sel) => document.querySelector<HTMLTextAreaElement>(sel)!.readOnly, notes), true);
  });

  test('a note that another page changes on a grill waits until the user leaves the field, and typing over it is a conflict', async (t) => {
    const pages = await startPages(t);
    const url = await pages.round('held', questions('a'));
    const [mine, other] = await Promise.all([browser.page(t, url), browser.page(t, url)]);
    const held = () => mine.texts('#q-1-a .saved');
    await mine.click(NOTES);
    await other.click(NOTES);
    await other.type('one');
    await until(held, ['Changed on another page. Leave this field to see the change.']);
    assert.equal(await mine.value(NOTES), '');
    await mine.eval(() => (document.activeElement as HTMLElement).blur());
    await until(() => mine.value(NOTES), 'one');

    await mine.click(NOTES);
    await other.type(' two');
    await until(held, ['Changed on another page. Leave this field to see the change.']);
    await mine.type('!');
    await until(() => conflict(mine), ['Newer: one two']);
    assert.equal(pages.draft('held', 'a').notes, 'one two');
  });

  /** Makes the limit of 15 seconds one second. Any other limit stays as it is, so a test that needs this one then fails. */
  const hurry = () => {
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    AbortSignal.timeout = (ms) => timeout(ms === 15_000 ? 1_000 : ms);
  };

  /** Makes the limit of 15 seconds end when the test calls `reachLimit`. */
  const limitByHand = () => {
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    AbortSignal.timeout = (ms) => {
      if (ms !== 15_000) return timeout(ms);
      const limit = new AbortController();
      addEventListener('test:limit', () => limit.abort(new DOMException('The limit is reached.', 'TimeoutError')));
      return limit.signal;
    };
  };
  const reachLimit = (page: Page) => page.eval(() => { dispatchEvent(new Event('test:limit')); });

  /** Keeps each request that changes something, so that a test can deliver one that was cut off. */
  const keepRequests = () => {
    const real = window.fetch;
    const kept: { href: string; body: unknown }[] = (window as any).__requests = [];
    window.fetch = (href, init) => {
      if (init?.method === 'POST') kept.push({ href: new URL(String(href), location.href).href, body: init.body });
      return real(href, init);
    };
  };
  async function deliverFirst(page: Page) {
    const { href, body } = await page.eval(() => (window as any).__requests[0]);
    await fetch(href, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
  }
  const sentLine = async (page: Page) => (await page.texts('#send .count')).join().replace(/ at .*/, '');
  /** What the server saved for a desk, which has no file before its first save. */
  const deskOf = (pages: Pages, name: string) => {
    const path = join(pages.folder(name), 'desk.json');
    return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : { drafts: {} };
  };

  /** The same open question on each page, with what the tests below read there. */
  const PAGES = {
    grill: {
      open: (pages: Pages) => pages.round('both', questions('a')),
      two: (pages: Pages) => pages.round('both', questions('a', 'b')), no: '#q-1-a input[value=No]', second: '#q-1-b input[value=No]', load: 'api/session?',
      field: NOTES, pick: '#q-1-a input', submit: '.actions .primary', bar: '.actions [role=status]', saved: '#q-1-a .saved',
      notes: (pages: Pages) => pages.draft('both', 'a').notes,
      picked: (pages: Pages) => pages.draft('both', 'a').selected,
      isSent: (pages: Pages) => JSON.parse(readFileSync(join(pages.folder('both'), 'rounds', '1.json'), 'utf8')).status === 'submitted',
      /** How often an agent that waits gets the answers. */
      received: (pages: Pages) => {
        let n = 0;
        while (claimRound(pages.folder('both'))) n += 1;
        return n;
      },
      item: '#q-1-a', tellsSent: (page: Page) => page.texts('.round.closed .status'), sentWords: ['Submitted · 1 of 1 answered'],
    },
    brief: {
      open: (pages: Pages) => pages.brief('both', workstream('a', decision)),
      two: (pages: Pages) => pages.brief('both', workstream('a', questions('gate', 'b'))), no: '[id="a/gate/No"]', second: '[id="a/b/No"]', load: 'api/view',
      field: '[id="a/gate/notes"]', pick: '.option input', submit: '#send .primary', bar: '#send .count', saved: '.item .saved',
      notes: (pages: Pages) => {
        const desk = join(pages.folder('both'), 'desk.json');
        return existsSync(desk) ? JSON.parse(readFileSync(desk, 'utf8')).drafts['a/gate']?.notes ?? '' : '';
      },
      picked: (pages: Pages) => deskOf(pages, 'both').drafts['a/gate']?.picked ?? [],
      isSent: (pages: Pages) => existsSync(join(pages.folder('both'), 'submissions', '1.json')),
      received: (pages: Pages) => readdirSync(join(pages.folder('both'), 'submissions')).filter((name) => /^\d+\.json$/.test(name)).length,
      item: '.item', tellsSent: async (page: Page) => [await sentLine(page)], sentWords: ['Sent 1 answer'],
    },
  };

  const NO_REPLY = 'No reply from the server. Your answers may already be sent. This page checks again by itself. You can also submit again: nothing is sent twice.';
  const SERVER_PROBLEM = NO_REPLY.replace('No reply from the server.', 'The server had a problem.');
  const NOT_ARRIVED = 'Not submitted: your answers did not reach the server. Submit again.';
  /** The state and the words of an item, the line below it, and whether both have the colour of this name. */
  const looks = (page: Page, item: string, saved: string, color: string) => page.eval((item, saved, color) => {
    const probe = document.body.appendChild(document.createElement('i'));
    probe.style.color = `var(${color})`;
    const wanted = getComputedStyle(probe).color;
    probe.remove();
    const [state, line] = [`${item} > summary .state`, saved].map((s) => document.querySelector<HTMLElement>(s)!);
    return [
      document.querySelector<HTMLElement>(item)!.dataset.state, state.innerText, line.innerText,
      getComputedStyle(state).color === wanted, getComputedStyle(line.firstElementChild ?? line).color === wanted,
      getComputedStyle(document.querySelector(item)!).borderInlineStartColor === wanted,
    ];
  }, item, saved, color);

  test('an older load of a grill that answers after a lost Submit does not end the wait for whether it arrived', async (t) => {
    const { open, pick, submit, bar, saved, load } = PAGES.grill;
    const pages = await startPages(t);
    const page = await browser.page(t, await open(pages));
    await page.click(pick);
    await until(() => page.texts(saved), ['Saved']);
    const older = page.fault(load, 'hold-reply');
    await page.eval(() => { document.dispatchEvent(new Event('visibilitychange')); });
    await older.hit();
    const offline = page.fault(load, 'lost-request', Infinity);
    page.fault('api/submit', 'lost-request');
    await page.click(submit);
    await until(() => page.texts(bar), [NO_REPLY]);
    await offline.hit();
    older.end();
    offline.end();
    await until(() => page.texts(bar), [NOT_ARRIVED]);
  });

  for (const [name, { open, two, field, pick, no, second, submit, bar, saved, load, notes, picked, isSent, received, item, tellsSent, sentWords }] of Object.entries(PAGES)) {
    test(`Submit on a ${name} without a reply does not say "Not submitted", and a second one sends nothing twice`, async (t) => {
      const pages = await startPages(t);
      const page = await browser.page(t, await open(pages));
      await page.click(pick);
      await until(() => page.texts(saved), ['Saved']);
      const offline = page.fault(load, 'lost-request', Infinity);
      page.fault('api/submit', 'lost-reply');
      await page.click(submit);
      await until(() => page.texts(bar), [NO_REPLY]);
      assert.equal(isSent(pages), true);
      const again = page.fault('api/submit', 'hold-reply');
      await page.click(submit);
      await again.hit();
      again.end();
      offline.end();
      await until(() => tellsSent(page), sentWords);
      assert.equal(received(pages), 1);
    });

    test(`a ${name} says by itself whether a Submit without a reply arrived`, async (t) => {
      const pages = await startPages(t);
      const page = await browser.page(t, await open(pages));
      await page.click(pick);
      await until(() => page.texts(saved), ['Saved']);
      for (const outcome of ['lost-request', 'lost-reply'] as const) {
        const offline = page.fault(load, 'lost-request', Infinity);
        page.fault('api/submit', outcome);
        await page.click(submit);
        await until(() => page.texts(bar), [NO_REPLY]);
        offline.end();
        if (outcome === 'lost-request') await until(() => page.texts(bar), [NOT_ARRIVED]);
      }
      await until(() => tellsSent(page), sentWords);
      assert.equal(received(pages), 1);
      if (name === 'grill') await page.until(focused, 'fold');
    });

    test(`a ${name} says that Submit got no reply before a load that hangs, and Submit goes again`, async (t) => {
      const pages = await startPages(t);
      const page = await browser.page(t, await open(pages), { before: limitByHand });
      await page.click(pick);
      await until(() => page.texts(saved), ['Saved']);
      const hung = page.fault(load, 'hold', Infinity);
      page.fault('api/submit', 'lost-request');
      await page.click(submit);
      await until(() => page.texts(bar), [NO_REPLY]);
      await page.click(submit);
      await until(() => isSent(pages), true);
      hung.end();
      await until(() => tellsSent(page), sentWords);
      assert.equal(received(pages), 1);
    });

    test(`a ${name} does not say that there was no reply when the server answers Submit with an error`, async (t) => {
      const pages = await startPages(t);
      const page = await browser.page(t, await open(pages), { before: limitByHand });
      await page.click(pick);
      await until(() => page.texts(saved), ['Saved']);
      const hung = page.fault(load, 'hold', Infinity);
      page.fault('api/submit', 500);
      await page.click(submit);
      await until(() => page.texts(bar), [SERVER_PROBLEM]);
      hung.end();
      await until(() => page.texts(bar), ['Not submitted: refused']);
    });

    test(`a second Submit on a ${name} that fails does not hide that the first one may have arrived`, async (t) => {
      const pages = await startPages(t);
      const page = await browser.page(t, await open(pages));
      await page.click(pick);
      await until(() => page.texts(saved), ['Saved']);
      const offline = page.fault(load, 'lost-request', Infinity);
      page.fault('api/submit', 'lost-request');
      await page.click(submit);
      await until(() => page.texts(bar), [NO_REPLY]);
      page.fault('api/draft', 'lost-request', Infinity);
      await page.click(field);
      await page.type('a');
      await page.click(submit);
      await until(() => page.texts(bar), ['An earlier Submit may have arrived. Not submitted this time: some answers did not save']);
      offline.end();
      await until(() => page.texts(bar), ['Not submitted: some answers did not save']);
    });

    test(`an answer with status 200 that a ${name} cannot read counts as none`, async (t) => {
      const pages = await startPages(t);
      const page = await browser.page(t, await open(pages));
      const unreadable = page.fault('api/draft', 200, Infinity);
      await page.click(pick);
      await until(() => page.texts(saved), ['Not saved yet: the answer of the server cannot be read. Trying again…']);
      unreadable.end();
      await until(() => page.texts(saved), ['Saved']);
      const offline = page.fault(load, 'lost-request', Infinity);
      page.fault('api/submit', 200);
      await page.click(submit);
      await until(() => page.texts(bar), [NO_REPLY]);
      offline.end();
      await until(() => page.texts(bar), [NOT_ARRIVED]);
    });

    test(`a save on a ${name} looks different while the page tries it again and when the server refused it`, async (t) => {
      const pages = await startPages(t);
      const page = await browser.page(t, await open(pages));
      await page.click(pick);
      await until(() => looks(page, item, saved, '--ok'), [name === 'grill' ? 'answered' : 'ready', '✓ Ready', 'Saved', true, false, true]);
      const offline = page.fault('api/draft', 'lost-request', Infinity);
      await page.click(field);
      await page.type('a');
      await until(() => looks(page, item, saved, '--warn'), ['retrying', 'Not saved', 'Not saved yet: no connection. Trying again…', true, true, true]);
      offline.end();
      await until(() => page.texts(saved), ['Saved']);
      const refusing = page.fault('api/draft', 400, Infinity);
      await page.type('b');
      await until(() => looks(page, item, saved, '--error'), ['refused', 'Not saved', 'Not saved: refused', true, true, true]);
      refusing.end();
      await page.type('c');
      await until(() => looks(page, item, saved, '--ok'), [name === 'grill' ? 'answered' : 'ready', '✓ Ready', 'Saved', true, false, true]);
      assert.equal(notes(pages), 'abc');
    });

    test(`Submit on a ${name} says that it waits for a save without an answer, and then goes`, async (t) => {
      const pages = await startPages(t);
      const page = await browser.page(t, await open(pages), { before: limitByHand });
      const hung = page.fault('api/draft', 'hold');
      await page.click(pick);
      await hung.hit();
      await page.click(submit);
      await until(() => page.texts(bar), ['Waiting for your answers to save…']);
      await reachLimit(page);
      await until(() => isSent(pages), true);
    });

    test(`a save on a ${name} that is tried again after no answer does not replace a newer one of another device`, async (t) => {
      const pages = await startPages(t);
      const url = await open(pages);
      const [mine, other] = await Promise.all([browser.page(t, url, { before: limitByHand }), browser.page(t, url)]);
      const hung = mine.fault('api/draft', 'hold');
      await mine.click(field);
      await mine.type('old');
      await hung.hit();
      await other.click(field);
      await other.type('new');
      await until(() => notes(pages), 'new');
      await until(() => conflict(mine), ['Newer: new']);
      await until(() => mine.texts(saved), ['Not saved: another page has a newer answer.']);
      // A view that shows the conflict again would call off the retry.
      const views = mine.fault(load, 'hold', Infinity);
      const retry = mine.fault('api/draft', 'hold-reply');
      await reachLimit(mine);
      await retry.hit();
      views.end();
      retry.end();
      await mine.eval(() => new Promise((done) => setTimeout(done, 2_500)));
      assert.equal(notes(pages), 'new');
    });

    test(`text on a ${name} whose save is on its way when the user leaves the page is sent once more`, async (t) => {
      const pages = await startPages(t);
      const page = await browser.page(t, await open(pages));
      const slow = page.fault('api/draft', 'hold');
      await page.click(field);
      await page.type('typed');
      await slow.hit();
      // A real navigation can end the save first, and then the page knows that it failed.
      await page.eval(() => { dispatchEvent(new Event('pagehide')); });
      await until(() => notes(pages), 'typed');
    });

    test(`a save on a ${name} that was cut off and arrives late does not bring back a pick`, async (t) => {
      const pages = await startPages(t);
      const page = await browser.page(t, await open(pages), { before: limitByHand });
      await page.eval(keepRequests);
      const hung = page.fault('api/draft', 'hold');
      await page.click(pick);
      await hung.hit();
      await reachLimit(page);
      await until(() => page.texts(saved), ['Saved']);
      await page.click(pick);
      await until(() => picked(pages), []);
      await until(() => page.texts(saved), ['Saved']);
      await deliverFirst(page);
      assert.deepEqual(picked(pages), []);
    });

    test(`a pick on a ${name} that another device took back does not return with a retry or when the page closes`, async (t) => {
      const pages = await startPages(t);
      const url = await open(pages);
      const [mine, other] = await Promise.all([browser.page(t, url), browser.page(t, url)]);
      const lost = mine.fault('api/draft', 'lost-reply');
      const offline = mine.fault('api/draft', 'lost-request', Infinity);
      await mine.click(pick);
      await lost.hit();
      const isPicked = (page: Page) => page.eval((selector) => document.querySelector<HTMLInputElement>(selector)!.checked, pick);
      await until(() => isPicked(other), true);
      await other.click(pick);
      await until(() => picked(pages), []);
      await mine.eval(() => { dispatchEvent(new Event('pagehide')); });
      await offline.hit();
      offline.end();
      await until(() => isPicked(mine), false);
      assert.deepEqual(picked(pages), []);
      await until(() => isPicked(other), false);
    });

    const isChecked = (page: Page, selector: string) =>
      page.eval((s) => document.querySelector<HTMLInputElement>(s)!.checked, selector);

    test(`Submit on a ${name} asks for a choice when a save was taken, its reply was lost and another device answered since`, async (t) => {
      const pages = await startPages(t);
      const url = await open(pages);
      const [mine, other] = await Promise.all([browser.page(t, url), browser.page(t, url)]);
      const lost = mine.fault('api/draft', 'lost-reply');
      const offline = mine.fault('api/draft', 'lost-request', Infinity);
      await mine.click(pick);
      await lost.hit();
      await until(() => isChecked(other, pick), true);
      await other.click(no);
      await until(() => conflict(mine), ['Newer: No']);
      offline.end();
      await mine.click(submit);
      await until(async () => /^Not submitted: choose an answer for /.test((await mine.texts(bar)).join()), true);
      // Longer than the wait before a retry.
      await sleep(1_500);
      assert.deepEqual(await conflict(mine), ['Newer: No']);
      assert.equal(isSent(pages), false);
      await mine.click('.conflict button', 'Keep mine');
      await until(() => picked(pages), ['Yes']);
      await mine.click(submit);
      await until(() => isSent(pages), true);
    });

    for (const [reply, isRetry] of [['the reply to the save before it is slow', false], ['a retry of the save before it is on its way', true]] as const) {
      for (const [choice, answer] of [['Keep mine', 'Yes'], ['Take theirs', 'No']] as const) {
        test(`"${choice}" on a ${name} stands when ${reply}`, async (t) => {
          const pages = await startPages(t);
          const url = await open(pages);
          const [mine, other] = await Promise.all([browser.page(t, url), browser.page(t, url)]);
          const lost = isRetry ? mine.fault('api/draft', 'lost-reply') : null;
          const slow = mine.fault('api/draft', 'hold-reply');
          await mine.click(pick);
          await lost?.hit();
          await slow.hit();
          await until(() => isChecked(other, pick), true);
          await other.click(no);
          await until(() => conflict(mine), ['Newer: No']);
          await mine.click('.conflict button', choice);
          await until(() => conflict(mine), []);
          slow.end();
          await until(() => picked(pages), [answer]);
          // Longer than the view that a late reply asks for.
          await sleep(1_000);
          assert.deepEqual(await conflict(mine), []);
          assert.equal(await isChecked(mine, answer === 'Yes' ? pick : no), true);
          await mine.click(submit);
          await until(() => isSent(pages), true);
        });
      }
    }

    test(`a second choice on a ${name} stands when the reply to the save before the first one is slow`, async (t) => {
      const pages = await startPages(t);
      const url = await open(pages);
      const [mine, other] = await Promise.all([browser.page(t, url), browser.page(t, url)]);
      const slow = mine.fault('api/draft', 'hold-reply');
      await mine.click(pick);
      await slow.hit();
      await until(() => isChecked(other, pick), true);
      await other.click(no);
      await until(() => conflict(mine), ['Newer: No']);
      await mine.click('.conflict button', 'Take theirs');
      await mine.click(pick);
      await other.click(no);
      await until(() => conflict(mine), ['Newer: no pick']);
      await mine.click('.conflict button', 'Keep mine');
      slow.end();
      await until(() => picked(pages), ['Yes']);
      await mine.click(submit);
      await until(() => isSent(pages), true);
    });

    test(`an answer on a ${name} that did not save is saved once another device takes back its newer one`, async (t) => {
      const pages = await startPages(t);
      const url = await open(pages);
      const [mine, other] = await Promise.all([browser.page(t, url), browser.page(t, url)]);
      const offline = mine.fault('api/draft', 'lost-request', Infinity);
      await mine.click(pick);
      await offline.hit();
      await other.click(no);
      await until(() => conflict(mine), ['Newer: No']);
      offline.end();
      await sleep(1_500);
      await other.click(no);
      await until(() => picked(pages), ['Yes']);
      await until(() => mine.texts(saved), ['Saved']);
      assert.deepEqual(await conflict(mine), []);
    });

    test(`Submit on a ${name} asks for a choice when another device answers while it waits for a slow reply`, async (t) => {
      const pages = await startPages(t);
      const url = await open(pages);
      const [mine, other] = await Promise.all([browser.page(t, url), browser.page(t, url)]);
      await mine.eval(() => {
        const real = window.fetch;
        window.fetch = async (...args) => {
          const res = await real(...args);
          if (String(args[0]).includes('api/draft') && !(window as any).__pass) {
            await new Promise<void>((pass) => { (window as any).__pass = pass; });
          }
          return res;
        };
      });
      await mine.click(pick);
      await until(() => isChecked(other, pick), true);
      await mine.click(submit);
      await other.click(no);
      await until(() => conflict(mine), ['Newer: No']);
      await mine.eval(() => { (window as any).__pass(); });
      await until(async () => /^Not submitted: choose an answer for /.test((await mine.texts(bar)).join()), true);
      assert.deepEqual(await conflict(mine), ['Newer: No']);
      assert.equal(isSent(pages), false);
    });

    test(`Submit on a ${name} does not send an answer of another device that this page could not load`, async (t) => {
      const pages = await startPages(t);
      const url = await open(pages);
      const [mine, other] = await Promise.all([browser.page(t, url), browser.page(t, url)]);
      const lost = mine.fault('api/draft', 'lost-reply');
      const offline = [mine.fault('api/draft', 'lost-request', Infinity), mine.fault(load, 'lost-request', Infinity)];
      await mine.click(pick);
      await lost.hit();
      await until(() => isChecked(other, pick), true);
      await other.click(no);
      await until(() => picked(pages), ['No']);
      offline[0].end();
      await mine.click(submit);
      await until(async () => /changed on another page\. Check it, then submit again\.$/.test((await mine.texts(bar)).join()), true);
      assert.equal(isSent(pages), false);
      offline[1].end();
      await until(() => isChecked(mine, no), true);
    });

    test(`Submit on a ${name} stops when another device changes an answer while it waits for a save`, async (t) => {
      const pages = await startPages(t);
      const url = await two(pages);
      const [mine, other] = await Promise.all([browser.page(t, url), browser.page(t, url)]);
      const slow = mine.fault('api/draft', 'hold');
      await mine.click(pick);
      await slow.hit();
      await mine.click(submit);
      await other.click(second);
      await until(() => isChecked(mine, second), true);
      slow.end();
      await until(() => mine.texts(bar), ['Not submitted: an answer changed on another page. Check it, then submit again.']);
      assert.equal(isSent(pages), false);
      await mine.click(submit);
      await until(() => isSent(pages), true);
    });

    test(`Submit on a ${name} says that it waits when the server does not answer it`, async (t) => {
      const pages = await startPages(t);
      const page = await browser.page(t, await open(pages));
      await page.click(pick);
      await until(() => page.texts(saved), ['Saved']);
      const hung = page.fault('api/submit', 'hold');
      await page.click(submit);
      await until(() => page.texts(bar), ['Waiting for the server to take your answers…']);
      hung.end();
      await until(() => isSent(pages), true);
    });

    test(`steady typing on a ${name} is saved, and "Saved" never stands beside newer text`, async (t) => {
      const pages = await startPages(t);
      const page = await browser.page(t, await open(pages));
      await page.click(field);
      await page.type('-');
      await until(() => page.texts(saved), ['Saved']);
      await page.eval((selector) => {
        const line = document.querySelector(selector)!;
        const lines: string[] = (window as any).__lines = [];
        let typedAt = 0;
        addEventListener('input', () => { typedAt = performance.now(); }, true);
        // A slow machine can make a pause that ends the typing, and the save after it is not quiet.
        new MutationObserver(() => { if (performance.now() - typedAt < 500) lines.push(line.textContent!); })
          .observe(line, { childList: true, characterData: true, subtree: true });
      }, saved);
      const deadline = Date.now() + 4_500;
      while (notes(pages) === '-' && Date.now() < deadline) {
        await page.type('x');
        const text = await page.value(field);
        const [line] = await page.texts(saved);
        if (line === 'Saved') assert.equal(notes(pages), text);
        await sleep(100);
      }
      assert.notEqual(notes(pages), '-');
      // A screen reader reads each new line, so a save in the middle of typing is quiet.
      assert.deepEqual(await page.eval(() => (window as any).__lines.filter(Boolean)), []);
      const text = await page.value(field);
      await until(() => page.texts(saved), ['Saved']);
      assert.equal(notes(pages), text);
    });

    test(`a save on a ${name} that a proxy refuses without a word still says why`, async (t) => {
      const pages = await startPages(t);
      const page = await browser.page(t, await open(pages));
      await page.eval(() => { window.fetch = async () => new Response('', { status: 502 }); });
      await page.click(pick);
      await until(() => page.texts(saved), ['Not saved yet: the server answered 502. Trying again…']);
    });
  }

  test('a push shows although a request for the view before it gets no answer, on both pages', async (t) => {
    const pages = await startPages(t);
    const [grill, brief] = await Promise.all([
      browser.page(t, await PAGES.grill.open(pages), { before: hurry }), browser.page(t, await pages.brief('desk', workstream('a')), { before: hurry }),
    ]);
    const hung = [grill.fault('api/session?', 'hold'), brief.fault('api/view', 'hold')];
    await Promise.all([pages.round('both', questions('b')), pages.brief('desk', workstream('a', { headline: 'Pushed.' }))]);
    await Promise.all(hung.map((fault) => fault.hit()));
    await grill.until(() => document.querySelector('#q-1-b, #q-2-b') !== null, true);
    await until(() => brief.texts('.headline'), ['Pushed.']);
  });

  test('a brief says that its answers were sent when only the reply to Submit was lost', async (t) => {
    const pages = await startPages(t);
    const page = await browser.page(t, await PAGES.brief.open(pages));
    await page.click('.option input');
    await until(() => page.texts('.item .saved'), ['Saved']);
    page.fault('api/submit', 'lost-reply');
    await page.click('#send .primary');
    await until(() => sentLine(page), 'Sent 1 answer');
    assert.deepEqual(await page.texts('.item[data-state=sent] .state'), ['✓ Sent: Yes']);
  });

  test('a brief corrects "No reply" once it can load again, also for a note alone', async (t) => {
    const pages = await startPages(t);
    const page = await browser.page(t, await PAGES.brief.open(pages));
    await page.click('#overall-notes');
    await page.type('whole');
    await until(() => page.texts('#overall .saved'), ['Saved']);
    const offline = page.fault('api/view', 'lost-request', Infinity);
    page.fault('api/submit', 'lost-reply');
    await page.click('#send .primary');
    await until(() => page.texts('#send .count'), [NO_REPLY.replace('answers', 'note')]);
    offline.end();
    await until(() => sentLine(page), 'Sent your note');
  });

  test('a save of an answer or a note that was cut off and arrives after Submit does not open it again', async (t) => {
    const pages = await startPages(t);
    const url = await PAGES.brief.open(pages);
    const [answers, note] = await Promise.all([
      browser.page(t, url, { before: hurry }), browser.page(t, await pages.brief('note', workstream('a', decision)), { before: hurry }),
    ]);
    await Promise.all([answers.eval(keepRequests), note.eval(keepRequests)]);
    const hung = [answers.fault('api/draft', 'hold'), note.fault('api/note', 'hold')];
    await answers.click('.option input');
    await note.click('#overall-notes');
    await note.type('whole');
    await Promise.all(hung.map((fault) => fault.hit()));
    await Promise.all([answers.click('#send .primary'), note.click('#send .primary')]);
    await until(() => sentLine(answers), 'Sent 1 answer');
    await until(() => sentLine(note), 'Sent your note');
    await Promise.all([deliverFirst(answers), deliverFirst(note)]);
    assert.deepEqual(deskOf(pages, 'both').drafts, {});
    assert.equal(deskOf(pages, 'note').notes, '');
  });

  test('a brief that closes with a save on its way does not open an answer that another device sent', async (t) => {
    const pages = await startPages(t);
    const url = await PAGES.brief.open(pages);
    const [mine, other] = await Promise.all([browser.page(t, url), browser.page(t, url)]);
    // The server takes the save, and its reply does not come.
    await mine.eval(() => {
      const real = window.fetch;
      window.fetch = async (...args) => {
        const res = await real(...args);
        return String(args[0]).includes('api/draft') ? new Promise(() => {}) : res;
      };
    });
    await mine.click('.option input');
    await until(() => other.texts('#send .primary'), ['Submit 1 answer']);
    await other.click('#send .primary');
    await until(() => sentLine(other), 'Sent 1 answer');
    await mine.eval(() => { dispatchEvent(new Event('pagehide')); });
    await other.eval(() => new Promise((done) => setTimeout(done, 500)));
    assert.deepEqual(deskOf(pages, 'both').drafts, {});
  });

  test('a brief does not say "Sent" when Submit never arrived and the user then takes his input back', async (t) => {
    const pages = await startPages(t);
    const [note, answer] = await Promise.all([
      browser.page(t, await pages.brief('note', workstream('a', decision))), browser.page(t, await pages.brief('both', workstream('a', decision))),
    ]);
    await note.click('#overall-notes');
    await note.type('w');
    await until(() => note.texts('#overall .saved'), ['Saved']);
    await answer.click('[id="a/gate/Yes"]');
    await answer.click('#send .primary');
    await until(() => sentLine(answer), 'Sent 1 answer');
    // It then tells of this Submit no more, so a "Sent" below can only be of the one that never arrives.
    await answer.reload();
    await answer.click('.item summary');
    await answer.click('.item button', 'Change');
    await answer.click('[id="a/gate/No"]');
    await until(() => answer.texts('.item .saved'), ['Saved']);
    for (const page of [note, answer]) {
      page.fault('api/submit', 'lost-request');
      await page.click('#send .primary');
      await until(() => page.texts('#send .count'), [page === note ? NOT_ARRIVED.replace('answers', 'note') : NOT_ARRIVED]);
    }
    await note.click('#overall-notes');
    await note.press('Backspace');
    await until(() => deskOf(pages, 'note').notes, '');
    await answer.click('[id="a/gate/No"]');
    await until(() => deskOf(pages, 'both').drafts, {});
    await until(() => answer.texts('.item .saved'), ['Saved']);
    await Promise.all(['note', 'both'].map((name) => pages.brief(name, workstream('a', { ...decision, headline: 'Pushed.' }))));
    for (const page of [note, answer]) {
      await until(() => page.texts('.headline'), ['Pushed.']);
      assert.doesNotMatch(await sentLine(page), /^Sent/);
    }
  });

  test('a brief that comes before the reply to a cleared answer shows no newer answer of another page', async (t) => {
    const pages = await startPages(t);
    const page = await browser.page(t, await pages.brief('both', workstream('a', decision)));
    await page.click('[id="a/gate/Yes"]');
    await page.click('#send .primary');
    await until(() => sentLine(page), 'Sent 1 answer');
    await until(async () => (await page.texts('.item[data-state=sent]')).length, 1);
    await page.click('.item summary');
    await page.click('.item button', 'Change');
    await page.click('[id="a/gate/No"]');
    await until(() => page.texts('.item .saved'), ['Saved']);
    const lost = page.fault('api/draft', 'lost-reply');
    await page.click('[id="a/gate/No"]');
    await lost.hit();
    await until(() => deskOf(pages, 'both').drafts, {});
    await pages.brief('both', workstream('a', { ...decision, headline: 'Pushed.' }));
    await until(() => page.texts('.headline'), ['Pushed.']);
    assert.deepEqual(await conflict(page), []);
  });

  test('a held reply to a cleared answer, let go after a push, does not bring the sent answer back as a draft', async (t) => {
    const pages = await startPages(t);
    const page = await browser.page(t, await pages.brief('both', workstream('a', { actions: [{ id: 'gate', text: 'Send it.' }] })));
    const note = '[id="a/gate/notes"]';
    const empty = async () => {
      await page.click(note);
      await page.eval((s) => (document.querySelector(s) as HTMLTextAreaElement).select(), note);
      await page.press('Backspace');
    };
    const drafted = () => deskOf(pages, 'both').drafts['a/gate'];
    await page.click('[id="a/gate/Done"]');
    await page.click(note);
    await page.type('old');
    await page.click('#send .primary');
    await until(() => sentLine(page), 'Sent 1 answer');
    await until(async () => (await page.texts('.item[data-state=sent]')).length, 1);
    await page.click('.item summary');
    await page.click('.item button', 'Change');
    await empty();
    await page.type('new');
    await page.click('[id="a/gate/Done"]');
    await until(drafted, { picked: [], notes: 'new' });
    await until(() => page.texts('.item .saved'), ['Saved']);
    const held = page.fault('api/draft', 'hold-reply');
    await empty();
    await held.hit();
    assert.equal(drafted(), undefined);
    await pages.brief('both', workstream('a', { actions: [{ id: 'gate', text: 'Send it.' }], headline: 'Pushed.' }));
    await until(() => page.texts('.headline'), ['Pushed.']);
    held.end();
    await until(() => page.texts('.item .saved'), ['Saved']);
    assert.deepEqual(await page.texts('.item[data-state=sent] .state'), ['Blank, so your sent answer stays: Done · old']);
    assert.equal(await page.eval(() => (document.getElementById('a/gate/Done') as HTMLInputElement).checked), false);
    assert.equal(drafted(), undefined);
  });

  /** Sends a pick and a note, opens the answer again with Change and leaves both empty, with the focus in the note. */
  async function clearSent(page: Page, pages: Pages, note: string) {
    const drafted = () => deskOf(pages, 'both').drafts['a/gate'];
    await page.click('[id="a/gate/Yes"]');
    if (note) {
      await page.click('[id="a/gate/notes"]');
      await page.type(note);
    }
    await page.click('#send .primary');
    await until(() => sentLine(page), 'Sent 1 answer');
    await until(async () => (await page.texts('.item[data-state=sent]')).length, 1);
    await page.click('.item summary');
    await page.click('.item button', 'Change');
    await until(() => drafted()?.picked, ['Yes']);
    await page.click('.item button', 'Clear selection');
    await page.click('[id="a/gate/notes"]');
    if (note) {
      await page.eval(() => (document.activeElement as HTMLTextAreaElement).select());
      await page.press('Backspace');
    }
    await until(drafted, undefined);
    await until(() => page.texts('.item .saved'), ['Saved']);
  }
  const push = async (page: Page, pages: Pages, headline: string) => {
    await pages.brief('both', workstream('a', { ...decision, headline }));
    await until(() => page.texts('.headline'), [headline]);
  };

  test('a push leaves a cleared answer open while the user is in its note, and closes it once he has left', async (t) => {
    const pages = await startPages(t);
    const page = await browser.page(t, await PAGES.brief.open(pages));
    await clearSent(page, pages, 'old');
    const stays = ['Blank, so your sent answer stays: Yes · old'];
    for (const headline of ['One.', 'Two.']) {
      await push(page, pages, headline);
      assert.deepEqual(await page.texts('.item .state'), stays);
      assert.equal(await page.eval(focused), 'a/gate/notes');
    }
    assert.equal(deskOf(pages, 'both').drafts['a/gate'], undefined);
    await page.type('new');
    await until(() => deskOf(pages, 'both').drafts['a/gate'], { picked: [], notes: 'new' });
    assert.equal(await page.value('[id="a/gate/notes"]'), 'new');

    for (const _ of 'new') await page.press('Backspace');
    await until(() => deskOf(pages, 'both').drafts['a/gate'], undefined);
    await until(() => page.texts('.item .saved'), ['Saved']);
    await page.click('.headline');
    await push(page, pages, 'Three.');
    await until(() => page.texts('.item .state'), ['✓ Sent: Yes · old']);
    assert.equal(await page.eval(() => (document.getElementById('a/gate/notes') as HTMLTextAreaElement).readOnly), true);
  });

  test('a push leaves an answer open while the user is on the pick or the "Explain this" that he took back', async (t) => {
    for (const control of ['pick', 'explain']) {
      const pages = await startPages(t);
      const page = await browser.page(t, await PAGES.brief.open(pages));
      await clearSent(page, pages, '');
      const desk = () => deskOf(pages, 'both').drafts['a/gate'];
      const press = () => (control === 'pick' ? page.click('[id="a/gate/No"]') : page.click('.item .explain'));
      const here = () => page.eval((name) => document.activeElement!.matches(name === 'pick' ? '[id="a/gate/No"]' : '.explain'), control);
      await press();
      await until(() => desk() !== undefined, true);
      await press();
      await until(desk, undefined);
      await until(() => page.texts('.item .saved'), ['Saved']);
      await push(page, pages, 'Pushed.');
      assert.equal(await here(), true, control);
      assert.deepEqual(await page.texts('.item .state'), ['Blank, so your sent answer stays: Yes'], control);
      await page.press(' ');
      await until(() => desk() !== undefined, true);
    }
  });

  test('a push leaves a veto open while the user is in the reason that he emptied', async (t) => {
    const pages = await startPages(t);
    const brief = (headline: string) => pages.brief('both', workstream('a', { settled, headline }));
    const page = await browser.page(t, await brief('One.'));
    const desk = () => deskOf(pages, 'both').drafts['a/settled/gate'];
    const reason = '[id="a/settled/gate/notes"]';
    await page.click(vetoBox);
    await page.type('why');
    await page.click('#send .primary');
    await until(() => page.texts('[id="a/settled/gate/change"]'), ['Change']);
    await page.click('[id="a/settled/gate/change"]');
    await until(() => desk()?.picked, ['Veto']);
    await page.click(vetoBox);
    await page.click(reason);
    await page.eval(() => (document.activeElement as HTMLTextAreaElement).select());
    await page.press('Backspace');
    await until(desk, undefined);
    await until(async () => (await page.texts('.settled .saved'))[0], 'Saved');
    await brief('Two.');
    await until(() => page.texts('.headline'), ['Two.']);
    assert.equal(await page.eval(focused), 'a/settled/gate/notes');
    await page.type('more');
    await until(() => desk()?.notes, 'more');
  });

  test('an answer that another device sends leaves the one open that the user is in, and his next words go on top of it', async (t) => {
    const pages = await startPages(t);
    const url = await PAGES.brief.open(pages);
    const [mine, other] = await Promise.all([browser.page(t, url), browser.page(t, url)]);
    await clearSent(mine, pages, '');
    await until(() => other.texts('.item[data-state=sent] .state'), ['✓ Sent: Yes']);
    await other.click('.item summary');
    await other.click('.item button', 'Change');
    await until(() => PAGES.brief.picked(pages), ['Yes']);
    await other.click('[id="a/gate/No"]');
    await until(() => PAGES.brief.picked(pages), ['No']);
    await other.click('#send .primary');
    await until(() => mine.texts('.item[data-state=sent] .state'), ['✓ Sent: No']);
    assert.equal(await mine.eval(focused), 'a/gate/notes');
    assert.deepEqual(await mine.texts('#send .primary'), ['Submit']);
    await mine.type('because');
    await until(() => deskOf(pages, 'both').drafts['a/gate'], { picked: ['No'], notes: 'because' });
    assert.deepEqual(await conflict(mine), []);
  });

  test('Submit closes an answer that was opened again, also when the focus stays in its note', async (t) => {
    const pages = await startPages(t);
    const page = await browser.page(t, await PAGES.brief.open(pages));
    await clearSent(page, pages, 'old');
    await page.type('new');
    await until(() => deskOf(pages, 'both').drafts['a/gate'], { picked: [], notes: 'new' });
    // Safari on a phone leaves the focus where it is when the user taps a button.
    await page.eval(() => document.querySelector<HTMLElement>('#send .primary')!.click());
    await until(() => page.texts('.item .state'), ['✓ Sent: new']);
    await until(() => page.eval(() => (document.getElementById('a/gate/notes') as HTMLTextAreaElement).readOnly), true);
  });

  const LEAVE_FIELD = 'Changed on another page. Leave this field to see the change.';
  const OUTDATED = 'Not submitted: an answer changed on another page. Check it, then submit again.';

  /** Replaces the note in one go. Letter by letter, the other device could still show a save from halfway. */
  async function replaceNote(page: Page, letter: string) {
    await page.click('[id="a/gate/notes"]');
    await page.eval(() => (document.activeElement as HTMLTextAreaElement).select());
    if (letter) await page.type(letter);
    else await page.press('Backspace');
  }
  /** Types a new note without a pick in a sent answer, which another device then empties while the user is still in it. */
  async function clearedElsewhere(t: TestContext, pages: Pages, url: string, { sent, note }: { sent: string; note: string }) {
    const gate = () => deskOf(pages, 'both').drafts['a/gate'];
    const mine = await browser.page(t, url);
    await clearSent(mine, pages, sent);
    await mine.type(note);
    await until(gate, { picked: [], notes: note });
    const other = await browser.page(t, url);
    await until(() => other.value('[id="a/gate/notes"]'), note);
    await replaceNote(other, '');
    await until(gate, undefined);
    await until(() => mine.texts('.item .saved'), [LEAVE_FIELD]);
    return mine;
  }
  const picks = (page: Page) => page.eval(() => [...document.querySelectorAll<HTMLInputElement>('.item input:checked')].map((box) => box.value));

  test('a pick that the user took back stays away when another device empties his note, also after "Keep mine"', async (t) => {
    const pages = await startPages(t);
    const mine = await clearedElsewhere(t, pages, await PAGES.brief.open(pages), { sent: 'old', note: 'wait' });
    assert.deepEqual(await picks(mine), []);
    await mine.type(' yet');
    await until(() => conflict(mine), ['Newer: old']);
    assert.deepEqual(await picks(mine), []);
    await mine.click('.conflict button', 'Keep mine');
    await until(() => deskOf(pages, 'both').drafts['a/gate'], { picked: [], notes: 'wait yet' });
    await mine.click('#send .primary');
    await until(() => mine.texts('.item .state'), ['✓ Sent: wait yet']);
  });

  test('a pick that the user took back stays away when the sent note is the same as the one that another device empties', async (t) => {
    const pages = await startPages(t);
    const mine = await clearedElsewhere(t, pages, await PAGES.brief.open(pages), { sent: 'wait', note: 'wait' });
    assert.deepEqual(await picks(mine), []);
    await mine.type(' yet');
    await until(() => deskOf(pages, 'both').drafts['a/gate'], { picked: [], notes: 'wait yet' });
    assert.deepEqual(await conflict(mine), []);
  });

  test('a note that another device emptied shows the sent answer again once the user leaves it', async (t) => {
    const pages = await startPages(t);
    const mine = await clearedElsewhere(t, pages, await PAGES.brief.open(pages), { sent: 'old', note: 'wait' });
    await mine.click('.headline');
    await until(() => mine.texts('.item .state'), ['✓ Sent: Yes · old']);
    assert.equal(deskOf(pages, 'both').drafts['a/gate'], undefined);
  });

  const SUBMITS: [string, (page: Page) => Promise<void>][] = [
    // Safari on a phone leaves the focus where it is when the user taps a button.
    ['a tap that leaves the focus in the note', (page) => page.eval(() => document.querySelector<HTMLElement>('#send .primary')!.click())],
    ['a click', (page) => page.click('#send .primary')],
  ];

  test('a pick made beside a note that another device emptied is sent with the note that the page shows', async (t) => {
    const pages = await startPages(t);
    const mine = await clearedElsewhere(t, pages, await PAGES.brief.open(pages), { sent: 'old', note: 'wait' });
    await mine.eval(() => document.getElementById('a/gate/No')!.click());
    await until(() => deskOf(pages, 'both').drafts['a/gate'], { picked: ['No'], notes: 'wait' });
    await until(() => mine.texts('.item .saved').then((texts) => texts.includes(LEAVE_FIELD)), false);
    await mine.click('.headline');
    assert.equal(await mine.value('[id="a/gate/notes"]'), 'wait');
    await SUBMITS[0][1](mine);
    await until(() => mine.texts('.item .state'), ['✓ Sent: No · wait']);
  });

  test('a press that ends outside Submit does not refuse the next Submit by keyboard', async (t) => {
    const pages = await startPages(t);
    const url = await PAGES.brief.open(pages);
    const [mine, other] = await Promise.all([browser.page(t, url), browser.page(t, url)]);
    await mine.click('[id="a/gate/notes"]');
    await mine.type('mine');
    await until(() => other.value('[id="a/gate/notes"]'), 'mine');
    await replaceNote(other, 'X');
    await until(() => mine.texts('.item .saved'), [LEAVE_FIELD]);
    await mine.drag('#send .primary', '.headline');
    await until(() => mine.value('[id="a/gate/notes"]'), 'X');
    assert.equal(PAGES.brief.isSent(pages), false);
    // A click from script has the `detail` 0 of a click by keyboard.
    await SUBMITS[0][1](mine);
    await until(() => mine.texts('.item .state'), ['✓ Sent: X']);
  });

  for (const [name, press] of SUBMITS) {
    for (const theirs of ['', 'X']) {
      test(`Submit with ${name} sends nothing while it shows a note that another device ${theirs ? 'changed' : 'emptied'}`, async (t) => {
        const pages = await startPages(t);
        const url = await pages.brief('both', workstream('a', questions('gate', 'b')));
        const [mine, other] = await Promise.all([browser.page(t, url), browser.page(t, url)]);
        const drafts = () => deskOf(pages, 'both').drafts;
        await mine.click('[id="a/b/No"]');
        await mine.click('[id="a/gate/notes"]');
        await mine.type('mine');
        await until(() => [drafts()['a/gate']?.notes, drafts()['a/b']?.picked], ['mine', ['No']]);
        await until(() => other.value('[id="a/gate/notes"]'), 'mine');
        await replaceNote(other, theirs);
        await until(() => drafts()['a/gate']?.notes ?? '', theirs);
        await until(async () => (await mine.texts('.item .saved')).includes(LEAVE_FIELD), true);
        assert.equal(await mine.value('[id="a/gate/notes"]'), 'mine');
        const count = theirs ? 'Submit 2 answers' : 'Submit 1 answer';
        await until(() => mine.texts('#send .primary'), [count]);

        await press(mine);
        await until(() => mine.texts('#send .count'), [OUTDATED]);
        assert.equal(PAGES.brief.isSent(pages), false);
        assert.equal(await mine.value('[id="a/gate/notes"]'), theirs);
        await until(() => mine.texts('#send .primary'), [count]);
        await press(mine);
        await until(() => PAGES.brief.isSent(pages), true);
        await until(() => sentLine(mine), theirs ? 'Sent 2 answers' : 'Sent 1 answer');
      });
    }
  }

  test('Submit sends nothing when another device changes the note that the user is in while a save is on its way', async (t) => {
    const pages = await startPages(t);
    const url = await pages.brief('both', workstream('a', questions('gate', 'b')));
    const [mine, other] = await Promise.all([browser.page(t, url), browser.page(t, url)]);
    await mine.click('[id="a/gate/notes"]');
    await mine.type('mine');
    await until(() => other.value('[id="a/gate/notes"]'), 'mine');
    const held = mine.fault('api/draft', 'hold');
    await mine.eval(() => document.getElementById('a/b/No')!.click());
    await held.hit();
    await SUBMITS[0][1](mine);
    await other.click('[id="a/gate/notes"]');
    await other.type('X');
    await until(async () => (await mine.texts('.item .saved')).includes(LEAVE_FIELD), true);
    held.end();
    await until(() => mine.texts('#send .count'), [OUTDATED]);
    assert.equal(PAGES.brief.isSent(pages), false);
  });

  test('Submit sends nothing when another device changed the note with the answers that the user is in', async (t) => {
    for (const [name, press] of SUBMITS) {
      const pages = await startPages(t);
      const url = await PAGES.brief.open(pages);
      const [mine, other] = await Promise.all([browser.page(t, url), browser.page(t, url)]);
      await mine.click('#overall-notes');
      await mine.type('mine');
      await until(() => other.value('#overall-notes'), 'mine');
      await other.click('#overall-notes');
      await other.type('X');
      await until(() => mine.texts('#overall .saved'), [LEAVE_FIELD]);
      await press(mine);
      await until(() => mine.texts('#send .count'), [OUTDATED]);
      assert.equal(await mine.value('#overall-notes'), await other.value('#overall-notes'), name);
      assert.equal(PAGES.brief.isSent(pages), false, name);
    }
  });

  for (const answer of ['Yes', 'No']) {
    test(`a brief says neither "Sent" nor "Not submitted" when Submit never arrived and another device sends ${answer === 'Yes' ? 'the same' : 'another'} answer`, async (t) => {
      const pages = await startPages(t);
      const url = await PAGES.brief.open(pages);
      const [mine, other] = await Promise.all([browser.page(t, url), browser.page(t, url)]);
      await mine.click('[id="a/gate/Yes"]');
      await until(() => mine.texts('.item .saved'), ['Saved']);
      mine.fault('api/submit', 'lost-request');
      await mine.click('#send .primary');
      await until(() => mine.texts('#send .count'), [NOT_ARRIVED]);
      await until(() => other.texts('#send .primary'), ['Submit 1 answer']);
      if (answer === 'No') {
        await other.click('[id="a/gate/No"]');
        await until(() => PAGES.brief.picked(pages), ['No']);
        await until(() => other.texts('.item .saved'), ['Saved']);
      }
      await other.click('#send .primary');
      await until(() => mine.texts('.item[data-state=sent] .state'), [`✓ Sent: ${answer}`]);
      assert.deepEqual(await mine.texts('#send .count'), []);
    });
  }

  test('"Not submitted" goes from a brief when a push drops the answer, or another device sends the note', async (t) => {
    const pages = await startPages(t);
    const [answer, noteUrl] = [await browser.page(t, await PAGES.brief.open(pages)), await pages.brief('note', workstream('a', decision))];
    const [note, other] = await Promise.all([browser.page(t, noteUrl), browser.page(t, noteUrl)]);
    await answer.click('.option input');
    await until(() => answer.texts('.item .saved'), ['Saved']);
    await note.click('#overall-notes');
    await note.type('whole');
    await until(() => note.texts('#overall .saved'), ['Saved']);
    for (const page of [answer, note]) {
      page.fault('api/submit', 'lost-request');
      await page.click('#send .primary');
      await until(() => page.texts('#send .count'), [page === note ? NOT_ARRIVED.replace('answers', 'note') : NOT_ARRIVED]);
    }
    await pages.brief('both', workstream('a', questions('next')));
    await until(() => answer.texts('.item h4'), ['next']);
    assert.doesNotMatch(await sentLine(answer), /^Not submitted/);
    await until(() => other.texts('#send .primary'), ['Submit your note']);
    await other.click('#send .primary');
    await until(() => note.value('#overall-notes'), '');
    assert.doesNotMatch(await sentLine(note), /^Not submitted/);
  });

  const submissionOf = (pages: Pages, n: number) => {
    const path = join(pages.folder('both'), 'submissions', `${n}.json`);
    if (!existsSync(path)) return null;
    const { workstreams, notes } = JSON.parse(readFileSync(path, 'utf8')).submission;
    return { text: JSON.stringify(workstreams), notes };
  };
  /** Opens a brief with two questions, and submits an answer to the first one and maybe a note. No reply and no view comes. */
  async function submitLost(t: TestContext, first: 'lost-request' | 'lost-reply', view: 'hold' | 404, note = '') {
    const pages = await startPages(t);
    const page = await browser.page(t, await PAGES.brief.two(pages), { before: limitByHand });
    await page.click('[id="a/gate/Yes"]');
    await until(async () => (await page.texts('.item .saved'))[0], 'Saved');
    if (note) {
      await page.click('#overall-notes');
      await page.type(note);
      await until(() => page.texts('#overall .saved'), ['Saved']);
    }
    const views = page.fault('api/view', view, Infinity);
    page.fault('api/submit', first);
    await page.click('#send .primary');
    await until(() => page.texts('#send .count'), [NO_REPLY]);
    return { pages, page, views };
  }

  for (const first of ['lost-request', 'lost-reply'] as const) {
    test(`a brief says "Sent" for a second Submit before a load that hangs ends, after a ${first}`, async (t) => {
      const { pages, page, views } = await submitLost(t, first, 'hold', 'whole');
      await page.click('#send .primary');
      await until(async () => (await sentLine(page)).startsWith('Sent 1 answer'), true);
      assert.deepEqual(await page.eval(() => {
        const button = document.querySelector<HTMLButtonElement>('#send .primary')!;
        return [button.innerText, button.className];
      }), ['Submit', 'primary hollow']);
      views.end();
      await until(async () => (await page.texts('.item .state'))[0], '✓ Sent: Yes');
      // The view that was held can be older than the Submit, and the one after it clears the note.
      await until(() => page.value('#overall-notes'), '');
      assert.match(await sentLine(page), /^Sent 1 answer/);
      assert.equal(PAGES.brief.received(pages), 1);
    });
  }

  for (const view of ['hold', 404] as const) {
    for (const [what, edit, wanted] of [
      ['the same answer', (page: Page) => page.click('[id="a/gate/No"]'), { ready: '1 answer in a ready to submit.', picks: ['gate', 'No'], notes: '' }],
      ['another answer', (page: Page) => page.click('[id="a/b/No"]'), { ready: '1 answer in a ready to submit.', picks: ['b', 'No'], notes: '' }],
      ['the note', async (page: Page) => { await page.click('#overall-notes'); await page.press('End'); await page.type('!'); },
        { ready: 'your note ready to submit.', picks: [], notes: 'whole!' }],
    ] as const) {
      test(`a change to ${what} goes with the next Submit while the view after the last one ${view === 'hold' ? 'hangs' : 'fails'}`, async (t) => {
        const { pages, page, views } = await submitLost(t, 'lost-request', view, 'whole');
        await page.click('#send .primary');
        await until(async () => (await sentLine(page)).startsWith('Sent 1 answer'), true);
        await edit(page);
        await until(async () => (await sentLine(page)).startsWith(wanted.ready), true);
        await page.click('#send .primary');
        await until(() => submissionOf(pages, 2) !== null, true);
        const { text, notes } = submissionOf(pages, 2)!;
        for (const word of wanted.picks) assert.ok(text.includes(`"${word}"`), text);
        assert.equal(text.includes('"Yes"'), false);
        assert.equal(notes, wanted.notes);
        await until(async () => (await sentLine(page)).startsWith(what === 'the note' ? 'Sent your note' : 'Sent 1 answer'), true);
        views.end();
        await pages.brief('both', workstream('a', { ...questions('gate', 'b'), headline: 'Pushed.' }));
        await until(() => page.texts('.headline'), ['Pushed.']);
        assert.deepEqual(await page.texts('.conflict'), []);
        assert.equal(PAGES.brief.received(pages), 2);
      });
    }
  }

  test('a note typed while the second Submit is on its way still waits for the next one', async (t) => {
    const { pages, page } = await submitLost(t, 'lost-request', 'hold');
    const slow = page.fault('api/submit', 'hold-reply');
    await page.click('#send .primary');
    await slow.hit();
    await page.click('#overall-notes');
    await page.type('late');
    await until(() => deskOf(pages, 'both').notes, 'late');
    slow.end();
    await until(async () => (await sentLine(page)).startsWith('your note ready to submit.'), true);
    await page.click('#send .primary');
    await until(() => submissionOf(pages, 2)?.notes, 'late');
  });

  for (const isHeld of [false, true]) {
    for (const [what, note, next] of [
      ['drops one of two answers', '', questions('b')],
      ['changes the question of one of two answers', '', { questions: [{ ...questions('gate').questions[0], question: 'Another one?' }, ...questions('b').questions] }],
      ['drops the answer beside a note', 'whole', questions('next')],
    ] as const) {
      test(`"Not submitted" stays on a brief when a push ${what}${isHeld ? ' while the load hangs' : ''}`, async (t) => {
        const pages = await startPages(t);
        const page = await browser.page(t, await PAGES.brief.two(pages), { before: limitByHand });
        await page.click('[id="a/gate/Yes"]');
        if (note) {
          await page.click('#overall-notes');
          await page.type(note);
          await until(() => page.texts('#overall .saved'), ['Saved']);
        } else {
          await page.click('[id="a/b/No"]');
        }
        await until(() => Object.keys(deskOf(pages, 'both').drafts).length, note ? 1 : 2);
        const views = isHeld ? page.fault('api/view', 'hold', Infinity) : null;
        page.fault('api/submit', 'lost-request');
        await page.click('#send .primary');
        await until(() => page.texts('#send .count'), [isHeld ? NO_REPLY : NOT_ARRIVED]);
        await pages.brief('both', workstream('a', { ...next, headline: 'Pushed.' }));
        views?.end();
        await until(() => page.texts('.headline'), ['Pushed.']);
        await until(() => page.texts('#send .count'), [NOT_ARRIVED]);
        await page.click('#send .primary');
        await until(() => PAGES.brief.isSent(pages), true);
      });
    }
  }

  test('a brief does not ask to submit again when another device sent another answer before the second Submit', async (t) => {
    const pages = await startPages(t);
    const url = await PAGES.brief.open(pages);
    const [mine, other] = await Promise.all([browser.page(t, url, { before: limitByHand }), browser.page(t, url)]);
    await mine.click('[id="a/gate/Yes"]');
    await until(() => other.texts('#send .primary'), ['Submit 1 answer']);
    const views = mine.fault('api/view', 'hold', Infinity);
    mine.fault('api/submit', 'lost-request');
    await mine.click('#send .primary');
    await until(() => mine.texts('#send .count'), [NO_REPLY]);
    await other.click('[id="a/gate/No"]');
    await until(() => PAGES.brief.picked(pages), ['No']);
    await other.click('#send .primary');
    await until(() => PAGES.brief.isSent(pages), true);
    const again = mine.fault('api/submit', 'hold-reply');
    await mine.click('#send .primary');
    await again.hit();
    again.end();
    views.end();
    await until(() => mine.texts('.item[data-state=sent] .state'), ['✓ Sent: No']);
    await until(() => mine.texts('#send .count'), []);
    assert.equal(PAGES.brief.received(pages), 1);
  });

  test('a brief also looks whether Submit arrived while the user has to choose between two answers', async (t) => {
    const pages = await startPages(t);
    const url = await PAGES.brief.open(pages);
    const [mine, other] = await Promise.all([browser.page(t, url), browser.page(t, url)]);
    await mine.click('.option input');
    await until(() => mine.texts('.item .saved'), ['Saved']);
    await mine.eval(() => {
      const real = window.fetch;
      window.fetch = (...args) => !String(args[0]).includes('api/submit') ? real(...args)
        : new Promise((_, fail) => { (window as any).__fail = () => fail(new TypeError('gone')); });
    });
    await mine.click('#send .primary');
    await mine.until(() => typeof (window as any).__fail, 'function');
    const offline = mine.fault('api/draft', 'lost-request', Infinity);
    await mine.click('[id="a/gate/notes"]');
    await mine.type('mine');
    await offline.hit();
    await other.click('[id="a/gate/notes"]');
    await other.type('theirs');
    await until(() => conflict(mine), ['Newer: theirs']);
    await until(() => other.texts('.item .saved'), ['Saved']);
    await mine.eval(() => { (window as any).__fail(); });
    await until(async () => (await mine.texts('#send .count')).join().split(':')[0], 'Not submitted');
  });

  test('a round that another device submits does not fold under the user whose own Submit never arrived', async (t) => {
    const pages = await startPages(t);
    const url = await PAGES.grill.open(pages);
    const [mine, other] = await Promise.all([browser.page(t, url), browser.page(t, url)]);
    await mine.click('#q-1-a input');
    await until(() => mine.texts('#q-1-a .saved'), ['Saved']);
    const offline = mine.fault('api/session?', 'lost-request', Infinity);
    mine.fault('api/submit', 'lost-request');
    await mine.click('.actions .primary');
    await until(() => refusal(mine), [NO_REPLY]);
    await mine.click(NOTES);
    await mine.type('a');
    await until(() => mine.texts('#q-1-a .saved'), ['Saved']);
    offline.end();
    await until(() => other.value(NOTES), 'a');
    await other.click('#q-1-a input[value=No]');
    await until(() => mine.eval(() => document.querySelector<HTMLInputElement>('#q-1-a input[value=No]')!.checked), true);
    await other.click('.actions .primary');
    await until(() => mine.texts('.round.closed .status'), ['Submitted · 1 of 1 answered']);
    assert.equal(await mine.eval(() => document.querySelector('.fold')!.getAttribute('aria-expanded')), 'true');
  });

  test('Submit pressed again after its reply was lost says "Sent" and sends nothing twice', async (t) => {
    const pages = await startPages(t);
    const page = await browser.page(t, await PAGES.brief.open(pages));
    await page.click('.option input');
    await until(() => page.texts('.item .saved'), ['Saved']);
    const offline = page.fault('api/view', 'lost-request', Infinity);
    page.fault('api/submit', 'lost-reply');
    await page.click('#send .primary');
    await until(() => page.texts('#send .count'), [NO_REPLY]);
    const again = page.fault('api/submit', 'hold');
    await page.click('#send .primary');
    await again.hit();
    again.end();
    offline.end();
    await until(() => page.texts('.item[data-state=sent] .state'), ['✓ Sent: Yes']);
    assert.equal(await sentLine(page), 'Sent 1 answer');
    assert.equal(existsSync(join(pages.folder('both'), 'submissions', '2.json')), false);
  });

  test('Submit pressed again with another answer goes, although a view shows meanwhile that the first one arrived', async (t) => {
    const pages = await startPages(t);
    const page = await browser.page(t, await PAGES.brief.open(pages));
    await page.click('[id="a/gate/Yes"]');
    await until(() => page.texts('.item .saved'), ['Saved']);
    const offline = page.fault('api/view', 'lost-request', Infinity);
    page.fault('api/submit', 'lost-reply');
    await page.click('#send .primary');
    await until(() => page.texts('#send .count'), [NO_REPLY]);
    const slow = page.fault('api/draft', 'hold');
    await page.click('[id="a/gate/No"]');
    await slow.hit();
    await page.click('#send .primary');
    offline.end();
    await page.until(() => document.querySelector('#send .count')!.textContent!.includes('Waiting for your answers'), true);
    await pages.brief('both', workstream('a', { ...decision, headline: 'Pushed.' }));
    await until(() => page.texts('.headline'), ['Pushed.']);
    assert.deepEqual(await page.texts('#send .count'), ['Waiting for your answers to save…']);
    slow.end();
    await until(() => existsSync(join(pages.folder('both'), 'submissions', '2.json')), true);
    await until(() => page.texts('.item[data-state=sent] .state'), ['✓ Sent: No']);
  });

  test('an Abort without a reply says so, and then whether it arrived', async (t) => {
    const pages = await startPages(t);
    const page = await browser.page(t, await PAGES.grill.open(pages), { width: 390, before: limitByHand });
    for (const outcome of ['lost-request', 'lost-reply'] as const) {
      const hung = page.fault('api/session?', 'hold', Infinity);
      page.fault('api/abort', outcome);
      await page.click('.ending .danger');
      await confirmEnd(page);
      await until(() => refusal(page), ['No reply from the server. The grill may already be aborted. This page checks again by itself.']);
      hung.end();
      if (outcome === 'lost-request') await until(() => refusal(page), ['Not aborted: the server did not get it. Abort again.']);
    }
    await until(() => page.texts('.round.closed .status'), ['Aborted · 0 of 1 answered']);
  });

  test('an Abort that the server answers with an error does not say that there was no reply', async (t) => {
    const pages = await startPages(t);
    const page = await browser.page(t, await PAGES.grill.open(pages), { width: 390, before: limitByHand });
    const hung = page.fault('api/session?', 'hold', Infinity);
    page.fault('api/abort', 502);
    await page.click('.ending .danger');
    await confirmEnd(page);
    await until(() => refusal(page), ['The server had a problem. The grill may already be aborted. This page checks again by itself.']);
    hung.end();
    await until(() => refusal(page), ['Not aborted: refused']);
  });

  test('an Abort that fails says why', async (t) => {
    const pages = await startPages(t);
    const page = await browser.page(t, await PAGES.grill.open(pages), { width: 390 });
    page.fault('api/abort', 502);
    await page.click('.ending .danger');
    await confirmEnd(page);
    await until(() => refusal(page), ['Not aborted: refused']);
  });

  test('"Saving…" goes from a message whose edit was saved, when the save of a pick is answered after editing starts', async (t) => {
    const pages = await startPages(t);
    const page = await browser.page(t, await pages.brief('line', workstream('api', action('One'))));
    const slow = page.fault('api/draft', 'hold');
    await page.click('[id="api/send/Done"]');
    await slow.hit();
    await page.click('button', 'Edit');
    await page.type(' more');
    slow.end();
    await until(async () => (await page.texts('.item .saved')).filter(Boolean), ['Saved']);
  });

  const NOTE = '[id="a/gate/notes"]';
  const other = { questions: [{ ...decision.questions[0], id: 'other', question: 'Other?' }] };
  const cards = (page: Page) => page.texts('.kept .formatted');
  const troubles = async (page: Page) => (await page.texts('.kept .saved')).filter(Boolean);
  const keptIn = (pages: Pages, name: string) => (deskOf(pages, name).kept ?? []).map((k: { notes: string }) => k.notes);

  test('a push that drops the item he types in leaves his text as a card, on each device and after a reload', async (t) => {
    const pages = await startPages(t);
    const url = await pages.brief('drop', workstream('a', decision));
    const [mine, phone] = await Promise.all([browser.page(t, url), browser.page(t, url, { width: 390 })]);
    await mine.click('[id="a/gate/Yes"]');
    await mine.click(NOTE);
    await mine.type('first ');
    await until(() => deskOf(pages, 'drop').drafts['a/gate']?.notes, 'first ');
    const behind = mine.fault('api/draft', 'hold', Infinity);
    await mine.type('then more');
    await behind.hit();
    await pages.brief('drop', workstream('b', other));
    await until(() => cards(mine), ['first then more']);
    assert.equal(await mine.eval(focused), 'kept-name', 'he is taken to the text that he was typing');
    await until(() => cards(phone), ['first']);
    behind.end();
    await until(() => cards(phone), ['first then more']);
    assert.deepEqual(await mine.texts('.kept h3'), ['Gate?']);
    assert.deepEqual(await mine.texts('.kept .tag'), ['No longer on the brief']);
    assert.match((await mine.texts('.kept')).join(), /You did not send this/);
    assert.deepEqual(await mine.texts('#send .primary'), ['Submit']);
    await mine.reload();
    assert.deepEqual(await cards(mine), ['first then more']);
    assert.deepEqual(keptIn(pages, 'drop'), ['first then more']);
  });

  test('a text whose saves fail stays in the tab when a push drops its item, and reaches the desk when they work again', async (t) => {
    const pages = await startPages(t);
    const url = await pages.brief('fail', workstream('a', decision));
    const [mine, device] = await Promise.all([browser.page(t, url), browser.page(t, url)]);
    const offline = mine.fault('api/draft', 'lost-request', Infinity);
    await mine.click(NOTE);
    await mine.type('mine');
    await offline.hit();
    await device.click(NOTE);
    await device.type('theirs');
    await until(() => device.texts('.item .saved'), ['Saved']);
    await until(() => conflict(mine), ['Newer: theirs']);
    for (const id of ['b', 'c']) await pages.brief('fail', workstream(id, other));
    await until(() => cards(mine), ['mine', 'theirs']);
    await until(() => troubles(mine).then(([line]) => /^Not saved/.test(line)), true);
    await mine.eval(() => { dispatchEvent(new Event('offline')); });
    await until(() => mine.texts('.conn-banner'), ['Offline. Keep this page open to save your changes.']);
    offline.end();
    await until(() => keptIn(pages, 'fail'), ['theirs', 'mine']);
    await until(() => cards(device), ['theirs', 'mine']);
    await until(() => cards(mine), ['theirs', 'mine']);
    assert.deepEqual(await troubles(mine), []);
  });

  const asked = (question: string, id = 'gate') => workstream('a', { questions: [{ ...decision.questions[0], id, question }] });
  const cardTitles = (page: Page) => page.texts('.kept h3');

  for (const isSeen of [true, false]) {
    test(`a text that only the tab has never becomes the answer to another question with the same id, ${isSeen ? 'after' : 'without'} a look at the brief between`, async (t) => {
      const pages = await startPages(t);
      const mine = await browser.page(t, await pages.brief('danger', asked('Delete the test copy?')));
      const offline = mine.fault('api/draft', 'lost-request', Infinity);
      await mine.click(NOTE);
      await mine.type('yes, go ahead');
      await offline.hit();
      const behind = isSeen ? null : mine.fault('api/view', 'hold', Infinity);
      await pages.brief('danger', workstream('a', other));
      if (isSeen) await until(() => cards(mine), ['yes, go ahead']);
      else await behind!.hit();
      await pages.brief('danger', asked('Delete the live data?'));
      behind?.end();
      await until(() => mine.texts('.item h4'), ['Delete the live data?']);
      assert.deepEqual([await cards(mine), await cardTitles(mine)], [['yes, go ahead'], ['Delete the test copy?']]);
      assert.equal(await mine.value(NOTE), '');
      assert.deepEqual(await mine.texts('.kept .tag'), ['No longer on the brief']);
      offline.end();
      await until(() => keptIn(pages, 'danger'), ['yes, go ahead']);
      assert.deepEqual(deskOf(pages, 'danger').drafts, {});
      await until(() => troubles(mine), []);
      assert.deepEqual([await cards(mine), await cardTitles(mine)], [['yes, go ahead'], ['Delete the test copy?']]);
    });
  }

  test('a text that only the tab has stays a card when its item comes back, and a second one on that item takes nothing from it', async (t) => {
    const pages = await startPages(t);
    const mine = await browser.page(t, await pages.brief('back', workstream('a', decision)));
    const offline = mine.fault('api/draft', 'lost-request', Infinity);
    await mine.click(NOTE);
    await mine.type('one');
    await offline.hit();
    await pages.brief('back', workstream('a', other));
    await until(() => cards(mine), ['one']);
    await pages.brief('back', workstream('a', decision));
    await until(() => mine.texts('.kept .tag'), ['On the brief again']);
    assert.equal(await mine.value(NOTE), '');
    await mine.click(NOTE);
    await mine.type('two');
    await pages.brief('back', workstream('a', other));
    await until(() => cards(mine), ['one', 'two']);
    offline.end();
    await until(() => keptIn(pages, 'back').sort(), ['one', 'two']);
    await until(async () => [(await cards(mine)).sort(), await troubles(mine)], [['one', 'two'], []]);
  });

  test('an open page draws an item that keeps its id and becomes another kind, with the old text as a card', async (t) => {
    const pages = await startPages(t);
    const mine = await browser.page(t, await pages.brief('kind', workstream('a', { actions: [{ id: 'gate', text: 'Send it.', message: 'Hi Sam' }] })));
    const offline = mine.fault('api/draft', 'lost-request', Infinity);
    await mine.click(NOTE);
    await mine.type('mine');
    await offline.hit();
    await pages.brief('kind', workstream('a', decision));
    await until(() => mine.texts('.item h4'), ['Gate?']);
    assert.deepEqual([await cards(mine), await cardTitles(mine), await mine.value(NOTE)], [['mine'], ['Send it.'], '']);
    assert.equal(await mine.eval(focused), 'kept-name', 'his next key does not go to the other question');
    offline.end();
    await until(() => keptIn(pages, 'kind'), ['mine']);
    assert.deepEqual(deskOf(pages, 'kind').drafts, {});
  });

  test('a text that he dismisses while its save is on the way does not come back when the save lands', async (t) => {
    const pages = await startPages(t);
    const mine = await browser.page(t, await pages.brief('under-way', workstream('a', decision)));
    const slow = mine.fault('api/draft', 'hold', Infinity);
    await mine.click(NOTE);
    await mine.type('mine');
    await slow.hit();
    await pages.brief('under-way', workstream('a', other));
    await until(() => cards(mine), ['mine']);
    await mine.click('.kept button', 'Dismiss');
    await until(() => cards(mine), []);
    slow.end();
    await until(() => deskOf(pages, 'under-way').kept, []);
    assert.deepEqual(await cards(mine), []);
  });

  test('a text that one device dismisses goes on each device, also when the reply is lost', async (t) => {
    const pages = await startPages(t);
    const url = await pages.brief('dismiss', workstream('a', { questions: [...decision.questions, ...other.questions] }));
    const [mine, phone] = await Promise.all([browser.page(t, url), browser.page(t, url, { width: 390 })]);
    await mine.click(NOTE);
    await mine.type('one');
    await mine.click('[id="a/other/notes"]');
    await mine.type('two');
    await until(() => deskOf(pages, 'dismiss').drafts['a/other']?.notes, 'two');
    await pages.brief('dismiss', workstream('a'));
    for (const page of [mine, phone]) await until(() => cards(page), ['one', 'two']);
    const offline = mine.fault('api/dismiss', 'lost-request');
    await mine.click('.kept button', 'Dismiss');
    await offline.hit();
    await until(() => troubles(mine), ['Not dismissed: no connection']);
    assert.deepEqual(await cards(mine), ['one', 'two']);
    const lost = mine.fault('api/dismiss', 'lost-reply');
    await mine.click('.kept button', 'Dismiss');
    await lost.hit();
    for (const page of [mine, phone]) await until(() => cards(page), ['two']);
    await phone.click('.kept button', 'Dismiss');
    for (const page of [mine, phone]) await until(() => cards(page), []);
    assert.deepEqual(keptIn(pages, 'dismiss'), []);
  });

  test('a text that only the tab has can be copied and dismissed', async (t) => {
    const pages = await startPages(t);
    const mine = await browser.page(t, await pages.brief('tab', workstream('api', action('Hi Sam'))), {
      before: () => { Object.defineProperty(navigator, 'clipboard', { value: {
        writeText: async (text: string) => { document.body.dataset.copied = text; },
        write: async ([item]: ClipboardItem[]) => { document.body.dataset.copied = await (await item.getType('text/plain')).text(); },
      } }); },
    });
    mine.fault('api/draft', 409, Infinity);
    await mine.click('.message button', 'Edit');
    await mine.type('! ');
    await pages.brief('tab', workstream('b', other));
    await until(() => cards(mine).then((texts) => texts.length), 1);
    const [text] = await cards(mine);
    assert.match(text, /!/);
    await mine.click('.kept button', 'Copy');
    await mine.until(() => document.body.dataset.copied, text);
    await mine.click('.kept button', 'Dismiss');
    await until(() => cards(mine), []);
  });

  test('a pick stays when a push only moves the lines of the evidence', async (t) => {
    const pages = await startPages(t);
    const path = join(pages.notebook, 'a.ts');
    writeFileSync(path, 'one\ntwo\nthree\n');
    const asked = (lines: string) => workstream('a', { questions: [{ ...decision.questions[0], context: [{ path, lines }] }] });
    const page = await browser.page(t, await pages.brief('lines', asked('1-2')));
    page.fault('api/draft', 'lost-request', Infinity);
    await page.click('[id="a/gate/Yes"]');
    await pages.brief('lines', asked('2-3'));
    await until(() => page.texts('.item .ln'), ['two', 'three']);
    assert.equal(await page.eval(() => (document.getElementById('a/gate/Yes') as HTMLInputElement).checked), true);
    assert.deepEqual(await page.texts('.item .state'), ['Updated']);
    assert.deepEqual(await page.texts('#send .primary'), ['Submit 1 answer']);
  });

  test('a sent answer opens again as "Updated" when the lines of its evidence move, and a change he had not saved stays', async (t) => {
    const pages = await startPages(t);
    const path = join(pages.notebook, 'a.ts');
    writeFileSync(path, 'one\ntwo\nthree\n');
    const shown = (lines: string) => workstream('a', { questions: [{ ...decision.questions[0], context: [{ path, lines }] }] });
    const url = await pages.brief('sent-lines', shown('1-2'));
    const page = await browser.page(t, url);
    await page.click('[id="a/gate/Yes"]');
    await page.click('#send .primary');
    await until(() => sentLine(page), 'Sent 1 answer');
    const changing = await browser.page(t, url);
    changing.fault('api/draft', 'lost-request', Infinity);
    await changing.click('.item summary');
    await changing.click('.item button', 'Change');
    await changing.click('[id="a/gate/No"]');
    await pages.brief('sent-lines', shown('2-3'));
    for (const p of [page, changing]) await until(() => p.texts('.item .state'), ['Updated']);
    const picks = (p: Page) => p.eval(() => ['Yes', 'No'].filter((pick) => (document.getElementById(`a/gate/${pick}`) as HTMLInputElement).checked));
    assert.deepEqual([await picks(page), await picks(changing)], [[], ['No']]);
    assert.deepEqual(await conflict(changing), []);
    assert.match((await page.texts('.past summary')).join(), /1/);
  });
});
