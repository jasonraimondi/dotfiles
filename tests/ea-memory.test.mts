import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, statSync, truncateSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { recordPane } from '../agent-pages/ea/launch.mts';
import { readMemory, recordEa } from '../agent-pages/ea/memory.mts';
import { claude, reply, startPages, terminal, until, workstream } from './page-harness.mts';

const cli = join(import.meta.dirname, '..', 'agent-pages', 'ea', 'cli.mts');
const CLAUDE = { AI_AGENT: 'claude-code_2-1-0_agent' };
const cut = (preTokens: number) => ({ type: 'system', subtype: 'compact_boundary', compactMetadata: { trigger: 'auto', preTokens, postTokens: 60_000 } });

/** A home folder with a desk, whose EA is a session of Claude Code that this process stands in for. */
function setUp(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'ea-memory-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const [user, desk] = ['user', 'desk'].map((name) => join(root, name));
  for (const folder of [user, desk]) mkdirSync(folder);
  const before = { ...process.env };
  t.after(() => {
    for (const key of ['HOME', 'AGENT_PAGES_HOME']) {
      if (before[key] === undefined) delete process.env[key];
      else process.env[key] = before[key];
    }
  });
  Object.assign(process.env, { HOME: user, AGENT_PAGES_HOME: join(root, 'home') });
  /** What a push or a reply from a terminal leaves behind. */
  const act = (id: string) => recordPane(desk, { host: 'herdr', id, label: id, raise: [] });
  /** What a wait leaves behind. */
  const take = (pid = process.pid, env: Record<string, string | undefined> = {}) => {
    act('t1');
    recordEa(desk, { ...CLAUDE, CLAUDE_PID: String(pid), HC_TERMINAL_ID: 't1', ...env });
  };
  const read = (id: string | undefined = 't1') => readMemory(desk, id);
  return { root, user, desk, act, take, read, session: claude(user) };
}

test('the memory is the whole context of the last answer in the main conversation, with its output', async (t) => {
  const { read, take, session } = setUp(t);
  take();
  session.is('one');
  session.log('one', reply(1_000), {
    type: 'assistant',
    message: { usage: { input_tokens: 4, cache_creation_input_tokens: 2_000, cache_read_input_tokens: 140_000, output_tokens: 996, iterations: [{ input_tokens: 9 }] } },
  });
  assert.deepEqual(await read(), { tokens: 143_000, cuts: 0 });

  session.log('one',
    { ...reply(9_000), isSidechain: true },
    { ...cut(9_000), isSidechain: true },
    // An error of the API is an answer without a size.
    reply(0),
    { type: 'user', message: { content: 'It says "assistant" and "compact_boundary".', usage: { input_tokens: 5 } } },
    { type: 'assistant', message: {} });
  assert.deepEqual(await read(), { tokens: 143_000, cuts: 0 });
});

test('a cut of the memory counts, and leaves no size until the next answer', async (t) => {
  const { read, take, session } = setUp(t);
  take();
  session.is('one');
  session.log('one', reply(366_000), cut(367_000));
  assert.deepEqual(await read(), { tokens: null, cuts: 1, cutFrom: 367_000 });
  session.log('one', reply(128_000));
  assert.deepEqual(await read(), { tokens: 128_000, cuts: 1, cutFrom: 367_000 });
  session.log('one', cut(370_000), reply(130_000));
  assert.deepEqual(await read(), { tokens: 130_000, cuts: 2, cutFrom: 370_000 });
});

test('a line that Claude Code writes again counts once, and brings back no size from before a cut', async (t) => {
  const { read, take, session } = setUp(t);
  take();
  session.is('one');
  const at = (minute: number) => ({ timestamp: new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString() });
  const [first, second] = [{ ...cut(367_000), uuid: 'a', ...at(2) }, { ...cut(370_000), uuid: 'b', ...at(4) }];
  const [old, next] = [{ ...reply(366_000), uuid: 'c', ...at(1) }, { ...reply(120_000), uuid: 'd', ...at(3) }];
  session.log('one', old, first, old);
  assert.deepEqual(await read(), { tokens: null, cuts: 1, cutFrom: 367_000 });
  session.log('one', next, old, first);
  assert.deepEqual(await read(), { tokens: 120_000, cuts: 1, cutFrom: 367_000 });
  session.log('one', second, first, second, next);
  assert.deepEqual(await read(), { tokens: null, cuts: 2, cutFrom: 370_000 });
  // The clock was set back.
  session.log('one', { ...reply(130_000), uuid: 'e', ...at(0) });
  assert.deepEqual(await read(), { tokens: 130_000, cuts: 2, cutFrom: 370_000 });
});

