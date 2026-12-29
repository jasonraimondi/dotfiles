import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test, type TestContext } from 'node:test';
import { Caller, claimHandover, type Handover, readHandover, settle, updateHandover, writeHandover } from '../agent-pages/ea/handover.mts';
import { type Launcher, recordFirstWrite, recordPane } from '../agent-pages/ea/launch.mts';
import { recordEa } from '../agent-pages/ea/memory.mts';
import { dirId } from '../agent-pages/store.mts';
import { liveWaiters } from '../agent-pages/waiter.mts';
import { setUp } from './ea-harness.mts';
import { claude, reply, startPages, until, workstream } from './page-harness.mts';

const CLI = join(import.meta.dirname, '..', 'agent-pages', 'ea', 'cli.mts');
const HANDOVER = join(import.meta.dirname, '..', 'agent-pages', 'ea', 'handover.mts');

test('taking the desk and calling the handover off at the same moment have one outcome, which both sides read', async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'ea-handover-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const ROUNDS = 300;
  for (let i = 0; i < ROUNDS; i += 1) mkdirSync(join(root, String(i)));
  const script = `
    const { settle } = await import(process.argv[1]);
    const [root, outcome] = process.argv.slice(2);
    const hand = { h: 1, from: { pid: 1, at: '2026-01-01T00:00:00Z', terminal: 't1' }, tokens: 250000, askedAt: '2026-01-01T00:00:00Z' };
    process.stdin.on('data', (data) => {
      for (const line of String(data).split('\\n').filter(Boolean)) {
        const [i, at] = line.split(' ').map(Number);
        while (performance.timeOrigin + performance.now() < at) {}
        console.log(settle(root + '/' + i, hand, { outcome }).outcome);
      }
    });
    console.log('ready');`;
  const sides = ['taken', 'called off'].map((outcome) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', script, HANDOVER, root, outcome], { stdio: ['pipe', 'pipe', 'inherit'] });
    t.after(() => child.kill());
    const lines = createInterface(child.stdout)[Symbol.asyncIterator]();
    return { child, next: async () => (await lines.next()).value as string };
  });
  await Promise.all(sides.map((side) => side.next()));
  const seen = { taken: 0, 'called off': 0 };
  for (let i = 0; i < ROUNDS; i += 1) {
    const at = performance.timeOrigin + performance.now() + 3;
    for (const { child } of sides) child.stdin.write(`${i} ${at}\n`);
    const [taker, server] = await Promise.all(sides.map((side) => side.next()));
    assert.equal(taker, server, `round ${i}`);
    assert.equal(JSON.parse(readFileSync(join(root, String(i), 'handover.1.outcome'), 'utf8')).outcome, taker);
    assert.deepEqual(readdirSync(join(root, String(i))), ['handover.1.outcome'], 'and nothing else stays');
    seen[taker as keyof typeof seen] += 1;
  }
  assert.ok(seen.taken > 0 && seen['called off'] > 0, `each side wins sometimes, or nothing raced: ${JSON.stringify(seen)}`);
  for (const { child } of sides) {
    child.stdin.end();
    child.kill();
    if (child.exitCode === null && child.signalCode === null) await once(child, 'exit');
  }
});

const MINUTE = 60_000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const cut = { type: 'system', subtype: 'compact_boundary', compactMetadata: { preTokens: 367_000 } };
const BRIEF = { title: 'Shop', asOf: '2026-01-02T03:04:05Z', summary: 'All is well.', workstreams: [] };
const silent = { code: null, stdout: '', stderr: '' };

type Agent = { pid: number; terminal: string; end(): Promise<void> };

/** A process that stands in for a session of Claude Code in a terminal. */
function agentIn(t: TestContext, terminal: string): Agent {
  const child = spawn('/bin/sleep', ['600'], { stdio: 'ignore' });
  t.after(() => child.kill('SIGKILL'));
  return {
    pid: child.pid!,
    terminal,
    async end() {
      child.kill('SIGKILL');
      if (child.exitCode === null && child.signalCode === null) await once(child, 'exit');
    },
  };
}

const envOf = ({ pid, terminal }: Agent) => ({
  AI_AGENT: 'claude-code_2-1-0_agent', CLAUDE_PID: String(pid), HC_TERMINAL_ID: terminal,
  REX_BLOCK: '', ANTIGRAVITY_CONVERSATION_ID: '', CODEX_THREAD_ID: '',
});

/** Runs `ea-page` as an agent does. */
function eaPage(t: TestContext, agent: Agent, args: string[], env: NodeJS.ProcessEnv = {}) {
  const child = spawn(process.execPath, [CLI, ...args], { env: { ...process.env, ...env, ...envOf(agent) }, stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => child.kill('SIGKILL'));
  let out = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (data) => { out += data; });
  return { child, ended: new Promise<{ code: number | null; out: string }>((resolve) => child.once('close', (code) => resolve({ code, out }))) };
}

