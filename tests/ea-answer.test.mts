import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import assert from 'node:assert/strict';
import { guardScratch } from './page-harness.mts';
import {
  actualInput, agentHasOther, answered, changedInput, confirmInput, confirmSaved, confirmSubmitted, conflicts, edited, emptyAnswer, enter,
  enterInput, followInput, inputCard, inputToSave, keepMine, keepsSent, locked, lostConnection, merge, messageText, newerAnswer,
  nextWaiting, ready, releaseAnswer, releaseInput, shownWorkstream, statusBesideCount, statusShown, takeNewer, takeTheirs, toSave, unanswered, unsaved, waiting,
} from '../agent-pages/answer.mjs';

const action = (message: string, detail = '') => ({ id: 'send', text: 'Send it.', detail, message });
const edit = (text: string, newer = false) => ({ text, newer });

type View = { item: ReturnType<typeof action>; draft?: unknown; sent?: unknown; undone?: string };

/** An answer as the page holds it after a first view, asked for at time 1. */
function shown(view: View) {
  const answer = emptyAnswer();
  arrive(answer, view, 1);
  return answer;
}

const arrive = (answer: ReturnType<typeof emptyAnswer>, view: View, asked: number) =>
  void Object.assign(answer, merge(answer, view, asked));

function save(answer: ReturnType<typeof emptyAnswer>, now: number) {
  confirmSaved(answer, toSave(answer), now);
}

const state = (answer: ReturnType<typeof emptyAnswer>) => ({
  locked: locked(answer), field: answer.editing, text: messageText(answer), edited: edited(answer), picked: answer.picked,
});

test('an item the agent took over closes its field when all is saved, and stays open for a text that is not', () => {
  const sent = { picked: ['Done'], notes: '', edit: edit('Mine'), at: '10:00' };
  const taken = { item: action('Mine'), sent: { picked: ['Done'], notes: '', at: '10:00' } };
  const reopened = () => {
    const answer = shown({ item: action('One'), sent });
    enter(answer, { picked: ['Done'], notes: '', edit: edit('Mine') });
    answer.editing = true;
    save(answer, 2);
    return answer;
  };

  const saved = reopened();
  arrive(saved, taken, 3);
  assert.deepEqual(state(saved), { locked: true, field: false, text: 'Mine', edited: false, picked: ['Done'] });

  const typing = reopened();
  enter(typing, { edit: edit('Mine and more') });
  arrive(typing, taken, 3);
  assert.deepEqual(state(typing), { locked: false, field: true, text: 'Mine and more', edited: true, picked: [] });
  assert.equal(typing.edit?.newer, true);
});

test('a text typed back to the agent\'s own gives way to a newer one, and an emptied field stays empty', () => {
  for (const isSaved of [true, false]) {
    const answer = shown({ item: action('One') });
    answer.editing = true;
    enter(answer, { edit: edit('One') });
    if (isSaved) save(answer, 2);
    arrive(answer, { item: action('Two') }, 3);
    assert.deepEqual(state(answer), { locked: false, field: true, text: 'Two', edited: false, picked: [] });
    assert.equal(answer.edit, null);

    enter(answer, { edit: edit('') });
    arrive(answer, { item: action('Three') }, 4);
    assert.deepEqual(answer.edit, { text: '', newer: true });
    assert.equal(edited(answer), false);
  }
});

test('a saved text follows the server, and one the server cannot have shown yet does not', () => {
  const answer = shown({ item: action('One') });
  enter(answer, { edit: edit('Older'), notes: 'older' });
  save(answer, 2);
  const newer = { picked: [], notes: 'newer', edit: edit('Newer') };
  arrive(answer, { item: action('One', 'Soon.'), draft: newer }, 3);
  assert.equal(messageText(answer), 'Newer');
  assert.equal(answer.notes, 'newer');
  assert.equal(unsaved(answer), false);
  assert.equal('edit' in toSave(answer), false);

  enter(answer, { edit: edit('Newest') });
  save(answer, 5);
  arrive(answer, { item: action('One', 'Soon.'), draft: newer }, 4);
  assert.equal(messageText(answer), 'Newest');
});

test('a letter typed while a save runs stays unsaved', () => {
  const answer = shown({ item: action('One') });
  enter(answer, { edit: edit('Mine') });
  const sent = toSave(answer);
  enter(answer, { edit: edit('Mine!') });
  confirmSaved(answer, sent, 2);
  arrive(answer, { item: action('One'), draft: { picked: [], notes: '', edit: edit('Mine') } }, 3);
  assert.equal(messageText(answer), 'Mine!');
  assert.deepEqual(toSave(answer).edit, { text: 'Mine!', newer: false });
});

test('an answer that the server took is not ready again before a view shows it as sent, until the user changes it', () => {
  const item = action('One');
  const draft = { picked: ['Done'], notes: '' };
  const answer = shown({ item, draft });
  assert.equal(ready(answer), true);
  confirmSubmitted(answer, 3);
  assert.equal(ready(answer), false);
  arrive(answer, { item, draft }, 2);
  assert.deepEqual([ready(answer), answer.unsure], [false, true]);

  enter(answer, { notes: 'more' });
  assert.equal(ready(answer), true);
  save(answer, 4);
  assert.equal(ready(answer), true);

  confirmSubmitted(answer, 5);
  arrive(answer, { item, sent: { picked: ['Done'], notes: 'more', at: '10:00' } }, 6);
  assert.equal(locked(answer), true);
});

test('a view from before a save does not change whether the server has a draft, and one that may be newer is asked for again', () => {
  const item = action('One');
  const made = shown({ item });
  enter(made, { picked: ['Done'] });
  save(made, 3);
  arrive(made, { item }, 2);
  assert.deepEqual([made.hasServerDraft, made.unsure], [true, true]);
  arrive(made, { item, draft: { picked: ['Done'], notes: '' } }, 4);
  assert.deepEqual([made.hasServerDraft, made.unsure], [true, false]);

  const cleared = shown({ item, draft: { picked: ['Done'], notes: '' } });
  enter(cleared, { picked: [] });
  save(cleared, 3);
  arrive(cleared, { item, draft: { picked: ['Done'], notes: '' } }, 2);
  assert.deepEqual([cleared.hasServerDraft, cleared.unsure], [false, true]);

  const sent = { picked: ['Done'], notes: '', at: '10:00' };
  const reopened = shown({ item, sent });
  enter(reopened, { picked: ['Done'], notes: 'more' });
  save(reopened, 3);
  arrive(reopened, { item, sent }, 2);
  assert.deepEqual([reopened.hasServerDraft, locked(reopened)], [true, false]);

  // Another device submitted what this page saved. The view holds the same values, but no draft.
  const submitted = shown({ item });
  enter(submitted, { picked: ['Done'] });
  save(submitted, 3);
  arrive(submitted, { item, sent }, 2);
  assert.equal(submitted.unsure, true);
  arrive(submitted, { item, sent }, 4);
  assert.deepEqual([submitted.hasServerDraft, locked(submitted), submitted.unsure], [false, true, false]);
});

test('an edit that was undone and not saved does not come back', () => {
  const answer = shown({ item: action('One'), sent: { picked: [], notes: '', edit: edit('Mine'), at: '10:00' } });
  enter(answer, { picked: [], notes: '', edit: edit('Mine') });
  enter(answer, { edit: null });
  arrive(answer, { item: action('One'), sent: { picked: [], notes: '', edit: edit('Mine'), at: '10:00' } }, 2);
  assert.deepEqual(state(answer), { locked: false, field: false, text: 'One', edited: false, picked: [] });
});

