import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';

const cli = join(import.meta.dirname, '..', 'grill-page', 'cli.mts');
const scratch = mkdtempSync(join(tmpdir(), 'grill-page-test-'));
const env = { ...process.env, GRILL_PAGE_HOME: join(scratch, 'home') };

let server: ChildProcess;
let base: string;
let origin: string;
let events: AbortController;

type Run = { code: number; stdout: string; stderr: string };

function run(...args: string[]): Promise<Run> {
  return new Promise((resolve) => {
    execFile(process.execPath, [cli, ...args], { env }, (err, stdout, stderr) => {
      const code = err ? (typeof err.code === 'number' ? err.code : 1) : 0;
      resolve({ code, stdout, stderr });
    });
  });
}

function roundFile(name: string, questions: unknown[]): string {
  const path = join(scratch, name);
  writeFileSync(path, JSON.stringify({ title: name, questions }));
  return path;
}

function writeRound(name: string, round: Record<string, unknown>): string {
  const path = join(scratch, name);
  writeFileSync(path, JSON.stringify(round));
  return path;
}

const question = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  header: id,
  question: `Question ${id}?`,
  options: [
    { label: 'Yes', description: 'do it', recommended: true },
    { label: 'No', description: "don't" },
  ],
  ...extra,
});

async function call(path: string, body?: unknown, headers: Record<string, string> = {}) {
  return await fetch(base + path, body === undefined ? undefined : {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin, ...headers },
    body: JSON.stringify(body),
  });
}

before(async () => {
  server = spawn(process.execPath, [cli, 'serve'], { env, stdio: 'ignore' });
  const infoPath = join(env.GRILL_PAGE_HOME, 'server.json');
  for (let i = 0; i < 100 && !existsSync(infoPath); i++) {
    await new Promise((r) => setTimeout(r, 50));
  }
  const info = JSON.parse(readFileSync(infoPath, 'utf8'));
  origin = `http://127.0.0.1:${info.port}`;
  base = `${origin}/${info.token}/`;
  // An open event stream stands in for a browser tab, so `round` never opens a real one.
  events = new AbortController();
  const res = await fetch(base + 'events', { signal: events.signal });
  res.body?.getReader().read();
});

after(() => {
  events.abort();
  server.kill();
  rmSync(scratch, { recursive: true, force: true });
});

test('a round with one option is rejected', async () => {
  const file = roundFile('bad.json', [{ ...question('x'), options: [{ label: 'Only' }] }]);
  const result = await run('round', join(scratch, 'bad-session'), file);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /2 to 4 options/);
});

test('a draft survives new questions, and wait prints the submitted answers', async () => {
  const dir = join(scratch, 'session');
  const first = await run('round', dir, roundFile('r1.json', [question('a'), question('b')]), '--topic', 'demo');
  assert.equal(first.code, 0, first.stderr);
  assert.match(first.stdout, /^Round 1: /);
  assert.match(first.stdout, /already open/);

  const pending = await run('wait', dir, '--timeout', '0.3');
  assert.equal(pending.code, 2);

  const sessions = await (await call('api/sessions')).json();
  const session = sessions.find((s: { topic: string }) => s.topic === 'demo').id;

  const attach = await fetch(`${base}api/attach?session=${session}&round=1&id=a&name=shot.png`, {
    method: 'POST',
    headers: { 'content-type': 'image/png', origin },
    body: new Uint8Array([137, 80, 78, 71]),
  });
  assert.equal(attach.status, 200);
  const attachment = await attach.json();
  assert.equal(attachment.marker, '[Image #1]');

  const draft = await call('api/draft', {
    session, round: 1, id: 'a', selected: ['No'], notes: `half typed ${attachment.marker}`,
  });
  assert.equal(draft.status, 200);

  const added = await run('round', dir, roundFile('r1b.json', [question('c')]));
  assert.equal(added.code, 0, added.stderr);
  assert.match(added.stdout, /^Added to round 1: /);

  const view = await (await call(`api/session?id=${session}`)).json();
  assert.equal(view.rounds.length, 1);
  assert.deepEqual(view.rounds[0].questions.map((q: { id: string }) => q.id), ['a', 'b', 'c']);
  assert.equal(view.rounds[0].questions[0].draft.notes, 'half typed [Image #1]');

  const taken = await run('round', dir, roundFile('dupe.json', [question('a')]));
  assert.equal(taken.code, 1);
  assert.match(taken.stderr, /already in round 1/);

  assert.equal((await call('api/submit', { session, round: 1 })).status, 200);
  const done = await run('wait', dir);
  assert.equal(done.code, 0, done.stderr);
  const answers = JSON.parse(done.stdout);
  assert.equal(answers.round, 1);
  const [a, b, c] = answers.answers;
  assert.deepEqual(a.selected, ['No']);
  assert.equal(a.skipped, false);
  assert.equal(a.attachments.length, 1);
  assert.deepEqual([...readFileSync(a.attachments[0].path)], [137, 80, 78, 71]);
  assert.equal(b.skipped, true);
  assert.equal(c.skipped, true);

  const late = await call('api/draft', { session, round: 1, id: 'b', selected: [], notes: 'too late' });
  assert.equal(late.status, 409);

  const second = await run('round', dir, roundFile('r2.json', [question('d')]));
  assert.match(second.stdout, /^Round 2: /);
  assert.equal((await call('api/abort', { session, round: 2 })).status, 200);
  const aborted = await run('wait', dir);
  assert.equal(aborted.code, 3);
});