test('a cut without a size does not show the size of the one before', async (t) => {
  const { read, take, session } = setUp(t);
  take();
  session.is('one');
  session.log('one', cut(367_000), { type: 'system', subtype: 'compact_boundary' }, reply(100_000));
  assert.deepEqual(await read(), { tokens: 100_000, cuts: 2 });
});

test('a log that cannot be read once is read at the next look', async (t) => {
  const { read, take, session } = setUp(t);
  take();
  session.is('one');
  const path = session.log('one', cut(367_000), reply(100_000));
  chmodSync(path, 0);
  assert.equal(await read(), null);
  chmodSync(path, 0o600);
  assert.deepEqual(await read(), { tokens: 100_000, cuts: 1, cutFrom: 367_000 });
});

test('the memory is that of the terminal asked about, which waited last and worked on the desk last', async (t) => {
  const { read, act, take, session } = setUp(t);
  take();
  session.is('one');
  session.log('one', reply(390_000));
  assert.equal((await read())?.tokens, 390_000);
  assert.equal(await read('t2'), null, 'the page tells of another terminal');
  await new Promise((resolve) => setTimeout(resolve, 10));
  act('t2');
  assert.equal(await read(), null, 'another agent worked on the desk since');
  assert.equal(await read('t2'), null, 'the next EA did not wait yet');
  await new Promise((resolve) => setTimeout(resolve, 10));
  take();
  assert.equal((await read())?.tokens, 390_000);

  take(process.pid, { HC_TERMINAL_ID: '' });
  assert.equal(await read(), null, 'an EA in no known terminal');
});

test('a line that is half written counts once it is whole, and a damaged one never', async (t) => {
  const { read, take, session } = setUp(t);
  take();
  session.is('one');
  const path = session.log('one', reply(100_000));
  const line = JSON.stringify(cut(367_000));
  appendFileSync(path, line.slice(0, 40));
  assert.deepEqual(await read(), { tokens: 100_000, cuts: 0 });
  appendFileSync(path, line.slice(40));
  assert.deepEqual(await read(), { tokens: 100_000, cuts: 0 });
  appendFileSync(path, '\n');
  assert.deepEqual(await read(), { tokens: null, cuts: 1, cutFrom: 367_000 });

  // A session that was killed in the middle of a line goes on behind it.
  appendFileSync(path, `{"type":"assistant","message":{"us${JSON.stringify(reply(5))}\n`);
  session.log('one', reply(120_000));
  assert.deepEqual(await read(), { tokens: 120_000, cuts: 1, cutFrom: 367_000 });
});

test('a log is read on from where the last look ended, across lines longer than one read, and from its start when it was replaced', async (t) => {
  const { read, take, session } = setUp(t);
  take();
  session.is('one');
  const path = session.log('one', cut(367_000), { type: 'user', message: 'é'.repeat(1_500_000) }, reply(110_000));
  // Tabs that look at once must not count a cut twice.
  const looks = await Promise.all([read(), read(), read()]);
  assert.deepEqual(looks, Array(3).fill({ tokens: 110_000, cuts: 1, cutFrom: 367_000 }));

  // Spoils what was read, in the same length, so a second read of it would lose the cut.
  const { size } = statSync(path);
  writeFileSync(path, `${' '.repeat(size - 1)}\n`, { flag: 'r+' });
  session.log('one', reply(111_000));
  assert.deepEqual(await read(), { tokens: 111_000, cuts: 1, cutFrom: 367_000 });

  // Cut short in place, and longer than before by the next look.
  truncateSync(path, 0);
  session.log('one', { type: 'user', message: 'x'.repeat(size - 100) }, cut(360_000), ...Array(200).fill(reply(95_000)));
  assert.deepEqual(await read(), { tokens: 95_000, cuts: 1, cutFrom: 360_000 });

  truncateSync(path, 0);
  session.log('one', reply(90_000));
  assert.deepEqual(await read(), { tokens: 90_000, cuts: 0 });

  rmSync(path);
  session.log('one', cut(367_000), ...Array(200).fill(reply(80_000)));
  assert.deepEqual(await read(), { tokens: 80_000, cuts: 1, cutFrom: 367_000 });
});