/** A desk whose EA works in `t1`, with `tokens` in its memory, and the steps of a handover up to each point. */
function fullEa(t: TestContext, { own = true, tokens = 250_000 } = {}) {
  const set = setUp(t);
  const { dir, id, home, notebook, terminals, pane } = set;
  writeFileSync(join(dir, 'briefs', '1.json'), JSON.stringify(BRIEF));
  const old = agentIn(t, 't1');
  const labels: Record<string, string> = own ? { 'ea.desk': id, 'ea.by': 'page', name: `ea-${id}` } : {};
  terminals.set('t1', { address: 't1', status: { state: 'idle' }, program: 'claude', labels });
  if (own) writeFileSync(join(dir, 'ea.json'), JSON.stringify({ at: ago(MINUTE), terminal: 't1', upAt: ago(MINUTE) }));
  const session = claude(home);
  session.is('old', old.pid);
  session.log('old', reply(tokens));
  const waited = (agent: Agent) => {
    recordPane(dir, pane(agent.terminal));
    recordEa(dir, envOf(agent));
  };
  waited(old);
  const launcher = set.make({ settleMs: 300 });
  const tend = (by: Launcher = launcher) => by.tendHandovers();
  const page = (agent: Agent, ...args: string[]) => eaPage(t, agent, args);
  const wait = (agent: Agent, ...args: string[]) => page(agent, 'wait', dir, ...args);
  const hand = () => readHandover(dir);
  const outcome = (h = 1) => {
    const path = join(dir, `handover.${h}.outcome`);
    return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : undefined;
  };
  const note = join(notebook, 'handoff.md');
  const offer = (by: Launcher = launcher) => {
    writeFileSync(note, 'All that the next EA needs.');
    return by.offer(id, { pid: old.pid, terminal: 't1', note });
  };
  const send = (n: number) => {
    mkdirSync(join(dir, 'submissions'), { recursive: true });
    writeFileSync(join(dir, 'submissions', `${n}.json`), JSON.stringify({ brief: 1, submission: { submittedAt: ago(0), notes: `Note ${n}`, workstreams: [] } }));
  };
  const isClaimed = (n: number) => existsSync(join(dir, 'submissions', `${n}.delivered`));
  /** Goes on until the desk is offered and the old EA watches. */
  const watched = async () => {
    await tend();
    await new Promise((resolve) => setTimeout(resolve, 5));
    await offer();
    const watch = wait(old);
    await until(() => liveWaiters(dir).length, 1);
    return watch;
  };
  /** Goes on until the fresh EA runs and has done nothing yet. */
  const launched = async () => {
    const watch = await watched();
    await tend();
    const to = hand()!.to!;
    Object.assign(terminals.get(to)!, { program: 'claude', status: { state: 'working' } });
    return { watch, fresh: agentIn(t, to) };
  };
  /** Goes on until the fresh EA has the desk and waits. */
  const taken = async () => {
    const { watch, fresh } = await launched();
    const next = wait(fresh);
    await until(() => outcome()?.outcome, 'taken');
    await watch.ended;
    await until(() => liveWaiters(dir).map((w) => w.agentPane?.id), [fresh.terminal]);
    return { watch, fresh, next };
  };
  return { ...set, old, session, waited, launcher, tend, page, wait, hand, outcome, note, offer, send, isClaimed, watched, launched, taken };
}

test('only a known memory of 250,000 tokens or more asks an EA to hand over, and once', async (t) => {
  for (const [what, prepare] of Object.entries<(set: ReturnType<typeof fullEa>) => void>({
    'no session': ({ home, old }) => rmSync(join(home, '.claude', 'sessions', `${old.pid}.json`)),
    'cut, with no new size': ({ session }) => { session.log('old', cut); },
    'cut to a small size': ({ session }) => { session.log('old', cut, reply(249_999)); },
  })) {
    const set = fullEa(t, { tokens: 300_000 });
    prepare(set);
    await set.tend();
    assert.equal(set.hand(), null, what);
  }
  const below = fullEa(t, { tokens: 249_999 });
  await below.tend();
  assert.equal(below.hand(), null, '249,999');

  const { tend, hand, old, outcome } = fullEa(t, { tokens: 250_000 });
  await tend();
  const { h, from, own, tokens, askedAt } = hand()!;
  assert.deepEqual([h, from.pid, from.terminal, own, tokens], [1, old.pid, 't1', true, 250_000]);
  await tend();
  assert.deepEqual([hand()!.h, hand()!.askedAt, outcome()], [1, askedAt, undefined]);
});

test('a memory that was read while another process took the desk asks nobody', async (t) => {
  const during = fullEa(t, { tokens: 300_000 });
  during.session.log('old', ...Array(20).fill({ type: 'user', message: 'x'.repeat(1_000_000) }));
  const next = agentIn(t, 't1');
  const reading = during.tend();
  // The first look at the process is over, and the reading of the log is not.
  for (let i = 0; i < 20; i += 1) await null;
  recordEa(during.dir, envOf(next));
  await reading;
  assert.equal(during.hand(), null, 'while the log was read');

  const after = fullEa(t, { tokens: 300_000 });
  after.herdr.instead = ([command]) => { if (command === 'get') recordEa(after.dir, envOf(next)); return undefined; };
  await after.tend();
  assert.equal(after.hand(), null, 'while Herdr was asked');
});

test('an EA is not asked when the page cannot see its terminal or start another, was asked to close, or handed over within the hour', async (t) => {
  for (const [what, prepare] of Object.entries<(set: ReturnType<typeof fullEa>) => void>({
    'its terminal is not in Herdr': ({ terminals }) => { terminals.clear(); },
    'Herdr is silent': ({ herdr }) => { herdr.instead = () => silent; },
    'the folder is not trusted': ({ trust }) => trust({}),
    'a request to close': ({ dir }) => writeFileSync(join(dir, 'close.json'), JSON.stringify({ at: ago(0), terminal: 't1', quietMs: 1 })),
    'an agreement to close': ({ dir }) => writeFileSync(join(dir, 'close.told.json'), JSON.stringify({ at: ago(MINUTE), terminal: 't1' })),
    'a handover 59 minutes ago': ({ dir }) => writeFileSync(join(dir, 'handover.4.outcome'), JSON.stringify({
      h: 4, outcome: 'taken', at: ago(59 * MINUTE), offered: true, from: { pid: 1, at: ago(90 * MINUTE), terminal: 't0' },
    })),
  })) {
    const set = fullEa(t);
    prepare(set);
    await set.tend();
    assert.equal(set.hand(), null, what);
  }
  const later = fullEa(t);
  writeFileSync(join(later.dir, 'handover.4.outcome'), JSON.stringify({
    h: 4, outcome: 'taken', at: ago(61 * MINUTE), offered: true, from: { pid: 1, at: ago(90 * MINUTE), terminal: 't0' },
  }));
  await later.tend();
  assert.equal(later.hand()?.h, 5);
});