test('a letter typed right after Submit keeps the pick and the note the page holds', () => {
  const answer = shown({ item: action('One') });
  enter(answer, { picked: ['Done'], notes: 'posted' });
  save(answer, 2);
  enter(answer, { edit: edit('Mine') });
  arrive(answer, { item: action('One'), sent: { picked: ['Done'], notes: 'posted', at: '10:00' } }, 3);
  assert.deepEqual(state(answer), { locked: false, field: false, text: 'Mine', edited: true, picked: ['Done'] });
  assert.equal(answer.notes, 'posted');
});

test('a save names the sent answer the user opened again, and no other', () => {
  const sent = { picked: ['Done'], notes: '', at: '10:00' };
  const changed = shown({ item: action('One'), sent });
  enter(changed, { picked: ['Done'] });
  assert.equal(toSave(changed).reopened, '10:00');
  assert.equal(toSave(shown({ item: action('One'), draft: sent, sent })).reopened, '10:00');

  const typing = shown({ item: action('One') });
  enter(typing, { edit: edit('') });
  arrive(typing, { item: action('One'), sent }, 2);
  assert.equal(toSave(typing).reopened, undefined);
});

const scratch = mkdtempSync(join(tmpdir(), 'ea-answer-test-'));
const guarded = guardScratch(scratch);
const cli = join(import.meta.dirname, '..', 'agent-pages', 'ea', 'cli.mts');
writeFileSync(join(scratch, 'open'), '#!/bin/sh\n');
chmodSync(join(scratch, 'open'), 0o755);
const env = {
  ...process.env,
  AGENT_PAGES_HOME: join(scratch, 'home'),
  AGENT_PAGES_HOST: '127.0.0.1',
  AGENT_PAGES_URL: '',
  AGENT_PAGES_PORT: '0',
  PATH: `${scratch}:${process.env.PATH}`,
};
const ea = (...args: string[]) => execFileSync(process.execPath, [cli, ...args], { env, encoding: 'utf8' });
after(async () => {
  try {
    ea('stop');
  } finally {
    await guarded.stop();
  }
});

const brief = (item: ReturnType<typeof action>) => ({
  title: 'Brief', asOf: '2026-01-02T03:04:05Z', summary: 'All is well.',
  workstreams: [{ id: 'api', name: 'API', status: 'on-track', headline: 'It waits.', actions: [item.detail ? item : { ...item, detail: undefined }] }],
});

function generator(seed: number) {
  let s = seed;
  return (n: number) => {
    s = Math.imul(s ^ (s >>> 15), 0x2c1b3c6d) + 0x9e3779b9 | 0;
    return ((s ^ (s >>> 13)) >>> 0) % n;
  };
}

/** What the page does around `merge`, with each request cut into its steps so they can come late. */
class Tab {
  answer = emptyAnswer();
  n = 0;
  dirty = false;
  saving: { body: Record<string, unknown>; ok?: boolean } | null = null;
  loading: { asked: number; view?: any } | null = null;
  /** The texts typed here that no save has confirmed, kept apart from the answer to check it. */
  typed: { edit?: string; notes?: string } = {};
  url: string;
  tick: () => number;
  constructor(url: string, tick: () => number) {
    this.url = url;
    this.tick = tick;
  }

  type(values: Record<string, any>) {
    enter(this.answer, values);
    this.dirty = true;
    if ('edit' in values) this.typed.edit = edited(this.answer) ? values.edit.text : undefined;
    if ('notes' in values) this.typed.notes = values.notes;
  }
  async post(path: string, body: unknown) {
    return (await fetch(`${this.url}api/${path}`, { method: 'POST', body: JSON.stringify(body) })).ok;
  }
  async stepSave() {
    if (!this.saving) {
      if (!this.dirty) return;
      this.dirty = false;
      this.saving = { body: { brief: this.n, key: 'api/send', ...toSave(this.answer) } };
    } else if (this.saving.ok === undefined) {
      this.saving.ok = await this.post('draft', this.saving.body);
    } else {
      const { ok, body } = this.saving;
      this.saving = null;
      if (!ok) return void (this.dirty = true);
      confirmSaved(this.answer, body, this.tick());
      const sent = body as { notes: string; edit?: { text: string } | null };
      if (sent.notes === this.typed.notes) delete this.typed.notes;
      // A text that is the agent's own by now is saved as no edit.
      if (sent.edit !== undefined && (sent.edit?.text ?? this.answer.item.message) === this.typed.edit) delete this.typed.edit;
    }
  }
  async stepLoad() {
    if (!this.loading) this.loading = { asked: this.tick() };
    else if (!this.loading.view) this.loading.view = await (await fetch(`${this.url}api/view`)).json();
    else {
      const { asked, view } = this.loading;
      this.loading = null;
      const seen = { item: view.workstreams[0].actions[0], draft: view.drafts['api/send'], sent: view.sent['api/send'] };
      Object.assign(this.answer, merge(this.answer, seen, asked));
      if (this.n !== view.n && unsaved(this.answer)) this.dirty = true;
      if (locked(this.answer)) this.dirty = false;
      this.n = view.n;
    }
  }
  async load() {
    while (this.loading) await this.stepLoad();
    for (let i = 0; i < 3; i++) await this.stepLoad();
  }
  async flush(allowConflict = true) {
    while (this.saving || this.dirty) {
      await this.stepSave();
      if (this.saving?.ok === false) {
        await this.load();
        if (conflicts(this.answer).length) {
          assert.ok(allowConflict, `unexpected single-tab conflict: ${conflicts(this.answer)}`);
          keepMine(this.answer);
        }
      }
    }
  }
  shows() {
    const { mode, picked, notes } = this.answer;
    return { mode, picked, notes, text: messageText(this.answer), edited: edited(this.answer) };
  }
}

test('the next waiting item is in the workstream on the page, else in the first one after it that has one', () => {
  const item = (key: string, kind: string, sent?: unknown) =>
    Object.assign(shown({ item: action('Hi'), sent }), { key, kind });
  const done = { picked: ['Done'], notes: '', at: '10:00' };
  const noted = { picked: [], notes: 'Later', at: '10:00' };
  const workstreams = [
    [item('a/1', 'action', done), item('a/2', 'question')],
    [item('b/1', 'action', done), item('b/2', 'concern', noted)],
    [item('c/1', 'question', noted), item('c/2', 'action', noted), item('c/3', 'question')],
    [],
  ];
  assert.deepEqual([0, 1, 2, 3].map((on) => nextWaiting(workstreams, on)?.key), ['a/2', 'c/2', 'c/2', 'a/2']);
  assert.equal(nextWaiting([workstreams[1], []], 0), undefined);
});

test('a sent answer that is cleared stays as sent, so the item waits only if the sent answer left it open', () => {
  const clear = (kind: string, sent: Record<string, unknown>, values = {}) => {
    const answer = Object.assign(shown({ item: action('One'), sent: { at: '10:00', ...sent } }), { kind });
    enter(answer, { picked: [], notes: '', edit: null, ...values });
    return answer;
  };
  const state = (answer: ReturnType<typeof clear>) => [keepsSent(answer), waiting(answer)];
  assert.deepEqual(state(clear('question', { picked: ['Yes'], notes: '' })), [true, false]);
  assert.deepEqual(state(clear('question', { picked: [], notes: 'Why?' })), [true, false]);
  assert.deepEqual(state(clear('action', { picked: ['Done'], notes: '' })), [true, false]);
  assert.deepEqual(state(clear('action', { picked: [], notes: 'Later' })), [true, true]);
  // The server forgets a sent edit that is undone, so nothing is left.
  assert.deepEqual(state(clear('action', { picked: [], notes: '', edit: edit('Mine') })), [false, true]);
  assert.deepEqual(state(clear('question', { picked: ['Yes'], notes: '' }, { notes: 'No' })), [false, false]);
  assert.equal(keepsSent(shown({ item: action('One') })), false);

  const reworded = clear('question', { picked: ['Yes'], notes: '' });
  arrive(reworded, { item: action('Two') }, 2);
  assert.deepEqual(state(reworded), [false, true]);
});

