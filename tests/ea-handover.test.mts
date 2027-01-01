import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { after, test, type TestContext } from 'node:test';
import { Caller, claimHandover, claimInPlace, type Handover, isMarked, placeOf, readHandover, setMark, settle, updateHandover, writeHandover } from '../agent-pages/ea/handover.mts';
import { type Launcher, recordFirstWrite, recordPane } from '../agent-pages/ea/launch.mts';
import { eaOf, recordEa } from '../agent-pages/ea/memory.mts';
import { setParallel } from '../agent-pages/ea/parallel.mts';
import { ticketFolder } from '../agent-pages/local-tickets.mts';
import { dirId } from '../agent-pages/store.mts';
import { tenantKey } from '../agent-pages/tenant.mts';
import { liveWaiters } from '../agent-pages/waiter.mts';
import { setUp } from './ea-harness.mts';
import { claude, fakeHerdr, reply, startPages, until, workstream } from './page-harness.mts';

const CLI = join(import.meta.dirname, '..', 'agent-pages', 'ea', 'cli.mts');
const HANDOVER = join(import.meta.dirname, '..', 'agent-pages', 'ea', 'handover.mts');

const herdrBin = mkdtempSync(join(tmpdir(), 'ea-handover-bin-'));
after(() => rmSync(herdrBin, { recursive: true, force: true }));
// The terminals of these tests are in the memory of `setUp`, so a command gets no answer about them.
fakeHerdr(herdrBin).down();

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
        console.log(settle(root + '/' + i, hand, { outcome, ...(outcome === 'taken' && { to: hand.from }) }).outcome);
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

/** An agent whose process says nothing, so that only its terminal counts. */
const nobody = new Caller(undefined);

type Agent = { pid: number; terminal: string; start?: string; end(): Promise<void> };

/** A process that stands in for a session of Claude Code in a terminal. `handover` names the desk and the handover for which the page started it. */
function agentIn(t: TestContext, terminal: string, handover?: string): Agent {
  const child = spawn('/bin/sleep', ['600'], { stdio: 'ignore' });
  t.after(() => child.kill('SIGKILL'));
  return {
    pid: child.pid!,
    terminal,
    ...(handover && { start: `${handover}:${child.pid}` }),
    async end() {
      child.kill('SIGKILL');
      if (child.exitCode === null && child.signalCode === null) await once(child, 'exit');
    },
  };
}

const envOf = ({ pid, terminal, start = '' }: Agent) => ({
  AI_AGENT: 'claude-code_2-1-0_agent', CLAUDE_PID: String(pid), HC_TERMINAL_ID: terminal, EA_HANDOVER: start,
  REX_BLOCK: '', ANTIGRAVITY_CONVERSATION_ID: '', CODEX_THREAD_ID: '',
});

/** Runs `ea-page` as an agent does. */
function eaPage(t: TestContext, agent: Agent, args: string[], env: NodeJS.ProcessEnv = {}) {
  const child = spawn(process.execPath, [CLI, ...args], { env: { ...process.env, PATH: `${herdrBin}:${process.env.PATH}`, ...env, ...envOf(agent) }, stdio: ['ignore', 'pipe', 'pipe'] });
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
    return { watch, fresh: agentIn(t, to, `${id}-1`) };
  };
  /** Goes on until the fresh EA has the desk and waits. */
  const taken = async () => {
    const { watch, fresh } = await launched();
    const next = wait(fresh);
    await until(() => outcome()?.outcome, 'taken');
    await watch.ended;
    await until(() => eaOf(dir)?.pid, fresh.pid);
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
      h: 4, outcome: 'taken', at: ago(59 * MINUTE), offered: true, from: { pid: 1, at: ago(90 * MINUTE), terminal: 't0' }, to: { pid: 1, at: ago(59 * MINUTE), terminal: 't2' },
    })),
  })) {
    const set = fullEa(t);
    prepare(set);
    await set.tend();
    assert.equal(set.hand(), null, what);
  }
  const later = fullEa(t);
  writeFileSync(join(later.dir, 'handover.4.outcome'), JSON.stringify({
    h: 4, outcome: 'taken', at: ago(61 * MINUTE), offered: true, from: { pid: 1, at: ago(90 * MINUTE), terminal: 't0' }, to: { pid: 1, at: ago(59 * MINUTE), terminal: 't2' },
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
  assert.equal(outside?.state === 'cannot' && outside.why, 'it does not run in Herdr. When it suits you, close it there and start a new one here.');
});

test('only a wait of the measured process gets the request, once, and after an unread submission', async (t) => {
  const { dir, old, tend, wait, page, send } = fullEa(t);
  const other = agentIn(t, 't1');
  await tend();
  assert.equal(claimHandover(dir, new Caller(other.pid)), null, 'the next session in the same terminal');
  assert.equal(claimHandover(dir, new Caller(undefined)), null, 'an agent of another kind');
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
    '--label', space, '--cwd', tenant, '--', '/bin/zsh', '-lc', 'EA_HANDOVER="$2:$$" exec "$0" "$1"', 'claude',
    `/ea The Briefs page started you for the desk '${dir}'. Begin with ea-page next on it.`, `${id}-1`,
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
  assert.equal(slept.outcome().why, 'your EA stopped before it was done');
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
    ['ticket', { number: 'MAC-1', state: 'Done' }],
  ].map(([path, body]) => () => post(path as string, { ...body as object, pid: agent.pid, start: agent.start, agentPane: pane(agent.terminal) }));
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
  const { to: _to, ...unknown } = hand()!;
  writeHandover(dir, unknown);
  const next = wait(fresh);
  await until(() => outcome()?.outcome, 'taken');
  const { code, out } = await watch.ended;
  assert.equal(code, 0);
  assert.match(JSON.parse(out).howToAnswer, /you are out of it/);
  await until(() => liveWaiters(dir).map((w) => w.agentPane?.id), [fresh.terminal]);
  assert.equal(next.child.exitCode, null);
  assert.match((await page(fresh, 'next', dir).ended).out, new RegExp(`^do reply on the desk that you took it over, .*: ${note}\n`));
  assert.match((await page(old, 'next', dir).ended).out, /^note you handed this desk to a fresh EA[^\n]*\n$/);
});

test('an EA that is to hand over is not asked to work in parallel, and the fresh EA is', async (t) => {
  const { dir, old, tend, wait, page, launched } = fullEa(t);
  await tend();
  assert.ok(JSON.parse((await wait(old).ended).out).handover);
  writeFileSync(join(dir, 'briefs', '1.json'), JSON.stringify({
    ...BRIEF, workstreams: [workstream('api', { tasks: [{ id: 'build', text: 'Build it', state: 'todo', needs: [], waitsOn: '', url: '' }], actions: [], questions: [], concerns: [] })],
  }));
  setParallel(dir, true);
  assert.equal((await wait(old, '--timeout', '0').ended).code, 2);
  assert.doesNotMatch((await page(old, 'next', dir).ended).out, /side by side|in parallel/);
  const { fresh } = await launched();
  const first = JSON.parse((await wait(fresh, '--timeout', '20').ended).out);
  assert.deepEqual(first.parallel, { on: true });
  assert.match((await page(fresh, 'next', dir).ended).out, /side by side/);
});

test('an EA that is to hand over hears of no star, and the fresh EA does', async (t) => {
  const { dir, old, tend, wait, page, launched } = fullEa(t);
  await tend();
  assert.ok(JSON.parse((await wait(old).ended).out).handover);
  writeFileSync(join(dir, 'briefs', '1.json'), JSON.stringify({
    ...BRIEF, workstreams: [workstream('api', { tasks: [], actions: [], questions: [], concerns: [] })],
  }));
  writeFileSync(join(dir, 'stars.json'), JSON.stringify({ ids: ['api'] }));
  utimesSync(join(dir, 'stars.json'), new Date(), new Date(Date.now() - MINUTE));
  assert.equal((await wait(old, '--timeout', '0').ended).code, 2);
  assert.doesNotMatch((await page(old, 'next', dir).ended).out, /starred/);
  const { fresh } = await launched();
  const first = JSON.parse((await wait(fresh, '--timeout', '20').ended).out);
  assert.deepEqual(first.stars, { added: ['api'], removed: [] });
  assert.match((await page(fresh, 'next', dir).ended).out, /he starred api/);
});

