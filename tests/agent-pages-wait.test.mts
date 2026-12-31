import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { parseBrief } from '../agent-pages/ea/brief.mts';
import { writeHandover } from '../agent-pages/ea/handover.mts';
import { liveWaiters } from '../agent-pages/waiter.mts';
import { dirId } from '../agent-pages/store.mts';
import { setUp } from './ea-harness.mts';
import { fakeHerdr, type Pages, startPages, until } from './page-harness.mts';
import { shellQuote } from '../agent-pages/unread.mts';

const cliOf = (page: string) => join(import.meta.dirname, '..', 'agent-pages', page, 'cli.mts');
const LONG = 'x'.repeat(100_000);
const CORE = '/cores/default.sock';
const IN_CORE = { HC_SOCKET: '', HC_SESSION: '', HC_TERMINAL_SOCKET: CORE };

/** A desk and a grill of the user, and how he answers on each without a server. */
function answerable(t: TestContext) {
  const { root, dir: desk } = setUp(t);
  writeFileSync(join(desk, 'briefs', '1.json'), JSON.stringify(parseBrief({ title: 'Shop', asOf: '2026-01-02T03:04:05Z', summary: 'Fine.', workstreams: [{ id: 'api', name: 'API', status: 'on-track', headline: 'Fine.' }] })));
  const grill = join(root, 'grill');
  mkdirSync(join(grill, 'rounds'), { recursive: true });
  mkdirSync(join(desk, 'submissions'));
  const round = (status: string, notes = '') => writeFileSync(join(grill, 'rounds', '1.json'), JSON.stringify({ n: 1, title: 'Names', status, notes, questions: [], settled: [], delivered: false }));
  round('open');
  const bin = join(root, 'bin');
  mkdirSync(bin);
  const herdr = fakeHerdr(bin);
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, HC_TERMINAL_ID: 't5', EA_HANDOVER: '' };
  return {
    bin,
    herdr,
    env,
    desk,
    pages: [
      { page: 'ea', dir: desk, taken: join(desk, 'submissions', '1.delivered'), answer: (notes = '') => writeFileSync(join(desk, 'submissions', '1.json'), JSON.stringify({ brief: 1, submission: { submittedAt: new Date().toISOString(), notes, workstreams: [] } })) },
      { page: 'grill', dir: grill, taken: join(grill, 'rounds', '1.delivered'), answer: (notes = '') => round('submitted', notes) },
    ],
  };
}

function run(t: TestContext, command: string, args: string[], env: NodeJS.ProcessEnv) {
  const child = spawn(command, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => child.kill('SIGKILL'));
  const seen = { out: '', err: '' };
  child.stdout.on('data', (data) => { seen.out += data; });
  child.stderr.on('data', (data) => { seen.err += data; });
  return { child, seen, ended: once(child, 'close').then(([code]) => ({ code: code as number | null, ...seen })) };
}

const waitOn = (t: TestContext, page: string, dir: string, env: NodeJS.ProcessEnv, ...args: string[]) =>
  run(t, process.execPath, [cliOf(page), 'wait', dir, ...args], env);

test('an answer of 100 KB comes whole through a pipe that is read late', async (t) => {
  const { pages, env } = answerable(t);
  for (const { page, dir, answer } of pages) {
    answer(LONG);
    const command = [process.execPath, cliOf(page), 'wait', dir].map(shellQuote).join(' ');
    const { out } = await run(t, '/bin/bash', ['-c', `${command} | { sleep 1; cat; }`], { ...env, HC_TERMINAL_ID: '' }).ended;
    const printed = JSON.parse(out);
    assert.equal(printed.notes ?? printed.roundNotes, LONG, page);
  }
});

test('a pipe that closes early ends the command without an error', async (t) => {
  const { pages: [desk], env } = answerable(t);
  desk.answer(LONG);
  const command = [process.execPath, cliOf('ea'), 'wait', desk.dir].map(shellQuote).join(' ');
  const { out, err } = await run(t, '/bin/bash', ['-c', `${command} | head -c 5; echo " \${PIPESTATUS[0]}"`], { ...env, HC_TERMINAL_ID: '' }).ended;
  assert.deepEqual([out, err], ['{\n  " 0\n', '']);
});