test('the memory follows the session: a cleared one, one that moved to another folder, and the next EA', async (t) => {
  const { user, read, take, session } = setUp(t);
  take();
  session.is('one');
  const path = session.log('one', cut(367_000), reply(200_000));
  assert.equal((await read())?.tokens, 200_000);

  session.is('two');
  assert.equal(await read(), null, 'a cleared session has no answer yet');
  session.log('two', reply(30_000));
  assert.deepEqual(await read(), { tokens: 30_000, cuts: 0 });

  session.is('one');
  const moved = join(user, '.claude', 'projects', '-other');
  mkdirSync(moved);
  renameSync(path, join(moved, 'one.jsonl'));
  utimesSync(session.log('one', reply(1_000)), 1, 1);
  assert.equal((await read())?.tokens, 200_000);

  take(process.ppid);
  session.is('three', process.ppid);
  session.log('three', reply(25_000));
  assert.deepEqual(await read(), { tokens: 25_000, cuts: 0 });
});

test('an EA that is gone has no memory, also when its process number is in use again', async (t) => {
  const { read, take, session } = setUp(t);
  const { pid } = spawnSync('/usr/bin/true');
  take(pid);
  session.is('one', pid);
  session.log('one', reply(200_000));
  assert.equal(await read(), undefined);

  take();
  session.is('one');
  assert.equal((await read())?.tokens, 200_000);
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2020-01-01') });
  take();
  t.mock.timers.reset();
  assert.equal(await read(), undefined);
});

test('the memory is unknown for a desk without a known session, another agent, and a session without a log', async (t) => {
  const { read, take, session } = setUp(t);
  assert.equal(await read(), null);
  take();
  assert.equal(await read(), null, 'Claude Code does not say which session runs');
  session.log('../one', reply(100_000));
  session.is('../one');
  assert.equal(await read(), null, 'not the name of a session');
  session.is('one');
  assert.equal(await read(), null, 'no log');
  session.log('one', reply(100_000));
  assert.equal((await read())?.tokens, 100_000);

  // They start in a terminal that Claude Code opened, and get its variables.
  for (const env of [{ AI_AGENT: 'pi' }, { ANTIGRAVITY_CONVERSATION_ID: 'x' }, { CODEX_THREAD_ID: 'x' }, { CLAUDE_PID: '' }]) {
    take();
    assert.equal((await read())?.tokens, 100_000);
    take(process.pid, env);
    assert.equal(await read(), null, Object.keys(env)[0]);
  }
});

test('the memory is unknown while nothing can tell that the process is still the same one', async (t) => {
  const { root, read, take, session } = setUp(t);
  take();
  session.is('one');
  session.log('one', reply(100_000));
  const path = process.env.PATH;
  t.after(() => { process.env.PATH = path; });
  writeFileSync(join(root, 'ps'), '#!/bin/sh\nexit 126\n', { mode: 0o755 });
  process.env.PATH = `${root}:${path}`;
  assert.equal(await read(), null);
});