test('an attachment that loses its marker is left out of the answers', async () => {
  const dir = join(scratch, 'markers');
  await run('round', dir, roundFile('m.json', [question('a')]), '--topic', 'markers');
  const sessions = await (await call('api/sessions')).json();
  const session = sessions.find((s: { topic: string }) => s.topic === 'markers').id;
  await fetch(`${base}api/attach?session=${session}&round=1&id=a&name=notes.txt`, {
    method: 'POST', headers: { 'content-type': 'text/plain', origin }, body: 'x',
  });
  await call('api/draft', { session, round: 1, id: 'a', selected: [], notes: 'never mind' });
  await call('api/submit', { session, round: 1 });
  const answers = JSON.parse((await run('wait', dir)).stdout);
  assert.deepEqual(answers.answers[0].attachments, []);
  assert.equal(answers.answers[0].notes, 'never mind');
});

test('another site cannot post to the server', async () => {
  const res = await call('api/dismiss', { session: 'x' }, { origin: 'https://evil.example' });
  assert.equal(res.status, 403);
});

test('the file route serves only session attachments', async () => {
  const sessions = await (await call('api/sessions')).json();
  const res = await call(`api/file?session=${sessions[0].id}&path=${encodeURIComponent('/etc/hosts')}`);
  assert.equal(res.status, 404);
});

test('requests without the token get nothing', async () => {
  const res = await fetch(`${origin}/api/sessions`);
  assert.equal(res.status, 404);
});

test('vetoes of settled decisions come back with the answers', async () => {
  const dir = join(scratch, 'fleet');
  const escalated = question('scope', {
    escalated: true,
    panel: [
      { name: 'panel-opus', answer: 'Yes', confidence: 'high', reason: 'cheap', evidence: ['src/a.ts:12'] },
      { name: 'panel-sol', answer: 'No', confidence: 'low' },
    ],
  });
  const pushed = await run('round', dir, writeRound('f1.json', {
    questions: [escalated],
    settled: [
      { id: 'S1', decision: 'Keep the cache', reason: 'both peers agree' },
      { id: 'S2', decision: 'Drop the retry', reason: 'never fires' },
    ],
  }), '--topic', 'fleet');
  assert.equal(pushed.code, 0, pushed.stderr);

  const late = await run('round', dir, writeRound('f1b.json', {
    settled: [{ id: 'S3', decision: 'Rename the flag' }],
  }));
  assert.equal(late.code, 0, late.stderr);
  assert.match(late.stdout, /^Added to round 1: /);

  const sessions = await (await call('api/sessions')).json();
  const session = sessions.find((s: { topic: string }) => s.topic === 'fleet').id;
  const view = await (await call(`api/session?id=${session}`)).json();
  assert.deepEqual(view.rounds[0].settled.map((s: { id: string }) => s.id), ['S1', 'S2', 'S3']);
  assert.equal(view.rounds[0].questions[0].panel[1].confidence, 'low');

  const veto = await call('api/veto', { session, round: 1, id: 'S2', vetoed: true, reason: 'it fires on 503s' });
  assert.equal(veto.status, 200);
  await call('api/submit', { session, round: 1 });

  const answers = JSON.parse((await run('wait', dir)).stdout);
  assert.deepEqual(answers.vetoes, [{ id: 'S2', decision: 'Drop the retry', reason: 'it fires on 503s' }]);
  assert.equal(answers.answers[0].escalated, true);
  assert.equal(answers.answers[0].skipped, true);
});

test('settled decisions alone cannot start a round', async () => {
  const result = await run('round', join(scratch, 'settled-only'), writeRound('s.json', {
    settled: [{ id: 'S1', decision: 'Keep it' }],
  }));
  assert.equal(result.code, 1);
  assert.match(result.stderr, /can only join an open round/);
});

test('a panel answer with an unknown confidence is rejected', async () => {
  const result = await run('round', join(scratch, 'bad-panel'), roundFile('p.json', [
    question('x', { panel: [{ name: 'panel-opus', answer: 'Yes', confidence: 'sure' }] }),
  ]));
  assert.equal(result.code, 1);
  assert.match(result.stderr, /confidence must be high, medium or low/);
});