test('a wait whose terminal Herdr no longer has takes no answer, and says so', async (t) => {
  const { pages, env, herdr, bin } = answerable(t);
  for (const { page, dir, taken, answer } of pages) {
    herdr.place('t5', dir);
    const wait = waitOn(t, page, dir, env);
    await until(() => liveWaiters(dir).length, 1);
    if (page === 'ea') herdr.unplace('t5');
    else writeFileSync(join(bin, 'hc.t5.json'), JSON.stringify({ address: 't5', state: 'finished' }));
    answer();
    const { code, out, err } = await wait.ended;
    assert.deepEqual([code, out, existsSync(taken)], [1, '', false], page);
    assert.match(err, /this wait took nothing, because its terminal t5 is gone from Herdr/);
    assert.equal((await waitOn(t, page, dir, { ...env, HC_TERMINAL_ID: '' }).ended).code, 0, 'and the next one takes it');
  }
});

test('a wait takes the answer when its terminal is live, and when Herdr fails, hangs or says nothing clear', async (t) => {
  for (const [what, hc] of Object.entries({
    live: 'echo \'{"address":"t5","state":"live"}\'',
    fails: 'exit 1',
    hangs: 'exec sleep 60',
    unclear: 'echo what',
    'no state': 'echo null',
  })) {
    const { pages, env, bin } = answerable(t);
    writeFileSync(join(bin, 'hc'), `#!/bin/sh\n${hc}\n`, { mode: 0o755 });
    await Promise.all(pages.map(async ({ page, dir, answer }) => {
      answer();
      const asked = Date.now();
      assert.equal((await waitOn(t, page, dir, env).ended).code, 0, `${page}: ${what}`);
      assert.ok(Date.now() - asked < 30_000, `${page}: ${what} for ${Date.now() - asked} ms`);
    }));
  }
});

test('a wait that is stopped while Herdr is asked leaves the answer to the new one', async (t) => {
  const { pages, env, bin } = answerable(t);
  await Promise.all(pages.map(async ({ page, dir, answer, taken }) => {
    const [folder, asked] = [join(bin, page), join(bin, `${page}.asked`)];
    mkdirSync(folder);
    writeFileSync(join(folder, 'hc'), `#!/bin/sh\ntouch '${asked}'\nsleep 2\necho '{"address":"t5","state":"live"}'\n`, { mode: 0o755 });
    const first = waitOn(t, page, dir, { ...env, PATH: `${folder}:${env.PATH}` });
    await until(() => liveWaiters(dir).length, 1);
    answer('Yes.');
    await until(() => existsSync(asked), true);
    // As --replace does, which can take longer to start than Herdr is asked.
    first.child.kill('SIGTERM');
    const { code, out } = await first.ended;
    assert.deepEqual([code, out, existsSync(taken)], [143, '', false], page);
    const second = await waitOn(t, page, dir, { ...env, HC_TERMINAL_ID: '' }, '--timeout', '20').ended;
    assert.equal(second.code, 0);
    assert.match(second.out, /Yes\./);
  }));
});

test('a wait whose terminal is gone takes no change of "Work in parallel" and no star', async (t) => {
  const { pages: [{ dir }], env } = answerable(t);
  const before = new Date(Date.now() - 60_000);
  for (const [name, chosen, told] of [
    ['parallel', { on: true }, { on: true }],
    ['stars', { ids: ['api'] }, { added: ['api'], removed: [] }],
  ] as const) {
    const file = join(dir, `${name}.json`);
    writeFileSync(file, JSON.stringify(chosen));
    // A star is told once it rests.
    utimesSync(file, before, before);
    const { code, out, err } = await waitOn(t, 'ea', dir, env, '--timeout', '20').ended;
    assert.deepEqual([code, out, existsSync(join(dir, `${name}.told.json`))], [1, '', false], name);
    assert.match(err, /this wait took nothing/);
    const next = await waitOn(t, 'ea', dir, { ...env, HC_TERMINAL_ID: '' }, '--timeout', '20').ended;
    assert.deepEqual(JSON.parse(next.out)[name], told, 'and the next one takes it');
  }
});