test('a message says that the agent has another text of the user, from the undo on and after a reload', () => {
  const sent = { picked: [], notes: '', edit: edit('Mine'), at: '10:00' };
  const answer = shown({ item: action('One'), sent });
  assert.equal(agentHasOther(answer), false);
  enter(answer, { edit: null });
  assert.equal(agentHasOther(answer), true);
  arrive(answer, { item: action('One'), undone: 'Mine' }, 2);
  assert.equal(agentHasOther(answer), true);

  assert.equal(agentHasOther(shown({ item: action('One'), undone: 'Mine' })), true);
  assert.equal(agentHasOther(shown({ item: action('One'), draft: { picked: [], notes: '', edit: edit('Mine') }, undone: 'Mine' })), false);
  assert.equal(agentHasOther(shown({ item: action('One') })), false);
});

test('a push leaves the user on the workstream he sees, and the address picks one only when none is shown', () => {
  assert.equal(shownWorkstream(['a', 'b'], null, 'b'), 'b');
  assert.equal(shownWorkstream(['a', 'b'], null, ''), 'a');
  assert.equal(shownWorkstream(['new', 'a'], 'a', ''), 'a');
  // The address still named b, which a push had taken away.
  assert.equal(shownWorkstream(['a', 'b'], 'a', 'b'), 'a');
  assert.equal(shownWorkstream(['a', 'c'], 'b', 'c'), 'c');
  assert.equal(shownWorkstream(['a', 'c'], 'b', 'b'), 'a');
});

test('an item is ready while Submit would send it, and an action with only a note is ready but still waits', () => {
  const sent = { picked: ['Done'], notes: '', at: '10:00' };
  const make = (values = {}, view = {}) => {
    const answer = Object.assign(shown({ item: action('One'), ...view }), { kind: 'action' });
    if (Object.keys(values).length) enter(answer, values);
    return [ready(answer), waiting(answer)];
  };
  assert.deepEqual(make(), [false, true]);
  assert.deepEqual(make({ notes: ' ' }), [false, true]);
  assert.deepEqual(make({ notes: 'Tomorrow' }), [true, true]);
  assert.deepEqual(make({ edit: edit('Two') }), [true, true]);
  assert.deepEqual(make({ picked: ['Done'] }), [true, false]);
  assert.deepEqual(make({}, { sent }), [false, false]);
  assert.deepEqual(make({ picked: ['Done'], notes: '' }, { sent }), [true, false]);
});

test('no typed text is lost and nothing reads as sent that was not, whatever comes late', async () => {
  let clock = 0;
  const tick = () => ++clock;
  const counts: Record<string, number> = {};
  const file = join(scratch, 'brief.json');
  writeFileSync(file, JSON.stringify(brief(action('One'))));
  const root = ea('brief', join(scratch, 'first'), file).split('\n')[0].replace(/(t\/[^/]+\/)?ea\/.*/, '');
  for (let seed = 1; seed <= 80; seed++) {
    const pick = generator(seed);
    const dir = join(scratch, `desk-${seed}`);
    let item = action('One');
    const push = async () => {
      const res = await fetch(`${root}ea/api/push`, { method: 'POST', body: JSON.stringify({ dir, brief: brief(item) }) });
      assert.equal(res.status, 200);
    };
    await push();
    const { url } = await fetch(`${root}t/no-tenant/ea/`);
    const open = async () => {
      const tab = new Tab(url, tick);
      await tab.load();
      return tab;
    };
    // An odd seed has one tab, where a whole submission must be what that tab showed. With two, the message must.
    const tabs = seed % 2 ? [await open()] : [await open(), await open()];
    const submissions = () => readdirSync(join(dir, 'submissions')).filter((f) => f.endsWith('.json')).length;
    const submitted: { done: boolean; notes: string; message: string }[] = [];
    const log: string[] = [];
    let words = 0;
    /** An edit undone after it was sent leaves the agent's text beside the pick and note that were sent. */
    let undone = false;

    for (let step = 0; step < 70; step++) {
      const at = pick(tabs.length);
      const tab = tabs[at];
      const { answer } = tab;
      const free = !locked(answer);
      const submit = async () => {
        await tab.flush(tabs.length > 1);
        const before = tab.shows();
        if (!answered(answer) || locked(answer)) return;
        const edits = edited(answer) ? { 'api/send': before.text } : {};
        if (!await tab.post('submit', { brief: tab.n, edits })) {
          counts.refused = (counts.refused ?? 0) + 1;
          return void await tab.load();
        }
        const { submission } = JSON.parse(readFileSync(join(dir, 'submissions', `${submissions()}.json`), 'utf8'));
        const [sent] = submission.workstreams[0].actions;
        submitted.push({ done: sent.done, notes: sent.notes, message: sent.message ?? item.message });
        assert.equal(submitted.at(-1)!.message, before.text, log.join(' '));
        if (tabs.length === 1) {
          assert.deepEqual(submitted.at(-1), { done: before.picked.length > 0, notes: before.notes, message: before.text }, log.join(' '));
        }
        await tab.load();
      };
      const ops: Record<string, () => unknown> = {
        save: () => tab.stepSave(),
        save2: () => tab.stepSave(),
        load: () => tab.stepLoad(),
        load2: () => tab.stepLoad(),
        push: async () => {
          const texts = [item.message, `Agent ${++words}`, messageText(answer)];
          item = action(texts[pick(3)], pick(4) ? item.detail : `Detail ${++words}`);
          await push();
        },
        reload: async () => {
          if (tab.dirty) await tab.post('draft', { brief: tab.n, key: 'api/send', ...toSave(answer) });
          tabs[at] = await open();
        },
        ...(free
          ? {
            edit: () => { answer.editing = true; tab.type({ edit: edit(`${messageText(answer)} w${++words}`, answer.edit?.newer) }); },
            retype: () => { undone = true; answer.editing = true; tab.type({ edit: edit(item.message) }); },
            undo: () => { undone = true; tab.type({ edit: null }); },
            finish: () => { answer.editing = false; if (!edited(answer)) answer.edit = null; },
            notes: () => tab.type({ notes: pick(3) ? `note ${++words}` : '' }),
            done: () => tab.type({ picked: answer.picked.length ? [] : ['Done'] }),
            submit,
            ...(tabs.length === 2 ? {
              staleSubmit: async () => {
                const other = tabs[1 - at];
                await other.load();
                await other.flush();
                if (locked(other.answer)) return;
                undone = true;
                other.type({ edit: pick(2) ? edit(`other ${++words}`) : null });
                await other.flush();
                await submit();
              },
            } : {}),
          }
          : {
            change: () => { enter(answer, { picked: answer.picked, notes: answer.notes, edit: answer.edit }); tab.dirty = true; },
            reopenClear: async () => {
              enter(answer, { picked: answer.picked, notes: answer.notes, edit: answer.edit });
              tab.dirty = true;
              await tab.flush(tabs.length > 1);
              if (locked(answer)) return;
              if (answer.picked.length) {
                tab.type({ picked: [] });
                await tab.flush(tabs.length > 1);
                if (locked(answer)) return;
              }
              if (answer.notes) {
                tab.type({ notes: '' });
                await tab.flush(tabs.length > 1);
                if (locked(answer)) return;
              }
              if (edited(answer)) {
                undone = true;
                tab.type({ edit: null });
                await tab.flush(tabs.length > 1);
                if (locked(answer)) return;
              }
              tab.type(pick(2) ? { picked: ['Done'] } : { notes: `after clear ${++words}` });
            },
          }),
      };
      const name = Object.keys(ops)[pick(Object.keys(ops).length)];
      counts[name] = (counts[name] ?? 0) + 1;
      log.push(`${at}:${name}`);
      await ops[name]();

      for (const { answer, typed } of tabs) {
        const why = `seed ${seed}: ${log.join(' ')}`;
        if (tabs.length === 1) assert.deepEqual(conflicts(answer), [], why);
        if (typed.edit !== undefined) assert.equal(messageText(answer), typed.edit, why);
        if (typed.notes !== undefined) assert.equal(answer.notes, typed.notes, why);
        if (typed.edit !== undefined || typed.notes !== undefined) assert.equal(locked(answer), false, why);
        if (locked(answer)) {
          assert.equal(answer.editing, false, why);
          const shown = { done: answer.picked.length > 0, notes: answer.notes, message: messageText(answer) };
          const matches = (s: typeof shown) => isDeepStrictEqual(undone && !edited(answer) ? { ...s, message: shown.message } : s, shown);
          assert.ok(submitted.some(matches), `${JSON.stringify(shown)} ${why}`);
        }
      }
    }

    if (tabs.length === 1) {
      const [tab] = tabs;
      await tab.load();
      await tab.flush(false);
      const before = tab.shows();
      await tab.load();
      const why = `seed ${seed}: ${log.join(' ')}`;
      assert.equal(tab.shows().text, before.text, why);
      // A cleared pick or note that was sent shows as sent again.
      if (before.picked.length || before.notes.trim() || before.edited) assert.deepEqual(tab.shows(), before, why);
    }
    for (const tab of tabs) await tab.flush(tabs.length > 1);
    const fresh = await open();
    for (const tab of tabs) {
      await tab.load();
      assert.deepEqual(tab.shows(), fresh.shows(), `seed ${seed}: ${log.join(' ')}`);
    }
  }
  for (const [name, n] of Object.entries(counts)) assert.ok(n > 20, `${name} ran only ${n} times`);
});