test('a full EA that the page cannot hand over is told as such, and one of unknown or smaller memory is not', async (t) => {
  const { id, dir, launcher, trust, pane } = fullEa(t);
  const news = (tokens: number | null) => launcher.news(id, { tokens, cuts: 0 });
  assert.equal(news(250_000), undefined, 'it can hand over');
  trust({});
  const cannot = news(250_000);
  assert.match(cannot?.state === 'cannot' ? cannot.why : '', /^Claude Code does not trust /);
  assert.deepEqual([news(249_999), news(null), launcher.news(id, null)], [undefined, undefined, undefined]);
  await new Promise((resolve) => setTimeout(resolve, 5));
  recordPane(dir, pane('b1', 'rex'));
  const outside = news(250_000);
  assert.equal(outside?.state === 'cannot' && outside.why, 'it does not run in Herdr, so this page cannot see its helpers.');
});

test('only a wait of the measured process gets the request, once, and after an unread submission', async (t) => {
  const { dir, old, tend, wait, page, send } = fullEa(t);
  const other = agentIn(t, 't1');
  await tend();
  assert.equal(claimHandover(dir, new Caller(other.pid, 't1')), null, 'the next session in the same terminal');
  assert.equal(claimHandover(dir, new Caller(undefined, 't1')), null, 'an agent of another kind');
  assert.match((await page(old, 'next', dir).ended).out, /^do hand this desk over: Your memory is full \(about 250,000 tokens\)/);
  assert.doesNotMatch((await page(other, 'next', dir).ended).out, /hand this desk over/);
  send(1);
  assert.equal(JSON.parse((await wait(old).ended).out).notes, 'Note 1');
  const request = JSON.parse((await wait(old).ended).out);
  assert.equal(request.handover.tokens, 250_000);
  assert.match(request.howToAnswer, /no message of the user.*start no new helper.*nohup.*--no-parent.*cloud task.*ea-page handover '.*' <note>/s);
  assert.equal((await wait(old, '--timeout', '0').ended).code, 2, 'the second wait gets nothing');
  assert.match((await page(old, 'next', dir).ended).out, /^do hand this desk over/, 'next repeats it');
});

test('a request ends when the memory falls, the EA ends or another session takes the desk, but not on an unknown memory', async (t) => {
  const { old, session, tend, hand, outcome, wait, home } = fullEa(t);
  await tend();
  await wait(old).ended;
  session.log('old', cut);
  await tend();
  assert.equal(outcome(), undefined, 'the new size is not known');
  rmSync(join(home, '.claude', 'sessions', `${old.pid}.json`));
  await tend();
  assert.equal(outcome(), undefined, 'the session is not known');
  session.is('old', old.pid);
  session.log('old', reply(60_000));
  await tend();
  assert.deepEqual([outcome().outcome, outcome().why, outcome().offered], ['called off', 'the memory of the EA was cut to about 60,000 tokens first', false]);
  assert.match(JSON.parse((await wait(old).ended).out).howToAnswer, /The desk is still yours, so go on as before/);
  assert.equal((await wait(old, '--timeout', '0').ended).code, 2, 'it is told once');
  session.log('old', reply(251_000));
  await tend();
  assert.equal(hand()!.h, 2, 'it never offered the desk, so it can be asked again');

  const gone = fullEa(t);
  await gone.tend();
  await gone.old.end();
  await gone.tend();
  assert.equal(gone.outcome().outcome, 'called off');
  const other = fullEa(t);
  await other.tend();
  other.waited(agentIn(t, 't7'));
  await other.tend();
  assert.equal(other.outcome().why, 'another session took the desk');
});

test('an offer is refused while something runs, Herdr is silent, or the note does not hold, and nothing starts', async (t) => {
  for (const [what, [prepare, why]] of Object.entries<[(set: ReturnType<typeof fullEa>, body: Record<string, unknown>) => void, RegExp]>({
    'a helper': [({ terminals }) => { terminals.get('t1')!.records = { a1: { state: 'working', title: 'Fix the menu' }, b: { state: 'done' } }; }, /still runs in it: Fix the menu$/],
    'a record in another shape': [({ terminals }) => { terminals.get('t1')!.records = ['x']; }, /still runs in it: something$/],
    'a terminal that it started': [({ terminals }) => {
      terminals.set('t2', { address: 't2', status: null, program: 'sleep', labels: {}, parent: 't1' });
    }, /still run: t2$/],
    'Herdr is silent': [({ herdr }) => { herdr.instead = () => silent; }, /Herdr does not say/],
    'Herdr does not know the terminal': [({ terminals }) => { terminals.clear(); }, /Herdr does not show/],
    'an old note': [({ note }) => utimesSync(note, 1, 1), /older than the request/],
    'no note': [({ note }) => rmSync(note), /not a file/],
    'a folder': [({ notebook }, body) => { body.note = notebook; }, /not a file/],
    'a note elsewhere': [({ root }, body) => { body.note = join(root, 'other.md'); writeFileSync(join(root, 'other.md'), 'x'); }, /not in the notebook/],
    'a link to a note elsewhere': [({ root, note }) => {
      rmSync(note);
      writeFileSync(join(root, 'other.md'), 'x');
      symlinkSync(join(root, 'other.md'), note);
    }, /not in the notebook/],
    'another process': [(_set, body) => { body.pid = process.pid; }, /did not ask this session/],
    'another terminal': [(_set, body) => { body.terminal = 't2'; }, /did not ask this session/],
    'a wait that still runs': [({ waitIn }) => { waitIn('t1'); }, /a wait still runs on the desk: pid \d+ \(t1\)/],
    'another session since': [({ waited }) => waited(agentIn(t, 't7')), /another session took the desk/],
  })) {
    const set = fullEa(t);
    await set.tend();
    await new Promise((resolve) => setTimeout(resolve, 5));
    writeFileSync(set.note, 'x');
    const body: Record<string, unknown> = { pid: set.old.pid, terminal: 't1', note: set.note };
    prepare(set, body);
    await assert.rejects(set.launcher.offer(set.id, body), why, what);
    assert.equal(set.hand()!.offeredAt, undefined, what);
    assert.deepEqual(set.herdr.runs(), [], what);
  }

  const { terminals, tend, offer, hand } = fullEa(t);
  await tend();
  await new Promise((resolve) => setTimeout(resolve, 5));
  terminals.get('t1')!.records = { wait: { state: 'working' } };
  setTimeout(() => { terminals.get('t1')!.records = {}; }, 50);
  await offer();
  assert.ok(hand()!.offeredAt, 'the record of the stopped wait can need a moment to end');
});