test('a desk that gets into a handover while Herdr is asked keeps its answer', async (t) => {
  const { pages: [{ dir, answer, taken }], env, bin } = answerable(t);
  const from = { pid: process.pid, at: new Date().toISOString(), terminal: 't1' };
  writeHandover(dir, { h: 1, from, own: true, tokens: 250_000, askedAt: from.at, offeredAt: from.at });
  const offer = join(bin, 'offer.json');
  writeFileSync(offer, readFileSync(join(dir, 'handover.json')));
  writeFileSync(join(dir, 'handover.json'), JSON.stringify({ h: 1, from, own: true, tokens: 250_000, askedAt: from.at }));
  writeFileSync(join(bin, 'hc'), `#!/bin/sh\ncp '${offer}' '${join(dir, 'handover.json')}'\n`, { mode: 0o755 });
  answer();
  const { code, err } = await waitOn(t, 'ea', dir, env).ended;
  assert.deepEqual([code, existsSync(taken)], [1, false]);
  assert.match(err, /being handed to a fresh EA/);
});

const send = (url: string) => fetch(`${url}api/message`, {
  method: 'POST', headers: { origin: new URL(url).origin }, body: JSON.stringify({ key: 'key-0000001', mode: 'auto', text: 'Hello' }),
});
const lookAt = async (url: string) => (await (await fetch(`${url}api/ea`)).json()).state;

/** A desk with a wait in the terminal `t5`, whose own Herdr does not answer, so that only the server can end it. */
async function waitedDesk(t: TestContext) {
  const pages: Pages = await startPages(t, IN_CORE);
  const url = await pages.briefIn(pages.repository('shop'), 'desk', { id: 'api', name: 'API', status: 'on-track', headline: 'Fine.' });
  const dir = pages.folder('desk');
  pages.herdr.place('t5', dir);
  const wait = waitOn(t, 'ea', dir, { ...process.env, ...IN_CORE, AGENT_PAGES_HOME: pages.folder('home'), PATH: `${silentBin(pages)}:${process.env.PATH}`, HC_TERMINAL_ID: 't5' });
  await until(() => lookAt(url), 'waiting');
  return { pages, url, dir, wait };
}

function silentBin(pages: Pages): string {
  const bin = pages.folder('silent');
  mkdirSync(bin);
  for (const name of ['hc', 'herdr-app']) writeFileSync(join(bin, name), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  return bin;
}

test('the page ends a wait whose terminal is gone, and starts an EA for the next message', async (t) => {
  const { pages, url, dir, wait } = await waitedDesk(t);
  pages.herdr.unplace('t5');
  await until(() => lookAt(url), 'none');
  assert.equal((await wait.ended).code, 143);
  assert.equal((await send(url)).status, 200);
  await until(() => pages.herdr.runs().length, 1);
  assert.equal(existsSync(join(dir, 'submissions', '1.delivered')), false);
});

test('the page keeps a wait while Herdr does not answer', async (t) => {
  const { pages, url, wait } = await waitedDesk(t);
  pages.herdr.unplace('t5');
  pages.herdr.down();
  // The tabs share one look for 2 seconds.
  await new Promise((resolve) => setTimeout(resolve, 2_100));
  assert.equal(await lookAt(url), 'waiting');
  assert.equal(wait.child.exitCode, null);
  assert.equal((await send(url)).status, 200);
  assert.equal((await wait.ended).code, 0, 'and it gets the message');
});

/** Runs a process that looks like a wait on a desk, with this record. */
function standIn(t: TestContext, dir: string, record: object) {
  const child = spawn('/bin/sleep', ['60'], { stdio: 'ignore' });
  t.after(() => child.kill('SIGKILL'));
  const folder = join(process.env.AGENT_PAGES_HOME!, 'waiters', dirId(dir));
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, `${child.pid}.json`), JSON.stringify({ startedAt: new Date().toISOString(), ...record }));
  return child;
}