const grillInput = (values = {}) => ({ selected: [] as string[], notes: '', ...values });

test('a card of a grill takes from the server what the user did not change here', () => {
  const card = inputCard(grillInput());
  enterInput(card, { notes: 'mine' });
  assert.deepEqual(changedInput(card), ['notes']);
  followInput(card, grillInput({ selected: ['Yes'], notes: 'theirs' }), 1);
  assert.deepEqual(card.input, { selected: ['Yes'], notes: 'mine' });

  confirmInput(card, inputToSave(card), 2);
  assert.deepEqual(changedInput(card), []);
  // This view was asked for before the server had the note, so it cannot take it back.
  assert.equal(followInput(card, grillInput(), 1), true);
  assert.equal(card.input.notes, 'mine');
  assert.equal(followInput(card, grillInput({ notes: 'theirs' }), 3), false);
  assert.deepEqual(card.input, { selected: [], notes: 'theirs' });
});

test('what the user typed while a save ran stays unsaved', () => {
  const card = inputCard(grillInput());
  enterInput(card, { notes: 'on' });
  const sent = inputToSave(card);
  enterInput(card, { notes: 'one' });
  confirmInput(card, sent, 1);
  assert.deepEqual(changedInput(card), ['notes']);
});

test('the text field the user is in keeps its text, and the counts still know what the server holds', () => {
  const card = inputCard(grillInput({ notes: 'saved' }));
  followInput(card, grillInput({ selected: ['Yes'], notes: '' }), 1, ['notes']);
  assert.deepEqual(card.input, { selected: ['Yes'], notes: 'saved' });
  assert.deepEqual(actualInput(card), { selected: ['Yes'], notes: '' });
  releaseInput(card);
  assert.deepEqual(card.input, { selected: ['Yes'], notes: '' });

  followInput(card, grillInput({ notes: 'theirs' }), 2, ['notes']);
  enterInput(card, { notes: 'mine' });
  releaseInput(card);
  assert.equal(card.input.notes, 'mine');
});

test('input that was not saved conflicts with a newer answer from another page until the user chooses', () => {
  const offline = () => {
    const card = inputCard(grillInput());
    enterInput(card, { notes: 'mine' });
    inputToSave(card);
    assert.deepEqual(conflicts(card), []);
    followInput(card, grillInput({ notes: 'newer' }), 1);
    return card;
  };
  const kept = offline();
  assert.deepEqual(conflicts(kept), ['notes']);
  assert.equal(kept.input.notes, 'mine');
  // Typing on does not replace an answer that the user may not have seen.
  enterInput(kept, { notes: 'mine too' });
  assert.deepEqual(conflicts(kept), ['notes']);
  keepMine(kept);
  assert.deepEqual(conflicts(kept), []);
  assert.deepEqual(inputToSave(kept).base.notes, ['newer', 'mine too']);

  const newer = offline();
  enterInput(newer, { selected: ['Yes'] });
  takeNewer(newer);
  assert.deepEqual(newer.input, { selected: ['Yes'], notes: 'newer' });
  assert.deepEqual(changedInput(newer), ['selected']);
});

test('a save whose answer got lost is no newer answer from another page', () => {
  const card = inputCard(grillInput());
  enterInput(card, { notes: 'on' });
  inputToSave(card);
  enterInput(card, { notes: 'one' });
  followInput(card, grillInput({ notes: 'on' }), 1);
  assert.deepEqual(conflicts(card), []);
});

test('a save that arrived without its answer is no conflict, however often the user pauses after it', () => {
  const card = inputCard(grillInput());
  for (const notes of ['a', 'ab', 'abc', 'abcd', 'abcde', 'abcdef', 'abcdefg']) {
    enterInput(card, { notes });
    inputToSave(card);
  }
  followInput(card, grillInput({ notes: 'a' }), 1);
  assert.deepEqual(conflicts(card), []);
});

test('the newer answer names only what conflicts, also where the other page cleared it', () => {
  const card = inputCard({ selected: ['Yes'], notes: 'old', unclear: false });
  enterInput(card, { selected: ['No'], notes: 'mine', unclear: false });
  followInput(card, { selected: ['Yes', 'Both'], notes: 'theirs', unclear: false }, 1);
  assert.equal(newerAnswer(card), 'Yes, Both · theirs');
  followInput(card, { selected: [], notes: ' ', unclear: true }, 2);
  assert.equal(newerAnswer(card), 'no pick · no text · Explain this');

  const settled = inputCard({ vetoed: false, reason: '' });
  enterInput(settled, { vetoed: false, reason: 'mine' });
  followInput(settled, { vetoed: true, reason: 'theirs' }, 1);
  assert.equal(newerAnswer(settled), 'Veto · theirs');
});

test('a workstream does not say twice that it waits on the user', () => {
  assert.equal(statusBesideCount('waiting-on-you', 2), null);
  assert.equal(statusBesideCount('waiting-on-you', 0), 'waiting-on-you');
  assert.equal(statusBesideCount('blocked', 2), 'blocked');
  assert.equal(statusBesideCount('on-track', 0), 'on-track');
});

test('an item that he put off waits on nobody, and a card that waits for nothing else says Later', () => {
  const item = { ...emptyAnswer(), kind: 'question', item: { question: 'Ship it?' } };
  const [open, later] = [item, { ...item, later: true }];
  assert.deepEqual([waiting(open), waiting(later), unanswered(later)], [true, false, true]);
  assert.equal(nextWaiting([[later], [later, open]], 0), open);
  assert.equal(statusShown('waiting-on-you', [later, later]), 'later');
  assert.equal(statusShown('waiting-on-you', [later, open]), 'waiting-on-you');
  assert.equal(statusShown('waiting-on-you', []), 'waiting-on-you');
  assert.equal(statusShown('blocked', [later]), 'blocked');
});