test('the fresh EA starts only while the old one watches, and an offer that nobody watches ends', async (t) => {
  const { dir, id, tenant, herdr, old, tend, offer, wait, hand, outcome } = fullEa(t);
  await tend();
  await new Promise((resolve) => setTimeout(resolve, 5));
  await offer();
  await tend();
  await tend();
  assert.deepEqual(herdr.runs(), []);
  const watch = wait(old);
  await until(() => liveWaiters(dir).length, 1);
  await tend();
  const space = herdr.runs()[0].find((arg) => arg.startsWith('herdr.space='))!;
  assert.deepEqual(herdr.runs(), [[
    'run', '--bg', '--json', '--no-parent', '--name', `ea-${id}-1`, '--label', `ea.desk=${id}`, '--label', 'ea.by=page', '--label', 'ea.handover=1',
    '--label', space, '--cwd', tenant, '--', '/bin/zsh', '-lc', 'exec "$0" "$1"', 'claude',
    `/ea The Briefs page started you for the desk '${dir}'. Begin with ea-page next on it.`,
  ]], 'neither the note nor any text of the EA is in the arguments');
  await tend();
  assert.equal(herdr.runs().length, 1);
  assert.equal(hand()!.to, 't100');
  watch.child.kill();

  const slept = fullEa(t);
  await slept.tend();
  await new Promise((resolve) => setTimeout(resolve, 5));
  await slept.offer();
  updateHandover(slept.dir, 1, { offeredAt: ago(9 * MINUTE) });
  await slept.tend();
  assert.equal(slept.outcome(), undefined);
  updateHandover(slept.dir, 1, { offeredAt: ago(11 * MINUTE) });
  await slept.tend();
  assert.equal(slept.outcome().why, 'the EA did not wait for its outcome');
  assert.match((await slept.wait(slept.old).ended).out, /The desk is still yours/);
  assert.deepEqual(slept.herdr.runs(), []);
  assert.equal(outcome(), undefined);
});

/** The files below a folder with what they hold. */
const filesIn = (folder: string) => Object.fromEntries((readdirSync(folder, { recursive: true, withFileTypes: true }))
  .filter((f) => f.isFile()).map((f) => [join(f.parentPath, f.name), readFileSync(join(f.parentPath, f.name), 'utf8')]));

/** A desk on a server, with an EA in `t5` and what the server keeps of its handover. */
async function served(t: TestContext, more: Partial<Handover> = {}) {
  const pages = await startPages(t);
  const tenant = pages.repository('shop');
  const url = await pages.briefIn(tenant, 'desk', workstream('api'));
  const dir = pages.folder('desk');
  const old = agentIn(t, 't5');
  const hand: Handover = { h: 1, from: { pid: old.pid, at: ago(0), terminal: 't5' }, own: true, tokens: 252_000, askedAt: ago(MINUTE), ...more };
  writeHandover(dir, hand);
  const pane = (id: string) => ({ host: 'herdr', id, label: `Herdr ${id}`, bin: '/x/herdr-app', raise: ['-b', 'x'] });
  const api = url.replace(/t\/[^/]+\/ea\/.*/, 'ea/api/');
  const post = async (path: string, body: object, headers: Record<string, string> = {}) => {
    const res = await fetch(api + path, { method: 'POST', headers, body: JSON.stringify({ dir, ...body }) });
    return { status: res.status, text: await res.text() };
  };
  /** Each kind of write that an agent makes on a desk. */
  const writes = (agent: Agent) => [
    ['push', { tenant, brief: { ...BRIEF, workstreams: [workstream('api')] } }],
    ['entry', { kind: 'message', workstream: 'api', text: 'Hello.' }],
    ['entry', { kind: 'progress', workstream: 'api', text: 'Reading' }],
    ['entry', { kind: 'fold', workstream: 'request-1', into: 'api' }],
  ].map(([path, body]) => () => post(path as string, { ...body as object, pid: agent.pid, agentPane: pane(agent.terminal) }));
  return { pages, url, dir, tenant, old, hand, post, writes };
}
const message = (url: string, key: string) => fetch(`${url}api/message`, {
  method: 'POST', headers: { origin: new URL(url).origin }, body: JSON.stringify({ key, mode: 'auto', text: 'Hello.' }),
});

