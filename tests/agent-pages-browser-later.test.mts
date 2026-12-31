import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { after, before, describe, test, type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  action, type Browser, caret, chrome, decision, focused, type Page, question, questions, startBrowser, startPages, threeKinds, until, update, workstream,
} from './page-harness.mts';

let browser: Browser;

const LATER = (key: string) => `[id="${key}/later"]`;
const UNDO = '.put-off-line button';
const PHONE = { width: 390, height: 844, touch: true };

/** Where each item of the open card is: in its place, as a line with Undo, or in the part Later. */
const places = (page: Page) => page.eval(() => [...document.querySelectorAll('.group .item, .put-off-line, .later .item')].map((e) => (
  e.matches('.put-off-line') ? `line ${e.querySelector('button')!.id.split('/')[1]}`
    : `${e.closest('.later') ? 'later ' : ''}${(e as HTMLElement).dataset.answer!.split('/')[1]}`
)));
/** What the button of an item says: whether it is on, whether it takes a press, and why it failed. */
const button = (page: Page, key: string) => page.eval((id) => {
  const later = document.getElementById(`${id}/later`)!;
  const line = later.closest('.item')!.querySelector(':scope > .saved')!.textContent!;
  return [later.getAttribute('aria-pressed'), later.getAttribute('aria-disabled'), line];
}, key);
/** Waits until a tap counts again after something moved. */
const rested = (page: Page) => page.until(() => document.querySelector('#workstreams')!.matches('.resting'), false);
const isInSight = (page: Page, id: string) => page.eval((name) => {
  const e = document.getElementById(name)!;
  const { left, top, height } = e.getBoundingClientRect();
  return e.contains(document.elementFromPoint(left + 20, top + height / 2));
}, id);