test('text typed over a change that the page showed replaces it', () => {
  const card = inputCard(grillInput());
  followInput(card, grillInput({ notes: 'theirs' }), 1, ['notes']);
  releaseInput(card);
  enterInput(card, { notes: 'mine' });
  assert.deepEqual(conflicts(card), []);
  assert.deepEqual(inputToSave(card).base.notes, ['theirs', 'mine']);
});

test('a request that got no answer, or one from a server in trouble, can work again later', () => {
  assert.equal(lostConnection(Object.assign(new TypeError('Failed to fetch'), { status: 0 })), true);
  assert.equal(lostConnection(Object.assign(new Error('Bad gateway'), { status: 502 })), true);
  assert.equal(lostConnection(Object.assign(new Error('no session x'), { status: 404 })), false);
  assert.equal(lostConnection(Object.assign(new Error('another page has saved a newer answer'), { status: 412 })), false);
  assert.equal(lostConnection(new TypeError('session is undefined')), false);
});

test('"Explain this" is an answer that a save sends once, and it goes with the words it is about', () => {
  const question = (values = {}, view = {}) => {
    const answer = Object.assign(shown({ item: action('One'), ...view }), { kind: 'question' });
    if (Object.keys(values).length) enter(answer, values);
    return answer;
  };
  const marked = question({ unclear: true });
  assert.deepEqual([ready(marked), waiting(marked), toSave(marked).unclear], [true, false, true]);
  save(marked, 2);
  // Another page may take the mark back, so a later save of a note must not name it.
  enter(marked, { notes: 'why?' });
  assert.equal('unclear' in toSave(marked), false);
  arrive(marked, { item: action('One'), draft: { picked: [], notes: '' } }, 3);
  assert.deepEqual([marked.unclear, marked.notes], [false, 'why?']);

  const late = question({ unclear: true, picked: ['Yes'], notes: 'why?' });
  arrive(late, { item: action('One') }, 2);
  assert.deepEqual([late.unclear, late.picked], [true, ['Yes']]);
  arrive(late, { item: action('Two') }, 3);
  assert.deepEqual([late.unclear, late.picked, late.notes], [false, [], 'why?']);

  const sent = question({}, { sent: { picked: [], notes: '', unclear: true, at: '10:00' } });
  assert.deepEqual([locked(sent), sent.unclear, waiting(sent)], [true, true, false]);
  enter(sent, { unclear: false });
  assert.deepEqual([keepsSent(sent), waiting(sent)], [true, false]);
});

test('a decision made without the user never waits, and only a veto of it is an answer', () => {
  const make = (values = {}, view = {}) => {
    const answer = Object.assign(shown({ item: action('One'), ...view }), { kind: 'decision' });
    if (Object.keys(values).length) enter(answer, values);
    return [ready(answer), waiting(answer), keepsSent(answer)];
  };
  const sent = { picked: ['Veto'], notes: 'No', at: '10:00' };
  assert.deepEqual(make(), [false, false, false]);
  assert.deepEqual(make({ picked: ['Veto'], notes: '' }), [true, false, false]);
  assert.deepEqual(make({ picked: [], notes: 'No' }), [false, false, false]);
  assert.deepEqual(make({}, { sent }), [false, false, false]);
  assert.deepEqual(make({ picked: [], notes: 'No' }, { sent }), [false, false, true]);
});

test('attachments merge across pushes, rewords, saves and reopened sent answers', () => {
  const shot = (n: number) => ({
    marker: `[Image #${n}]`, kind: 'image', name: `shot${n}.png`, path: `/tmp/b1-${n}-shot${n}.png`, href: `/api/file?n=${n}`,
  });
  const a1 = shot(1);
  const a2 = shot(2);

  // Attachment alone in notes counts as answered/ready and clears waiting on questions, not actions.
  const q = Object.assign(shown({ item: action('One') }), { kind: 'question' });
  q.attachments = [a1];
  enter(q, { notes: `${a1.marker} ` });
  assert.deepEqual([answered(q), ready(q), waiting(q)], [true, true, false]);
  assert.equal('attachments' in toSave(q), false);

  // An unsaved attachment survives a brief push and a reword before the server confirms the draft.
  arrive(q, { item: action('Reworded') }, 2);
  assert.deepEqual(q.attachments, [a1]);
  assert.equal(q.notes, '[Image #1] ');
  assert.deepEqual(q.picked, []);

  // Another tab's attachment merges in from the server view without dropping local ones.
  arrive(q, { item: action('Reworded'), draft: { picked: [], notes: `${a2.marker}`, attachments: [a2] } }, 3);
  assert.deepEqual(q.attachments.map((a) => a.marker), ['[Image #2]', '[Image #1]']);

  // Sent answer with attachments locks with them, keeps them when reopened, and clears them when reworded while locked.
  const sent = { picked: [], notes: '[Image #1]', attachments: [a1], at: '10:00' };
  const lockedItem = shown({ item: action('One'), sent });
  assert.deepEqual([locked(lockedItem), lockedItem.attachments], [true, [a1]]);
  enter(lockedItem, { notes: '[Image #1] more' });
  arrive(lockedItem, { item: action('One'), sent }, 2);
  assert.deepEqual([locked(lockedItem), lockedItem.attachments], [false, [a1]]);

  const rewordedLocked = shown({ item: action('One'), sent });
  arrive(rewordedLocked, { item: action('Two') }, 2);
  assert.deepEqual([locked(rewordedLocked), rewordedLocked.attachments], [false, []]);
});

test('brief answers detect conflicts against server changes, keep original base across typing, and resolve with keepMine/takeTheirs', () => {
  const answer = Object.assign(shown({ item: action('One') }), { kind: 'action' });
  enter(answer, { notes: 'mine', edit: edit('Mine msg') });
  const first = toSave(answer);
  assert.deepEqual(first.changed, ['notes', 'edit']);
  assert.deepEqual(first.base, { notes: ['', 'mine'], edit: [null, 'Mine msg'] });

  // Another device saved newer notes & edit; typing further keeps the original base so it still conflicts.
  arrive(answer, { item: action('One'), draft: { picked: ['Done'], notes: 'theirs', edit: edit('Theirs msg') } }, 2);
  assert.deepEqual(conflicts(answer), ['notes', 'edit']);
  assert.deepEqual(answer.picked, ['Done']);
  assert.equal(newerAnswer(answer), 'theirs · Theirs msg');

  enter(answer, { notes: 'mine more' });
  assert.deepEqual(conflicts(answer), ['notes', 'edit']);
  assert.deepEqual(toSave(answer).base.notes, ['', 'mine', 'mine more']);

  // Keep mine rebases onto server's current known values.
  keepMine(answer);
  assert.deepEqual(conflicts(answer), []);
  assert.deepEqual(toSave(answer).base, { notes: ['theirs', 'mine more'], edit: ['Theirs msg', 'Mine msg'] });

  // Take theirs adopts server's values for conflicting fields while keeping non-conflicting unsaved fields.
  const other = Object.assign(shown({ item: action('One') }), { kind: 'question' });
  enter(other, { picked: ['Yes'], notes: 'mine' });
  arrive(other, { item: action('One'), draft: { picked: [], notes: 'theirs', unclear: true } }, 2);
  assert.deepEqual(conflicts(other), ['notes']);
  assert.equal(other.unclear, true);
  takeTheirs(other);
  assert.deepEqual(conflicts(other), []);
  assert.equal(other.notes, 'theirs');
  assert.deepEqual(other.picked, ['Yes']);
  assert.deepEqual(changedInput(other), ['picked']);
});

