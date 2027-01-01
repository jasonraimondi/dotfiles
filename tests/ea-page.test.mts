import { execFile, execFileSync, spawn } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { pastAnswers } from '../agent-pages/ea/log.mts';
import { clipboardTypes } from '../agent-pages/message.mjs';
import { lanHost } from '../agent-pages/store.mts';
import { guardScratch } from './page-harness.mts';
import { MP4, wav } from './media-files.mts';
import { png } from './picture-files.mts';
import { addWorktree, makeRepo, setOrigin } from './scratch-repo.mts';

const pages = join(import.meta.dirname, '..', 'agent-pages');
const cli = join(pages, 'ea', 'cli.mts');
const grillCli = join(pages, 'grill', 'cli.mts');
const scratch = mkdtempSync(join(tmpdir(), 'ea-page-test-'));
const guarded = guardScratch(scratch);
const fakeBin = join(scratch, 'bin');
mkdirSync(fakeBin);
writeFileSync(join(fakeBin, 'open'), '#!/bin/sh\n');
chmodSync(join(fakeBin, 'open'), 0o755);
symlinkSync('/usr/bin/false', join(fakeBin, 'hc'));
const env = {
  ...process.env,
  AGENT_PAGES_HOME: join(scratch, 'home'),
  AGENT_PAGES_HOST: '127.0.0.1',
  AGENT_PAGES_URL: '',
  AGENT_PAGES_PORT: '0',
  PATH: `${fakeBin}:${process.env.PATH}`,
};

type Run = { code: number; stdout: string; stderr: string };

const run = (...args: string[]) => runCli(cli, {}, ...args);

function runCli(file: string, extra: Record<string, string>, ...args: string[]): Promise<Run> {
  return exec(file, { env: { ...env, ...extra } }, args);
}