/** A desk whose EA works in the terminal t5, and the wait that any agent can start on it. */
async function openDesk(t: TestContext) {
  // A full EA is asked for a handover after 30 seconds, which ends its wait.
  const pages = await startPages(t, { EA_HANDOVER_TOKENS: '1000000' });
  const tenant = pages.repository('shop');
  const pane = (id: string) => ({ tenant, agentPane: { host: 'herdr', id, label: `Herdr ${id}`, bin: '/x/herdr-app', raise: ['-b', 'x'] } });
  const url = await pages.briefWith('desk', pane('t5'), workstream('a'));
  const session = claude(pages.userHome);
  session.is('one');
  session.log('one', reply(390_000));
  session.is('two', process.ppid);
  session.log('two', reply(25_000));
  const place = (id: string, state = 'working') =>
    writeFileSync(pages.folder(`hc.${id}.json`), JSON.stringify({ state: 'live', ...terminal(id, '/projects/shop', { state }) }));
  place('t5');
  const wait = (id: string, pid: number, ...args: string[]) => {
    const child = spawn(process.execPath, [cli, 'wait', pages.folder('desk'), ...args], {
      env: {
        ...process.env, PATH: `${pages.folder('')}:${process.env.PATH}`, AGENT_PAGES_HOME: pages.folder('home'),
        REX_BLOCK: '', ANTIGRAVITY_CONVERSATION_ID: '', CODEX_THREAD_ID: '', ...CLAUDE, CLAUDE_PID: String(pid), HC_TERMINAL_ID: id,
      },
      stdio: 'ignore',
    });
    t.after(() => child.kill('SIGKILL'));
    return { child, ended: new Promise<number | null>((resolve) => child.once('exit', (code) => resolve(code))) };
  };
  /** What the page gets, once the look that open tabs share is over. */
  const look = async (path = 'ea', init?: RequestInit) => {
    await new Promise((resolve) => setTimeout(resolve, 2_100));
    const { state, memory, terminal: address } = await (await fetch(`${url}api/${path}`, init)).json();
    assert.equal(address, undefined);
    return { state, memory };
  };
  return { pages, pane, url, place, wait, look };
}
const [OLD, NEW] = [{ tokens: 390_000, cuts: 0 }, { tokens: 25_000, cuts: 0 }];

test('a wait says whose memory the page shows, in each state in which an EA is open', async (t) => {
  const { pages, url, wait, look } = await openDesk(t);
  assert.deepEqual(await look(), { state: 'working', memory: null }, 'no wait yet');
  await wait('t5', process.pid, '--timeout', '0').ended;
  assert.deepEqual(await look(), { state: 'working', memory: OLD });
  const start = { method: 'POST', body: '{}', headers: { origin: new URL(url).origin } };
  assert.deepEqual(await look('start', start), { state: 'working', memory: OLD });

  const { child, ended } = wait('t5', process.pid);
  await until(async () => (await look()).state, 'waiting');
  assert.deepEqual(await look(), { state: 'waiting', memory: OLD });
  assert.equal(await wait('t5', process.ppid, '--timeout', '0').ended, 1);
  assert.deepEqual(await look(), { state: 'waiting', memory: OLD }, 'a refused wait takes over nothing');
  child.kill('SIGTERM');
  await ended;

  pages.herdr.unplace('t5');
  assert.deepEqual(await look(), { state: 'none', memory: undefined });
});

test('a new EA never shows the memory of the one before, which still runs', async (t) => {
  const { pages, pane, place, wait, look } = await openDesk(t);
  await wait('t5', process.pid, '--timeout', '0').ended;
  assert.deepEqual(await look(), { state: 'working', memory: OLD });

  place('t5', 'idle');
  place('t6');
  await pages.briefWith('desk', pane('t6'), workstream('a'));
  assert.deepEqual(await look(), { state: 'working', memory: null }, 'it pushed, and did not wait yet');
  await wait('t6', process.ppid, '--timeout', '0', '--replace').ended;
  assert.deepEqual(await look(), { state: 'working', memory: NEW });
});

test('an EA that the page started never shows the memory of the one before', async (t) => {
  const { pages, url, wait, look } = await openDesk(t);
  await wait('t5', process.pid, '--timeout', '0').ended;
  const id = new URL(url).pathname.split('/').at(-2)!;
  writeFileSync(pages.folder(`hc.ea.desk=${id}`), '');
  const own = { labels: { 'ea.desk': id, 'ea.by': 'page' }, foreground: { name: 'claude' } };
  pages.herdr.started({ ...own, status: { state: 'blocked' } });
  assert.deepEqual(await look(), { state: 'stuck', memory: null }, 'it did nothing on the desk yet');
  const { child, ended } = wait('t5', process.pid);
  pages.herdr.started({ ...own, status: { state: 'working' } });
  await until(async () => (await look()).state, 'waiting');
  assert.deepEqual(await look(), { state: 'waiting', memory: null }, 'the one before waits');
  child.kill('SIGTERM');
  await ended;
  await wait('t9', process.ppid, '--timeout', '0').ended;
  assert.deepEqual(await look(), { state: 'working', memory: NEW });
});