test('a brief conflict against a submitted answer re-locks cleanly on takeTheirs', () => {
  const answer = Object.assign(shown({ item: action('One') }), { kind: 'question' });
  enter(answer, { notes: 'mine' });
  const sent = { picked: ['Yes'], notes: 'submitted', at: '10:05' };
  arrive(answer, { item: action('One'), sent }, 2);
  assert.equal(locked(answer), false);
  assert.deepEqual(conflicts(answer), ['notes']);
  assert.equal(newerAnswer(answer), 'submitted');
  takeTheirs(answer);
  assert.equal(locked(answer), true);
  assert.equal(answer.notes, 'submitted');
  assert.deepEqual(answer.picked, ['Yes']);
  assert.deepEqual(changedInput(answer), []);
});

test('clearing a reopened sent answer field by field updates known for all fields and avoids false single-tab conflicts', () => {
  const sent = { picked: ['Yes'], notes: 'orig', at: '10:00' };
  const answer = Object.assign(shown({ item: action('One'), sent }), { kind: 'question' });
  enter(answer, { picked: ['Yes'], notes: 'orig', edit: null, unclear: false });
  save(answer, 2);
  enter(answer, { picked: [] });
  save(answer, 3);
  enter(answer, { notes: '' });
  save(answer, 4);

  assert.equal(answer.hasServerDraft, false);
  assert.deepEqual(answer.known.picked, ['Yes']);
  assert.equal(answer.known.notes, 'orig');

  enter(answer, { picked: ['No'] });
  const next = toSave(answer);
  assert.deepEqual(conflicts(answer), []);
  assert.deepEqual(next.base.picked, [['Yes'], ['No']]);
  assert.deepEqual(next.base.notes, ['orig', '']);

  // In-flight edit on another field while an empty-draft save confirms must not false-conflict either.
  const inflight = Object.assign(shown({ item: action('One'), sent }), { kind: 'question' });
  enter(inflight, { picked: ['Yes'], notes: 'orig', edit: null, unclear: false });
  save(inflight, 2);
  enter(inflight, { picked: [] });
  save(inflight, 3);
  enter(inflight, { notes: '' });
  const clearingNotes = toSave(inflight);
  enter(inflight, { picked: ['No'] });
  confirmSaved(inflight, clearingNotes, 4);
  assert.deepEqual(conflicts(inflight), []);
  assert.deepEqual(inflight.known.picked, ['Yes']);
  assert.deepEqual(toSave(inflight).base.picked, [[], ['Yes'], ['No']]);

  // Undoing a sent edit before clearing remaining fields updates answer.sent so known.edit stays null.
  const withEdit = Object.assign(shown({ item: action('One'), sent: { picked: ['Done'], notes: '', edit: edit('Mine'), at: '10:00' } }), { kind: 'action' });
  enter(withEdit, { picked: ['Done'], notes: '', edit: edit('Mine') });
  save(withEdit, 2);
  enter(withEdit, { edit: null });
  save(withEdit, 3);
  enter(withEdit, { picked: [] });
  save(withEdit, 4);
  assert.equal(withEdit.known.edit, null);
  assert.deepEqual(withEdit.known.picked, ['Done']);
});

test('the sent answer that shows again after a blank save is no newer answer, and what another page did still is', () => {
  const item = action('One');
  const sent = { picked: ['Yes'], notes: '', at: '10:00' };
  const drafted = (draft: object) => Object.assign(shown({ item, draft, sent }), { kind: 'question' });
  const cleared = () => {
    const answer = drafted({ picked: ['No'], notes: '' });
    enter(answer, { picked: [] });
    toSave(answer);
    return answer;
  };

  const waits = cleared();
  arrive(waits, { item, sent }, 2);
  assert.deepEqual([conflicts(waits), waits.picked, locked(waits)], [[], [], false]);

  const pickedAgain = cleared();
  enter(pickedAgain, { picked: ['Maybe'] });
  arrive(pickedAgain, { item, sent }, 2);
  assert.deepEqual([conflicts(pickedAgain), pickedAgain.picked], [[], ['Maybe']]);

  const savedAgain = cleared();
  enter(savedAgain, { picked: ['Maybe'] });
  toSave(savedAgain);
  arrive(savedAgain, { item, sent }, 2);
  assert.deepEqual(conflicts(savedAgain), []);
  confirmSaved(savedAgain, toSave(savedAgain), 3);
  assert.equal(savedAgain.hasServerDraft, true);

  const note = drafted({ picked: [], notes: 'mine' });
  enter(note, { notes: ' ' });
  toSave(note);
  arrive(note, { item, sent: { ...sent, notes: 'sent' } }, 2);
  assert.deepEqual(conflicts(note), []);

  const otherDraft = cleared();
  arrive(otherDraft, { item, draft: { picked: ['Maybe'], notes: '' }, sent }, 2);
  assert.deepEqual(conflicts(otherDraft), ['picked']);

  const otherSent = cleared();
  for (const asked of [2, 3]) {
    arrive(otherSent, { item, sent: { ...sent, picked: ['Maybe'], at: '10:05' } }, asked);
    assert.deepEqual(conflicts(otherSent), ['picked']);
  }

  // This page never saved a blank answer, so another page took the draft back.
  const otherCleared = drafted({ picked: ['No'], notes: '' });
  enter(otherCleared, { picked: ['Maybe'] });
  toSave(otherCleared);
  arrive(otherCleared, { item, sent }, 2);
  assert.deepEqual(conflicts(otherCleared), ['picked']);

  const reason = Object.assign(drafted({ picked: ['Veto'], notes: 'first' }), { kind: 'decision' });
  enter(reason, { picked: [], notes: 'second' });
  toSave(reason);
  arrive(reason, { item, sent: { ...sent, picked: ['Veto'], notes: 'sent' } }, 2);
  assert.deepEqual(conflicts(reason), ['notes']);
});

test('another page that clears the draft is a conflict unless this page tried to save a blank answer', () => {
  const item = action('One');
  const sent = { picked: ['Yes'], notes: '', at: '10:00' };
  const reopened = (draft: object) => Object.assign(shown({ item, draft, sent }), { kind: 'question' });

  const untouchedNote = reopened({ picked: ['No'], notes: 'kept' });
  enter(untouchedNote, { picked: [] });
  toSave(untouchedNote);
  arrive(untouchedNote, { item, sent }, 2);
  assert.deepEqual(conflicts(untouchedNote), ['picked']);

  // Each field was blank at some time, but never both at once.
  const inTurn = reopened({ picked: [], notes: 'first' });
  enter(inTurn, { picked: ['Maybe'], notes: '' });
  toSave(inTurn);
  arrive(inTurn, { item, sent }, 2);
  assert.deepEqual(conflicts(inTurn), ['picked']);

  // The blank save was refused or replaced, and what came after it is of another page.
  const blankTried = () => {
    const answer = reopened({ picked: ['No'], notes: '' });
    enter(answer, { picked: [] });
    toSave(answer);
    return answer;
  };
  const saved = blankTried();
  save(saved, 2);
  arrive(saved, { item, draft: { picked: ['No'], notes: '' }, sent }, 3);
  enter(saved, { picked: ['Maybe'] });
  arrive(saved, { item, sent }, 4);
  assert.deepEqual(conflicts(saved), ['picked']);

  const tookTheirs = blankTried();
  arrive(tookTheirs, { item, draft: { picked: ['Maybe'], notes: '' }, sent }, 2);
  takeTheirs(tookTheirs);
  enter(tookTheirs, { picked: ['No'] });
  arrive(tookTheirs, { item, sent }, 3);
  assert.deepEqual(conflicts(tookTheirs), ['picked']);

  const later = { ...sent, picked: [], notes: 'later', at: '10:05' };
  const sentSince = blankTried();
  arrive(sentSince, { item, sent: later }, 2);
  arrive(sentSince, { item, draft: { picked: ['No'], notes: '' }, sent: later }, 3);
  enter(sentSince, { notes: 'mine' });
  arrive(sentSince, { item, sent: later }, 4);
  assert.deepEqual(conflicts(sentSince), ['notes']);
});