test('an EA that is to hand over hears of no ticket that he closed, and the fresh EA does', async (t) => {
  const { dir, id, old, tend, wait, tenant, launched } = fullEa(t);
  writeFileSync(join(process.env.AGENT_PAGES_HOME!, 'desks.json'), JSON.stringify({ [id]: { dir, tenant } }));
  await tend();
  assert.ok(JSON.parse((await wait(old).ended).out).handover);
  writeFileSync(join(dir, 'briefs', '1.json'), JSON.stringify({
    ...BRIEF, workstreams: [workstream('api', { tasks: [], actions: [], questions: [], concerns: [], tickets: ['MAC-1'] })],
  }));
  const folder = ticketFolder(tenantKey(tenant));
  mkdirSync(folder, { recursive: true });
  const at = (minutes: number) => new Date(Date.now() - minutes * MINUTE).toISOString();
  writeFileSync(join(folder, 'MAC-1.json'), JSON.stringify({ title: 'Ferns', state: 'Done', history: [{ at: at(9), state: 'Todo' }, { at: at(2), state: 'Done', text: 'The user closed it on the page', was: 'Todo' }] }));
  assert.equal((await wait(old, '--timeout', '1').ended).code, 2);
  const { fresh } = await launched();
  const { tickets } = JSON.parse((await wait(fresh, '--timeout', '20').ended).out);
  assert.deepEqual(tickets, [{ number: 'MAC-1', state: 'Done', file: join(folder, 'MAC-1.json') }]);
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
  for (const [what, why] of [['refused', 'the fresh EA could not start: Herdr refused: no room'], ['dead', 'the fresh EA closed before it was ready'], ['slow', 'the fresh EA was not ready within 10 minutes']]) {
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
  const { dir, launched, herdr, terminals, tend, wait, page, outcome } = fullEa(t);
  const { fresh } = await launched();
  herdr.instead = ([command]) => (command === 'kill' ? silent : undefined);
  updateHandover(dir, 1, { launchedAt: ago(11 * MINUTE) });
  await tend();
  assert.equal(outcome().outcome, 'called off');
  assert.ok(terminals.has(fresh.terminal));
  const { code, out } = await wait(fresh, '--timeout', '5').ended;
  assert.equal(code, 0);
  assert.match(JSON.parse(out).howToAnswer, /the desk is not yours/);
  assert.match((await page(fresh, 'next', dir).ended).out, /^note the handover to you is over[^\n]*\n$/);
  herdr.instead = () => undefined;
  await tend();
  assert.equal(terminals.has(fresh.terminal), false);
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

  const { dir, id, old, launched, tend, outcome, launcher, terminals, herdr } = fullEa(t);
  const { watch, fresh } = await launched();
  updateHandover(dir, 1, { launchedAt: ago(11 * MINUTE) });
  await old.end();
  await tend();
  assert.equal(outcome(), undefined, 'also while its wait outlives it');
  watch.child.kill();
  await watch.ended;
  await tend();
  assert.equal(outcome(), undefined, 'the fresh EA can still take it');
  assert.match((await launcher.look(id)).text, new RegExp(`It has not begun yet, so look at it in Herdr on your Mac \\(${fresh.terminal}\\), or close that tab, and this page starts another one\\.$`));
  terminals.clear();
  await tend();
  assert.deepEqual([outcome().lost, herdr.runs().length], [true, 2], 'and it does');

  const alive = fullEa(t);
  const { fresh: late } = await alive.launched();
  updateHandover(alive.dir, 1, { launchedAt: ago(11 * MINUTE) });
  assert.match((await alive.launcher.look(alive.id)).text, new RegExp(`\\(${late.terminal}\\)\\.$`), 'no other one starts while the old EA lives');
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
  recordFirstWrite(dir, 't102', nobody);
  await tend();
  assert.equal(terminals.has('t1'), false);
});

test('the old terminal ends once the fresh EA has waited and written, and stays while something holds it', async (t) => {
  const { dir, taken, terminals, tend, hand, launcher, id } = fullEa(t);
  const { fresh } = await taken();
  await tend();
  assert.ok(terminals.has('t1'), 'it has waited, and written nothing');
  recordFirstWrite(dir, 't7', nobody);
  assert.equal(isMarked(dir, 1, 'said'), false, 'a write from elsewhere');
  recordFirstWrite(dir, fresh.terminal, nobody);
  await tend();
  assert.deepEqual([...terminals.keys()], [fresh.terminal]);
  assert.ok(isMarked(dir, 1, 'ended'));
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
    recordFirstWrite(set.dir, next.terminal, nobody);
    prepare(set);
    await set.tend();
    assert.ok(set.terminals.has('t1'), what);
  }

  const foreign = fullEa(t, { own: false });
  const { fresh: next } = await foreign.taken();
  recordFirstWrite(foreign.dir, next.terminal, nobody);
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
  recordFirstWrite(dir, fresh.terminal, nobody);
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
  settle(dir, hand()!, { outcome: 'taken', to: { pid: agentIn(t, 't200').pid, at: ago(0), terminal: 't200' } });
  next.child.kill();
  await next.ended;
  terminals.delete(fresh.terminal);
  // The first EA still has its tab open. It must neither count as the EA nor act.
  assert.ok(terminals.has('t1'));
  assert.equal((await make().start(id)).state, 'starting');
  assert.equal(herdr.runs().at(-1)![5], `ea-${id}-2`);
  assert.equal(placeOf(dir, new Caller(old.pid)), 'out');
  assert.equal((await launcher.look(id)).state, 'starting');
});