/** Sets the environment of this process, which is that of the server here, until the test ends. */
function become(t: TestContext, env: Record<string, string>) {
  const before = Object.keys(env).map((key) => [key, process.env[key]] as const);
  Object.assign(process.env, env);
  t.after(() => {
    for (const [key, value] of before) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

test('the page ends a wait without a terminal only when its own Herdr core had it', async (t) => {
  const other = '/cores/b.sock';
  for (const [what, server, core, host, state] of [
    ['the same core', {}, CORE, 'herdr', 'none'],
    ['the same core, named by its session', { HC_SESSION: 'b', HC_TERMINAL_SOCKET: other }, other, 'herdr', 'none'],
    ['the same core, named by its socket', { HC_SOCKET: other }, other, 'herdr', 'none'],
    ['another core', {}, other, 'herdr', 'waiting'],
    ['a record of an older version', {}, undefined, 'herdr', 'waiting'],
    ['a server outside Herdr', { HC_TERMINAL_SOCKET: '' }, CORE, 'herdr', 'waiting'],
    ['a server outside Herdr, and an older record', { HC_TERMINAL_SOCKET: '' }, undefined, 'herdr', 'waiting'],
    ['a server that asks another session than that of its terminal', { HC_SESSION: 'b' }, CORE, 'herdr', 'waiting'],
    ['a server that asks another socket than that of its terminal', { HC_SOCKET: other }, CORE, 'herdr', 'waiting'],
    ['a pane of Rex', {}, CORE, 'rex', 'waiting'],
  ] as const) {
    await t.test(what, async (t) => {
      const { make, id, dir, pane } = setUp(t);
      become(t, { ...IN_CORE, ...server });
      const wait = standIn(t, dir, { agentPane: pane('t5', host), core });
      assert.equal((await make().look(id)).state, state);
      // The end of a process is told a moment after the signal.
      await new Promise((resolve) => setTimeout(resolve, 300));
      assert.equal(wait.signalCode, state === 'none' ? 'SIGTERM' : null);
    });
  }
});

test('the page ends the wait of its own core and keeps one with the same address in another', async (t) => {
  const { make, id, dir, pane } = setUp(t);
  become(t, IN_CORE);
  const [own, other] = [CORE, '/cores/b.sock'].map((core) => standIn(t, dir, { agentPane: pane('t5'), core }));
  assert.equal((await make().look(id)).state, 'waiting');
  await until(() => own.signalCode, 'SIGTERM');
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(other.signalCode, null);
});

test('the page ends no process whose start time it cannot check, or that is not the one that waited', async (t) => {
  become(t, IN_CORE);
  for (const [ps, state, startedAt] of [['exit 1', 'waiting', new Date().toISOString()], [null, 'none', '2020-01-01T00:00:00.000Z']] as const) {
    const { make, id, dir, root, pane } = setUp(t);
    const other = standIn(t, dir, { startedAt, agentPane: pane('t5'), core: CORE });
    const path = process.env.PATH;
    if (ps) {
      writeFileSync(join(root, 'ps'), `#!/bin/sh\n${ps}\n`);
      chmodSync(join(root, 'ps'), 0o755);
      process.env.PATH = `${root}:${path}`;
    }
    try {
      assert.equal((await make().look(id)).state, state);
    } finally {
      process.env.PATH = path;
    }
    // The end of a process is told a moment after the signal.
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.deepEqual([other.exitCode, other.signalCode], [null, null]);
  }
});

test('a second wait is told to leave the work to the first, and one that is replaced says that it was stopped', async (t) => {
  const { pages, env } = answerable(t);
  const bare = { ...env, HC_TERMINAL_ID: '' };
  for (const { page, dir, answer } of pages) {
    const [what, again] = page === 'ea' ? ['desk', 'ea-page next'] : ['session', 'grill-page log'];
    const first = waitOn(t, page, dir, bare);
    await until(() => liveWaiters(dir).length, 1);
    assert.match((await waitOn(t, page, dir, bare).ended).err, new RegExp(`leave this ${what} to that session, or pass --replace if it is gone or is your own`));
    const second = waitOn(t, page, dir, bare, '--replace');
    assert.deepEqual(await first.ended, { code: 143, out: '', err: `this wait was stopped. Unless you did that, another session can have this ${what} now. If it was printing an answer, run ${again} '${dir}' to find that again\n` });
    answer();
    assert.equal((await second.ended).code, 0);
  }
});

test('a grill wait says at once that the last round was delivered', async (t) => {
  const { pages: [, { dir, answer }], env } = answerable(t);
  const bare = { ...env, HC_TERMINAL_ID: '' };
  const open = waitOn(t, 'grill', dir, bare);
  await until(() => liveWaiters(dir).length, 1);
  answer();
  assert.deepEqual((({ code, err }) => [code, err])(await open.ended), [0, ''], 'and nothing when it has a round');
  const again = waitOn(t, 'grill', dir, bare);
  await until(() => again.seen.err, `round 1 was already delivered; waiting for a new round. To read its answers again, run grill-page log '${dir}'\n`);
  assert.equal(again.child.exitCode, null);
});
