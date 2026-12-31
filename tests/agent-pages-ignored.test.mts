import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { briefWarnings } from '../agent-pages/ea/brief.mts';
import { roundWarnings } from '../agent-pages/grill/server.mts';
import { png } from './picture-files.mts';

const scratch = mkdtempSync(join(tmpdir(), 'agent-pages-ignored-'));
after(() => rmSync(scratch, { recursive: true, force: true }));
const file = (name: string, content: string | Buffer) => {
  writeFileSync(join(scratch, name), content);
  return join(scratch, name);
};

const options = [{ label: 'Yes', recommended: true }, { label: 'No' }];
const question = (extra: object = {}) => ({ id: 'gate', question: 'Go?', options, ...extra });
const workstream = (extra: object = {}) => ({ id: 'api', name: 'API', status: 'on-track', headline: 'Runs.', ...extra });
const brief = (...workstreams: object[]) => ({ title: 'Brief', summary: 'Well.', workstreams });
const inRound = (...context: object[]) => roundWarnings({ questions: [question({ context })] });

test('a field that is empty or left by the server gives no warning', () => {
  const empty = { old: '', older: null, list: [], map: {} };
  assert.deepEqual(briefWarnings({
    ...brief(workstream({
      ...empty, nextStep: null, images: [], tickets: [], settled: [], progress: {},
      questions: [question({ ...empty, header: ' ', panel: [] })],
    })),
    ...empty,
    pushedAt: '2026-01-02T03:04:05Z',
  }), []);
  assert.deepEqual(roundWarnings({ ...empty, questions: [question({ ...empty, header: null, context: [], panel: [] })] }), []);
});

test('pushedAt is left out only where the server writes it', () => {
  assert.deepEqual(briefWarnings(brief(workstream({ pushedAt: 'now' }))), ['workstream "api": pushedAt is no field here, so the page ignores it']);
});

test('a mistake that is made many times is one warning, and many mistakes end in a count', () => {
  const tasks = Array.from({ length: 30 }, (_, i) => ({ id: `t${i}`, text: 'Work', state: 'todo', waitOn: 'Sam' }));
  assert.deepEqual(briefWarnings(brief(workstream({ tasks, progress: { doing: ['x'] } }))), [
    'workstream "api": tasks[0] ("t0").waitOn is no field here, so the page ignores it (the same in 29 more places)',
    'workstream "api": progress.doing is no field here, so the page ignores it',
  ]);
  const unknown = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`x${i}`, 1]));
  const many = roundWarnings({ questions: [question(unknown)] });
  assert.equal(many.length, 11);
  assert.match(many[9], /\.x9 is no field/);
  assert.equal(many[10], 'and 2 more like these, in "gate"');
});

test('the same field at another kind of place is a warning of its own', () => {
  const tasks = [{ id: 'ship', text: 'Work', state: 'todo', title: 'Ship' }];
  assert.deepEqual(briefWarnings(brief(workstream({ title: 'Api', tasks }), workstream({ id: 'web', title: 'Web' }))), [
    'workstream "api": title is no field here, so the page ignores it (the same in 1 more place, also in "web")',
    'workstream "api": tasks[0] ("ship").title is no field here, so the page ignores it',
  ]);
});

test('a warning about several questions names each of them', () => {
  const wrong = { multiselect: true };
  const twice = { options: options.map((option) => ({ ...option, note: 'x' })) };
  assert.deepEqual(roundWarnings({
    questions: [question({ ...wrong, ...twice }), question({ id: 'b', ...wrong }), question({ id: 'c' }), question({ id: 'd', ...wrong })],
  }), [
    'questions[0] ("gate").options[0].note is no field here, so the page ignores it (the same in 1 more place)',
    'questions[0] ("gate").multiselect is no field here, so the page ignores it (the same in 2 more places, also in "b", "d")',
  ]);
  const unknown = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`x${i}`, 1]));
  assert.equal(roundWarnings({ questions: [question(unknown), question({ id: 'b', y: 1 }), question({ id: 'c', z: 1 })] }).at(-1),
    'and 2 more like these, in "b", "c"');
});

test('a missing file is told after any number of other mistakes', () => {
  const unknown = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`x${i}`, 1]));
  const three = file('hides.ts', 'a\nb\nc\n');
  const short = Array.from({ length: 12 }, (_, i) => ({ path: three, lines: '1', highlight: '2', [`y${i}`]: 1 }));
  const context = [...short, { path: join(scratch, 'gone.ts') }];
  for (const warnings of [roundWarnings({ questions: [question({ ...unknown, context })] }), briefWarnings(brief(workstream({ questions: [question({ ...unknown, context })] })))]) {
    assert.equal(warnings.length, 13);
    assert.match(warnings[12], /context\[12\] shows no lines: ENOENT/);
  }
});