test('after a handover the old process writes nothing more, and the next session in its tab may', async (t) => {
  const { dir, old, hand, writes } = await served(t, { offeredAt: ago(1), launchedAt: ago(1), to: 't9' });
  settle(dir, hand, { outcome: 'taken', to: { pid: agentIn(t, 't9').pid, at: ago(0), terminal: 't9' } });
  for (const write of writes(old)) {
    const { status, text } = await write();
    assert.equal(status, 409);
    assert.match(text, /^you handed this desk to a fresh EA/);
  }
  const second = agentIn(t, 't9', `${dirId(dir)}-1`);
  for (const write of writes(second)) assert.match((await write()).text, /^the handover to you is over.*Nothing was stored$/);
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

const failed = (kind: string) => ({ code: 1, stdout: '', stderr: JSON.stringify({ error: { kind, message: 'registry save failed' } }) });

/** Makes Herdr have a terminal for a start, with the labels of its arguments. */
function comesUp({ terminals }: ReturnType<typeof fullEa>, args: string[], address = 't100') {
  const labels = Object.fromEntries(args.flatMap((arg, i) => (arg === '--label' ? [args[i + 1].split('=')] : [])));
  terminals.set(address, { address, status: { state: 'working' }, program: 'claude', labels: { ...labels, name: args[args.indexOf('--name') + 1] } });
}

/** Lets a handover have ended `ms` ago, with the acts of the old EA before it. */
function backdate({ dir, id, outcome }: ReturnType<typeof fullEa>, h: number, ms: number) {
  writeFileSync(join(dir, `handover.${h}.outcome`), JSON.stringify({ ...outcome(h), at: ago(ms) }));
  const pane = join(process.env.AGENT_PAGES_HOME!, 'panes', id, `${encodeURIComponent(`herdr:${outcome(h).from.terminal}`)}.json`);
  const before = new Date(Date.now() - ms - MINUTE);
  if (existsSync(pane)) utimesSync(pane, before, before);
}

test('a start that Herdr calls failed, although the program runs, leaves the old EA alone on the desk', async (t) => {
  const set = fullEa(t);
  const { herdr, terminals, tend, outcome } = set;
  const watch = await set.watched();
  herdr.instead = (args) => {
    if (args[0] !== 'run') return undefined;
    comesUp(set, args);
    return failed('unavailable');
  };
  await tend();
  assert.equal(outcome().outcome, 'called off');
  assert.deepEqual([...terminals.keys()], ['t1']);
  assert.match(JSON.parse((await watch.ended).out).howToAnswer, /The desk is still yours/);

  const second = fullEa(t);
  await second.watched();
  let first: string[] = [];
  second.herdr.instead = (args) => { if (args[0] !== 'run') return undefined; first = args; return silent; };
  await second.tend();
  assert.equal(second.outcome(), undefined);
  second.herdr.instead = ([command]) => (command === 'run' ? failed('unavailable') : undefined);
  await second.tend();
  assert.equal(second.outcome().outcome, 'called off');
  comesUp(second, first);
  await second.tend();
  assert.deepEqual([...second.terminals.keys()], ['t1'], 'the terminal of the first try came up after the second was refused');
});

test('a fresh EA whose handover was called off never gets the desk, however late it comes', async (t) => {
  const set = fullEa(t);
  const { dir, id, old, herdr, terminals, tend, wait, page, outcome, send, isClaimed } = set;
  const watch = await set.watched();
  let start: string[] = [];
  herdr.instead = (args) => { if (args[0] !== 'run') return undefined; start = args; return silent; };
  await tend();
  updateHandover(dir, 1, { launchedAt: ago(11 * MINUTE) });
  await tend();
  assert.equal(outcome().outcome, 'called off');
  await watch.ended;
  await tend();

  comesUp(set, start);
  const late = agentIn(t, 't100', `${id}-1`);
  send(1);
  const isStopped = async (when: string) => {
    const { code, out } = await wait(late, '--timeout', '0').ended;
    assert.equal(code, 0, `${when}: ${out}`);
    assert.match(JSON.parse(out).howToAnswer, /the desk is not yours/, when);
    for (const agent of [late, { ...agentIn(t, 't100'), start: late.start }]) {
      assert.match((await page(agent, 'next', dir).ended).out, /^note the handover to you is over[^\n]*\n$/, `${when}, also for an agent that it started`);
    }
    assert.equal(isClaimed(1), false, when);
  };
  await isStopped('at once');
  writeHandover(dir, { h: 2, from: { pid: old.pid, at: ago(0), terminal: 't1' }, own: true, tokens: 260_000, askedAt: ago(0) });
  await isStopped('during the next request');
  updateHandover(dir, 2, { offeredAt: ago(0), launchedAt: ago(0) });
  await isStopped('during the next offer');
  rmSync(join(dir, 'handover.json'));
  assert.equal(JSON.parse((await wait(old, '--timeout', '0').ended).out).notes, 'Note 1');

  const { launchedAt, ...hand } = { ...outcome(1), launchedAt: ago(12 * MINUTE) };
  writeHandover(dir, { h: 1, from: hand.from, own: true, tokens: 250_000, askedAt: ago(20 * MINUTE), offeredAt: ago(13 * MINUTE), launchedAt });
  herdr.instead = ([command]) => (command === 'ls' ? silent : undefined);
  await tend();
  assert.ok(terminals.has('t100'), 'a silent Herdr ends nothing');
  herdr.instead = () => undefined;
  await tend();
  assert.deepEqual([...terminals.keys()], ['t1'], 'and the next look ends it');
});

test('only the process that the page started for this handover of this desk is the fresh EA', async (t) => {
  const { dir, id, launched, wait, page, herdr, outcome, root } = fullEa(t);
  const { fresh } = await launched();
  const argv = herdr.runs()[0].slice(herdr.runs()[0].indexOf('--') + 1);
  const stub = join(root, 'claude');
  writeFileSync(stub, '#!/bin/sh\necho "$EA_HANDOVER|$1"\n', { mode: 0o755 });
  const run = spawn(argv[0], argv.slice(1).map((arg) => (arg === 'claude' ? stub : arg)), { stdio: ['ignore', 'pipe', 'inherit'] });
  let out = '';
  run.stdout.on('data', (data) => { out += data; });
  await once(run, 'close');
  assert.equal(out, `${id}-1:${run.pid}|/ea The Briefs page started you for the desk '${dir}'. Begin with ea-page next on it.\n`);

  const others = {
    'an agent that it started, or the next session in its tab': { ...agentIn(t, fresh.terminal), start: fresh.start },
    'a session in its tab without the mark': agentIn(t, fresh.terminal),
    'the fresh EA of another desk': agentIn(t, 't50', 'abcdefabcdef-1'),
    'the fresh EA of another handover': agentIn(t, 't51', `${id}-2`),
  };
  for (const [what, agent] of Object.entries(others)) {
    const answer = await wait(agent, '--timeout', '0').ended;
    assert.deepEqual([answer.code, outcome()], [1, undefined], `${what}: ${answer.out}`);
    assert.match((await page(agent, 'next', dir).ended).out, /^note this desk is being handed to a fresh EA/, what);
  }
});

test('an EA whose desk another session took is not told that the desk is its own', async (t) => {
  const { dir, old, tend, wait, page, outcome } = fullEa(t);
  await tend();
  await wait(old).ended;
  const third = agentIn(t, 't7');
  const theirs = wait(third);
  await until(() => eaOf(dir)?.pid, third.pid);
  await tend();
  assert.equal(outcome().outcome, 'called off');
  const { howToAnswer } = JSON.parse((await wait(old).ended).out);
  assert.match(howToAnswer, /Another session \(t7\) has this desk now.*Do nothing/);
  assert.doesNotMatch(howToAnswer, /still yours/);
  assert.match((await wait(old).ended).out, /a wait already runs on this desk/, 'after that it is refused as before');
  assert.match((await page(old, 'next', dir).ended).out, /^note another session \(t7\) has this desk now[^\n]*\n$/);

  const later = fullEa(t);
  const watch = await later.watched();
  later.herdr.instead = refuseRun;
  await later.tend();
  await watch.ended;
  assert.match((await later.page(later.old, 'next', later.dir).ended).out, /^note the handover was called off: .*The desk is still yours/);
  const taker = agentIn(t, 't7');
  const taking = later.wait(taker);
  await until(() => eaOf(later.dir)?.pid, taker.pid);
  assert.match((await later.page(later.old, 'next', later.dir).ended).out, /^note another session \(t7\) has this desk now[^\n]*\n$/, 'long after the handover');
  taking.child.kill();
  await taking.ended;
  await taker.end();
  assert.match((await later.page(later.old, 'next', later.dir).ended).out, /The desk is still yours/, 'once that session is gone');
  theirs.child.kill();
});

test('while a file of the handover cannot be read, nobody has the desk, nothing starts or ends, and the page names the file', async (t) => {
  for (const [name, content] of [['handover.json', ''], ['handover.json', '{"h":1}'], ['handover.1.outcome', ''], ['handover.1.outcome', '{"h":1,"outcome":"tak'], ['handover.1.outcome', '{"h":1,"from":{},"outcome":"maybe"}'], ['handover.1.outcome', '{"h":1,"from":{},"outcome":"taken"}']]) {
    const what = `${name} with ${content || 'nothing'}`;
    const set = fullEa(t);
    const { dir, id, old, launcher, terminals, herdr, wait, page, send, isClaimed, tend } = set;
    const { fresh, watch } = await set.launched();
    const path = join(dir, name);
    const good = existsSync(path) ? readFileSync(path, 'utf8') : undefined;
    writeFileSync(path, content);
    send(1);
    for (const agent of [old, fresh, agentIn(t, 't7')]) {
      const { code, out } = await wait(agent, '--timeout', '0').ended;
      assert.equal(code, 1, `${what}: ${out}`);
      assert.ok(out.includes(path), `${what}: ${out}`);
      const next = (await page(agent, 'next', dir).ended).out;
      assert.ok(next.startsWith('note ') && next.includes(path) && next.trim().split('\n').length === 1, `${what}: ${next}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.deepEqual([watch.child.exitCode, isClaimed(1)], [null, false], `${what}: the watch goes on and claims nothing`);
    const runs = herdr.runs().length;
    await tend();
    const state = await launcher.start(id);
    assert.deepEqual([state.state, state.canStart, herdr.runs().length, [...terminals.keys()]], ['refused', false, runs, ['t1', fresh.terminal]], what);
    assert.ok(state.text.includes(name), state.text);
    assert.equal(launcher.news(id, null), undefined);
    if (good === undefined) rmSync(path);
    else writeFileSync(path, good);
    assert.equal(JSON.parse((await wait(fresh).ended).out).notes, 'Note 1', `${what}: it goes on once the file is back`);
    assert.equal(JSON.parse((await watch.ended).out).handover.outcome, 'taken', what);
  }
});

test('a handover that ends while the old EA looks at it gives that EA the outcome, and no error', async (t) => {
  const { dir, old, launched, hand } = fullEa(t);
  await launched();
  for (const end of ['taken', 'called off'] as const) {
    rmSync(join(dir, 'handover.1.outcome'), { force: true });
    const caller = new Caller(old.pid);
    const is = caller.is.bind(caller);
    let looks = 0;
    caller.is = (holder) => {
      const answer = is(holder);
      if ((looks += 1) === 1) settle(dir, hand()!, { outcome: end, why: 'x', to: { pid: 1, at: ago(0), terminal: 't100' } });
      return answer;
    };
    const printed = claimInPlace(dir, caller, () => assert.fail('it claims nothing')) as { handover: { outcome: string } };
    assert.equal(printed.handover.outcome, end);
  }
});

test('only the fresh EA, or the one after it, is told to reply that it took the desk over', async (t) => {
  const { dir, id, taken, page, wait, terminals } = fullEa(t);
  const { fresh, next } = await taken();
  const second = agentIn(t, 't101', `${id}-1`);
  assert.match(JSON.parse((await wait(second).ended).out).howToAnswer, /over: another EA took the desk\..*the desk is not yours/, 'a second start for the same handover');
  const third = agentIn(t, 't7');
  assert.doesNotMatch((await page(third, 'next', dir).ended).out, /took it over/);
  assert.match((await page(fresh, 'next', dir).ended).out, /^do reply on the desk that you took it over/);
  next.child.kill();
  await fresh.end();
  terminals.delete(fresh.terminal);
  assert.match((await page(third, 'next', dir).ended).out, /^do reply on the desk that you took it over/);
});

test('between the outcome and the first look of the fresh EA no other session gets the desk', async (t) => {
  const { dir, launched, outcome, wait, page, hand, send, isClaimed } = fullEa(t);
  const { fresh, watch } = await launched();
  watch.child.kill();
  await watch.ended;
  writeFileSync(join(dir, 'handover.1.outcome'), JSON.stringify({
    h: 1, outcome: 'taken', at: ago(0), from: hand()!.from, offered: true, to: { pid: fresh.pid, at: ago(0), terminal: fresh.terminal },
  }));
  send(1);
  const third = agentIn(t, 't7');
  for (const args of [[], ['--replace']]) {
    const { code, out } = await wait(third, '--timeout', '0', ...args).ended;
    assert.deepEqual([code, isClaimed(1)], [1, false], out);
  }
  assert.match((await page(third, 'next', dir).ended).out, /^note this desk is being handed to a fresh EA/);
  assert.equal(JSON.parse((await wait(fresh).ended).out).notes, 'Note 1');
  assert.equal(outcome().outcome, 'taken');
  send(2);
  assert.equal(JSON.parse((await wait(third).ended).out).notes, 'Note 2', 'after that the user can put another session there');
});

test('a fresh EA that wrote nothing and agreed to close is not started again', async (t) => {
  const { dir, taken, tend, herdr, terminals } = fullEa(t);
  const { fresh, next } = await taken();
  await tend();
  next.child.kill();
  await next.ended;
  await fresh.end();
  terminals.delete(fresh.terminal);
  writeFileSync(join(dir, 'ea.json'), JSON.stringify({ ...JSON.parse(readFileSync(join(dir, 'ea.json'), 'utf8')), closedAt: ago(0) }));
  await tend();
  assert.equal(herdr.runs().length, 1);
});

test('an old terminal that could not end yet ends later, also after the next request', async (t) => {
  const set = fullEa(t);
  const { dir, id, taken, terminals, tend, hand, session, herdr, launcher } = set;
  const { fresh } = await taken();
  recordFirstWrite(dir, fresh.terminal, nobody);
  terminals.get('t1')!.status = { state: 'working' };
  await tend();
  session.is('fresh', fresh.pid);
  session.log('fresh', reply(260_000));
  backdate(set, 1, 61 * MINUTE);
  await tend();
  assert.equal(hand()!.h, 2);
  terminals.get('t1')!.status = { state: 'idle' };
  herdr.instead = ([command]) => (command === 'get' ? silent : undefined);
  await tend();
  assert.ok(terminals.has('t1'), 'a silent Herdr ends nothing');
  herdr.instead = ([command]) => (command === 'kill' ? silent : undefined);
  await tend();
  assert.ok(terminals.has('t1'), 'it did not end');
  herdr.instead = () => undefined;
  await tend();
  assert.deepEqual([...terminals.keys()], [fresh.terminal]);

  const foreign = fullEa(t, { own: false });
  const { fresh: next } = await foreign.taken();
  recordFirstWrite(foreign.dir, next.terminal, nobody);
  backdate(foreign, 1, 61 * MINUTE);
  await foreign.tend();
  const from = { pid: next.pid, at: ago(0), terminal: next.terminal };
  writeHandover(foreign.dir, { h: 2, from, own: true, tokens: 260_000, askedAt: ago(0) });
  settle(foreign.dir, foreign.hand()!, { outcome: 'called off', why: 'x' });
  const news = foreign.launcher.news(foreign.id, null);
  assert.equal(news?.state === 'taken' && news.close, 't1', 'the user is still told of a tab that he can close');
  assert.equal(launcher.news(id, null)?.state, 'asked');
});

test('a terminal in which the old EA does not surely run is not ended', async (t) => {
  for (const what of ['gone', 'unclear']) {
    const { dir, root, old, taken, terminals, tend } = fullEa(t);
    const { fresh } = await taken();
    recordFirstWrite(dir, fresh.terminal, nobody);
    if (what === 'gone') await old.end();
    const undo = what === 'unclear' ? withoutStart(t, root, old.pid) : () => {};
    await tend();
    undo();
    assert.ok(terminals.has('t1'), what);
  }
});

test('a fresh EA that takes the desk at the moment of the deadline keeps its terminal', async (t) => {
  const { dir, launched, terminals, tend, herdr, hand, outcome } = fullEa(t);
  const { fresh } = await launched();
  updateHandover(dir, 1, { launchedAt: ago(11 * MINUTE) });
  herdr.instead = ([command]) => {
    if (command === 'get' && !outcome()) {
      writeFileSync(join(dir, 'handover.1.outcome'), JSON.stringify({
        h: 1, outcome: 'taken', at: ago(0), from: hand()!.from, offered: true, to: { pid: fresh.pid, at: ago(0), terminal: fresh.terminal },
      }));
    }
    return undefined;
  };
  await tend();
  assert.equal(outcome().outcome, 'taken');
  assert.ok(terminals.has(fresh.terminal));
});

test('an unclear answer about the start, the fresh EA or the watch calls nothing off', async (t) => {
  for (const [what, answer] of Object.entries({
    'the name is taken': failed('name_taken'), 'an answer that is no JSON': { code: 0, stdout: 'x', stderr: '' }, 'no answer': silent,
  })) {
    const set = fullEa(t);
    await set.watched();
    set.herdr.instead = ([command]) => (command === 'run' ? answer : undefined);
    await set.tend();
    const first = set.hand()!.launchedAt!;
    await new Promise((resolve) => setTimeout(resolve, 5));
    await set.tend();
    assert.deepEqual([set.outcome(), set.herdr.runs().length], [undefined, 2], what);
    assert.equal(set.hand()!.launchedAt, first, `${what}: each try has the same deadline`);
  }

  const lost = fullEa(t);
  await lost.launched();
  lost.herdr.instead = ([command]) => (command === 'get' ? silent : undefined);
  await lost.tend();
  assert.equal(lost.outcome(), undefined, 'the terminal of the fresh EA is not known to be gone');

  const hidden = fullEa(t);
  await hidden.watched();
  hidden.herdr.instead = ([command, address]) => (command === 'ls' ? { code: 0, stdout: '{"terminals":[{"address":"t60"}]}', stderr: '' } :
    command === 'get' && address === 't60' ? silent : undefined);
  await hidden.tend();
  assert.deepEqual(hidden.herdr.runs(), [], 'a terminal of the desk that Herdr does not tell of');

  for (const gone of [false, true]) {
    const set = fullEa(t);
    const { fresh, watch } = await set.launched();
    if (gone) set.terminals.delete(fresh.terminal);
    updateHandover(set.dir, 1, { launchedAt: ago(11 * MINUTE) });
    const undo = withoutStart(t, set.root, watch.child.pid!);
    await set.tend();
    undo();
    assert.equal(set.outcome(), undefined, `the watch is unclear, and the fresh EA is ${gone ? 'gone' : 'slow'}`);
  }
});

test('the server marks a start before it asks Herdr, and starts nothing in a folder that lost its trust', async (t) => {
  const marked = fullEa(t);
  await marked.watched();
  let mark: string | undefined;
  marked.herdr.instead = ([command]) => { if (command === 'run') mark = marked.hand()!.launchedAt; return undefined; };
  await marked.tend();
  assert.ok(mark, 'a server that ends during the start leaves it known');

  const { watched, trust, tend, herdr, outcome } = fullEa(t);
  await watched();
  trust({});
  await tend();
  assert.deepEqual([herdr.runs(), outcome().outcome], [[], 'called off']);
  assert.match(outcome().why, /Claude Code does not trust/);
});

test('a process that is not surely the old EA offers nothing, ends no request and stays out of the desk', async (t) => {
  const asked = fullEa(t);
  await asked.tend();
  await new Promise((resolve) => setTimeout(resolve, 5));
  const undo = withoutStart(t, asked.root, asked.old.pid);
  await asked.tend();
  assert.equal(asked.outcome(), undefined);
  await assert.rejects(asked.offer(), /did not ask this session/);
  undo();

  const { dir, id, root, old, taken, page, make } = fullEa(t);
  const { next } = await taken();
  const again = withoutStart(t, root, old.pid);
  assert.match((await page(old, 'next', dir).ended).out, /^note you handed this desk to a fresh EA/);
  again();
  next.child.kill();
  await next.ended;
  assert.equal((await make().look(id)).terminal, 't100');
});

test('an EA stays out after later handovers too, and a new session in its tab counts as an EA', async (t) => {
  const { dir, id, old, taken, page, wait, waited, terminals, tend, launcher, outcome } = fullEa(t, { own: false });
  const { fresh, next } = await taken();
  recordFirstWrite(dir, fresh.terminal, nobody);
  next.child.kill();
  await next.ended;
  writeHandover(dir, { h: 2, from: { pid: fresh.pid, at: ago(0), terminal: fresh.terminal }, own: true, tokens: 260_000, askedAt: ago(0), offeredAt: ago(0) });
  const last = agentIn(t, 't200');
  writeFileSync(join(dir, 'handover.2.outcome'), JSON.stringify({ ...outcome(1), h: 2, from: { pid: fresh.pid, at: ago(0), terminal: fresh.terminal }, to: { pid: last.pid, at: ago(0), terminal: 't200' }, at: ago(0) }));
  waited(last);
  for (const agent of [old, fresh]) {
    assert.match((await page(agent, 'next', dir).ended).out, /^note you handed this desk to a fresh EA/);
    assert.equal(JSON.parse((await wait(agent).ended).out).handover.outcome, 'taken');
  }
  terminals.delete(fresh.terminal);
  await last.end();
  await new Promise((resolve) => setTimeout(resolve, 5));
  waited(agentIn(t, 't1'));
  await tend();
  assert.deepEqual([(await launcher.look(id)).terminal, (await launcher.look(id)).canStart], ['t1', false]);
});

test('the watch of the old EA is no act on the desk, and only that wait gives way without --replace', async (t) => {
  const { dir, watched, old, wait } = fullEa(t);
  const ea = join(process.env.AGENT_PAGES_HOME!, 'eas');
  const record = () => readdirSync(ea).map((f) => readFileSync(join(ea, f), 'utf8'));
  const before = record();
  await watched();
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.deepEqual(record(), before);
  assert.match((await wait(old).ended).out, /a wait already runs on this desk/);

  const later = fullEa(t);
  const { fresh, next } = await later.taken();
  next.child.kill();
  await next.ended;
  const session = agentIn(t, 't1');
  const theirs = later.wait(session);
  await until(() => liveWaiters(later.dir).map((w) => w.agentPane?.id), ['t1']);
  assert.match((await later.wait(fresh).ended).out, /a wait already runs on this desk/, 'a new session in the old tab keeps its wait');
  assert.equal(theirs.child.exitCode, null);
  assert.equal(dir === later.dir, false);
});

test('after both EAs were gone, the one that came next is known to have spoken', async (t) => {
  const { dir, old, watched, waited, tend, terminals, page } = fullEa(t);
  const watch = await watched();
  terminals.delete('t1');
  await old.end();
  watch.child.kill();
  await watch.ended;
  await tend();
  const [last] = [...terminals.keys()].slice(-1);
  const next = agentIn(t, last);
  waited(next);
  assert.match((await page(next, 'next', dir).ended).out, /^do reply on the desk that you took it over/);
  recordFirstWrite(dir, last, nobody);
  assert.doesNotMatch((await page(next, 'next', dir).ended).out, /took it over/);
});

test('the files of a handover are no activity on the desk', async (t) => {
  const { dir, id, waitIn, make, setIdle } = fullEa(t);
  setIdle(true);
  const dayAgo = new Date(Date.now() - 25 * 60 * MINUTE);
  utimesSync(join(dir, 'briefs', '1.json'), dayAgo, dayAgo);
  writeFileSync(join(dir, 'ea.json'), JSON.stringify({ at: dayAgo.toISOString(), terminal: 't1', upAt: dayAgo.toISOString() }));
  writeHandover(dir, { h: 1, from: { pid: 1, at: ago(0), terminal: 't0' }, own: true, tokens: 250_000, askedAt: ago(0) });
  settle(dir, readHandover(dir)!, { outcome: 'called off', why: 'x' });
  waitIn('t1');
  await make({ ids: () => [id] }).askQuietOnes();
  assert.ok(existsSync(join(dir, 'close.json')));
});

test('ea-page handover stops only the wait of its own EA', async (t) => {
  const { pages, dir, old } = await served(t);
  const env = { AGENT_PAGES_HOME: pages.folder('home'), PATH: `${pages.folder('')}:${process.env.PATH}` };
  pages.herdr.place('t5', dir);
  const theirs = eaPage(t, agentIn(t, 't7'), ['wait', dir], env);
  const waiters = join(pages.folder('home'), 'waiters', dirId(dir));
  await until(() => existsSync(waiters) && readdirSync(waiters).length, 1);
  const ea = join(pages.folder('home'), 'eas', `${dirId(dir)}.json`);
  await until(() => existsSync(ea), true);
  recordInHome(pages.folder('home'), dir, old);
  const { code, out } = await eaPage(t, old, ['handover', dir, join(pages.notebook, 'none.md')], env).ended;
  assert.equal(code, 1);
  assert.match(out, /the note is not a file.*ea-page next/s, 'and it names the command that shows what the stopped wait had taken');
  assert.equal(theirs.child.exitCode ?? theirs.child.signalCode, null);
});

test('before the page looks again, the old EA hears that another session has the desk, and does nothing', async (t) => {
  const { dir, old, tend, wait, page, hand, send, note } = fullEa(t);
  await tend();
  await wait(old).ended;
  const third = agentIn(t, 't7');
  send(1);
  assert.equal(JSON.parse((await wait(third).ended).out).notes, 'Note 1');
  writeFileSync(note, 'All that the next EA needs.');
  for (const args of [['next', dir], ['wait', dir, '--timeout', '0'], ['wait', dir, '--timeout', '0', '--replace'], ['handover', dir, note]]) {
    const { code, out } = await page(old, ...args).ended;
    assert.match(out, /another session has this desk now, so do nothing/, args.join(' '));
    assert.doesNotMatch(out, /hand this desk over|still yours/, args.join(' '));
    assert.equal(code, args[0] === 'next' ? 0 : 1);
  }
  assert.deepEqual([eaOf(dir)?.pid, hand()!.offeredAt], [third.pid, undefined]);
  await third.end();
  assert.match((await page(old, 'next', dir).ended).out, /^do hand this desk over/, 'once that session is gone');
  assert.equal((await wait(old, '--timeout', '0').ended).code, 2);
  assert.equal(eaOf(dir)?.pid, old.pid);
});

test('an EA that loses the desk while it offers it is not told that the desk is its own', async (t) => {
  const { pages, dir, old, writes } = await served(t);
  const home = pages.folder('home');
  pages.herdr.place('t5', dir);
  recordInHome(home, dir, old);
  const note = join(pages.notebook, 'handoff.md');
  writeFileSync(note, 'All that the next EA needs.');
  const env = await through(t, home, (path) => { if (path.endsWith('api/handover')) recordInHome(home, dir, agentIn(t, 't7')); });
  const { code, out } = await eaPage(t, old, ['handover', dir, note], { ...env, PATH: `${pages.folder('')}:${process.env.PATH}` }).ended;
  assert.equal(code, 1);
  assert.match(out, /another session has this desk now, so do nothing/);
  assert.doesNotMatch(out, /still yours/);
  for (const write of writes(old)) assert.match((await write()).text, /^another session has this desk now.*Nothing was stored$/);
});

test('a fresh EA that takes the desk after the clock was set back has it, and nobody else', async (t) => {
  const { dir, root, launched, outcome, send } = fullEa(t);
  const { fresh, watch } = await launched();
  const clock = join(root, 'clock.mjs');
  writeFileSync(clock, `const Real = Date;
    globalThis.Date = class extends Real {
      constructor(...args) { super(...(args.length ? args : [Real.now() - ${60 * MINUTE}])); }
      static now() { return Real.now() - ${60 * MINUTE}; }
    };`);
  const wait = (agent: Agent, ...args: string[]) => eaPage(t, agent, ['wait', dir, '--timeout', '0', ...args], { NODE_OPTIONS: `--import ${clock}` }).ended;
  watch.child.kill('SIGSTOP');
  assert.match((await wait(fresh)).out, /a wait already runs on this desk/);
  assert.equal(outcome().outcome, 'taken');
  assert.match((await wait(agentIn(t, 't7'), '--replace')).out, /being handed to a fresh EA/);
  assert.match((await wait({ ...agentIn(t, 't101'), start: fresh.start })).out, /being handed to a fresh EA/, 'an agent that it started');
  watch.child.kill('SIGCONT');
  assert.match((await watch.ended).out, /you are out of it/);
  send(1);
  assert.equal(JSON.parse((await wait(fresh)).out).notes, 'Note 1');
});

test('the repair of a damaged file that the page names leaves one EA on the desk', async (t) => {
  for (const [when, name] of [['launched', 'handover.json'], ['launched', 'handover.1.outcome'], ['taken', 'handover.json'], ['taken', 'handover.1.outcome']] as const) {
    const what = `${name}, ${when}`;
    const { dir, id, root, old, terminals, herdr, launcher, tend, send, wait, ...set } = fullEa(t);
    const { watch, fresh, next } = when === 'taken' ? await set.taken() : { ...await set.launched(), next: undefined };
    writeFileSync(join(dir, name), '');
    send(1);
    assert.match((await launcher.look(id)).text, /First close each tab in Herdr that has an EA of this desk\. Only then move all files named handover\.\* out of that folder\. Your next message then starts a new EA\.$/, what);

    for (const running of [watch, next]) {
      running?.child.kill();
      await running?.ended;
    }
    await old.end();
    await fresh.end();
    terminals.clear();
    await tend();
    assert.deepEqual([(await launcher.start(id)).state, herdr.runs().length], ['refused', 1], what);

    for (const f of readdirSync(dir)) if (f.startsWith('handover.')) renameSync(join(dir, f), join(root, f));
    await tend();
    assert.equal(herdr.runs().length, 1, `${what}: nothing starts without a message`);
    await launcher.start(id);
    await launcher.start(id);
    await tend();
    assert.deepEqual(herdr.runs().slice(1).map((args) => args[5]), [`ea-${id}`], what);
    assert.equal(JSON.parse((await wait(agentIn(t, [...terminals.keys()][0])).ended).out).notes, 'Note 1', what);
  }
});

test('an EA whose record names another terminal of its own process is not shut out as another session', async (t) => {
  const { dir, old, tend, page, wait, outcome } = fullEa(t);
  await tend();
  await wait(old).ended;
  for (const terminal of ['t8', '']) {
    recordEa(dir, envOf({ ...old, terminal }));
    assert.match((await page(old, 'next', dir).ended).out, /^do hand this desk over/, terminal);
  }
  assert.equal((await wait(old, '--timeout', '0').ended).code, 2);
  await tend();
  assert.equal(outcome(), undefined, 'the request goes on');
});

test('a fresh EA that dies unrecorded gets its replacement also when the clock was set back after the old one waited', async (t) => {
  const { dir, id, old, launched, hand, tend, herdr, terminals } = fullEa(t);
  const { watch, fresh } = await launched();
  watch.child.kill();
  await watch.ended;
  settle(dir, hand()!, { outcome: 'taken', to: { pid: fresh.pid, at: ago(0), terminal: fresh.terminal } });
  await new Promise((resolve) => setTimeout(resolve, 5));
  // The record of the old EA then has a time after the outcome.
  recordEa(dir, envOf(old));
  await fresh.end();
  terminals.delete(fresh.terminal);
  await tend();
  assert.deepEqual(herdr.runs().map((args) => args[5]), [`ea-${id}-1`, `ea-${id}-1`]);
});

test('after the page has looked, an EA that read the request only in ea-page next hears once who has the desk', async (t) => {
  const { dir, old, tend, wait, page, outcome, note } = fullEa(t);
  await tend();
  assert.match((await page(old, 'next', dir).ended).out, /^do hand this desk over/);
  const third = agentIn(t, 't7');
  assert.equal((await wait(third, '--timeout', '0').ended).code, 2);
  await tend();
  assert.equal(outcome().why, 'another session took the desk');
  writeFileSync(note, 'All that the next EA needs.');
  const refused = await page(old, 'handover', dir, note).ended;
  assert.equal(refused.code, 1);
  assert.match(refused.out, /another session \(t7\) has this desk now, so do nothing/);
  const { howToAnswer } = JSON.parse((await wait(old, '--timeout', '0').ended).out);
  assert.match(howToAnswer, /Another session \(t7\) has this desk now\. Do nothing more/);
  assert.equal(eaOf(dir)?.pid, third.pid);
});

test('a forgotten tab of a fresh EA counts as the EA of the desk once the files of the handover are moved away', async (t) => {
  const { dir, id, root, old, session, terminals, herdr, launcher, launched, tend, send, wait, hand, note } = fullEa(t);
  const { watch, fresh } = await launched();
  writeFileSync(join(dir, 'handover.1.outcome'), '');
  watch.child.kill();
  await watch.ended;
  await old.end();
  terminals.delete('t1');
  for (const f of readdirSync(dir)) if (f.startsWith('handover.')) renameSync(join(dir, f), join(root, f));
  send(1);
  herdr.instead = ([command]) => (command === 'ls' ? silent : undefined);
  assert.equal((await launcher.start(id)).state, 'unknown');
  herdr.instead = () => undefined;
  const state = await launcher.start(id);
  assert.deepEqual([state.terminal, state.canStart, herdr.runs().length], [fresh.terminal, false, 1]);
  assert.equal(JSON.parse((await wait(fresh).ended).out).notes, 'Note 1');

  // Its own start names handover 1, so the next one must not.
  session.is('fresh', fresh.pid);
  session.log('fresh', reply(250_000));
  await tend();
  assert.match(JSON.stringify(JSON.parse((await wait(fresh).ended).out).handover), /"tokens":250000/);
  writeFileSync(note, 'All that the next EA needs.');
  Object.assign(terminals.get(fresh.terminal)!, { status: { state: 'idle' } });
  await launcher.offer(id, { pid: fresh.pid, terminal: fresh.terminal, note });
  wait(fresh);
  await until(() => liveWaiters(dir).length, 1);
  await tend();
  assert.deepEqual(herdr.runs().slice(1).map((args) => args[5]), [`ea-${id}-2`]);
  assert.equal(hand()!.to, 't101');
});

test('the first reply of the fresh EA counts also before its wait has recorded it', async (t) => {
  for (const i of [0, 1]) {
    const { pages, dir, old, hand, writes } = await served(t, { offeredAt: ago(1), launchedAt: ago(1), to: 't9' });
    recordInHome(pages.folder('home'), dir, old);
    const fresh = agentIn(t, 't9', `${dirId(dir)}-1`);
    settle(dir, hand, { outcome: 'taken', to: { pid: fresh.pid, at: ago(0), terminal: 't9' } });
    assert.equal((await writes({ ...agentIn(t, 't9'), start: fresh.start })[i]()).status, 409);
    assert.equal(isMarked(dir, 1, 'said'), false, 'an agent that it started');
    assert.equal((await writes(fresh)[i]()).status, 200);
    assert.equal(isMarked(dir, 1, 'said'), true);
  }
});

test('once an EA that the user opened has closed, the page starts none for an earlier handover', async (t) => {
  for (const when of ['both were gone', 'the fresh one took the desk and died']) {
    const { dir, id, old, tenant, terminals, herdr, tend, waited, launcher, outcome, trust, ...set } = fullEa(t);
    if (when === 'both were gone') {
      const { watch, fresh } = await set.launched();
      watch.child.kill();
      await watch.ended;
      await fresh.end();
    } else {
      const { next, fresh } = await set.taken();
      next.child.kill();
      await next.ended;
      await fresh.end();
    }
    await old.end();
    terminals.clear();
    trust({});
    await tend();
    assert.deepEqual([outcome().outcome, herdr.runs().length], [when === 'both were gone' ? 'called off' : 'taken', 1], when);
    trust({ [tenant]: { hasTrustDialogAccepted: true } });
    const own = agentIn(t, 't7');
    terminals.set('t7', { address: 't7', status: { state: 'idle' }, program: 'claude', labels: {} });
    waited(own);
    await tend();
    await own.end();
    terminals.delete('t7');
    await tend();
    assert.equal(herdr.runs().length, 1, when);
    await launcher.start(id);
    assert.equal(herdr.runs().length, 2, `${when}: a message starts one`);
  }
});

test('when the fresh EA dies between the outcome and its first look, the next session gets the desk', async (t) => {
  const { dir, launched, hand, wait, send } = fullEa(t);
  const { fresh, watch } = await launched();
  watch.child.kill();
  await watch.ended;
  settle(dir, hand()!, { outcome: 'taken', to: { pid: fresh.pid, at: ago(0), terminal: fresh.terminal } });
  send(1);
  const next = agentIn(t, 't101');
  assert.match((await wait(next, '--timeout', '0').ended).out, /being handed to a fresh EA/);
  await fresh.end();
  assert.equal(JSON.parse((await wait(next, '--timeout', '0').ended).out).notes, 'Note 1');
});

test('ea-page stores nothing for a stopped fresh EA, or for an agent that it started', async (t) => {
  const { pages, dir, tenant, hand } = await served(t, { offeredAt: ago(1), launchedAt: ago(1), to: 't9' });
  settle(dir, hand, { outcome: 'called off', why: 'x' });
  const file = join(pages.notebook, 'brief.json');
  writeFileSync(file, JSON.stringify({ ...BRIEF, workstreams: [workstream('api')] }));
  const stopped = agentIn(t, 't9', `${dirId(dir)}-1`);
  const env = { AGENT_PAGES_HOME: pages.folder('home') };
  const before = filesIn(dir);
  for (const agent of [stopped, { ...agentIn(t, 't9'), start: stopped.start }]) {
    for (const args of [['brief', dir, file, '--repo', tenant], ['progress', dir, 'api', 'Reading']]) {
      const { code, out } = await eaPage(t, agent, args, env).ended;
      assert.equal(code, 1, out);
      assert.match(out, /the handover to you is over.*Nothing was stored/);
    }
  }
  assert.deepEqual(filesIn(dir), before);
});

test('an offer whose answer is lost is not reported as refused', async (t) => {
  const { pages, dir, old } = await served(t);
  pages.herdr.place('t5', dir);
  recordInHome(pages.folder('home'), dir, old);
  const note = join(pages.notebook, 'handoff.md');
  writeFileSync(note, 'All that the next EA needs.');
  const env = await through(t, pages.folder('home'), () => {}, 'api/handover');
  const { code, out } = await eaPage(t, old, ['handover', dir, note], { ...env, PATH: `${pages.folder('')}:${process.env.PATH}` }).ended;
  assert.equal(code, 1);
  assert.ok(readHandover(dir)!.offeredAt, 'the server took the offer');
  assert.doesNotMatch(out, /still yours/);
  assert.match(out, /not known whether the desk is offered.*ea-page next/s);
});

/** Puts a relay before the server of `home`. It calls `before` with the path of each request, and drops the answer to `lost`. */
async function through(t: TestContext, home: string, before: (path: string) => void, lost?: string) {
  const path = join(home, 'server.json');
  const info = JSON.parse(readFileSync(path, 'utf8'));
  const between = createServer(async (req, res) => {
    const body = await Array.fromAsync(req);
    before(req.url!);
    const answer = await fetch(`http://127.0.0.1:${info.port}${req.url}`, { method: req.method, ...(req.method === 'POST' && { body: Buffer.concat(body) }) });
    if (lost && req.url!.endsWith(lost)) return res.destroy();
    res.writeHead(answer.status, { 'content-type': answer.headers.get('content-type') ?? 'text/plain' }).end(await answer.text());
  });
  between.listen(0, '127.0.0.1');
  await once(between, 'listening');
  t.after(() => { between.closeAllConnections(); between.close(); });
  writeFileSync(path, JSON.stringify({ ...info, port: (between.address() as AddressInfo).port }));
  return { AGENT_PAGES_HOME: home };
}

/** What a wait of `agent` leaves in the home folder of a server. */
function recordInHome(home: string, dir: string, agent: Agent) {
  mkdirSync(join(home, 'eas'), { recursive: true });
  writeFileSync(join(home, 'eas', `${dirId(dir)}.json`), JSON.stringify({ at: ago(0), pid: agent.pid, terminal: agent.terminal }));
}

/** The shapes in which Claude Code logs what a session got: between two turns, and during one. */
const typed = { type: 'user', origin: { kind: 'human' }, promptSource: 'typed', message: { role: 'user', content: 'Go on.' } };
const queued = (attachment: object) => ({ type: 'attachment', attachment: { type: 'queued_command', prompt: 'Go on.', ...attachment } });
const afterwards = () => ago(-1_000);

/** A desk that the EA in `t1`, which the user started, handed over to the one in `t9`, which has written on it. */
function replaced(t: TestContext, { own = false } = {}) {
  const set = fullEa(t, { own });
  const { dir, old, terminals, herdr, id, launcher } = set;
  const fresh = agentIn(t, 't9');
  terminals.set('t9', { address: 't9', status: { state: 'idle' }, program: 'claude', labels: { 'ea.desk': id, 'ea.by': 'page', 'ea.handover': '1' } });
  const at = ago(0);
  writeHandover(dir, { h: 1, from: { pid: old.pid, at, terminal: 't1' }, own, tokens: 250_000, askedAt: at, offeredAt: at, launchedAt: at, to: 't9' });
  set.session.log('old', { ...typed, timestamp: at }, { ...reply(250_000), timestamp: at });
  settle(dir, set.hand()!, { outcome: 'taken', to: { pid: fresh.pid, at, terminal: 't9' } });
  setMark(dir, 1, 'said');
  // What an EA gets after it lost the desk, although nobody writes to it.
  set.session.log('old', ...[
    { type: 'user', origin: { kind: 'task-notification', producer: 'x' }, promptSource: 'system', message: { role: 'user', content: 'The wait ended.' } },
    queued({ commandMode: 'task-notification', origin: { kind: 'task-notification' } }),
    { type: 'user', origin: { kind: 'peer', from: 'x' }, message: { role: 'user', content: 'A helper is done.' } },
    queued({ commandMode: 'prompt', isMeta: true, origin: { kind: 'peer', from: 'x' } }),
    { type: 'user', isMeta: true, message: { role: 'user', content: 'A reminder.' } },
    { type: 'user', isCompactSummary: true, message: { role: 'user', content: 'A summary.' } },
    { type: 'user', toolUseResult: {}, message: { role: 'user', content: [{ type: 'tool_result', content: 'x' }] } },
    reply(250_000),
  ].map((entry) => ({ ...entry, timestamp: afterwards() })));
  const kills = () => herdr.calls.filter(([command]) => command === 'kill').map(([, address]) => address);
  const news = () => {
    const now = launcher.news(id, null);
    return now?.state === 'taken' ? [now.close, now.endable] : now;
  };
  return { ...set, fresh, kills, news };
}
async function stop({ pid }: Agent) {
  process.kill(pid, 'SIGSTOP');
  await until(() => spawnSync('/bin/ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' }).stdout[0], 'T');
}
const saveSetting = (text: string) => writeFileSync(join(process.env.AGENT_PAGES_HOME!, 'close-old.json'), text);

/** Each thing that keeps the terminal of an old EA open, and what the page then says. */
const HOLDS: Record<string, [(set: ReturnType<typeof replaced>, t: TestContext) => unknown, RegExp]> = {
  'a turn': [({ terminals }) => { terminals.get('t1')!.status = { state: 'working' }; }, /it is working/],
  'a prompt': [({ terminals }) => { terminals.get('t1')!.status = { state: 'blocked' }; }, /it waits on a prompt/],
  'no state': [({ terminals }) => { terminals.get('t1')!.status = null; }, /does not say what it does/],
  'a state of a newer Herdr': [({ terminals }) => { terminals.get('t1')!.status = { state: 'dreaming' }; }, /does not say what it does/],
  'a shell in front of it': [({ terminals }) => { terminals.get('t1')!.program = 'zsh'; }, /a shell is in front/],
  'an unknown program in front of it': [({ terminals }) => { terminals.get('t1')!.program = null; }, /a shell is in front/],
  'a helper': [({ terminals }) => { terminals.get('t1')!.records = { a: { state: 'working', title: 'Fix the menu' } }; }, /still runs in it: Fix the menu/],
  'a terminal that it started': [({ terminals }) => {
    terminals.set('t2', { address: 't2', status: null, program: 'sleep', labels: {}, parent: 't1' });
  }, /still run: t2/],
  'its work on another desk': [({ addDesk, old }) => recordEa(addDesk(), envOf(old)), /it is the EA of another brief/],
  'a wait on another desk': [({ addDesk, waitIn }) => { waitIn('t1', addDesk()); }, /it is the EA of another brief/],
  'a stop, with another session in front of it': [({ old }) => stop(old), /it is suspended in its tab/],
  'a turn that began during the checks': [({ terminals, herdr }) => {
    herdr.instead = ([command, option]) => {
      if (command === 'ls' && option === '--json') terminals.get('t1')!.status = { state: 'working' };
      return undefined;
    };
  }, /it is working/],
  'a silent Herdr': [({ herdr }) => { herdr.instead = () => silent; }, /Herdr does not answer/],
  'a Herdr that lists nothing': [({ herdr }) => { herdr.instead = ([command]) => (command === 'ls' ? silent : undefined); }, /Herdr does not say/],
  'another process': [({ old }) => old.end(), /has already ended, but its tab is still open/],
  'an unclear process': [({ root, old }, t) => withoutStart(t, root, old.pid), /cannot tell/],
};

test('the user can end an old EA that he started himself, once, however often he asks', async (t) => {
  const { dir, id, launcher, terminals, kills, news } = replaced(t);
  assert.deepEqual(news(), ['t1', 1]);
  await Promise.all([launcher.closeOld(id, 1), launcher.closeOld(id, 1)]);
  await launcher.closeOld(id, 1);
  assert.deepEqual([[...terminals.keys()], kills(), isMarked(dir, 1, 'ended'), news()], [['t9'], ['t1'], true, [undefined, undefined]]);

  const gone = replaced(t);
  gone.terminals.delete('t1');
  await gone.launcher.closeOld(gone.id, 1);
  assert.deepEqual([gone.kills(), gone.news()], [[], [undefined, undefined]], 'he closed the tab himself');
});

for (const [what, [prepare, why]] of Object.entries(HOLDS)) {
  test(`an old EA held by ${what} stays, with and without the setting, and the page says why`, async (t) => {
    const set = replaced(t);
    saveSetting('{"on":true}');
    await prepare(set, t);
    await assert.rejects(set.launcher.closeOld(set.id, 1), why);
    await set.tend();
    assert.deepEqual([set.terminals.has('t1'), set.kills(), isMarked(set.dir, 1, 'ended')], [true, [], false]);
  });
}

for (const [what, use] of Object.entries<(set: ReturnType<typeof replaced>) => unknown>({
  'has a message': ({ session }) => session.log('old', { ...typed, timestamp: afterwards() }),
  'has a message from during a turn': ({ session }) => session.log('old', { ...queued({ commandMode: 'prompt', origin: { kind: 'human' } }), timestamp: afterwards() }),
  'has an entry of an unknown origin': ({ session }) => session.log('old', { ...typed, origin: { kind: 'new' }, timestamp: afterwards() }),
  'has an entry without an origin, such as a command of the shell': ({ session }) => session.log('old', { ...typed, origin: undefined, timestamp: afterwards() }),
  'has a command such as /rename': ({ session }) => session.log('old', { type: 'system', subtype: 'local_command', content: '<command-name>/rename</command-name>', timestamp: afterwards() }),
  'has a message without a time': ({ session }) => session.log('old', typed, { ...typed, timestamp: ago(0) }),
  'has a damaged line': ({ session }) => appendFileSync(session.log('old'), '{"type":"user","mess\n'),
  'has a line that was cut before it names its kind': ({ session }) => appendFileSync(session.log('old'), '{"parentUuid":"x","ty\n'),
  'is new since a /clear': ({ session, old }) => {
    session.is('cleared', old.pid);
    session.log('cleared', { ...reply(1_000), timestamp: afterwards() });
  },
  'is of a conversation from before': ({ session, old }) => {
    session.is('resumed', old.pid);
    session.log('resumed', { ...reply(1_000), timestamp: ago(60 * MINUTE) });
  },
  'is missing': ({ session }) => rmSync(session.log('old')),
  'is not known': ({ home, old }) => rmSync(join(home, '.claude', 'sessions', `${old.pid}.json`)),
})) {
  test(`an old EA whose log ${what} after the handover ends only when the user asks`, async (t) => {
    const set = replaced(t);
    saveSetting('{"on":true}');
    use(set);
    await set.tend();
    assert.deepEqual([set.kills(), isMarked(set.dir, 1, 'ended')], [[], false]);
    await set.launcher.closeOld(set.id, 1);
    assert.deepEqual(set.kills(), ['t1']);
  });
}

test('an old EA that was used on another desk before ends once that desk has another EA', async (t) => {
  const { addDesk, old, fresh, id, launcher, kills } = replaced(t);
  const other = addDesk();
  recordEa(other, envOf(old));
  await assert.rejects(launcher.closeOld(id, 1), /another brief/);
  recordEa(other, envOf(fresh));
  await launcher.closeOld(id, 1);
  assert.deepEqual(kills(), ['t1']);
});

test('of several old EAs the page offers one that it can end, and else the oldest', async (t) => {
  const { dir, old, fresh, news } = replaced(t);
  const third = agentIn(t, 't3');
  writeFileSync(join(dir, 'handover.2.outcome'), JSON.stringify({
    h: 2, outcome: 'taken', at: ago(0), own: false, offered: true, from: { pid: third.pid, at: ago(0), terminal: 't3' }, to: { pid: fresh.pid, at: ago(0), terminal: 't9' },
  }));
  setMark(dir, 2, 'said');
  assert.deepEqual(news(), ['t1', 1]);
  await old.end();
  assert.deepEqual(news(), ['t3', 2]);
  await third.end();
  assert.deepEqual(news(), ['t1', undefined]);
});

test('an old EA that the page started ends without a look at its log, but not while Herdr gives no state', async (t) => {
  const { terminals, tend, kills, session } = replaced(t, { own: true });
  session.log('old', { ...typed, timestamp: afterwards() });
  terminals.get('t1')!.status = null;
  await tend();
  assert.deepEqual(kills(), []);
  terminals.get('t1')!.status = { state: 'done' };
  await tend();
  assert.deepEqual(kills(), ['t1']);
});

test('an old EA whose terminal does not end is not reported as closed', async (t) => {
  const { dir, id, herdr, launcher, terminals } = replaced(t);
  herdr.instead = ([command]) => (command === 'kill' ? silent : undefined);
  await assert.rejects(launcher.closeOld(id, 1), /did not end/);
  herdr.instead = () => undefined;
  assert.equal(isMarked(dir, 1, 'ended'), false);
  await launcher.closeOld(id, 1);
  assert.equal(terminals.has('t1'), false, 'a second try');
});

test('only an EA that lost the desk to one that has spoken can be ended', async (t) => {
  const set = replaced(t);
  const { dir, id, launcher, kills, news } = set;
  await assert.rejects(launcher.closeOld(id, 2), /no old session/, 'a handover that never was');
  rmSync(join(dir, 'handover.1.said'));
  assert.deepEqual(news(), [undefined, undefined]);
  await assert.rejects(launcher.closeOld(id, 1), /no old session/, 'the next EA has not spoken');
  writeFileSync(join(dir, 'handover.1.said'), '');
  const outcome = set.outcome();
  writeFileSync(join(dir, 'handover.1.outcome'), JSON.stringify({ ...outcome, outcome: 'called off' }));
  await assert.rejects(launcher.closeOld(id, 1), /no old session/, 'it kept the desk');
  writeFileSync(join(dir, 'handover.1.outcome'), '');
  await assert.rejects(launcher.closeOld(id, 1), /cannot be read/);
  assert.deepEqual(kills(), []);
});

test('an old EA whose process has ended leaves nothing for the page to end', async (t) => {
  const { old, news } = replaced(t);
  await old.end();
  assert.deepEqual(news(), ['t1', undefined]);
});

test('the server ends an old EA that the user started only with the setting on', async (t) => {
  for (const [text, ends] of [
    [null, false], ['{"on":false}', false], ['{"on":tr', false], ['', false], ['{"on":"true"}', false], ['true', false], ['[]', false], ['{"on":true}', true],
  ] as const) {
    const { kills, tend, terminals } = replaced(t);
    if (text !== null) saveSetting(text);
    await tend();
    assert.deepEqual([terminals.has('t1'), kills()], ends ? [false, ['t1']] : [true, []], String(text));
  }
  const own = replaced(t, { own: true });
  await own.tend();
  assert.deepEqual(own.kills(), ['t1'], 'one that the page started ends without it');
});

test('a page ends an old EA by the number of its handover alone, and sets the switch for every device', async (t) => {
  const { pages, url, dir } = await served(t, { offeredAt: ago(1), launchedAt: ago(1), to: 't9', own: false });
  const { origin } = new URL(url);
  const send = async (href: string, body: object = {}, headers: Record<string, string> = { origin }) => {
    const res = await fetch(new URL(href, url), { method: 'POST', headers, body: JSON.stringify(body) });
    const text = await res.text();
    return { status: res.status, text, json: () => JSON.parse(text) };
  };
  const look = async () => (await (await fetch(`${url}api/ea`)).json()).handover;
  for (const address of ['t5', 't6', 't9']) pages.herdr.place(address, dir, { state: 'working' });
  settle(dir, readHandover(dir)!, { outcome: 'taken', to: { pid: agentIn(t, 't9').pid, at: ago(0), terminal: 't9' } });
  assert.deepEqual([(await look()).close, (await look()).links], [undefined, {}], 'before the next EA has spoken');
  setMark(dir, 1, 'said');
  const { close, links, ...rest } = await look();
  assert.deepEqual([close, links.close.method, Object.keys(rest)], ['t5', 'POST', ['state', 'at']]);
  assert.ok(!links.close.href.includes('t5'));

  assert.equal((await send(links.close.href, {}, {})).status, 403, 'not from a page');
  const busy = await send(links.close.href, { terminal: 't6' });
  assert.deepEqual([busy.status, /it is working/.test(busy.text)], [409, true]);
  for (const other of ['2', '', 'x', 't6']) {
    assert.equal((await send(links.close.href.replace(/=1$/, `=${other}`))).status, 409, other);
  }
  pages.herdr.place('t5', dir, { state: 'idle' });
  const closed = await send(links.close.href, { terminal: 't6' });
  assert.deepEqual([closed.status, closed.json().handover], [200, { state: 'taken', at: rest.at, links: {} }]);
  assert.deepEqual(['t5', 't6', 't9'].map(pages.herdr.isPlaced), [false, true, true]);
  assert.equal((await send(links.close.href)).status, 200, 'the same press again');

  const setting = url.replace(/t\/[^/]+\/ea\/.*/, 'ea/api/close-old');
  const read = async (from = setting) => (await fetch(from)).json();
  assert.equal((await read()).on, false);
  assert.equal((await send(setting, { on: true }, {})).status, 403);
  assert.equal((await send(setting, { on: 'yes' })).status, 400);
  assert.equal((await read()).on, false);
  assert.equal((await send((await read()).links.choose.href, { on: true })).json().on, true);
  assert.equal((await read(url.replace(/ea\/[^/]+\/$/, 'ea/api/close-old'))).on, true, 'also from the page of a tenant');
  writeFileSync(join(pages.folder('home'), 'close-old.json'), '{');
  assert.equal((await read()).on, false, 'a damaged file');
});