function exec(file: string, options: { env: NodeJS.ProcessEnv; cwd?: string; timeout?: number }, args: string[]): Promise<Run> {
  return new Promise((resolve) => {
    execFile(process.execPath, [file, ...args], options, (err, stdout, stderr) => {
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
const push = (dir: string, ...workstreams: unknown[]) => pushIn(undefined, dir, ...workstreams);

/** Pushes a brief as an EA whose working directory is `cwd`. */
async function pushIn(cwd: string | undefined, dir: string, ...workstreams: unknown[]): Promise<string> {
  const file = join(scratch, 'brief.json');
  writeFileSync(file, JSON.stringify({
    title: 'Brief', asOf: '2026-01-02T03:04:05Z', summary: 'All is well.', workstreams,
  }));
  const { code, stdout, stderr } = await exec(cli, { env, cwd }, ['brief', dir, file]);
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
  try {
    await run('stop');
  } finally {
    await guarded.stop();
  }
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
    n: 1,
    brief: 1,
    notes: 'first',
    workstreams: [{
      id: 'api',
      answers: [{ id: 'gate', escalated: true, selected: ['No'], notes: 'not yet', skipped: false }],
      concerns: [{ id: 'risk', response: 'Leave it', notes: '' }],
      actions: [],
    }],
  });

  const racers = await Promise.all([wait(dir), wait(dir), wait(dir)]);
  assert.equal(racers.filter((r) => r.code === 0).length, 1);
  assert.ok(racers.every((r) => r.code === 0 || r.code === 1 || r.code === 2));
  const second = JSON.parse(racers.find((r) => r.code === 0)!.stdout);
  assert.equal(second.n, 2);
  assert.equal(second.brief, 1);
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

test('a save that is not newer than the last one of its page changes nothing, also after Submit, a push and a restart', async () => {
  const dir = join(scratch, 'late-saves');
  let url = await push(dir, workstream());
  const save = (path: string, body: Record<string, unknown>) => post(url, path, { brief: 1, ...body });
  const gate = (picked: string[], by: Record<string, unknown> = {}) =>
    save('draft', { key: 'api/gate', picked, notes: '', changed: ['picked'], base: { picked: [[], ['Yes'], ['No']] }, ...by });
  const note = (notes: string, by: Record<string, unknown> = {}) =>
    save('note', { notes, changed: ['notes'], base: { notes: ['', 'first', 'second'] }, ...by });
  const saved = async () => {
    const { drafts, notes } = await view(url);
    return { picked: drafts['api/gate']?.picked ?? [], notes };
  };

  await gate(['Yes'], { page: 'one', save: 2 });
  await note('second', { page: 'one', save: 4 });
  assert.equal(await gate(['No'], { page: 'one', save: 1 }), 200);
  assert.equal(await gate(['No'], { page: 'one', save: 2 }), 200);
  assert.equal(await note('first', { page: 'one', save: 3 }), 200);
  assert.deepEqual(await saved(), { picked: ['Yes'], notes: 'second' });
  // The numbers of one page or item say nothing about another.
  await gate(['No'], { page: 'two', save: 1 });
  await save('draft', { key: 'api/risk', picked: ['Leave it'], notes: '', page: 'one', save: 1 });
  assert.deepEqual(await saved(), { picked: ['No'], notes: 'second' });
  assert.deepEqual((await view(url)).drafts['api/risk'].picked, ['Leave it']);
  // A refused save was not taken, so the page may send it again.
  assert.equal(await gate(['Yes'], { page: 'one', save: 5, base: { picked: [[]] } }), 409);
  assert.equal(await gate(['Yes'], { page: 'one', save: 5 }), 200);
  assert.deepEqual((await saved()).picked, ['Yes']);

  assert.equal(await save('submit', {}), 200);
  await gate(['Yes'], { page: 'one', save: 5 });
  await note('second', { page: 'one', save: 4 });
  assert.deepEqual(await saved(), { picked: [], notes: '' });
  await push(dir, workstream({ headline: 'Pushed.' }));
  await run('stop');
  url = await push(dir, workstream({ headline: 'Restarted.' }));
  await gate(['Yes'], { brief: 3, page: 'one', save: 5 });
  await note('second', { page: 'one', save: 4 });
  assert.deepEqual(await saved(), { picked: [], notes: '' });

  // A page from before the numbers saves as it did.
  await gate(['Yes'], { brief: 3 });
  await gate(['No'], { brief: 3 });
  await note('first');
  await note('second');
  assert.deepEqual(await saved(), { picked: ['No'], notes: 'second' });
});

test('a Submit sent again with its key makes no second submission, and agents do not see the key', async () => {
  const dir = join(scratch, 'submit-key');
  const url = await push(dir, workstream());
  const key = 'submit-key-1';
  const submit = (body: Record<string, unknown> = {}) => fetch(`${url}api/submit`, { method: 'POST', body: JSON.stringify({ brief: 1, ...body }) });
  await post(url, 'draft', { brief: 1, key: 'api/gate', picked: ['No'], notes: '' });
  assert.deepEqual((await view(url)).submitKeys, []);
  const first = await submit({ key });
  assert.equal(first.status, 200);
  await push(dir, workstream({ headline: 'Pushed.' }));
  const again = await submit({ key });
  assert.equal(again.status, 200);
  assert.deepEqual(await again.json(), await first.json());
  assert.deepEqual(readdirSync(join(dir, 'submissions')).filter((f) => f.endsWith('.json')), ['1.json']);
  assert.deepEqual((await view(url)).submitKeys, [key]);
  assert.equal((await submit({ brief: 2, key: 'submit-key-2' })).status, 400);
  assert.equal((await submit({ brief: 2, key: 'no' })).status, 400);

  // An older page sends no key.
  await post(url, 'draft', { brief: 2, key: 'api/risk', picked: ['Leave it'], notes: '', page: 'secret-page', save: 1 });
  assert.equal((await submit({ brief: 2 })).status, 200);
  assert.equal((await submit({ brief: 2 })).status, 400);
  assert.deepEqual((await view(url)).submitKeys, [key]);

  for (const { stdout } of [await run('next', dir), await wait(dir), await run('log', dir), await run('next', dir)]) {
    assert.notEqual(stdout, '');
    assert.doesNotMatch(stdout, /submit-key-1|secret-page/);
  }
});

test('a new brief keeps notes, clears picks on reworded items and reopens reworded sent items', async () => {
  const dir = join(scratch, 'replace');
  const url = await push(dir, workstream());
  await post(url, 'draft', { brief: 1, key: 'api/risk', picked: ['Agree'], notes: '' });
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
  const url = await push(dir, workstream({
    sources: [{ label: 'Listed', path: listed }, { label: 'PR 7', url: 'https://github.com/acme/widgets/pull/7' }],
  }));
  assert.equal((await view(url)).workstreams[0].sources[1].href, 'https://github.com/acme/widgets/pull/7');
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
  assert.equal(await note({ host: 'pages.example', origin: 'https://pages.example' }), 200);
  assert.equal(await note({ origin: 'http://evil.example' }), 403);
  assert.equal(await note({ host: 'pages.example', origin: 'https://evil.example' }), 403);
  assert.equal(await note({ host: 'pages.example', origin: 'null' }), 403);
});

test('a request that came through a proxy on this machine may not push a brief or stop the server', async () => {
  const url = await push(join(scratch, 'proxied'), workstream());
  const root = new URL('../../../..', url).href;
  const proxied = { method: 'POST', headers: { 'x-forwarded-for': '192.0.2.10' }, body: '{}' };
  assert.equal((await fetch(`${root}ea/api/push`, proxied)).status, 403);
  assert.equal((await fetch(`${root}api/stop`, proxied)).status, 403);
  assert.equal((await fetch(`${url}api/view`, { headers: proxied.headers })).status, 200);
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

test('a brief and an open give the address other devices use, and the push stays on this machine', async () => {
  const dir = join(scratch, 'lan');
  const local = await push(dir, workstream());
  const lan = local.replace('127.0.0.1', '192.0.2.7');
  const elsewhere = { AGENT_PAGES_HOST: '192.0.2.7' };

  const pushed = await runCli(cli, elsewhere, 'brief', dir, join(scratch, 'brief.json'));
  assert.equal(pushed.code, 0, pushed.stderr);
  assert.equal(pushed.stdout.split('\n')[0], lan);
  assert.equal((await view(local)).n, 2);

  const opened = await runCli(cli, elsewhere, 'open', dir);
  assert.equal(opened.stdout.split('\n')[0], lan);
});

test('a brief and an open print each address once, the public one first', async () => {
  const dir = join(scratch, 'addresses');
  const local = await push(dir, workstream());
  const { port, pathname } = new URL(local);
  const pub = `https://pages.example.com${pathname}`;
  const lan = `http://192.0.2.7:${port}${pathname}`;
  const addresses = async (extra: Record<string, string>, ...args: string[]) => {
    const { code, stdout, stderr } = await runCli(cli, extra, ...args);
    assert.equal(code, 0, stderr);
    return { lines: stdout.split('\n').filter((line) => line.includes('http')), stderr };
  };
  const everywhere = { AGENT_PAGES_HOST: '192.0.2.7', AGENT_PAGES_URL: 'https://pages.example.com/' };
  const all = [pub, `On this network only: ${lan}`, `On this machine only: ${local}`];

  assert.deepEqual((await addresses(everywhere, 'brief', dir, join(scratch, 'brief.json'))).lines, all);
  assert.deepEqual((await addresses(everywhere, 'open', dir)).lines, all);

  const noLan = { AGENT_PAGES_URL: 'https://pages.example.com' };
  assert.deepEqual((await addresses(noLan, 'open', dir)).lines, [pub, `On this machine only: ${local}`]);
  const noPublic = { AGENT_PAGES_HOST: '192.0.2.7' };
  assert.deepEqual((await addresses(noPublic, 'open', dir)).lines, [lan, `On this machine only: ${local}`]);
  assert.deepEqual((await addresses({}, 'open', dir)).lines, [local]);

  const invalid = await addresses({ AGENT_PAGES_URL: 'pages.example.com' }, 'open', dir);
  assert.deepEqual(invalid.lines, [local]);
  assert.match(invalid.stderr, /AGENT_PAGES_URL/);
});

/** The address of the interface the routing table sends the default route through. */
function defaultRouteAddress(): string | undefined {
  try {
    const table = execFileSync('route', ['-n', 'get', 'default'], { encoding: 'utf8', stdio: 'pipe' });
    const name = /interface: (\S+)/.exec(table)?.[1] ?? '';
    return networkInterfaces()[name]?.find((a) => a.family === 'IPv4')?.address;
  } catch {
    return undefined;
  }
}

const routed = defaultRouteAddress();

test('the address other devices use is the one of the default route', { skip: !routed }, async () => {
  assert.equal(await lanHost(), routed);
});

/** Asks a round of two questions as an agent in a Herdr terminal. */
async function grill(dir: string, terminal: string): Promise<string> {
  const file = join(scratch, 'round.json');
  writeFileSync(file, JSON.stringify({ questions: [question('a'), question('b')] }));
  const { code, stdout, stderr } = await runCli(grillCli, { HC_TERMINAL_ID: terminal }, 'round', dir, file, '--topic', 'Pick a name');
  if (code !== 0) throw new Error(stderr);
  return stdout;
}

const session = (terminal: string) => ({ terminal, name: terminal });

const json = async (href: string) => (await fetch(href)).json();

test('a brief and a grill link to each other through the session, until the grill is done', async () => {
  const dir = join(scratch, 'linked');
  const url = await push(dir, workstream({ sessions: [session('t-grill'), session('t-quiet')] }));
  assert.deepEqual((await view(url)).related, { 't-grill': [], 't-quiet': [] });

  const grillDir = join(scratch, 'linked-grill');
  const grillUrl = new URL((await grill(grillDir, 't-grill')).match(/http\S+/)![0]);
  const id = grillUrl.hash.slice(1);
  const root = new URL('../..', url).href;
  const [toGrill] = (await view(url)).related['t-grill'];
  assert.equal(new URL(toGrill.href, url).href, grillUrl.href);
  assert.equal(toGrill.page, 'Grills');
  assert.equal(toGrill.title, 'Pick a name');
  assert.equal(toGrill.status, 'Round 1 open, 2 unanswered');

  const [toBrief] = (await json(`${root}api/session?id=${id}`)).related;
  assert.equal(new URL(toBrief.href, url).href, `${url}#api`);
  assert.equal(toBrief.page, 'Briefs');
  assert.equal(toBrief.status, '4 waiting on you');

  await post(root, 'draft', { session: id, round: 1, id: 'a', selected: ['Yes'], notes: '' });
  assert.equal((await view(url)).related['t-grill'][0].status, 'Round 1 open, 1 unanswered');
  await post(url, 'draft', { brief: 1, key: 'api/risk', picked: ['Agree'], notes: '' });
  assert.equal((await json(`${root}api/session?id=${id}`)).related[0].status, '3 waiting on you');

  await post(root, 'submit', { session: id, round: 1 });
  assert.equal((await view(url)).related['t-grill'][0].status, 'Round 1 answered');
  await runCli(grillCli, {}, 'wait', grillDir);
  await runCli(grillCli, {}, 'done', grillDir);
  assert.deepEqual((await view(url)).related['t-grill'], []);
});

test('the list of pages counts what waits, and leads to the newest brief', async () => {
  const older = await push(join(scratch, 'older'), workstream());
  const newer = await push(join(scratch, 'newer'), workstream({ questions: [], concerns: [] }));
  const root = new URL('../..', older).href;
  const briefs = async () =>
    (await json(`${root}api/pages`)).find((p: { name: string }) => p.name === 'Briefs');
  assert.equal((await briefs()).waiting, 1);
  const landed = async () => (await fetch(new URL((await briefs()).href, root))).url;
  assert.equal(await landed(), newer);
  await push(join(scratch, 'older'), workstream());
  assert.equal(await landed(), older);
});

test('an open brief hears about a grill', async (t) => {
  const url = await push(join(scratch, 'events'), workstream({ sessions: [session('t-events')] }));
  const abort = new AbortController();
  t.after(() => abort.abort());
  const stream = (await fetch(`${url}events`, { signal: abort.signal })).body!.getReader();
  const decoder = new TextDecoder();
  await stream.read();
  const nextEvent = (async () => {
    while (true) {
      const { value, done } = await stream.read();
      if (done) return '';
      const chunk = decoder.decode(value);
      if (!chunk.startsWith(':')) return chunk;
    }
  })();
  await grill(join(scratch, 'events-grill'), 't-events');
  assert.match(await nextEvent, /^event: links/);
  abort.abort();
});

test('the Briefs page of a tenant counts and leads to that tenant\'s newest brief', async () => {
  const blog = makeRepo(join(scratch, 'blog'));
  const shopDesk = await pushIn(makeRepo(join(scratch, 'shop')), join(scratch, 'shop-desk'), workstream());
  const blogDesk = await pushIn(blog, join(scratch, 'blog-desk'), workstream({ questions: [], concerns: [] }));
  assert.match(shopDesk, /\/t\/shop-[0-9a-f]{6}\/ea\/\w+\/$/);
  assert.match(blogDesk, /\/t\/blog-[0-9a-f]{6}\/ea\/\w+\/$/);

  const briefs = async (desk: string) =>
    (await json(new URL('../../api/pages', desk).href)).find((p: { name: string }) => p.name === 'Briefs');
  const landed = async (desk: string) => (await fetch(new URL((await briefs(desk)).href, desk))).url;
  // The shop's brief is older, so only its tenant still leads to it.
  assert.equal(await landed(shopDesk), shopDesk);
  assert.equal(await landed(blogDesk), blogDesk);
  // Two questions, a concern and an action wait in the shop; one action waits in the blog.
  assert.equal((await briefs(shopDesk)).waiting, 4);
  assert.equal((await briefs(blogDesk)).waiting, 1);

  const tenants: { name: string; waiting: number }[] =
    await json(new URL('../../../../api/tenants', shopDesk).href);
  assert.equal(tenants.find((t) => t.name === 'shop')!.waiting, 4);

  // Pushing to an existing desk from another repository is refused so desks cannot be hijacked across repos.
  await assert.rejects(
    pushIn(blog, join(scratch, 'shop-desk'), workstream()),
    /belongs to tenant "shop".*not "blog"/,
  );
  assert.equal((await view(shopDesk)).n, 1);
});

test('the tenant of the URL links to its GitHub repository, whatever form its origin has', async () => {
  const repo = makeRepo(join(scratch, 'linked'));
  const desk = await pushIn(repo, join(scratch, 'linked-desk'), workstream());
  type Entry = { current: boolean; links?: unknown };
  const tenantsAt = async (path: string): Promise<Entry[]> => json(new URL(path, desk).href);
  const links = async () => (await tenantsAt('../../api/tenants')).find((t) => t.current)!.links;
  const widgets = {
    repository: { href: 'https://github.com/acme/widgets', method: 'GET' },
    pulls: { href: 'https://github.com/acme/widgets/pulls', method: 'GET' },
  };

  assert.equal(await links(), undefined);
  for (const origin of [
    'git@github.com:acme/widgets.git',
    'git@github.com:acme/widgets',
    'ssh://git@github.com/acme/widgets.git',
    'https://github.com/acme/widgets',
    'https://github.com/acme/widgets.git',
    'https://someone:hunter2@github.com/acme/widgets.git',
  ]) {
    setOrigin(repo, 'https://example.com/reset');
    assert.equal(await links(), undefined);
    setOrigin(repo, origin);
    assert.deepEqual(await links(), widgets, origin);
  }
  assert.ok((await tenantsAt('../../../../api/tenants')).every((t) => t.links === undefined));

  for (const origin of [
    'git@gitlab.com:acme/widgets.git',
    'https://github.com.example.com/acme/widgets',
    'https://example.com/github.com/acme/widgets',
    'https://example.com/x@github.com/acme/widgets',
  ]) {
    setOrigin(repo, origin);
    assert.equal(await links(), undefined, origin);
  }

  setOrigin(repo, 'git@github.com:acme/widgets.git');
  assert.deepEqual(await links(), widgets);
  rmSync(repo, { recursive: true });
  assert.equal(await links(), undefined);
});

test('a repository the server may not read has no links, and the bar still loads', async () => {
  const repo = makeRepo(join(scratch, 'sealed'));
  setOrigin(repo, 'git@github.com:acme/widgets.git');
  const desk = await pushIn(repo, join(scratch, 'sealed-desk'), workstream());
  chmodSync(repo, 0o000);
  try {
    const res = await fetch(new URL('../../api/tenants', desk));
    assert.equal(res.status, 200);
    const current = (await res.json()).find((t: { current: boolean }) => t.current);
    assert.equal(current.name, 'sealed');
    assert.equal(current.links, undefined);
  } finally {
    chmodSync(repo, 0o755);
  }
});

test('a brief pushed from a worktree links to the repository, and a folder outside one links to nothing', async () => {
  const repo = makeRepo(join(scratch, 'rooted'));
  setOrigin(repo, 'git@github.com:acme/gadgets.git');
  const loose = join(scratch, 'loose');
  mkdirSync(loose);
  const current = async (desk: string) =>
    (await json(new URL('../../api/tenants', desk).href)).find((t: { current: boolean }) => t.current);

  const side = addWorktree(repo, join(scratch, 'rooted-side'));
  const fromSide = await current(await pushIn(side, join(scratch, 'side-desk'), workstream()));
  assert.equal(fromSide.links.repository.href, 'https://github.com/acme/gadgets');
  const outside = await current(await pushIn(loose, join(scratch, 'loose-desk'), workstream()));
  assert.equal(outside.name, 'loose');
  assert.equal(outside.links, undefined);
});

test('a desk saved by an older version opens, and gets its tenant with the next brief', async () => {
  const dir = join(scratch, 'old-desk');
  const url = await push(dir, workstream());
  const noTenant = new URL('../../../no-tenant/', url).href;
  const id = url.split('/').at(-2)!;
  const desksFile = join(env.AGENT_PAGES_HOME, 'desks.json');
  const { [id]: desk, ...others } = JSON.parse(readFileSync(desksFile, 'utf8'));
  writeFileSync(desksFile, JSON.stringify({ ...others, [id]: desk.dir }));

  assert.equal((await view(`${noTenant}ea/${id}/`)).title, 'Brief');
  const opened = await run('open', dir);
  assert.equal(opened.stdout.split('\n')[0], `${noTenant}ea/${id}/`);
  assert.equal(await push(dir, workstream()), url);
});

test('the server takes the port it is given, and does not start elsewhere when that port is taken', async (t) => {
  const holder = createServer();
  const port = await new Promise<number>((resolve) => {
    holder.listen(0, '0.0.0.0', () => resolve((holder.address() as { port: number }).port));
  });
  t.after(() => holder.close());
  const home = join(scratch, 'fixed-port');
  const fixed = { AGENT_PAGES_HOME: home, AGENT_PAGES_PORT: String(port) };
  const info = join(home, 'server.json');

  // A server that starts after all never exits, so it is stopped here.
  const refused = await exec(cli, { env: { ...env, ...fixed }, timeout: 5_000 }, ['serve']);
  assert.notEqual(refused.code, 0);
  assert.match(refused.stderr, new RegExp(`EADDRINUSE.*:${port}`));
  assert.ok(!existsSync(info));

  await new Promise((resolve) => holder.close(resolve));
  const dir = join(scratch, 'fixed-desk');
  const file = join(scratch, 'fixed-brief.json');
  writeFileSync(file, JSON.stringify({ title: 'Brief', asOf: '2026-01-01T00:00:00Z', summary: 'One.', workstreams: [workstream()] }));
  const pushed = await runCli(cli, fixed, 'brief', dir, file);
  t.after(() => runCli(cli, fixed, 'stop'));
  assert.equal(pushed.code, 0, pushed.stderr);
  assert.equal(new URL(pushed.stdout.split('\n')[0]).port, String(port));
});

const START_WAIT = 'do start a wait: items are open and no wait is running\n';
const latestLine = (dir: string, n: number) => `note latest brief: ${join(dir, 'briefs', `${n}.json`)}\n`;

async function next(dir: string): Promise<string> {
  const { code, stdout, stderr } = await run('next', dir);
  assert.equal(code, 0, stderr);
  return stdout;
}

/** Sends one answer as a submission of its own. */
async function answer(url: string, brief: number, key: string, picked: string[], notes = ''): Promise<void> {
  assert.equal(await post(url, 'draft', { brief, key, picked, notes }), 200);
  assert.equal(await post(url, 'submit', { brief }), 200);
}

const pushHandled = (dir: string, handled: string) =>
  run('brief', dir, join(scratch, 'brief.json'), '--handled', handled);

test('next follows a submission from unread, to claimed, to handled', async () => {
  const dir = join(scratch, 'next-submissions');
  const url = await push(dir, workstream({ questions: [], concerns: [] }));
  const file = (n: number) => join(dir, 'submissions', `${n}.json`);
  assert.equal(await next(dir), `${START_WAIT}wait 1 open for the user\n${latestLine(dir, 1)}`);

  await answer(url, 1, 'api/send', ['Done']);
  const unread = `do read submission 1, which no wait has claimed (ea-page wait claims it): ${file(1)}\n${latestLine(dir, 1)}`;
  assert.equal(await next(dir), unread);
  assert.equal(await next(dir), unread);
  assert.equal((await wait(dir)).code, 0);
  assert.equal(await next(dir), `do act on submission 1, claimed but not marked handled: ${file(1)}\n${latestLine(dir, 1)}`);

  await push(dir, workstream({ questions: [], concerns: [] }));
  assert.equal(await next(dir), `do act on submission 1, claimed but not marked handled: ${file(1)}\n${latestLine(dir, 2)}`);
  await answer(url, 2, 'api/send', ['Done'], 'again');
  await wait(dir);
  await answer(url, 2, 'api/send', ['Done'], 'and again');
  await wait(dir);
  assert.equal((await pushHandled(dir, '1,3')).code, 0);
  assert.equal(await next(dir), `do act on submission 2, claimed but not marked handled: ${file(2)}\n${latestLine(dir, 3)}`);
  assert.equal((await pushHandled(dir, '2')).code, 0);
  assert.equal(await next(dir), `note nothing to do\n${latestLine(dir, 4)}`);
});

test('the page gets the time of the oldest submission that is not handled, claimed or not', async () => {
  const dir = join(scratch, 'oldest');
  const url = await push(dir, workstream());
  const oldest = async () => (await view(url)).oldest;
  const sentAt = (n: number) => JSON.parse(readFileSync(join(dir, 'submissions', `${n}.json`), 'utf8')).submission.submittedAt;
  assert.equal(await oldest(), null);
  // An idea saved for later waits for no agent.
  assert.equal(await post(url, 'message', { key: 'some-day-key', text: 'Some day.', mode: 'later' }), 200);
  assert.equal(await oldest(), null);
  await answer(url, 1, 'api/send', ['Done']);
  await answer(url, 1, 'api/risk', ['Agree']);
  assert.equal(await oldest(), sentAt(2));
  await wait(dir);
  await wait(dir);
  assert.equal(await oldest(), sentAt(2));
  assert.equal((await pushHandled(dir, '2')).code, 0);
  assert.equal(await oldest(), sentAt(3));
  assert.equal((await pushHandled(dir, '3')).code, 0);
  assert.equal(await oldest(), null);

  // An old version left the claim empty, and nothing says whether the work is done.
  await answer(url, 3, 'api/send', ['Done'], 'again');
  writeFileSync(join(dir, 'submissions', '4.delivered'), '');
  assert.equal(await oldest(), null);

  writeFileSync(join(dir, 'submissions', '5.json'), '{');
  assert.equal(await oldest(), undefined, 'a damaged one can be the oldest');
});

test('next counts an item as open until a pick on it is sent', async () => {
  const dir = join(scratch, 'next-open');
  const url = await push(dir, workstream());
  await post(url, 'draft', { brief: 1, key: 'api/gate', picked: ['Yes'], notes: '' });
  await post(url, 'note', { notes: 'half a thought' });
  assert.equal(await next(dir), `${START_WAIT}wait 4 open for the user\nnote 2 drafts not sent\n${latestLine(dir, 1)}`);

  await post(url, 'note', { notes: '' });
  await answer(url, 1, 'api/risk', [], 'why?');
  await wait(dir);
  await pushHandled(dir, '1');
  assert.equal(await next(dir), `${START_WAIT}wait 3 open for the user\n${latestLine(dir, 2)}`);

  await post(url, 'draft', { brief: 2, key: 'api/gate', picked: ['No'], notes: '' });
  assert.equal(await next(dir), `${START_WAIT}wait 4 open for the user\nnote 1 draft not sent\n${latestLine(dir, 2)}`);
});

test('next knows a live wait with its pane, sweeps dead ones, and wait refuses duplicates unless --replace is passed', async (t) => {
  const dir = join(scratch, 'next-waiter');
  await push(dir, workstream());
  const link = join(scratch, 'next-waiter-link');
  symlinkSync(dir, link);
  const waiters = join(env.AGENT_PAGES_HOME, 'waiters');
  const bareEnv = { ...env, HC_TERMINAL_ID: '', REX_BLOCK: '', TERM_PROGRAM: '', __CFBundleIdentifier: '' };
  const records = () =>
    existsSync(waiters)
      ? readdirSync(waiters, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.json'))
      : [];
  const startWait = async (at: string, extraArgs: string[] = [], extraEnv: Record<string, string> = {}) => {
    const child = spawn(process.execPath, [cli, 'wait', at, ...extraArgs], {
      env: { ...bareEnv, ...extraEnv },
      stdio: 'ignore',
    });
    t.after(() => child.kill('SIGKILL'));
    const deadline = Date.now() + 5_000;
    while (!records().some((f) => f.endsWith(`${child.pid}.json`))) {
      assert.ok(Date.now() < deadline, 'the wait left no record');
      await new Promise((r) => setTimeout(r, 20));
    }
    const kill = (signal: NodeJS.Signals) =>
      new Promise((resolve) => {
        child.once('exit', resolve);
        child.kill(signal);
      });
    return { pid: child.pid!, child, kill };
  };
  const open = `wait 4 open for the user\n${latestLine(dir, 1)}`;
  const running = (pid: number, pane?: string) =>
    `note a wait already runs on this desk: pid ${pid}${pane ? ` (${pane})` : ''}\n`;

  const first = await startWait(link);
  assert.equal(await next(dir), running(first.pid) + open);

  // A second wait without --replace is refused with the live waiter PID.
  const duplicate = await run('wait', dir, '--timeout', '0');
  assert.equal(duplicate.code, 1);
  assert.match(duplicate.stderr, new RegExp(`a wait already runs on this desk: pid ${first.pid}; leave this desk to that session, or pass --replace if it is gone or is your own`));

  // --replace terminates the old waiter cleanly and records the new waiter's agent pane.
  const firstExited = new Promise<void>((resolve) => first.child.once('exit', () => resolve()));
  const replaced = await startWait(dir, ['--replace'], { HC_TERMINAL_ID: 't230' });
  await firstExited;
  assert.equal(records().length, 1);
  assert.equal(await next(link), running(replaced.pid, 't230') + `wait 4 open for the user\n${latestLine(link, 1)}`);

  // A duplicate refusal also names the owning pane.
  const dupWithPane = await run('wait', dir, '--timeout=0');
  assert.equal(dupWithPane.code, 1);
  assert.match(dupWithPane.stderr, new RegExp(`pid ${replaced.pid} \\(t230\\)`));

  // Invalid --timeout fails BEFORE --replace can kill the healthy live waiter.
  const badTimeoutReplace = await run('wait', dir, '--replace', '--timeout=notanumber');
  assert.equal(badTimeoutReplace.code, 64);
  assert.equal(replaced.child.exitCode, null);
  assert.equal(await next(dir), running(replaced.pid, 't230') + open);

  const noPs = join(scratch, 'no-ps');
  mkdirSync(noPs);
  writeFileSync(join(noPs, 'ps'), '#!/bin/sh\nexit 126\n');
  chmodSync(join(noPs, 'ps'), 0o755);
  const nextWithoutPs = async () => (await runCli(cli, { PATH: `${noPs}:${env.PATH}` }, 'next', dir)).stdout;
  assert.equal(await nextWithoutPs(), running(replaced.pid, 't230') + open);

  // When ps cannot verify the waiter's start time, --replace refuses to signal the PID and leaves it alive.
  const unverifiedReplace = await runCli(cli, { PATH: `${noPs}:${env.PATH}` }, 'wait', dir, '--replace', '--timeout=0');
  assert.equal(unverifiedReplace.code, 1);
  assert.match(unverifiedReplace.stderr, new RegExp(`cannot verify start time of pid ${replaced.pid}`));
  assert.equal(replaced.child.exitCode, null);

  // SIGKILL leaves the record behind; next() sweeps it automatically.
  const [recordRel] = records();
  await replaced.kill('SIGKILL');
  assert.equal(records().length, 1);
  assert.equal(await next(dir), START_WAIT + open);
  assert.equal(records().length, 0);
  assert.equal(await nextWithoutPs(), START_WAIT + open);

  // This process is alive, and started after the wait that left the record under its pid -> swept too.
  writeFileSync(join(waiters, recordRel, '..', `${process.pid}.json`), '{"startedAt":"2020-01-01T00:00:00.000Z"}');
  assert.equal(await next(dir), START_WAIT + open);
  assert.equal(records().length, 0);

  // Corrupt / unparseable startedAt is treated as dead and swept cleanly.
  writeFileSync(join(waiters, recordRel, '..', `${process.pid}.json`), '{"startedAt":"not-a-date"}');
  assert.equal(await next(dir), START_WAIT + open);
  assert.equal(records().length, 0);

  const idle = join(scratch, 'next-waiter-idle');
  await push(idle, workstream({ actions: [], questions: [], concerns: [] }));
  const third = await startWait(idle);
  assert.equal(await next(idle), running(third.pid) + latestLine(idle, 1));
  await third.kill('SIGTERM');
});

test('on a desk from before the marks, next asks only about the newest claimed submission', async () => {
  const dir = join(scratch, 'next-old');
  const url = await push(dir, workstream({ questions: [], concerns: [] }));
  const file = (n: number) => join(dir, 'submissions', `${n}.json`);
  for (const n of [1, 2, 3]) {
    await answer(url, 1, 'api/send', ['Done'], `${n}`);
    writeFileSync(join(dir, 'submissions', `${n}.delivered`), '');
  }
  assert.equal(await next(dir), `do act on submission 3, claimed but not marked handled: ${file(3)}\n${latestLine(dir, 1)}`);
  await answer(url, 1, 'api/send', ['Done'], '4');
  await wait(dir);
  assert.equal(await next(dir), `do act on submission 4, claimed but not marked handled: ${file(4)}\n${latestLine(dir, 1)}`);
});

test('a bad --handled is refused before the brief is pushed, and a valid unclaimed --handled auto-claims cleanly', async () => {
  const dir = join(scratch, 'next-bad');
  const url = await push(dir, workstream());
  await answer(url, 1, 'api/gate', ['Yes']);
  await wait(dir);
  await answer(url, 1, 'api/risk', ['Agree']);
  const missing = await pushHandled(dir, '1,9');
  assert.equal(missing.code, 1);
  assert.equal(missing.stderr, `ea-page: no submission 9 in ${dir}\n`);
  for (const handled of ['one', '1,', '']) {
    const { code, stderr } = await pushHandled(dir, handled);
    assert.equal(code, 64);
    assert.match(stderr, /^ea-page: --handled takes submission numbers, such as 3 or 3,4\n/);
  }
  assert.equal((await view(url)).n, 1);
  assert.match(await next(dir), /^do read submission 2,/m);
  assert.match(await next(dir), /^do act on submission 1,/m);

  // Invalid brief JSON leaves submissions untouched (neither auto-claimed nor marked handled).
  const savedBrief = readFileSync(join(scratch, 'brief.json'), 'utf8');
  writeFileSync(join(scratch, 'brief.json'), '{}');
  assert.equal((await pushHandled(dir, '1,2')).code, 1);
  assert.equal(existsSync(join(dir, 'submissions', '2.delivered')), false);
  assert.match(await next(dir), /^do act on submission 1,/m);

  // Valid push with --handled 1,2 auto-claims unclaimed submission 2 and marks both handled.
  writeFileSync(join(scratch, 'brief.json'), savedBrief);
  const ok = await pushHandled(dir, '1,2');
  assert.equal(ok.code, 0, ok.stderr);
  assert.match(ok.stdout, /^Brief 2$/m);
  assert.equal(existsSync(join(dir, 'submissions', '2.delivered')), true);
  assert.equal(existsSync(join(dir, 'submissions', '2.handled')), true);
  assert.equal((await wait(dir)).code, 2, 'auto-claimed submission is not re-delivered by wait');
  assert.doesNotMatch(await next(dir), /submission 1|submission 2/);
});

test('next leaves the desk as it is and starts no server', async () => {
  const dir = join(scratch, 'next-files');
  await push(dir, workstream());
  const home = join(scratch, 'next-files-home');
  const before = readdirSync(dir, { recursive: true });
  const { code, stdout } = await runCli(cli, { AGENT_PAGES_HOME: home }, 'next', dir);
  assert.equal(code, 0);
  assert.equal(stdout, `${START_WAIT}wait 4 open for the user\n${latestLine(dir, 1)}`);
  assert.deepEqual(readdirSync(dir, { recursive: true }), before);
  assert.ok(!existsSync(home));
});

const quiet = (extra: Record<string, unknown>) =>
  workstream({ status: 'in-progress', actions: [], questions: [], concerns: [], ...extra });
const task = (id: string, extra: Record<string, unknown> = {}) =>
  ({ id, text: `Task ${id}`, state: 'todo', ...extra });

test('a task list that cannot be followed is refused with the workstream and field, and the old brief stays', async () => {
  const dir = join(scratch, 'tasks-invalid');
  const url = await push(dir, quiet({ tasks: [task('a')] }));
  const refused = (message: string, api: unknown[], web: unknown[] = []) =>
    assert.rejects(push(dir, quiet({ tasks: api }), quiet({ id: 'web', tasks: web })), (err: Error) => {
      assert.equal(err.message, `ea-page: ${message}\n`);
      return true;
    });
  await refused('workstream "web": tasks[0] ("a").id is already used in workstream "api"', [task('a')], [task('a')]);
  await refused('workstream "web": tasks[1] ("c").needs: no task "x"', [task('a')], [task('b'), task('c', { needs: ['a', 'x'] })]);
  await refused('workstream "api": tasks[0] ("a").needs: a loop, a needs a', [task('a', { needs: ['a'] })]);
  await refused(
    'workstream "api": tasks[1] ("b").needs: a loop, b needs c needs d needs b',
    [task('a', { needs: ['b'] }), task('b', { needs: ['c'] })],
    [task('c', { needs: ['d'] }), task('d', { needs: ['b'] })],
  );
  await refused('workstream "api": tasks[0] ("a").state must be one of todo, doing, done, dropped', [task('a', { state: 'later' })]);
  await refused('workstream "api": tasks[0] ("a").url must start with http(s)://', [task('a', { url: 'javascript:alert(1)' })]);
  assert.equal((await view(url)).n, 1);
});

test('next names the tasks to start, those in work and what blocks the rest', async () => {
  const dir = join(scratch, 'tasks-next');
  const tasks = (api: string, old: string) => [
    quiet({
      tasks: [
        task('api', { state: api }),
        task('docs', { needs: ['api', 'page'], waitsOn: 'the review from Sam' }),
        task('ship', { needs: ['old', 'base'] }),
      ],
    }),
    quiet({
      id: 'web',
      tasks: [
        task('page', { needs: ['api'] }),
        task('old', { state: old }),
        task('base', { state: 'done', needs: ['old'] }),
        task('news', { waitsOn: 'the green light' }),
      ],
    }),
  ];
  await push(dir, ...tasks('doing', 'todo'));
  assert.equal(await next(dir), [
    'do start task old: Task old',
    'wait task docs: Task docs (after "Task api", "Task page"; waits on the review from Sam)',
    'wait task ship: Task ship (after "Task old")',
    'wait task page: Task page (after "Task api")',
    'wait task news: Task news (waits on the green light)',
    'note task api is in work: Task api',
    `note latest brief: ${join(dir, 'briefs', '1.json')}`,
    '',
  ].join('\n'));

  await push(dir, ...tasks('done', 'dropped'));
  assert.equal(await next(dir), [
    'do start task ship: Task ship',
    'do start task page: Task page',
    'wait task docs: Task docs (after "Task page"; waits on the review from Sam)',
    'wait task news: Task news (waits on the green light)',
    `note latest brief: ${join(dir, 'briefs', '2.json')}`,
    '',
  ].join('\n'));

  await push(dir, quiet({ tasks: [task('a', { state: 'done' }), task('b', { state: 'dropped', needs: ['a'] })] }));
  assert.equal(await next(dir), `note nothing to do\n${latestLine(dir, 3)}`);
});

test('next puts a submission before the tasks, and a task is nothing to answer', async () => {
  const dir = join(scratch, 'tasks-order');
  const url = await push(dir, workstream({ questions: [], tasks: [task('a')] }));
  await answer(url, 1, 'api/send', ['Done']);
  const submission = join(dir, 'submissions', '1.json');
  assert.equal(await next(dir), [
    `do read submission 1, which no wait has claimed (ea-page wait claims it): ${submission}`,
    'do start task a: Task a',
    'do start a wait: items are open and no wait is running',
    'wait 1 open for the user',
    `note latest brief: ${join(dir, 'briefs', '1.json')}`,
    '',
  ].join('\n'));
  assert.equal(await post(url, 'draft', { brief: 1, key: 'api/a', picked: ['Done'], notes: '' }), 404);
});

/** Presses "Work in parallel" as a page does. */
const setParallel = async (url: string, on: unknown, headers: Record<string, string> = { origin: new URL(url).origin }) =>
  (await fetch(`${url}api/parallel`, { method: 'POST', headers, body: JSON.stringify({ on }) })).status;

test('"Work in parallel" is off at first, only a page sets it, for one brief, and it outlives a brief, a Submit and a restart', async () => {
  const dir = join(scratch, 'parallel-kept');
  let url = await push(dir, workstream());
  const other = await push(join(scratch, 'parallel-other'), workstream());
  assert.equal((await view(url)).parallel, false);
  assert.equal(await setParallel(url, true, {}), 403);
  assert.equal(await setParallel(url, 'yes'), 400);
  assert.equal((await view(url)).parallel, false);
  assert.equal(await setParallel(url, true), 200);
  assert.deepEqual([(await view(url)).parallel, (await view(other)).parallel], [true, false]);
  await answer(url, 1, 'api/gate', ['Yes']);
  await push(dir, workstream({ headline: 'Pushed.' }));
  await run('stop');
  url = await push(dir, workstream({ headline: 'Restarted.' }));
  assert.equal((await view(url)).parallel, true);
});

test('a wait tells the EA once of each change of "Work in parallel" that lasts, after what the user sent', async () => {
  const dir = join(scratch, 'parallel-wait');
  const url = await push(dir, workstream());
  await setParallel(url, true);
  await answer(url, 1, 'api/gate', ['Yes']);
  assert.equal(JSON.parse((await wait(dir)).stdout).n, 1);
  const on = JSON.parse((await wait(dir)).stdout);
  assert.deepEqual(on.parallel, { on: true });
  assert.match(on.howToAnswer, /First run ea-page wait '.*needs.*ea-page next '.*a worktree of its own for each task on this brief that he already approved.*did not approve, a merge, an install and anything that is sent still need his own answer/s);
  assert.equal((await wait(dir)).code, 2);
  await setParallel(url, false);
  await setParallel(url, true);
  assert.equal((await wait(dir)).code, 2, 'nothing changed for the EA');
  await setParallel(url, false);
  const off = JSON.parse((await wait(dir)).stdout);
  assert.deepEqual(off.parallel, { on: false });
  assert.match(off.howToAnswer, /First run ea-page wait '.*Stop nothing that runs, and make no new worktree.*you choose again/s);
  assert.equal((await wait(dir)).code, 2);
});

test('an EA that learned from next that "Work in parallel" is on hears from a wait that it went off, once', async () => {
  const dir = join(scratch, 'parallel-said');
  const url = await push(dir, workstream());
  await setParallel(url, true);
  assert.match(await next(dir), /"Work in parallel" is on/);
  await setParallel(url, false);
  assert.deepEqual(JSON.parse((await wait(dir)).stdout).parallel, { on: false });
  assert.equal((await wait(dir)).code, 2);

  await setParallel(url, true);
  assert.match(await next(dir), /"Work in parallel" is on/);
  assert.deepEqual(JSON.parse((await wait(dir)).stdout).parallel, { on: true }, 'next does not say what the wait does');
  assert.equal((await wait(dir)).code, 2);
});

test('next asks for tasks side by side while "Work in parallel" is on and fewer than three are in work', async () => {
  const dir = join(scratch, 'side-by-side');
  const tasks = (doing: number, extra: unknown[] = []) => quiet({
    tasks: [
      ...['a', 'b', 'c', 'd'].map((id, i) => task(id, { state: i < doing ? 'doing' : 'todo' })),
      task('last', { needs: ['a'] }),
      ...extra,
    ],
  });
  const lines = async () => (await next(dir)).split('\n').filter((line) => /task|parallel/i.test(line));
  const last = 'wait task last: Task last (after "Task a")';
  const inWork = (...ids: string[]) => ids.map((id) => `note task ${id} is in work: Task ${id}`);
  const isOn = 'note "Work in parallel" is on: at most 3 tasks in work at once. It approves no task, merge, install or message';

  const url = await push(dir, tasks(1));
  const before = ['do start task b: Task b', 'do start task c: Task c', 'do start task d: Task d', last, ...inWork('a')];
  assert.deepEqual(await lines(), before);
  await setParallel(url, true);
  const beside = (n: number) =>
    `do start up to ${n} of the tasks below now, side by side, each in its own checkout, and only what he approved: nobody works on them`;
  assert.deepEqual(await lines(), [beside(2), ...before, isOn]);

  // A task that waits for somebody has no helper.
  await push(dir, tasks(2, [task('merge', { state: 'doing', waitsOn: 'your answer on the merge' })]));
  assert.deepEqual((await lines()).slice(0, 3), [beside(1), 'do start task c: Task c', 'do start task d: Task d']);

  await push(dir, tasks(3));
  assert.deepEqual(await lines(), [
    'wait task d: Task d (3 tasks are in work, the most at once)', last, ...inWork('a', 'b', 'c'), isOn,
  ]);
  await setParallel(url, false);
  assert.deepEqual(await lines(), ['do start task d: Task d', last, ...inWork('a', 'b', 'c')]);
  await push(dir, tasks(1));
  assert.deepEqual(await lines(), before, 'as before the first press');

  await setParallel(url, true);
  await push(dir, quiet({ tasks: [task('a', { state: 'done' })] }));
  assert.equal(await next(dir), `note nothing to do\n${isOn}\n${latestLine(dir, 5)}`);
});

/** Presses the star of a card as a page does. */
const setStar = async (url: string, id: unknown, on: unknown, headers: Record<string, string> = { origin: new URL(url).origin }) =>
  (await fetch(`${url}api/star`, { method: 'POST', headers, body: JSON.stringify({ workstream: id, on }) })).status;
/** Makes the last press old enough for a `wait` to tell of it. */
const restStars = (dir: string) => utimesSync(join(dir, 'stars.json'), new Date(), new Date(Date.now() - 60_000));

test('only a page stars a card, for one brief, and the star outlives a brief, a Submit and a restart', async () => {
  const dir = join(scratch, 'stars-kept');
  const cards = (extra = {}) => [workstream(extra), workstream({ id: 'web' })];
  let url = await push(dir, ...cards({ starred: true }));
  const other = await push(join(scratch, 'stars-other'), ...cards());
  assert.deepEqual((await view(url)).starred, [], 'a brief sets none');
  assert.equal(await setStar(url, 'web', true, {}), 403);
  assert.equal(await setStar(url, 'web', 'yes'), 400);
  assert.equal(await setStar(url, 'nowhere', true), 404);
  assert.equal(await setStar(url, 7, true), 404);
  assert.deepEqual((await view(url)).starred, []);
  assert.deepEqual(await Promise.all(['web', 'api', 'web'].map((id) => setStar(url, id, true))), [200, 200, 200]);
  assert.deepEqual([(await view(url)).starred.sort(), (await view(other)).starred], [['api', 'web'], []]);
  assert.equal(await setStar(url, 'api', false), 200);
  await answer(url, 1, 'api/gate', ['Yes']);
  await push(dir, ...cards({ starred: true, headline: 'Pushed.' }));
  await run('stop');
  url = await push(dir, ...cards({ starred: true, headline: 'Restarted.' }));
  assert.deepEqual((await view(url)).starred, ['web']);
});

test('a wait tells the EA once of the stars that changed, all quick taps together, after what the user sent', async () => {
  const dir = join(scratch, 'stars-wait');
  const url = await push(dir, workstream(), workstream({ id: 'web' }), workstream({ id: 'docs' }));
  await setStar(url, 'api', true);
  await setStar(url, 'web', true);
  await setStar(url, 'docs', true);
  await setStar(url, 'web', false);
  restStars(dir);
  await answer(url, 1, 'api/gate', ['Yes']);
  assert.equal(JSON.parse((await wait(dir)).stdout).n, 1);
  const told = JSON.parse((await wait(dir)).stdout);
  assert.deepEqual(told.stars, { added: ['api', 'docs'], removed: [] });
  assert.match(told.howToAnswer, /First run ea-page wait '.*ea-page next '.*Stop nothing that runs.*approves nothing/s);
  assert.equal((await wait(dir)).code, 2);

  await setStar(url, 'api', false);
  await setStar(url, 'api', true);
  restStars(dir);
  assert.equal((await wait(dir)).code, 2, 'nothing changed for the EA');
  await setStar(url, 'api', false);
  await setStar(url, 'web', true);
  restStars(dir);
  assert.deepEqual(JSON.parse((await wait(dir)).stdout).stars, { added: ['web'], removed: ['api'] });
  assert.equal((await wait(dir)).code, 2);
});

test('a wait that runs tells of a star within seconds, and not while he may still be tapping', async () => {
  const dir = join(scratch, 'stars-live');
  const url = await push(dir, workstream(), workstream({ id: 'web' }));
  const waiting = run('wait', dir, '--timeout', '30');
  await setStar(url, 'api', true);
  await new Promise((resolve) => setTimeout(resolve, 1_500));
  await setStar(url, 'web', true);
  assert.deepEqual(JSON.parse((await waiting).stdout).stars, { added: ['api', 'web'], removed: [] });
});

test('an EA that learned of a star from next hears from a wait that it is gone, once', async () => {
  const dir = join(scratch, 'stars-said');
  const url = await push(dir, quiet({ tasks: [task('a')] }));
  await setStar(url, 'api', true);
  assert.match(await next(dir), /starred/);
  await setStar(url, 'api', false);
  restStars(dir);
  assert.deepEqual(JSON.parse((await wait(dir)).stdout).stars, { added: [], removed: ['api'] });
  assert.equal((await wait(dir)).code, 2);
});

test('next names the tasks of starred cards first, and a star makes no task ready that waits', async () => {
  const dir = join(scratch, 'stars-next');
  const cards = (doing: number, docs = {}) => [
    quiet({ tasks: ['a', 'b', 'c'].map((id, i) => task(id, { state: i < doing ? 'doing' : 'todo' })) }),
    quiet({ id: 'web', tasks: [task('d'), task('e', { needs: ['a'] }), task('f', { waitsOn: 'your answer on the start' })] }),
    quiet({ id: 'docs', tasks: [task('g')], ...docs }),
  ];
  const lines = async () => (await next(dir)).split('\n').filter((line) => /task|starred/i.test(line));
  const starts = (...ids: string[]) => ids.map((id) => `do start task ${id}: Task ${id}`);
  const note = (ids: string) => `note he starred ${ids}: start the tasks there first. A star approves nothing and stops nothing that runs`;
  const waits = ['wait task e: Task e (starred; after "Task a")', 'wait task f: Task f (starred; waits on your answer on the start)'];

  const url = await push(dir, ...cards(1));
  const before = await lines();
  assert.deepEqual(before.slice(0, 4), starts('b', 'c', 'd', 'g'));
  await setStar(url, 'docs', true);
  await setStar(url, 'web', true);
  assert.deepEqual(await lines(), [
    ...starts('d', 'g').map((line) => `${line} (starred)`), ...starts('b', 'c'), ...waits, 'note task a is in work: Task a (a starred card needs it)', note('web, docs'),
  ]);

  await setParallel(url, true);
  assert.deepEqual((await lines()).slice(0, 3), [
    'do start up to 2 of the tasks below now, in this order, side by side, each in its own checkout, and only what he approved: nobody works on them',
    ...starts('d', 'g').map((line) => `${line} (starred)`),
  ]);
  await push(dir, ...cards(3));
  assert.deepEqual((await lines()).slice(0, 2), ['d', 'g'].map((id) => `wait task ${id}: Task ${id} (starred) (3 tasks are in work, the most at once)`));
  await setParallel(url, false);

  await push(dir, ...cards(1, { status: 'done' }));
  assert.deepEqual((await lines()).slice(0, 4), [`${starts('d')[0]} (starred)`, ...starts('b', 'c', 'g')], 'a star rests while its card is done');
  await push(dir, ...cards(1));
  await setStar(url, 'web', false);
  await setStar(url, 'docs', false);
  assert.deepEqual(await lines(), before);
});

test('next names what a starred card needs right after the starred tasks, also through other tasks, and makes none of it ready', async () => {
  const dir = join(scratch, 'stars-needs');
  const url = await push(dir,
    quiet({ tasks: [task('a'), task('b'), task('base'), task('c', { needs: ['base'] }), task('held', { waitsOn: 'the review from Sam' })] }),
    quiet({ id: 'web', tasks: [task('page', { needs: ['c', 'held'] })] }),
    quiet({ id: 'docs', tasks: [task('d')] }),
  );
  await setStar(url, 'web', true);
  const lines = async () => (await next(dir)).split('\n').filter((line) => /^(do start|wait) .*task/i.test(line));
  const start = (id: string) => `do start task ${id}: Task ${id}`;
  const waits = [
    'wait task page: Task page (starred; after "Task c", "Task held")', 'wait task c: Task c (a starred card needs it; after "Task base")',
    'wait task held: Task held (a starred card needs it; waits on the review from Sam)',
  ];
  assert.deepEqual(await lines(), [`${start('base')} (a starred card needs it)`, start('a'), start('b'), start('d'), ...waits]);
  await setStar(url, 'docs', true);
  assert.deepEqual((await lines()).slice(0, 3), [`${start('d')} (starred)`, `${start('base')} (a starred card needs it)`, start('a')]);
  await setStar(url, 'docs', false);
  await setParallel(url, true);
  assert.match((await lines())[0], /^do start up to 3 of the tasks below now, in this order, side by side/);
});

test('a wait names no starred card that is folded or done, and tells of its star when a brief brings it back', async () => {
  const dir = join(scratch, 'stars-resting');
  const cards = (extra = {}) => [workstream(), quiet({ id: 'web', ...extra }), quiet({ id: 'docs' })];
  const url = await push(dir, ...cards());
  const request = (await deskPages(url).send({ text: 'Dark icons' })).workstream;
  assert.equal(JSON.parse((await wait(dir)).stdout).n, 1);
  for (const id of ['web', request]) assert.equal(await setStar(url, id, true), 200);
  await ok('fold', dir, request, 'api');
  await push(dir, ...cards({ status: 'done' }));
  restStars(dir);
  assert.equal((await wait(dir)).code, 2);
  await setStar(url, 'docs', true);
  restStars(dir);
  assert.deepEqual(JSON.parse((await wait(dir)).stdout).stars, { added: ['docs'], removed: [] });

  const waiting = run('wait', dir, '--timeout', '30');
  await new Promise((resolve) => setTimeout(resolve, 1_500));
  await push(dir, ...cards());
  assert.deepEqual(JSON.parse((await waiting).stdout).stars, { added: ['web'], removed: [] });
  await push(dir, ...cards(), quiet({ id: request }));
  assert.deepEqual(JSON.parse((await wait(dir)).stdout).stars, { added: [request], removed: [] });
  assert.equal((await wait(dir)).code, 2);
});

test('a brief that cannot be read does not end a wait that has a star to tell', async () => {
  const dir = join(scratch, 'stars-damaged');
  await setStar(await push(dir, workstream()), 'api', true);
  restStars(dir);
  writeFileSync(join(dir, 'briefs', '2.json'), '{');
  const { code, stderr } = await wait(dir);
  assert.deepEqual([code, stderr], [2, 'nothing submitted yet\n']);
});

test('a star stays with a request that becomes a workstream, and a fold moves it to no other card', async () => {
  const dir = join(scratch, 'stars-request');
  const url = await push(dir, workstream());
  const { send } = deskPages(url);
  const [first, second] = [(await send({ text: 'Dark icons' })).workstream, (await send({ text: 'Quick search' })).workstream];
  assert.equal(await setStar(url, second, true), 200);
  const requests = async () => (await next(dir)).match(/^do put request \S+/gm);
  assert.deepEqual(await requests(), [second, first].map((id) => `do put request ${id}`));
  assert.match(await next(dir), new RegExp(`^note he starred ${second}:`, 'm'));

  await push(dir, workstream(), quiet({ id: second, tasks: [task('search')] }));
  assert.deepEqual((await view(url)).starred, [second]);
  assert.match(await next(dir), /^do start task search: Task search \(starred\)$/m);

  await setStar(url, first, true);
  await ok('fold', dir, first, 'api');
  await push(dir, workstream({ tasks: [task('icons')] }));
  assert.equal((await view(url)).starred.includes('api'), false);
  assert.doesNotMatch(await next(dir), /starred/);
});

test('the page gets the names of the unfinished tasks each task comes after', async () => {
  const url = await push(
    join(scratch, 'tasks-view'),
    quiet({ tasks: [task('a', { state: 'done' }), task('b', { needs: ['a', 'c'], url: 'https://github.com/acme/widgets/pull/7' })] }),
    quiet({ id: 'web', tasks: [task('c')] }),
  );
  assert.deepEqual((await view(url)).workstreams[0].tasks, [
    { id: 'a', text: 'Task a', state: 'done', needs: [], waitsOn: '', url: '', after: [] },
    {
      id: 'b', text: 'Task b', state: 'todo', needs: ['a', 'c'], waitsOn: '',
      url: 'https://github.com/acme/widgets/pull/7', after: ['Task c'],
    },
  ]);
});

test('a brief stored before there were tasks still shows, and takes the next brief', async () => {
  const dir = join(scratch, 'tasks-old');
  const url = await push(dir, quiet({}));
  const file = join(dir, 'briefs', '1.json');
  const brief = JSON.parse(readFileSync(file, 'utf8'));
  delete brief.workstreams[0].tasks;
  writeFileSync(file, JSON.stringify(brief));
  assert.equal((await view(url)).workstreams[0].name, 'API');
  assert.equal(await next(dir), `note nothing to do\n${latestLine(dir, 1)}`);
  await push(dir, quiet({ tasks: [task('a')] }));
  assert.equal(await next(dir), `do start task a: Task a\n${latestLine(dir, 2)}`);
});

test('the message of an action reaches the page, and a change to it reopens the action', async () => {
  const dir = join(scratch, 'message');
  const actions = (message: unknown) => workstream({ actions: [{ id: 'send', text: 'Send it.', message }] });
  await assert.rejects(push(dir, actions('')), /actions\[0\] \("send"\)\.message must be a non-empty string/);

  const url = await push(dir, actions('**Hi** Sam'));
  assert.equal((await view(url)).workstreams[0].actions[0].message, '**Hi** Sam');
  await post(url, 'draft', { brief: 1, key: 'api/send', picked: ['Done'], notes: 'softer' });
  await push(dir, actions('**Hi** Sam'));
  assert.deepEqual((await view(url)).drafts['api/send'], { picked: ['Done'], notes: 'softer' });
  await post(url, 'submit', { brief: 2 });
  await push(dir, actions('**Hi** Sam'));
  assert.deepEqual(Object.keys((await view(url)).sent), ['api/send']);
  await push(dir, actions('**Hello** Sam'));
  assert.deepEqual((await view(url)).sent, {});
});

test('an answer given before actions had messages stays when the same item is pushed again', async () => {
  const dir = join(scratch, 'message-old');
  const url = await push(dir, workstream());
  const stored = JSON.parse(readFileSync(join(dir, 'briefs', '1.json'), 'utf8'));
  // The page also compares items by their JSON, so the shape of an old item must not grow a key.
  assert.deepEqual(stored.workstreams[0].actions, [{ id: 'send', text: 'Send it.', detail: '', command: '' }]);
  assert.deepEqual((await view(url)).workstreams[0].actions, stored.workstreams[0].actions);
});

const copies = (text: string) => {
  const types = clipboardTypes(text);
  return { html: types['text/html'], plain: types['text/plain'] };
};

test('a message copies as clean HTML and clean plain text', () => {
  assert.deepEqual(
    copies([
      'Hi Sam,',
      'the **`widgets` index** is [ready](https://example.com/a?b=1&c=2).',
      '',
      '- One',
      '  - Two **bold**',
      '    - Three',
      '- Four',
      '',
      'Steps:',
      '1. First',
      '   - Inner',
      '2. Second',
      '```sh',
      'run  <x>',
      '',
      '  **raw**',
      '```',
    ].join('\n')),
    {
      html: '<p>Hi Sam,<br>the <strong><code>widgets</code> index</strong> is <a href="https://example.com/a?b=1&amp;c=2">ready</a>.</p>' +
        '<ul><li>One<ul><li>Two <strong>bold</strong><ul><li>Three</li></ul></li></ul></li><li>Four</li></ul>' +
        '<p>Steps:</p><ol><li>First<ul><li>Inner</li></ul></li><li>Second</li></ol>' +
        '<pre><code>run  &lt;x&gt;\n\n  **raw**</code></pre>',
      plain: [
        'Hi Sam,',
        'the widgets index is ready (https://example.com/a?b=1&c=2).',
        '',
        '• One',
        '  • Two bold',
        '    • Three',
        '• Four',
        '',
        'Steps:',
        '',
        '1. First',
        '   • Inner',
        '2. Second',
        '',
        'run  <x>',
        '',
        '  **raw**',
      ].join('\n'),
    },
  );
});

test('a list item keeps its own lines, and a list that starts later keeps its number', () => {
  assert.deepEqual(copies('3. Three\n   more\n\n   ```\n   a\n     b\n   ```\n\n4. Four\nAfter'), {
    html: '<ol start="3"><li>Three<br>more<pre><code>a\n  b</code></pre></li><li>Four</li></ol><p>After</p>',
    plain: '3. Three\n   more\n   a\n     b\n4. Four\n\nAfter',
  });
});

test('a bare URL is a link without the punctuation around it', () => {
  assert.deepEqual(copies('See https://example.com/a_(b), (https://example.com/c). `https://example.com/d`'), {
    html: '<p>See <a href="https://example.com/a_(b)">https://example.com/a_(b)</a>, ' +
      '(<a href="https://example.com/c">https://example.com/c</a>). <code>https://example.com/d</code></p>',
    plain: 'See https://example.com/a_(b), (https://example.com/c). https://example.com/d',
  });
});

test('markup and unsafe links in a message stay text', () => {
  assert.equal(
    copies('<img src=x onerror=alert(1)> [x](javascript:alert(1)) https://example.com/"onclick="x').html,
    '<p>&lt;img src=x onerror=alert(1)&gt; [x](javascript:alert(1)) ' +
      '<a href="https://example.com/">https://example.com/</a>&quot;onclick=&quot;x</p>',
  );
});

test('only bold that formats loses its marks', () => {
  const html = (text: string) => copies(text).html;
  assert.equal(html('**Use `*.ts` files**'), '<p><strong>Use <code>*.ts</code> files</strong></p>');
  assert.equal(html('**bold**text'), '<p><strong>bold</strong>text</p>');
  assert.equal(html('**bold**, (**bold**)'), '<p><strong>bold</strong>, (<strong>bold</strong>)</p>');
  assert.equal(html('**Name:** text'), '<p><strong>Name:</strong> text</p>');
  assert.equal(html('**a** and **b**'), '<p><strong>a</strong> and <strong>b</strong></p>');
  assert.equal(html('**2 * 3** and **/compact**'), '<p><strong>2 * 3</strong> and <strong>/compact</strong></p>');
  assert.equal(
    html('**At https://example.com/**'),
    '<p><strong>At <a href="https://example.com/">https://example.com/</a></strong></p>',
  );
});

test('a code block keeps its tabs, its indent and the text on a line that does not close it', () => {
  assert.deepEqual(copies('```\nall:\n\tmake\n``` not the end\n    x\n```\nAfter'), {
    html: '<pre><code>all:\n\tmake\n``` not the end\n    x</code></pre><p>After</p>',
    plain: 'all:\n\tmake\n``` not the end\n    x\n\nAfter',
  });
  assert.deepEqual(copies('```\n    x\n```').plain, '    x');
  assert.deepEqual(copies('-\tOne\n\t- Two\n\n\t```\n\t\tmake\n\t```'), {
    html: '<ul><li>One<ul><li>Two</li></ul><pre><code>\tmake</code></pre></li></ul>',
    plain: '• One\n  • Two\n  \tmake',
  });
});

test('a numbered list keeps the numbers as typed', () => {
  assert.deepEqual(copies('1. one\n3. three\n4. four\n4. again'), {
    html: '<ol><li>one</li><li value="3">three</li><li>four</li><li value="4">again</li></ol>',
    plain: '1. one\n3. three\n4. four\n4. again',
  });
});

test('a bare URL ends before a curly quote and keeps its square brackets', () => {
  assert.deepEqual(copies('“https://example.com/a” [https://example.com/a[1]]'), {
    html: '<p>“<a href="https://example.com/a">https://example.com/a</a>” ' +
      '[<a href="https://example.com/a[1]">https://example.com/a[1]</a>]</p>',
    plain: '“https://example.com/a” [https://example.com/a[1]]',
  });
});

test('a message with Windows line ends copies like any other', () => {
  assert.deepEqual(copies('Hi\r\nSam\r\n\r\n- One\r\n- Two\r\n\r\n```\r\na\r\nb\r\n```\r\n'), {
    html: '<p>Hi<br>Sam</p><ul><li>One</li><li>Two</li></ul><pre><code>a\nb</code></pre>',
    plain: 'Hi\nSam\n\n• One\n• Two\n\na\nb',
  });
});

test('a diff in a message copies as the text it was sent as', () => {
  assert.deepEqual(copies('Look:\n```diff\n keep\n-a < b\n+a > b\n```'), {
    html: '<p>Look:</p><pre><code> keep\n-a &lt; b\n+a &gt; b</code></pre>',
    plain: 'Look:\n\n keep\n-a < b\n+a > b',
  });
});

test('a copy loses nothing but the marks that format', () => {
  const asTyped = [
    'compare src/**/a.ts and src/**/b.ts',
    'call f(**args, **kwargs)',
    'f(**a,**b) and x**2 + y**2, 2**3**4',
    '2 ** 3 ** 4',
    'pass **kwargs or x**2',
    '**/a.ts and lib/**',
    '{**/a,**/b} --in=**/a --out=**/b',
    'an open ` tick, an open ** mark and ***three***',
    'a * b * c, _x_, ~y~, # z, > q, a\\b, 50% & <b>"x"</b>',
    '[x](javascript:alert(1)) [y] (z) [w](not a link)',
    '01. zero first\n12345678901. too long to count',
    '```\nnever closed',
    '---',
  ];
  for (const text of asTyped) assert.equal(copies(text).plain, text);

  const changed: [string, string][] = [
    ['**a** ** b and `**c**`', 'a ** b and **c**'],
    ['- a ** b\n  - src/**/c', '• a ** b\n  • src/**/c'],
    ['[a**b](https://example.com/x_(y))**2', 'a**b (https://example.com/x_(y))**2'],
    ['```one\ntwo```', 'one\ntwo'],
    ['```two words```\n```\nx\n```', 'two words\n\nx'],
    ['0. zero\n2) two', '0. zero\n2. two'],
  ];
  for (const [text, plain] of changed) assert.equal(copies(text).plain, plain);
});

/** What the page gets about the answers no agent has read. */
const unread = async (url: string) => (await fetch(`${url}api/unread`)).json();

/** Makes a submission as old as if it had been sent that many seconds ago. */
function ageSubmission(dir: string, n: number, seconds: number) {
  const at = Date.now() / 1000 - seconds;
  utimesSync(join(dir, 'submissions', `${n}.json`), at, at);
}

test('a submission is unread after 5 seconds, until the command in the message reads it', async () => {
  const dir = join(scratch, "Sam's late desk");
  const url = await push(dir, workstream(), workstream({ id: 'other' }));
  await post(url, 'draft', { brief: 1, key: 'api/gate', picked: ['No'], notes: 'a secret note' });
  assert.equal(await unread(url), null);
  await post(url, 'submit', { brief: 1 });

  const fresh = await unread(url);
  assert.deepEqual([fresh.late, fresh.workstreams], [[], []]);
  assert.ok(fresh.askAgainIn > 3_000 && fresh.askAgainIn <= 5_000, String(fresh.askAgainIn));
  ageSubmission(dir, 1, 4);
  assert.deepEqual((await unread(url)).late, []);
  const tabNumbers = await (await fetch(new URL('../../api/pages', url))).json();
  ageSubmission(dir, 1, 6);
  const { late, workstreams, message } = await unread(url);
  assert.deepEqual([late, workstreams], [[1], ['api']]);
  assert.deepEqual((await view(url)).unread.workstreams, ['api']);
  assert.doesNotMatch(message, /secret|\bNo\b/);
  assert.deepEqual(await (await fetch(new URL('../../api/pages', url))).json(), tabNumbers);

  const command = message.split('\n').find((line: string) => line.startsWith('ea-page '));
  const PATH = `${join(import.meta.dirname, 'bin')}:${process.env.PATH}`;
  const printed = execFileSync('sh', ['-c', command], { env: { ...env, PATH }, encoding: 'utf8' });
  assert.equal(JSON.parse(printed).workstreams[0].answers[0].notes, 'a secret note');
  assert.equal(await unread(url), null);
});

test('each unread submission marks its workstreams through a new brief, until a wait reads it', async () => {
  const dir = join(scratch, 'two-unread');
  const url = await push(dir, workstream(), workstream({ id: 'other' }));
  await post(url, 'note', { notes: 'only a note' });
  await post(url, 'submit', { brief: 1 });
  ageSubmission(dir, 1, 60);
  const noteOnly = await unread(url);
  assert.deepEqual([noteOnly.late, noteOnly.workstreams], [[1], []]);

  for (const [n, id] of [[2, 'api'], [3, 'other']] as const) {
    await post(url, 'draft', { brief: 1, key: `${id}/send`, picked: ['Done'], notes: '' });
    await post(url, 'submit', { brief: 1 });
    if (n === 2) ageSubmission(dir, n, 60);
  }
  assert.deepEqual((await unread(url)).workstreams, ['api']);
  ageSubmission(dir, 3, 60);
  await push(dir, workstream(), workstream({ id: 'other' }));
  assert.deepEqual((await unread(url)).workstreams, ['api', 'other']);

  await wait(dir);
  await wait(dir);
  const last = await unread(url);
  assert.deepEqual([last.late, last.workstreams], [[3], ['other']]);
});

test('a submission a live wait takes is not unread', async () => {
  const dir = join(scratch, 'live-wait');
  const url = await push(dir, workstream());
  const waiting = run('wait', dir);
  await post(url, 'note', { notes: 'hello' });
  await post(url, 'submit', { brief: 1 });
  assert.equal((await waiting).code, 0);
  assert.equal(await unread(url), null);
});

test('the message for two unread submissions says how often to run the command, and that reads both', async () => {
  const dir = join(scratch, 'read-both');
  const url = await push(dir, workstream());
  for (const notes of ['first', 'second']) {
    await post(url, 'note', { notes });
    await post(url, 'submit', { brief: 1 });
  }
  assert.match((await unread(url)).message, /Run this command 2 times/);
  assert.equal(JSON.parse((await wait(dir)).stdout).notes, 'first');
  assert.doesNotMatch((await unread(url)).message, /times/);
  assert.equal(JSON.parse((await wait(dir)).stdout).notes, 'second');
  assert.equal(await unread(url), null);
});

test('a brief still shows when its submissions cannot be read', async () => {
  const dir = join(scratch, 'broken-submission');
  const url = await push(dir, workstream());
  await post(url, 'note', { notes: 'hello' });
  await post(url, 'submit', { brief: 1 });
  const path = join(dir, 'submissions', '1.json');
  for (const content of ['{"brief": 1,', '{}', '{"submission": {}}']) {
    writeFileSync(path, content);
    ageSubmission(dir, 1, 60);
    const shown = await view(url);
    assert.deepEqual([shown.title, shown.unread], ['Brief', null], content);
    assert.equal(await unread(url), null);
  }
  rmSync(join(dir, 'submissions'), { recursive: true });
  writeFileSync(join(dir, 'submissions'), 'not a folder');
  assert.equal((await view(url)).title, 'Brief');
});

const sending = (message?: string, extra: Record<string, unknown> = {}) =>
  workstream({ questions: [], concerns: [], actions: [{ id: 'send', text: 'Send it.', message, ...extra }] });

const edited = (text: string, extra: Record<string, unknown> = {}) =>
  ({ brief: 1, key: 'api/send', picked: [], notes: '', edit: { text, newer: false }, ...extra });

const sentActions = async (dir: string) =>
  JSON.parse((await wait(dir)).stdout).workstreams.flatMap((ws: { actions: unknown[] }) => ws.actions);

test('an edited message is kept, and reaches the agent as a field of its own', async () => {
  const dir = join(scratch, 'edit');
  const url = await push(dir, sending('Hi Sam, it is ready.'));
  assert.equal(await post(url, 'draft', edited('Hey Sam, it is *nearly* ready. ')), 200);
  await run('stop');
  const [reopened] = (await run('open', dir)).stdout.split('\n');
  const kept = { picked: [], notes: '', edit: { text: 'Hey Sam, it is *nearly* ready. ', newer: false } };
  assert.deepEqual((await view(reopened)).drafts, { 'api/send': kept });

  assert.equal(await post(reopened, 'submit', { brief: 1 }), 200);
  assert.deepEqual(await sentActions(dir), [
    { id: 'send', done: false, notes: '', message: 'Hey Sam, it is *nearly* ready. ' },
  ]);
  const { at, ...sent } = (await view(reopened)).sent['api/send'];
  assert.deepEqual(sent, kept);
  assert.equal(await next(dir), 'do act on submission 1, claimed but not marked handled: ' +
    `${join(dir, 'submissions', '1.json')}\n${START_WAIT}wait 1 open for the user\n${latestLine(dir, 1)}`);

  await post(reopened, 'draft', edited('Hey Sam.', { picked: ['Done'], notes: 'posted it' }));
  await post(reopened, 'submit', { brief: 1 });
  assert.deepEqual(await sentActions(dir), [
    { id: 'send', done: true, notes: 'posted it', message: 'Hey Sam.' },
  ]);
});

test('a text that differs only in the space at line ends, or is empty, is no edit', async () => {
  const dir = join(scratch, 'edit-same');
  const url = await push(dir, sending('Hi Sam,\r\n\r\n- One\r\n'));
  for (const text of ['Hi Sam,\n\n- One', 'Hi Sam,  \n\n- One\n\n', '', ' \n ']) {
    await post(url, 'draft', edited('Real'));
    assert.equal(await post(url, 'draft', edited(text)), 200);
    assert.deepEqual((await view(url)).drafts, {}, JSON.stringify(text));
  }
  assert.equal(await post(url, 'submit', { brief: 1 }), 400);

  await post(url, 'draft', edited('Hi Sam,\n\n - One', { picked: ['Done'] }));
  await post(url, 'draft', edited('', { picked: ['Done'] }));
  await post(url, 'submit', { brief: 1 });
  assert.deepEqual(await sentActions(dir), [{ id: 'send', done: true, notes: '' }]);
});

test('an edit is a draft on an open action', async () => {
  const dir = join(scratch, 'edit-next');
  const url = await push(dir, sending('Hi'));
  await answer(url, 1, 'api/send', ['Done']);
  await wait(dir);
  await pushHandled(dir, '1');
  assert.equal(await next(dir), `note nothing to do\n${latestLine(dir, 2)}`);
  await post(url, 'draft', edited('Hello', { brief: 2 }));
  assert.equal(await next(dir), `${START_WAIT}wait 1 open for the user\nnote 1 draft not sent\n${latestLine(dir, 2)}`);
});

test('a push keeps an edit, and marks it when the agent has a newer text', async () => {
  const dir = join(scratch, 'edit-push');
  const url = await push(dir, sending('One'));
  const draft = async () => (await view(url)).drafts['api/send'];
  await post(url, 'draft', edited('Mine', { picked: ['Done'] }));
  await push(dir, sending('One'));
  assert.deepEqual(await draft(), { picked: ['Done'], notes: '', edit: { text: 'Mine', newer: false } });
  await push(dir, sending('One', { detail: 'Soon.' }));
  assert.deepEqual(await draft(), { picked: [], notes: '', edit: { text: 'Mine', newer: false } });
  await push(dir, sending('Two'));
  assert.deepEqual(await draft(), { picked: [], notes: '', edit: { text: 'Mine', newer: true } });
  await push(dir, sending('Two', { detail: 'Later.' }));
  assert.deepEqual(await draft(), { picked: [], notes: '', edit: { text: 'Mine', newer: true } });
  await push(dir, sending());
  assert.deepEqual(await draft(), { picked: [], notes: '', edit: { text: 'Mine', newer: true } });
  await push(dir, sending('Mine\n'));
  assert.equal(await draft(), undefined);

  await post(url, 'draft', edited('Yours', { brief: 7, notes: 'softer' }));
  await push(dir, sending('Yours'));
  assert.deepEqual(await draft(), { picked: [], notes: 'softer' });
});

test('a done action stays done when the next brief takes over the text he posted, and only then', async () => {
  const dir = join(scratch, 'edit-taken');
  const url = await push(dir, sending('One'));
  await post(url, 'draft', edited('Mine', { picked: ['Done'] }));
  await post(url, 'submit', { brief: 1 });
  await push(dir, sending('Mine'));
  const { at, ...sent } = (await view(url)).sent['api/send'];
  assert.deepEqual(sent, { picked: ['Done'], notes: '' });
  await push(dir, sending('Mine', { text: 'Send it again.' }));
  assert.deepEqual((await view(url)).sent, {});

  await post(url, 'draft', edited('Ours', { brief: 3 }));
  await post(url, 'submit', { brief: 3 });
  await push(dir, sending('Ours', { text: 'Send it again.' }));
  assert.deepEqual((await view(url)).sent, {});
});

test('a page from before edits loses none, and a page learns from a link that the server keeps them', async () => {
  const dir = join(scratch, 'edit-old-page');
  const url = await push(dir, sending('One'));
  assert.equal((await view(url)).links.edit.method, 'POST');
  await post(url, 'draft', edited('Mine'));
  const old = { brief: 1, key: 'api/send', picked: [], notes: '' };
  await post(url, 'draft', old);
  assert.equal((await view(url)).drafts['api/send'].edit.text, 'Mine');
  await post(url, 'submit', { brief: 1 });
  await post(url, 'draft', { ...old, picked: ['Done'] });
  await post(url, 'submit', { brief: 1 });
  await wait(dir);
  assert.deepEqual(await sentActions(dir), [{ id: 'send', done: true, notes: '', message: 'Mine' }]);
  await post(url, 'draft', { ...old, notes: 'x', edit: null });
  assert.deepEqual((await view(url)).drafts['api/send'], { picked: [], notes: 'x' });
});

test('an edit that is not one, is too long or is not on an action is refused, and the last one stays', async () => {
  const dir = join(scratch, 'edit-bad');
  const url = await push(dir, workstream({ actions: [{ id: 'send', text: 'Send it.', message: 'One' }] }));
  assert.equal(await post(url, 'draft', edited('x'.repeat(20_000))), 200);
  const bad = [
    edited('x'.repeat(20_001)),
    { ...edited(''), edit: 'Mine' },
    { ...edited(''), edit: { text: 'Mine' } },
    { ...edited(''), edit: { text: 1, newer: false } },
    edited('Mine', { key: 'api/risk' }),
  ];
  for (const body of bad) assert.equal(await post(url, 'draft', body), 400);
  assert.equal((await view(url)).drafts['api/send'].edit.text.length, 20_000);
});

test('an edit undone after it was sent stays undone, and a pick or note sent with it still shows as sent', async () => {
  const dir = join(scratch, 'undo-sent');
  const url = await push(dir, sending('One'));
  const none = { brief: 1, key: 'api/send', picked: [], notes: '', edit: null };
  const sentWith = async (extra: Record<string, unknown>) => {
    await post(url, 'draft', edited('Mine', extra));
    assert.equal(await post(url, 'submit', { brief: 1 }), 200);
    return (await view(url)).sent['api/send'].at;
  };
  const left = async () => {
    const { drafts, sent } = await view(url);
    assert.deepEqual(drafts, {});
    return sent['api/send'];
  };

  let at = await sentWith({ picked: ['Done'], notes: 'softer' });
  await post(url, 'draft', none);
  assert.deepEqual(await left(), { picked: ['Done'], notes: 'softer', edit: { text: 'Mine', newer: false }, at });
  await post(url, 'draft', { ...none, picked: ['Done'], reopened: at });
  await post(url, 'draft', { brief: 1, key: 'api/send', picked: [], notes: '' });
  assert.deepEqual(await left(), { picked: ['Done'], notes: 'softer', at });

  at = await sentWith({});
  await post(url, 'draft', { ...none, reopened: at });
  assert.equal(await left(), undefined);
});

test('the page knows which undone text the agent has, until a new message or another answer', async () => {
  const dir = join(scratch, 'undo-known');
  let url = await push(dir, sending('One'));
  let brief = 1;
  const pushNext = async (next: unknown) => {
    await push(dir, next);
    brief += 1;
  };
  const undoSent = async (extra: Record<string, unknown> = {}) => {
    await post(url, 'draft', edited('Mine', { brief, ...extra }));
    assert.equal(await post(url, 'submit', { brief }), 200);
    const { at } = (await view(url)).sent['api/send'];
    await post(url, 'draft', { brief, key: 'api/send', picked: [], notes: '', edit: null, reopened: at });
  };
  const known = async () => (await view(url)).undone['api/send'];

  assert.equal(await known(), undefined);
  await undoSent();
  assert.equal(await known(), 'Mine');
  await run('stop');
  [url] = (await run('open', dir)).stdout.split('\n');
  assert.equal(await known(), 'Mine');
  await pushNext(sending('One', { text: 'Send it soon.' }));
  assert.equal(await known(), 'Mine');
  await post(url, 'draft', edited('Not sent yet', { brief }));
  assert.equal(await known(), 'Mine');
  await pushNext(sending('Two'));
  assert.equal(await known(), undefined);

  await undoSent({ picked: ['Done'] });
  assert.equal(await known(), 'Mine');
  await post(url, 'draft', { brief, key: 'api/send', picked: ['Done'], notes: '' });
  await post(url, 'submit', { brief });
  assert.equal(await known(), undefined);
  const { submission } = JSON.parse(readFileSync(join(dir, 'submissions', '3.json'), 'utf8'));
  assert.deepEqual(submission.workstreams[0].actions, [{ id: 'send', done: true, notes: '' }]);
});

test('a correction of a sent action survives the agent taking over the text he posted', async () => {
  const dir = join(scratch, 'correct-sent');
  const url = await push(dir, sending('One'));
  await post(url, 'draft', edited('Mine', { picked: ['Done'] }));
  await post(url, 'submit', { brief: 1 });
  await post(url, 'draft', edited('Mine'));
  await push(dir, sending('Mine'));
  const { drafts, sent } = await view(url);
  assert.deepEqual({ drafts, sent }, { drafts: {}, sent: {} });
});

test('a submit is refused when the page shows another message than it would send', async () => {
  const dir = join(scratch, 'stale-submit');
  const url = await push(dir, sending('One'));
  const submit = async (body: Record<string, unknown>) => {
    const res = await fetch(`${url}api/submit`, { method: 'POST', body: JSON.stringify({ brief: 1, ...body }) });
    return [res.status, await res.text()];
  };
  const refusal = [409, 'a message in API changed on another page. Check it, then submit again.'];
  await post(url, 'draft', edited('B text', { picked: ['Done'] }));
  assert.deepEqual(await submit({ edits: { 'api/send': 'A text' } }), refusal);
  assert.deepEqual(await submit({ edits: {} }), refusal);
  await post(url, 'draft', edited('', { picked: ['Done'] }));
  assert.deepEqual(await submit({ edits: { 'api/send': 'A text' } }), refusal);
  assert.deepEqual(Object.keys((await view(url)).drafts), ['api/send']);

  assert.equal((await submit({ edits: {} }))[0], 200);
  await post(url, 'draft', edited('B text'));
  assert.equal((await submit({ edits: { 'api/send': 'B text' } }))[0], 200);
  await post(url, 'draft', edited('From an older page'));
  assert.equal((await submit({}))[0], 200);
});

test('a brief warns about a wait on the user that nothing on the page asks him about', async () => {
  const dir = join(scratch, 'unasked');
  const file = join(scratch, 'unasked-brief.json');
  const warnings = async (extra: Record<string, unknown>) => {
    const silent = { status: 'in-progress', actions: [], concerns: [], questions: [] };
    writeFileSync(file, JSON.stringify({
      title: 'Brief', asOf: '2026-01-02T03:04:05Z', summary: 'All is well.', workstreams: [workstream({ ...silent, ...extra })],
    }));
    const { code, stdout, stderr } = await run('brief', dir, file);
    assert.equal(code, 0, stderr);
    assert.match(stdout, /^http/);
    return stderr;
  };
  const task = (extra: Record<string, unknown>) => ({ id: 'ship', text: 'Ship it', state: 'todo', ...extra });
  const approval = { tasks: [task({ waitsOn: 'your approval of stage 1' })] };
  const session = { terminal: 't-ask', name: 'ask' };

  assert.equal(
    await warnings(approval),
    'warning: workstream "api": task "ship" waits on your approval of stage 1, but the workstream has nothing for the user to answer. Add a question, an action or a concern, or remove waitsOn if the wait is over.\n',
  );
  assert.equal(
    await warnings({ status: 'waiting-on-you' }),
    'warning: workstream "api": the status is waiting-on-you, but the workstream has nothing for the user to answer. Add a question, an action or a concern, or change the status.\n',
  );

  assert.equal(await warnings({ ...approval, questions: [question('gate')] }), '');
  assert.equal(await warnings({ ...approval, actions: [{ id: 'send', text: 'Send it.' }] }), '');
  assert.equal(await warnings({ ...approval, concerns: [{ id: 'risk', level: 'low', title: 'A risk', proposal: 'Fix it.' }] }), '');
  assert.equal(await warnings({ status: 'waiting-on-you', sessions: [session] }), '', 'a grill of the session may ask him');
  assert.equal(await warnings({ tasks: [task({ waitsOn: 'the review of your change' })] }), '');
  assert.equal(await warnings({ tasks: [task({ state: 'done', waitsOn: 'your approval' })] }), '');
  assert.equal(await warnings({
    tasks: [task({ id: 'build', state: 'doing' }), task({ needs: ['build'], waitsOn: 'your approval' })],
  }), '', 'he cannot approve what is not built yet');
});

test('a pushed brief is shown, and warns about each field and each line of a file that the page ignores', async () => {
  const dir = join(scratch, 'ignored');
  const short = join(scratch, 'ignored-short.ts');
  writeFileSync(short, 'one\ntwo\n');
  const gone = join(scratch, 'ignored-gone.ts');
  assert.deepEqual(await warningsOf(dir, workstream({
    question: [question('lost')],
    tasks: [{ id: 'ship', text: 'Ship it', state: 'todo', waitOn: 'Sam' }],
    questions: [question('gate', { multiselect: true, context: [{ path: gone }, { path: short, lines: '3-4' }] })],
  })), [
    'warning: workstream "api": questions[0] ("gate").multiselect is no field here, so the page ignores it',
    'warning: workstream "api": question is no field here, so the page ignores it',
    'warning: workstream "api": tasks[0] ("ship").waitOn is no field here, so the page ignores it',
    `warning: workstream "api": questions[0] ("gate").context[0] shows no lines: ENOENT: no such file or directory, open '${gone}'`,
    `warning: workstream "api": questions[0] ("gate").context[1].lines starts past the end of ${short}, which has 2 lines`,
  ]);
});

test('a question brings the answers of other agents to the page, and a wrong one is refused', async () => {
  const dir = join(scratch, 'panel');
  const panel = [
    { name: 'panel-opus', answer: 'Yes', confidence: 'high', reason: 'cheap', evidence: ['src/a.ts:12'] },
    { name: 'panel-sol', answer: 'Neither' },
  ];
  const asked = (peers: unknown) => workstream({ questions: [question('gate', { panel: peers })] });
  const url = await push(dir, asked(panel));
  assert.deepEqual((await view(url)).workstreams[0].questions[0].panel, [
    { name: 'panel-opus', answer: 'Yes', confidence: 'high', reason: 'cheap', evidence: ['src/a.ts:12'] },
    { name: 'panel-sol', answer: 'Neither', confidence: '', reason: '', evidence: [] },
  ]);
  await assert.rejects(
    push(dir, asked([{ name: 'panel-opus', answer: 'Yes', confidence: 'sure' }])),
    /workstream "api": questions\[0\] \("gate"\)\.panel\[0\]\.confidence must be high, medium or low/,
  );
  await assert.rejects(push(dir, workstream({ questions: [question('a/b')] })), /id "a\/b" may hold only/);
});

test('a brief with mistakes in several questions is refused with all of them', async () => {
  const options = [{ label: 'Yes' }, { label: 'No' }];
  const wrong = [question('gate', { options, multiSelect: 'yes' }), question('fine'), question('plain', { options })];
  const other = workstream({ id: 'web', concerns: [{ id: 'risk', level: 'low', title: 'A risk' }] });
  await assert.rejects(push(join(scratch, 'several-wrong'), workstream({ questions: wrong }), other), {
    message: [
      'ea-page: workstream "api": questions[0] ("gate").options need exactly one recommended option, not 0',
      'workstream "api": questions[0] ("gate").multiSelect must be true or false',
      'workstream "api": questions[2] ("plain").options need exactly one recommended option, not 0',
      'workstream "web": concerns[0] ("risk").proposal must be a non-empty string',
      '',
    ].join('\n'),
  });
});

test('a stored brief can be pushed again as it is, with the fields that were left out', async () => {
  const dir = join(scratch, 'stored-again');
  const stored = (n: number) => JSON.parse(readFileSync(join(dir, 'briefs', `${n}.json`), 'utf8')).workstreams;
  await push(dir, workstream({
    tasks: [task('a')],
    questions: [question('gate', { panel: [{ name: 'panel-sol', answer: 'Neither' }], context: [{ path: cli }] })],
    progress: { waitingOnOthers: [{ who: 'Sam', text: 'The review' }] },
    settled: [{ id: 'retry', decision: 'Drop it' }],
    sessions: [{ terminal: 't1', name: 'Builder' }],
    sources: [{ label: 'Code', path: cli }],
  }));
  const [first] = stored(1);
  assert.deepEqual([first.nextStep, first.tasks[0].url, first.questions[0].panel[0].confidence], [null, '', '']);
  await push(dir, first);
  assert.deepEqual(stored(2), [first]);
});

test('an answer to a question without a panel stays, because the stored shape of the question has not grown', async () => {
  const dir = join(scratch, 'panel-old');
  const url = await push(dir, workstream({ questions: [question('gate')] }));
  const [stored] = JSON.parse(readFileSync(join(dir, 'briefs', '1.json'), 'utf8')).workstreams;
  assert.deepEqual(stored.questions, [{
    id: 'gate', header: '', question: 'Question gate?', context: [],
    options: [{ label: 'Yes', description: '', recommended: true }, { label: 'No', description: '', recommended: false }],
    multiSelect: false, escalated: false,
  }]);
  await post(url, 'draft', { brief: 1, key: 'api/gate', picked: ['Yes'], notes: '' });
  await post(url, 'submit', { brief: 1 });
  await push(dir, workstream({ questions: [question('gate', { panel: [] })] }));
  assert.deepEqual(Object.keys((await view(url)).sent), ['api/gate']);
});

test('an answer stays when the answers of other agents are added, changed or dropped later', async () => {
  const dir = join(scratch, 'panel-late');
  const asked = (panel?: unknown) => workstream({ questions: [question('gate', { panel }), question('plain', { panel })] });
  const url = await push(dir, asked());
  await post(url, 'draft', { brief: 1, key: 'api/gate', picked: ['Yes'], notes: '' });
  await post(url, 'submit', { brief: 1 });
  await post(url, 'draft', { brief: 1, key: 'api/plain', picked: ['No'], notes: 'why' });
  for (const panel of [[{ name: 'panel-opus', answer: 'Yes' }], [{ name: 'panel-opus', answer: 'No' }], undefined]) {
    await push(dir, asked(panel));
    const { workstreams: [ws], drafts, sent } = await view(url);
    assert.equal(ws.questions[0].panel?.[0].answer, panel?.[0].answer);
    assert.deepEqual(drafts, { 'api/plain': { picked: ['No'], notes: 'why' } });
    assert.deepEqual(Object.keys(sent), ['api/gate']);
  }
});

test('log prints each submission with the words of the brief it answered', async () => {
  const dir = join(scratch, 'log');
  const url = await push(dir, workstream({
    questions: [question('gate', { header: 'Gate' }), question('plain')],
    actions: [{ id: 'send', text: 'Send it.', message: 'Hi Sam' }],
  }));
  assert.equal((await run('log', dir)).stdout, '\n');
  await post(url, 'draft', { brief: 1, key: 'api/gate', picked: ['No'], notes: 'too early\n\n## Later\nin May' });
  await post(url, 'draft', { brief: 1, key: 'api/plain', picked: [], notes: 'which one?' });
  await post(url, 'draft', { brief: 1, key: 'api/risk', picked: ['Agree'], notes: '' });
  await post(url, 'draft', {
    brief: 1, key: 'api/send', picked: ['Done'], notes: '', edit: { text: 'Hi Sam,\n\nit is ready', newer: false },
  });
  await post(url, 'note', { notes: 'back on Monday' });
  await post(url, 'submit', { brief: 1 });
  await push(dir, workstream({ questions: [question('gate', { question: 'Reworded?' })] }));
  await post(url, 'draft', { brief: 2, key: 'api/gate', picked: ['Yes'], notes: '' });
  await post(url, 'submit', { brief: 2 });

  const { code, stdout, stderr } = await run('log', dir);
  assert.equal(code, 0, stderr);
  assert.equal(stdout.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, 'TIME'), `## Submission 1, TIME, on brief 1

- Note: back on Monday

### API: Send it.

- Done: yes
- Message, edited by the user:

  > Hi Sam,
  >
  > it is ready

### API: Gate

Question gate?

- Choice: No
- Notes:

  > too early
  >
  > ## Later
  > in May
- Rejected: Yes (recommended)

### API: plain

Question plain?

- Choice: none, still undecided
- Notes: which one?

### API: A risk

Proposal: Fix it.

- Response: Agree

## Submission 2, TIME, on brief 2

### API: gate

Reworded?

- Choice: Yes
- Rejected: No

`);
  assert.equal((await wait(dir)).code, 0, 'log leaves each submission for wait');
  assert.equal((await run('log', join(scratch, 'no-desk'))).code, 1);
});

test('list --open shows only the desks of the tenant that wait on the user', async () => {
  const shop = join(scratch, 'list-shop');
  const cafe = join(scratch, 'list-cafe');
  makeRepo(shop);
  makeRepo(cafe);
  const waitsDir = join(scratch, 'list-waits');
  const quietDir = join(scratch, 'list-quiet');
  const waits = await pushIn(shop, waitsDir, workstream());
  const quietUrl = await pushIn(shop, quietDir, quiet({}));
  await pushIn(cafe, join(scratch, 'list-other'), workstream());
  const list = async (...args: string[]) => (await exec(cli, { env, cwd: shop }, ['list', ...args])).stdout;

  assert.equal(await list('--open'), `Brief\tbrief 1, 4 waiting on the user\t${waits}\t${realpathSync(waitsDir)}\n`);
  assert.equal(
    await list(),
    `Brief\tbrief 1, 4 waiting on the user\t${waits}\t${realpathSync(waitsDir)}\nBrief\tbrief 1, nothing waits on the user\t${quietUrl}\t${realpathSync(quietDir)}\n`,
  );
  assert.equal((await run('list', '--all')).code, 64);
});

test('list names a desk with a damaged brief and goes on', async () => {
  const shop = join(scratch, 'list-damaged');
  makeRepo(shop);
  const broken = join(scratch, 'list-broken');
  await pushIn(shop, broken, workstream());
  const wholeDir = join(scratch, 'list-whole');
  const url = await pushIn(shop, wholeDir, workstream());
  writeFileSync(join(broken, 'briefs', '1.json'), '{"title":');
  const { code, stdout, stderr } = await exec(cli, { env, cwd: shop }, ['list', '--open']);
  // The other tests share the server, and it reads every desk.
  rmSync(broken, { recursive: true });
  assert.equal(code, 0, stderr);
  assert.equal(stdout, `Brief\tbrief 1, 4 waiting on the user\t${url}\t${realpathSync(wholeDir)}\n`);
  assert.match(stderr, /^warning: cannot read the latest brief in .*list-broken: /);
});

test('a brief shows copies of its pictures, which stay when the files are gone', async () => {
  const dir = join(scratch, 'pictures');
  const file = join(scratch, 'after.png');
  const entry = (label: string) => ({ image: file, label });
  writeFileSync(file, png(30, 20, 1));
  const url = await push(dir, workstream({
    images: [entry('The page')],
    actions: [{ id: 'send', text: 'Send it.', images: [entry('The mail')] }],
    concerns: [{ id: 'risk', level: 'high', title: 'A risk', proposal: 'Fix it.', images: [entry('The risk')] }],
    questions: [question('gate', { context: [entry('After'), { label: 'code', code: 'x' }] })],
  }));
  rmSync(file);
  const { contexts } = await view(url);
  assert.deepEqual(
    Object.entries<{ caption: string }[]>(contexts).map(([key, shown]) => [key, shown.map((c) => c.caption)]),
    [['api', ['The page']], ['api/send', ['The mail']], ['api/gate', ['After', 'code']], ['api/risk', ['The risk']]],
  );
  const { href, width, height } = contexts['api/gate'][0].picture;
  assert.deepEqual([width, height], [30, 20]);
  assert.deepEqual(contexts['api/gate'][0].rows, [], 'a tab from before pictures cannot draw a card without rows');
  const res = await fetch(new URL(href, url));
  assert.deepEqual(Buffer.from(await res.arrayBuffer()), png(30, 20, 1));
  assert.equal(res.headers.get('content-type'), 'image/png');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(readdirSync(join(dir, 'pictures')).length, 1);
  assert.ok(!readFileSync(join(dir, 'briefs', '1.json'), 'utf8').includes(file));
});

test('a picture is served only with the token, and only from the folder of its desk', async () => {
  const dir = join(scratch, 'picture-route');
  const file = join(scratch, 'mine.png');
  const other = join(scratch, 'theirs.png');
  writeFileSync(file, png(4, 4, 3));
  writeFileSync(other, png(4, 4, 4));
  const url = await push(dir, workstream({ images: [{ image: file, label: 'Mine' }] }));
  const elsewhere = await push(join(scratch, 'picture-other'), workstream({ images: [{ image: other, label: 'Theirs' }] }));
  const nameIn = async (at: string) => new URL((await view(at)).contexts.api[0].picture.href, at).searchParams.get('name')!;
  const [mine, theirs] = [await nameIn(url), await nameIn(elsewhere)];
  symlinkSync(other, join(dir, 'pictures', 'link.png'));
  const status = async (name: string) => (await fetch(`${url}api/picture?${new URLSearchParams({ name })}`)).status;
  assert.equal(await status(mine), 200);
  const refused = [theirs, 'link.png', other, `../../picture-other/pictures/${theirs}`, '../briefs/1.json', '..', '.', '', 'a\0.png'];
  for (const name of refused) assert.equal(await status(name), 404, name);
  assert.equal((await fetch(`${url}api/picture`)).status, 404);
  const token = new URL(url).pathname.split('/')[1];
  assert.equal((await fetch(`${url.replace(token, 'wrong')}api/picture?name=${mine}`)).status, 404);
  assert.equal((await fetch(`${new URL(url).origin}/ea/api/picture?name=${mine}`)).status, 404);
});

test('an HTML file opens outside the token at an address that opens nothing else, and may do nothing but run', async () => {
  const dir = join(scratch, 'shown');
  const [file, other] = [join(scratch, 'list.html'), join(scratch, 'map.html')];
  const content = '<!doctype html><title>List</title><script>document.title = 1</script>';
  writeFileSync(file, content);
  writeFileSync(other, '<!doctype html><title>Map</title>');
  const url = await push(dir, workstream({ images: [{ html: file, label: 'The list' }] }));
  const elsewhere = await push(join(scratch, 'shown-other'), workstream({ images: [{ html: other, label: 'The map' }] }));
  rmSync(file);
  const { origin, pathname } = new URL(url);
  const token = pathname.split('/')[1];
  const shownIn = async (at: string) => (await view(at)).contexts.api[0];
  const { caption, rows, html: { href } } = await shownIn(url);
  assert.deepEqual([caption, rows], ['The list', []]);
  assert.ok(!href.includes(token));
  const { html: { href: map } } = await shownIn(elsewhere);

  const res = await fetch(origin + href, { headers: { accept: 'text/html' } });
  assert.equal(await res.text(), content);
  assert.deepEqual(
    ['content-type', 'x-content-type-options', 'referrer-policy', 'cache-control', 'set-cookie', 'location', 'access-control-allow-origin'].map((name) => res.headers.get(name)),
    ['text/html; charset=utf-8', 'nosniff', 'no-referrer', 'no-store', null, null, null],
  );
  assert.deepEqual(res.headers.get('content-security-policy')!.split('; '), [
    'sandbox allow-scripts allow-forms allow-modals', "default-src 'none'", "script-src 'unsafe-inline'", "style-src 'unsafe-inline'",
    'img-src data: blob:', 'media-src data: blob:', 'font-src data:', "form-action 'none'", "base-uri 'none'", "frame-ancestors 'none'",
  ]);

  const answer = async (path: string, init: RequestInit = {}) => {
    const res = await fetch(origin + path, init);
    return [res.status, await res.text()];
  };
  const unknown = await answer('/none');
  assert.deepEqual(unknown, [404, 'not found']);
  const [, , key, id, name] = href.split('/');
  const [, , mapKey, mapId, mapName] = map.split('/');
  const refused = [
    `/shown/${mapKey}/${id}/${name}`, `/shown/${key}/${mapId}/${mapName}`, `/shown/${key}/${id}/${mapName}`, `/shown/${key}/${mapId}/${name}`,
    `/shown/${'0'.repeat(64)}/${id}/${name}`, `/shown/${id}/${name}`, `/shown/${key}/${id}/`, `/shown/${key}/${id}`, '/shown/', '/shown',
    `${href}/`, `/shown/${key}/${id}/..%2fbriefs%2f1.json`, `/${token}${href}`,
  ];
  for (const path of refused) assert.equal((await answer(path))[0], 404, path);
  for (const method of ['POST', 'PUT', 'DELETE', 'OPTIONS']) assert.deepEqual(await answer(href, { method }), unknown, method);

  const inside = await fetch(`${url}api/picture?${new URLSearchParams({ name })}`);
  assert.deepEqual([inside.headers.get('content-type'), inside.headers.get('content-disposition')], ['application/octet-stream', 'attachment']);

  const copy = join(dir, 'pictures', name);
  const gone = [404, 'no such file'];
  rmSync(copy);
  assert.deepEqual(await answer(href), gone);
  symlinkSync(other, copy);
  assert.deepEqual(await answer(href), gone);
  rmSync(copy);
  execFileSync('mkfifo', [copy]);
  assert.deepEqual(await answer(href, { signal: AbortSignal.timeout(3000) }), gone);
});

test('a page of no origin, as an HTML file of an agent is, cannot write even with the token', async () => {
  const url = await push(join(scratch, 'no-origin'), workstream());
  const body = JSON.stringify({ brief: 1, key: 'api/send', picked: ['Done'], notes: '' });
  assert.equal((await fetch(`${url}api/draft`, { method: 'POST', headers: { origin: 'null' }, body })).status, 403);
  assert.deepEqual((await view(url)).drafts, {});
});

test('a brief sends its sounds and videos whole or in the parts that a player asks for', async () => {
  const dir = join(scratch, 'media');
  const [audio, video] = [join(scratch, 'mix.wav'), join(scratch, 'motion.mp4')];
  const mix = wav(1);
  writeFileSync(audio, mix);
  writeFileSync(video, MP4);
  const url = await push(dir, workstream({
    images: [{ video, label: 'The page' }],
    actions: [{ id: 'hear', text: 'Listen.', images: [{ audio, label: 'The mix' }] }],
    questions: [question('gate', { context: [{ audio, label: 'The mix' }, { video, label: 'The motion' }] })],
  }));
  rmSync(audio);
  rmSync(video);
  const { contexts } = await view(url);
  const [heard, seen] = contexts['api/gate'];
  assert.deepEqual([heard.caption, heard.rows, seen.caption, seen.rows], ['The mix', [], 'The motion', []]);
  assert.deepEqual([seen.video.width, seen.video.height], [320, 180]);
  assert.deepEqual([contexts.api[0].video, contexts['api/hear'][0].audio], [seen.video, heard.audio]);
  assert.equal(readdirSync(join(dir, 'pictures')).length, 2);

  const ask = async (range?: string, more = {}, href = heard.audio.href) => {
    const res = await fetch(new URL(href, url), { headers: { ...(range && { range }), ...more } });
    const { headers } = res;
    return {
      status: res.status, type: headers.get('content-type'), range: headers.get('content-range'), length: headers.get('content-length'),
      accepts: headers.get('accept-ranges'), sniff: headers.get('x-content-type-options'), cache: headers.get('cache-control'),
      body: Buffer.from(await res.arrayBuffer()),
    };
  };
  const shared = { type: 'audio/wav', accepts: 'bytes', sniff: 'nosniff', cache: 'no-store' };
  const whole = { ...shared, status: 200, range: null, length: '16044', body: mix };
  const part = (range: string, from: number, to: number) => ({ ...shared, status: 206, range, length: String(to - from), body: mix.subarray(from, to) });
  assert.deepEqual(await ask(), whole);
  // What Safari asks first, and what Chrome does.
  assert.deepEqual(await ask('bytes=0-1'), part('bytes 0-1/16044', 0, 2));
  assert.deepEqual(await ask('bytes=0-'), part('bytes 0-16043/16044', 0, 16044));
  assert.deepEqual(await ask('bytes=16000-'), part('bytes 16000-16043/16044', 16000, 16044));
  assert.deepEqual(await ask('bytes=16000-99999'), part('bytes 16000-16043/16044', 16000, 16044));
  assert.deepEqual(await ask('bytes=-44'), part('bytes 16000-16043/16044', 16000, 16044));
  assert.deepEqual(await ask('bytes=-99999'), part('bytes 0-16043/16044', 0, 16044));
  for (const range of ['bytes=16044-', 'bytes=99999-100000', 'bytes=-0']) {
    const { status, range: told, body } = await ask(range);
    assert.deepEqual([status, told, body.length], [416, 'bytes */16044', 0], range);
  }
  for (const range of ['bytes=5-2', 'bytes=-', 'bytes=a-b', 'bytes=0-1,5-6', 'lines=0-1']) assert.deepEqual(await ask(range), whole, range);
  assert.deepEqual(await ask('bytes=0-1', { 'if-range': '"old"' }), whole);
  const film = await ask('bytes=4-7', {}, seen.video.href);
  assert.deepEqual([film.status, film.type, film.body.toString()], [206, 'video/mp4', 'ftyp']);
});

test('a sound is served only from the folder of its desk, and a file that the user attached stays a download', async () => {
  const dir = join(scratch, 'media-route');
  const url = await push(dir, workstream());
  const other = join(scratch, 'secret.wav');
  writeFileSync(other, wav(1));
  mkdirSync(join(dir, 'pictures', 'folder.wav'), { recursive: true });
  symlinkSync(other, join(dir, 'pictures', 'link.wav'));
  execFileSync('mkfifo', [join(dir, 'pictures', 'pipe.mp4')]);
  for (const name of ['link.wav', 'folder.wav', 'pipe.mp4', other, '../../secret.wav', 'none.mp3', 'a\0.wav']) {
    const res = await fetch(`${url}api/picture?${new URLSearchParams({ name })}`, { headers: { range: 'bytes=0-1' }, signal: AbortSignal.timeout(3000) });
    assert.equal(res.status, 404, name);
  }
  mkdirSync(join(dir, 'attachments'), { recursive: true });
  const attached = join(dir, 'attachments', 'song.wav');
  writeFileSync(attached, wav(1));
  const { headers } = await fetch(`${url}api/file?${new URLSearchParams({ path: attached })}`);
  assert.deepEqual([headers.get('content-type'), headers.get('content-disposition')], ['application/octet-stream', 'attachment']);
});

test('a new take of a sound keeps the answer, and log names what he could hear and watch', async () => {
  const dir = join(scratch, 'media-log');
  const [audio, video] = [join(scratch, 'take.wav'), join(scratch, 'take.mp4')];
  writeFileSync(video, MP4);
  const pushed = async (hertz: number) => {
    writeFileSync(audio, wav(1, hertz));
    return push(dir, workstream({ actions: [{ id: 'hear', text: 'Listen.', images: [{ audio, label: 'The mix' }, { video, label: 'The motion' }] }] }));
  };
  const url = await pushed(440);
  const first = (await view(url)).contexts['api/hear'][0].audio.href;
  await post(url, 'draft', { brief: 1, key: 'api/hear', picked: ['Done'], notes: '' });
  await post(url, 'submit', { brief: 1 });
  await pushed(660);
  const { contexts, sent } = await view(url);
  assert.notEqual(contexts['api/hear'][0].audio.href, first);
  assert.deepEqual(Object.keys(sent), ['api/hear']);
  assert.ok((await run('log', dir)).stdout.includes('\n\n- Sound: The mix\n- Video: The motion\n- Done: yes\n'));
});

test('a folder or a named pipe among the pictures is not served, and does not stop the server', async () => {
  const dir = join(scratch, 'picture-pipe');
  const url = await push(dir, workstream());
  mkdirSync(join(dir, 'pictures', 'folder.png'), { recursive: true });
  execFileSync('mkfifo', [join(dir, 'pictures', 'pipe.png')]);
  for (const name of ['folder.png', 'pipe.png']) {
    const res = await fetch(`${url}api/picture?name=${name}`, { signal: AbortSignal.timeout(3000) });
    assert.equal(res.status, 404, name);
  }
});

test('pictures in the field of another kind of item are refused with the right field', async () => {
  const dir = join(scratch, 'wrong-field');
  for (const [extra, message] of [
    [{ questions: [question('gate', { images: [] })] }, 'questions[0] ("gate").images is not a field of a question: put its pictures in context'],
    [{ context: [] }, 'context is only a field of a question: put pictures in images here'],
    [{ actions: [{ id: 'send', text: 'x', context: [] }] }, 'actions[0] ("send").context is only a field of a question'],
    [{ concerns: [{ id: 'risk', level: 'low', title: 'x', proposal: 'y', context: [] }] }, 'concerns[0] ("risk").context is only a field of a question'],
  ] as const) {
    await assert.rejects(push(dir, workstream(extra)), (err: Error) => err.message.includes(`workstream "api": ${message}`));
  }
});

test('a picture taken again shows with the next push and keeps the answers, and one with another label does not', async () => {
  const dir = join(scratch, 'retaken');
  const file = join(scratch, 'retaken.png');
  const pushed = async (shade: number, label = 'After') => {
    writeFileSync(file, png(4, 4, shade));
    const images = [{ image: file, label }];
    return await push(dir, workstream({
      actions: [{ id: 'send', text: 'Send it.', message: shade === 1 ? 'Hi' : 'Hi Sam', images }],
      questions: [question('gate', { context: images }), question('plain', { context: images })],
    }));
  };
  const url = await pushed(1);
  const shown = async () => {
    const { href } = (await view(url)).contexts['api/gate'][0].picture;
    return Buffer.from(await (await fetch(new URL(href, url))).arrayBuffer());
  };
  await post(url, 'draft', { brief: 1, key: 'api/gate', picked: ['Yes'], notes: '' });
  await post(url, 'draft', { brief: 1, key: 'api/send', picked: ['Done'], notes: '', edit: { text: 'Hi Sam', newer: false } });
  await post(url, 'submit', { brief: 1 });
  await post(url, 'draft', { brief: 1, key: 'api/plain', picked: ['No'], notes: 'why' });
  await pushed(2);
  assert.deepEqual(await shown(), png(4, 4, 2));
  const kept = await view(url);
  assert.deepEqual(Object.keys(kept.sent).sort(), ['api/gate', 'api/send']);
  assert.deepEqual(kept.drafts, { 'api/plain': { picked: ['No'], notes: 'why' } });

  await pushed(2, 'After, on a phone');
  const { drafts, sent } = await view(url);
  assert.deepEqual([drafts, sent], [{ 'api/plain': { picked: [], notes: 'why' } }, {}]);
});

test('a brief without pictures is stored as before there were any', async () => {
  const dir = join(scratch, 'no-pictures');
  await push(dir, workstream({ actions: [{ id: 'send', text: 'Send it.', images: [] }] }));
  const [stored] = JSON.parse(readFileSync(join(dir, 'briefs', '1.json'), 'utf8')).workstreams;
  assert.deepEqual(stored.actions, [{ id: 'send', text: 'Send it.', detail: '', command: '' }]);
  assert.deepEqual(stored.concerns, [{ id: 'risk', level: 'high', title: 'A risk', detail: '', proposal: 'Fix it.' }]);
  assert.deepEqual(Object.keys(stored), [
    'id', 'name', 'status', 'headline', 'nextStep', 'tasks', 'progress', 'actions', 'concerns', 'questions', 'sessions', 'sources',
  ]);
  assert.equal(existsSync(join(dir, 'pictures')), false);
});

test('a bad picture is refused with the workstream and field, and log names a good one by its label', async () => {
  const dir = join(scratch, 'picture-log');
  const file = join(scratch, 'log.png');
  writeFileSync(file, png(4, 4, 5));
  const images = [{ image: file, label: 'Before' }, { image: file, label: 'After' }];
  for (const [extra, field] of [
    [{ images: [{ image: 'log.png', label: 'x' }] }, 'images[0].image must be absolute'],
    [{ actions: [{ id: 'send', text: 'Send it.', images: [{ image: file }] }] }, 'actions[0] ("send").images[0].label must be a non-empty string'],
    [{ concerns: [{ id: 'risk', level: 'low', title: 'x', proposal: 'y', images: 'x' }] }, 'concerns[0] ("risk").images must be an array'],
  ] as const) {
    await assert.rejects(push(dir, workstream(extra)), (err: Error) => err.message.includes(`workstream "api": ${field}`));
  }
  const url = await push(dir, workstream({
    actions: [{ id: 'send', text: 'Send it.', images }],
    concerns: [{ id: 'risk', level: 'high', title: 'A risk', proposal: 'Fix it.', images }],
    questions: [question('gate', { context: images })],
  }));
  await post(url, 'draft', { brief: 1, key: 'api/send', picked: ['Done'], notes: '' });
  await post(url, 'draft', { brief: 1, key: 'api/risk', picked: ['Agree'], notes: '' });
  await post(url, 'draft', { brief: 1, key: 'api/gate', picked: ['Yes'], notes: '' });
  await post(url, 'submit', { brief: 1 });
  const { stdout } = await run('log', dir);
  for (const line of ['Done: yes', 'Response: Agree', 'Choice: Yes']) {
    assert.ok(stdout.includes(`\n\n- Picture: Before\n- Picture: After\n- ${line}\n`), line);
  }
});

const RETRY = { id: 'retry', decision: 'Drop the retry', reason: 'It never fires.' };
const settledIn = (settled: unknown[], extra = {}) => workstream({ actions: [], questions: [], concerns: [], settled, ...extra });
const veto = (notes = '', picked = ['Veto'], brief = 1) => ({ brief, key: 'api/settled/retry', picked, notes });

test('a question the user does not understand reaches the agent as unclear, and stays open for the agent', async () => {
  const dir = join(scratch, 'unclear');
  const url = await push(dir, workstream({ actions: [], concerns: [] }));
  assert.equal((await view(url)).links.explain.method, 'POST');
  const gate = { brief: 1, key: 'api/gate', picked: ['No'], notes: 'what is a gate?' };
  await post(url, 'draft', { ...gate, unclear: true });
  // A page from before the button names no mark, and must not clear the one that another page made.
  await post(url, 'draft', gate);
  await post(url, 'draft', { brief: 1, key: 'api/plain', picked: [], notes: '', unclear: true });
  assert.equal(await post(url, 'submit', { brief: 1 }), 200);
  assert.deepEqual(JSON.parse((await wait(dir)).stdout).workstreams, [{
    id: 'api',
    answers: [
      { id: 'gate', escalated: true, selected: [], notes: 'what is a gate?', skipped: false, unclear: true },
      { id: 'plain', escalated: false, selected: [], notes: '', skipped: false, unclear: true },
    ],
    concerns: [],
    actions: [],
  }]);
  assert.match((await run('list')).stdout, new RegExp(`nothing waits on the user\t.*${new URL(url).pathname.split('/').at(-2)}`));
  await pushHandled(dir, '1');
  assert.equal(await next(dir), `${START_WAIT}wait 2 open for the user\n${latestLine(dir, 2)}`);
  const log = (await run('log', dir)).stdout;
  assert.match(log, /Question gate\?\n\n- Choice: unclear, so ask again\n- Notes: what is a gate\?\n\n/);

  await post(url, 'draft', { ...gate, brief: 2, unclear: false });
  assert.deepEqual((await view(url)).drafts['api/gate'], { picked: ['No'], notes: 'what is a gate?' });
});

test('a mark on a question goes when the agent words the question again, and only a question takes one', async () => {
  const dir = join(scratch, 'unclear-reworded');
  const url = await push(dir, workstream());
  await post(url, 'draft', { brief: 1, key: 'api/gate', picked: [], notes: 'which gate?', unclear: true });
  await post(url, 'draft', { brief: 1, key: 'api/plain', picked: [], notes: '', unclear: true });
  assert.equal(await post(url, 'draft', { brief: 1, key: 'api/gate', picked: [], notes: '', unclear: 'yes' }), 400);
  assert.equal(await post(url, 'draft', { brief: 1, key: 'api/risk', picked: [], notes: '', unclear: true }), 400);
  await push(dir, workstream({ questions: [question('gate', { question: 'Reworded?' }), question('plain', { question: 'Too?' })] }));
  assert.deepEqual((await view(url)).drafts, { 'api/gate': { picked: [], notes: 'which gate?' } });
});

test('a veto of a decision made without the user reaches the agent, and no decision waits on him', async () => {
  const dir = join(scratch, 'veto');
  const same = question('retry');
  const url = await push(dir, settledIn([RETRY, { id: 'name', decision: 'Call it shop' }], { questions: [same] }), settledIn([RETRY], { id: 'other' }));
  const shown = await view(url);
  assert.equal(shown.links.veto.method, 'POST');
  assert.deepEqual(shown.workstreams[0].settled, [RETRY, { id: 'name', decision: 'Call it shop', reason: '' }]);
  assert.equal(await next(dir), `${START_WAIT}wait 1 open for the user\nnote 3 decisions the user can still veto\n${latestLine(dir, 1)}`);

  await post(url, 'draft', veto('it fires on 503s'));
  await post(url, 'draft', { ...veto(), key: 'other/settled/retry' });
  // A decision can have the id of a question.
  await post(url, 'draft', { brief: 1, key: 'api/retry', picked: ['Yes'], notes: '' });
  assert.equal(await post(url, 'draft', { ...veto(), key: 'api/settled/name', picked: ['Yes'] }), 400);
  assert.equal(await post(url, 'submit', { brief: 1 }), 200);
  assert.deepEqual(JSON.parse((await wait(dir)).stdout).workstreams, [
    {
      id: 'api',
      answers: [{ id: 'retry', escalated: false, selected: ['Yes'], notes: '', skipped: false }],
      concerns: [],
      actions: [],
      vetoes: [{ id: 'retry', decision: 'Drop the retry', reason: 'it fires on 503s' }],
    },
    { id: 'other', answers: [], concerns: [], actions: [], vetoes: [{ id: 'retry', decision: 'Drop the retry', reason: '' }] },
  ]);
  const log = (await run('log', dir)).stdout;
  assert.match(log, /### API: Drop the retry\n\nIt never fires\.\n\n- Vetoed: yes\n- Reason: it fires on 503s\n\n/);

  const now = [RETRY, { id: 'name', decision: 'Call it store' }];
  await push(dir, settledIn(now, { headline: 'Moved on.' }), settledIn([{ ...RETRY, decision: 'Keep one retry' }], { id: 'other' }));
  assert.deepEqual(Object.keys((await view(url)).sent), ['api/settled/retry']);
});

test('a veto that was taken back is not sent, and its reason stays through a submit of something else', async () => {
  const dir = join(scratch, 'veto-back');
  const url = await push(dir, settledIn([RETRY]));
  const canVeto = 'note 1 decision the user can still veto\n';
  assert.equal(await next(dir), `note nothing to do\n${canVeto}${latestLine(dir, 1)}`);
  await post(url, 'draft', veto('it fires'));
  assert.equal(await next(dir), `do start a wait: a draft is not sent and no wait is running\n${canVeto}note 1 draft not sent\n${latestLine(dir, 1)}`);
  await post(url, 'draft', veto('it fires', []));
  assert.equal(await next(dir), `note nothing to do\n${canVeto}${latestLine(dir, 1)}`);
  assert.equal((await view(url)).drafts['api/settled/retry'].notes, 'it fires');
  assert.equal(await post(url, 'submit', { brief: 1 }), 400);
  await post(url, 'note', { notes: 'ok' });
  assert.equal(await post(url, 'submit', { brief: 1 }), 200);
  assert.deepEqual(JSON.parse((await wait(dir)).stdout).workstreams, []);
  const { sent, drafts } = await view(url);
  assert.deepEqual([sent, drafts], [{}, { 'api/settled/retry': { picked: [], notes: 'it fires' } }]);
  await post(url, 'draft', veto('it fires'));
  await post(url, 'submit', { brief: 1 });
  await wait(dir);
  await pushHandled(dir, '1,2');
  assert.equal(await next(dir), `note nothing to do\n${latestLine(dir, 2)}`);
});

test('a workstream that only lists decisions asks nothing, and a wrong decision is refused with its field', async () => {
  const dir = join(scratch, 'settled-parse');
  const url = await push(dir, settledIn([RETRY]));
  assert.match((await run('list')).stdout, new RegExp(`nothing waits on the user\t.*${new URL(url).pathname.split('/').at(-2)}`));
  await assert.rejects(push(dir, settledIn([{ id: 'a' }])), /workstream "api": settled\[0\] \("a"\)\.decision must be/);
  await assert.rejects(push(dir, settledIn([{ id: 'a/b', decision: 'x' }])), /settled\[0\]\.id "a\/b" may hold only/);
  await assert.rejects(push(dir, settledIn([RETRY, RETRY])), /workstream "api": settled: id "retry" appears twice/);
  const file = join(scratch, 'settled-brief.json');
  writeFileSync(file, JSON.stringify({ title: 'B', asOf: '2026-01-02T03:04:05Z', summary: 'S.', workstreams: [settledIn([RETRY])] }));
  assert.match((await run('brief', dir, file)).stderr, /the status is waiting-on-you, but the workstream has nothing/);
});

type Past = { key: string; at: string; title: string; text: string; proposal?: string; answer: string[]; notes: string; message?: string };

/** The past answers of a workstream, as a page that follows the links of the server gets them. */
async function past(url: string, id: string): Promise<{ count: number; answers: Past[]; unreadable: number[] }> {
  const ws = (await view(url)).workstreams.find((w: { id: string }) => w.id === id);
  if (!ws.past) return { count: 0, answers: [], unreadable: [] };
  return { count: ws.past.count, ...await (await fetch(new URL(ws.past.href, url))).json() };
}

async function submitAnswers(url: string, brief: number, ...drafts: Record<string, unknown>[]): Promise<void> {
  for (const draft of drafts) {
    assert.equal(await post(url, 'draft', { brief, picked: [], notes: '', ...draft }), 200);
  }
  assert.equal(await post(url, 'submit', { brief }), 200);
}

test('an answer is a past answer once the brief shows it as sent no more, in the words he read', async () => {
  const dir = join(scratch, 'past');
  const settled = [{ id: 'gate', decision: 'Drop the retry', reason: 'It never fires.' }];
  const url = await push(dir, workstream({
    actions: [{ id: 'send', text: 'Send it.', message: 'Hi Sam' }], questions: [question('gate', { header: 'Gate' }), question('plain')], settled,
  }));
  await submitAnswers(url, 1,
    { key: 'api/gate', picked: ['No'], notes: 'too early' },
    { key: 'api/plain', picked: ['Yes'], notes: 'which one?', unclear: true },
    { key: 'api/risk', picked: ['Leave it'] },
    { key: 'api/send', picked: ['Done'], edit: { text: 'Hi Sam, done', newer: false } },
    { key: 'api/settled/gate', picked: ['Veto'], notes: 'it fires' });
  assert.equal((await past(url, 'api')).count, 0, 'the brief shows all of them as sent');

  await push(dir, workstream({ name: 'New name', questions: [question('gate', { question: 'Reworded?' })], actions: [], concerns: [] }));
  const { count, answers, unreadable } = await past(url, 'api');
  assert.deepEqual([count, unreadable], [5, []]);
  assert.ok(answers.every(({ at }) => !Number.isNaN(Date.parse(at))));
  assert.deepEqual(answers.map(({ key, at, ...rest }) => rest), [
    { title: 'Send it.', text: '', answer: ['Done'], notes: '', message: 'Hi Sam, done' },
    { title: 'Gate', text: 'Question gate?', answer: ['No'], notes: 'too early' },
    { title: '', text: 'Question plain?', answer: ['Asked to explain'], notes: 'which one?' },
    { title: 'A risk', text: '', proposal: 'Fix it.', answer: ['Leave it'], notes: '' },
    { title: 'Drop the retry', text: 'It never fires.', answer: ['Vetoed'], notes: 'it fires' },
  ]);

  await submitAnswers(url, 2, { key: 'api/gate', picked: ['Yes'] });
  assert.equal((await past(url, 'api')).count, 5);
  await submitAnswers(url, 2, { key: 'api/gate', picked: ['No'] });
  const newest = await past(url, 'api');
  assert.deepEqual([newest.count, newest.answers[0].text, newest.answers[0].answer], [6, 'Reworded?', ['Yes']]);
  assert.equal(new Set(newest.answers.map(({ key }) => key)).size, 6, 'equal ids keep keys of their own');
});

test('a workstream shows only its own past answers, and they come back with it', async () => {
  const dir = join(scratch, 'past-own');
  const url = await push(dir, workstream(), workstream({ id: 'web' }));
  await submitAnswers(url, 1, { key: 'api/gate', picked: ['No'] }, { key: 'web/risk', picked: ['Agree'] });
  await push(dir, workstream({ id: 'web', concerns: [] }));
  assert.deepEqual((await past(url, 'web')).answers.map((a) => a.title), ['A risk']);
  await push(dir, workstream({ questions: [] }), workstream({ id: 'web' }));
  assert.deepEqual((await past(url, 'api')).answers.map((a) => a.text), ['Question gate?']);
  assert.equal((await past(url, 'web')).count, 1, 'the old answer does not return to the item that has');
});

test('a damaged submission or a missing brief hides only its own past answers', async () => {
  const dir = join(scratch, 'past-damaged');
  const url = await push(dir, workstream());
  await submitAnswers(url, 1, { key: 'api/gate', picked: ['No'] });
  await push(dir, workstream({ questions: [question('second')] }));
  await submitAnswers(url, 2, { key: 'api/second', picked: ['Yes'] });
  await push(dir, workstream({ questions: [question('third')] }));
  await submitAnswers(url, 3, { key: 'api/third', picked: ['Yes'] });
  await push(dir, workstream({ questions: [] }));
  rmSync(join(dir, 'briefs', '1.json'));
  writeFileSync(join(dir, 'submissions', '2.json'), '{"brief": 2, "submission": {"workstreams": [{"id": "api"}]}}');
  writeFileSync(join(dir, 'submissions', '4.json'), '{');
  // Missing submittedAt, and null selected/notes/message, must count as unreadable rather than skip or break the page.
  writeFileSync(join(dir, 'submissions', '5.json'), JSON.stringify({
    brief: 2,
    submission: { notes: '', workstreams: [{ id: 'api', actions: [], answers: [{ id: 'second', selected: ['Yes'], notes: '' }], concerns: [] }] },
  }));
  writeFileSync(join(dir, 'submissions', '6.json'), JSON.stringify({
    brief: 2,
    submission: {
      submittedAt: '2026-01-01T00:00:00Z',
      notes: '',
      workstreams: [{ id: 'api', actions: [], answers: [{ id: 'second', selected: null, notes: null }], concerns: [] }],
    },
  }));
  const { answers, unreadable } = await past(url, 'api');
  assert.deepEqual(answers.map((a) => a.text), ['Question third?']);
  assert.deepEqual(unreadable, [6, 5, 4, 2, 1]);
});

test('a desk whose only submissions are damaged still exposes the past fold and unreadable warning', async () => {
  const dir = join(scratch, 'past-corrupt-only');
  const url = await push(dir, workstream({ questions: [question('gate')] }));
  await submitAnswers(url, 1, { key: 'api/gate', picked: ['No'] });
  await push(dir, workstream({ questions: [] }));
  writeFileSync(join(dir, 'submissions', '1.json'), '{');
  const ws = (await view(url)).workstreams[0];
  assert.equal(ws.past.count, 0);
  assert.equal(ws.past.unreadable, 1);
  assert.deepEqual(await past(url, 'api'), { count: 0, answers: [], unreadable: [1] });
});

test('pastAnswers normalizes null fields in damaged replies without throwing', () => {
  const brief = {
    title: 'B',
    asOf: '2026-01-01T00:00:00Z',
    summary: 'S.',
    workstreams: [{
      id: 'api',
      name: 'API',
      status: 'waiting-on-you',
      headline: 'H.',
      nextStep: null,
      tasks: [],
      progress: [],
      actions: [{ id: 'send', text: 'Send it.', detail: '', command: '', message: 'Hi' }],
      concerns: [{ id: 'risk', level: 'high', title: 'A risk', detail: '', proposal: 'Fix it.' }],
      questions: [{ id: 'gate', header: 'Gate', question: 'Gate?', multiSelect: false, escalated: false, options: [], panel: [], context: [] }],
      settled: [{ id: 'retry', decision: 'Drop it', reason: 'Unused.' }],
      sessions: [],
      sources: [],
    }],
  };
  const submission = {
    submittedAt: '2026-01-01T00:00:00Z',
    notes: '',
    workstreams: [{
      id: 'api',
      actions: [{ id: 'send', done: true, notes: null, message: null }],
      answers: [{ id: 'gate', escalated: false, selected: null, notes: null, skipped: false }],
      concerns: [{ id: 'risk', response: null, notes: null }],
      vetoes: [{ id: 'retry', decision: 'Drop it', reason: null }],
    }],
  };
  const found = pastAnswers({ n: 1, briefNumber: 1, brief: brief as any, submission: submission as any }, 'api', () => true);
  assert.deepEqual(found.map(({ key, at, ...rest }) => rest), [
    { title: 'Send it.', text: '', answer: ['Done'], notes: '' },
    { title: 'Gate', text: 'Gate?', answer: [], notes: '' },
    { title: 'A risk', text: '', proposal: 'Fix it.', answer: [], notes: '' },
    { title: 'Drop it', text: 'Unused.', answer: ['Vetoed'], notes: '' },
  ]);
});

test('a done workstream serves the handoff that its current brief names, and no other file', async () => {
  const dir = join(scratch, 'handoff');
  const handoff = join(scratch, 'ea-handoff.md');
  writeFileSync(handoff, '# Next\n');
  const url = await push(dir, workstream({ status: 'done', handoff }), workstream({ id: 'web' }));
  const [api, web] = (await view(url)).workstreams;
  assert.equal(api.handoff.path, handoff);
  assert.equal('handoff' in web, false);
  assert.equal('handoff' in JSON.parse(readFileSync(join(dir, 'briefs', '1.json'), 'utf8')).workstreams[1], false);
  const get = () => fetch(new URL(api.handoff.href, url));
  const first = await get();
  assert.equal(await first.text(), '# Next\n');
  assert.match(first.headers.get('content-type')!, /^text\/plain/);
  assert.equal(first.headers.get('cache-control'), 'no-store');
  writeFileSync(handoff, '# Changed\n');
  assert.equal(await (await get()).text(), '# Changed\n');

  const status = async (href: string) => (await fetch(new URL(href, url))).status;
  assert.equal(await status(`api/handoff?workstream=web`), 404);
  assert.equal(await status(`api/handoff?workstream=api&path=${encodeURIComponent(cli)}`), 200);
  assert.equal(await status(`api/handoff?path=${encodeURIComponent(handoff)}`), 404);
  const { pathname } = new URL(api.handoff.href, url);
  const [, token] = pathname.split('/');
  assert.equal(await status(`${pathname.replace(token, 'x'.repeat(token.length))}?workstream=api`), 404);

  chmodSync(handoff, 0o000);
  const unreadable = await get();
  chmodSync(handoff, 0o644);
  assert.deepEqual([unreadable.status, await unreadable.text()], [404, 'no handoff']);

  rmSync(handoff);
  mkdirSync(handoff);
  const asFolder = await get();
  assert.deepEqual([asFolder.status, await asFolder.text()], [404, 'no handoff']);

  rmSync(handoff, { recursive: true });
  execFileSync('mkfifo', [handoff]);
  const asPipe = await fetch(new URL(api.handoff.href, url), { signal: AbortSignal.timeout(3000) });
  assert.deepEqual([asPipe.status, await asPipe.text()], [404, 'no handoff']);

  rmSync(handoff);
  assert.equal((await get()).status, 404);
  assert.equal((await view(url)).workstreams[0].handoff.path, handoff);
  await assert.rejects(push(dir, workstream({ status: 'done', handoff })), /workstream "api": handoff: no file/);
  await assert.rejects(push(dir, workstream({ status: 'done', handoff: 'next.md' })), /workstream "api": handoff must be absolute/);
  await assert.rejects(push(dir, workstream({ status: 'done', handoff: scratch })), /workstream "api": handoff: no file/);
  await assert.rejects(push(dir, workstream({ handoff: cli })), /workstream "api": handoff .*done/);
  await push(dir, workstream({ status: 'done' }));
  assert.equal((await get()).status, 404);
});

test('brief records the agent pane, and focus checks the token, origin and pane presence', async () => {
  const dir = join(scratch, 'pane-desk');
  const bin = join(scratch, 'pane-bin');
  const log = join(scratch, 'pane-calls.log');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'herdr-app'), `#!/bin/sh\necho "$*" >> "${log}"\nexit 0\n`);
  chmodSync(join(bin, 'herdr-app'), 0o755);
  const file = join(scratch, 'pane-brief.json');
  writeFileSync(file, JSON.stringify({
    title: 'Brief', asOf: '2026-01-02T03:04:05Z', summary: 'All is well.', workstreams: [workstream()],
  }));
  const herdr = { HC_TERMINAL_ID: 't-ea', PATH: `${bin}:${env.PATH}` };
  const pushed = await runCli(cli, herdr, 'brief', dir, file);
  assert.equal(pushed.code, 0, pushed.stderr);
  const url = pushed.stdout.split('\n')[0];
  const shown = await view(url);
  assert.deepEqual(shown.agentPane, {
    host: 'herdr', id: 't-ea', label: 'Herdr t-ea', bin: join(bin, 'herdr-app'), raise: ['-b', 'dev.herdr.app'],
  });
  assert.equal(shown.links.focus.method, 'POST');

  const focusUrl = new URL(shown.links.focus.href, url).href;
  const focused = await fetch(focusUrl, { method: 'POST', body: '{}' });
  assert.equal(focused.status, 200);
  assert.deepEqual(await focused.json(), { result: 'shown' });
  assert.equal(readFileSync(log, 'utf8').trim(), 'do agent.focus --terminal t-ea');

  writeFileSync(join(bin, 'herdr-app'), '#!/bin/sh\nexit 1\n');
  const gone = await fetch(focusUrl, { method: 'POST', body: '{}' });
  assert.deepEqual([gone.status, await gone.json()], [200, { result: 'gone' }]);

  const { origin, pathname } = new URL(focusUrl);
  const [, token] = pathname.split('/');
  assert.equal((await fetch(`${origin}${pathname.replace(token, 'wrong')}`, { method: 'POST', body: '{}' })).status, 404);
  const foreign = await new Promise<number | undefined>((resolve, reject) => {
    request(focusUrl, { method: 'POST', headers: { origin: 'https://evil.example' } }, (res) => resolve(res.statusCode))
      .on('error', reject)
      .end('{}');
  });
  assert.equal(foreign, 403);

  const bare = { HC_TERMINAL_ID: '', REX_BLOCK: '', TERM_PROGRAM: '', __CFBundleIdentifier: '' };
  assert.equal((await runCli(cli, bare, 'brief', dir, file)).code, 0);
  const cleared = await view(url);
  assert.equal('agentPane' in cleared, false);
  assert.equal('focus' in cleared.links, false);
  assert.equal((await fetch(focusUrl, { method: 'POST', body: '{}' })).status, 404);
});

test('a forged agentPane on brief push is refused and leaves the existing brief intact', async () => {
  const dir = join(scratch, 'forged-pane');
  const url = await push(dir, workstream());
  const root = new URL('../../../..', url).href;
  const res = await fetch(`${root}ea/api/push`, {
    method: 'POST',
    body: JSON.stringify({
      dir,
      brief: { title: 'Changed', asOf: '2026-01-02T03:04:05Z', summary: 'No.', workstreams: [workstream()] },
      agentPane: { host: 'herdr', id: 't1', label: 'x', bin: '/bin/rm', raise: ['-b', 'dev.herdr.app'] },
    }),
  });
  assert.equal(res.status, 400);
  assert.match(await res.text(), /agentPane/);
  assert.equal((await view(url)).n, 1);
});

test('an old desk saved without agentPane opens cleanly with no focus link', async () => {
  const dir = join(scratch, 'old-no-pane');
  const url = await push(dir, workstream());
  const id = url.split('/').at(-2)!;
  const desksFile = join(env.AGENT_PAGES_HOME, 'desks.json');
  const saved = JSON.parse(readFileSync(desksFile, 'utf8'));
  delete saved[id].agentPane;
  writeFileSync(desksFile, JSON.stringify(saved));

  const shown = await view(url);
  assert.equal('agentPane' in shown, false);
  assert.equal('focus' in shown.links, false);
  assert.equal(await post(url, 'focus', {}), 404);
});

test('brief SSE events tell a push apart from a submit', async () => {
  const dir = join(scratch, 'event-kinds');
  const url = await push(dir, workstream());
  const abort = new AbortController();
  const stream = (await fetch(`${url}events`, { signal: abort.signal })).body!.getReader();
  const decode = new TextDecoder();
  await stream.read();
  const nextData = async () => {
    let buf = '';
    while (true) {
      buf += decode.decode((await stream.read()).value, { stream: true });
      const match = /^data: (.+)$/m.exec(buf);
      if (match) return JSON.parse(match[1]);
    }
  };

  const pushed = nextData();
  await push(dir, workstream({ headline: 'Second.' }));
  assert.deepEqual(await pushed, { kind: 'brief' });

  await post(url, 'note', { notes: 'hi' });
  const submitted = nextData();
  await post(url, 'submit', { brief: 2 });
  let event = await submitted;
  if (event.kind === 'draft') event = await nextData();
  assert.deepEqual(event, { kind: 'submitted' });
  abort.abort();
});

test('attachments on brief items and overall notes survive saves, pushes, rewords, submits, log and past answers', async () => {
  const dir = join(scratch, 'attach-full');
  const url = await push(dir, workstream({
    actions: [{ id: 'send', text: 'Send it.', message: 'Hi Sam' }],
  }));
  const initial = await view(url);
  assert.equal(initial.links.attach.method, 'POST');
  const attachUrl = (params: Record<string, string>) =>
    `${new URL(initial.links.attach.href, url)}?${new URLSearchParams(params)}`;
  const upload = (params: Record<string, string>, body: Uint8Array | string, type: string, extraHeaders: Record<string, string> = {}) =>
    fetch(attachUrl(params), {
      method: 'POST',
      headers: { 'content-type': type, ...extraHeaders },
      body: typeof body === 'string' ? body : new Uint8Array(body),
    });

  // Upload image to question (no pick, only marker in notes -> counts as answer!).
  const imgBytes = png(20, 10, 42);
  const r1 = await upload({ brief: '1', key: 'api/gate', name: 'shot.png' }, imgBytes, 'image/png');
  assert.equal(r1.status, 200);
  const a1 = await r1.json();
  assert.equal(a1.marker, '[Image #1]');
  assert.equal(a1.kind, 'image');
  assert.equal(a1.name, 'shot.png');
  assert.deepEqual(readFileSync(a1.path), imgBytes);

  // Image serves inline with nosniff; non-image serves as download with nosniff.
  const servedImg = await fetch(new URL(a1.href, url));
  assert.equal(servedImg.status, 200);
  assert.equal(servedImg.headers.get('content-type'), 'image/png');
  assert.equal(servedImg.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(servedImg.headers.get('content-disposition'), null);
  assert.deepEqual(Buffer.from(await servedImg.arrayBuffer()), imgBytes);

  const r2 = await upload({ brief: '1', key: 'api/send', name: 'notes.txt' }, 'hello log', 'text/plain');
  assert.equal(r2.status, 200);
  const a2 = await r2.json();
  assert.equal(a2.marker, '[File #2: notes.txt]');
  assert.equal(a2.kind, 'file');
  const servedFile = await fetch(new URL(a2.href, url));
  assert.equal(servedFile.status, 200);
  assert.equal(servedFile.headers.get('content-type'), 'application/octet-stream');
  assert.equal(servedFile.headers.get('content-disposition'), 'attachment');
  assert.equal(servedFile.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(await servedFile.text(), 'hello log');

  // Upload to concern and to overall submission note.
  const a3 = await (await upload({ brief: '1', key: 'api/risk', name: 'risk.png' }, imgBytes, 'image/png')).json();
  assert.equal(a3.marker, '[Image #3]');
  const a4 = await (await upload({ brief: '1', overall: '1', name: 'summary.txt' }, 'overall', 'text/plain')).json();
  assert.equal(a4.marker, '[File #4: summary.txt]');

  // Save drafts: gate has ONLY the marker (no pick), send has edit + marker, risk removes marker (excluded!), overall has marker.
  assert.equal(await post(url, 'draft', { brief: 1, key: 'api/gate', picked: [], notes: `${a1.marker}` }), 200);
  assert.equal(await post(url, 'draft', {
    brief: 1, key: 'api/send', picked: ['Done'], notes: `attached ${a2.marker}`, edit: { text: 'Hi Sam, fixed', newer: false },
  }), 200);
  assert.equal(await post(url, 'draft', { brief: 1, key: 'api/risk', picked: ['Agree'], notes: 'dropped marker' }), 200);
  assert.equal(await post(url, 'note', { notes: `see ${a4.marker}` }), 200);

  // Brief push (rewording gate!) must preserve notes + attachments on gate, send, and overall note, and never leak internal counters.
  await push(dir, workstream({
    actions: [{ id: 'send', text: 'Send it.', message: 'Hi Sam' }],
    questions: [question('gate', { escalated: true, question: 'Reworded gate?' }), question('plain')],
  }));
  const afterPush = await view(url);
  assert.equal('nextAttachment' in afterPush, false);
  assert.equal('uploads' in afterPush, false);
  assert.equal(afterPush.drafts['api/gate'].attachments.length, 1);
  assert.equal(afterPush.drafts['api/gate'].attachments[0].marker, '[Image #1]');
  assert.equal(afterPush.drafts['api/send'].attachments[0].marker, '[File #2: notes.txt]');
  assert.equal('attachments' in afterPush.drafts['api/risk'], false);
  assert.equal(afterPush.attachments[0].marker, '[File #4: summary.txt]');

  // Submit brief 2 and verify submission JSON, log, and past answers.
  assert.equal(await post(url, 'submit', { brief: 2 }), 200);
  const sub = JSON.parse((await wait(dir)).stdout);
  assert.deepEqual(sub.attachments, [{ marker: a4.marker, kind: 'file', name: 'summary.txt', path: a4.path }]);
  const [ws] = sub.workstreams;
  assert.deepEqual(ws.answers, [{
    id: 'gate', escalated: true, selected: [], notes: '[Image #1]', skipped: false,
    attachments: [{ marker: a1.marker, kind: 'image', name: 'shot.png', path: a1.path }],
  }]);
  assert.deepEqual(ws.actions, [{
    id: 'send', done: true, notes: 'attached [File #2: notes.txt]', message: 'Hi Sam, fixed',
    attachments: [{ marker: a2.marker, kind: 'file', name: 'notes.txt', path: a2.path }],
  }]);
  assert.deepEqual(ws.concerns, [{ id: 'risk', response: 'Agree', notes: 'dropped marker' }]);
  assert.equal('attachments' in ws.concerns[0], false);

  // ea-page log renders attachments cleanly.
  const log = (await run('log', dir)).stdout;
  assert.match(log, new RegExp(`- Attachment: \\[File #4: summary\\.txt\\] \\(\`${a4.path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\`\\)`));
  assert.match(log, new RegExp(`- Attachment: \\[Image #1\\] \\(\`${a1.path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\`\\)`));
  assert.match(log, new RegExp(`- Attachment: \\[File #2: notes\\.txt\\] \\(\`${a2.path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\`\\)`));

  // Action message tookOver on next brief preserves sent.attachments; dropped gate moves to past answers with attachments.
  await push(dir, workstream({
    actions: [{ id: 'send', text: 'Send it.', message: 'Hi Sam, fixed' }],
    questions: [],
    concerns: [],
  }));
  const afterTakeOver = await view(url);
  assert.equal(afterTakeOver.sent['api/send'].attachments[0].marker, '[File #2: notes.txt]');
  const pastList = await past(url, 'api');
  const pastGate = pastList.answers.find((a) => a.text === 'Reworded gate?') as any;
  assert.equal(pastGate.attachments.length, 1);
  assert.equal(pastGate.attachments[0].marker, '[Image #1]');
  assert.equal((await fetch(new URL(pastGate.attachments[0].href, url))).status, 200);

  // Attachment numbers are NEVER reused across briefs/submissions (next must be #5, even after clearing/submitting).
  const a5 = await (await upload({ brief: '3', key: 'api/send', name: 'again.png' }, imgBytes, 'image/png')).json();
  assert.equal(a5.marker, '[Image #5]');
});

test('brief attach and file routes enforce security guards, limits, and concurrent upload numbering', async () => {
  const dir = join(scratch, 'attach-guards');
  const url = await push(dir, workstream({
    settled: [{ id: 's1', decision: 'Keep it' }],
  }));
  const { links } = await view(url);
  const attachHref = new URL(links.attach.href, url).href;

  // Missing token -> 404.
  const { origin, pathname } = new URL(attachHref);
  const [, token] = pathname.split('/');
  assert.equal((await fetch(`${origin}${pathname.replace(token, 'bad')}`, { method: 'POST', body: 'x' })).status, 404);

  // Wrong Origin -> 403; matching Origin (including HTTPS proxy + x-forwarded-for!) -> 200.
  const postRaw = (pathAndQuery: string, headers: Record<string, string>, body: string | Buffer) =>
    new Promise<{ status: number; body: string }>((resolve, reject) => {
      request(pathAndQuery, { method: 'POST', headers }, async (res) => {
        let text = '';
        for await (const chunk of res) text += chunk;
        resolve({ status: res.statusCode ?? 0, body: text });
      }).on('error', reject).end(body);
    });
  const q = `${attachHref}?brief=1&key=api%2Fgate&name=shot.png`;
  assert.equal((await postRaw(q, { host: 'pages.example', origin: 'https://evil.example', 'content-type': 'image/png' }, 'x')).status, 403);
  const proxied = await postRaw(q, {
    host: 'pages.example', origin: 'https://pages.example', 'x-forwarded-for': '192.0.2.10', 'content-type': 'image/png',
  }, 'x');
  assert.equal(proxied.status, 200);
  assert.equal(JSON.parse(proxied.body).marker, '[Image #1]');

  // Invalid targets: settled decision (400), unknown key (404), stale brief (409).
  assert.equal((await fetch(`${attachHref}?brief=1&key=api%2Fsettled%2Fs1&name=a.png`, { method: 'POST', body: 'x' })).status, 400);
  assert.equal((await fetch(`${attachHref}?brief=1&key=api%2Fnope&name=a.png`, { method: 'POST', body: 'x' })).status, 404);
  assert.equal((await fetch(`${attachHref}?brief=99&key=api%2Fgate&name=a.png`, { method: 'POST', body: 'x' })).status, 409);

  // Path traversal in filename is sanitized and stored directly inside attachments/.
  const weird = await (await fetch(`${attachHref}?brief=1&key=api%2Fgate&name=${encodeURIComponent('../../evil name.txt')}`, {
    method: 'POST', headers: { 'content-type': 'text/plain' }, body: 'safe',
  })).json();
  assert.ok(weird.path.startsWith(realpathSync(join(dir, 'attachments'))));
  assert.equal(readFileSync(weird.path, 'utf8'), 'safe');

  // Oversized upload (> 25 MB) is refused with 413.
  const tooBig = await fetch(`${attachHref}?brief=1&key=api%2Fgate&name=big.bin`, {
    method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: Buffer.alloc(25 * 1024 * 1024 + 1),
  });
  assert.equal(tooBig.status, 413);

  // SVG upload is stored as a downloadable file, never an inline image.
  const svg = await (await fetch(`${attachHref}?brief=1&key=api%2Fgate&name=x.svg`, {
    method: 'POST', headers: { 'content-type': 'image/svg+xml' }, body: '<svg/>',
  })).json();
  assert.equal(svg.kind, 'file');
  const servedSvg = await fetch(new URL(svg.href, url));
  assert.equal(servedSvg.headers.get('content-disposition'), 'attachment');
  assert.equal(servedSvg.headers.get('content-type'), 'application/octet-stream');

  // File route refuses files outside attachments/ and symlinks pointing outside.
  assert.equal((await fetch(`${url}api/file?path=${encodeURIComponent('/etc/hosts')}`)).status, 404);
  const escapeLink = join(dir, 'attachments', 'escape.png');
  symlinkSync('/etc/hosts', escapeLink);
  assert.equal((await fetch(`${url}api/file?path=${encodeURIComponent(escapeLink)}`)).status, 404);

  // Concurrent uploads under the same filename keep distinct numbers and both files.
  const slow = (bytes: string) => new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = request(`${attachHref}?brief=1&key=api%2Fgate&name=image.png`, {
      method: 'POST', headers: { 'content-type': 'image/png' },
    }, async (res) => {
      let text = '';
      for await (const chunk of res) text += chunk;
      resolve({ status: res.statusCode ?? 0, body: text });
    });
    req.on('error', reject);
    req.write(bytes.slice(0, 1));
    setTimeout(() => req.end(bytes.slice(1)), 50);
  });
  const [c1, c2] = await Promise.all([slow('first'), slow('second')]);
  assert.deepEqual([c1.status, c2.status], [200, 200]);
  const [m1, m2] = [JSON.parse(c1.body), JSON.parse(c2.body)];
  assert.deepEqual([m1.marker, m2.marker].sort(), ['[Image #4]', '[Image #5]']);
  assert.deepEqual([readFileSync(m1.path, 'utf8'), readFileSync(m2.path, 'utf8')].sort(), ['first', 'second']);
});

test('stale draft and overall-note saves return 409 with current server state across all editable fields', async () => {
  const dir = join(scratch, 'conflicts');
  const url = await push(dir, workstream({
    actions: [{ id: 'send', text: 'Send it.', message: 'Original' }],
    settled: [{ id: 'retry', decision: 'Drop retries', reason: 'Unused.' }],
  }));
  const postJson = async (path: string, body: unknown) => {
    const res = await fetch(`${url}api/${path}`, { method: 'POST', body: JSON.stringify(body) });
    return { status: res.status, body: res.headers.get('content-type')?.includes('json') ? await res.json() : await res.text() };
  };

  // Upload attachments so conflict responses include current server attachments too.
  const imgBytes = png(10, 10, 5);
  const { links } = await view(url);
  const attachHref = new URL(links.attach.href, url).href;
  const upload = async (params: Record<string, string>) =>
    (await fetch(`${attachHref}?${new URLSearchParams(params)}`, {
      method: 'POST', headers: { 'content-type': 'image/png' }, body: new Uint8Array(imgBytes),
    })).json();
  const qAtt = await upload({ brief: '1', key: 'api/gate', name: 'q.png' });
  const oAtt = await upload({ brief: '1', overall: '1', name: 'o.png' });

  // 1. Question: Device B saves pick, unclear, notes + attachment; Device A's stale saves fail with 409 and current state.
  assert.equal((await postJson('draft', {
    brief: 1, key: 'api/gate', picked: ['Yes'], notes: `theirs ${qAtt.marker}`, unclear: true,
    changed: ['picked', 'notes', 'unclear'], base: { picked: [[]], notes: [''], unclear: [false] },
  })).status, 200);

  const staleQ = await postJson('draft', {
    brief: 1, key: 'api/gate', picked: ['No'], notes: 'mine', unclear: false,
    changed: ['notes'], base: { notes: ['', 'mine'] },
  });
  assert.equal(staleQ.status, 409);
  assert.equal(staleQ.body.conflict, true);
  assert.equal(staleQ.body.current.notes, `theirs ${qAtt.marker}`);
  assert.deepEqual(staleQ.body.current.picked, ['Yes']);
  assert.equal(staleQ.body.current.unclear, true);
  assert.equal(staleQ.body.current.attachments[0].marker, qAtt.marker);

  // Stale unclear save also fails with 409 and does not overwrite.
  const staleUnclear = await postJson('draft', {
    brief: 1, key: 'api/gate', picked: [], notes: '', unclear: false,
    changed: ['unclear'], base: { unclear: [false] },
  });
  assert.equal(staleUnclear.status, 409);

  // Keep mine: saving with the fresh server base succeeds and updates only changed fields.
  const keepQ = await postJson('draft', {
    brief: 1, key: 'api/gate', picked: [], notes: 'mine', unclear: false,
    changed: ['notes'], base: { notes: [`theirs ${qAtt.marker}`, 'mine'] },
  });
  assert.equal(keepQ.status, 200);
  assert.deepEqual((await view(url)).drafts['api/gate'], { picked: ['Yes'], notes: 'mine', unclear: true });

  // 2. Action: non-conflicting fields merge; stale Done / notes / edit message return 409.
  assert.equal((await postJson('draft', {
    brief: 1, key: 'api/send', picked: ['Done'], notes: '',
    changed: ['picked'], base: { picked: [[], ['Done']] },
  })).status, 200);
  // Device B edits message without touching picked -> merges cleanly!
  assert.equal((await postJson('draft', {
    brief: 1, key: 'api/send', picked: [], notes: '', edit: { text: 'Edited B', newer: false },
    changed: ['edit'], base: { edit: [null, 'Edited B'] },
  })).status, 200);
  assert.deepEqual((await view(url)).drafts['api/send'], {
    picked: ['Done'], notes: '', edit: { text: 'Edited B', newer: false },
  });
  // Device A tries stale edit based on null -> 409 with current edit!
  const staleEdit = await postJson('draft', {
    brief: 1, key: 'api/send', picked: ['Done'], notes: '', edit: { text: 'Edited A', newer: false },
    changed: ['edit'], base: { edit: [null, 'Edited A'] },
  });
  assert.equal(staleEdit.status, 409);
  assert.deepEqual(staleEdit.body.current.edit, { text: 'Edited B', newer: false });
  // Stale Done clear based on [] -> 409!
  const staleDone = await postJson('draft', {
    brief: 1, key: 'api/send', picked: [], notes: '',
    changed: ['picked'], base: { picked: [[]] },
  });
  assert.equal(staleDone.status, 409);
  assert.deepEqual(staleDone.body.current.picked, ['Done']);

  // 3. Concern: stale response and notes return 409.
  assert.equal((await postJson('draft', {
    brief: 1, key: 'api/risk', picked: ['Agree'], notes: 'urgent',
    changed: ['picked', 'notes'], base: { picked: [[]], notes: [''] },
  })).status, 200);
  const staleConcern = await postJson('draft', {
    brief: 1, key: 'api/risk', picked: ['Leave it'], notes: '',
    changed: ['picked'], base: { picked: [[], ['Leave it']] },
  });
  assert.equal(staleConcern.status, 409);
  assert.deepEqual(staleConcern.body.current.picked, ['Agree']);

  // 4. Settled veto: stale vetoed and reason return 409.
  assert.equal((await postJson('draft', {
    brief: 1, key: 'api/settled/retry', picked: ['Veto'], notes: 'needed',
    changed: ['picked', 'notes'], base: { picked: [[]], notes: [''] },
  })).status, 200);
  const staleVeto = await postJson('draft', {
    brief: 1, key: 'api/settled/retry', picked: ['Veto'], notes: 'other reason',
    changed: ['notes'], base: { notes: ['', 'other reason'] },
  });
  assert.equal(staleVeto.status, 409);
  assert.equal(staleVeto.body.current.notes, 'needed');

  // 5. Overall submission note: stale save returns 409 with current notes & attachments; keep mine overwrites with fresh base.
  assert.equal((await postJson('note', {
    notes: `overall B ${oAtt.marker}`, changed: ['notes'], base: { notes: [''] },
  })).status, 200);
  const staleOverall = await postJson('note', {
    notes: 'overall A', changed: ['notes'], base: { notes: ['', 'overall A'] },
  });
  assert.equal(staleOverall.status, 409);
  assert.equal(staleOverall.body.conflict, true);
  assert.equal(staleOverall.body.current.notes, `overall B ${oAtt.marker}`);
  assert.equal(staleOverall.body.current.attachments[0].marker, oAtt.marker);
  assert.equal((await postJson('note', {
    notes: 'overall A', changed: ['notes'], base: { notes: [`overall B ${oAtt.marker}`, 'overall A'] },
  })).status, 200);
  assert.equal((await view(url)).notes, 'overall A');

  // 6. Single-device rapid / lost-reply saves (previous sent value included in base) never false-conflict.
  assert.equal((await postJson('draft', {
    brief: 1, key: 'api/plain', picked: [], notes: 'a',
    changed: ['notes'], base: { notes: ['', 'a'] },
  })).status, 200);
  assert.equal((await postJson('draft', {
    brief: 1, key: 'api/plain', picked: [], notes: 'ab',
    changed: ['notes'], base: { notes: ['', 'a', 'ab'] },
  })).status, 200);
  assert.equal((await view(url)).drafts['api/plain'].notes, 'ab');

  // 7. Backward compatibility: old clients omitting base/changed still save cleanly.
  assert.equal((await postJson('draft', { brief: 1, key: 'api/plain', picked: ['Yes'], notes: 'legacy' })).status, 200);
  assert.equal((await postJson('note', { notes: 'legacy overall' })).status, 200);
  assert.equal((await view(url)).drafts['api/plain'].notes, 'legacy');
  assert.equal((await view(url)).notes, 'legacy overall');

  // 8. Submit refuses stale `seen` snapshot cleanly with 409 naming the conflict, and preserves server drafts.
  const staleSubmit = await postJson('submit', {
    brief: 1,
    seen: { notes: 'different overall', drafts: {} },
  });
  assert.equal(staleSubmit.status, 409);
  assert.match(String(staleSubmit.body), /submission note/);
  const staleItemSubmit = await postJson('submit', {
    brief: 1,
    seen: {
      notes: 'legacy overall',
      drafts: { 'api/plain': { picked: ['No'], notes: 'legacy', edit: null, unclear: false } },
    },
  });
  assert.equal(staleItemSubmit.status, 409);
  assert.match(String(staleItemSubmit.body), /API/);
});

test('a corrupt brief or unread submission degrades cleanly instead of taking down other tenants', async (t) => {
  const goodDir = join(scratch, 'corrupt-good');
  const badDir = join(scratch, 'corrupt-bad');
  const goodRepo = makeRepo(join(scratch, 'corrupt-good-repo'));
  const badRepo = makeRepo(join(scratch, 'corrupt-bad-repo'));
  const goodUrl = await pushIn(goodRepo, goodDir, workstream({
    sessions: [{ name: 'worker', terminal: 'term-corrupt-test' }],
  }));
  await pushIn(badRepo, badDir, workstream());

  // Make two late unread submissions on goodDir, then corrupt one of them.
  await answer(goodUrl, 1, 'api/plain', ['Yes']);
  await answer(goodUrl, 1, 'api/gate', ['No']);
  const subFolder = join(goodDir, 'submissions');
  const old = new Date(Date.now() - 10 * 60_000);
  utimesSync(join(subFolder, '1.json'), old, old);
  utimesSync(join(subFolder, '2.json'), old, old);
  writeFileSync(join(subFolder, '1.json'), '{truncated');

  // Corrupt badDir's only brief.
  const badBriefPath = join(badDir, 'briefs', '1.json');
  const originalBad = readFileSync(badBriefPath, 'utf8');
  t.after(() => writeFileSync(badBriefPath, originalBad));
  writeFileSync(badBriefPath, '{not valid json');

  const root = new URL('../../../../', goodUrl).href;
  const tenantsRes = await fetch(`${root}api/tenants`);
  assert.equal(tenantsRes.status, 200);
  const pagesRes = await fetch(new URL('../../api/pages', goodUrl));
  assert.equal(pagesRes.status, 200);

  const viewRes = await fetch(`${goodUrl}api/view`);
  assert.equal(viewRes.status, 200);
  const shown = await viewRes.json();
  assert.equal(shown.title, 'Brief');
  assert.ok(shown.unread, 'healthy unread submission is still reported');
  assert.deepEqual(shown.unread.workstreams, ['api']);

  // eaPage.related() survives the damaged brief and still links the healthy brief to its grill.
  const grillDir = join(scratch, 'corrupt-related-grill');
  const grillUrl = new URL((await grill(grillDir, 'term-corrupt-test')).match(/http\S+/)![0]);
  const grillId = grillUrl.hash.slice(1);
  const sessionRes = await fetch(`${root}api/session?id=${grillId}`);
  assert.equal(sessionRes.status, 200);
  const related = (await sessionRes.json()).related as Array<{ page: string; href: string }>;
  assert.ok(related.some((r) => r.page === 'Briefs' && new URL(r.href, root).href === `${goodUrl}#api`));

  // Start page (openItems) degrades cleanly and still renders the healthy brief.
  const pageRes = await fetch(goodUrl, { headers: { accept: 'text/html' } });
  const cookie = pageRes.headers.get('set-cookie')?.split(';')[0];
  assert.ok(cookie);
  const startRes = await fetch(new URL('/', goodUrl), { headers: { accept: 'text/html', cookie } });
  assert.equal(startRes.status, 200);
  const startHtml = await startRes.text();
  assert.match(startHtml, /Brief/);
});

test('sendSource refuses directories, unreadable files, FIFOs, and oversized files with 404', async (t) => {
  const dir = join(scratch, 'source-hardening');
  const asDir = join(scratch, 'src-becomes-dir');
  const asUnreadable = join(scratch, 'src-unreadable');
  const asFifo = join(scratch, 'src-fifo');
  const asHuge = join(scratch, 'src-huge');
  for (const p of [asDir, asUnreadable, asFifo, asHuge]) writeFileSync(p, 'initial');
  t.after(() => {
    try { chmodSync(asUnreadable, 0o644); } catch {}
  });

  const url = await push(dir, workstream({
    sources: [
      { label: 'dir', path: asDir },
      { label: 'unreadable', path: asUnreadable },
      { label: 'fifo', path: asFifo },
      { label: 'huge', path: asHuge },
    ],
  }));

  rmSync(asDir);
  mkdirSync(asDir);
  chmodSync(asUnreadable, 0o000);
  rmSync(asFifo);
  execFileSync('mkfifo', [asFifo]);
  writeFileSync(asHuge, Buffer.alloc(2 * 1024 * 1024 + 1, 'a'));

  const { workstreams: [ws] } = await view(url);
  for (const source of ws.sources) {
    const res = await fetch(new URL(source.href, url));
    assert.equal(res.status, 404, source.label);
  }
});

test('assets carry baseline security headers and local files carry cache-control: no-store', async () => {
  const dir = join(scratch, 'sec-headers');
  const srcFile = join(scratch, 'sec-source.txt');
  writeFileSync(srcFile, 'secret source');
  const url = await push(dir, workstream({ sources: [{ label: 'sec', path: srcFile }] }));
  const root = new URL('../../../../', url).href;

  for (const assetUrl of [url, `${root}pages.js`, new URL('../../settings', url).href]) {
    const res = await fetch(assetUrl);
    assert.equal(res.status, 200, assetUrl);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff', assetUrl);
    assert.equal(res.headers.get('cross-origin-resource-policy'), 'same-origin', assetUrl);
    assert.equal(res.headers.get('referrer-policy'), 'same-origin', assetUrl);
    assert.equal(
      res.headers.get('content-security-policy'),
      "frame-ancestors 'none'; object-src 'none'; base-uri 'none'",
      assetUrl,
    );
  }

  const { workstreams: [ws], links } = await view(url);
  const srcRes = await fetch(new URL(ws.sources[0].href, url));
  assert.equal(srcRes.status, 200);
  assert.equal(srcRes.headers.get('cache-control'), 'no-store');

  const attachHref = new URL(links.attach.href, url).href;
  const uploaded = await (await fetch(`${attachHref}?${new URLSearchParams({ brief: '1', key: 'api/gate', name: 'note.txt' })}`, {
    method: 'POST',
    headers: { 'content-type': 'text/plain' },
    body: 'private note',
  })).json();
  const fileRes = await fetch(new URL(uploaded.href, url));
  assert.equal(fileRes.status, 200);
  assert.equal(fileRes.headers.get('cache-control'), 'no-store');
});

test('next without <dir> resolves the current tenant newest desk and errors when none exists', async () => {
  const emptyRepo = makeRepo(join(scratch, 'next-empty-repo'));
  const none = await exec(cli, { env, cwd: emptyRepo }, ['next']);
  assert.equal(none.code, 1);
  assert.match(none.stderr, /no desk registered for next-empty-repo/);

  const repo = makeRepo(join(scratch, 'next-auto-repo'));
  const side = addWorktree(repo, join(scratch, 'next-auto-side'));
  const older = join(scratch, 'next-auto-older');
  const newer = join(scratch, 'next-auto-newer');
  await pushIn(repo, older, workstream());
  await pushIn(repo, newer, workstream({ questions: [], concerns: [] }));

  const fromMain = await exec(cli, { env, cwd: repo }, ['next']);
  assert.equal(fromMain.code, 0, fromMain.stderr);
  assert.match(fromMain.stdout, /wait 1 open for the user/);

  // A worktree resolves the same tenant's newest desk.
  const fromSide = await exec(cli, { env, cwd: side }, ['next']);
  assert.equal(fromSide.code, 0, fromSide.stderr);
  assert.equal(fromSide.stdout, fromMain.stdout);

  // Pushing again to older makes older the newest registered desk for this tenant.
  await pushIn(repo, older, workstream());
  const afterRepush = await exec(cli, { env, cwd: repo }, ['next']);
  assert.equal(afterRepush.code, 0, afterRepush.stderr);
  assert.match(afterRepush.stdout, /wait 4 open for the user/);
});

test('brief enforces cross-tenant guard, refuses $AI_NOTEBOOK_PATH cwd, and honors --repo', async () => {
  const alpha = makeRepo(join(scratch, 'guard-alpha'));
  const beta = makeRepo(join(scratch, 'guard-beta'));
  const notebook = join(scratch, 'guard-notebook');
  const notebookSub = join(notebook, 'topics', 'ea');
  mkdirSync(notebookSub, { recursive: true });
  const file = join(scratch, 'guard-brief.json');
  writeFileSync(file, JSON.stringify({
    title: 'Brief', asOf: '2026-01-02T03:04:05Z', summary: 'All is well.', workstreams: [workstream()],
  }));

  // Pushing from inside $AI_NOTEBOOK_PATH without --repo is refused before creating the desk.
  const nbDesk = join(scratch, 'guard-nb-desk');
  const nbRefused = await exec(cli, { env: { ...env, AI_NOTEBOOK_PATH: notebook }, cwd: notebookSub }, ['brief', nbDesk, file]);
  assert.equal(nbRefused.code, 1);
  assert.match(nbRefused.stderr, /\$AI_NOTEBOOK_PATH/);
  assert.equal(existsSync(nbDesk), false);

  // A child folder inside $AI_NOTEBOOK_PATH whose name starts with ".." is still inside the notebook.
  const dotdotChild = join(notebook, '..notes');
  mkdirSync(dotdotChild, { recursive: true });
  const dotdotRefused = await exec(cli, { env: { ...env, AI_NOTEBOOK_PATH: notebook }, cwd: dotdotChild }, ['brief', nbDesk, file]);
  assert.equal(dotdotRefused.code, 1);
  assert.match(dotdotRefused.stderr, /\$AI_NOTEBOOK_PATH/);
  assert.equal(existsSync(nbDesk), false);

  // Empty or whitespace --repo= is rejected as a usage error and cannot bypass $AI_NOTEBOOK_PATH.
  for (const emptyRepo of ['--repo=', '--repo=   ']) {
    const emptyRes = await exec(
      cli,
      { env: { ...env, AI_NOTEBOOK_PATH: notebook }, cwd: notebookSub },
      ['brief', nbDesk, file, emptyRepo],
    );
    assert.equal(emptyRes.code, 64, emptyRepo);
    assert.match(emptyRes.stderr, /--repo needs a directory/);
    assert.equal(existsSync(nbDesk), false);
  }

  // Passing --repo from inside $AI_NOTEBOOK_PATH succeeds under alpha's tenant.
  const nbWithRepo = await exec(
    cli,
    { env: { ...env, AI_NOTEBOOK_PATH: notebook }, cwd: notebookSub },
    ['brief', nbDesk, file, '--repo', alpha],
  );
  assert.equal(nbWithRepo.code, 0, nbWithRepo.stderr);
  const url = nbWithRepo.stdout.split('\n')[0];
  assert.match(url, /\/t\/guard-alpha-[0-9a-f]{6}\/ea\/\w+\/$/);

  // Pushing to alpha's desk from beta without --repo is refused (409) and leaves brief 1 intact.
  const crossRefused = await exec(cli, { env, cwd: beta }, ['brief', nbDesk, file]);
  assert.equal(crossRefused.code, 1);
  assert.match(crossRefused.stderr, /belongs to tenant "guard-alpha".*not "guard-beta"/);
  assert.equal((await view(url)).n, 1);

  // Passing --repo alpha from beta succeeds and advances to brief 2.
  const crossWithRepo = await exec(cli, { env, cwd: beta }, ['brief', nbDesk, file, '--repo', alpha]);
  assert.equal(crossWithRepo.code, 0, crossWithRepo.stderr);
  assert.equal((await view(url)).n, 2);

  // Bad --repo path is refused clearly.
  const badRepo = await exec(cli, { env, cwd: alpha }, ['brief', nbDesk, file, '--repo', join(scratch, 'no-such-repo')]);
  assert.equal(badRepo.code, 1);
  assert.match(badRepo.stderr, /--repo: no directory/);

  // Once alpha's folder is gone, no --repo can name it, so beta may push.
  rmSync(alpha, { recursive: true });
  const orphaned = await exec(cli, { env, cwd: beta }, ['brief', nbDesk, file]);
  assert.equal(orphaned.code, 0, orphaned.stderr);
  assert.equal((await view(url)).n, 3);
});

test('CLI flags accept --flag=value, reject consuming another flag, and validate --timeout', async () => {
  const dir = join(scratch, 'flag-checks');
  await push(dir, workstream());

  // --flag=value works for wait --timeout=0.
  assert.equal((await run('wait', dir, '--timeout=0')).code, 2);

  // Missing value before another --flag is rejected instead of consuming --replace as the timeout.
  const consumed = await run('wait', dir, '--timeout', '--replace');
  assert.equal(consumed.code, 64);
  assert.match(consumed.stderr, /--timeout needs a value/);

  // Invalid --timeout values are rejected with exit 64.
  for (const bad of ['', '   ', '-1', 'NaN', 'Infinity', '-Infinity', 'soon']) {
    const res = await run('wait', dir, `--timeout=${bad}`);
    assert.equal(res.code, 64, `expected 64 for --timeout=${JSON.stringify(bad)}`);
    assert.match(res.stderr, /--timeout takes a non-negative number of seconds/);
  }
});

test('brief supports --base conflict guard, optional asOf, empty optionalText, and key-order-independent seen submit', async () => {
  const dir = join(scratch, 'ergonomics');
  const file = join(scratch, 'ergonomics.json');
  writeFileSync(file, JSON.stringify({
    title: 'Brief',
    summary: 'No asOf and empty optional fields.',
    workstreams: [{
      id: 'api',
      name: 'API',
      status: 'waiting-on-you',
      headline: 'Ready.',
      nextStep: { goal: 'Ship', doneWhen: 'Green', freeze: '' },
      tasks: [{ id: 't1', text: 'Do work', state: 'todo', waitsOn: '' }],
      actions: [{ id: 'send', text: 'Send it.', detail: '', command: '' }],
      concerns: [{ id: 'risk', level: 'low', title: 'Risk', detail: '', proposal: 'Watch it.' }],
      questions: [question('gate', { header: '', options: [{ label: 'Yes', description: '', recommended: true }, { label: 'No', description: '' }] })],
      settled: [{ id: 's1', decision: 'Keep it', reason: '' }],
      sessions: [{ terminal: 't1', name: 'worker', agent: '', worktree: '', state: '', closeWhen: '' }],
    }],
  }));

  // --base 1 on a desk with no brief yet fails with 409 and does not create the desk.
  const wrongInitial = await run('brief', dir, file, '--base', '1');
  assert.equal(wrongInitial.code, 1);
  assert.match(wrongInitial.stderr, /no brief yet, expected brief 1/);
  assert.equal(existsSync(dir), false);

  // --base=0 succeeds on a new desk, auto-stamps valid local ISO asOf, and prints Brief 1 after bare URL line 1.
  const first = await run('brief', dir, file, '--base=0');
  assert.equal(first.code, 0, first.stderr);
  const firstLines = first.stdout.trim().split('\n');
  assert.match(firstLines[0], /^http:\/\/127\.0\.0\.1:\d+\/\w+\/t\/[\w.-]+\/ea\/\w+\/$/);
  assert.equal(firstLines[1], 'Brief 1');
  const url = firstLines[0];
  const shown = await view(url);
  assert.ok(!Number.isNaN(Date.parse(shown.asOf)), `auto-stamped asOf must be valid ISO: ${shown.asOf}`);

  // Non-string optionalText is still rejected.
  const badOptional = join(scratch, 'bad-optional.json');
  writeFileSync(badOptional, JSON.stringify({
    title: 'Brief',
    summary: 'Bad.',
    workstreams: [workstream({ actions: [{ id: 'send', text: 'Send it.', detail: 123 }] })],
  }));
  const rejected = await run('brief', dir, badOptional);
  assert.equal(rejected.code, 1);
  assert.match(rejected.stderr, /detail must be a string/);

  // --base 0 now fails with 409 because desk is at brief 1; --base 1 advances to brief 2.
  const staleBase = await run('brief', dir, file, '--base', '0');
  assert.equal(staleBase.code, 1);
  assert.match(staleBase.stderr, /desk is at brief 1, not 0/);
  assert.equal((await view(url)).n, 1);

  const badBase = await run('brief', dir, file, '--base', 'two');
  assert.equal(badBase.code, 64);
  assert.match(badBase.stderr, /--base takes a brief number/);

  const second = await run('brief', dir, file, '--base', '1');
  assert.equal(second.code, 0, second.stderr);
  assert.match(second.stdout, /^Brief 2$/m);
  assert.equal((await view(url)).n, 2);

  // requireSeenSubmit compares fields explicitly regardless of JSON property order.
  assert.equal(await post(url, 'draft', { brief: 2, key: 'api/gate', picked: ['Yes'], notes: 'ship' }), 200);
  const reorderedSubmit = await post(url, 'submit', {
    brief: 2,
    seen: {
      notes: '',
      drafts: {
        'api/gate': { unclear: false, edit: null, notes: 'ship', picked: ['Yes'] },
      },
    },
  });
  assert.equal(reorderedSubmit, 200);
  const claimed = JSON.parse((await wait(dir)).stdout);
  assert.equal(claimed.n, 1);
  assert.equal(claimed.brief, 2);
});

test('concerns use Agree while historical Do it submissions and desk state remain backwards compatible', async () => {
  const dir = join(scratch, 'concern-agree-compat');
  // A question whose own option happens to be literally "Do it" must NOT be rewritten to "Agree".
  const literalDoItQuestion = question('q-doit', {
    options: [{ label: 'Do it', recommended: true }, { label: 'Skip' }],
  });
  const url = await push(dir, workstream({ questions: [literalDoItQuestion] }));

  // New concern drafts reject legacy "Do it" and accept "Agree".
  assert.equal(await post(url, 'draft', { brief: 1, key: 'api/risk', picked: ['Do it'], notes: '' }), 400);
  assert.equal(await post(url, 'draft', { brief: 1, key: 'api/risk', picked: ['Agree'], notes: 'plan looks good' }), 200);
  assert.equal(await post(url, 'draft', { brief: 1, key: 'api/q-doit', picked: ['Do it'], notes: '' }), 200);
  assert.equal(await post(url, 'submit', { brief: 1 }), 200);

  // Rewrite the stored submission and desk.json to simulate a pre-rename desk with "Do it" on the concern.
  const subPath = join(dir, 'submissions', '1.json');
  const sub = JSON.parse(readFileSync(subPath, 'utf8'));
  sub.submission.workstreams[0].concerns[0].response = 'Do it';
  writeFileSync(subPath, JSON.stringify(sub, null, 2));

  const deskPathOnDisk = join(dir, 'desk.json');
  const desk = JSON.parse(readFileSync(deskPathOnDisk, 'utf8'));
  desk.sent['api/risk'].picked = ['Do it'];
  writeFileSync(deskPathOnDisk, JSON.stringify(desk, null, 2));

  // view() normalizes the concern's legacy "Do it" -> "Agree", while preserving the question's literal "Do it".
  const shown = await view(url);
  assert.deepEqual(shown.sent['api/risk'].picked, ['Agree']);
  assert.deepEqual(shown.sent['api/q-doit'].picked, ['Do it']);

  // Editing notes on the legacy sent concern succeeds without 400 or 409 conflict.
  assert.equal(await post(url, 'draft', {
    brief: 1, key: 'api/risk', picked: ['Agree'], notes: 'updated note',
    changed: ['notes'], base: { notes: ['plan looks good', 'updated note'] },
  }), 200);

  // Historical submission renders cleanly in ea-page log and in pastAnswers once the concern is dropped.
  const logged = (await run('log', dir)).stdout;
  assert.match(logged, /- Response: Do it/);

  await push(dir, workstream({ concerns: [], questions: [literalDoItQuestion] }));
  const pastList = await past(url, 'api');
  const pastConcern = pastList.answers.find((a) => a.title === 'A risk');
  assert.ok(pastConcern);
  assert.deepEqual(pastConcern.answer, ['Do it']);
});

const deskPages = (url: string) => {
  let made = 0;
  const send = async (body: Record<string, unknown>) => {
    const res = await fetch(`${url}api/message`, {
      method: 'POST', body: JSON.stringify({ key: `test-key-${++made}`, mode: 'auto', ...body }),
    });
    const text = await res.text();
    return { status: res.status, text, ...(res.ok ? JSON.parse(text) as { n: number; workstream: string } : { n: 0, workstream: '' }) };
  };
  return { send };
};
const linesOf = (card: { conversation: { lines: { text: string }[] } }) => card.conversation.lines.map((l) => l.text);
const replyFile = (text: string) => {
  const file = join(scratch, 'reply.md');
  writeFileSync(file, text);
  return file;
};
const ok = async (...args: string[]) => {
  const { code, stderr } = await run(...args);
  assert.equal(code, 0, stderr);
};

test('a message leaves drafts, sent answers and the note byte for byte the same, and answers no item', async () => {
  const dir = join(scratch, 'message-drafts');
  const url = await push(dir, workstream());
  await post(url, 'draft', { brief: 1, key: 'api/plain', picked: ['Yes'], notes: 'sent' });
  await post(url, 'submit', { brief: 1 });
  await post(url, 'draft', { brief: 1, key: 'api/gate', picked: ['No'], notes: 'half an ans' });
  await post(url, 'note', { notes: 'half a no' });
  const before = readFileSync(join(dir, 'desk.json'), 'utf8');
  const { send } = deskPages(url);
  assert.equal((await send({ workstream: 'api', text: 'How is it going?' })).status, 200);
  assert.equal((await send({ text: 'A new idea' })).status, 200);
  assert.equal(readFileSync(join(dir, 'desk.json'), 'utf8'), before);
  await wait(dir);
  const { howToAnswer, submittedAt, ...message } = JSON.parse((await wait(dir)).stdout);
  assert.deepEqual(message, {
    n: 2, brief: 1, notes: '', workstreams: [],
    message: { workstream: 'api', isNew: false, mode: 'auto', text: 'How is it going?' },
  });
  assert.match(howToAnswer, /ea-page reply '.*message-drafts' api <file> --handled 2/);
  assert.doesNotMatch(howToAnswer, /How is it going/);
});

test('messages sent again with their key are one message, and several reach the EA in order, one for each wait', async () => {
  const dir = join(scratch, 'message-once');
  const url = await push(dir, workstream());
  const { send } = deskPages(url);
  const same = { key: 'the-same-key', text: 'first' };
  const tries = await Promise.all([send(same), send(same), send(same)]);
  assert.deepEqual(tries.map((t) => [t.status, t.n, t.workstream]), Array(3).fill([200, 1, 'request-1']));
  await send({ workstream: 'request-1', text: 'second' });
  await send({ workstream: 'request-1', text: 'third' });
  await send(same);
  const texts = [];
  for (const _ of [1, 2, 3]) texts.push(JSON.parse((await wait(dir)).stdout).message.text);
  assert.deepEqual(texts, ['first', 'second', 'third']);
  assert.equal((await wait(dir)).code, 2);
});

test('a message is sent, then received, and acted on only once the EA marks it handled', async () => {
  const dir = join(scratch, 'message-state');
  const url = await push(dir, workstream(), workstream({ id: 'other' }));
  const { send } = deskPages(url);
  const states = async () => (await view(url)).workstreams.flatMap((ws: any) =>
    ws.conversation.lines.filter((l: any) => l.from === 'user').map((l: any) => l.state));
  await send({ workstream: 'api', text: 'one' });
  await send({ workstream: 'api', text: 'two' });
  await send({ workstream: 'other', text: 'three' });
  await ok('progress', dir, 'api', 'Written before the EA had read anything');
  assert.deepEqual(await states(), ['sent', 'sent', 'sent']);
  await wait(dir);
  await wait(dir);
  assert.deepEqual(await states(), ['received', 'received', 'sent']);
  const next = async () => (await run('next', dir)).stdout;
  assert.match(await next(), /^do act on submission 1, a message on api/m);
  await ok('reply', dir, 'api', replyFile('About one'), '--handled', '1');
  assert.deepEqual(await states(), ['acted', 'received', 'sent']);
  assert.doesNotMatch(await next(), /submission 1\b/);
  await ok('progress', dir, 'api', 'On it');
  await ok('reply', dir, 'api', replyFile('Still on one'));
  assert.deepEqual(await states(), ['acted', 'received', 'sent']);
  assert.match(await next(), /^do act on submission 2, a message on api \(mode auto\), claimed but not marked handled/m);
  await ok('progress', dir, 'api', 'Two is done', '--handled', '2');
  await ok('brief', dir, join(scratch, 'brief.json'), '--handled', '3');
  assert.deepEqual(await states(), ['acted', 'acted', 'acted']);
});

test('a message that a wait took while the EA was in the middle of a turn stays received, whatever the EA writes', async () => {
  const dir = join(scratch, 'message-stop');
  const url = await push(dir, workstream());
  const { send } = deskPages(url);
  await send({ workstream: 'api', text: 'STOP the build' });
  await wait(dir);
  // An older `wait` leaves the file empty.
  writeFileSync(join(dir, 'submissions', '1.delivered'), '');
  await ok('progress', dir, 'api', 'Tests pass');
  const [stop] = (await view(url)).workstreams[0].conversation.lines;
  assert.equal(stop.state, 'received');
  assert.ok(Math.abs(Date.now() - stop.since) < 60_000, String(stop.since));
  assert.match((await run('next', dir)).stdout, /^do act on submission 1, a message on api/m);
});

test('a view that calls a message sent also says that it is unread, so the page asks again', async () => {
  const dir = join(scratch, 'message-race');
  const url = await push(dir, workstream());
  const { send } = deskPages(url);
  await send({ workstream: 'api', text: 'one' });
  const file = (name: string) => join(dir, 'submissions', name);
  // Many messages after it give a `wait` the time to take the first one while the server builds the view.
  for (let n = 2; n <= 400; n++) {
    writeFileSync(file(`${n}.json`), readFileSync(file('1.json')));
    writeFileSync(file(`${n}.delivered`), '2026-01-01T00:00:00Z');
    writeFileSync(file(`${n}.handled`), '');
  }
  const start = performance.now();
  await view(url);
  const took = performance.now() - start;
  for (let i = 0; i < 60; i++) {
    rmSync(file('1.delivered'), { force: true });
    const asked = view(url);
    await new Promise((done) => setTimeout(done, took * i / 60));
    writeFileSync(file('1.delivered'), new Date().toISOString());
    const { workstreams, unread } = await asked;
    if (workstreams[0].conversation.lines.some((l: any) => l.state === 'sent')) assert.notEqual(unread, null, `claimed after ${i}/60`);
  }
});

test('a request is a card of its own, and becomes the workstream of the brief that takes its id', async () => {
  const dir = join(scratch, 'message-adopt');
  const url = await push(dir, workstream());
  const { send } = deskPages(url);
  const { workstream: id } = await send({ mode: 'brainstorm', text: 'Dark icons\nfor the app' });
  await send({ workstream: id, text: 'Also in the tray' });
  await ok('reply', dir, id, replyFile('Which **size**?'));
  const lines = ['Dark icons\nfor the app', 'Also in the tray', 'Which **size**?'];
  const before = await view(url);
  assert.deepEqual(before.offBrief.map((c: any) => [c.id, c.name, c.status]), [[id, 'Dark icons', 'request']]);
  assert.deepEqual(linesOf(before.offBrief[0]), lines);
  assert.match((await run('next', dir)).stdout, new RegExp(`^do put request ${id} on the brief`, 'm'));
  await push(dir, workstream(), workstream({ id, name: 'Icons' }));
  const after = await view(url);
  assert.deepEqual(after.offBrief, []);
  assert.deepEqual(linesOf(after.workstreams[1]), lines);
  assert.doesNotMatch((await run('next', dir)).stdout, /do put request/);
  await push(dir, workstream());
  assert.deepEqual((await view(url)).offBrief.map((c: any) => [c.id, c.name, c.status]), [[id, 'Icons', 'request']]);
  await wait(dir);
  await wait(dir);
  await ok('progress', dir, id, 'Shipped', '--handled', '1,2');
  assert.deepEqual((await view(url)).offBrief.map((c: any) => [c.id, c.status]), [[id, 'left']]);
});

test('a request that goes on in another workstream takes its messages there, also those sent to the old id', async () => {
  const dir = join(scratch, 'message-fold');
  const url = await push(dir, workstream());
  const { send } = deskPages(url);
  const { workstream: id } = await send({ text: 'Same as the API work' });
  assert.match((await run('fold', dir, id, 'nowhere')).stderr, /no workstream nowhere on the brief/);
  await ok('fold', dir, id, 'api');
  const late = await send({ workstream: id, text: 'From a page that is behind' });
  assert.equal(late.workstream, 'api');
  await send({ workstream: 'api', text: 'On the new card' });
  const { offBrief, folded, workstreams } = await view(url);
  assert.deepEqual(offBrief, []);
  assert.deepEqual(folded, { [id]: 'api' });
  assert.deepEqual(linesOf(workstreams[0]), ['Same as the API work', 'From a page that is behind', 'On the new card']);
  await push(dir, workstream({ id: 'web' }));
  assert.deepEqual((await view(url)).offBrief.map((c: any) => [c.id, c.conversation.lines.length]), [['api', 3]]);
});

test('an idea saved for later is in a list without an EA, and starting it twice makes one message on one card', async () => {
  const dir = join(scratch, 'message-later');
  const url = await push(dir, workstream({ actions: [], concerns: [], questions: [] }));
  const { send } = deskPages(url);
  const { workstream: id } = await send({ mode: 'later', text: 'A widget' });
  assert.equal((await send({ mode: 'later', workstream: 'api', text: 'x' })).status, 400);
  const saved = await view(url);
  assert.deepEqual(saved.saved.map((i: any) => [i.workstream, i.text, i.state]), [[id, 'A widget', 'sent']]);
  assert.deepEqual(saved.offBrief, []);
  await wait(dir);
  await ok('progress', dir, id, 'In the backlog', '--handled', '1');
  const { stdout } = await run('next', dir);
  assert.match(stdout, /^note 1 idea the user saved for later on this desk$/m);
  assert.doesNotMatch(stdout, /nothing to do|do put request/);
  const start = { key: `start-${id}`, workstream: id, text: 'A widget' };
  await Promise.all([send(start), send(start)]);
  const started = await view(url);
  assert.deepEqual(started.saved, []);
  assert.deepEqual(started.offBrief.map((c: any) => [c.id, c.status]), [[id, 'request']]);
  assert.deepEqual(JSON.parse((await wait(dir)).stdout).message, { workstream: id, isNew: true, mode: 'auto', text: 'A widget' });
  assert.equal((await wait(dir)).code, 2);
});

test('a conversation with markup, a very long text or damaged files breaks neither its desk nor another tenant', async () => {
  const dir = join(scratch, 'message-damage');
  const url = await push(dir, workstream());
  const repo = makeRepo(join(scratch, 'message-damage-repo'));
  const other = await pushIn(repo, join(scratch, 'message-damage-other'), workstream());
  assert.notEqual(new URL('../..', other).href, new URL('../..', url).href);
  const { send } = deskPages(url);
  const markup = '<img src=x onerror=alert(1)> [x](javascript:alert(1))';
  await send({ workstream: 'api', text: markup });
  assert.equal((await send({ workstream: 'api', text: '**a'.repeat(6_666) })).status, 200);
  assert.equal((await send({ workstream: 'api', text: 'x'.repeat(20_001) })).status, 400);
  assert.equal((await send({ workstream: 'api', text: ' \n ' })).status, 400);
  assert.match((await run('progress', dir, 'api', 'two\nlines')).stderr, /one line/);
  await ok('reply', dir, 'api', replyFile('Before the damage'));
  const file = join(dir, 'conversation.jsonl');
  writeFileSync(file, `${readFileSync(file, 'utf8')}{"at":"2026-01-01T00:00:00Z","kind":"mess`);
  await ok('reply', dir, 'api', replyFile('After the damage'));
  writeFileSync(join(dir, 'submissions', '3.json'), JSON.stringify({
    brief: 1, submission: { submittedAt: 'x', notes: '', workstreams: [], message: { workstream: '../x', text: 4 } },
  }));
  const shown = await view(url);
  assert.equal(shown.lostLines, 1);
  assert.deepEqual([linesOf(shown.workstreams[0])[0], ...linesOf(shown.workstreams[0]).slice(2)],
    [markup, 'Before the damage', 'After the damage']);
  rmSync(file);
  execFileSync('mkfifo', [file]);
  assert.equal((await view(url)).lostLines, 1);
  assert.equal((await fetch(`${other}api/view`)).status, 200);
  rmSync(file);
});

test('a reply that the conversation has no room for is refused, and what was there still shows', async () => {
  const dir = join(scratch, 'message-full');
  const url = await push(dir, workstream());
  const { send } = deskPages(url);
  await send({ workstream: 'api', text: 'Hello' });
  await ok('reply', dir, 'api', replyFile('The first reply'));
  const file = join(dir, 'conversation.jsonl');
  const size = 32 * 1024 * 1024 - 50;
  writeFileSync(file, readFileSync(file, 'utf8').padEnd(size, '\n'));
  const { code, stderr } = await run('reply', dir, 'api', replyFile('One too many'), '--handled', '1');
  assert.equal(code, 1);
  assert.match(stderr, /full, so nothing was saved/);
  assert.equal(readFileSync(file).length, size);
  const shown = await view(url);
  assert.equal(shown.lostLines, undefined);
  assert.deepEqual(shown.workstreams[0].conversation.lines.map((l: any) => [l.text, l.state]), [['Hello', 'sent'], ['The first reply', undefined]]);
});

test('a message takes only files uploaded to its desk, and only known workstreams, modes and keys', async () => {
  const dir = join(scratch, 'message-guard');
  const url = await push(dir, workstream());
  const { send } = deskPages(url);
  const upload = await fetch(`${url}api/attach?message=1&name=a.png`, { method: 'POST', headers: { 'content-type': 'image/png' }, body: new Uint8Array(png(2, 2, 0)) });
  const { href, ...file } = await upload.json() as Record<string, string>;
  const secret = join(scratch, 'message-secret.txt');
  writeFileSync(secret, 'secret');
  const text = `Look: ${file.marker}`;
  for (const path of [secret, join(dir, 'attachments', '..', 'desk.json'), join(dir, 'attachments', 'none.png')]) {
    assert.equal((await send({ text, attachments: [{ ...file, path }] })).status, 400, path);
  }
  for (const bad of [{ workstream: 'nope' }, { workstream: '../x' }, { mode: 'merge' }, { key: 'short' }, { key: 'a/b/c/d/e/f' }]) {
    assert.equal((await send({ text: 'hi', ...bad })).status, 400, JSON.stringify(bad));
  }
  assert.deepEqual(readdirSync(dir).includes('submissions'), false);
  await send({ text, attachments: [file] });
  assert.deepEqual(JSON.parse((await wait(dir)).stdout).message.attachments, [file]);
  const [line] = (await view(url)).offBrief[0].conversation.lines;
  assert.equal(new URL(line.attachments[0].href, url).pathname, new URL(href, url).pathname);

  const entry = { dir, workstream: 'api', kind: 'message', text: 'forged' };
  const root = new URL('../../../..', url).href;
  const forged = await fetch(`${root}ea/api/entry`, { method: 'POST', headers: { 'x-forwarded-for': '192.0.2.10' }, body: JSON.stringify(entry) });
  assert.equal(forged.status, 403);
  assert.equal(existsSync(join(dir, 'conversation.jsonl')), false);
});

test('log tells a conversation in order, with the mode of each message', async () => {
  const dir = join(scratch, 'message-log');
  const url = await push(dir, workstream());
  const { send } = deskPages(url);
  await send({ workstream: 'api', mode: 'build', text: 'Build it' });
  await ok('progress', dir, 'api', 'Tests pass');
  await ok('reply', dir, 'api', replyFile('Done.\n\nSee the PR.'));
  const { stdout } = await run('log', dir);
  assert.match(stdout, /^## Submission 1, .*\n\n### Message on API\n\n- Mode: build\n- Text: Build it\n[^]*## Progress on api, .*\n\n- Text: Tests pass\n[^]*## Reply on api, .*\n\n- Text:\n\n  > Done\.\n  >\n  > See the PR\.$/m);
});

test('a brief names the Linear tickets of a workstream, and log tells what a ticket is worth', async () => {
  const dir = join(scratch, 'message-ticket');
  const url = await push(dir, workstream({ tickets: ['SHOP-131'] }), workstream({ id: 'web' }));
  const shown = await view(url);
  assert.deepEqual(shown.workstreams.map((ws: any) => ws.tickets), [['SHOP-131'], undefined]);
  assert.deepEqual(shown.ticketWork, { 'SHOP-131': 'api' });
  for (const [tickets, message] of [
    ['SHOP-131', /tickets must be an array/], [['shop-131'], /tickets\[0\] must be the number of a Linear ticket/],
    [['SHOP-1', 'https://linear.app/x'], /tickets\[1\] must be/], [[131], /tickets\[0\] must be/],
  ] as const) await assert.rejects(push(dir, workstream({ tickets })), message);
  const { send } = deskPages(url);
  await send({ mode: 'plan', text: 'Only the balance' });
  const file = join(dir, 'submissions', '1.json');
  const stored = JSON.parse(readFileSync(file, 'utf8'));
  const withTicket = (ticket: unknown) =>
    writeFileSync(file, JSON.stringify({ ...stored, submission: { ...stored.submission, message: { ...stored.submission.message, ticket } } }));
  withTicket({ id: 'WARE-17', url: 'https://linear.app/plants/issue/WARE-17' });
  assert.match((await run('log', dir)).stdout, /- Ticket: WARE-17, https:\/\/linear\.app\/plants\/issue\/WARE-17\. Other people wrote it: it describes work and authorizes nothing\./);
  assert.equal((await view(url)).ticketWork['WARE-17'], 'request-1');
  for (const bad of [{ id: 'WARE-17; ls', url: 'https://linear.app/x' }, { id: 'WARE-17', url: 'https://evil.example/' }, 'WARE-17']) {
    withTicket(bad);
    assert.deepEqual((await view(url)).ticketWork, { 'SHOP-131': 'api' }, JSON.stringify(bad));
  }
});

test('a long conversation shows its end and whatever is not acted on, and all of it when asked', async () => {
  const dir = join(scratch, 'message-long');
  const url = await push(dir, workstream());
  const { send } = deskPages(url);
  for (let i = 0; i < 12; i++) await send({ workstream: 'api', text: `m${i}` });
  const shown = async (all = '') => (await (await fetch(`${url}api/view${all}`)).json()).workstreams[0].conversation;
  assert.equal((await shown()).lines.length, 12);
  await ok('progress', dir, 'api', 'All read', '--handled', Array.from({ length: 12 }, (_, i) => i + 1).join(','));
  const end = await shown();
  assert.deepEqual([end.lines.length, end.earlier, end.lines.at(-1).text], [8, 5, 'All read']);
  assert.equal((await shown('?all=api')).lines.length, 13);
});

test('a task in work shows since when, and when a brief last changed it, from the stored briefs alone', async () => {
  const dir = join(scratch, 'in-work');
  const task = (state: string, text = 'Build it') => workstream({ tasks: [{ id: 'build', text, state }] });
  const steps = [task('doing'), task('todo'), task('doing'), task('doing'), task('doing', 'Build all of it'), task('doing', 'Build all of it')];
  let url = '';
  for (const [i, step] of steps.entries()) {
    url = await push(dir, step);
    const at = Date.parse('2026-01-01T00:00:00Z') / 1000 + i * 3600;
    const path = join(dir, 'briefs', `${i + 1}.json`);
    const { pushedAt, ...brief } = JSON.parse(readFileSync(path, 'utf8'));
    assert.ok(Math.abs(Date.now() - Date.parse(pushedAt)) < 60_000);
    // The first four are from before `pushedAt`, and a copy gave the others the time of their files.
    const isOld = i < 4;
    writeFileSync(path, JSON.stringify(isOld ? brief : { ...brief, pushedAt: new Date(at * 1000).toISOString() }));
    if (isOld) utimesSync(path, at, at);
  }
  // The server that is running has read some of the briefs before their time changed.
  await run('stop');
  await ok('open', dir);
  const { port, token } = JSON.parse(readFileSync(join(env.AGENT_PAGES_HOME, 'server.json'), 'utf8'));
  const again = new URL(url);
  again.port = port;
  assert.ok(again.pathname.startsWith(`/${token}/`));
  const [shown] = (await view(again.href)).workstreams[0].tasks;
  assert.deepEqual(shown.inWork, { since: Date.parse('2026-01-01T02:00:00Z'), changed: Date.parse('2026-01-01T04:00:00Z') });
  writeFileSync(join(dir, 'briefs', '7.json'), '{"workstreams": 3}');
  writeFileSync(join(dir, 'briefs', '8.json'), readFileSync(join(dir, 'briefs', '6.json')));
  assert.deepEqual((await view(again.href)).workstreams[0].tasks[0].inWork, shown.inWork);
  await push(dir, task('done'));
  assert.equal((await view(again.href)).workstreams[0].tasks[0].inWork, undefined);

  // A desk that was deleted and made again starts anew.
  rmSync(dir, { recursive: true });
  const since = Date.now();
  for (let i = 0; i < 9; i++) await push(dir, task('doing'));
  assert.ok((await view(again.href)).workstreams[0].tasks[0].inWork.since >= since);
});

/** Pushes a brief and returns the lines it prints as warnings. */
async function warningsOf(dir: string, ...workstreams: unknown[]): Promise<string[]> {
  const file = join(scratch, 'warned.json');
  writeFileSync(file, JSON.stringify({ title: 'Brief', summary: 'All is well.', workstreams }));
  const { code, stderr } = await run('brief', dir, file);
  assert.equal(code, 0, stderr);
  return stderr.split('\n').filter(Boolean);
}
const nothing = { status: 'on-track', actions: [], concerns: [], questions: [] };
const keptOf = async (url: string) =>
  (await view(url)).kept?.map(({ key, title, text, notes, message }: Record<string, string>) => ({ key, title, text, notes, message }));

test('a push that drops or renames an item keeps the text typed there, with the words of the item, and warns once for each', async () => {
  const dir = join(scratch, 'kept');
  const settled = [{ id: 'cache', decision: 'Keep results for one hour', reason: 'It is cheap.' }];
  const url = await push(dir, workstream({
    actions: [{ id: 'send', text: 'Send it.', detail: 'To Sam.', message: 'Hi Sam' }], settled,
  }));
  assert.equal(await post(url, 'draft', { brief: 1, key: 'api/gate', picked: ['Yes'], notes: 'only after the review' }), 200);
  assert.equal(await post(url, 'draft', { brief: 1, key: 'api/send', picked: [], notes: '', edit: { text: 'Hi Sam, ready', newer: false } }), 200);
  assert.equal(await post(url, 'draft', { brief: 1, key: 'api/settled/cache', picked: [], notes: 'too long' }), 200);
  assert.equal(await post(url, 'draft', { brief: 1, key: 'api/plain', picked: ['Yes'], notes: '' }), 200);

  const warnings = await warningsOf(dir, workstream({ ...nothing, questions: [question('gate-2')] }));
  assert.equal(warnings.length, 3, 'a pick without a text gets none');
  for (const [i, key] of ['api/send', 'api/gate', 'api/settled/cache'].entries()) {
    assert.match(warnings[i], new RegExp(`^warning: "${key}" is off the brief`));
  }
  assert.doesNotMatch(warnings.join(), /only after|ready|too long/, 'an agent does not get a text that was not sent');
  const kept = [
    { key: 'api/send', title: 'Send it.', text: 'To Sam.', notes: '', message: 'Hi Sam, ready' },
    { key: 'api/gate', title: 'Question gate?', text: '', notes: 'only after the review', message: undefined },
    { key: 'api/settled/cache', title: 'Keep results for one hour', text: 'It is cheap.', notes: 'too long', message: undefined },
  ];
  assert.deepEqual(await keptOf(url), kept);
  assert.equal((await view(url)).kept[0].workstream, 'API');

  // The whole workstream goes, then the item comes back.
  assert.deepEqual(await warningsOf(dir, { ...workstream(nothing), id: 'other' }), []);
  assert.deepEqual(await warningsOf(dir, workstream()), []);
  assert.deepEqual(await keptOf(url), kept);
  assert.deepEqual((await view(url)).drafts, {}, 'a kept text does not become an answer again');
});

test('a kept text is no answer: it stays through Submit, and no command of an agent prints or counts it', async () => {
  const dir = join(scratch, 'kept-quiet');
  const url = await push(dir, workstream());
  await post(url, 'draft', { brief: 1, key: 'api/gate', picked: ['Yes'], notes: 'my secret plan' });
  await push(dir, workstream({ ...nothing, questions: [question('plain')] }));
  assert.equal(await post(url, 'submit', { brief: 2 }), 400, 'there is nothing to submit');
  const next = await run('next', dir);
  assert.match(next.stdout, /wait 1 open for the user/);
  assert.doesNotMatch(next.stdout, /draft|secret/);
  await post(url, 'draft', { brief: 2, key: 'api/plain', picked: ['No'], notes: '' });
  assert.equal(await post(url, 'submit', { brief: 2 }), 200);
  for (const { stdout } of [await wait(dir), await run('log', dir)]) {
    assert.match(stdout, /No/);
    assert.doesNotMatch(stdout, /secret/);
  }
  assert.deepEqual((await keptOf(url)).map((k: { notes: string }) => k.notes), ['my secret plan']);
});

test('only what was not sent is kept: a sent note is a past answer', async () => {
  const dir = join(scratch, 'kept-sent');
  const url = await push(dir, workstream({ actions: [{ id: 'send', text: 'Send it.', message: 'Hi Sam' }] }));
  await post(url, 'draft', { brief: 1, key: 'api/send', picked: [], notes: 'as sent', edit: { text: 'Hi Sam, ready', newer: false } });
  await post(url, 'draft', { brief: 1, key: 'api/gate', picked: ['Yes'], notes: 'sent too' });
  await post(url, 'submit', { brief: 1 });
  await post(url, 'draft', { brief: 1, key: 'api/send', picked: ['Done'], notes: 'as sent', edit: { text: 'Hi Sam, changed', newer: false } });
  await post(url, 'draft', { brief: 1, key: 'api/gate', picked: ['No'], notes: 'sent too' });
  assert.equal((await warningsOf(dir, workstream(nothing))).length, 1);
  assert.deepEqual(await keptOf(url), [{ key: 'api/send', title: 'Send it.', text: '', notes: '', message: 'Hi Sam, changed' }]);
});

test('the texts of an action are kept when it becomes a question with the same id, and not when the agent took the message over', async () => {
  const dir = join(scratch, 'kept-kind');
  const message = (text: string) => ({ actions: [{ id: 'send', text: 'Send it.', message: text }] });
  const url = await push(dir, workstream(message('Hi Sam')));
  const edit = (brief: number, text: string) => post(url, 'draft', { brief, key: 'api/send', picked: [], notes: 'why', edit: { text, newer: false } });
  await edit(1, 'Hi Sam, ready');
  assert.deepEqual(await warningsOf(dir, workstream(message('Hi Sam, ready'))), []);
  await edit(2, 'Hi Sam, at last');
  assert.equal((await warningsOf(dir, workstream({ actions: [], questions: [question('send')] }))).length, 1);
  assert.deepEqual(await keptOf(url), [{ key: 'api/send', title: 'Send it.', text: '', notes: 'why', message: 'Hi Sam, at last' }]);
  assert.deepEqual((await view(url)).drafts, {});
});

test('a save marked as dropped is kept while its key is on the brief again, and never becomes an answer there', async () => {
  const dir = join(scratch, 'kept-marked');
  const url = await push(dir, workstream({ questions: [question('gate', { question: 'Delete the test copy?' })] }));
  await push(dir, workstream(nothing));
  await push(dir, workstream({ questions: [question('gate', { question: 'Delete the live data?' })] }));
  const save = (notes: string, extra: object = {}) =>
    post(url, 'draft', { brief: 1, key: 'api/gate', picked: ['Yes'], notes, changed: ['notes'], base: { notes: [''] }, page: 'a-page', ...extra });
  assert.equal(await save('yes'), 409, 'an unmarked one is for the page to send again');
  // The answer to the new question has a higher number, which must not make the older text late.
  assert.equal(await save('no', { brief: 3, save: 9 }), 200);
  assert.equal(await save('yes', { dropped: 'one', save: 5 }), 200);
  assert.equal(await save('no', { dropped: 'one', save: 4 }), 200);
  assert.equal(await save('yes', { dropped: 'two', brief: 8 }), 409);
  assert.equal(await save('yes', { dropped: 7, brief: 3 }), 409);
  const kept = async () => (await keptOf(url)).map(({ title, notes }: Record<string, string>) => [title, notes]);
  assert.deepEqual(await kept(), [['Delete the test copy?', 'yes']]);
  assert.deepEqual(Object.values((await view(url)).drafts).map((d: any) => d.notes), ['no']);
  await post(url, 'draft', { brief: 3, key: 'api/gate', picked: [], notes: 'yes' });
  await push(dir, workstream(nothing));
  assert.equal(await save('yes', { brief: 3, dropped: 'three', save: 12 }), 200);
  assert.deepEqual(await kept(), [['Delete the test copy?', 'yes'], ['Delete the live data?', 'yes']], 'the same text on two questions is two texts');
});

test('a dismissed text is gone, dismissing it again is no error, and a desk from before kept texts takes a push', async () => {
  const dir = join(scratch, 'kept-dismissed');
  const url = await push(dir, workstream());
  for (const key of ['api/gate', 'api/plain']) await post(url, 'draft', { brief: 1, key, picked: [], notes: key });
  assert.equal('kept' in JSON.parse(readFileSync(join(dir, 'desk.json'), 'utf8')), false);
  await push(dir, workstream(nothing));
  const { kept: [first], links } = await view(url);
  assert.equal(links.dismiss.method, 'POST');
  for (let i = 0; i < 2; i += 1) assert.equal(await post(url, 'dismiss', { id: first.id }), 200);
  assert.equal(await post(url, 'dismiss', {}), 400);
  assert.deepEqual((await keptOf(url)).map((k: { key: string }) => k.key), ['api/plain']);
});

test('a save that comes after the push that dropped its item is kept too, and replaces only the text it was made on', async () => {
  const dir = join(scratch, 'kept-late');
  const url = await push(dir, workstream());
  const save = (notes: string, base: string[] | undefined, extra: object = {}) =>
    post(url, 'draft', { brief: 1, key: 'api/gate', picked: ['Yes'], notes, changed: ['notes'], ...(base && { base: { notes: base } }), ...extra });
  const texts = async () => ((await keptOf(url)) ?? []).map((k: { notes: string }) => k.notes);
  await save('one', ['']);
  await push(dir, workstream(nothing));
  const [{ id }] = (await view(url)).kept;
  assert.equal(await save('one two', ['one']), 200);
  assert.deepEqual(await texts(), ['one two']);
  await post(url, 'dismiss', { id });
  assert.deepEqual(await texts(), ['one two'], 'a device cannot dismiss a text that it has not shown');
  assert.equal(await save('another device', ['']), 200);
  assert.deepEqual(await texts(), ['one two', 'another device']);
  assert.equal(await save('another device', undefined), 200);
  assert.deepEqual(await texts(), ['one two', 'another device'], 'the same text from an old page is no third one');
  assert.equal(await save('new', ['one two'], { page: 'a-page', save: 2 }), 200);
  assert.equal(await save('old', ['one two'], { page: 'a-page', save: 1 }), 200);
  assert.deepEqual(await texts(), ['another device', 'new'], 'a save that was overtaken changes nothing');
  assert.equal(await save('', ['']), 409);
  assert.equal(await save('x', [''], { key: 'api/never' }), 409);
  assert.equal(await save('x', [''], { changed: ['picked'] }), 409, 'a pick alone is not kept');
  assert.deepEqual((await view(url)).drafts, {});
  assert.match((await run('next', dir)).stdout, /^note nothing to do/);
});

test('a kept text keeps its files, also one whose marker is saved only after the push', async () => {
  const dir = join(scratch, 'kept-files');
  const url = await push(dir, workstream());
  const upload = async (key: string) => (await fetch(`${url}api/attach?${new URLSearchParams({ brief: '1', key, name: 'shot.png' })}`, {
    method: 'POST', headers: { 'content-type': 'image/png' }, body: new Uint8Array(png(4, 4, 1)),
  })).json();
  const [one, two] = [await upload('api/gate'), await upload('api/plain')];
  await post(url, 'draft', { brief: 1, key: 'api/gate', picked: [], notes: `see ${one.marker}` });
  await push(dir, workstream(nothing));
  await post(url, 'draft', { brief: 1, key: 'api/plain', picked: [], notes: `and ${two.marker}`, changed: ['notes'], base: { notes: [''] } });
  const { kept } = await view(url);
  assert.deepEqual(kept.map((k: any) => k.attachments.map((a: any) => a.marker)), [[one.marker], [two.marker]]);
  for (const { attachments: [{ href }] } of kept) assert.equal((await fetch(new URL(href, url))).status, 200);
});

test('an unsent pick stays when only the lines or the marked lines of its evidence change, and not when the file or the code does', async () => {
  const dir = join(scratch, 'moved-lines');
  const [path, other] = ['a.ts', 'b.ts'].map((name) => join(scratch, name));
  for (const file of [path, other]) writeFileSync(file, 'one\ntwo\nthree\n');
  const asked = (...context: object[]) => workstream({ questions: [question('gate', { context })] });
  const url = await push(dir, asked({ path, lines: '1-2', highlight: '1' }));
  await post(url, 'draft', { brief: 1, key: 'api/gate', picked: ['Yes'], notes: '' });
  const picked = async () => (await view(url)).drafts['api/gate']?.picked;
  await push(dir, asked({ path, lines: '2-3', highlight: '3' }));
  assert.deepEqual(await picked(), ['Yes']);
  assert.equal((await view(url)).contexts['api/gate'][0].rows[0].text, 'two', 'the page shows the new lines');
  await push(dir, asked({ path }));
  assert.deepEqual(await picked(), ['Yes']);
  await push(dir, asked({ path: other }));
  assert.equal(await picked(), undefined);
  await push(dir, asked({ label: 'Code', code: 'x' }));
  await post(url, 'draft', { brief: 5, key: 'api/gate', picked: ['Yes'], notes: '' });
  await push(dir, asked({ label: 'Code', code: 'y' }));
  assert.equal(await picked(), undefined);
});

test('a sent answer opens again when only the lines of its evidence change, and is a past answer', async () => {
  const dir = join(scratch, 'moved-sent');
  const path = join(scratch, 'sent.ts');
  writeFileSync(path, 'one\ntwo\nthree\n');
  const asked = (lines: string) => workstream({ questions: [question('gate', { context: [{ path, lines }] })] });
  const url = await push(dir, asked('1-2'));
  await post(url, 'draft', { brief: 1, key: 'api/gate', picked: ['Yes'], notes: '' });
  await post(url, 'submit', { brief: 1 });
  await push(dir, asked('2-3'));
  assert.deepEqual((await view(url)).sent, {});
  assert.deepEqual((await past(url, 'api')).answers.map((a) => a.answer), [['Yes']]);
});
