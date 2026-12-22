import { execFile } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';

const cli = join(import.meta.dirname, '..', 'cos-page', 'cli.mts');
const scratch = mkdtempSync(join(tmpdir(), 'cos-page-test-'));
const fakeBin = join(scratch, 'bin');
mkdirSync(fakeBin);
writeFileSync(join(fakeBin, 'open'), '#!/bin/sh\n');
chmodSync(join(fakeBin, 'open'), 0o755);
const env = {
  ...process.env,
  COS_PAGE_HOME: join(scratch, 'home'),
  PATH: `${fakeBin}:${process.env.PATH}`,
};

type Run = { code: number; stdout: string; stderr: string };

function run(...args: string[]): Promise<Run> {
  return new Promise((resolve) => {
    execFile(process.execPath, [cli, ...args], { env }, (err, stdout, stderr) => {
      const code = err ? (typeof err.code === 'number' ? err.code : 1) : 0;
      resolve({ code, stdout, stderr });
    });
  });
}

const question = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  question: `Question ${id}?`,
  options: [{ label: 'Yes', recommended: true }, { label: 'No' }],
  ...extra,
});

const workstream = (extra: Record<string, unknown> = {}) => ({
  id: 'api',
  name: 'API',
  status: 'waiting-on-you',
  headline: 'It waits.',
  actions: [{ id: 'send', text: 'Send it.' }],
  concerns: [{ id: 'risk', level: 'high', title: 'A risk', proposal: 'Fix it.' }],
  questions: [question('gate', { escalated: true }), question('plain')],
  ...extra,
});

/** Pushes a brief to a desk and returns the desk's URL. */
async function push(dir: string, ...workstreams: unknown[]): Promise<string> {
  const file = join(scratch, 'brief.json');
  writeFileSync(file, JSON.stringify({
    title: 'Brief', asOf: '2026-01-02T03:04:05Z', summary: 'All is well.', workstreams,
  }));
  const { code, stdout, stderr } = await run('brief', dir, file);
  if (code !== 0) throw new Error(stderr);
  return stdout.split('\n')[0];
}

async function post(url: string, path: string, body: unknown): Promise<number> {
  const res = await fetch(`${url}api/${path}`, { method: 'POST', body: JSON.stringify(body) });
  return res.status;
}

const view = async (url: string) => (await fetch(`${url}api/view`)).json();
const wait = (dir: string) => run('wait', dir, '--timeout', '0');

after(async () => {
  await run('stop');
  rmSync(scratch, { recursive: true, force: true });
});

test('a submission holds only the answered items and reaches exactly one wait', async () => {
  const dir = join(scratch, 'submit');
  const url = await push(dir, workstream(), workstream({ id: 'other' }));
  assert.equal((await wait(dir)).code, 2);

  await post(url, 'draft', { brief: 1, key: 'api/gate', picked: ['No'], notes: 'not yet' });
  await post(url, 'draft', { brief: 1, key: 'api/risk', picked: ['Leave it'], notes: '' });
  await post(url, 'note', { notes: 'first' });
  assert.equal(await post(url, 'submit', { brief: 1 }), 200);
  await post(url, 'draft', { brief: 1, key: 'other/send', picked: [], notes: 'tomorrow' });
  assert.equal(await post(url, 'submit', { brief: 1 }), 200);
  assert.equal(await post(url, 'submit', { brief: 1 }), 400);

  const { submittedAt, ...first } = JSON.parse((await wait(dir)).stdout);
  assert.ok(!Number.isNaN(Date.parse(submittedAt)));
  assert.deepEqual(first, {
    notes: 'first',
    workstreams: [{
      id: 'api',
      answers: [{ id: 'gate', escalated: true, selected: ['No'], notes: 'not yet', skipped: false }],
      concerns: [{ id: 'risk', response: 'Leave it', notes: '' }],
      actions: [],
    }],
  });

  const racers = await Promise.all([wait(dir), wait(dir), wait(dir)]);
  assert.deepEqual(racers.map((r) => r.code).sort(), [0, 2, 2]);
  const second = JSON.parse(racers.find((r) => r.code === 0)!.stdout);
  assert.equal(second.notes, '');
  assert.deepEqual(second.workstreams, [{
    id: 'other',
    answers: [],
    concerns: [],
    actions: [{ id: 'send', done: false, notes: 'tomorrow' }],
  }]);
  const stored = JSON.parse(readFileSync(join(dir, 'submissions', '1.json'), 'utf8'));
  assert.equal(stored.submission.notes, 'first');
});