test('an excerpt is told when its file cannot be read or ends before its lines', () => {
  const three = file('three.ts', 'a\nb\nc\n');
  assert.deepEqual(inRound({ path: three }, { path: three, lines: '3' }, { path: three, lines: '1-3', highlight: '2,3' }, { label: 'x', code: 'y' }), []);
  assert.deepEqual(inRound({ path: file('open-end.ts', 'a\nb'), lines: '2' }), []);
  assert.deepEqual(inRound({ path: three, lines: '4-5' }, { path: three, lines: '1-2', highlight: '1,9' }), [
    `questions[0] ("gate").context[0].lines starts past the end of ${three}, which has 3 lines`,
    `questions[0] ("gate").context[1].highlight goes past the end of ${three}, which has 3 lines`,
  ]);
  assert.deepEqual(inRound({ path: scratch }).map((line) => line.split(':')[0]), ['questions[0] ("gate").context[0] shows no lines']);
  assert.deepEqual(inRound({ path: three, line: '2', label: 'Three' }), [
    'questions[0] ("gate").context[0].line is no field here, so the page ignores it',
    'questions[0] ("gate").context[0].label is no field here, so the page ignores it',
  ]);
});

test('lines that only end past the file give no warning, and lines and highlight past it are both told', () => {
  const forty = file('forty.ts', 'line\n'.repeat(40));
  assert.deepEqual(inRound({ path: forty, lines: '1-60' }, { path: forty, lines: '40-60', highlight: '40-41' }), []);
  assert.deepEqual(inRound({ path: forty, lines: '50-60', highlight: '55' }, { path: forty, lines: '50-60', highlight: '12' }), [
    `questions[0] ("gate").context[0].lines starts past the end of ${forty}, which has 40 lines (the same in 1 more place)`,
    `questions[0] ("gate").context[0].highlight goes past the end of ${forty}, which has 40 lines`,
  ]);
});

test('a highlight that marks no line on the page is told', () => {
  const long = file('long.ts', 'line\n'.repeat(200));
  assert.deepEqual(inRound({ path: long, highlight: '60' }, { path: long, lines: '90-110', highlight: '100' }, { path: long, highlight: '55-70' }), []);
  assert.deepEqual(inRound({ path: long, highlight: '100' }, { path: long, lines: '90-110', highlight: '12,100' }), [
    `questions[0] ("gate").context[0].highlight has lines that are not shown: the page shows 1-60 of ${long}`,
    `questions[0] ("gate").context[1].highlight has lines that are not shown: the page shows 90-110 of ${long}`,
  ]);
});

test('the examples in the skills give no warning', () => {
  for (const name of ['session.ts', 'file.ts', 'path.md', 'handoff.md']) file(name, 'line\n'.repeat(40));
  for (const name of ['notice.png', 'after.png']) file(name, png(4, 3, 200));
  const read = (path: string) =>
    readFileSync(join(import.meta.dirname, '..', 'skills/personal', path), 'utf8')
      .replaceAll('/abs/path/', `${scratch}/`).replaceAll('/abs/path.md', join(scratch, 'path.md'))
      .replace('high|medium|low', 'high');
  const blocks = (text: string) => [...text.matchAll(/```json\n(.*?)```/gs)].map(([, json]) => JSON.parse(json) as Record<string, unknown>);
  const inline = (text: string, holds: string) =>
    [...text.matchAll(/`(\[?\{ ".*?\]?)`/g)].map(([, json]) => json).filter((json) => json.includes(holds)).map((json) => JSON.parse(json));

  const [round] = blocks(read('grill-page/SKILL.md'));
  assert.deepEqual(roundWarnings(round), []);

  const fields = read('grill-page/references/questions-and-gates.md');
  const context = ['"path"', '"code"', '"diff"', '"image"'].flatMap((kind) => inline(fields, `${kind}:`));
  const panel = inline(fields, '"evidence":');
  assert.deepEqual([context.length, panel.length], [4, 1]);
  const full = question({ header: 'Gate', multiSelect: true, escalated: true, context, panel });
  assert.deepEqual(roundWarnings({ questions: [full] }), []);

  const schema = read('ea-page/references/schema.md');
  const example = blocks(schema).find((block) => 'summary' in block);
  assert.ok(example);
  assert.deepEqual(briefWarnings(example), []);
  const [draft, ...drafts] = inline(schema, '"comment": "');
  const [images, ...others] = inline(schema, '"image":');
  assert.deepEqual([drafts.length, others.length], [0, 0]);
  assert.deepEqual(briefWarnings(brief(workstream({
    status: 'done',
    images,
    handoff: join(scratch, 'handoff.md'),
    questions: [full, { id: 'post', question: 'Post it?', draft }],
  }))), []);
});