test('the reply to a blank save tells that no draft is left, also when a push showed the sent answer before it', () => {
  const item = action('One');
  const held = (sent: { picked: string[]; notes: string; at: string; edit?: object }, draft: object, cleared: object) => {
    const answer = Object.assign(shown({ item, draft, sent }), { kind: 'action' });
    enter(answer, cleared);
    const body = toSave(answer);
    return { answer, body };
  };
  const sent = { picked: ['Done'], notes: 'old', at: '10:00' };

  const note = held(sent, { picked: [], notes: 'new' }, { notes: '' });
  arrive(note.answer, { item, sent }, 2);
  confirmSaved(note.answer, note.body, 3);
  assert.equal(note.answer.hasServerDraft, false);
  arrive(note.answer, { item, sent }, 4);
  assert.equal(locked(note.answer), true);

  const message = held({ ...sent, edit: edit('Mine') }, { picked: [], notes: '', edit: edit('Other') }, { edit: null });
  arrive(message.answer, { item, sent, undone: 'Mine' }, 2);
  confirmSaved(message.answer, message.body, 3);
  assert.equal(message.answer.hasServerDraft, false);

  const otherNote = held(sent, { picked: [], notes: 'new' }, { notes: '' });
  arrive(otherNote.answer, { item, draft: { picked: ['Done'], notes: '' }, sent }, 2);
  confirmSaved(otherNote.answer, otherNote.body, 3);
  assert.equal(otherNote.answer.hasServerDraft, true);

  for (const values of [{ notes: 'later' }, { edit: edit('Later') }, { unclear: true }]) {
    const after = held(sent, { picked: [], notes: 'new' }, { notes: '' });
    arrive(after.answer, { item, sent }, 2);
    enter(after.answer, values);
    confirmSaved(after.answer, toSave(after.answer), 3);
    assert.equal(after.answer.hasServerDraft, true, Object.keys(values)[0]);
  }

  // The server takes the edit of the sent answer into a draft when the save does not name it.
  const kept =shown({ item, sent: { ...sent, edit: edit('Mine') } });
  enter(kept, { picked: [], notes: '' });
  save(kept, 2);
  assert.equal(kept.hasServerDraft, true);
});

test('a newer submission from another device is adopted instead of overwritten by stale reopened fields on reconnect', () => {
  const sent1 = { picked: ['Yes'], notes: 'orig', at: '10:00' };
  const sent2 = { picked: ['No'], notes: 'orig', at: '10:05' };
  const answer = Object.assign(shown({ item: action('One'), sent: sent1 }), { kind: 'question' });
  enter(answer, { picked: ['Yes'], notes: 'orig', edit: null, unclear: false });
  save(answer, 2);
  enter(answer, { picked: [] });
  save(answer, 3);
  // Offline edit to notes only; picked was saved as [] earlier.
  enter(answer, { notes: 'offline note' });
  toSave(answer);

  // Another device picked 'No' and submitted (new sent.at, draft deleted).
  arrive(answer, { item: action('One'), sent: sent2 }, 4);
  assert.deepEqual(answer.picked, ['No']);
  assert.equal(answer.notes, 'offline note');
  assert.deepEqual(conflicts(answer), []);
  const retry = toSave(answer);
  assert.deepEqual(retry.changed, ['notes']);
  assert.equal('picked' in retry.base, false);

  // If the local cleared pick was unsaved (offline), the newer submission triggers a real conflict on picked.
  const unsavedClear = Object.assign(shown({ item: action('One'), sent: sent1 }), { kind: 'question' });
  enter(unsavedClear, { picked: ['Yes'], notes: 'orig', edit: null, unclear: false });
  save(unsavedClear, 2);
  enter(unsavedClear, { picked: [], notes: 'offline note' });
  toSave(unsavedClear);
  arrive(unsavedClear, { item: action('One'), sent: sent2 }, 3);
  assert.deepEqual(conflicts(unsavedClear), ['picked']);
  assert.equal(newerAnswer(unsavedClear), 'No');
});

test('takeTheirs after offline Change prunes unchanged fields and re-locks a submitted answer', () => {
  const sent1 = { picked: ['Yes'], notes: 'orig', at: '10:00' };
  const sent2 = { picked: ['Yes'], notes: 'theirs', at: '10:05' };
  const answer = Object.assign(shown({ item: action('One'), sent: sent1 }), { kind: 'question' });
  // Offline Change puts all fields in base, then user edits notes.
  enter(answer, { picked: ['Yes'], notes: 'orig', edit: null, unclear: false });
  enter(answer, { notes: 'mine' });
  toSave(answer);
  arrive(answer, { item: action('One'), sent: sent2 }, 2);
  assert.deepEqual(conflicts(answer), ['notes']);

  takeTheirs(answer);
  assert.deepEqual(changedInput(answer), []);
  assert.equal(locked(answer), true);
  assert.equal(answer.mode, '10:05');
  assert.equal(answer.reopened, undefined);
  assert.equal(answer.notes, 'theirs');
  assert.deepEqual(answer.picked, ['Yes']);

  // A genuinely different local pick survives takeTheirs while equal fields are pruned.
  const withPick = Object.assign(shown({ item: action('One'), sent: sent1 }), { kind: 'question' });
  enter(withPick, { picked: ['Yes'], notes: 'orig', edit: null, unclear: false });
  enter(withPick, { picked: ['No'], notes: 'mine' });
  toSave(withPick);
  arrive(withPick, { item: action('One'), sent: sent2 }, 2);
  takeTheirs(withPick);
  assert.equal(locked(withPick), false);
  assert.deepEqual(changedInput(withPick), ['picked']);
  assert.deepEqual(withPick.picked, ['No']);
  assert.equal(withPick.notes, 'theirs');
});

test('typing over a held field bases the edit on what the user saw and raises a conflict instead of overwriting remote edits', () => {
  // Brief item notes held while focused.
  const answer = Object.assign(shown({ item: action('One'), draft: { picked: [], notes: 'abcd' } }), { kind: 'question' });
  Object.assign(answer, merge(answer, { item: action('One'), draft: { picked: [], notes: 'abcdef' } }, 2, ['notes']));
  assert.equal(answer.notes, 'abcd');
  assert.equal(answer.known.notes, 'abcdef');
  assert.deepEqual(answer.held, { notes: 'abcdef' });

  enter(answer, { notes: 'abcdx' });
  assert.deepEqual(answer.held, {});
  assert.deepEqual(answer.base.notes, ['abcd']);
  assert.deepEqual(conflicts(answer), ['notes']);
  assert.equal(newerAnswer(answer), 'abcdef');

  // Brief item message edit held while focused.
  const msg = Object.assign(shown({ item: action('One'), draft: { picked: [], notes: '', edit: edit('Mine') } }), { kind: 'action' });
  msg.editing = true;
  Object.assign(msg, merge(msg, { item: action('One'), draft: { picked: [], notes: '', edit: edit('Theirs') } }, 2, ['edit']));
  assert.equal(messageText(msg), 'Mine');
  assert.equal(msg.known.edit, 'Theirs');
  enter(msg, { edit: edit('Mine2') });
  assert.deepEqual(msg.base.edit, ['Mine']);
  assert.deepEqual(conflicts(msg), ['edit']);
  assert.equal(newerAnswer(msg), 'Theirs');

  // Grill card / Brief overall inputCard held while focused.
  const card = inputCard({ notes: 'abcd' });
  followInput(card, { notes: 'abcdef' }, 2, ['notes']);
  assert.equal(card.input.notes, 'abcd');
  assert.equal(card.known.notes, 'abcdef');
  assert.deepEqual(card.held, { notes: 'abcdef' });

  enterInput(card, { notes: 'abcdx' });
  assert.deepEqual(card.held, {});
  assert.deepEqual(card.base, { notes: ['abcd'] });
  assert.deepEqual(conflicts(card), ['notes']);
  assert.equal(newerAnswer(card), 'abcdef');
});