test('during an offer nobody writes on the desk, and nothing of it is stored', async (t) => {
  const { pages, url, dir, old, writes } = await served(t, { offeredAt: ago(1), launchedAt: ago(1), to: 't9' });
  assert.equal((await message(url, 'key-0000001')).status, 200, 'the user can write');
  const stored = () => ({ ...filesIn(dir), panes: readdirSync(pages.folder('home')).includes('panes') });
  const before = stored();
  for (const agent of [old, agentIn(t, 't9'), agentIn(t, 't7')]) {
    for (const write of writes(agent)) {
      const { status, text } = await write();
      assert.equal(status, 409, `${agent.terminal}: ${text}`);
      assert.match(text, /Nothing was stored$/);
    }
  }
  assert.deepEqual(stored(), before);
  assert.deepEqual(pages.herdr.runs(), [], 'and his message starts no second EA');
  const { askAgainIn, ...state } = await (await fetch(`${url}api/ea`)).json();
  assert.ok(askAgainIn > 0);
  assert.deepEqual(state, {
    state: 'handover', text: 'A fresh EA is taking over. What you send is kept for it.', canStart: false,
  });
});

test('a message during the offer starts nothing and goes to the EA that has the desk afterwards', async (t) => {
  const good = fullEa(t);
  const { fresh, watch } = await good.launched();
  good.send(1);
  const state = await good.launcher.start(good.id);
  assert.deepEqual([state.state, state.canStart, good.herdr.runs().length, good.isClaimed(1)], ['handover', false, 1, false]);
  assert.equal(JSON.parse((await good.wait(fresh).ended).out).notes, 'Note 1');
  assert.equal(JSON.parse((await watch.ended).out).handover.outcome, 'taken');

  const bad = fullEa(t);
  const { watch: told, fresh: dead } = await bad.launched();
  bad.send(1);
  bad.terminals.delete(dead.terminal);
  await bad.tend();
  assert.equal(JSON.parse((await told.ended).out).handover.outcome, 'called off');
  assert.equal(bad.isClaimed(1), false);
  assert.equal(JSON.parse((await bad.wait(bad.old).ended).out).notes, 'Note 1');
});

test('the first wait in the terminal of the fresh EA takes the desk without a server, and no other session can', async (t) => {
  const { dir, launched, wait, page, outcome, hand, note, old } = fullEa(t);
  const { fresh, watch } = await launched();
  const third = agentIn(t, 't7');
  assert.match((await page(fresh, 'next', dir).ended).out, new RegExp(`^do take this desk over: read ${note}, then run ea-page wait [^\n]*\n$`));
  assert.match((await page(third, 'next', dir).ended).out, /^note this desk is being handed to a fresh EA[^\n]*\n$/);
  assert.match((await page(old, 'next', dir).ended).out, /^wait for the outcome of your handover[^\n]*\n$/);
  for (const args of [[], ['--replace']]) {
    const { code, out } = await wait(third, ...args).ended;
    assert.deepEqual([code, outcome()], [1, undefined], out);
    assert.match(out, /being handed to a fresh EA/);
  }
  assert.equal(liveWaiters(dir).length, 1, 'the old EA still watches');

  // The server did not hear yet which terminal it is.
  const { to, ...unknown } = hand()!;
  writeHandover(dir, unknown);
  const next = wait(fresh);
  await new Promise((resolve) => setTimeout(resolve, 600));
  assert.equal(outcome(), undefined);
  updateHandover(dir, 1, { to });
  await until(() => outcome()?.outcome, 'taken');
  const { code, out } = await watch.ended;
  assert.equal(code, 0);
  assert.match(JSON.parse(out).howToAnswer, /you are out of it/);
  await until(() => liveWaiters(dir).map((w) => w.agentPane?.id), [fresh.terminal]);
  assert.equal(next.child.exitCode, null);
  assert.match((await page(fresh, 'next', dir).ended).out, new RegExp(`^do reply on the desk that you took it over, .*: ${note}\n`));
  assert.match((await page(old, 'next', dir).ended).out, /^note you handed this desk to a fresh EA[^\n]*\n$/);
});

test('an old wait that hangs is stopped by the fresh EA, which needs no --replace', async (t) => {
  const { dir, launched, wait } = fullEa(t);
  const { fresh, watch } = await launched();
  watch.child.kill('SIGSTOP');
  wait(fresh);
  await until(() => liveWaiters(dir).map((w) => w.agentPane?.id), [fresh.terminal]);
  assert.notEqual(watch.child.signalCode ?? watch.child.exitCode, null);
});

test('the watch of the old EA claims no submission, prints the outcome, and prints it again after it was cut off', async (t) => {
  const { launched, wait, old, send, isClaimed, outcome, dir } = fullEa(t);
  const { fresh, watch } = await launched();
  send(1);
  await new Promise((resolve) => setTimeout(resolve, 600));
  assert.equal(isClaimed(1), false);
  watch.child.kill();
  assert.equal((await watch.ended).code, 143);
  const again = wait(old);
  await until(() => liveWaiters(dir).length, 1);
  assert.equal(JSON.parse((await wait(fresh).ended).out).notes, 'Note 1');
  assert.equal(outcome().outcome, 'taken');
  send(2);
  for (const run of [again, wait(old), wait(old, '--replace')]) {
    assert.equal(JSON.parse((await run.ended).out).handover.outcome, 'taken');
  }
  assert.equal(isClaimed(2), false);
});

