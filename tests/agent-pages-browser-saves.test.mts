import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import {
  action, type Browser, caret, chrome, conflict, decision, focused, NOTES, type Page, questions,
  startBrowser, startPages, until, vetoes, workstream,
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
});