test('merge does not hold or unlock a locked submitted answer even when its readOnly field is in busy', () => {
  const sent1 = { picked: ['Yes'], notes: 'first', at: '10:00' };
  const sent2 = { picked: ['Yes'], notes: 'second', at: '10:05' };
  const answer = Object.assign(shown({ item: action('One'), sent: sent1 }), { kind: 'question' });
  assert.equal(locked(answer), true);

  Object.assign(answer, merge(answer, { item: action('One'), sent: sent2 }, 2, ['notes']));
  assert.equal(locked(answer), true);
  assert.equal(answer.mode, '10:05');
  assert.equal(answer.notes, 'second');
  assert.deepEqual(answer.held, {});
  releaseAnswer(answer);
  assert.equal(locked(answer), true);
});

/** A sent answer that the user opened with Change and cleared, as the server then has it. */
function clearedAnswer(sent: { picked: string[]; notes: string; at: string }) {
  const answer = Object.assign(shown({ item: action('One'), sent }), { kind: 'question' });
  enter(answer, { picked: sent.picked, notes: sent.notes, edit: null, unclear: false });
  save(answer, 2);
  enter(answer, { picked: [], notes: '' });
  save(answer, 3);
  return answer;
}

test('a cleared answer stays open while the user is in it, takes what he types next, and closes once he has left', () => {
  const sent = { picked: ['Yes'], notes: 'old', at: '10:00' };
  const view = { item: action('One'), sent };
  const answer = clearedAnswer(sent);
  for (const asked of [4, 5]) {
    Object.assign(answer, merge(answer, view, asked, ['notes'], true));
    assert.equal(locked(answer), false);
    assert.deepEqual([answer.picked, answer.notes, answer.held], [[], '', {}]);
    assert.equal(keepsSent(answer), true);
    assert.equal(unsaved(answer), false);
  }

  const typing = structuredClone(answer);
  enter(typing, { notes: 'x' });
  assert.deepEqual(conflicts(typing), []);
  const { picked, notes, changed, base } = toSave(typing);
  assert.deepEqual({ picked, notes, changed }, { picked: [], notes: 'x', changed: ['notes', 'picked'] });
  assert.deepEqual([base.notes[0], base.picked[0]], ['old', ['Yes']]);

  arrive(answer, view, 6);
  assert.deepEqual([locked(answer), answer.picked, answer.notes], [true, ['Yes'], 'old']);
});

test('an answer that another device sends does not close the one the user has open, and is not to be sent again', () => {
  const answer = clearedAnswer({ picked: ['Yes'], notes: '', at: '10:00' });
  const newer = { item: action('One'), sent: { picked: ['No'], notes: '', at: '10:05' } };
  Object.assign(answer, merge(answer, newer, 4, ['notes'], true));
  assert.deepEqual([locked(answer), answer.picked, answer.reopened], [false, ['No'], '10:05']);
  assert.equal(ready(answer), false);

  enter(answer, { notes: 'because' });
  assert.equal(ready(answer), true);
  assert.deepEqual(conflicts(answer), []);
  const { picked, notes, changed } = toSave(answer);
  assert.deepEqual({ picked, notes, changed }, { picked: ['No'], notes: 'because', changed: ['notes'] });
});

test('a draft that another device clears does not stay as if it were saved, and its text waits until the user leaves', () => {
  const sent = { picked: ['Yes'], notes: 'old', at: '10:00' };
  const answer = Object.assign(shown({ item: action('One'), sent }), { kind: 'question' });
  enter(answer, { picked: [], notes: 'mine' });
  save(answer, 2);
  Object.assign(answer, merge(answer, { item: action('One'), sent }, 3, ['notes'], true));
  assert.deepEqual([locked(answer), answer.notes, answer.held], [false, 'mine', { notes: 'old' }]);
  releaseAnswer(answer);
  assert.deepEqual([locked(answer), answer.picked, answer.notes], [true, ['Yes'], 'old']);
});

test('an answer that another device clears stays whole while the user is in one of its texts, and is saved as he sees it', () => {
  const item = action('One');
  const sent = { picked: ['Yes'], notes: 'old', edit: edit('Sent'), at: '10:00' };
  const texts = { notes: { notes: 'mine yet' }, edit: { edit: edit('Mine yet') } };
  const shot = { marker: '[Image #1]', kind: 'image', name: 'a.png', path: '/tmp/a.png', href: '/api/file?n=1' };
  for (const [busy, typed] of Object.entries(texts)) {
    const answer = Object.assign(shown({ item, sent }), { kind: 'action' });
    enter(answer, { picked: [], notes: 'mine', edit: edit('Mine'), unclear: true });
    save(answer, 2);
    answer.attachments = [shot];
    for (const asked of [3, 4]) {
      Object.assign(answer, merge(answer, { item, sent }, asked, [busy], true));
      assert.deepEqual([answer.picked, answer.notes, answer.edit?.text, answer.unclear], [[], 'mine', 'Mine', true], busy);
      assert.deepEqual(answer.attachments, [shot], busy);
    }
    assert.equal(ready(answer), false);

    const left = structuredClone(answer);
    releaseAnswer(left);
    assert.deepEqual([locked(left), left.picked, left.notes, left.edit?.text, left.unclear], [true, ['Yes'], 'old', 'Sent', false], busy);

    enter(answer, typed);
    assert.deepEqual(conflicts(answer), [busy]);
    keepMine(answer);
    const { picked, notes, edit: message, unclear, changed } = toSave(answer);
    assert.deepEqual(
      { picked, notes, message: message?.text, unclear, changed: changed.toSorted() },
      { picked: [], notes: 'mine', message: 'Mine', unclear: true, ...(busy === 'notes' ? { notes: 'mine yet' } : { message: 'Mine yet' }), changed: ['edit', 'notes', 'picked', 'unclear'] },
      busy,
    );
  }
});

const update = (comment: string): any => ({ id: 'update', question: 'Post it?', draft: { ticket: 'SHOP-88', comment, from: 'In Progress', to: 'Done' } });

test('a sent approval that he clears is not taken for the saved answer', () => {
  const answer = shown({ item: update('One'), sent: { picked: ['Post only'], notes: '', at: '10:00' } });
  enter(answer, { picked: ['Post only'], notes: '', edit: null, unclear: false });
  save(answer, 2);
  enter(answer, { picked: [] });
  save(answer, 3);
  assert.deepEqual([answer.known.picked, answer.hasServerDraft, keepsSent(answer), unsaved(answer)], [[], true, false, false]);
});

test('an unsaved edit is no conflict when the agent takes over the text saved before it', () => {
  const answer = shown({ item: update('One') });
  enter(answer, { edit: edit('Two') });
  save(answer, 2);
  enter(answer, { edit: edit('Two!') });
  arrive(answer, { item: update('Two') }, 3);
  assert.deepEqual([conflicts(answer), messageText(answer)], [[], 'Two!']);
});