test('a wait that began before the offer claims nothing during it', async (t) => {
  const { tend, old, wait, dir, send, isClaimed, hand } = fullEa(t);
  await tend();
  await wait(old).ended;
  const late = wait(old);
  await until(() => liveWaiters(dir).length, 1);
  writeHandover(dir, { ...hand()!, offeredAt: ago(0) });
  send(1);
  await new Promise((resolve) => setTimeout(resolve, 600));
  assert.equal(isClaimed(1), false);
  late.child.kill();
});

const refuseRun = ([command]: string[]) =>
  command === 'run' ? { code: 1, stdout: '', stderr: '{"error":{"kind":"spawn_failed","message":"no room"}}' } : undefined;

test('a fresh EA that is refused, dies or is too slow leaves the desk with the old one, which is not asked again', async (t) => {
  for (const [what, why] of [['refused', 'the fresh EA could not start: Herdr refused: no room'], ['dead', 'the fresh EA ended before it took the desk'], ['slow', 'the fresh EA did not take the desk within 10 minutes']]) {
    const set = fullEa(t);
    const { dir, old, terminals, herdr, tend, outcome, hand, wait, id, launcher } = set;
    let watch;
    let fresh: Agent | undefined;
    if (what === 'refused') {
      watch = await set.watched();
      herdr.instead = refuseRun;
      await tend();
      herdr.instead = () => undefined;
    } else {
      ({ watch, fresh } = await set.launched());
      if (what === 'dead') terminals.delete(fresh.terminal);
      else updateHandover(dir, 1, { launchedAt: ago(9 * MINUTE) });
      await tend();
      if (what === 'slow') {
        assert.equal(outcome(), undefined, 'after 9 minutes');
        updateHandover(dir, 1, { launchedAt: ago(11 * MINUTE) });
        await tend();
      }
    }
    assert.deepEqual([outcome().outcome, outcome().why, outcome().lost], ['called off', why, undefined], what);
    assert.deepEqual([...terminals.keys()], ['t1'], `${what}: the fresh terminal ended`);
    const told = JSON.parse((await watch.ended).out);
    assert.match(told.howToAnswer, /The desk is still yours, .* You are not asked again/, what);
    const runs = herdr.runs().length;
    await tend();
    await tend();
    assert.deepEqual([hand()!.h, herdr.runs().length], [1, runs], `${what}: no loop`);
    const next = wait(old);
    await until(() => liveWaiters(dir).length, 1);
    assert.equal((await launcher.look(id)).state, 'waiting', what);
    next.child.kill();
  }
});

test('a fresh EA that came too late and does not end is kept off the desk until it is gone', async (t) => {
  const { dir, launched, herdr, terminals, tend, hand, wait, page, outcome } = fullEa(t);
  const { fresh } = await launched();
  herdr.instead = ([command]) => (command === 'kill' ? silent : undefined);
  updateHandover(dir, 1, { launchedAt: ago(11 * MINUTE) });
  await tend();
  assert.equal(outcome().outcome, 'called off');
  assert.ok(terminals.has(fresh.terminal));
  const { code, out } = await wait(fresh, '--timeout', '5').ended;
  assert.equal(code, 0);
  assert.match(JSON.parse(out).howToAnswer, /the desk is not yours/);
  assert.match((await page(fresh, 'next', dir).ended).out, /^note the handover to you was called off[^\n]*\n$/);
  herdr.instead = () => undefined;
  await tend();
  assert.equal(terminals.has(fresh.terminal), false);
  assert.ok(hand()!.stoppedAt);
});

/** Makes this process unable to tell when the process `pid` started. */
function withoutStart(t: TestContext, root: string, pid: number) {
  const path = process.env.PATH;
  t.after(() => { process.env.PATH = path; });
  mkdirSync(join(root, 'no-ps'));
  writeFileSync(join(root, 'no-ps', 'ps'), `#!/bin/sh\ncase "$*" in *" ${pid}") exit 126;; esac\nexec /bin/ps "$@"\n`, { mode: 0o755 });
  process.env.PATH = `${join(root, 'no-ps')}:${path}`;
  return () => { process.env.PATH = path; };
}

test('while the old EA is dead or unclear, its desk is not given back to it', async (t) => {
  for (const what of ['refused', 'dead', 'slow']) {
    const set = fullEa(t);
    if (what === 'refused') await set.watched();
    else {
      const { fresh } = await set.launched();
      if (what === 'dead') set.terminals.delete(fresh.terminal);
      else updateHandover(set.dir, 1, { launchedAt: ago(11 * MINUTE) });
    }
    set.herdr.instead = refuseRun;
    const runs = set.herdr.runs().length;
    const undo = withoutStart(t, set.root, set.old.pid);
    await set.tend();
    undo();
    assert.deepEqual([set.outcome(), set.herdr.runs().length], [undefined, runs], `${what}, and the old one unclear`);
  }

  const { dir, id, old, launched, tend, outcome, launcher } = fullEa(t);
  const { watch, fresh } = await launched();
  updateHandover(dir, 1, { launchedAt: ago(11 * MINUTE) });
  await old.end();
  await tend();
  assert.equal(outcome(), undefined, 'also while its wait outlives it');
  watch.child.kill();
  await watch.ended;
  await tend();
  assert.equal(outcome(), undefined, 'the fresh EA can still take it');
  assert.match((await launcher.look(id)).text, new RegExp(`It has not begun yet, so look at it in Herdr on your Mac \\(${fresh.terminal}\\)`));
});