describe('an item that the user puts off in a browser', { concurrency: 4, skip: !chrome && !process.env.CI && 'no Chrome' }, () => {
  before(async () => { browser = await startBrowser(); });
  after(() => browser?.stop());

  test('leaves every number of the page and its place, which keeps an Undo with the focus until the next card', async (t) => {
    const pages = await startPages(t);
    const tasks = [
      { id: 'ship', text: 'Ship', state: 'todo', waitsOn: 'your answer' }, { id: 'tell', text: 'Tell', state: 'doing', waitsOn: 'you' },
      { id: 'last', text: 'Last', state: 'todo', needs: ['ship'], waitsOn: 'your word' }, { id: 'print', text: 'Print', state: 'todo', waitsOn: 'the printer' },
    ];
    const url = await pages.brief('numbers', workstream('a', { ...questions('p', 'q'), tasks }), workstream('b', decision));
    const [page, phone] = [await browser.page(t, `${url}#a`), await browser.page(t, `${url}#a`, PHONE)];
    const numbers = async () => [
      await page.eval(() => document.title), ...await page.texts('.tally'), ...await page.texts('#tabs a'), ...await page.texts('.workstream > header'),
      ...await page.texts('.group h3'), ...await page.texts('.next-open'), ...await phone.texts('#drawer-toggle'),
    ].map((text) => text.replace(/\s+/g, ' '));
    assert.deepEqual(await numbers(), [
      '(3) numbers', '3 waiting on you 3 decisions', '2 a Waiting on you', '1 b Waiting on you', 'a 2 waiting on you', 'Decisions 2 open', 'Tasks 4 left', 'Next ↓ 3 open', 'a 2 waiting',
    ]);
    await page.click(LATER('a/p'));
    for (const shown of [page, phone]) await until(async () => (await places(shown)).at(-1), 'later p');
    assert.deepEqual([await places(page), await places(phone)], [['line p', 'q', 'later p'], ['q', 'later p']]);
    assert.deepEqual([await page.texts('.put-off-line'), await page.texts('.later > summary')], [['p is under Later. Undo'], ['Later 1 2 tasks on this card wait on you']]);
    await page.until(focused, 'a/p/undo');
    assert.equal((await numbers())[0], '(2) numbers');

    await rested(page);
    await page.click(LATER('a/q'));
    await until(() => places(page), ['line p', 'line q', 'later p', 'later q']);
    assert.deepEqual(await numbers(), [
      '(1) numbers', '1 waiting on you 1 decision', 'a Later', '1 b Waiting on you', 'a Later', 'Decisions none open', 'Tasks 4 left', 'Next ↓ 1 open', 'a Later',
    ]);
    await page.until(focused, 'a/q/undo');
    await rested(page);
    await page.press(' ');
    await until(() => places(page), ['line p', 'q', 'later p']);
    await page.until(focused, 'a/q/summary');
    await page.click('[id="b/tab"]');
    await page.until(focused, 'b/heading');
    await page.click('[id="a/tab"]');
    await until(() => places(page), ['q', 'later p']);
    await rested(page);
    await page.click(LATER('a/q'));
    await until(() => places(page), ['line q', 'later p', 'later q']);
    await page.reload();
    await until(() => places(page), ['later p', 'later q']);
    assert.deepEqual(await page.eval(() => [...document.querySelectorAll('.group')].map((group) => group.checkVisibility()).slice(0, 3)), [false, false, false], 'no heading stands above nothing');
    await page.click('[id="b/tab"]');
    await page.until(focused, 'b/heading');
    await page.eval(() => document.getElementById('b/gate/Yes')!.click());
    await until(() => page.texts('#send .count'), ['1 answer in b ready to submit.']);
  });

  test('is answered in the closed part of its card, where typing and a pick move nothing, or waits again', async (t) => {
    const pages = await startPages(t);
    const tasks = ['ship', 'tell'].map((id) => ({ id, text: id, state: 'todo', waitsOn: 'your answer' }));
    // At this width the line of the part has room for only one of its two hints.
    const page = await browser.page(t, await pages.brief('part', workstream('a', { ...threeKinds, tasks })), { ...PHONE, width: 360 });
    for (const key of ['a/a', 'a/risk', 'a/send']) {
      await rested(page);
      await page.tap(LATER(key));
      await until(async () => (await places(page)).includes(`later ${key.split('/')[1]}`), true);
    }
    await page.reload();
    const inPart = ['b', 'c', 'later send', 'later a', 'later risk'];
    await until(() => places(page), inPart);
    assert.deepEqual(await page.texts('.later .item'), []);
    await page.tap('.later > summary');
    await until(async () => (await page.texts('.later .item')).length, 3);
    const top = () => page.eval(() => [...document.querySelectorAll('.later :is(.item, .tools, textarea)')].map((e) => Math.round(e.getBoundingClientRect().top + scrollY)));
    const still = await top();
    assert.deepEqual(await page.texts('.later > summary'), ['Later 3 2 tasks on this card wait on you']);
    await page.click('[id="a/a/notes"]');
    await page.type('x');
    await page.eval(() => document.getElementById('a/risk/Agree')!.click());
    await until(() => page.texts('#send .primary'), ['Submit 2 answers']);
    assert.deepEqual([await places(page), await top(), await page.value('[id="a/a/notes"]')], [inPart, still, 'x']);
    assert.deepEqual(await page.texts('.later > summary'), ['Later 3 2 ready 2 tasks on this card wait on you']);
    await page.tap('#send .primary');
    await until(() => places(page), ['a', 'b', 'c', 'risk', 'later send']);

    await page.eval((id) => document.querySelector(id)!.scrollIntoView({ block: 'center', behavior: 'instant' }), LATER('a/send'));
    await page.tap(LATER('a/send'));
    await until(() => places(page), ['send', 'a', 'b', 'c', 'risk']);
    await page.until(focused, 'a/send/summary');
    await rested(page);
    assert.equal(await isInSight(page, 'a/send/summary'), true);
    assert.deepEqual(await page.texts('.later'), []);
  });

  test('stays where it is until the server has saved it, and says so when that fails', async (t) => {
    const pages = await startPages(t);
    const url = await pages.brief('faults', workstream('a', questions('p', 'q')));
    const [page, other] = [await browser.page(t, url, PHONE), await browser.page(t, url)];
    const press = async (outcome: 'lost-request' | 'lost-reply' | number) => {
      const fault = page.fault('api/later', outcome);
      await page.tap(LATER('a/p'));
      await fault.hit();
    };
    for (const outcome of ['lost-request', 500, 409] as const) {
      await press(outcome);
      await until(() => button(page, 'a/p'), ['false', 'false', 'Not saved. Try again.']);
      assert.deepEqual(await places(page), ['p', 'q'], String(outcome));
      await page.until(focused, 'a/p/later');
    }
    const views = page.fault('api/view', 'lost-request', Infinity);
    await press('lost-request');
    await until(() => button(page, 'a/p'), ['false', 'false', 'Perhaps not saved.']);
    await page.tap(LATER('a/p'));
    await until(() => places(page), ['line p', 'q', 'later p']);
    views.end();

    await rested(page);
    const undo = page.fault('api/later', 'lost-request');
    await page.tap(UNDO);
    await undo.hit();
    await until(() => page.texts('.put-off-line [role=status]'), ['Not saved. Try again.']);
    await page.until(focused, 'a/p/undo');
    await page.tap(UNDO);
    await until(() => places(page), ['p', 'q']);

    await rested(page);
    await press('lost-reply');
    await until(() => places(page), ['line p', 'q', 'later p']);
    await page.until(focused, 'a/p/undo');
    await until(() => places(other), ['q', 'later p']);

    await rested(page);
    const slow = page.fault('api/later', 'hold');
    await page.tap(LATER('a/q'));
    await slow.hit();
    assert.deepEqual([await button(page, 'a/q'), await places(page)], [['true', 'true', ''], ['line p', 'q', 'later p']]);
    slow.end();
    await until(() => places(page), ['line p', 'line q', 'later p', 'later q']);
  });

  test('stays under his hands when he answers it or types in it while the press is on its way', async (t) => {
    const pages = await startPages(t);
    const push = (headline: string) => pages.brief('hands', workstream('a', { ...questions('p', 'q', 'r'), ...action('Hi'), headline }));
    const url = await push('One.');
    const [page, other] = [await browser.page(t, url), await browser.page(t, url)];
    const all = ['send', 'p', 'q', 'r'];
    const settledPress = (key: string) => until(async () => (await button(page, key))[1], 'false');
    const typeAcross = async (press: string, key: string, outcome: 'hold' | 'hold-reply') => {
      const slow = page.fault('api/later', outcome);
      await page.click(press);
      await slow.hit();
      await page.click(`[id="${key}/notes"]`);
      await page.type('ab');
      await page.press('ArrowLeft');
      slow.end();
      await settledPress(key);
      await page.type('cd');
      assert.deepEqual([await page.value(`[id="${key}/notes"]`), await page.eval(focused), await page.eval(caret)], ['acdb', `${key}/notes`, 3], `${key} ${outcome}`);
    };
    for (const [key, outcome] of [['a/p', 'hold'], ['a/q', 'hold-reply']] as const) {
      await typeAcross(LATER(key), key, outcome);
      await until(() => button(page, key), ['false', 'false', 'Saved']);
      assert.deepEqual([await places(page), await other.eval(() => document.querySelectorAll('.later .item').length)], [all, 0]);
    }

    await typeAcross(LATER('a/send'), 'a/send', 'hold-reply');
    await until(() => button(page, 'a/send'), ['true', 'false', 'Saved']);
    assert.deepEqual(await places(page), all, 'a note does no action, and he is still in it');
    await page.click('[id="a/p/notes"]');
    await push('Two.');
    await until(() => places(page), ['line send', 'p', 'q', 'r', 'later send']);
    assert.equal(await page.value('[id="a/send/notes"]'), 'acdb');

    await page.click('.later > summary');
    await page.eval(() => { (document.getElementById('a/send/notes') as HTMLTextAreaElement).select(); });
    await page.press('Backspace');
    await until(() => page.value('[id="a/send/notes"]'), '');
    await typeAcross(UNDO, 'a/send', 'hold-reply');
    assert.deepEqual(await places(page), ['line send', 'p', 'q', 'r', 'later send'], 'Undo moves nothing that he is in either');
    await page.click('[id="a/p/notes"]');
    await push('Three.');
    await until(() => places(page), all);
    assert.equal(await page.value('[id="a/send/notes"]'), 'acdb');
  });

  test('stays in sight with an approval that he picks while the press is on its way, also when the mark cannot be taken back', async (t) => {
    const pages = await startPages(t);
    const push = (headline: string) => pages.brief('meanwhile', workstream('a', { questions: [...update('Guests can pay.').questions, ...questions('q').questions], headline }));
    const page = await browser.page(t, await push('One.'), PHONE);
    const later = () => Object.keys(JSON.parse(readFileSync(`${pages.folder('meanwhile')}/later.json`, 'utf8')));
    const pickAcross = async () => {
      const slow = page.fault('api/later', 'hold-reply');
      await page.tap(LATER('a/update'));
      await slow.hit();
      await page.eval(() => document.getElementById('a/update/Post only')!.click());
      await until(() => page.texts('#send .primary'), ['Submit 1 answer']);
      return slow;
    };
    (await pickAcross()).end();
    await until(later, []);
    await until(() => button(page, 'a/update'), ['false', 'false', 'Saved']);
    assert.deepEqual(await places(page), ['update', 'q']);

    await page.tap('[data-answer="a/update"] [aria-label="Clear selection"]');
    await until(() => page.texts('#send .primary'), ['Submit']);
    await page.eval(() => { performance.now = ((now) => () => now() + 1_000)(performance.now.bind(performance)); });
    const slow = await pickAcross();
    const refused = page.fault('api/later', 500);
    slow.end();
    await refused.hit();
    await until(() => button(page, 'a/update'), ['true', 'false', 'Saved']);
    await page.click('[id="a/q/notes"]');
    await push('Two.');
    await until(() => page.texts('.headline'), ['Two.']);
    assert.deepEqual([later(), await places(page)], [['a/update'], ['update', 'q']]);
    await page.tap('#send .primary');
    await until(later, []);
  });

  test('goes under Later from a field that keeps the focus, as on an iPhone, only when he has left it', async (t) => {
    const pages = await startPages(t);
    const push = (headline: string) => pages.brief('field', workstream('a', { ...questions('p', 'q'), ...action('Hi'), headline }));
    const page = await browser.page(t, await push('One.'), PHONE);
    // A tap on a button leaves the focus where it is there, and so does this click.
    const press = (key: string) => page.eval((id) => document.getElementById(`${id}/later`)!.click(), key);
    await page.click('[id="a/send/notes"]');
    await page.type('ab');
    await press('a/send');
    await until(() => button(page, 'a/send'), ['true', 'false', 'Saved']);
    await page.type('cd');
    assert.deepEqual([await page.value('[id="a/send/notes"]'), await page.eval(focused), await places(page)], ['abcd', 'a/send/notes', ['send', 'p', 'q']]);
    await press('a/p');
    await until(async () => (await places(page)).includes('later p'), true);
    assert.equal(await page.eval(focused), 'a/send/notes', 'another item takes no focus from the field');

    await page.eval(() => document.getElementById('a/q/Yes')!.focus());
    await press('a/q');
    await until(async () => (await places(page)).includes('later q'), true);
    await page.until(focused, 'a/q/undo');
  });

  test('a slow press leaves the page where he has scrolled since', async (t) => {
    const pages = await startPages(t);
    const url = await pages.brief('scroll', workstream('a', questions(...'abcdefghijkl')));
    for (const size of [PHONE, {}]) {
      const page = await browser.page(t, url, size);
      for (const [press, place] of [[LATER('a/a'), 'later a'], [UNDO, 'a']]) {
        await rested(page);
        await page.eval(() => scrollTo({ top: 0, behavior: 'instant' }));
        const slow = page.fault('api/later', 'hold');
        await page.click(press);
        await slow.hit();
        const seen = () => page.eval(() => Math.round(document.getElementById('a/h/summary')!.getBoundingClientRect().top));
        await page.eval(() => { document.getElementById('a/h/summary')!.scrollIntoView({ block: 'center', behavior: 'instant' }); });
        const before = await seen();
        slow.end();
        await until(async () => (await places(page)).includes(place), true);
        await page.until(focused, place === 'a' ? 'a/a/summary' : 'a/a/undo');
        await until(async () => Math.abs(await seen() - before) <= 1, true);
      }
    }
  });

  test('two devices end with what was pressed last, and none moves an item that he is in', async (t) => {
    const pages = await startPages(t);
    const url = await pages.brief('devices', workstream('a', questions('p', 'q', 'r')));
    const [page, other] = [await browser.page(t, url), await browser.page(t, url)];
    // Both are pressed before either page hears of the other press, which would fold the button away or turn it into one that takes back.
    const presses = [page, other].map((shown) => shown.fault('api/later', 'hold'));
    for (const shown of [page, other]) await shown.click(LATER('a/p'));
    for (const press of presses) await press.hit();
    for (const press of presses) press.end();
    for (const shown of [page, other]) await until(() => places(shown), ['line p', 'q', 'r', 'later p']);
    await rested(page);
    await page.click(UNDO);
    for (const shown of [page, other]) await until(() => places(shown), ['p', 'q', 'r']);

    await rested(page);
    await page.click('[id="a/q/notes"]');
    const held = page.fault('api/draft', 'hold');
    await page.type('half');
    await held.hit();
    await page.press('ArrowLeft');
    await other.click(LATER('a/q'));
    await until(async () => (await places(other)).join(), 'p,line q,r,later q');
    await until(async () => (await button(page, 'a/q'))[0], 'true');
    assert.deepEqual([await places(page), await page.eval(focused), await page.eval(caret)], [['p', 'q', 'r'], 'a/q/notes', 3]);
    held.end();
    await page.type('X');
    await until(() => other.value('.later [id="a/q/notes"]'), 'halXf');
    await page.click('[id="a/r/notes"]');
    await pages.brief('devices', workstream('a', { ...questions('p', 'q', 'r'), headline: 'Pushed.' }));
    await until(() => places(page), ['p', 'r', 'later q']);
    assert.equal(await page.value('[id="a/q/notes"]'), 'halXf');

    await page.click('.later > summary');
    await page.click('[id="a/q/notes"]');
    await page.press('ArrowLeft');
    await other.eval(async () => { await fetch('api/later', { method: 'POST', body: JSON.stringify({ key: 'a/q', on: false, brief: 2 }) }); });
    await until(async () => (await places(other)).join(), 'p,q,r');
    await until(() => page.eval(() => document.title), '(2) devices');
    assert.deepEqual([await places(page), await page.eval(focused)], [['p', 'r', 'later q'], 'a/q/notes'], 'nor in the part');
  });

  test('waits for the save of what he cleared, and an answer of another device is not put off', async (t) => {
    const pages = await startPages(t);
    const url = await pages.brief('cleared', workstream('a', { ...questions('p', 'q'), ...action('Hi') }));
    const [page, other] = [await browser.page(t, url), await browser.page(t, url)];
    await page.eval(() => document.getElementById('a/p/Yes')!.click());
    await until(() => other.texts('#send .primary'), ['Submit 1 answer']);
    assert.deepEqual(await page.eval(() => ['p', 'q'].map((id) => document.getElementById(`a/${id}/later`)!.checkVisibility({ visibilityProperty: true }))), [false, true]);
    const slow = page.fault('api/draft', 'hold');
    await page.click('[data-answer="a/p"] [aria-label="Clear selection"]');
    await slow.hit();
    await page.eval((id) => document.querySelector<HTMLElement>(id)!.click(), LATER('a/p'));
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.deepEqual((await button(page, 'a/p')).slice(0, 2), ['true', 'true']);
    slow.end();
    for (const shown of [page, other]) await until(async () => (await places(shown)).at(-1), 'later p');

    await rested(page);
    const views = page.fault('api/view', 'hold', Infinity);
    await other.eval(() => document.getElementById('a/q/No')!.click());
    await until(() => other.texts('[data-answer="a/q"] .saved'), ['Saved']);
    await page.click(LATER('a/q'));
    views.end();
    await until(() => button(page, 'a/q'), ['false', 'false', 'Not saved. Try again.']);
    assert.equal(await page.eval(() => (document.getElementById('a/q/No') as HTMLInputElement).checked), true);

    await page.click('[id="a/send/notes"]');
    await page.type('on Monday');
    await page.click(LATER('a/send'));
    for (const shown of [page, other]) {
      await until(async () => (await places(shown)).includes('later send'), true);
      await until(() => shown.value('[id="a/send/notes"]'), 'on Monday');
    }
  });

  test('takes a sent approval back before it goes under Later, and keeps his edit of the comment', async (t) => {
    const pages = await startPages(t);
    const page = await browser.page(t, await pages.brief('approval', workstream('a', update('Guests can pay.'))));
    await page.click('[id="a/update/edit"]');
    await page.type(' Mine.');
    await until(() => page.texts('.message .saved'), ['Saved']);
    await page.click(LATER('a/update'));
    await until(() => places(page), ['line update', 'later update']);
    await rested(page);
    await page.click(UNDO);
    await until(() => places(page), ['update']);
    await rested(page);
    const text = await page.value('[id="a/update/message"]');
    assert.ok(text.includes(' Mine.') && text.includes('Guests can pay.'), text);

    await page.eval(() => document.getElementById('a/update/Post only')!.click());
    await page.click('#send .primary');
    await until(() => page.eval(() => document.querySelector<HTMLElement>('.item')!.dataset.state), 'sent');
    await until(() => page.eval(() => document.querySelector<HTMLDetailsElement>('.item')!.open), false);
    await page.click('[id="a/update/summary"]');
    await until(() => page.texts('.item .tools button'), ['Change']);
    assert.equal(await page.eval((id) => document.querySelector(id)!.checkVisibility(), LATER('a/update')), false, 'an approval that stands is not put off');
    await page.click('.item .tools button', 'Change');
    await page.click('[aria-label="Clear selection"]');
    await page.eval((id) => document.querySelector<HTMLElement>(id)!.click(), LATER('a/update'));
    await until(() => places(page), ['line update', 'later update']);
    const { sent, drafts } = JSON.parse(readFileSync(`${pages.folder('approval')}/desk.json`, 'utf8'));
    assert.deepEqual([sent['a/update'].picked, drafts['a/update'].picked], [['Post only'], []]);
  });

  test('a push with the same words tells nothing, and one with other words brings the item back with a notification', async (t) => {
    const pages = await startPages(t);
    const push = (words: string) => pages.brief('push', workstream('a', { questions: [{ ...question('p'), question: words }] }), workstream('b'));
    const page = await browser.page(t, `${await push('Ship it?')}#a`, {
      before: () => {
        const sent: string[] = [];
        class Fake { static permission = 'granted'; static requestPermission = async () => 'granted'; constructor(title: string, { body }: { body: string }) { sent.push(`${title} ${body}`); } close() {} }
        Object.assign(window, { sent });
        Object.defineProperty(window, 'Notification', { configurable: true, value: Fake });
      },
    });
    const sent = () => page.eval(() => (window as any).sent);
    await page.click(LATER('a/p'));
    await until(() => places(page), ['line p', 'later p']);
    await page.click('[id="b/tab"]');
    await until(() => page.texts('.workstream h2'), ['b']);
    await pages.brief('push', workstream('a'), workstream('b', { headline: 'Dropped.' }));
    await until(() => page.texts('.headline'), ['Dropped.']);
    await push('Ship it?');
    await until(async () => (await page.texts('.headline')).includes('Dropped.'), false);
    assert.deepEqual([await sent(), await page.eval(() => document.title)], [[], 'push']);
    await push('Ship it today?');
    await until(() => page.eval(() => document.title), '(1) push');
    assert.deepEqual(await sent(), ['push: waiting on you 1 item in a.']);
    await page.click('[id="a/tab"]');
    await until(() => places(page), ['p']);
    assert.deepEqual(await page.texts('.item .state'), ['Updated']);
  });

  test('a double tap picks nothing that moves under the finger, and one on Clear puts nothing off', async (t) => {
    const pages = await startPages(t);
    const page = await browser.page(t, await pages.brief('double', workstream('a', questions('p', 'q', 'r'))), PHONE);
    await page.eval(() => {
      const later = setTimeout;
      Object.assign(window, { setTimeout: (run: () => void, ms: number) => (ms === 500 ? Object.assign(window, { goOn: run }) && 0 : later(run, ms)) });
    });
    await page.tap(LATER('a/p'));
    await until(() => places(page), ['line p', 'q', 'r', 'later p']);
    await page.tap('[id="a/q/Yes"]');
    await page.eval(() => (window as any).goOn());
    assert.equal(await page.eval(() => document.querySelectorAll('input:checked').length), 0);
    await page.tap('[id="a/q/Yes"]');
    await until(() => page.eval(() => document.querySelectorAll('input:checked').length), 1);

    await page.eval(() => {
      const [now, at] = [performance.now.bind(performance), performance.now()];
      performance.now = () => at;
      Object.assign(window, { wake: () => { performance.now = () => now() + 1_000; } });
    });
    await page.tap('[data-answer="a/q"] [aria-label="Clear selection"]');
    await page.tap(LATER('a/q'));
    await page.idle();
    assert.deepEqual(await button(page, 'a/q'), ['false', 'false', 'Saved']);
    await page.eval(() => (window as any).wake());
    await page.tap(LATER('a/q'));
    await until(async () => (await places(page)).includes('later q'), true);
  });

  test('Next passes over it, and Submit opens the part that holds a conflict', async (t) => {
    const pages = await startPages(t);
    const url = await pages.brief('next', workstream('a', questions('p', 'q', 'r')), workstream('b', decision));
    const [page, other] = [await browser.page(t, `${url}#a`, PHONE), await browser.page(t, `${url}#a`)];
    await page.tap(LATER('a/r'));
    await until(() => places(page), ['p', 'q', 'line r', 'later r']);
    await page.reload();
    await page.eval(() => scrollTo({ top: 0, behavior: 'instant' }));
    for (const key of ['a/p', 'a/q', 'b/gate', 'a/p']) {
      await page.click('.next-open');
      await page.until(focused, `${key}/summary`);
    }
    await page.tap('.later > summary');
    await page.click('[id="a/r/notes"]');
    const held = page.fault('api/draft', 'hold');
    await page.type('mine');
    await held.hit();
    await other.click('.later > summary');
    await other.click('[id="a/r/notes"]');
    await other.type('theirs');
    await until(() => other.texts('[data-answer="a/r"] .saved'), ['Saved']);
    await page.eval(() => { document.querySelector<HTMLDetailsElement>('.later')!.open = false; });
    held.end();
    await until(() => page.eval(() => document.querySelectorAll('.conflict').length), 1);
    await page.click('#send .primary');
    await until(async () => (await page.texts('.later .conflict')).length, 1);
  });

  test('the button is a target for a finger, and its row is one line on a phone and the same when it is on', async (t) => {
    const pages = await startPages(t);
    const url = await pages.brief('row', workstream('a', { ...threeKinds, ...questions('a', 'b') }));
    for (const [width, font] of [[320, ''], [360, ''], [390, ''], [390, 'Verdana, "DejaVu Sans"'], [1280, '']] as const) {
      const page = await browser.page(t, url, { width, height: 844, touch: width < 600 });
      await page.eval((sans) => { if (sans) document.documentElement.style.setProperty('--sans', sans); }, font);
      const row = (key: string) => page.eval((id) => {
        const tools = document.querySelector(`[data-answer="${id}"] .tools`)!;
        const later = document.getElementById(`${id}/later`)!.getBoundingClientRect();
        const buttons = [...tools.querySelectorAll('button')].filter((b) => b.checkVisibility());
        return {
          height: tools.getBoundingClientRect().height, rows: new Set(buttons.map((b) => Math.round(b.getBoundingClientRect().top))).size,
          target: Math.min(later.width, later.height), overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          left: buttons.map((b) => Math.round(b.getBoundingClientRect().left - tools.getBoundingClientRect().left)),
        };
      }, key);
      for (const key of ['a/a', 'a/send', 'a/risk']) {
        const off = await row(key);
        assert.deepEqual([off.rows, off.overflow], [1, 0], `${key} at ${width}px ${font}`);
        if (width < 600) assert.ok(off.target >= 44, `${off.target}`);
        await rested(page);
        await page.click(LATER(key));
        await until(async () => (await places(page)).includes(`later ${key.split('/')[1]}`), true);
        await page.eval(() => { document.querySelector<HTMLDetailsElement>('.later')!.open = true; });
        await until(async () => (await button(page, key)).slice(0, 2).join(), 'true,false');
        assert.deepEqual(await row(key), off, `${key} on at ${width}px ${font}`);
        await rested(page);
        await page.click(LATER(key));
        await until(async () => (await places(page)).includes(key.split('/')[1]), true);
      }
      const before = await row('a/b');
      await page.eval(() => document.getElementById('a/b/Yes')!.click());
      await until(() => page.texts('#send .primary'), ['Submit 1 answer']);
      assert.deepEqual((await row('a/b')).left, before.left, 'a pick moves nothing');
      await page.click('[data-answer="a/b"] [aria-label="Clear selection"]');
      await until(() => page.texts('[data-answer="a/b"] .saved'), ['Saved']);
    }
  });
});