test('a new brief keeps notes, clears picks on reworded items and reopens reworded sent items', async () => {
  const dir = join(scratch, 'replace');
  const url = await push(dir, workstream());
  await post(url, 'draft', { brief: 1, key: 'api/risk', picked: ['Do it'], notes: '' });
  await post(url, 'draft', { brief: 1, key: 'api/plain', picked: ['Yes'], notes: '' });
  await post(url, 'submit', { brief: 1 });
  await post(url, 'draft', { brief: 1, key: 'api/gate', picked: ['Yes'], notes: 'half' });
  await post(url, 'draft', { brief: 1, key: 'api/send', picked: ['Done'], notes: '' });

  await push(dir, workstream({
    questions: [
      question('gate', { escalated: true, question: 'Something else?' }),
      question('plain', { question: 'Reworded?' }),
    ],
  }));
  const after = await view(url);
  assert.deepEqual(after.drafts, {
    'api/gate': { picked: [], notes: 'half' },
    'api/send': { picked: ['Done'], notes: '' },
  });
  assert.deepEqual(Object.keys(after.sent), ['api/risk']);

  const stale = { brief: 1, key: 'api/gate', picked: ['Yes'], notes: '' };
  assert.equal(await post(url, 'draft', stale), 409);
  assert.equal(await post(url, 'submit', { brief: 1 }), 409);
});

test('a bad brief is refused with the workstream and field, and the old one stays', async () => {
  const dir = join(scratch, 'invalid');
  const url = await push(dir, workstream());
  await assert.rejects(push(dir, workstream({ status: 'paused' })), /workstream "api": status must be one of/);
  await assert.rejects(
    push(dir, workstream({ questions: [question('risk')] })),
    /workstream "api": id "risk" appears twice/,
  );
  await assert.rejects(
    push(dir, workstream({ actions: [{ id: 'send' }] })),
    /workstream "api": actions\[0\] \("send"\)\.text/,
  );
  assert.equal((await view(url)).n, 1);
});

test('only the files a brief lists as sources are served', async () => {
  const dir = join(scratch, 'sources');
  const listed = join(scratch, 'listed.md');
  const secret = join(scratch, 'secret.md');
  writeFileSync(listed, '# Listed');
  writeFileSync(secret, 'secret');
  const url = await push(dir, workstream({ sources: [{ label: 'Listed', path: listed }] }));
  const source = (path: string) => fetch(`${url}api/source?path=${encodeURIComponent(path)}`);
  assert.equal(await (await source(listed)).text(), '# Listed');
  assert.equal((await source(secret)).status, 404);
});

test('a write is taken from the address the page was served on, and from no other site', async () => {
  const url = await push(join(scratch, 'origin'), workstream());
  // fetch sets Host itself; node:http sends the one it is given.
  const note = (headers: Record<string, string>) =>
    new Promise<number | undefined>((resolve, reject) => {
      request(`${url}api/note`, { method: 'POST', headers }, (res) => resolve(res.statusCode))
        .on('error', reject)
        .end('{"notes":"hi"}');
    });
  assert.equal(await note({ host: '192.168.1.20:62000', origin: 'http://192.168.1.20:62000' }), 200);
  assert.equal(await note({ origin: 'http://evil.example' }), 403);
});

// Only an address other than 127.0.0.1 shows the refusal, and a connection to the
// machine's own LAN address can hang behind a firewall, so use a second loopback one.
const otherLoopback = Object.values(networkInterfaces())
  .flatMap((addresses) => addresses ?? [])
  .find((a) => a.family === 'IPv4' && a.internal && a.address !== '127.0.0.1')?.address;

test('a brief is taken only from this machine', { skip: !otherLoopback }, async () => {
  const url = await push(join(scratch, 'local-only'), workstream());
  const elsewhere = url.replace('127.0.0.1', otherLoopback!);
  assert.equal((await fetch(`${elsewhere}api/view`)).status, 200);
  const server = new URL('..', elsewhere).href;
  assert.equal(await post(server, 'push', { dir: join(scratch, 'local-only'), brief: {} }), 403);
});