test('when both EAs are gone, one more starts, which gets the note', async (t) => {
  for (const when of ['before the start', 'after it']) {
    const { dir, id, old, watched, launched, tend, outcome, terminals, herdr, page, note } = fullEa(t);
    const { watch, fresh } = when === 'after it' ? await launched() : { watch: await watched(), fresh: undefined };
    if (fresh) terminals.delete(fresh.terminal);
    terminals.delete('t1');
    await old.end();
    watch.child.kill();
    await watch.ended;
    const runs = herdr.runs().length;
    await tend();
    assert.deepEqual([outcome().outcome, outcome().lost], ['called off', true], when);
    assert.deepEqual(herdr.runs().slice(runs).map((args) => args[5]), [`ea-${id}`], when);
    await tend();
    await tend();
    assert.equal(herdr.runs().length, runs + 1, when);
    const [last] = [...terminals.keys()].slice(-1);
    assert.match((await page(agentIn(t, last), 'next', dir).ended).out, new RegExp(`^do reply on the desk .*: ${note}\n`), when);
  }
});

test('an old EA that stopped watching gets the desk back when the fresh one is gone and the time is over', async (t) => {
  const { dir, launched, tend, outcome, terminals } = fullEa(t);
  const { watch, fresh } = await launched();
  watch.child.kill();
  await watch.ended;
  updateHandover(dir, 1, { launchedAt: ago(11 * MINUTE) });
  await tend();
  assert.equal(outcome(), undefined, 'the fresh one can still take it');
  terminals.delete(fresh.terminal);
  await tend();
  assert.equal(outcome().outcome, 'called off');
});

test('a server that is cut off around the start makes one fresh terminal', async (t) => {
  const inHandover = ({ terminals }: ReturnType<typeof fullEa>) => [...terminals.values()].filter((f) => f.labels['ea.handover'] === '1').map((f) => f.address);

  const before = fullEa(t);
  await before.watched();
  updateHandover(before.dir, 1, { launchedAt: ago(1) });
  await before.tend(before.make());
  assert.deepEqual([inHandover(before), before.hand()!.to], [['t100'], 't100'], 'before Herdr was asked');

  const after = fullEa(t);
  await after.watched();
  let reached = () => {};
  const isRunning = new Promise<void>((resolve) => { reached = resolve; });
  after.herdr.afterRun = () => { reached(); return new Promise(() => {}); };
  void after.tend();
  await isRunning;
  assert.equal(after.hand()!.to, undefined);
  await after.tend(after.make());
  assert.deepEqual([inHandover(after), after.hand()!.to, after.herdr.runs().length], [['t100'], 't100', 1], 'after Herdr made it');

  const late = fullEa(t);
  await late.watched();
  const noAnswer = late.make({ exec: async (bin, args) => {
    const answer = await late.exec(bin, args);
    return args[0] === 'run' ? silent : answer;
  } });
  await late.tend(noAnswer);
  assert.deepEqual([late.hand()!.to, late.outcome()], [undefined, undefined]);
  await late.tend(noAnswer);
  assert.deepEqual([inHandover(late), late.hand()!.to, late.herdr.runs().length], [['t100'], 't100', 1], 'without an answer');

  const unseen = fullEa(t);
  await unseen.watched();
  unseen.herdr.instead = ([command]) => (command === 'ls' ? silent : undefined);
  await unseen.tend();
  assert.deepEqual(unseen.herdr.runs(), [], 'nothing starts while Herdr does not say what is there');
});

test('a fresh EA that dies before it spoke gets one replacement, which sees the note, while the old terminal lives', async (t) => {
  const { dir, id, taken, terminals, herdr, tend, page, note, launcher, waited, hand } = fullEa(t);
  const { fresh, next } = await taken();
  next.child.kill();
  await next.ended;
  await fresh.end();
  terminals.delete(fresh.terminal);
  await tend();
  assert.deepEqual(herdr.runs().map((args) => args[5]), [`ea-${id}-1`, `ea-${id}-1`]);
  assert.deepEqual([...terminals.keys()], ['t1', 't101']);
  const replacement = agentIn(t, 't101');
  assert.match((await page(replacement, 'next', dir).ended).out, new RegExp(`^do reply on the desk .*: ${note}\n`));
  await tend();
  assert.ok(terminals.has('t1'), 'the old terminal waits for the replacement');

  terminals.delete('t101');
  await tend();
  await tend();
  assert.equal(herdr.runs().length, 2, 'one replacement');
  assert.equal((await launcher.look(id)).canStart, true);
  await launcher.start(id);
  assert.equal(herdr.runs().length, 3, 'the next message starts another');

  const last = agentIn(t, 't102');
  waited(last);
  recordFirstWrite(dir, 't102');
  assert.ok(hand()!.saidAt);
  await tend();
  assert.equal(terminals.has('t1'), false);
});

test('the old terminal ends once the fresh EA has waited and written, and stays while something holds it', async (t) => {
  const { dir, taken, terminals, tend, hand, launcher, id } = fullEa(t);
  const { fresh } = await taken();
  await tend();
  assert.ok(terminals.has('t1'), 'it has waited, and written nothing');
  recordFirstWrite(dir, 't7');
  assert.equal(hand()!.saidAt, undefined, 'a write from elsewhere');
  recordFirstWrite(dir, fresh.terminal);
  await tend();
  assert.deepEqual([...terminals.keys()], [fresh.terminal]);
  assert.ok(hand()!.endedAt);
  assert.equal(launcher.news(id, null)?.state, 'taken');
  assert.equal((await launcher.look(id)).terminal, fresh.terminal);

  for (const [what, prepare] of Object.entries<(set: ReturnType<typeof fullEa>) => void>({
    'a record': ({ terminals }) => { terminals.get('t1')!.records = { a: { state: 'working' } }; },
    'a child': ({ terminals }) => { terminals.set('t2', { address: 't2', status: null, program: 'sleep', labels: {}, parent: 't1' }); },
    'a turn': ({ terminals }) => { terminals.get('t1')!.status = { state: 'working' }; },
    'a prompt': ({ terminals }) => { terminals.get('t1')!.status = { state: 'blocked' }; },
    'a silent Herdr': ({ herdr }) => { herdr.instead = () => silent; },
  })) {
    const set = fullEa(t);
    const { fresh: next } = await set.taken();
    recordFirstWrite(set.dir, next.terminal);
    prepare(set);
    await set.tend();
    assert.ok(set.terminals.has('t1'), what);
  }

  const foreign = fullEa(t, { own: false });
  const { fresh: next } = await foreign.taken();
  recordFirstWrite(foreign.dir, next.terminal);
  await foreign.tend();
  assert.ok(foreign.terminals.has('t1'), 'the page did not start it');
  const news = foreign.launcher.news(foreign.id, null);
  assert.equal(news?.state === 'taken' && news.close, 't1');
  foreign.terminals.delete('t1');
  await foreign.tend();
  const after = foreign.launcher.news(foreign.id, null);
  assert.equal(after?.state === 'taken' && after.close, undefined);
});