describe('the list of what the user put off, in a browser', { concurrency: 4, skip: !chrome && !process.env.CI && 'no Chrome' }, () => {
  before(async () => { browser = await startBrowser(); });
  after(() => browser?.stop());

  /** A harbour with a brief of two cards, and a garden with an older and a newer brief. */
  async function setUp(t: TestContext) {
    const pages = await startPages(t);
    const many = questions('a', 'b', 'c', 'd', 'e', 'f').questions;
    const harbour = await pages.briefIn('/projects/harbour', 'harbour', workstream('first', decision), workstream('boats', { questions: many }));
    const old = await pages.briefIn('/projects/garden', 'old', workstream('beds', { questions: [{ ...many[0], header: '', question: 'Is [the plan](https://example.com/plan) in `beds.md` right?' }] }));
    await pages.briefIn('/projects/garden', 'garden', workstream('pond', decision));
    const post = async (desk: string, path: string, body: object) => {
      const res = await fetch(`${desk}api/${path}`, { method: 'POST', headers: { origin: new URL(desk).origin }, body: JSON.stringify({ brief: 1, ...body }) });
      assert.equal(res.status, 200);
    };
    const later = (desk: string, key: string, on = true) => post(desk, 'later', { key, on });
    return { pages, harbour, old, post, later, list: (desk: string) => desk.replace(/ea\/[^/]+\/$/, 'later/') };
  }
  const rows = (page: Page) => page.texts('.put-off li');
  const tab = (page: Page) => page.eval(() => {
    const link = [...document.querySelectorAll('#pages a')].at(-1)!;
    return link && [link.textContent!.trim().replace(/\s+/g, ' '), link.getAttribute('aria-current'), link.querySelector('.n') !== null];
  });
  /** The item with the focus, whether it shows in the open part "Later", and the repository of the page. */
  const place = (page: Page) => page.eval(() => {
    const item = document.activeElement?.closest('.later[open] .item');
    const { top = -1, bottom = 1e6 } = item?.querySelector('summary')!.getBoundingClientRect() ?? {};
    return [document.activeElement?.id, top >= 0 && bottom <= innerHeight, document.querySelector('#tenant')?.textContent];
  });

  test('follows what another device puts off, takes back and answers, and what an agent rewords, and its tab has a plain number', async (t) => {
    const { pages, harbour, old, post, later, list } = await setUp(t);
    const page = await browser.page(t, list(harbour), PHONE);
    assert.deepEqual(await page.texts('.about'), ['Nothing is put off. Press “Later” on an item of a brief to put it here.']);
    await until(() => tab(page), ['Later', 'true', false]);

    await later(old, 'beds/a');
    await later(harbour, 'boats/f');
    await until(() => page.texts('.put-off h2'), ['garden', 'harbour']);
    await until(() => tab(page), ['Later 2', 'true', false]);
    assert.deepEqual((await rows(page)).map((row) => row.replace(/ put off \w+ \d+/, '')), ['Is the plan in beds.md right? beds To answer older brief', 'f Question f? boats To answer']);
    assert.equal(await page.eval(() => document.querySelectorAll('.put-off li a').length), 2, 'a link in the text of an item leads nowhere else');

    await later(old, 'beds/a', false);
    await until(() => page.texts('.put-off h2'), ['harbour']);
    await later(harbour, 'first/gate');
    await until(async () => (await rows(page)).length, 2);
    await post(harbour, 'draft', { key: 'first/gate', picked: ['Yes'], notes: '' });
    await post(harbour, 'submit', {});
    await until(async () => (await rows(page)).length, 1);
    await pages.briefIn('/projects/harbour', 'harbour', workstream('boats', { questions: [{ ...questions('f').questions[0], question: 'Other words?' }] }));
    await until(async () => (await rows(page)).length, 0);
    await until(() => tab(page), ['Later', 'true', false]);
  });

  test('leads from a row to the item in the open part of its card, also in another repository, and Back returns', async (t) => {
    const { harbour, old, later, list } = await setUp(t);
    await later(harbour, 'boats/f');
    await later(old, 'beds/a');
    const page = await browser.page(t, `${harbour}#first`, PHONE);
    await until(() => tab(page), ['Later 2', null, false]);
    await page.tap('#pages a:last-child');
    await until(async () => (await rows(page)).length, 2);
    // The header has its own requests, so it can come after the rows. He stays in the repository.
    await page.until(() => document.querySelector('#tenant')?.textContent, 'harbour');

    await page.tap('.put-off section:last-child li a');
    await until(() => place(page), ['boats/f/summary', true, 'harbour']);
    await page.eval(() => history.back());
    await until(async () => (await rows(page)).length, 2);
    assert.equal(new URL(await page.eval(() => location.href)).pathname, new URL(list(harbour)).pathname);
    await page.tap('.put-off li a');
    await until(() => place(page), ['beds/a/summary', true, 'garden']);

    await page.reload();
    await until(() => page.texts('.later .item .state'), ['To answer']);
    await later(old, 'beds/a', false);
    await until(() => places(page), ['a']);
    // A new tab, because a reload returns to its place before it looks at the item.
    const again = await browser.page(t, await page.eval(() => location.href), PHONE);
    assert.deepEqual(await places(again), ['a']);
    assert.equal(await again.eval(() => document.activeElement === document.body), true, 'the old link of an item that waits again opens its card, not the item');

    await later(harbour, 'first/gate');
    const other = await browser.page(t, `${harbour}?later=${encodeURIComponent('first/gate')}#boats`, PHONE);
    assert.deepEqual(await other.texts('.workstream h2'), ['boats']);
    await other.eval(() => scrollTo(0, 600));
    await other.reload();
    assert.equal(await other.eval(() => Math.round(scrollY)), 600, 'the item of another card leaves him at his place');
  });

  test('shows the day in the time zone of the user, with the year when it is another one', async (t) => {
    const { pages, harbour, later, list } = await setUp(t);
    const blank = await browser.page(t, harbour);
    const [early, late, old] = await blank.eval(() => {
      const year = new Date().getFullYear();
      return [new Date(year, 11, 30, 0, 30), new Date(year, 11, 30, 23, 30), new Date(2024, 11, 30, 12)].map((day) => day.toISOString());
    });
    for (const key of ['boats/a', 'boats/b', 'boats/c', 'boats/d']) await later(harbour, key);
    const file = `${pages.folder('harbour')}/later.json`;
    const marks = JSON.parse(readFileSync(file, 'utf8'));
    for (const [key, at] of [['a', early], ['b', late], ['c', old], ['d', undefined]] as const) marks[`boats/${key}`].at = at;
    writeFileSync(file, JSON.stringify(marks));
    const page = await browser.page(t, list(harbour), PHONE);
    assert.deepEqual(await page.texts('.put-off .facts'), [
      'boats To answer', 'boats To answer put off December 30, 2024', 'boats To answer put off December 30', 'boats To answer put off December 30',
    ]);
  });

  test('is at the same place after Back, after a reload and after the link to the main content', async (t) => {
    const pages = await startPages(t);
    const ids = Array.from({ length: 30 }, (_, i) => `q${i}`);
    const url = await pages.briefIn('/projects/harbour', 'harbour', workstream('boats', questions(...ids)));
    const later = (id: string, on: boolean) =>
      fetch(`${url}api/later`, { method: 'POST', headers: { origin: new URL(url).origin }, body: JSON.stringify({ brief: 1, key: `boats/${id}`, on }) });
    for (const id of ids) await later(id, true);
    const page = await browser.page(t, url.replace(/ea\/[^/]+\/$/, 'later/'), PHONE);
    const top = () => page.eval(() => Math.round(scrollY));
    const goAndReturn = async () => {
      await page.eval(() => scrollTo(0, 1200));
      assert.equal(await top(), 1200);
      await page.tap('.put-off li:nth-child(16) a');
      await until(() => page.eval(() => document.querySelector('.later[open]') !== null), true);
      await page.eval(() => history.back());
      await until(async () => (await rows(page)).length, 30);
      await until(top, 1200);
    };
    await goAndReturn();
    await page.reload();
    assert.equal(await top(), 1200);
    await page.eval(() => document.querySelector<HTMLElement>('.skip-link')!.click());
    await until(() => page.eval(() => location.hash), '#main');
    await goAndReturn();

    await page.reload();
    assert.equal(await top(), 1200);
    await page.eval(() => scrollTo(0, 300));
    await later('q0', false);
    await until(async () => (await rows(page)).length, 29);
    assert.equal(await top(), 300, 'what another device changes below does not take him back');
  });

  test('gives the focus of a row that goes to the heading, and leaves it on one that stays', async (t) => {
    const { harbour, old, later, list } = await setUp(t);
    for (const key of ['boats/e', 'boats/f']) await later(harbour, key);
    await later(old, 'beds/a');
    const page = await browser.page(t, list(harbour));
    const at = () => page.eval(() => (document.activeElement as HTMLElement).innerText.split(/\s+/)[0]);
    await page.eval(() => document.querySelector<HTMLElement>('.put-off section:last-child li:last-child a')!.focus());
    assert.equal(await at(), 'e');
    await later(old, 'beds/a', false);
    await until(async () => (await rows(page)).length, 2);
    assert.equal(await at(), 'e');
    await later(harbour, 'boats/e', false);
    await until(async () => (await rows(page)).length, 1);
    assert.equal(await at(), 'Later');
  });

  test('asks again when the user comes back to it, and an older answer that comes late replaces nothing', async (t) => {
    const { harbour, old, later, list } = await setUp(t);
    await later(harbour, 'boats/f');
    const page = await browser.page(t, list(harbour));
    await page.idle();
    const [older, tabs] = [page.fault('api/view', 'hold-reply'), page.fault('api/pages', 'hold-reply')];
    await page.eval(() => { document.dispatchEvent(new Event('visibilitychange')); });
    await Promise.all([older.hit(), tabs.hit()]);
    tabs.end();
    await later(old, 'beds/a');
    await until(async () => (await rows(page)).length, 2);
    // A later refresh would hide that the older answer was shown.
    await page.eval(() => {
      const counts: number[] = (window as any).counts = [];
      new MutationObserver(() => counts.push(document.querySelectorAll('.put-off li').length)).observe(document.querySelector('#main')!, { childList: true, subtree: true });
    });
    older.end();
    await page.idle();
    await sleep(500);
    assert.equal((await rows(page)).length, 2);
    assert.deepEqual(await page.eval(() => (window as any).counts.filter((n: number) => n !== 2)), []);
  });

  test('a notification for the brief that a row opened changes the card without a load', async (t) => {
    const { pages, harbour, later } = await setUp(t);
    await later(harbour, 'boats/f');
    const page = await browser.page(t, `${harbour}?later=${encodeURIComponent('boats/f')}#boats`, {
      before: () => {
        class Fake { static permission = 'granted'; static requestPermission = async () => 'granted'; onclick = () => {}; constructor() { Object.assign(window, { sent: this }); } close() {} }
        Object.defineProperty(window, 'Notification', { configurable: true, value: Fake });
      },
    });
    assert.deepEqual(await place(page), ['boats/f/summary', true, 'harbour']);
    await pages.briefIn('/projects/harbour', 'harbour', workstream('first', { ...decision, ...action('Hi') }), workstream('boats', questions('a', 'b', 'c', 'd', 'e', 'f')));
    await page.until(() => 'sent' in window, true);
    await page.eval(() => { (window as any).sent.onclick(); });
    await until(() => page.texts('.workstream h2'), ['first']);
    assert.equal(await page.eval(() => 'sent' in window), true, 'the page is the same');
  });

  test('has room for every tab with numbers of two digits, and each is wide enough for a finger', async (t) => {
    const { harbour, list } = await setUp(t);
    await fetch(harbour.replace(/ea\/[^/]+\/$/, 'slack/api/on'), { method: 'POST', headers: { origin: new URL(harbour).origin }, body: '{"on":true}' });
    for (const url of [harbour, list(harbour)]) {
      for (const size of [{ width: 1280 }, { width: 768 }, { width: 768, touch: true }, PHONE, { ...PHONE, width: 320 }]) {
        const page = await browser.page(t, url, {
          ...size,
          before: () => {
            const ask = window.fetch;
            window.fetch = async (...args) => {
              const res = await ask(...args);
              if (!/api\/pages$/.test(String(args[0]))) return res;
              const tabs = await res.json();
              return Response.json(tabs.map((tab: { name: string }) => ({ ...tab, ...(tab.name === 'Later' ? { aside: 12 } : tab.name === 'Slack' ? {} : { waiting: 12 }) })));
            };
          },
        });
        await until(() => page.texts('#pages a'), ['Briefs 12', 'Slack', 'Grills 12', 'Later 12']);
        const [spare, narrowest, lowest] = await page.eval(() => {
          const row = document.querySelector('#pages')!;
          const boxes = [...row.children].map((tab) => tab.getBoundingClientRect());
          return [row.clientWidth - row.scrollWidth, Math.min(...boxes.map(({ width }) => width)), Math.min(...boxes.map(({ height }) => height))];
        });
        assert.equal(spare, 0, `${url} at ${size.width}`);
        assert.ok(narrowest >= 44 && lowest >= 32, `${narrowest} by ${lowest} at ${size.width}`);
      }
    }
  });

  test('says when the list cannot be loaded, and has it as soon as the server answers', async (t) => {
    const { harbour, later, list } = await setUp(t);
    await later(harbour, 'boats/f');
    const page = await browser.page(t, `${harbour}#first`);
    const fault = page.fault('api/view', 500, 100);
    await page.eval((href) => { location.href = href; }, list(harbour));
    await until(async () => /^This cannot be shown now: .*Trying again…$/.test((await page.texts('.about')).join()), true);
    fault.end();
    await until(async () => (await rows(page)).length, 1);
  });

  test('fits a narrow phone with every tab', async (t) => {
    const { harbour, later, list } = await setUp(t);
    await later(harbour, 'boats/f');
    const page = await browser.page(t, list(harbour), { ...PHONE, width: 320 });
    assert.equal(await page.eval(() => document.documentElement.scrollWidth), 320);
    assert.ok(await page.eval(() => document.querySelector('.put-off li a')!.getBoundingClientRect().height) >= 44);
  });
});
