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
  assert.equal(many[10], 'and 2 more like these');
});

test('an excerpt is told when its file cannot be read or ends before its lines', () => {
  const three = file('three.ts', 'a\nb\nc\n');
  assert.deepEqual(inRound({ path: three }, { path: three, lines: '3' }, { path: three, lines: '1-3', highlight: '2,3' }, { label: 'x', code: 'y' }), []);
  assert.deepEqual(inRound({ path: file('open-end.ts', 'a\nb'), lines: '2' }), []);
  assert.deepEqual(inRound({ path: three, lines: '3-4' }, { path: three, lines: '1-2', highlight: '1,9' }), [
    `questions[0] ("gate").context[0].lines goes past the end of ${three}, which has 3 lines`,
    `questions[0] ("gate").context[1].highlight goes past the end of ${three}, which has 3 lines`,
  ]);
  assert.deepEqual(inRound({ path: scratch }).map((line) => line.split(':')[0]), ['questions[0] ("gate").context[0] shows no lines']);
  assert.deepEqual(inRound({ path: three, line: '2', label: 'Three' }), [
    'questions[0] ("gate").context[0].line is no field here, so the page ignores it',
    'questions[0] ("gate").context[0].label is no field here, so the page ignores it',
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
