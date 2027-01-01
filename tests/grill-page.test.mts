import { execFile, execFileSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { claimRound } from '../agent-pages/grill/server.mts';
import { guard } from './page-harness.mts';
import { MP4, wav } from './media-files.mts';
import { png } from './picture-files.mts';
import { addWorktree, makeRepo } from './scratch-repo.mts';

const cli = join(import.meta.dirname, '..', 'agent-pages', 'grill', 'cli.mts');
const scratch = mkdtempSync(join(tmpdir(), 'grill-page-test-'));
symlinkSync('/usr/bin/false', join(scratch, 'hc'));
symlinkSync('/usr/bin/false', join(scratch, 'open'));
const env = {
  ...process.env,
  PATH: `${scratch}:${process.env.PATH}`,
  AGENT_PAGES_HOME: join(scratch, 'home'),
  AGENT_PAGES_HOST: '127.0.0.1',
  AGENT_PAGES_URL: '',
  AGENT_PAGES_PORT: '0',
};

let server: ReturnType<typeof guard>;
let base: string;
let origin: string;
let events: AbortController;

type Run = { code: number; stdout: string; stderr: string };

function run(...args: string[]): Promise<Run> {
  return runWith({}, ...args);
}

function runWith(extra: Record<string, string>, ...args: string[]): Promise<Run> {
  return exec({ env: { ...env, ...extra } }, args);
}

/** Runs the command as an agent whose working directory is `cwd`. */
function runIn(cwd: string, ...args: string[]): Promise<Run> {
  return exec({ env, cwd }, args);
}

function exec(options: { env: NodeJS.ProcessEnv; cwd?: string }, args: string[]): Promise<Run> {
  return new Promise((resolve) => {
    execFile(process.execPath, [cli, ...args], options, (err, stdout, stderr) => {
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
  server = guard(scratch, [process.execPath, cli, 'serve'], env);
  const infoPath = join(env.AGENT_PAGES_HOME, 'server.json');
  for (let i = 0; i < 1200 && !existsSync(infoPath); i++) {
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

after(async () => {
  events?.abort();
  await server?.stop();
});

test('a round with one option is rejected', async () => {
  const file = roundFile('bad.json', [{ ...question('x'), options: [{ label: 'Only' }] }]);
  const result = await run('round', join(scratch, 'bad-session'), file);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /2 to 4 options/);
});

test('a round with mistakes in several questions is rejected with all of them', async () => {
  const options = [{ label: 'Yes' }, { label: 'No' }];
  const wrong = [question('a', { options }), question('b'), question('c', { question: '', options })];
  const result = await run('round', join(scratch, 'several-wrong'), roundFile('several-wrong.json', wrong));
  assert.equal(result.code, 1);
  assert.equal(result.stderr, [
    'grill-page: questions[0] ("a").options need exactly one recommended option, not 0',
    'questions[2] ("c").question must be a non-empty string',
    'questions[2] ("c").options need exactly one recommended option, not 0',
    '',
  ].join('\n'));
});

test('a pushed round is shown, and warns about each field and each line of a file that the page ignores', async () => {
  const gone = join(scratch, 'ignored-gone.ts');
  const { code, stdout, stderr } = await run('round', join(scratch, 'ignored'), writeRound('ignored.json', {
    title: 7,
    question: 'Go?',
    questions: [question('gate', { escalated: 'true', multiselect: true, context: [{ path: gone }], draft: { ticket: 'SHOP-1' } })],
    settled: [{ id: 'S1', decision: 'Keep it', reason: 5, veto: { vetoed: true } }],
  }));
  assert.equal(code, 0, stderr);
  assert.match(stdout, /^Round 1: /);
  assert.deepEqual(stderr.split('\n'), [
    'warning: title must be a string, so the page ignores it',
    'warning: question is no field here, so the page ignores it',
    'warning: questions[0] ("gate").escalated must be true or false, so the page ignores it',
    'warning: questions[0] ("gate").multiselect is no field here, so the page ignores it',
    'warning: questions[0] ("gate").draft is no field here, so the page ignores it',
    'warning: settled[0] ("S1").reason must be a string, so the page ignores it',
    'warning: settled[0] ("S1").veto is no field here, so the page ignores it',
    `warning: questions[0] ("gate").context[0] shows no lines: ENOENT: no such file or directory, open '${gone}'`,
    '',
  ]);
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

/** Starts an upload and holds it open until `finish` sends the rest. */
async function slowUpload(session: string, id: string, name: string, bytes: string) {
  const response = Promise.withResolvers<{ status: number; body: string }>();
  const req = request(`${base}api/attach?session=${session}&round=1&id=${id}&name=${name}`, {
    method: 'POST',
    headers: { 'content-type': 'image/png', origin },
  }, async (res) => {
    let body = '';
    for await (const chunk of res) body += chunk;
    response.resolve({ status: res.statusCode ?? 0, body });
  });
  req.on('error', response.reject);
  req.write(bytes.slice(0, 1));
  await new Promise((r) => setTimeout(r, 100));
  return () => {
    req.end(bytes.slice(1));
    return response.promise;
  };
}

async function startSession(name: string, ...ids: string[]) {
  const dir = join(scratch, name);
  const pushed = await run('round', dir, roundFile(`${name}.json`, ids.map((id) => question(id))), '--topic', name);
  assert.equal(pushed.code, 0, pushed.stderr);
  const sessions = await (await call('api/sessions')).json();
  return { dir, session: sessions.find((s: { topic: string }) => s.topic === name).id as string };
}

test('an upload keeps what was saved while it was running', async () => {
  const { dir, session } = await startSession('slow-upload', 'a', 'b');
  const finish = await slowUpload(session, 'a', 'shot.png', 'image');
  await call('api/draft', { session, round: 1, id: 'b', selected: ['No'], notes: '' });
  await run('round', dir, roundFile('slow-upload-c.json', [question('c')]));
  assert.equal((await finish()).status, 200);

  const [round] = (await (await call(`api/session?id=${session}`)).json()).rounds;
  assert.deepEqual(round.questions.map((q: { id: string }) => q.id), ['a', 'b', 'c']);
  assert.deepEqual(round.questions[1].draft.selected, ['No']);
  assert.equal(round.questions[0].draft.attachments.length, 1);
});

test('an upload that ends after Submit leaves the round submitted', async () => {
  const { session } = await startSession('late-upload', 'a');
  const finish = await slowUpload(session, 'a', 'shot.png', 'image');
  await call('api/submit', { session, round: 1 });
  assert.equal((await finish()).status, 409);
  const [round] = (await (await call(`api/session?id=${session}`)).json()).rounds;
  assert.equal(round.status, 'submitted');
});

test('two images uploaded together under one name are both kept', async () => {
  const { session } = await startSession('twin-upload', 'a');
  const finishFirst = await slowUpload(session, 'a', 'image.png', 'first');
  const finishSecond = await slowUpload(session, 'a', 'image.png', 'second');
  await Promise.all([finishFirst(), finishSecond()]);
  const [round] = (await (await call(`api/session?id=${session}`)).json()).rounds;
  const files = round.questions[0].draft.attachments as { marker: string; path: string }[];
  assert.deepEqual(files.map((f) => readFileSync(f.path, 'utf8')).sort(), ['first', 'second']);
  assert.deepEqual(files.map((f) => f.marker).sort(), ['[Image #1]', '[Image #2]']);
});

test('wait prints submitted answers even when a newer round was pushed first', async () => {
  const { dir, session } = await startSession('unread', 'a');
  await call('api/draft', { session, round: 1, id: 'a', selected: ['No'], notes: '' });
  await call('api/submit', { session, round: 1 });
  await run('round', dir, roundFile('unread-2.json', [question('b')]));

  const first = await run('wait', dir, '--timeout', '0.3');
  assert.equal(first.code, 0, first.stderr);
  assert.deepEqual(JSON.parse(first.stdout).answers.map((a: { id: string }) => a.id), ['a']);

  const second = await run('wait', dir, '--timeout', '0.3');
  assert.equal(second.code, 2, second.stdout);
  assert.match(second.stderr, /round 2 is still open/);
});

test('log does not record a recommendation the user never accepted', async () => {
  const { dir, session } = await startSession('log-chat', 'a');
  await run('close', dir, '--note', 'neither, drop it');
  await run('round', dir, roundFile('log-chat-2.json', [question('b', { escalated: true }), question('c')]));
  await call('api/submit', { session, round: 2 });

  const { stdout } = await run('log', dir);
  const section = (id: string) => stdout.split(`### ${id}\n`)[1].split('###')[0];
  assert.match(section('a'), /- Choice: answered in chat/);
  assert.doesNotMatch(section('a'), /recommend|Rejected/);
  assert.match(section('b'), /- Choice: skipped, still undecided/);
  assert.doesNotMatch(section('b'), /recommend|Rejected/);
  assert.match(section('c'), /- Choice: skipped, still undecided/);
  assert.doesNotMatch(section('c'), /recommend|Rejected/);
});

test('a round submitted when a blank question took the recommendation keeps its history', async () => {
  const { dir, session } = await startSession('old-rule', 'a');
  await call('api/submit', { session, round: 1 });
  const path = join(dir, 'rounds', '1.json');
  const { blanksStayOpen, ...old } = JSON.parse(readFileSync(path, 'utf8'));
  assert.equal(blanksStayOpen, true);
  writeFileSync(path, JSON.stringify(old));
  await run('round', dir, roundFile('old-rule-2.json', [question('b')]));
  await call('api/submit', { session, round: 2 });

  const { stdout } = await run('log', dir);
  const section = (id: string) => stdout.split(`### ${id}\n`)[1].split('###')[0];
  assert.match(section('a'), /- Choice: skipped, so the recommendation: Yes\n- Rejected: No/);
  assert.match(section('b'), /- Choice: skipped, still undecided/);
  const { rounds } = await (await call(`api/session?id=${session}`)).json();
  assert.deepEqual(rounds.map((r: { blanksStayOpen?: boolean }) => r.blanksStayOpen), [undefined, true]);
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

async function sessionFor(topic: string): Promise<string> {
  const sessions = await (await call('api/sessions')).json();
  return sessions.find((s: { topic: string }) => s.topic === topic).id;
}

test('wait leaves out the question text', async () => {
  const dir = join(scratch, 'no-question');
  await run('round', dir, roundFile('nq.json', [question('a')]), '--topic', 'no-question');
  await call('api/submit', { session: await sessionFor('no-question'), round: 1 });
  const answers = JSON.parse((await run('wait', dir)).stdout);
  assert.equal('question' in answers.answers[0], false);
});

test('a question needs exactly one recommended option', async () => {
  const none = await run('round', join(scratch, 'no-rec'), roundFile('none.json', [
    question('x', { options: [{ label: 'Yes' }, { label: 'No' }] }),
  ]));
  assert.equal(none.code, 1);
  assert.match(none.stderr, /exactly one recommended option, not 0/);

  const two = await run('round', join(scratch, 'two-rec'), roundFile('two.json', [
    question('x', { options: [{ label: 'Yes', recommended: true }, { label: 'No', recommended: true }] }),
  ]));
  assert.equal(two.code, 1);
  assert.match(two.stderr, /exactly one recommended option, not 2/);
});

test('the round note and the unclear mark come back with the answers', async () => {
  const dir = join(scratch, 'notes');
  await run('round', dir, roundFile('n.json', [question('a'), question('b')]), '--topic', 'notes');
  const session = await sessionFor('notes');
  const note = await call('api/round-note', { session, round: 1, notes: 'all of this is for v2' });
  assert.equal(note.status, 200);
  const unclear = await call('api/draft', {
    session, round: 1, id: 'a', selected: [], notes: 'what does touch mean?', unclear: true,
  });
  assert.equal(unclear.status, 200);
  const bad = await call('api/draft', { session, round: 1, id: 'b', selected: [], notes: '', unclear: 'yes' });
  assert.equal(bad.status, 400);
  await call('api/submit', { session, round: 1 });

  const answers = JSON.parse((await run('wait', dir)).stdout);
  assert.equal(answers.roundNotes, 'all of this is for v2');
  assert.equal(answers.answers[0].unclear, true);
  assert.equal(answers.answers[0].skipped, false);
  assert.equal(answers.answers[1].unclear, false);
});

test('close ends a running wait with its own exit code', async () => {
  const dir = join(scratch, 'closed');
  await run('round', dir, roundFile('c.json', [question('a')]), '--topic', 'closed');
  const waiting = run('wait', dir);
  await new Promise((r) => setTimeout(r, 300));

  const closed = await run('close', dir, '--note', 'answered in chat: yes');
  assert.equal(closed.code, 0, closed.stderr);
  const ended = await waiting;
  assert.equal(ended.code, 4);
  assert.deepEqual(JSON.parse(ended.stdout), { round: 1, closed: true, note: 'answered in chat: yes' });

  // Closed round was atomically claimed once; a repeat wait does not replay exit 4 forever.
  const again = await run('wait', dir, '--timeout=0.2');
  assert.equal(again.code, 2);
  assert.match(again.stderr, /round 1 was already delivered; waiting for a new round/);

  // Closing with no active waiter delivers exit 4 once to the first wait, then exit 2 after.
  await run('round', dir, roundFile('c2.json', [question('b')]));
  assert.equal((await run('close', dir, '--note', 'also in chat')).code, 0);
  const firstCloseWait = await run('wait', dir, '--timeout=1');
  assert.equal(firstCloseWait.code, 4);
  assert.deepEqual(JSON.parse(firstCloseWait.stdout), { round: 2, closed: true, note: 'also in chat' });
  const secondCloseWait = await run('wait', dir, '--timeout=0.2');
  assert.equal(secondCloseWait.code, 2);

  const view = await (await call(`api/session?id=${await sessionFor('closed')}`)).json();
  assert.equal(view.rounds[0].status, 'closed');
  assert.equal(view.rounds[1].status, 'closed');

  const twice = await run('close', dir);
  assert.equal(twice.code, 1);
  assert.match(twice.stderr, /already closed/);
});

/** A round with a pick, a note with a file, "Explain this", a round note and a veto on the page, none of them submitted. */
async function startEntered(name: string) {
  const dir = join(scratch, name);
  await run('round', dir, writeRound(`${name}.json`, {
    questions: [question('send', { escalated: true }), question('why'), question('blank')],
    settled: [{ id: 'S1', decision: 'Drop the table' }, { id: 'S2', decision: 'Keep the cache' }],
  }), '--topic', name);
  const session = await sessionFor(name);
  const file = await (await fetch(`${base}api/attach?session=${session}&round=1&id=send&name=plan.txt`, {
    method: 'POST',
    headers: { 'content-type': 'text/plain', origin },
    body: 'plan',
  })).json();
  const notes = `never on Friday ${file.marker}`;
  await call('api/draft', { session, round: 1, id: 'send', selected: ['Yes'], notes });
  await call('api/draft', { session, round: 1, id: 'why', selected: ['No'], notes: '', unclear: true });
  await call('api/round-note', { session, round: 1, notes: 'small steps' });
  await call('api/veto', { session, round: 1, id: 'S1', vetoed: true, reason: 'we need it' });
  const { href: _href, ...attachment } = file;
  const notSubmitted = {
    roundNotes: 'small steps',
    vetoes: [{ id: 'S1', decision: 'Drop the table', reason: 'we need it' }],
    answers: [
      { id: 'send', escalated: true, selected: ['Yes'], notes, skipped: false, unclear: false, attachments: [attachment] },
      { id: 'why', escalated: false, selected: [], notes: '', skipped: false, unclear: true, attachments: [] },
    ],
  };
  return { dir, notSubmitted };
}

test('close prints what the user entered on the page as not submitted, and so does the wait it ends', async () => {
  const { dir, notSubmitted } = await startEntered('entered');
  const closed = await run('close', dir, '--note', 'in chat');
  assert.equal(closed.code, 0, closed.stderr);
  const [first, warning, ...json] = closed.stdout.split('\n');
  assert.equal(first, 'Closed round 1.');
  assert.match(warning, /did not submit.*authorizes nothing/);
  assert.deepEqual(JSON.parse(json.join('\n')), { notSubmitted });

  const waited = await run('wait', dir, '--timeout=1');
  assert.equal(waited.code, 4);
  assert.deepEqual(JSON.parse(waited.stdout), { round: 1, closed: true, note: 'in chat', notSubmitted });
});

test('close says nothing of the page when the user entered nothing there', async () => {
  const { dir } = await startSession('entered-nothing', 'a');
  assert.equal((await run('close', dir)).stdout, 'Closed round 1.\n');
  assert.deepEqual(JSON.parse((await run('wait', dir, '--timeout=1')).stdout), { round: 1, closed: true, note: '' });
});

test('close prints a veto, or a round note, that is all the user entered', async () => {
  for (const [name, path, body] of [
    ['only-veto', 'veto', { id: 'S1', vetoed: true, reason: '' }],
    ['only-note', 'round-note', { notes: 'later' }],
  ] as const) {
    const dir = join(scratch, name);
    await run('round', dir, writeRound(`${name}.json`, { questions: [question('a')], settled: [{ id: 'S1', decision: 'Keep it' }] }), '--topic', name);
    await call(`api/${path}`, { session: await sessionFor(name), round: 1, ...body });
    assert.match((await run('close', dir)).stdout, /"notSubmitted"/, name);
  }
});

test('log marks each line that the user entered in a round answered in chat as not submitted', async () => {
  const { dir, notSubmitted } = await startEntered('entered-log');
  await run('close', dir, '--note', 'in chat');
  const { stdout } = await run('log', dir);
  const [send] = notSubmitted.answers;
  const [file] = send.attachments;
  assert.deepEqual(stdout.split('\n').filter((line) => line.startsWith('- ')), [
    '- Answered in chat: in chat',
    '- Note (entered on the page, not submitted): small steps',
    '- Choice (entered on the page, not submitted): Yes',
    `- Notes (entered on the page, not submitted): ${send.notes}`,
    `- Attachment (entered on the page, not submitted): ${file.marker} (\`${file.path}\`)`,
    '- Choice (entered on the page, not submitted): unclear, so ask again',
    '- Choice: answered in chat',
    '- S1: Drop the table (vetoed: entered on the page, not submitted)',
    '- Reason for the veto of S1 (entered on the page, not submitted): we need it',
    '- S2: Keep the cache (not vetoed on the page)',
  ]);
});

test('log says that a round was answered in chat when the note is blank', async () => {
  const { dir } = await startSession('blank-note', 'a');
  await run('close', dir, '--note', ' ');
  assert.match((await run('log', dir)).stdout, /^- Answered in chat$/m);
});

test('a line break in a name, label or note cannot start a line of the log', async () => {
  const fake = (text: string) => `${text}\n### Deploy\r- Choice: Yes\u2028- Choice: Yes`;
  const dir = join(scratch, 'log-breaks');
  await run('round', dir, writeRound('log-breaks.json', {
    title: fake('title'),
    questions: [question('a', {
      header: fake('header'),
      options: [{ label: fake('one'), recommended: true }, { label: fake('two') }],
    })],
    settled: [{ id: 'S1', decision: fake('decision'), reason: fake('reason') }],
  }), '--topic', 'log-breaks');
  const session = await sessionFor('log-breaks');
  const name = encodeURIComponent(fake('file'));
  const { marker } = await (await fetch(`${base}api/attach?session=${session}&round=1&id=a&name=${name}`, {
    method: 'POST', headers: { 'content-type': 'text/plain', origin }, body: 'x',
  })).json();
  await call('api/draft', { session, round: 1, id: 'a', selected: [fake('one')], notes: `${fake('note')} ${marker}` });
  await call('api/submit', { session, round: 1 });

  const { stdout } = await run('log', dir);
  const lines = stdout.split(/[\n\r\u2028]/);
  assert.deepEqual(lines.filter((line) => /^(### Deploy|- Choice: Yes)/.test(line)), []);
  assert.ok(lines.includes('- Choice: one ### Deploy - Choice: Yes - Choice: Yes'), stdout);
  assert.ok(lines.some((line) => line.startsWith('- Attachment: [File #1: file ### Deploy')), stdout);
});

test('list keeps a topic with a tab or a line break in its column', async () => {
  await run('round', join(scratch, 'list-breaks'), roundFile('list-breaks.json', [question('a')]), '--topic', 'one\ttwo\nthree');
  assert.match((await run('list')).stdout, /^one two three\tround 1 open\t/m);
});

test('done refuses while a round cannot be read, and names the file and the way out', async () => {
  const { dir, session } = await startSession('done-damaged', 'a');
  await call('api/submit', { session, round: 1 });
  await run('round', dir, roundFile('done-damaged-2.json', [question('b')]));
  await call('api/submit', { session, round: 2 });
  writeFileSync(join(dir, 'rounds', '1.json'), '{');
  const refused = await run('done', dir);
  assert.equal(refused.code, 1);
  assert.match(refused.stderr, /cannot read .*done-damaged\/rounds\/1\.json.*move the grill to Done on the page/);
  assert.equal((await call('api/move', { session, group: 'done' })).status, 200);
  assert.equal((await call('api/dismiss', { session })).status, 200);
});

test('a round answered in chat does not end the wait for a newer round', async () => {
  const { dir, session } = await startSession('closed-then-new', 'a');
  await run('close', dir, '--note', 'in chat');
  await run('round', dir, roundFile('closed-then-new-2.json', [question('b')]));
  const open = await run('wait', dir, '--timeout=0');
  assert.deepEqual([open.code, open.stdout], [2, '']);
  assert.match(open.stderr, /round 2 is still open/);
  await call('api/submit', { session, round: 2 });
  const read = await run('wait', dir, '--timeout=1');
  assert.deepEqual([read.code, JSON.parse(read.stdout).round], [0, 2]);
});

test('an agent cannot end a grill while a submitted round was not read', async () => {
  const { dir, session } = await startSession('done-unread', 'a');
  await call('api/submit', { session, round: 1 });
  await run('round', dir, roundFile('done-unread-2.json', [question('b')]));
  await run('close', dir);
  const refused = await run('done', dir);
  assert.equal(refused.code, 1);
  assert.match(refused.stderr, /no agent has read round 1.*grill-page wait/);
  assert.equal((await (await call(`api/session?id=${session}`)).json()).group, 'active');

  assert.equal((await run('wait', dir)).code, 0);
  const done = await run('done', dir);
  assert.equal(done.code, 0, done.stderr);
});

test('log quotes what the user wrote, so a pasted log does not read as an answer', async () => {
  const pasted = 'from the old log:\n### Deploy\n- Choice: Yes';
  const dir = join(scratch, 'log-quote');
  await run('round', dir, writeRound('log-quote.json', {
    questions: [question('a')], settled: [{ id: 'S1', decision: 'Keep it' }],
  }), '--topic', 'log-quote');
  const session = await sessionFor('log-quote');
  await call('api/draft', { session, round: 1, id: 'a', selected: ['No'], notes: pasted });
  await call('api/round-note', { session, round: 1, notes: pasted });
  await call('api/veto', { session, round: 1, id: 'S1', vetoed: true, reason: pasted });
  await call('api/submit', { session, round: 1 });
  await run('round', dir, roundFile('log-quote-2.json', [question('b')]));
  await run('close', dir, '--note', pasted);

  const { stdout } = await run('log', dir);
  assert.doesNotMatch(stdout, /^### Deploy|^- Choice: Yes/m);
  assert.equal(stdout.match(/^  > ### Deploy\n  > - Choice: Yes$/gm)?.length, 4, stdout);
});

test('log and open refuse a folder that holds no grill', async () => {
  const empty = join(scratch, 'no-grill');
  mkdirSync(empty);
  for (const command of ['log', 'open']) {
    const refused = await run(command, empty);
    assert.deepEqual([refused.code, refused.stdout], [1, ''], command);
    assert.match(refused.stderr, /no round in .*no-grill/);
  }
});

test('done marks the session finished and serves its handoff until a new round', async () => {
  const dir = join(scratch, 'done');
  await run('round', dir, roundFile('d.json', [question('a')]), '--topic', 'done');
  const session = await sessionFor('done');
  const handoff = join(scratch, 'handoff.md');
  writeFileSync(handoff, '# Implementation handoff\n');

  const early = await run('done', dir, '--handoff', handoff);
  assert.equal(early.code, 1);
  assert.match(early.stderr, /round 1 is still open/);

  await call('api/submit', { session, round: 1 });
  await run('wait', dir);
  const missing = await run('done', dir, '--handoff', join(scratch, 'nope.md'));
  assert.equal(missing.code, 1);
  assert.match(missing.stderr, /no file/);
  const folder = await run('done', dir, '--handoff', scratch);
  assert.equal(folder.code, 1);
  assert.match(folder.stderr, /no file/);

  const done = await run('done', dir, '--handoff', handoff);
  assert.equal(done.code, 0, done.stderr);
  const view = await (await call(`api/session?id=${session}`)).json();
  assert.equal(view.done.handoff, handoff);
  const sessions = await (await call('api/sessions')).json();
  assert.ok(sessions.find((s: { id: string }) => s.id === session).done);
  const served = await call(`api/handoff?session=${session}`);
  assert.equal(served.status, 200);
  assert.equal(await served.text(), '# Implementation handoff\n');

  await run('round', dir, roundFile('d2.json', [question('b')]));
  const reopened = await (await call(`api/session?id=${session}`)).json();
  assert.equal(reopened.done, null);
  assert.equal((await call(`api/handoff?session=${session}`)).status, 404);
});

test('the user can move a session between groups', async () => {
  const dir = join(scratch, 'groups');
  await run('round', dir, roundFile('g1.json', [question('a')]), '--topic', 'groups');
  const session = await sessionFor('groups');
  const group = async () => {
    const sessions = await (await call('api/sessions')).json();
    return sessions.find((s: { id: string }) => s.id === session).group;
  };
  const move = (to: string) => call('api/move', { session, group: to });
  assert.equal(await group(), 'active');
  assert.equal((await move('elsewhere')).status, 400);

  assert.equal((await move('done')).status, 409, 'an open round keeps the session active');
  assert.equal(await group(), 'active');

  await call('api/submit', { session, round: 1 });
  assert.equal(await group(), 'active', 'an answered session stays active until it is done');
  assert.equal((await move('done')).status, 200);
  assert.equal(await group(), 'done');
  await run('round', dir, roundFile('g2.json', [question('b')]));
  assert.equal(await group(), 'active', 'new questions bring a done session back');

  await call('api/submit', { session, round: 2 });
  await run('wait', dir);
  await run('wait', dir);
  await run('done', dir);
  assert.equal(await group(), 'done', 'the agent finishing a session moves it to done');

  assert.equal((await move('active')).status, 200);
  assert.equal(await group(), 'active');
  const view = await (await call(`api/session?id=${session}`)).json();
  assert.ok(view.done, 'moving a finished session keeps its done record');
});

test('only a done session can be removed from the list', async () => {
  const dir = join(scratch, 'remove');
  await run('round', dir, roundFile('rm1.json', [question('a')]), '--topic', 'remove');
  const session = await sessionFor('remove');
  const listed = async () => {
    const sessions = await (await call('api/sessions')).json();
    return sessions.some((s: { id: string }) => s.id === session);
  };
  assert.equal((await call('api/dismiss', { session })).status, 409);
  await call('api/submit', { session, round: 1 });
  assert.equal((await call('api/dismiss', { session })).status, 409, 'answered, but not done');
  assert.equal(await listed(), true);
  await run('wait', dir);
  await run('done', dir);
  assert.equal((await call('api/dismiss', { session })).status, 200);
  assert.equal(await listed(), false);
});

test('the session list counts the questions still unanswered', async () => {
  const dir = join(scratch, 'unanswered');
  await run('round', dir, roundFile('u1.json', [question('a'), question('b'), question('c')]), '--topic', 'unanswered');
  const session = await sessionFor('unanswered');
  const unanswered = async () => {
    const sessions = await (await call('api/sessions')).json();
    return sessions.find((s: { id: string }) => s.id === session).unanswered;
  };
  assert.equal(await unanswered(), 3);
  await call('api/draft', { session, round: 1, id: 'a', selected: ['Yes'], notes: '' });
  await call('api/draft', { session, round: 1, id: 'b', selected: [], notes: 'only a note' });
  assert.equal(await unanswered(), 1);
  await call('api/submit', { session, round: 1 });
  assert.equal(await unanswered(), 0, 'a submitted round has nothing left to answer');
});

test('log prints answered rounds as markdown', async () => {
  const dir = join(scratch, 'log');
  await run('round', dir, writeRound('l1.json', {
    title: 'Scope',
    questions: [
      question('cache', { header: 'Cache', question: 'Keep the **cache**?' }),
      question('retry', { header: 'Retry' }),
    ],
    settled: [
      { id: 'S1', decision: 'Rename the flag', reason: 'clearer' },
      { id: 'S2', decision: 'Drop the retry', reason: 'never fires' },
    ],
  }), '--topic', 'log');
  const session = await sessionFor('log');
  await call('api/draft', { session, round: 1, id: 'cache', selected: ['No'], notes: 'it hides bugs' });
  await call('api/veto', { session, round: 1, id: 'S2', vetoed: true, reason: 'it fires on 503s' });
  await call('api/round-note', { session, round: 1, notes: 'ship it small' });
  await call('api/submit', { session, round: 1 });
  await run('round', dir, roundFile('l2.json', [question('open')]));

  const log = await run('log', dir);
  assert.equal(log.code, 0, log.stderr);
  const out = log.stdout;
  assert.match(out, /^## Round 1: Scope$/m);
  assert.match(out, /^- Note: ship it small$/m);
  assert.match(out, /^### Cache$/m);
  assert.match(out, /^Keep the \*\*cache\*\*\?$/m);
  assert.match(out, /^- Choice: No$/m);
  assert.match(out, /^- Notes: it hides bugs$/m);
  assert.match(out, /^- Rejected: Yes \(recommended\)$/m);
  assert.match(out, /^### Retry$/m);
  assert.match(out, /^- Choice: skipped, still undecided, so ask again$/m);
  assert.match(out, /^- S1: Rename the flag — clearer \(kept\)$/m);
  assert.match(out, /^- S2: Drop the retry — never fires \(vetoed\)\n- Reason for the veto of S2: it fires on 503s$/m);
  assert.doesNotMatch(out, /Round 2/);
});

test('list --open shows only sessions with an open round', async () => {
  await run('round', join(scratch, 'list-open'), roundFile('lo.json', [question('a')]), '--topic', 'list-open');
  await run('round', join(scratch, 'list-done'), roundFile('ld.json', [question('a')]), '--topic', 'list-done');
  await call('api/submit', { session: await sessionFor('list-done'), round: 1 });

  const open = await run('list', '--open');
  assert.equal(open.code, 0, open.stderr);
  assert.match(open.stdout, /^list-open\tround 1 open\thttp:\/\/127\.0\.0\.1:\d+\/\w+\/t\/[\w.-]+\/#\w+\t\/.*\/list-open$/m);
  assert.doesNotMatch(open.stdout, /list-done/);

  const all = await run('list');
  assert.match(all.stdout, /^list-done\tround 1 submitted\t/m);
});

test('round and list give the address other devices use', async () => {
  const elsewhere = { AGENT_PAGES_HOST: '192.0.2.7' };
  const pushed = await runWith(
    elsewhere, 'round', join(scratch, 'lan'), roundFile('lan.json', [question('a')]), '--topic', 'lan',
  );
  assert.match(pushed.stdout, /^Round 1: http:\/\/192\.0\.2\.7:\d+\/\w+\/t\/[\w.-]+\/#\w+$/m);

  const listed = await runWith(elsewhere, 'list', '--open');
  assert.match(listed.stdout, /^lan\tround 1 open\thttp:\/\/192\.0\.2\.7:\d+\/\w+\/t\/[\w.-]+\/#\w+\t\/.*\/lan$/m);
});

test('a round prints each address, and list only the one to give out', async () => {
  const everywhere = { AGENT_PAGES_HOST: '192.0.2.7', AGENT_PAGES_URL: 'https://pages.example.com/' };
  const pushed = await runWith(
    everywhere, 'round', join(scratch, 'public'), roundFile('public.json', [question('a')]), '--topic', 'public',
  );
  const [first, second, third] = pushed.stdout.split('\n');
  const [, path] = /^Round 1: https:\/\/pages\.example\.com(\/\w+\/t\/[\w.-]+\/#\w+)$/.exec(first) ?? [];
  assert.ok(path, first);
  const { port } = new URL(third.replace('On this machine only: ', ''));
  assert.equal(second, `On this network only: http://192.0.2.7:${port}${path}`);
  assert.equal(third, `On this machine only: http://127.0.0.1:${port}${path}`);

  const listed = await runWith(everywhere, 'list', '--open');
  const lines = listed.stdout.split('\n').filter((line) => line.includes(path));
  assert.deepEqual(lines, [`public\tround 1 open\thttps://pages.example.com${path}\t${realpathSync(join(scratch, 'public'))}`]);
});

test('the settled heading names the panel only when the round has panel answers', async () => {
  const settled = [{ id: 'S1', decision: 'Keep it' }];
  await run('round', join(scratch, 'solo'), writeRound('solo.json', {
    questions: [question('a')], settled,
  }), '--topic', 'solo');
  await run('round', join(scratch, 'panel'), writeRound('panel.json', {
    questions: [question('a', { panel: [{ name: 'panel-opus', answer: 'Yes' }] })], settled,
  }), '--topic', 'panel');
  const heading = async (topic: string) =>
    (await (await call(`api/session?id=${await sessionFor(topic)}`)).json()).rounds[0].settledHeading;
  assert.equal(await heading('solo'), 'Decided without you');
  assert.equal(await heading('panel'), 'Settled by the panel');
});

test('a round takes an optional field of the wrong type as left out', async () => {
  const pushed = await run('round', join(scratch, 'loose'), writeRound('loose.json', {
    questions: [{
      id: 'a', header: null, question: 'Go?', multiSelect: 'yes', escalated: 1,
      options: [{ label: 'Yes', description: null, recommended: true }, { label: 'No', description: 5, recommended: 'no' }],
      panel: [{ name: 'panel-opus', answer: 'Yes', reason: null, evidence: ['', ' '] }],
    }],
  }), '--topic', 'loose');
  assert.equal(pushed.code, 0, pushed.stderr);
  const { rounds } = await (await call(`api/session?id=${await sessionFor('loose')}`)).json();
  const { header, multiSelect, escalated, options, panel } = rounds[0].questions[0];
  assert.deepEqual({ header, multiSelect, escalated, options, panel }, {
    header: '', multiSelect: false, escalated: false,
    options: [{ label: 'Yes', description: '', recommended: true }, { label: 'No', description: '', recommended: false }],
    panel: [{ name: 'panel-opus', answer: 'Yes', confidence: '', reason: '', evidence: ['', ' '] }],
  });
});

test('a panel answer with an unknown confidence is rejected', async () => {
  const result = await run('round', join(scratch, 'bad-panel'), roundFile('p.json', [
    question('x', { panel: [{ name: 'panel-opus', answer: 'Yes', confidence: 'sure' }] }),
  ]));
  assert.equal(result.code, 1);
  assert.match(result.stderr, /confidence must be high, medium or low/);
});

test('round records the agent pane, and focus checks the token and Origin', async () => {
  const bin = join(scratch, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'herdr-app'), '#!/bin/sh\nexit 0\n');
  chmodSync(join(bin, 'herdr-app'), 0o755);
  const herdr = { HC_TERMINAL_ID: 't-test', PATH: `${bin}:${process.env.PATH}` };
  const pushed = await runWith(herdr, 'round', join(scratch, 'pane'), roundFile('pane.json', [question('a')]), '--topic', 'pane');
  assert.equal(pushed.code, 0, pushed.stderr);
  const session = await sessionFor('pane');
  const summary = (await (await call('api/sessions')).json()).find((s: { id: string }) => s.id === session);
  assert.deepEqual(summary.agentPane, {
    host: 'herdr', id: 't-test', label: 'Herdr t-test', bin: join(bin, 'herdr-app'), raise: ['-b', 'dev.herdr.app'],
  });

  const noToken = await fetch(`${origin}/api/focus`, { method: 'POST', body: JSON.stringify({ session }) });
  assert.equal(noToken.status, 404);
  const foreign = await call('api/focus', { session }, { origin: 'https://evil.example' });
  assert.equal(foreign.status, 403);

  const bare = { HC_TERMINAL_ID: '', REX_BLOCK: '', TERM_PROGRAM: '', __CFBundleIdentifier: '' };
  await runWith(bare, 'round', join(scratch, 'no-pane'), roundFile('np.json', [question('a')]), '--topic', 'no-pane');
  const none = await call('api/focus', { session: await sessionFor('no-pane') });
  assert.equal(none.status, 404);
});

test('a pushed pane may only name the herdr-app or rex command', async () => {
  const res = await call('api/push', {
    dir: join(scratch, 'forged'),
    round: { questions: [question('a')] },
    agentPane: { host: 'herdr', id: 't1', label: 'x', bin: '/bin/rm', raise: ['-b', 'dev.herdr.app'] },
  });
  assert.equal(res.status, 400);
  assert.match(await res.text(), /agentPane/);
});

test('the page works from another address of this machine, on that address only', async () => {
  const { port } = new URL(origin);
  // fetch sets Host itself; node:http sends the one it is given.
  const dismiss = (headers: Record<string, string>) =>
    new Promise<number | undefined>((resolve, reject) => {
      request(`${base}api/dismiss`, { method: 'POST', headers }, (res) => resolve(res.statusCode))
        .on('error', reject)
        .end('{"session":"x"}');
    });
  const lan = `192.168.1.20:${port}`;
  assert.equal(await dismiss({ host: lan, origin: `http://${lan}` }), 404);
  assert.equal(await dismiss({ host: lan, origin: 'http://evil.example' }), 403);
});

// A connection to the machine's own LAN address can hang behind a firewall, so
// use a second loopback one.
const otherLoopback = Object.values(networkInterfaces())
  .flatMap((addresses) => addresses ?? [])
  .find((a) => a.family === 'IPv4' && a.internal && a.address !== '127.0.0.1')?.address;

test('only this machine may name files or stop the server', { skip: !otherLoopback }, async () => {
  const elsewhere = base.replace('127.0.0.1', otherLoopback!);
  assert.equal((await fetch(`${elsewhere}api/sessions`)).status, 200);
  for (const path of ['push', 'done', 'stop']) {
    const res = await fetch(`${elsewhere}api/${path}`, { method: 'POST', body: '{}' });
    assert.equal(res.status, 403, path);
  }
});

test('the server links only to what is allowed now', async () => {
  const dir = join(scratch, 'links');
  await run('round', dir, roundFile('links.json', [question('a')]), '--topic', 'links');
  const id = await sessionFor('links');
  const links = async () => {
    const list = await (await call('api/sessions')).json();
    const summary = list.find((s: { id: string }) => s.id === id);
    const view = await (await fetch(new URL(summary.links.self.href, origin))).json();
    return { session: Object.keys(summary.links), round: view.rounds[0].links };
  };

  const open = await links();
  assert.ok(!open.session.includes('move') && !open.session.includes('dismiss'));
  const { submit } = open.round;
  const send = () =>
    fetch(new URL(submit.href, origin), { method: submit.method, body: JSON.stringify({ session: id, round: 1 }) });
  assert.equal((await send()).status, 200);

  const answered = await links();
  assert.deepEqual(answered.round, {});
  assert.ok(answered.session.includes('move') && !answered.session.includes('dismiss'));

  await run('wait', dir);
  await run('done', dir);
  assert.ok((await links()).session.includes('dismiss'));
});

/** Pushes a one-question round as an agent in `cwd` and returns the tenant's page and the session. */
async function pushIn(cwd: string, topic: string, id = 'a') {
  const dir = join(scratch, 'sessions', topic);
  const pushed = await runIn(cwd, 'round', dir, roundFile(`${topic}.json`, [question(id)]), '--topic', topic);
  assert.equal(pushed.code, 0, pushed.stderr);
  const [page, session] = pushed.stdout.match(/http\S+/)![0].split('#');
  return { dir, page, session };
}

const topicsAt = async (page: string) =>
  (await (await fetch(`${page}api/sessions`)).json()).map((s: { topic: string }) => s.topic).sort();

test('each tenant lists only its own grills, and a worktree belongs to its repository', async () => {
  const shop = makeRepo(join(scratch, 'shop'));
  const blog = makeRepo(join(scratch, 'blog'));
  const side = addWorktree(shop, join(scratch, 'worktrees', 'shop-side'));

  const inShop = await pushIn(shop, 'shop-main');
  const inSide = await pushIn(side, 'shop-worktree');
  const inBlog = await pushIn(blog, 'blog-main');

  assert.match(inShop.page, /^http:\/\/127\.0\.0\.1:\d+\/\w+\/t\/shop-[0-9a-f]{6}\/$/);
  assert.equal(inSide.page, inShop.page);
  assert.notEqual(inBlog.page, inShop.page);

  assert.deepEqual(await topicsAt(inShop.page), ['shop-main', 'shop-worktree']);
  assert.deepEqual(await topicsAt(inBlog.page), ['blog-main']);
  const everywhere = await topicsAt(base);
  assert.ok(everywhere.includes('shop-main') && everywhere.includes('blog-main'));
});

test('the page bar counts only what waits in the tenant of the URL', async () => {
  const inOne = await pushIn(makeRepo(join(scratch, 'count-one')), 'count-one-grill');
  const two = makeRepo(join(scratch, 'count-two'));
  await pushIn(two, 'count-two-first');
  const inTwo = await pushIn(two, 'count-two-second');

  const grills = async (page: string) =>
    (await (await fetch(`${page}api/pages`)).json()).find((p: { name: string }) => p.name === 'Grills');
  assert.equal((await grills(inOne.page)).waiting, 1);
  assert.equal((await grills(inTwo.page)).waiting, 2);
  assert.equal(new URL((await grills(inOne.page)).href, origin).href, inOne.page);
});

test('list prints only the sessions of the repository it runs in', async () => {
  const here = makeRepo(join(scratch, 'list-here'));
  await pushIn(here, 'listed-here');
  await pushIn(makeRepo(join(scratch, 'list-there')), 'listed-there');

  const listed = await runIn(here, 'list');
  assert.match(listed.stdout, /^listed-here\tround 1 open\t/m);
  assert.doesNotMatch(listed.stdout, /listed-there/);
});

test('round refuses the notebook folder and a session of another repository, unless --repo names the owner', async () => {
  const owner = makeRepo(join(scratch, 'stay-first'));
  const other = makeRepo(join(scratch, 'stay-second'));
  const notebook = join(scratch, 'stay-notebook');
  mkdirSync(join(notebook, 'topics'), { recursive: true });
  const dir = join(notebook, 'stays');
  const pushFrom = (cwd: string, id: string, ...args: string[]) =>
    exec({ env: { ...env, AI_NOTEBOOK_PATH: notebook }, cwd }, ['round', dir, roundFile('stays.json', [question(id)]), '--topic', 'stays', ...args]);

  const fromNotebook = await pushFrom(join(notebook, 'topics'), 'a');
  assert.equal(fromNotebook.code, 1);
  assert.match(fromNotebook.stderr, /\$AI_NOTEBOOK_PATH.*--repo/);
  assert.equal(existsSync(dir), false);

  const first = await pushFrom(join(notebook, 'topics'), 'a', '--repo', owner);
  assert.equal(first.code, 0, first.stderr);
  const page = first.stdout.match(/http\S+/)![0].split('#')[0];
  assert.match(page, /\/t\/stay-first-[0-9a-f]{6}\/$/);
  const [shown] = await (await fetch(`${page}api/sessions`)).json();
  assert.equal(shown.repo.split('/').pop(), 'stay-first');

  const fromOther = await pushFrom(other, 'b');
  assert.equal(fromOther.code, 1);
  assert.match(fromOther.stderr, /session .* belongs to tenant "stay-first".*not "stay-second".*--repo/);
  const round = () => JSON.parse(readFileSync(join(dir, 'rounds', '1.json'), 'utf8')).questions.length;
  assert.equal(round(), 1);

  const named = await pushFrom(other, 'b', '--repo', owner);
  assert.equal(named.code, 0, named.stderr);
  assert.equal(round(), 2);
  assert.deepEqual(await topicsAt(page), ['stays']);

  rmSync(owner, { recursive: true });
  const orphaned = await pushFrom(other, 'c');
  assert.equal(orphaned.code, 0, orphaned.stderr);
  assert.equal(round(), 3);
});

/** The first message about a session that an open tab receives. */
async function firstMessage(tab: ReadableStreamDefaultReader<Uint8Array>) {
  let heard = '';
  for (;;) {
    const { value, done } = await tab.read();
    if (done) throw new Error('the tab closed before a message came');
    heard += new TextDecoder().decode(value);
    const message = heard.match(/^data: (\{"session".*\})$/m);
    if (message) return JSON.parse(message[1]);
  }
}

test('a tab of a tenant hears only the rounds of its tenant', { timeout: 10_000 }, async () => {
  const inA = await pushIn(makeRepo(join(scratch, 'tab-a')), 'tab-a-grill');
  const inB = await pushIn(makeRepo(join(scratch, 'tab-b')), 'tab-b-grill');
  const abort = new AbortController();
  const tabOfB = (await fetch(`${inB.page}events`, { signal: abort.signal })).body!.getReader();
  for (const { dir } of [inA, inB]) {
    await call('api/push', { dir, round: { questions: [question('b')] } });
  }
  const { session, kind } = await firstMessage(tabOfB);
  assert.deepEqual({ session, kind }, { session: inB.session, kind: 'round' });
  abort.abort();
});

test('open pages hear of a saved answer, veto and round note, and which page saved it', { timeout: 10_000 }, async () => {
  const { page, session, dir } = await pushIn(makeRepo(join(scratch, 'drafts')), 'drafts-grill');
  await call('api/push', { dir, round: { settled: [{ id: 'S1', decision: 'Keep it' }] } });
  const [{ questions: [{ id }] }] = (await (await call(`api/session?id=${session}`)).json()).rounds;
  const saves: [string, Record<string, unknown>][] = [
    ['draft', { id, selected: [], notes: 'typed', unclear: false }],
    ['veto', { id: 'S1', vetoed: true, reason: '' }],
    ['round-note', { notes: 'for all' }],
  ];
  for (const [path, body] of saves) {
    const abort = new AbortController();
    const tab = (await fetch(`${page}events`, { signal: abort.signal })).body!.getReader();
    assert.equal((await call(`api/${path}`, { session, round: 1, page: 'p1', ...body })).status, 200);
    assert.deepEqual(await firstMessage(tab), { session, kind: 'draft', page: 'p1' }, path);
    abort.abort();
  }
});

test('a save changes only the fields it names, so two pages can each change one', async () => {
  const { session, dir } = await pushIn(makeRepo(join(scratch, 'fields')), 'fields-grill');
  await call('api/push', { dir, round: { settled: [{ id: 'S1', decision: 'Keep it' }] } });
  const round = async () => (await (await call(`api/session?id=${session}`)).json()).rounds[0];
  const { id } = (await round()).questions[0];
  const save = async (path: string, body: Record<string, unknown>) =>
    assert.equal((await call(`api/${path}`, { session, round: 1, ...body })).status, 200);
  const answer = async () => {
    const { selected, notes, unclear } = (await round()).questions[0].draft;
    return { selected, notes, unclear };
  };
  await save('draft', { id, selected: ['Yes'], notes: '', unclear: false, changed: ['selected'] });
  await save('draft', { id, selected: [], notes: 'why', unclear: true, changed: ['notes'] });
  assert.deepEqual(await answer(), { selected: ['Yes'], notes: 'why', unclear: false });
  await save('draft', { id, selected: [], notes: '', unclear: true, changed: ['unclear'] });
  assert.deepEqual(await answer(), { selected: ['Yes'], notes: 'why', unclear: true });
  // A page from before `changed` sends all it holds.
  await save('draft', { id, selected: ['No'], notes: '', unclear: false });
  assert.deepEqual(await answer(), { selected: ['No'], notes: '', unclear: false });

  await save('veto', { id: 'S1', vetoed: true, reason: '', changed: ['vetoed'] });
  await save('veto', { id: 'S1', vetoed: false, reason: 'no', changed: ['reason'] });
  assert.deepEqual((await round()).settled[0].veto, { vetoed: true, reason: 'no' });
});

test('a save made on an answer that another page has replaced is refused and changes nothing', async () => {
  const { session, dir } = await pushIn(makeRepo(join(scratch, 'stale')), 'stale-grill');
  await call('api/push', { dir, round: { settled: [{ id: 'S1', decision: 'Keep it' }] } });
  const round = async () => (await (await call(`api/session?id=${session}`)).json()).rounds[0];
  const { id } = (await round()).questions[0];
  const save = async (path: string, body: Record<string, unknown>) =>
    (await call(`api/${path}`, { session, round: 1, ...body })).status;
  const draft = (notes: string, base?: unknown) =>
    save('draft', { id, selected: [], notes, unclear: false, changed: ['notes'], base });
  const notes = async () => (await round()).questions[0].draft.notes;

  assert.equal(await draft('newer', { notes: [''] }), 200);
  assert.equal(await draft('old', { notes: ['', 'old'] }), 412);
  assert.equal(await notes(), 'newer');
  assert.equal(await draft('mine', { notes: ['newer'] }), 200);
  assert.equal(await notes(), 'mine');
  // A page from before `base` still saves.
  assert.equal(await draft('plain'), 200);
  assert.equal(await notes(), 'plain');

  const veto = (reason: string, base: unknown) =>
    save('veto', { id: 'S1', vetoed: true, reason, changed: ['reason'], base });
  assert.equal(await veto('newer', { reason: [''] }), 200);
  assert.equal(await veto('old', { reason: [''] }), 412);
  assert.equal((await round()).settled[0].veto.reason, 'newer');
  assert.equal(await save('round-note', { notes: 'newer', changed: ['notes'], base: { notes: [''] } }), 200);
  assert.equal(await save('round-note', { notes: 'old', changed: ['notes'], base: { notes: [''] } }), 412);
  assert.equal((await round()).notes, 'newer');
});

test('a grill takes no save that is not newer than the last one of its page, and a Submit sent again with its key succeeds', async () => {
  const dir = join(scratch, 'late-saves');
  await run('round', dir, writeRound('late-saves.json', { questions: [question('a')], settled: [{ id: 'S1', decision: 'Keep it' }] }));
  const { id: session } = (await (await call('api/sessions')).json()).find((s: { dir: string }) => s.dir.endsWith('late-saves'));
  const send = async (path: string, body: Record<string, unknown> = {}) => (await call(`api/${path}`, { session, round: 1, ...body })).status;
  const round = async () => (await (await call(`api/session?id=${session}`)).json()).rounds[0];
  const saved = async () => {
    const { questions: [a], settled: [s], notes } = await round();
    return [a.draft.notes, s.veto.reason, notes];
  };
  const saveAll = async (text: string, by: Record<string, unknown> = {}) => [
    await send('draft', { id: 'a', selected: [], notes: text, ...by }),
    await send('veto', { id: 'S1', vetoed: true, reason: text, ...by }),
    await send('round-note', { notes: text, ...by }),
  ];
  assert.deepEqual(await saveAll('new', { page: 'secret-page', save: 2 }), [200, 200, 200]);
  assert.deepEqual(await saveAll('old', { page: 'secret-page', save: 1 }), [200, 200, 200]);
  assert.deepEqual(await saveAll('same', { page: 'secret-page', save: 2 }), [200, 200, 200]);
  assert.deepEqual(await saved(), ['new', 'new', 'new']);
  await saveAll('other', { page: 'other-page', save: 1 });
  assert.deepEqual(await saved(), ['other', 'other', 'other']);
  // A page from before the numbers saves as it did.
  await saveAll('plain');
  await saveAll('last');
  assert.deepEqual(await saved(), ['last', 'last', 'last']);
  assert.doesNotMatch(JSON.stringify(await round()), /secret-page/);

  assert.equal(await send('submit', { key: 'submit-key-1' }), 200);
  assert.equal(await send('submit', { key: 'submit-key-1' }), 200);
  assert.equal(await send('submit', { key: 'submit-key-2' }), 409);
  assert.equal(await send('submit'), 409);
  assert.equal(await send('abort', { key: 'submit-key-1' }), 409);
  assert.doesNotMatch(JSON.stringify(await round()), /submit-key-1/);
  const waited = await run('wait', dir);
  assert.equal(JSON.parse(waited.stdout).answers[0].notes, 'last');
  for (const { stdout } of [waited, await run('log', dir)]) assert.doesNotMatch(stdout, /submit-key-1|secret-page/);
});

test('a Submit is refused when the page showed another answer than the round holds', async () => {
  const dir = join(scratch, 'seen-submit');
  await run('round', dir, writeRound('seen-submit.json', { questions: [question('a')], settled: [{ id: 'S1', decision: 'Keep it' }] }));
  const { id: session } = (await (await call('api/sessions')).json()).find((s: { dir: string }) => s.dir.endsWith('seen-submit'));
  const send = (path: string, body: Record<string, unknown>) => call(`api/${path}`, { session, round: 1, ...body });
  await send('draft', { id: 'a', selected: ['No'], notes: '' });
  const seen = { notes: '', inputs: { a: { selected: ['No'], notes: '', unclear: false }, S1: { vetoed: false, reason: '' } } };
  const inputs = (id: string, input: object) => ({ ...seen, inputs: { ...seen.inputs, [id]: input } });
  for (const other of [
    { ...seen, notes: 'old' },
    inputs('a', { selected: ['Yes'], notes: '', unclear: false }),
    inputs('S1', { vetoed: true, reason: '' }),
  ]) {
    const refused = await send('submit', { seen: other });
    assert.equal(refused.status, 409);
    assert.match(await refused.text(), /changed on another page/);
  }
  await run('round', dir, writeRound('seen-submit-more.json', { questions: [question('b')] }));
  const unseen = await send('submit', { seen });
  assert.equal(unseen.status, 409);
  assert.match(await unseen.text(), /something was added/);
  const both = inputs('b', { selected: [], notes: '', unclear: false });
  await run('round', dir, writeRound('seen-submit-settled.json', { settled: [{ id: 'S2', decision: 'Drop it' }] }));
  const unseenDecision = await send('submit', { seen: both });
  assert.equal(unseenDecision.status, 409);
  assert.match(await unseenDecision.text(), /something was added/);
  assert.equal((await send('submit', { seen: { ...both, inputs: { ...both.inputs, S2: { vetoed: false, reason: '' } } } })).status, 200);
});

test('a tenant that owns nothing any more is still the current entry of its own pages', async () => {
  const emptied = await pushIn(makeRepo(join(scratch, 'emptied')), 'emptied-grill');
  await call('api/submit', { session: emptied.session, round: 1 });
  await run('wait', emptied.dir);
  await run('done', emptied.dir);
  assert.equal((await call('api/dismiss', { session: emptied.session })).status, 200);

  const entries = await (await fetch(`${emptied.page}api/tenants`)).json();
  const current = entries.filter((t: { current: boolean }) => t.current);
  assert.equal(current.length, 1);
  assert.equal(current[0].name, 'emptied');
  assert.equal(new URL(current[0].href, origin).href, emptied.page);
});

test('a tenant URL does not open what only this machine may do', { skip: !otherLoopback }, async () => {
  const { page } = await pushIn(makeRepo(join(scratch, 'guarded')), 'guarded-grill');
  const elsewhere = page.replace('127.0.0.1', otherLoopback!);
  for (const path of ['push', 'done', 'stop']) {
    const res = await fetch(`${elsewhere}api/${path}`, { method: 'POST', body: '{}' });
    assert.equal(res.status, 403, path);
  }
});

test('the list of tenants names each one, counts what waits there and marks the one of the URL', async () => {
  const inOne = await pushIn(makeRepo(join(scratch, 'menu-one')), 'menu-one-grill');
  await pushIn(makeRepo(join(scratch, 'menu-two')), 'menu-two-grill');
  type Entry = { name: string; href: string; waiting: number; current: boolean };
  const tenants = async (page: string): Promise<Entry[]> =>
    (await (await fetch(`${page}api/tenants`)).json())
      .map((t: Entry) => ({ ...t, href: new URL(t.href, origin).href }));

  const fromOne = await tenants(inOne.page);
  assert.deepEqual(
    fromOne.find((t) => t.name === 'menu-one'),
    { name: 'menu-one', href: inOne.page, waiting: 1, blocked: 0, working: 0, doing: 0, current: true },
  );
  assert.equal(fromOne.find((t) => t.name === 'menu-two')!.current, false);

  const names = fromOne.map((t) => t.name);
  assert.ok(names.indexOf('menu-one') < names.indexOf('menu-two'));
});

/** Starts a grill with one round. `unread` is what the page gets about its answers. */
async function startGrill(topic: string) {
  const dir = join(scratch, topic);
  const push = (id: string) => run('round', dir, roundFile('unread.json', [question(id)]), '--topic', topic);
  await push('one');
  const row = async () => (await (await call('api/sessions')).json()).find((s: { topic: string }) => s.topic === topic);
  const { id: session } = await row();
  const roundPath = (n: number) => join(dir, 'rounds', `${n}.json`);
  return {
    dir, session, push, roundPath,
    unread: async () => (await row()).unread,
    end: (action: 'submit' | 'abort', round: number) => call(`api/${action}`, { session, round }),
    /** Makes a round as old as if it had ended that many seconds ago. */
    age(n: number, seconds: number) {
      const at = Date.now() / 1000 - seconds;
      utimesSync(roundPath(n), at, at);
    },
  };
}

test('a submitted round is unread after 5 seconds, until the command in the message reads it', async () => {
  const grill = await startGrill("Sam's late answers");
  assert.equal(await grill.unread(), null);
  await call('api/draft', { session: grill.session, round: 1, id: 'one', selected: ['No'], notes: 'a secret note' });
  await grill.end('submit', 1);

  const fresh = await grill.unread();
  assert.deepEqual(fresh.late, []);
  assert.ok(fresh.askAgainIn > 3_000 && fresh.askAgainIn <= 5_000, String(fresh.askAgainIn));
  grill.age(1, 4);
  assert.deepEqual((await grill.unread()).late, []);
  const numbers = await (await call('api/tenants')).json();
  grill.age(1, 6);
  const { late, message } = await grill.unread();
  assert.deepEqual(late, [1]);
  assert.doesNotMatch(message, /secret|\bNo\b/);
  assert.deepEqual(await (await call('api/tenants')).json(), numbers);

  const command = message.split('\n').find((line: string) => line.startsWith('grill-page '));
  const PATH = `${join(import.meta.dirname, '..', 'bin')}:${process.env.PATH}`;
  const printed = execFileSync('sh', ['-c', command], { env: { ...env, PATH }, encoding: 'utf8' });
  assert.equal(JSON.parse(printed).answers[0].notes, 'a secret note');
  assert.equal(await grill.unread(), null);
});

test('each unread round of a grill stays unread until a wait reads that round', async () => {
  const grill = await startGrill('two unread');
  await grill.end('submit', 1);
  grill.age(1, 60);
  await grill.push('two');
  assert.deepEqual((await grill.unread()).late, [1]);
  await grill.end('submit', 2);
  assert.deepEqual((await grill.unread()).late, [1]);
  grill.age(2, 60);
  assert.deepEqual((await grill.unread()).late, [1, 2]);
  await run('wait', grill.dir);
  assert.deepEqual((await grill.unread()).late, [2]);
});

test('a round is not unread with a live wait, when aborted, without the record, or in a done grill', async () => {
  const waited = await startGrill('waited');
  const wait = run('wait', waited.dir);
  await waited.end('submit', 1);
  assert.equal((await wait).code, 0);
  assert.equal(await waited.unread(), null);

  const aborted = await startGrill('aborted unread');
  await aborted.end('abort', 1);
  assert.equal(await aborted.unread(), null);

  const older = await startGrill('older version');
  await older.end('submit', 1);
  const { delivered, ...round } = JSON.parse(readFileSync(older.roundPath(1), 'utf8'));
  assert.equal(delivered, false);
  writeFileSync(older.roundPath(1), JSON.stringify(round));
  assert.equal(await older.unread(), null);

  const moved = await startGrill('moved to done');
  await moved.end('submit', 1);
  await call('api/move', { session: moved.session, group: 'done' });
  assert.equal(await moved.unread(), null);
});

test('an abort no wait collected yields to the answers of a later round, for good', async () => {
  const grill = await startGrill('aborted then answered');
  await grill.end('abort', 1);
  await grill.push('two');
  assert.equal((await run('wait', grill.dir)).code, 3, 'the later round is still open');

  const lost = await startGrill('answered after an abort');
  await lost.end('abort', 1);
  await lost.push('two');
  await lost.end('submit', 2);
  const read = await run('wait', lost.dir);
  assert.deepEqual([read.code, JSON.parse(read.stdout).round], [0, 2]);
  await lost.push('three');
  assert.equal((await run('wait', lost.dir, '--timeout', '0')).code, 2);
});

test('the message for two unread rounds says how often to run the command, and that reads both', async () => {
  const grill = await startGrill('read both');
  await grill.end('submit', 1);
  grill.age(1, 60);
  await grill.push('two');
  assert.doesNotMatch((await grill.unread()).message, /times/);
  await grill.end('submit', 2);
  grill.age(2, 4);
  const { late, askAgainIn, message } = await grill.unread();
  assert.deepEqual(late, [1]);
  assert.ok(askAgainIn <= 1_000, `asks in time for the second round, not after ${askAgainIn}`);
  assert.match(message, /Run this command 2 times/);
  const rounds = [await run('wait', grill.dir), await run('wait', grill.dir)].map((r) => JSON.parse(r.stdout).round);
  assert.deepEqual(rounds, [1, 2]);
  assert.equal(await grill.unread(), null);
});

test('a round that cannot be read costs only its own grill the unread line', async () => {
  const broken = await startGrill('broken round');
  await broken.end('submit', 1);
  await broken.push('two');
  writeFileSync(broken.roundPath(1), '{"n": 1,');
  const whole = await startGrill('whole grill');
  await whole.end('submit', 1);
  whole.age(1, 60);
  assert.equal((await call('api/sessions')).status, 200);
  assert.equal(await broken.unread(), null);
  assert.deepEqual((await whole.unread()).late, [1]);
});

test('a round shows copies of its pictures, serves only those, and log names them by their labels', async () => {
  const dir = join(scratch, 'pictures');
  const file = join(scratch, 'after.png');
  const context = [{ image: file, label: 'After, at 390px' }, { label: 'code', code: 'x' }];
  writeFileSync(file, png(30, 20, 1));
  const pushed = await run('round', dir, roundFile('pic.json', [question('look', { context })]), '--topic', 'pictures');
  assert.equal(pushed.code, 0, pushed.stderr);
  writeFileSync(file, png(30, 20, 2));
  await run('round', dir, roundFile('pic2.json', [question('again', { context }), question('without')]), '--topic', 'pictures');
  rmSync(file);

  const session = await sessionFor('pictures');
  const { rounds: [round] } = await (await call(`api/session?id=${session}`)).json();
  for (const [i, shade] of [1, 2].entries()) {
    const { caption, picture } = round.questions[i].context[0];
    assert.deepEqual([caption, picture.width, picture.height], ['After, at 390px', 30, 20]);
    const res = await fetch(new URL(picture.href, base));
    assert.equal(res.headers.get('content-type'), 'image/png');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), png(30, 20, shade));
  }
  const stored = JSON.parse(readFileSync(join(dir, 'rounds', '1.json'), 'utf8'));
  assert.deepEqual(stored.questions[2].context, []);
  assert.ok(!JSON.stringify(stored).includes(file));

  const status = async (query: Record<string, string>) => (await call(`api/picture?${new URLSearchParams(query)}`)).status;
  const name = stored.questions[0].context[0].image;
  assert.equal(await status({ session, name }), 200);
  assert.equal(await status({ session, name: '../rounds/1.json' }), 404);
  await run('round', join(scratch, 'pictures-other'), roundFile('pic3.json', [question('a')]), '--topic', 'pictures-other');
  assert.equal(await status({ session: await sessionFor('pictures-other'), name }), 404);
  assert.equal(await status({ session: 'none', name }), 404);

  await call('api/submit', { session, round: 1 });
  assert.match((await run('log', dir)).stdout, /^Question look\?\n\n- Picture: After, at 390px\n- Choice: skipped/m);
});

test('a round plays copies of its sounds and videos, in parts, and log names them by their labels', async () => {
  const dir = join(scratch, 'media');
  const [audio, video] = [join(scratch, 'mix.wav'), join(scratch, 'motion.mp4')];
  writeFileSync(audio, wav(1));
  writeFileSync(video, MP4);
  const context = [{ audio, label: 'The mix' }, { video, label: 'The motion' }];
  const pushed = await run('round', dir, roundFile('media.json', [question('hear', { context })]), '--topic', 'media');
  assert.deepEqual([pushed.code, pushed.stderr], [0, '']);
  rmSync(audio);
  rmSync(video);
  const session = await sessionFor('media');
  const { rounds: [round] } = await (await call(`api/session?id=${session}`)).json();
  const [heard, seen] = round.questions[0].context;
  assert.deepEqual([heard.caption, seen.caption, seen.video.width, seen.video.height], ['The mix', 'The motion', 320, 180]);
  for (const [href, type, content] of [[heard.audio.href, 'audio/wav', wav(1)], [seen.video.href, 'video/mp4', MP4]] as const) {
    const res = await fetch(new URL(href, base), { headers: { range: 'bytes=8-19' } });
    assert.deepEqual([res.status, res.headers.get('content-type')], [206, type]);
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), content.subarray(8, 20));
  }
  await call('api/submit', { session, round: 1 });
  assert.match((await run('log', dir)).stdout, /^Question hear\?\n\n- Sound: The mix\n- Video: The motion\n- Choice: skipped/m);
});

test('a round shows a copy of an HTML file for as long as its session is there', async () => {
  const dir = join(scratch, 'shown');
  const html = join(scratch, 'list.html');
  const content = '<!doctype html><title>List</title>';
  writeFileSync(html, content);
  const pushed = await run('round', dir, roundFile('shown.json', [question('try', { context: [{ html, label: 'The list' }] })]), '--topic', 'shown');
  assert.deepEqual([pushed.code, pushed.stderr], [0, '']);
  rmSync(html);
  const session = await sessionFor('shown');
  const { rounds: [round] } = await (await call(`api/session?id=${session}`)).json();
  const { caption, html: { href } } = round.questions[0].context[0];
  assert.equal(caption, 'The list');
  const shown = async () => {
    const res = await fetch(new URL(href, base));
    return [res.status, await res.text()];
  };
  assert.deepEqual(await shown(), [200, content]);
  await call('api/submit', { session, round: 1 });
  assert.match((await run('log', dir)).stdout, /^Question try\?\n\n- HTML file: The list\n- Choice: skipped/m);
  assert.equal((await run('wait', dir, '--timeout', '0')).code, 0);
  assert.equal((await run('done', dir)).code, 0);
  assert.deepEqual(await shown(), [200, content]);
  assert.equal((await call('api/dismiss', { session })).status, 200);
  assert.deepEqual(await shown(), [404, 'no such file']);
});

test('a round that was good before there were pictures still is', async () => {
  const context = [{ label: 'code', code: 'x', image: 'none' }];
  const file = roundFile('before-pictures.json', [question('a', { images: 'none', context })]);
  const { code, stderr } = await run('round', join(scratch, 'before-pictures'), file);
  assert.equal(code, 0, stderr);
});

test('a bad picture is refused with its question and field, and starts no round', async () => {
  const dir = join(scratch, 'bad-picture');
  const context = [{ image: join(scratch, 'nowhere.png'), label: 'x' }];
  const { code, stderr } = await run('round', dir, roundFile('bad-pic.json', [question('a', { context })]));
  assert.equal(code, 1);
  assert.match(stderr, /questions\[0\] \("a"\)\.context\[0\]\.image: no file .*nowhere\.png/);
  assert.equal(existsSync(dir), false);
});

test('a diff that is too long is refused with its question and field, and starts no round', async () => {
  const dir = join(scratch, 'long-diff');
  const context = [{ label: 'x', diff: '+a\n'.repeat(401) }];
  const { code, stderr } = await run('round', dir, roundFile('long-diff.json', [question('a', { context })]));
  assert.equal(code, 1);
  assert.match(stderr, /questions\[0\] \("a"\)\.context\[0\]\.diff has 401 lines, over the limit of 400/);
  assert.equal(existsSync(dir), false);
});

test('a corrupt round JSON in one session does not break listing or viewing healthy sessions', async (t) => {
  const goodDir = join(scratch, 'corrupt-grill-good');
  const badDir = join(scratch, 'corrupt-grill-bad');
  assert.equal((await run('round', goodDir, roundFile('cg-good.json', [question('a')]), '--topic', 'healthy-grill')).code, 0);
  assert.equal((await run('round', badDir, roundFile('cg-bad.json', [question('a')]), '--topic', 'broken-grill')).code, 0);

  const badRoundPath = join(badDir, 'rounds', '1.json');
  const original = readFileSync(badRoundPath, 'utf8');
  t.after(() => writeFileSync(badRoundPath, original));
  writeFileSync(badRoundPath, '{"n":1,"questions":');

  const sessionsRes = await call('api/sessions');
  assert.equal(sessionsRes.status, 200);
  const sessions = await sessionsRes.json();
  assert.ok(sessions.some((s: { topic: string }) => s.topic === 'healthy-grill'));
  const tenantsRes = await call('api/tenants');
  assert.equal(tenantsRes.status, 200);
  for (const { href } of await tenantsRes.json()) {
    assert.equal((await fetch(new URL('api/pages', new URL(href, origin)))).status, 200, href);
  }

  const goodId = await sessionFor('healthy-grill');
  assert.equal((await call(`api/session?id=${goodId}`)).status, 200);

  // A session whose round JSON is damaged is not trapped active: the user can move it to done and dismiss it.
  const badId = await sessionFor('broken-grill');
  assert.equal((await call('api/move', { session: badId, group: 'done' })).status, 200);
  assert.equal((await call('api/dismiss', { session: badId })).status, 200);
  const afterDismiss = await (await call('api/sessions')).json();
  assert.equal(afterDismiss.some((s: { topic: string }) => s.topic === 'broken-grill'), false);
});

test('excerpt rejects invalid or oversized highlight ranges and refuses FIFOs, directories, and >2MB files without blocking', async () => {
  const file = join(scratch, 'excerpt-ok.txt');
  writeFileSync(file, 'line 1\nline 2\n');

  for (const highlight of ['0', '5-3', '1-401', '1-200,201-401']) {
    const dir = join(scratch, `bad-hl-${highlight}`);
    const f = roundFile(`bad-hl-${highlight}.json`, [question('a', { context: [{ path: file, highlight }] })]);
    const res = await run('round', dir, f, '--topic', `bad-hl-${highlight}`);
    assert.equal(res.code, 1, `expected reject for highlight=${highlight}`);
  }

  // Exact boundary (400 lines) is accepted.
  const okDir = join(scratch, 'hl-400');
  const okRes = await run(
    'round',
    okDir,
    roundFile('hl-400.json', [question('a', { context: [{ path: file, highlight: '1-400' }] })]),
    '--topic',
    'hl-400',
  );
  assert.equal(okRes.code, 0, okRes.stderr);

  // FIFO, directory, and >2MB file return error cards instead of hanging or OOMing.
  const fifo = join(scratch, 'excerpt-fifo');
  execFileSync('mkfifo', [fifo]);
  const folder = join(scratch, 'excerpt-folder');
  mkdirSync(folder);
  const huge = join(scratch, 'excerpt-huge.txt');
  writeFileSync(huge, Buffer.alloc(2 * 1024 * 1024 + 1, 'x'));

  const specialDir = join(scratch, 'excerpt-special');
  const missing = join(scratch, 'excerpt-missing.txt');
  const pushed = await run(
    'round',
    specialDir,
    roundFile('excerpt-special.json', [question('a', {
      context: [{ path: fifo }, { path: folder }, { path: huge }, { path: missing }],
    })]),
    '--topic',
    'excerpt-special',
  );
  assert.equal(pushed.code, 0, pushed.stderr);

  const id = await sessionFor('excerpt-special');
  const res = await call(`api/session?id=${id}`);
  assert.equal(res.status, 200);
  const body = await res.json();
  const [cFifo, cDir, cHuge, cMissing] = body.rounds[0].questions[0].context;
  assert.match(cFifo.error, /not a regular file/);
  assert.match(cDir.error, /not a regular file/);
  assert.match(cHuge.error, /over .* bytes/);
  assert.match(cMissing.error, /ENOENT/);
});

test('unclear strips selected to [] in wait output and api/close rejects proxied requests', async () => {
  const dir = join(scratch, 'unclear-strips');
  const pushed = await run(
    'round',
    dir,
    roundFile('unclear-strips.json', [question('gate', { escalated: true })]),
    '--topic',
    'unclear-strips',
  );
  assert.equal(pushed.code, 0, pushed.stderr);
  const session = await sessionFor('unclear-strips');

  // Proxied requests cannot close a round regardless of which forwarding header is sent.
  for (const [header, value] of [
    ['x-forwarded-for', '203.0.113.10'],
    ['forwarded', 'for=203.0.113.10;proto=https'],
    ['x-forwarded-proto', 'https'],
    ['x-forwarded-host', 'example.com'],
  ] as const) {
    const res = await call('api/close', { session, round: 1 }, { [header]: value });
    assert.equal(res.status, 403, header);
  }

  // Picking Yes and marking Explain this must strip selected to [] on wait.
  assert.equal((await call('api/draft', {
    session, round: 1, id: 'gate', selected: ['Yes'], notes: 'need details', unclear: true,
  })).status, 200);
  assert.equal((await call('api/submit', { session, round: 1 })).status, 200);

  const answers = JSON.parse((await run('wait', dir)).stdout);
  assert.deepEqual(answers.answers[0].selected, []);
  assert.equal(answers.answers[0].unclear, true);
  assert.equal(answers.answers[0].notes, 'need details');
});

test('grill-page wait claims atomically, never replays delivered rounds, and guards duplicate waiters', async (t) => {
  const { dir, session } = await startSession('atomic-wait', 'a');
  await call('api/draft', { session, round: 1, id: 'a', selected: ['Yes'], notes: 'first' });
  await call('api/submit', { session, round: 1 });

  // Atomic .delivered claiming: only one claimRound call wins round 1.
  const firstClaim = claimRound(dir);
  const secondClaim = claimRound(dir);
  assert.equal(firstClaim?.n, 1);
  assert.equal(secondClaim, null);
  assert.ok(existsSync(join(dir, 'rounds', '1.delivered')));

  // Repeat wait on an already-delivered round does NOT replay round 1; it waits for a new round.
  const repeat = await run('wait', dir, '--timeout=0.1');
  assert.equal(repeat.code, 2);
  assert.equal(repeat.stdout, '');
  assert.match(repeat.stderr, /round 1 was already delivered; waiting for a new round/);

  // A live waiter blocks a duplicate waiter unless --replace is passed, and receives round 2 once submitted.
  const firstWait = spawn(process.execPath, [cli, 'wait', dir], {
    env: { ...env, HC_TERMINAL_ID: 't-grill-1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => firstWait.kill('SIGKILL'));
  const firstOut: string[] = [];
  firstWait.stdout.on('data', (chunk) => firstOut.push(String(chunk)));
  const firstExited = new Promise<number | null>((resolve) => firstWait.once('exit', resolve));

  // Wait until the waiter record file exists on disk instead of racing duplicate CLI calls.
  const waiters = join(env.AGENT_PAGES_HOME, 'waiters');
  const hasWaiterFile = () =>
    existsSync(waiters) &&
    readdirSync(waiters, { recursive: true, encoding: 'utf8' }).some((f) => f.endsWith(`${firstWait.pid}.json`));
  const deadline = Date.now() + 5_000;
  while (!hasWaiterFile()) {
    assert.ok(Date.now() < deadline, 'firstWait left no waiter record');
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.equal(firstWait.exitCode, null);

  const dup = await run('wait', dir, '--timeout=0');
  assert.equal(dup.code, 1);
  assert.match(dup.stderr, new RegExp(`a wait already runs on this session: pid ${firstWait.pid} \\(t-grill-1\\)`));

  // Bad --timeout fails BEFORE --replace can kill the healthy live waiter.
  const badReplace = await run('wait', dir, '--replace', '--timeout=bad');
  assert.equal(badReplace.code, 64);
  assert.equal(firstWait.exitCode, null);

  // --replace terminates firstWait and takes over to receive round 2.
  const replaced = run('wait', dir, '--replace', '--timeout=15');
  assert.notEqual(await firstExited, 0);
  assert.equal(firstOut.join(''), '');

  await run('round', dir, roundFile('atomic-wait-2.json', [question('b')]));
  await call('api/draft', { session, round: 2, id: 'b', selected: ['No'], notes: 'second' });
  await call('api/submit', { session, round: 2 });

  const got = await replaced;
  assert.equal(got.code, 0, got.stderr);
  assert.equal(JSON.parse(got.stdout).round, 2);
  assert.deepEqual(JSON.parse(got.stdout).answers[0].selected, ['No']);
});

test('grill-page log renders referenced attachments and parseRound checks questions+settled ID uniqueness together', async () => {
  // Duplicate ID across questions and settled in round 1 is rejected.
  const dupeRes = await run(
    'round',
    join(scratch, 'dupe-qs'),
    writeRound('dupe-qs.json', {
      questions: [question('shared')],
      settled: [{ id: 'shared', decision: 'Keep it' }],
    }),
  );
  assert.equal(dupeRes.code, 1);
  assert.match(dupeRes.stderr, /id "shared" appears twice/);

  // roundLog renders only referenced attachments (matching ea/log.mts).
  const { dir, session } = await startSession('log-attach', 'a');
  const a1 = await (await fetch(`${base}api/attach?session=${session}&round=1&id=a&name=shot.png`, {
    method: 'POST',
    headers: { 'content-type': 'image/png', origin },
    body: new Uint8Array([137, 80, 78, 71]),
  })).json();
  const a2 = await (await fetch(`${base}api/attach?session=${session}&round=1&id=a&name=dropped.txt`, {
    method: 'POST',
    headers: { 'content-type': 'text/plain', origin },
    body: 'unused',
  })).json();
  assert.equal((await call('api/draft', {
    session, round: 1, id: 'a', selected: ['Yes'], notes: `see ${a1.marker}`,
  })).status, 200);
  assert.equal((await call('api/submit', { session, round: 1 })).status, 200);

  const logged = await run('log', dir);
  assert.equal(logged.code, 0, logged.stderr);
  assert.ok(logged.stdout.includes(`- Attachment: ${a1.marker} (\`${a1.path}\`)`), logged.stdout);
  assert.ok(!logged.stdout.includes(a2.marker), 'unreferenced attachment must be excluded from log');
});