test('the desk goes from hand to hand: the next handover has its own names, and an EA that is out counts no more', async (t) => {
  const { dir, id, taken, terminals, herdr, session, launcher, tend, hand, make, old, outcome } = fullEa(t, { own: false });
  const { fresh, next } = await taken();
  recordFirstWrite(dir, fresh.terminal);
  session.is('fresh', fresh.pid);
  session.log('fresh', reply(260_000));
  await tend();
  assert.equal(hand()!.h, 1, 'it rests for an hour');
  const earlier = new Date(Date.now() - 62 * MINUTE);
  utimesSync(join(process.env.AGENT_PAGES_HOME!, 'panes', id, 'herdr%3At1.json'), earlier, earlier);
  writeFileSync(join(dir, 'handover.1.outcome'), JSON.stringify({ ...outcome(1), at: ago(61 * MINUTE) }));
  await tend();
  assert.deepEqual([hand()!.h, hand()!.from.pid, hand()!.own], [2, fresh.pid, true]);
  updateHandover(dir, 2, { offeredAt: ago(1), note: join(dir, 'note.md'), launchedAt: ago(1), to: 't200' });
  settle(dir, hand()!, { outcome: 'taken' });
  next.child.kill();
  await next.ended;
  terminals.delete(fresh.terminal);
  // The first EA still has its tab open. It must neither count as the EA nor act.
  assert.ok(terminals.has('t1'));
  assert.equal((await make().start(id)).state, 'starting');
  assert.equal(herdr.runs().at(-1)![5], `ea-${id}-2`);
  assert.equal(new Caller(old.pid, 't1').is(outcome(1).from), true);
  assert.equal((await launcher.look(id)).state, 'starting');
});

test('after a handover the old process writes nothing more, and the next session in its tab may', async (t) => {
  const { dir, old, hand, writes } = await served(t, { offeredAt: ago(1), launchedAt: ago(1), to: 't9' });
  settle(dir, hand, { outcome: 'taken' });
  for (const write of writes(old)) {
    const { status, text } = await write();
    assert.equal(status, 409);
    assert.match(text, /^you handed this desk to a fresh EA/);
  }
  const next = agentIn(t, 't5');
  assert.deepEqual((await Promise.all(writes(next).slice(0, 3).map((write) => write()))).map(({ status }) => status), [200, 200, 200]);
});

test('ea-page handover stops the wait of its EA and offers the desk, which only this machine can do', async (t) => {
  const { pages, dir, old, post } = await served(t);
  const env = { AGENT_PAGES_HOME: pages.folder('home'), PATH: `${pages.folder('')}:${process.env.PATH}` };
  const cli = (...args: string[]) => eaPage(t, old, args, env);
  const { herdr } = pages;
  herdr.place('t5', dir);
  recordInHome(pages.folder('home'), dir, old);
  const note = join(pages.notebook, 'handoff.md');
  writeFileSync(note, 'All that the next EA needs.');
  const offer = { pid: old.pid, terminal: 't5', note };
  assert.equal((await post('handover', offer, { 'x-forwarded-for': '10.0.0.1' })).status, 403);
  assert.equal(readHandover(dir)!.offeredAt, undefined);

  assert.equal(JSON.parse((await cli('wait', dir).ended).out).handover.tokens, 252_000);
  const waiting = cli('wait', dir);
  const waiters = join(pages.folder('home'), 'waiters', dirId(dir));
  await until(() => readdirSync(waiters).length, 1);
  const refused = await cli('handover', dir, join(pages.notebook, 'none.md')).ended;
  assert.equal(refused.code, 1);
  assert.match(refused.out, /the desk is still yours: the note is not a file. Run ea-page wait '.*' in the background again/);
  assert.equal((await waiting.ended).code, 143);

  const done = await cli('handover', dir, note).ended;
  assert.equal(done.code, 0, done.out);
  assert.match(done.out, /^The desk is offered. Now run ea-page wait/);
  assert.equal(readHandover(dir)!.note, note);
  assert.equal((await cli('handover', dir, note).ended).code, 0, 'the answer can have been lost');
  const other = await eaPage(t, agentIn(t, 't7'), ['handover', dir, note], env).ended;
  assert.match(other.out, /did not ask this session/);
});

/** What a wait of `agent` leaves in the home folder of a server. */
function recordInHome(home: string, dir: string, agent: Agent) {
  mkdirSync(join(home, 'eas'), { recursive: true });
  writeFileSync(join(home, 'eas', `${dirId(dir)}.json`), JSON.stringify({ at: ago(0), pid: agent.pid, terminal: agent.terminal }));
}
