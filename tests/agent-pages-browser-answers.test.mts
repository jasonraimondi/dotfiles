import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  action, type Browser, caret, chrome, conflict, decision, confirmEnd, focused, FOLDED, label, NOTES, type Page, type Pages, pasteFile, picksOfAll,
  questions, settled, spots, startBrowser, startPages, threeKinds, until, update, vetoBox, vetoes, workstream,
} from './page-harness.mts';
import { hasHidden } from '../agent-pages/message.mjs';
import { png } from './picture-files.mts';

let browser: Browser;

const TO_EXPLAIN = 'The agent will explain and ask again. Submit does not send an option.';
const TO_EXPLAIN_WITH_NOTE = 'The agent will explain and ask again. Your note is sent; no option is.';

// Each has the same widths on macOS as on Linux. The wide one is about as wide as any font that a page falls back to.
const NARROW = 'Arial, "Liberation Sans"';
const WIDE = 'Verdana, "DejaVu Sans"';
const setFont = (page: Page, font: string) => page.eval((f) => document.documentElement.style.setProperty('--sans', f), font);

describe('answers in a browser', { concurrency: 4, skip: !chrome && !process.env.CI && 'no Chrome' }, () => {
  before(async () => { browser = await startBrowser(); });
  after(() => browser?.stop());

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
    // Before the typing, because the text also saves itself.
    const slow = page.fault('api/draft', 'hold');
    await page.click('#q-2-g-notes');
    await page.type('last');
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

  test('a phone names the workstream of the ready answers that it does not show', async (t) => {
    const pages = await startPages(t);
    const url = await pages.brief('phone', workstream('alpha', decision), workstream('beta', decision));
    const page = await browser.page(t, `${url}#beta`, { width: 390 });
    await page.click('[id="beta/gate/Yes"]');
    await page.eval(() => { location.hash = 'alpha'; });
    await until(() => page.texts('.workstream h2'), ['alpha']);
    await until(() => page.texts('.submit-hint'), ['1 answer in beta ready to submit. Blank items stay open.']);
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
    assert.deepEqual(await states(), ['sent', 'retrying']);
    assert.equal(await page.value('[id="a/other/notes"]'), 'half typed');
    assert.equal(await page.eval(() => (document.getElementById('a/other/No') as HTMLInputElement).checked), true);
    assert.deepEqual(await page.texts('.state .fresh'), []);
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

  const REASON = '[id="a/settled/gate/notes"]';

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
      [
        'The plan is right. This does not approve sending, merging or changing anything.',
        'Do nothing about this concern.',
        'Discuss it before anything happens.',
      ],
    );
    const pressed = (page: Page) => page.eval(() =>
      [...document.querySelectorAll('main .explain')].map((e) => e.getAttribute('aria-pressed')));
    assert.deepEqual(await pressed(mine), ['false']);
    await mine.click('[id="a/gate/notes"]');
    await mine.type('what gate?');
    await mine.click('button', 'Explain this');
    assert.deepEqual(await pressed(mine), ['true']);
    assert.deepEqual(await mine.texts('.item:has([id="a/gate/notes"]) .state'), ['To explain']);
    assert.deepEqual(await mine.texts('.unsent'), [TO_EXPLAIN_WITH_NOTE]);
    await until(() => pressed(other), ['true']);
    assert.deepEqual(await label(other), ['Submit 1 answer']);
    await other.click('[id="a/gate/No"]');
    await until(() => mine.eval(() => (document.getElementById('a/gate/No') as HTMLInputElement).checked), true);
    assert.deepEqual([await pressed(mine), await pressed(other)], [['true'], ['true']]);
    assert.deepEqual(await mine.texts('.tally .waiting'), ['2 waiting on you']);

    await mine.click('#send .primary');
    await until(() => other.texts('.item[data-state=sent] .state'), ['✓ Sent: Asked to explain · what gate?']);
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
      await page.click('.item:has([id="a/next/notes"]) .explain');
      assert.equal(await page.eval(() => document.querySelectorAll('.explain[aria-pressed=true]').length), 1, `Explain this at ${width}px`);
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
    const sent = (text: string) => until(() => page.texts(FOLDED), [text]);
    await page.click('button', 'Explain this');
    await page.click('#send .primary');
    await sent('✓ Sent: Asked to explain');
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
    await sent('✓ Sent: Yes');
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
      await until(() => page.texts('.item[data-state=sent] .state'), ['✓ Sent: Yes']);
      assert.match((await shown(page))[0], new RegExp(`${hint}$`));
      assert.deepEqual([await page.value(REASON), (await page.texts(REASON)).length], ['it fires', 1]);
    }
  });

  test('the buttons above the notes stand in one row on a narrow phone, before and after a pick', async (t) => {
    const pages = await startPages(t);
    const [grill, brief] = await Promise.all([
      pages.round('narrow', questions('a')).then((url) => browser.page(t, url, { width: 320, touch: true })),
      pages.brief('narrow-desk', workstream('a', decision)).then((url) => browser.page(t, url, { width: 320, touch: true })),
    ]);
    for (const [page, tools] of [[grill, '.question-tools'], [brief, '.item .tools']] as const) {
      const row = () => page.eval((s) => {
        const tops = [...document.querySelectorAll(`${s} button:not([hidden])`)].map((e) => e.getBoundingClientRect().top);
        return { height: document.querySelector(s)!.getBoundingClientRect().height, rows: new Set(tops).size };
      }, tools);
      await setFont(page, NARROW);
      const before = await row();
      assert.equal(before.rows, 1);
      await page.click('input[value=Yes]');
      await page.click('button', 'Explain this');
      assert.deepEqual(await page.texts(`${tools} button`), ['Clear', 'Explain this', 'Attach']);
      assert.deepEqual(await row(), before);
      await setFont(page, WIDE);
      const pressed = await row();
      await page.click('button', 'Explain this');
      assert.deepEqual(await row(), pressed, 'in a wide font');
    }
  });

  test('where the note tools need two rows, the buttons stay together', async (t) => {
    const pages = await startPages(t);
    const page = await browser.page(t, await pages.round('narrow-tools', questions('a')), { width: 320, touch: true });
    await page.eval((sans) => document.documentElement.style.setProperty('--sans', sans), WIDE);
    await page.click('input[value=Yes]');
    await until(() => page.eval(() => {
      const row = document.querySelector('.question-tools')!;
      const tops = [...row.querySelectorAll('button:not([hidden])')].map((e) => e.getBoundingClientRect().top);
      return [tops.length, new Set(tops).size, row.scrollWidth <= row.clientWidth];
    }), [3, 1, true]);
  });

  test('the word "Notes" and its buttons share one row without frames, and the field keeps the full width', async (t) => {
    const pages = await startPages(t);
    const [grill, brief] = [await pages.round('tools', questions('a')), await pages.brief('tools-desk', workstream('a', { ...decision, ...action('Hi') }))];
    for (const [options, url, item, tools] of [
      [{ width: 360, touch: true }, grill, '.question', '.question-tools'], [{ width: 390 }, grill, '.question', '.question-tools'],
      [{ width: 360, touch: true }, brief, '.item', '.tools'], [{ width: 390 }, brief, '.item', '.tools'],
    ] as const) {
      const page = await browser.page(t, url, options);
      await page.click('input[value=Yes]');
      const seen = await page.eval((item, tools) => [...document.querySelectorAll(item)].map((card) => {
        const row = card.querySelector(tools)!;
        const parts = [row.querySelector('.notes')!, ...row.querySelectorAll('button:not([hidden])')];
        const middles = parts.map((e) => { const { top, bottom } = e.getBoundingClientRect(); return Math.round((top + bottom) / 2); });
        return {
          isOneRow: Math.max(...middles) - Math.min(...middles) <= 1,
          isInCard: row.scrollWidth <= row.clientWidth,
          frames: parts.slice(1).filter((e) => !/(, 0\)|\/ 0\)|transparent)$/.test(getComputedStyle(e).borderTopColor)).map((e) => e.textContent),
          isFull: card.querySelector('textarea')!.offsetWidth === card.querySelector<HTMLElement>('fieldset')!.offsetWidth,
        };
      }), item, tools);
      const good = { isOneRow: true, isInCard: true, frames: [], isFull: true };
      assert.deepEqual(seen, item === '.item' ? [good, good] : [good], `${tools} at ${options.width}px`);
      await page.click('button', 'Explain this');
      const pressed = () => page.eval(() => {
        const button = document.querySelector('.explain')!;
        const [own, card] = [button, button.parentElement!].map((e) => getComputedStyle(e).backgroundColor);
        return button.getAttribute('aria-pressed') === 'true' && own !== card && own !== 'rgba(0, 0, 0, 0)';
      });
      await until(pressed, true);
      // The next page shows what this one saved.
      await page.click('button', 'Explain this');
      await until(async () => (await page.texts('.saved')).includes('Saved'), true);
    }
  });

  test('a short heading of a brief shares its line with the state on a narrow phone', async (t) => {
    const pages = await startPages(t);
    const page = await browser.page(t, await pages.brief('short', workstream('a', questions('Points'))), { width: 320, touch: true });
    for (const font of [NARROW, WIDE]) {
      await setFont(page, font);
      assert.equal(await page.eval(() => {
        const [heading, state] = ['h4', '.state'].map((s) => document.querySelector(`.item > summary > ${s}`)!.getBoundingClientRect());
        return state.top < heading.bottom;
      }), true, font);
    }
  });

  test('a long word in a heading of a brief breaks before it reaches the state', async (t) => {
    const pages = await startPages(t);
    const title = 'agentPagesBrowserAnswersOnANarrowPhone';
    const url = await pages.brief('long-word', workstream('a', {
      questions: [{ ...questions('q').questions[0], header: title }],
      concerns: [{ id: 'risk', level: 'medium', title, proposal: 'Rename it.' }],
    }));
    for (const width of [320, 412]) {
      const page = await browser.page(t, url, { width, touch: true });
      assert.deepEqual(await page.eval(() => [...document.querySelectorAll('.item > summary > h4')].map((e) => e.scrollWidth > e.clientWidth)), [false, false], `${width}px`);
    }
  });

  test('each state of an open answer takes the same width in any font, and only its own words are there to read', async (t) => {
    const pages = await startPages(t);
    const reworded = { ...questions('a').questions[0], question: 'Reworded?' };
    const grillUrl = await pages.round('width', questions('a'));
    const briefUrl = await pages.brief('width-desk', workstream('a', questions('a')));
    const [grill, brief] = await Promise.all([browser.page(t, grillUrl), browser.page(t, briefUrl)]);
    await pages.brief('width-desk', workstream('a', { questions: [reworded, ...questions('b').questions] }));
    await until(() => brief.texts('.item .state'), ['Updated', 'New']);
    for (const [page, waiting] of [[grill, ['To answer']], [brief, ['Updated', 'New']]] as const) {
      const widths: Record<string, number[]> = { [NARROW]: [], [WIDE]: [] };
      const measure = async () => {
        for (const [font, all] of Object.entries(widths)) {
          await setFont(page, font);
          all.push(...await page.eval(() => [...document.querySelectorAll('.state')].map((e) => e.getBoundingClientRect().width)));
        }
      };
      await measure();
      await page.eval(() => { for (const e of document.querySelectorAll<HTMLElement>('input[value=Yes]')) e.click(); });
      await until(() => page.texts('.state'), waiting.map(() => '✓ Ready'));
      await measure();
      await page.eval(() => { for (const e of document.querySelectorAll<HTMLElement>('main .explain')) e.click(); });
      await until(() => page.texts('.state'), waiting.map(() => 'To explain'));
      await measure();
      for (const [font, all] of Object.entries(widths)) assert.ok(Math.max(...all) - Math.min(...all) < 0.1, `${font}: ${all}`);
      // Hidden like this, the words that hold the width are not there for a screen reader.
      assert.deepEqual(await page.eval(() => ['.state', 'main .explain'].map((s) =>
        getComputedStyle(document.querySelector(s)!, '::after').visibility)), ['hidden', 'hidden']);
    }
  });

  test('a pick and "Explain this" move no heading, option or button, at any width and for any title', async (t) => {
    const pages = await startPages(t);
    // Titles of many lengths, so that at each width some of them just fill their line.
    const asked = Array.from({ length: 8 }, (_, i) => ({ ...questions(`q${i}`).questions[0], header: 'Points on the order '.repeat(3).slice(0, 14 + 4 * i) }));
    // The place of each part in the list of questions, or in its own item.
    const places = (item: string, own: boolean) => {
      const start = own ? null : document.querySelector(item)!.getBoundingClientRect().top;
      return [...document.querySelectorAll(item)].map((e) => {
        const from = start ?? e.getBoundingClientRect().top;
        return [...e.querySelectorAll('summary > *, .option, [aria-pressed], .attach, textarea')].flatMap((part) => {
          const { top, right } = part.getBoundingClientRect();
          return part.matches('.state, .put-off') ? [top - from] : [top - from, right];
        });
      });
    };
    const laterEdges = (page: Page) => page.eval(() => [...document.querySelectorAll('.put-off')].map((e) => e.getBoundingClientRect().right));
    // Chrome rounds the width of each run of text up to 1/64px, and a pressed button has the tick as a second run.
    const ROUNDING_PX = 1 / 64;
    for (const [width, touch, font] of [
      [320, true, NARROW], [320, true, WIDE], [360, true, WIDE], [390, true, WIDE], [390, false, NARROW], [800, true, NARROW], [1280, false, NARROW],
    ] as const) {
      const where = `at ${width}px${touch ? ' with touch' : ''} in ${font}`;
      const [grill, brief] = await Promise.all([
        pages.round(`still-${where}`, { questions: asked }).then((url) => browser.page(t, url, { width, touch })),
        pages.brief(`still-desk-${where}`, workstream('a', { questions: asked })).then((url) => browser.page(t, url, { width, touch })),
      ]);
      for (const [page, item, own] of [[grill, '.question', false], [brief, '.item', true]] as const) {
        await setFont(page, font);
        const [before, inItem, edges] = [await page.eval(places, item, own), await page.eval(places, item, true), await laterEdges(page)];
        await page.eval((s) => { for (const e of document.querySelectorAll<HTMLElement>(`${s} input[value=Yes]`)) e.click(); }, item);
        await until(() => page.texts(`${item} .state`), asked.map(() => '✓ Ready'));
        assert.deepEqual(await page.eval(places, item, own), before, `${item} after a pick ${where}`);
        assert.deepEqual(await laterEdges(page), edges, `Later after a pick ${where}`);
        await page.eval((s) => { for (const e of document.querySelectorAll<HTMLElement>(`${s} .explain`)) e.click(); }, item);
        await until(() => page.texts(`${item} .state`), asked.map(() => 'To explain'));
        // The line that says what "Explain this" does stands below the parts of an item, and so moves only the next ones.
        assert.deepEqual(await page.eval(places, item, true), inItem, `${item} after "Explain this" ${where}`);
        const moved = (await laterEdges(page)).map((edge, i) => Math.abs(edge - edges[i]));
        assert.ok(moved.every((px) => px <= ROUNDING_PX), `Later after "Explain this" ${where}: ${moved}`);
      }
    }
  });

  test('no pick on a brief and no first letter of a note moves anything on the screen of a phone, wherever it is scrolled', async (t) => {
    const pages = await startPages(t);
    // The text about the EA comes with a reply of its own, and is a little higher than the empty line before it.
    const hasEaText = (page: Page) => until(() => page.eval(() => document.querySelector('.ea-state .status')!.textContent !== ''), true);
    for (const width of [320, 390]) {
      for (const place of ['top', 'middle']) {
        const page = await browser.page(t, await pages.brief(`screen-${width}-${place}`, workstream('w', threeKinds)), { width, touch: true });
        await hasEaText(page);
        if (place === 'middle') await page.eval(() => document.getElementById('w/b/summary')!.scrollIntoView({ block: 'center', behavior: 'instant' }));
        const before = await page.eval(spots);
        for (const [i, choice] of picksOfAll.entries()) {
          await page.eval((id) => document.getElementById(id)!.click(), `w/${choice}`);
          await until(async () => (await page.texts('.item > .saved')).filter((text) => text === 'Saved').length, i + 1);
          assert.deepEqual(await page.eval(spots), before, `${choice} at ${width}px, ${place}`);
        }
        assert.deepEqual(await page.texts('.tally .nothing'), ['Nothing waits on you']);
      }
      const page = await browser.page(t, await pages.brief(`letter-${width}`, workstream('w', threeKinds)), { width, touch: true });
      await hasEaText(page);
      await page.eval(() => document.getElementById('w/b/notes')!.scrollIntoView({ block: 'center', behavior: 'instant' }));
      await page.click('[id="w/b/notes"]');
      const before = await page.eval(spots);
      await page.type('x');
      assert.deepEqual(await page.eval(spots), before, `the first letter at ${width}px`);
      await until(() => page.texts('[data-state=ready] > .saved'), ['Saved']);
      assert.deepEqual(await page.eval(spots), before, `the saved letter at ${width}px`);
    }
  });

  test('"Clear" keeps its place while there is no pick, but nobody can reach it', async (t) => {
    const pages = await startPages(t);
    const [grill, brief] = await Promise.all([
      pages.round('clear', questions('a')).then((url) => browser.page(t, url, { width: 390, touch: true })),
      pages.brief('clear-desk', workstream('a', decision)).then((url) => browser.page(t, url, { width: 390, touch: true })),
    ]);
    // Only an element with a box that is not visible keeps its place without the keyboard and a screen reader finding it.
    const clear = () => {
      const button = document.querySelector<HTMLElement>('[aria-label="Clear selection"]')!;
      const old = document.activeElement as HTMLElement;
      button.focus();
      const takesFocus = document.activeElement === button;
      old.focus();
      return { width: button.offsetWidth > 0, visibility: getComputedStyle(button).visibility, takesFocus };
    };
    for (const page of [grill, brief]) {
      assert.deepEqual(await page.eval(clear), { width: true, visibility: 'hidden', takesFocus: false });
      await page.click('input[value=Yes]');
      assert.deepEqual(await page.eval(clear), { width: true, visibility: 'visible', takesFocus: true });
      await page.click('button', 'Clear selection');
      assert.equal(await page.eval(() => (document.activeElement as HTMLInputElement).value), 'Yes');
      assert.deepEqual(await page.eval(clear), { width: true, visibility: 'hidden', takesFocus: false });
      await page.click('input[value=Yes]');
      await page.click('.primary');
    }
    await grill.until(focused, 'fold');
    await grill.click('.fold');
    await until(() => brief.texts('.item[data-state=sent] .state'), ['✓ Sent: Yes']);
    for (const page of [grill, brief]) assert.deepEqual((await page.eval(clear)).width, false, 'a sent answer');
  });

  test('Veto is as high as a finger needs on a phone, and the text of the decision is no part of it', async (t) => {
    const pages = await startPages(t);
    const [grill, brief] = await Promise.all([
      pages.round('target', { ...questions('a'), settled }).then((url) => browser.page(t, url, { width: 390, touch: true })),
      pages.brief('target-desk', workstream('a', { settled })).then((url) => browser.page(t, url, { width: 390, touch: true })),
    ]);
    for (const page of [grill, brief]) {
      const heights = await page.eval(() => [...document.querySelectorAll('label.veto')].map((e) => e.getBoundingClientRect().height));
      assert.equal(heights.length, 2);
      assert.ok(heights.every((height) => height >= 44), String(heights));
      await page.click('.settled .decision');
      assert.equal(await page.eval(() => document.querySelectorAll('.settled :checked').length), 0);
      // The edge of the target, well outside the box itself.
      await page.eval(() => {
        const { left, top, width } = document.querySelector('label.veto')!.getBoundingClientRect();
        (document.elementFromPoint(left + width - 2, top + 2) as HTMLElement).click();
      });
      assert.equal(await page.eval(() => document.querySelectorAll('.settled :checked').length), 1);
    }
  });

  test('a veto that did not save stays on the page, and Submit does not send without it', async (t) => {
    const pages = await startPages(t);
    const page = await browser.page(t, await pages.brief('unsaved', workstream('a', { settled })));
    const offline = page.fault('api/draft', 'lost-request', Infinity);
    await page.click(vetoBox);
    await offline.hit();
    await until(() => page.texts('.settled .saved:not(:empty)'), ['Not saved yet: no connection. Trying again…']);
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

  test('a question that is unclear says that no pick is sent, and moves nothing above that line', async (t) => {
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
    assert.deepEqual(await hint(), [TO_EXPLAIN]);
    assert.deepEqual(await tops(), before);
    await page.click('button', 'Clear selection');
    assert.deepEqual(await hint(), [TO_EXPLAIN]);
    await page.click('button', 'Explain this');
    assert.deepEqual(await hint(), []);
    await page.click('button', 'Explain this');
    await page.click('[id="a/gate/No"]');
    await page.click('#send .primary');
    await until(() => page.texts('.item[data-state=sent] .state'), ['✓ Sent: Asked to explain']);
    assert.deepEqual(await hint(), []);
  });

  test('"Explain this" says that a note is sent only when there is one', async (t) => {
    const pages = await startPages(t);
    const [grill, brief] = await Promise.all([
      pages.round('note', questions('a')).then((url) => browser.page(t, url, { width: 390 })),
      pages.brief('note-desk', workstream('a', decision)).then((url) => browser.page(t, url, { width: 390 })),
    ]);
    for (const page of [grill, brief]) {
      await page.click('button', 'Explain this');
      await until(() => page.texts('.unsent'), [TO_EXPLAIN]);
      const height = () => page.eval(() => document.querySelector<HTMLElement>('.unsent')!.offsetHeight);
      const before = await height();
      await page.click(':is(.question, .item) textarea');
      await page.type('  ');
      assert.equal(await page.value(':is(.question, .item) textarea'), '  ');
      assert.deepEqual(await page.texts('.unsent'), [TO_EXPLAIN], 'a note of only spaces');
      await page.type('why');
      assert.deepEqual(await page.texts('.unsent'), [TO_EXPLAIN_WITH_NOTE]);
      assert.equal(await height(), before, 'the first letter of a note moves nothing below');
    }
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
      await until(saved, ['Not saved yet: no connection. Trying again…']);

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
      '✓ Sent: [Image #2]',
      '✓ Sent: [Image #1] ch!eck',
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
    await until(() => page.eval(() => document.querySelector('#tenants a[data-tenant]') !== null), true);
    const grillTenantStyle = await page.eval(() => {
      const a = document.querySelector('#tenants a[data-tenant]')!;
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
    await until(() => other.value(NOTES), '[File #1: note.txt] ');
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

  test('"Explain this" on a grill leaves the pick and the note, says that the pick is not sent, and shows on each device', async (t) => {
    const pages = await startPages(t);
    const url = await pages.round('explain', questions('a', 'b'));
    const [mine, other] = await Promise.all([browser.page(t, url, { width: 390 }), browser.page(t, url)]);
    const EXPLAIN = '#q-1-a .explain';
    const picked = (page: Page) => page.eval(() => document.querySelector<HTMLInputElement>('#q-1-a input:checked')?.value);
    await mine.click('#q-1-a input[value=No]');
    await mine.click(NOTES);
    await mine.type('what is a?');
    await mine.click(EXPLAIN);
    await other.until(() => document.querySelector('#q-1-a .explain')!.getAttribute('aria-pressed'), 'true');
    for (const page of [mine, other]) {
      await until(() => page.value(NOTES), 'what is a?');
      assert.equal(await picked(page), 'No');
      assert.deepEqual(await page.texts('.unsent'), [TO_EXPLAIN_WITH_NOTE]);
      assert.deepEqual(await page.texts('.question > summary .state'), ['To explain', 'To answer']);
    }
    await other.click(EXPLAIN);
    await until(() => mine.texts('.unsent'), []);
    assert.deepEqual(await mine.texts('.question > summary .state'), ['✓ Ready', 'To answer']);
    assert.equal(await picked(mine), 'No');
  });

  test('a submitted grill question to explain does not show its pick as sent', async (t) => {
    const pages = await startPages(t);
    const page = await browser.page(t, await pages.round('explained', questions('a', 'b')), { width: 390 });
    await page.click('#q-1-a input[value=No]');
    await page.click(NOTES);
    await page.type('what is a?');
    await page.click('#q-1-a .explain');
    await page.click('#q-1-b input[value=No]');
    await page.click('.actions .primary');
    await page.until(focused, 'fold');
    await page.click('.fold');
    await until(() => page.texts('.question > summary .state'), ['✓ Sent: Asked to explain · what is a?', '✓ Sent: No']);
    await page.click('#q-1-a > summary');
    await until(() => page.texts('.unsent'), ['Marked as unclear, so your pick was not sent.']);
  });

  test('an aborted grill does not say that a pick was not sent because of "Explain this"', async (t) => {
    const pages = await startPages(t);
    const page = await browser.page(t, await pages.round('unexplained', questions('a')));
    await page.click('#q-1-a input[value=No]');
    await page.click('#q-1-a .explain');
    // Abort does not wait for a save.
    await until(() => page.texts('#q-1-a .saved'), ['Saved']);
    await page.click('.ending .danger');
    await confirmEnd(page);
    await page.until(focused, 'fold');
    await page.click('.fold');
    await page.click('#q-1-a > summary');
    await until(() => page.texts('.question > summary .state'), ['Not sent: Asked to explain']);
    await until(() => page.texts('#q-1-a .explain'), ['Explain this']);
    assert.deepEqual(await page.texts('.unsent'), []);
  });

  test('Submit on a grill says "all blank" only while no question has an answer and the round has no note', async (t) => {
    const pages = await startPages(t);
    const page = await browser.page(t, await pages.round('blank', questions('a', 'b')), { width: 320, touch: true });
    const submit = () => page.texts('.actions .primary');
    assert.deepEqual(await submit(), ['Submit all blank']);
    await page.click('.round-note textarea');
    await page.type('x');
    await until(submit, ['Submit 0 of 2 answers']);
    await page.press('Backspace');
    await until(submit, ['Submit all blank']);
    await page.click('#q-1-a input');
    await until(submit, ['Submit 1 of 2 answers']);
    await page.click('#q-1-a button[aria-label="Clear selection"]');
    await until(submit, ['Submit all blank']);
    await page.click('.actions .primary');
    await until(() => page.texts('.round.closed .status').then((all) => all.length), 1);

    const settled = [{ id: 'S1', decision: 'Here.', reason: 'It is near.' }];
    const vetoed = await browser.page(t, await pages.round('vetoed', { ...questions('a'), settled }), { width: 320, touch: true });
    assert.deepEqual(await vetoed.texts('.actions .primary'), ['Submit all blank']);
    await vetoed.click('.settled .veto input');
    await until(() => vetoed.texts('.actions .primary'), ['Submit 0 of 1 answers']);
  });

  test('"End grill" asks first, counts no double tap, and forgets the question when the focus leaves', async (t) => {
    const pages = await startPages(t);
    const page = await browser.page(t, await pages.round('ending', questions('a', 'b')), { width: 320, touch: true });
    const asks = () => page.texts('.ending [role=status]');
    const ASKED = ['Press again to end. Nothing is sent.'];
    const ended = page.fault('api/abort', 503);
    assert.deepEqual(await page.texts('.actions button'), ['Submit all blank']);
    // As a held Enter key does, for longer than one double tap.
    await page.eval(async () => {
      for (let i = 0; i < 9; i += 1) {
        document.querySelector<HTMLElement>('.ending button')!.click();
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    });
    assert.deepEqual(await asks(), ASKED);
    await page.click(NOTES);
    await until(asks, ['']);
    await page.click('.ending button');
    await until(asks, ASKED);
    assert.equal(await page.eval(() => document.documentElement.scrollWidth), 320);
    assert.deepEqual(await page.texts('.round:not(.closed) .actions button'), ['Submit all blank']);
    // Longer than a double tap, and than the four seconds that the question used to stay.
    await sleep(4_500);
    assert.deepEqual(await asks(), ASKED);
    await page.click('.ending button');
    await ended.hit();
    await until(() => page.texts('.actions [role=status]'), ['Not aborted: refused']);
    assert.deepEqual(await asks(), ['']);
  });

  test('Submit on a brief leaves the item in the middle of the screen where it is', async (t) => {
    const pages = await startPages(t);
    for (const width of [390, 1280]) {
      const page = await browser.page(t, await pages.brief(`stay-${width}`, workstream('a', questions(...'abcdefgh'))), { width });
      await page.click('[id="a/c/Yes"]');
      const top = () => page.eval(() => Math.round(document.getElementById('a/d/summary')!.getBoundingClientRect().top));
      await page.eval(() => scrollBy({ top: document.getElementById('a/d/summary')!.getBoundingClientRect().top - 415, behavior: 'instant' }));
      const place = await top();
      await page.click('#send .primary');
      await until(() => page.texts('.item[data-state=sent] .state'), ['✓ Sent: Yes']);
      await sleep(300);
      assert.equal(await top(), place, `${width}px`);
    }
  });

  test('an item in the middle of the screen that Submit folds stays in sight', async (t) => {
    const pages = await startPages(t);
    const page = await browser.page(t, await pages.brief('folds', workstream('a', questions(...'abcdefgh'))), { width: 390 });
    for (const id of 'abcd') await page.click(`[id="a/${id}/Yes"]`);
    await page.eval(() => scrollBy({ top: document.getElementById('a/d/summary')!.getBoundingClientRect().top - 450, behavior: 'instant' }));
    await page.click('#send .primary');
    await until(() => page.texts('.item[data-state=sent] .state'), Array(4).fill('✓ Sent: Yes'));
    await sleep(300);
    assert.equal(await page.eval(() => {
      const { top, bottom } = document.getElementById('a/c/summary')!.getBoundingClientRect();
      return top >= document.querySelector('#drawer-toggle')!.getBoundingClientRect().bottom && bottom < document.querySelector('#send')!.getBoundingClientRect().top;
    }), true);
  });

  test('a sent answer, a missing one and one that never went look different once a round is over', async (t) => {
    const pages = await startPages(t);
    const looks = (page: Page) => page.eval(() => {
      const probe = document.body.appendChild(document.createElement('i'));
      const colorOf = (name: string) => { probe.style.color = `var(${name})`; return getComputedStyle(probe).color; };
      const names = Object.fromEntries(['--text', '--muted', '--ok'].map((name) => [colorOf(name), name]));
      probe.remove();
      return [...document.querySelectorAll<HTMLElement>(':is(.question, .item) > summary .state')].map((e) => [e.innerText, names[getComputedStyle(e).color]]);
    });
    const [sent, aborted, closed] = await Promise.all(['sent', 'aborted', 'closed'].map(async (name) => browser.page(t, await pages.round(name, questions('a', 'b')))));
    for (const page of [sent, aborted, closed]) {
      await page.click('#q-1-a input[value=No]');
      await until(() => page.texts('#q-1-a .saved'), ['Saved']);
    }
    await sent.click('.actions .primary');
    await aborted.click('.ending .danger');
    await confirmEnd(aborted);
    for (const page of [sent, aborted]) {
      await page.until(focused, 'fold');
      await page.click('.fold');
    }
    assert.deepEqual(await looks(sent), [['✓ Sent: No', '--text'], ['– Not answered', '--muted']]);
    assert.deepEqual(await looks(aborted), [['Not sent: No', '--muted'], ['– Not answered', '--muted']]);
    await pages.close('closed');
    await until(() => looks(closed), [['Not submitted: No', '--muted'], ['Answered in chat', '--muted']]);

    const brief = await browser.page(t, await pages.brief('rule', workstream('a', questions('x', 'y'))));
    await brief.click('[id="a/x/No"]');
    await brief.click('#send .primary');
    await until(() => brief.texts('.item[data-state=sent] .state'), ['✓ Sent: No']);
    await brief.click('[id="a/y/Yes"]');
    assert.deepEqual(await looks(brief), [['✓ Sent: No', '--text'], ['✓ Ready', '--ok']]);
  });

  test('a veto on a grill that did not save stays on the page, and Submit does not send without it', async (t) => {
    const pages = await startPages(t);
    const page = await browser.page(t, await pages.round('unsaved-veto', { ...questions('a'), settled }));
    const offline = page.fault('api/veto', 'lost-request', Infinity);
    await page.click('.veto input');
    await offline.hit();
    await until(() => page.texts('.settled li:first-child .saved'), ['Not saved yet: no connection. Trying again…']);
    await page.click('.actions .primary');
    await until(() => page.texts('.actions [role=status]'), ['Not submitted: some answers did not save']);
    offline.end();
    await page.click('.actions .primary');
    await page.until(focused, 'fold');
    await page.click('.fold');
    assert.deepEqual(await page.texts('.settled .veto'), ['Vetoed', 'Kept']);
  });

  test('a push to a grill takes neither the caret nor the text of a reason', async (t) => {
    const pages = await startPages(t);
    const page = await browser.page(t, await pages.round('reason', { ...questions('a'), settled }), { width: 390 });
    await page.click('.veto input');
    await page.until(focused, 's-1-gate-reason');
    await page.type('half');
    await page.eval(() => (document.activeElement as HTMLInputElement).setSelectionRange(2, 2));
    await pages.round('reason', { ...questions('b'), settled: [{ id: 'tabs', decision: 'Use tabs' }] });
    await page.until(() => document.querySelector('#q-1-b') !== null, true);
    await page.type('X');
    assert.deepEqual(
      [await page.eval(focused), await page.value('#s-1-gate-reason'), await page.eval(caret)],
      ['s-1-gate-reason', 'haXlf', 3],
    );
  });

  test('the save of a note on a grill moves nothing under the click of the user', async (t) => {
    const pages = await startPages(t);
    for (const width of [1280, 390]) {
      const page = await browser.page(t, await pages.round(`leave-${width}`, questions('a', 'b')), { width });
      await page.click(NOTES);
      await page.type('a');
      await page.click('#q-1-b input[value=Yes]');
      assert.equal(await page.eval(() => document.querySelector<HTMLInputElement>('#q-1-b input[value=Yes]')!.checked), true, `at ${width}px`);
    }
  });

  /** The same open question on each page, with what the tests of Submit read there. */
  const PAGES = {
    grill: {
      open: (pages: Pages) => pages.round('files', questions('a', 'b')),
      field: NOTES, other: '#q-1-b input', submit: '.actions .primary', bar: '.actions [role=status]', saved: '#q-1-a .saved',
      sent: (pages: Pages) => {
        const { status, questions: [a] } = JSON.parse(readFileSync(join(pages.folder('files'), 'rounds', '1.json'), 'utf8'));
        return status === 'submitted' ? a.draft.notes : null;
      },
    },
    brief: {
      open: (pages: Pages) => pages.brief('files', workstream('a', { ...decision, actions: [{ id: 'send', text: 'Send it.' }] })),
      field: '[id="a/gate/notes"]', other: '[id="a/send/Done"]', submit: '#send .primary', bar: '#send .count', saved: '.item:has([id="a/gate/notes"]) .saved',
      sent: (pages: Pages) => existsSync(join(pages.folder('files'), 'submissions', '1.json'))
        ? pages.submission('files').submission.workstreams[0].answers[0]?.notes ?? '' : null,
    },
  };

  for (const [name, { open, field, other, submit, bar, saved, sent }] of Object.entries(PAGES)) {
    test(`Submit on a ${name} waits for a file that is still uploading, and then sends it`, async (t) => {
      const pages = await startPages(t);
      const page = await browser.page(t, await open(pages), { width: 390 });
      await page.click(other);
      const slow = page.fault('api/attach', 'hold');
      await page.click(field);
      await pasteFile(page, field);
      await slow.hit();
      await page.type('see');
      await until(() => page.texts(saved), ['Uploading shot.png…']);
      await page.click(submit);
      await until(() => page.texts(bar), ['Not submitted: shot.png is still uploading']);
      assert.equal(sent(pages), null);
      slow.end();
      await until(() => page.value(field), 'see [Image #1] ');
      await page.click(submit);
      await until(() => sent(pages), 'see [Image #1] ');
    });

    test(`a file added on a ${name} while Submit waits for a save is not left behind`, async (t) => {
      const pages = await startPages(t);
      const page = await browser.page(t, await open(pages), { width: 390 });
      const save = page.fault('api/draft', 'hold');
      const upload = page.fault('api/attach', 'hold');
      await page.click(other);
      await save.hit();
      await page.click(submit);
      await pasteFile(page, field);
      await upload.hit();
      save.end();
      await until(() => page.texts(bar), ['Not submitted: shot.png is still uploading']);
      assert.equal(sent(pages), null);
    });

    test(`an upload that hangs on a ${name} can be cancelled, and the page says that the file is not there`, async (t) => {
      const pages = await startPages(t);
      const page = await browser.page(t, await open(pages), { width: 390 });
      await page.click(other);
      const hung = page.fault('api/attach', 'hold', Infinity);
      await pasteFile(page, field);
      await hung.hit();
      await page.click(submit);
      await page.click('button', 'Cancel upload');
      await until(() => page.texts(bar), ['Not submitted: shot.png did not upload']);
      assert.deepEqual(await page.texts(saved), ['Upload failed (shot.png): you cancelled it']);
      assert.equal(await page.eval((s) => document.activeElement === document.querySelector(s), submit), true);
      assert.equal(sent(pages), null);
      await page.click(submit);
      await until(() => sent(pages), '');
    });

    test(`an upload on a ${name} can be cancelled before Submit, which then goes at once`, async (t) => {
      const pages = await startPages(t);
      const page = await browser.page(t, await open(pages), { width: 390 });
      const hung = page.fault('api/attach', 'hold', Infinity);
      await pasteFile(page, field);
      await hung.hit();
      await page.click('button', 'Cancel upload');
      await until(() => page.texts(saved), ['Upload failed (shot.png): you cancelled it']);
      assert.equal(await page.eval(() => document.activeElement === document.body), false);
      await page.click(other);
      await page.click(submit);
      await until(() => sent(pages), '');
    });

    test(`Submit on a ${name} goes when its bar has already said which file did not upload`, async (t) => {
      const pages = await startPages(t);
      const page = await browser.page(t, await open(pages), { width: 390 });
      await page.eval(() => {
        const real = window.fetch;
        window.fetch = (...args) => !String(args[0]).includes('api/attach') ? real(...args)
          : new Promise((_, fail) => { (window as any).__fail = () => fail(new Error('gone')); });
      });
      await page.click(other);
      await pasteFile(page, field);
      await page.click(submit);
      await until(() => page.texts(bar), ['Not submitted: shot.png is still uploading']);
      await page.eval(() => { (window as any).__fail(); });
      await until(() => page.texts(bar), ['Not submitted: shot.png did not upload']);
      await page.click(submit);
      await until(() => sent(pages), '');
    });

    test(`a file that fails on a ${name} after Submit was refused is told again when another file clears the message`, async (t) => {
      const pages = await startPages(t);
      const page = await browser.page(t, await open(pages), { width: 390 });
      await page.eval(() => {
        const real = window.fetch;
        const ends: (() => void)[] = (window as any).__ends = [];
        window.fetch = (...args) => !String(args[0]).includes('api/attach') ? real(...args) : new Promise((pass, fail) => {
          const isFirst = ends.length === 0;
          ends.push(() => (isFirst ? fail(new Error('gone')) : pass(real(...args))));
        });
      });
      const end = (n: number) => page.eval((i) => { (window as any).__ends[i](); }, n);
      await page.click(other);
      await pasteFile(page, field);
      await pasteFile(page, field);
      await page.click(submit);
      await until(() => page.texts(bar), ['Not submitted: shot.png, shot.png are still uploading']);
      await end(0);
      await until(() => page.texts(bar), ['Not submitted: shot.png did not upload']);
      await end(1);
      await until(() => page.value(field), '[Image #1] ');
      await page.click(submit);
      await until(() => page.texts(bar), ['Not submitted: shot.png did not upload']);
      assert.equal(sent(pages), null);
      await page.click(submit);
      await until(() => sent(pages), '[Image #1] ');
    });

    test(`a file that fails on a ${name} while nobody knows whether Submit arrived is told by the next Submit`, async (t) => {
      const pages = await startPages(t);
      const page = await browser.page(t, await open(pages), { width: 390 });
      await page.click(other);
      const offline = ['api/view', 'api/session?'].map((path) => page.fault(path, 'lost-request', Infinity));
      page.fault('api/submit', 'lost-request');
      await page.click(submit);
      await until(async () => /^No reply from the server/.test((await page.texts(bar)).join()), true);
      page.fault('api/attach', 502);
      await pasteFile(page, field);
      await until(() => page.texts(saved), ['Upload failed (shot.png): refused']);
      assert.match((await page.texts(bar)).join(), /^No reply from the server/);
      await page.click(submit);
      await until(() => page.texts(bar), ['An earlier Submit may have arrived. Not submitted this time: shot.png did not upload']);
      for (const fault of offline) fault.end();
      await until(() => page.texts(bar), ['Not submitted: shot.png did not upload']);
      await page.click(submit);
      await until(() => sent(pages), '');
    });

    test(`Submit on a ${name} tells once of a file that did not upload, also after more typing, and then goes without it`, async (t) => {
      const pages = await startPages(t);
      const page = await browser.page(t, await open(pages), { width: 390 });
      const failed = page.fault('api/attach', 502);
      await pasteFile(page, field);
      await failed.hit();
      await until(() => page.texts(saved), ['Upload failed (shot.png): refused']);
      await page.click(field);
      await page.type('see');
      await page.click(submit);
      await until(() => page.texts(bar), ['Not submitted: shot.png did not upload']);
      assert.equal(sent(pages), null);
      await page.click(submit);
      await until(() => sent(pages), 'see');
    });
  }

  test('a file that did not upload in one grill is told there, and not in the bar of another', async (t) => {
    const pages = await startPages(t);
    const url = await PAGES.grill.open(pages);
    const elsewhere = await pages.round('elsewhere', questions('z'));
    const page = await browser.page(t, url, { width: 390 });
    const goTo = (href: string) => page.eval((hash) => { location.hash = hash; }, new URL(href).hash);
    const slow = page.fault('api/attach', 'hold');
    await pasteFile(page, NOTES);
    await slow.hit();
    await goTo(elsewhere);
    await page.until(() => document.querySelector('#q-1-z') !== null, true);
    page.fault('api/submit', 502);
    await page.click('.actions .primary');
    await until(() => page.texts(PAGES.grill.bar), ['Not submitted: refused']);
    // The upload that was held goes on to the server, which now refuses it.
    writeFileSync(join(pages.folder('files'), 'attachments'), 'no folder');
    slow.end();
    await goTo(url);
    await until(() => page.texts(PAGES.grill.saved).then(([line]) => /^Upload failed \(shot\.png\)/.test(line)), true);
    await goTo(elsewhere);
    await until(() => page.texts('#q-1-z .question-title, #q-1-z summary').then((found) => found.length > 0), true);
    assert.deepEqual(await page.texts(PAGES.grill.bar), ['Not submitted: refused']);
    rmSync(join(pages.folder('files'), 'attachments'));
    await goTo(url);
    await page.click(PAGES.grill.submit);
    await until(() => page.texts(PAGES.grill.bar), ['Not submitted: shot.png did not upload']);
    const other = page.fault('api/attach', 'hold');
    await pasteFile(page, NOTES);
    await other.hit();
    await goTo(elsewhere);
    await page.until(() => document.querySelector('#q-1-z') !== null, true);
    page.fault('api/submit', 502);
    await page.click(PAGES.grill.submit);
    await until(() => page.texts(PAGES.grill.bar), ['Not submitted: refused']);
    other.end();
    await until(() => pages.draft('files', 'a').notes, '[Image #1] ');
    assert.deepEqual(await page.texts(PAGES.grill.bar), ['Not submitted: refused']);
    await goTo(url);
    await page.until((field) => document.querySelector<HTMLTextAreaElement>(field)?.value, '[Image #1] ', NOTES);
    await page.click(PAGES.grill.submit);
    await until(() => PAGES.grill.sent(pages), '[Image #1] ');
  });

  test('Submit on a brief goes when a view from before the last save arrives after it', async (t) => {
    const pages = await startPages(t);
    const url = await pages.brief('late', workstream('a', questions('gate', 'b')));
    const [page, other] = await Promise.all([browser.page(t, url), browser.page(t, url)]);
    // The harness holds requests, and here the server must have answered before the save.
    await page.eval(() => {
      const real = window.fetch;
      const replies: (() => void)[] = (window as any).__replies = [];
      window.fetch = async (...args) => {
        const res = await real(...args);
        if (String(args[0]).includes('api/view')) await new Promise<void>((pass) => replies.push(pass));
        return res;
      };
    });
    const held = () => page.eval(() => (window as any).__replies.length);
    const pass = (n: number) => page.eval((i) => (window as any).__replies[i](), n);
    await other.click('[id="a/b/No"]');
    await until(held, 1);
    await page.click('[id="a/gate/Yes"]');
    await until(() => page.texts('.item:has([id="a/gate/notes"]) .saved'), ['Saved']);
    await pass(0);
    await until(held, 2);
    await page.click('#send .primary');
    await until(() => existsSync(join(pages.folder('late'), 'submissions', '1.json')), true);
    await pass(1);
    await until(held, 3);
    await pass(2);
    await until(() => page.texts('.item[data-state=sent] .state'), ['✓ Sent: Yes', '✓ Sent: No']);
  });

  test('Submit on a brief names a file that did not upload in another workstream, and then goes without it', async (t) => {
    const pages = await startPages(t);
    const page = await browser.page(t, await pages.brief('files', workstream('a', decision), workstream('b', decision)), { width: 390 });
    page.fault('api/attach', 502);
    await pasteFile(page, PAGES.brief.field);
    await until(() => page.texts('.item .saved'), ['Upload failed (shot.png): refused']);
    await page.eval(() => { location.hash = 'b'; });
    await page.click('[id="b/gate/Yes"]');
    await until(() => page.texts('.item .saved'), ['Saved']);
    await page.click('#send .primary');
    await until(() => page.texts('#send .count'), ['Not submitted: shot.png did not upload']);
    assert.equal(PAGES.brief.sent(pages), null);
    await page.click('#send .primary');
    await until(() => page.texts('.item[data-state=sent] .state'), ['✓ Sent: Yes']);
  });

  const BODY = '.message > .formatted';
  const HEAD = '.message > header label';
  const pickOf = (label: string) => `[id="shop/update/${label}"]`;
  const state = (page: Page) => page.eval(() => document.querySelector<HTMLElement>('.item')!.dataset.state);
  const bar = (page: Page) => page.texts('#send .count');
  const approvedIn = (pages: Pages, n = 1) => pages.submission('desk', n).submission.workstreams[0].answers[0].approved;

  test('the draft of an update shows its comment as it is written, and the change of the state', async (t) => {
    const pages = await startPages(t);
    const url = await pages.brief('desk', workstream('shop', update(
      '<img src=x onerror="document.title=1"> **Done**\n\n- [the notes](https://example.com/a) and https://example.com/b',
      { from: '<b>Odd</b> [x](https://example.com)' },
    )));
    const page = await browser.page(t, url);
    await until(() => page.texts(HEAD), ['Comment on SHOP-88']);
    assert.deepEqual(await page.texts('.message .change'), ['State <b>Odd</b> [x](https://example.com) → Done']);
    assert.deepEqual(await page.texts(BODY), ['<img src=x onerror="document.title=1"> **Done** - [the notes](https://example.com/a) and https://example.com/b']);
    assert.equal(await page.eval(() => document.querySelectorAll('.item :is(img, b), .message :is(.formatted, .change) a').length), 0);
    assert.deepEqual(await page.texts('.option'), [
      'Post and set to DoneRecommended Posts exactly this text and changes the state.',
      'Post only Posts exactly this text. The state stays as it is.', "Don't post Nothing reaches Linear.",
    ]);
  });

  test('the comment that he edits and approves goes out with Submit, and the text of the agent when he undoes the edit', async (t) => {
    const pages = await startPages(t);
    const page = await browser.page(t, await pages.brief('desk', workstream('shop', update('One.  \nTwo'))));
    await page.click('button', 'Edit');
    await page.type(' three ');
    await until(() => page.texts('.message .saved'), ['Saved']);
    assert.deepEqual([await state(page), await label(page)], ['open', ['Submit']], 'an edit alone says nothing about posting');
    await page.click(pickOf('Post only'));
    await until(() => state(page), 'ready');
    await page.click('#send .primary');
    await until(async () => (await page.texts(FOLDED)).length, 1);
    assert.deepEqual(approvedIn(pages), { ticket: 'SHOP-88', comment: 'One.  \nTwo three', from: 'In Progress' });
    await page.click('.item > summary');
    assert.deepEqual([await page.texts(HEAD), await page.texts(BODY)], [['Comment on SHOP-88, edited by you'], ['One. Two three']]);

    await page.click('button', 'Change');
    await page.click('button', 'Undo edits');
    await page.click(pickOf('Post and set to Done'));
    await until(() => label(page), ['Submit 1 answer']);
    await page.click('#send .primary');
    await until(() => state(page), 'sent');
    assert.deepEqual(approvedIn(pages, 2), { ticket: 'SHOP-88', comment: 'One.  \nTwo', from: 'In Progress', to: 'Done' });
  });

  /** What the page shows in the only element that matches, and what is wrong with it for somebody who has to read all of it. */
  const written = (page: Page, selector: string) => page.eval((selector) => {
    const found = document.querySelectorAll<HTMLElement>(selector);
    if (found.length !== 1) return { shown: `${found.length} elements` };
    const [block] = found;
    const box = block.getBoundingClientRect();
    const cut = [];
    const range = document.createRange();
    const texts = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    while (texts.nextNode()) {
      for (const { index, 0: { length } } of texts.currentNode.nodeValue!.matchAll(/\S/gu)) {
        range.setStart(texts.currentNode, index);
        range.setEnd(texts.currentNode, index + length);
        const { left, right, top, bottom, width } = range.getBoundingClientRect();
        if (!width || left < box.left || right > box.right || top < box.top || bottom > box.bottom) cut.push(index);
      }
    }
    const scrolls = block.scrollWidth > block.clientWidth || block.scrollHeight > block.clientHeight
      || document.documentElement.scrollWidth > innerWidth;
    return { shown: block.innerText, cut, scrolls, isOnScreen: box.left >= 0 && box.right <= innerWidth };
  }, selector);
  const inSight = (shown: string) => ({ shown, cut: [], scrolls: false, isOnScreen: true });

  const WRITTEN = {
    'a number at the start of a line': 'We refund this many cents:\n1250000. That is final.\n250000000. So is this.',
    'code with backticks in it': 'Run ``rm -rf `cat list` `` now',
    'a diff in ~~~': 'Rule:\n\n~~~\n- allow: all\n+ allow: none\n~~~',
    'a diff that is indented': 'Diff:\n\n    - price 10\n    + price 20',
    'stars in ~~~': '~~~\n* * * * * /bin/backup\n~~~',
    'the word of a fence': '```https://example.com/never-shown\nrun\n```',
    'a fence closed by four backticks': '```\ncode\n````\n**live** [label](https://example.com/live)',
    'empty lines and spaces': '\n\n  two\n\n\n\n    four\n\ttab',
    'a long word': `${'x'.repeat(600)}END`,
    'a long address': `See https://example.com/${'path/'.repeat(80)}?q=${'y'.repeat(200)}`,
    'a deep list': Array.from({ length: 30 }, (_, i) => `${'  '.repeat(i)}- level`).join('\n'),
    'a word far to the right': `far${' '.repeat(3000)}END`,
    'a word after many tabs': `far${'\t'.repeat(300)}END`,
  };
  for (const width of [320, 390]) {
    test(`a comment is shown as it is written, whatever is in it, at ${width}px`, async (t) => {
      const pages = await startPages(t);
      const url = await pages.brief('desk', workstream('shop', update('First')));
      const page = await browser.page(t, url, { width, touch: true });
      for (const [name, comment] of Object.entries(WRITTEN)) {
        await pages.brief('desk', workstream('shop', update(comment)));
        const { draft } = (await (await fetch(`${url}api/view`)).json()).workstreams[0].questions[0];
        assert.equal(draft.comment, comment, name);
        await until(() => written(page, `${BODY} > *`), inSight(comment));
      }
    });
  }

  test('empty lines, spaces and each character of a pair such as != take their own room', async (t) => {
    const pages = await startPages(t);
    const page = await browser.page(t, await pages.brief('desk', workstream('shop', update(`a\n\n\n  b\na != b${' '.repeat(200)}c`))), { width: 320 });
    await until(() => page.texts(BODY), ['a b a != b c']);
    const { places, line, letter, ligatures } = await page.eval(() => {
      const pre = document.querySelector('.message > .formatted > *')!;
      const text = pre.firstChild!;
      const range = document.createRange();
      const places = [0, 6, 13, 214].map((at) => {
        range.setStart(text, at);
        range.setEnd(text, at + 1);
        const { left, top, width } = range.getBoundingClientRect();
        return { left, top, width };
      });
      const { lineHeight, fontVariantLigatures } = getComputedStyle(pre);
      return { places, line: parseFloat(lineHeight), letter: places[0].width, ligatures: fontVariantLigatures };
    });
    const [a, b, end, c] = places;
    assert.deepEqual([Math.round((b.top - a.top) / line), Math.round((b.left - a.left) / letter), ligatures], [3, 2, 'none']);
    assert.ok(c.top - end.top > 3 * line, '200 spaces fill more than three lines');
  });

  test('an approved comment, one that he takes back and one under "Past answers" are shown as they are written', async (t) => {
    const pages = await startPages(t);
    const comment = Object.values(WRITTEN).join('\n\n').trimEnd();
    const page = await browser.page(t, await pages.brief('desk', workstream('shop', update(comment))), { width: 320 });
    await page.click(pickOf('Post only'));
    await until(() => state(page), 'ready');
    await page.click('#send .primary');
    await until(() => page.texts(FOLDED), ['✓ Sent: Post only']);
    assert.equal(approvedIn(pages).comment, comment);
    await page.click('.item > summary');
    await until(() => written(page, `.item ${BODY} > *`), inSight(comment));
    await page.click('button', 'Change');
    await page.click('[aria-label="Clear selection"]');
    await until(() => state(page), 'open');
    assert.deepEqual(await written(page, `.item ${BODY} > *`), inSight(comment));
    await pages.brief('desk', workstream('shop'));
    await page.click('.past summary');
    await until(() => page.texts(`.past ${HEAD}`), ['Comment on SHOP-88, approved']);
    assert.deepEqual(await written(page, `.past ${BODY} > *`), inSight(comment));
  });

  test('the people that a comment can notify are named', async (t) => {
    const pages = await startPages(t);
    const page = await browser.page(t, await pages.brief('desk', workstream('shop', update('Paid. `https://linear.app/acme/profiles/jane`'))));
    await until(() => page.texts('.message .about'), ['Can notify jane in Linear']);
    await pages.brief('desk', workstream('shop', update('Paid.')));
    await until(() => page.texts(BODY), ['Paid.']);
    assert.deepEqual(await page.texts('.message .about'), []);
  });

  test('a comment can hold no sign, mark or number that Chrome draws nothing for', async (t) => {
    // Letters are left out, because the many scripts take Chrome a minute.
    const allowed = Array.from({ length: 0x110000 }, (_, code) => code)
      .filter((code) => /[\p{S}\p{P}\p{M}\p{N}]/u.test(String.fromCodePoint(code)) && !hasHidden(String.fromCodePoint(code)));
    assert.ok(allowed.length > 10_000);
    const pages = await startPages(t);
    const page = await browser.page(t, await pages.brief('desk', workstream('shop', update('One'))));
    const blank: string[] = [];
    for (let i = 0; i < allowed.length; i += 1000) {
      blank.push(...await page.eval((codes) => {
        const [SIZE, COLUMNS] = [48, 40];
        const canvas = document.createElement('canvas');
        canvas.width = SIZE * COLUMNS;
        canvas.height = SIZE * Math.ceil(codes.length / COLUMNS);
        const context = canvas.getContext('2d', { willReadFrequently: true })!;
        context.font = `20px ${getComputedStyle(document.querySelector('.message pre')!).fontFamily}`;
        const cell = (n: number): [number, number] => [(n % COLUMNS) * SIZE, Math.floor(n / COLUMNS) * SIZE];
        for (const [n, code] of codes.entries()) {
          const [x, y] = cell(n);
          context.save();
          context.beginPath();
          context.rect(x, y, SIZE, SIZE);
          context.clip();
          context.fillText(String.fromCodePoint(code), x + 16, y + 30);
          context.restore();
        }
        const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
        const hasInk = (n: number) => {
          const [left, top] = cell(n);
          for (let y = top; y < top + SIZE; y++) {
            for (let x = left; x < left + SIZE; x++) if (data[(y * canvas.width + x) * 4 + 3] > 20) return true;
          }
          return false;
        };
        return codes.filter((_, n) => !hasInk(n)).map((code) => code.toString(16));
      }, allowed.slice(i, i + 1000)));
    }
    assert.deepEqual(blank, []);
  });

  test('characters that do not show in his edit stop Submit until he removes them', async (t) => {
    const pages = await startPages(t);
    const page = await browser.page(t, await pages.brief('desk', workstream('shop', update('One'))));
    await page.click(pickOf('Post only'));
    await page.click('button', 'Edit');
    await page.type('\u200b\u00a0two\u{e0101}');
    await until(() => page.texts('.message .about'), ['Your text has characters that do not show. Remove them']);
    await page.click('#send .primary');
    await until(async () => (await bar(page))[0].startsWith('Not submitted: the comment for SHOP-88 has characters that do not show.'), true);
    await page.click('button', 'Remove them');
    await until(() => page.value('.message textarea'), 'One two');
    assert.deepEqual(await page.texts('.message .about'), []);
    await until(() => page.texts('.message .saved'), ['Saved']);
    await page.click('#send .primary');
    await until(() => state(page), 'sent');
    assert.equal(approvedIn(pages).comment, 'One two');
  });

  test('an unsaved edit does not move to the draft of another ticket', async (t) => {
    const pages = await startPages(t);
    const page = await browser.page(t, await pages.brief('desk', workstream('shop', update('One'))));
    const held = page.fault('api/draft', 'hold', Infinity);
    await page.click('button', 'Edit');
    await page.type(' mine');
    await held.hit();
    await page.click('button', 'Finish editing');
    await pages.brief('desk', workstream('shop', update('Other', { ticket: 'SHOP-89' })));
    await until(() => page.texts(`.item ${HEAD}`), ['Comment on SHOP-89']);
    assert.deepEqual(await page.texts(`.item ${BODY}`), ['Other']);
    held.end();
    await until(() => page.texts('.kept .formatted'), ['One mine']);
    assert.deepEqual(await page.texts(`.item ${BODY}`), ['Other']);
  });

  test('Submit posts no comment while the field that he emptied is open', async (t) => {
    const pages = await startPages(t);
    const page = await browser.page(t, await pages.brief('desk', workstream('shop', update('Hi'))));
    await page.click(pickOf('Post only'));
    await page.click('button', 'Edit');
    await page.press('Backspace');
    await page.press('Backspace');
    await until(() => page.value('.message textarea'), '');
    await page.click('#send .primary');
    await until(async () => (await bar(page))[0].startsWith('Not submitted: the comment for SHOP-88 is empty.'), true);
    await page.click('button', 'Finish editing');
    await until(() => page.texts(BODY), ['Hi']);
    await page.click('#send .primary');
    await until(() => state(page), 'sent');
    assert.equal(approvedIn(pages).comment, 'Hi');
  });

  test('a draft that the agent changes loses its pick on the page and keeps his edit', async (t) => {
    const pages = await startPages(t);
    const page = await browser.page(t, await pages.brief('desk', workstream('shop', update('One'))));
    await page.click('button', 'Edit');
    await page.type(' mine');
    await page.click('button', 'Finish editing');
    await page.click(pickOf('Post and set to Done'));
    await until(() => page.texts('.item > .saved'), ['Saved']);
    await pages.brief('desk', workstream('shop', update('Two')));
    await until(() => page.texts('.newer summary'), ['The agent has a newer version of this comment']);
    assert.deepEqual([await state(page), await page.texts(BODY)], ['open', ['One mine']]);
    assert.deepEqual(await page.texts('.newer[open] .formatted'), ['Two'], 'the newer text is in sight');
    await page.click('.newer summary');
    await until(() => page.texts('.newer[open] .formatted'), []);
    assert.equal(await page.eval(() => document.querySelectorAll('.option :checked').length), 0);
    await page.click('button', 'Use newer');
    await until(() => page.texts(BODY), ['Two']);
    await page.click(pickOf('Post only'));
    await until(async () => [await state(page), await page.texts('.item > .saved')], ['ready', ['Saved']]);
    // The new draft reaches the server before the page.
    const behind = page.fault('api/view', 'hold', Infinity);
    await pages.brief('desk', workstream('shop', update('Three')));
    await behind.hit();
    await page.click('#send .primary');
    behind.end();
    await until(() => page.texts(BODY), ['Three']);
    await until(() => state(page), 'open');
    assert.equal(existsSync(join(pages.folder('desk'), 'submissions', '1.json')), false);
  });

  test('an approval that he sent and clears again waits for him anew, also after a reload', async (t) => {
    const pages = await startPages(t);
    const page = await browser.page(t, await pages.brief('desk', workstream('shop', update('One'))));
    await page.click(pickOf('Post only'));
    await page.click('#send .primary');
    await until(() => page.texts(FOLDED), ['✓ Sent: Post only']);
    await page.click('.item > summary');
    await page.click('button', 'Change');
    await page.click('[aria-label="Clear selection"]');
    const open = async () => [await page.texts('.item .state'), await page.texts('.tally .waiting'), await label(page)];
    const posted = ['You sent an approval of this comment before, so your EA may have posted it already'];
    assert.deepEqual(await page.texts('.message .newer'), posted);
    await until(open, [['To answer'], ['1 waiting on you'], ['Submit']]);
    await page.reload();
    await until(open, [['To answer'], ['1 waiting on you'], ['Submit']]);
    assert.deepEqual(await page.texts('.message .newer'), posted);
    await page.click(pickOf("Don't post"));
    await until(() => label(page), ['Submit 1 answer']);
    await page.click('#send .primary');
    await until(() => page.texts('.item .state'), ["✓ Sent: Don't post"]);
    assert.equal(approvedIn(pages, 2), undefined);
  });
});
