import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { claimRound } from '../agent-pages/grill/server.mts';
import { dirId } from '../agent-pages/store.mts';
import { tenantPath } from '../agent-pages/tenant.mts';

const checkout = join(import.meta.dirname, '..');
const TIMEOUT_MS = 15_000;
// The first start of Chrome on a fresh runner has taken up to 20 seconds.
const BROWSER_START_MS = 60_000;
const POLL_MS = 15;

/** Serves a page with a link to `href` at `localhost`, which a browser takes for another website than `127.0.0.1`. */
export async function linkOnOtherSite(t: TestContext, href: string): Promise<string> {
  const site = createServer((_, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(`<main><a class="round" href="${href}">An old link</a></main>`));
  await new Promise<void>((done) => { site.listen(0, '127.0.0.1', done); });
  t.after(() => { site.close(); site.closeAllConnections(); });
  return `http://localhost:${(site.address() as AddressInfo).port}/`;
}

/** The browser the tests drive, or undefined on a machine that has none. */
export const chrome = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
].find((path) => path && existsSync(path));

/** Asks again until `read` gives `expected`, and fails with the difference when it never does. */
export async function until<T>(read: () => T | Promise<T>, expected: T): Promise<void> {
  const deadline = Date.now() + TIMEOUT_MS;
  let last = await read();
  while (!isDeepStrictEqual(last, expected) && Date.now() < deadline) {
    await sleep(POLL_MS);
    last = await read();
  }
  assert.deepEqual(last, expected);
}

/** Reads a page again when it went to another document before it answered. For reads only, because `read` can run twice. */
async function readAgain<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (err) {
    if (!/Inspected target navigated or closed/.test(String(err))) throw err;
    return read();
  }
}

/** Fails with the name of what did not happen in time. */
export async function within<T>(promise: Promise<T>, what: string, ms = TIMEOUT_MS): Promise<T> {
  let timer: NodeJS.Timeout;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`never happened: ${what}`)), ms);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

/** Lets copies of the pages in `root` run with the packages of this checkout, as after an install there. */
export function installIn(root: string): void {
  for (const name of ['package-lock.json', 'node_modules']) symlinkSync(join(checkout, name), join(root, name));
}

/**
 * Runs in bash the command of the ea-page skill that has `part`, with the paths that a look printed pasted as they stand
 * there, and gives what reached a `linear` that only writes that down.
 */
export function runFromSkill(part: string, { dir, submission, key, folder }: { dir: string; submission: number; key: string; folder: string }) {
  const skill = readFileSync(join(checkout, 'skills', 'personal', 'ea-page', 'SKILL.md'), 'utf8');
  const line = skill.match(/ea-page approved [^`\n]*/g)!.find((command) => command.includes(part))!;
  const bin = mkdtempSync(join(tmpdir(), 'skill-bin-'));
  const log = join(bin, 'log');
  const cli = join(checkout, 'agent-pages', 'ea', 'cli.mts');
  writeFileSync(join(bin, 'ea-page'), `#!/bin/bash\nexec '${process.execPath}' '${cli}' "$@"\n`, { mode: 0o755 });
  writeFileSync(join(bin, 'linear'), `#!/bin/bash\nprintf '%s\\0' "$LINEAR_ISSUE_CREATE_ASSIGN_SELF" "$@" > '${log}'\n`, { mode: 0o755 });
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, AGENT_PAGES_HOME: join(dir, '..', 'home'), EA_HANDOVER: '', LINEAR_ISSUE_CREATE_ASSIGN_SELF: 'always' };
  try {
    const look = spawnSync(join(bin, 'ea-page'), ['approved', dir, String(submission), key, folder], { env, encoding: 'utf8' });
    const printed = (name: string) => new RegExp(`^  "${name}": "(.*)",?$`, 'm').exec(look.stdout)?.[1] ?? 'not-printed';
    const typed: Record<string, string> = {
      '<desk>': `'${dir}'`, '<submission>': String(submission), '<workstream>/<question>': key, '<folder>': `'${folder.replaceAll("'", `'"'"'`)}'`,
      '<ticket>': printed('ticket'), '<id>': printed('id'), '<file>': printed('file'), '<argsFile>': printed('argsFile'),
    };
    const command = Object.entries(typed).reduce((text, [name, value]) => text.replaceAll(name, () => value), line);
    const { stderr } = spawnSync('bash', ['-c', command], { env, cwd: bin, encoding: 'utf8' });
    const [assignSelf, ...args] = existsSync(log) ? readFileSync(log, 'utf8').split('\0').slice(0, -1) : [];
    return { stderr, assignSelf, args };
  } finally {
    rmSync(bin, { recursive: true, force: true });
  }
}

const cleanups = new WeakMap<TestContext, (() => Promise<void>)[]>();

/** Runs `clean` after the test, the last one first, so a page closes before the server that it talks to. */
export function cleanUp(t: TestContext, clean: () => Promise<void>): void {
  const all = cleanups.get(t) ?? [];
  all.unshift(clean);
  if (cleanups.has(t)) return;
  cleanups.set(t, all);
  t.after(async () => {
    const failures: unknown[] = [];
    for (const step of all) await step().catch((err) => failures.push(err));
    if (failures.length) throw failures[0];
  });
}

const GUARD_SCRIPT = `
const { spawn } = require('node:child_process');
const { closeSync, rmSync } = require('node:fs');
const [folder, withPipes, cmd, ...args] = process.argv.slice(1);
const stdio = withPipes === '1'
  ? ['ignore', 'ignore', 'inherit', 3, 4]
  : ['ignore', 'ignore', 'inherit'];
const child = spawn(cmd, args, { detached: true, stdio });
if (withPipes === '1') {
  try { closeSync(3); } catch {}
  try { closeSync(4); } catch {}
}
const killGroup = (sig) => {
  if (!child.pid) return;
  try { process.kill(-child.pid, sig); } catch {}
  try { process.kill(child.pid, sig); } catch {}
};
let done = false;
let stopping = false;
let force;
const finish = () => {
  if (done) return;
  done = true;
  clearTimeout(force);
  killGroup('SIGKILL');
  if (child.pid) {
    const deadline = Date.now() + 1000;
    while (Date.now() < deadline) {
      try { process.kill(-child.pid, 0); }
      catch (err) { if (err.code === 'ESRCH') break; }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }
  for (let i = 0; i < 10; i++) {
    try { rmSync(folder, { recursive: true, force: true }); break; } catch {}
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
  }
  process.exit(0);
};
child.once('exit', finish);
child.once('error', finish);
const shutdown = () => {
  if (done || stopping) return;
  stopping = true;
  killGroup('SIGTERM');
  force = setTimeout(() => { killGroup('SIGKILL'); }, 5000);
  force.unref();
};
process.stdin.resume();
process.stdin.once('end', shutdown);
process.stdin.once('close', shutdown);
`;

const GUARD_SCRATCH_SCRIPT = `
const { existsSync, readdirSync, readFileSync, rmSync } = require('node:fs');
const { join } = require('node:path');
const [folder] = process.argv.slice(1);
const alive = (pid) => {
  try { process.kill(pid, 0); return true; }
  catch (e) { return e.code === 'EPERM'; }
};
const serverPids = () => {
  const pids = new Set();
  const check = (file) => {
    try {
      const { pid } = JSON.parse(readFileSync(file, 'utf8'));
      if (Number.isInteger(pid) && pid > 0) pids.add(pid);
    } catch {}
  };
  check(join(folder, 'server.json'));
  try {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      if (entry.isDirectory()) check(join(folder, entry.name, 'server.json'));
    }
  } catch {}
  return [...pids];
};
let done = false;
const cleanup = () => {
  if (done) return;
  done = true;
  const pids = serverPids();
  for (const pid of pids) { try { process.kill(pid, 'SIGTERM'); } catch {} }
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline && pids.some(alive)) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
  }
  for (const pid of pids) { if (alive(pid)) { try { process.kill(pid, 'SIGKILL'); } catch {} } }
  for (let i = 0; i < 10; i++) {
    try { if (!existsSync(folder)) break; rmSync(folder, { recursive: true, force: true }); break; } catch {}
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
  }
  process.exit(0);
};
process.stdin.resume();
process.stdin.once('end', cleanup);
process.stdin.once('close', cleanup);
`;

/**
 * Runs a program in its own process group that ends, and whose folder goes, when `stop` is called or this process
 * ends, however it ends. A detached supervisor waits on stdin EOF so a killed test run leaves no stray servers,
 * Chrome helpers, or sleep processes.
 */
export function guard(
  folder: string,
  command: string[],
  env: NodeJS.ProcessEnv = process.env,
  { pipes = false } = {},
) {
  const child = spawn(
    process.execPath,
    ['-e', GUARD_SCRIPT, folder, pipes ? '1' : '0', ...command],
    {
      env,
      detached: true,
      stdio: pipes ? ['pipe', 'ignore', 'pipe', 'pipe', 'pipe'] : ['pipe', 'ignore', 'pipe'],
    },
  );
  const [stdin, , stderr, input, output] = child.stdio as any[];
  const exited = new Promise<void>((resolve) => child.once('exit', () => {
    // A helper process of Chrome can outlive it with the pipe open, which would keep this process running.
    stderr.destroy();
    resolve();
  }));
  const ended = Promise.withResolvers<never>();
  ended.promise.catch(() => {});
  let log = '';
  stderr.setEncoding('utf8').on('data', (text: string) => { log = (log + text).slice(-2000); });
  stderr.on('close', () => ended.reject(new Error(`${command.join(' ')} ended: ${log}`)));
  return {
    input,
    output,
    /** Rejects with what the program wrote to stderr, once it ends. */
    ended: ended.promise,
    stop() {
      stdin.end();
      return exited;
    },
  };
}

/**
 * Watches a test scratch folder so any detached servers recorded in `server.json` under it are stopped and the folder
 * is removed when `stop` is called or the test process exits unexpectedly.
 */
export function guardScratch(folder: string) {
  const child = spawn(process.execPath, ['-e', GUARD_SCRATCH_SCRIPT, folder], {
    detached: true,
    stdio: ['pipe', 'ignore', 'ignore'],
  });
  const [stdin] = child.stdio as any[];
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  return {
    stop() {
      stdin.end();
      return exited;
    },
  };
}

/** A terminal as `hc` lists it. */
export const terminal = (address: string, cwd: string, status: object | null, statusMs = Date.now()) =>
  ({ address, cwd: '/', foreground: { cwd, name: 'agent' }, status, status_ms: statusMs });

/**
 * Puts an `hc` and a `herdr-app` in `folder`, in place of the ones of the user. `hc events` prints what `say` gets,
 * from the start, and does not end by itself.
 */
export function fakeHerdr(folder: string) {
  const [events, starts, focused, runs, gets] = ['hc.events', 'hc.starts', 'herdr-app.calls', 'hc.runs', 'hc.gets'].map((name) => join(folder, name));
  for (const file of [events, starts, focused, runs, gets]) writeFileSync(file, '');
  writeFileSync(join(folder, 'hc'), `#!/bin/sh
if [ "$1" = events ]; then echo "$$ $*" >> '${starts}'; exec tail -n +1 -f '${events}'; fi
cd '${folder}'
if [ -f hc.down ]; then exit 1; fi
if [ "$1 $2" = "ls --json" ]; then
  if [ -f hc.children ]; then cat hc.children; else echo '{"terminals":[]}'; fi
  exit
fi
if [ "$1" = ls ]; then
  if [ -f "hc.$3" ]; then echo '{"terminals":[{"address":"t9"}]}'; else echo '{"terminals":[]}'; fi
  exit
fi
if [ "$1" = run ]; then
  # The call counts once the terminal is there, so that a test can then change what it says.
  if [ ! -f hc.refusal ]; then
    for arg; do case "$arg" in ea.desk=*) touch "hc.$arg";; esac; done
    echo '{"address":"t9","state":"live","status":null,"foreground":{"name":"zsh"}}' > hc.t9.json
  fi
  { printf '%s\\037' "$@"; echo; } >> hc.runs
  if [ -f hc.refusal ]; then cat hc.refusal >&2; exit 1; fi
  cat hc.t9.json
  exit
fi
if [ "$1" = kill ]; then rm -f hc."$2".json hc.ea.desk=*; exit; fi
if [ "$1" = get ]; then
  # The answer is what holds now, however late it comes.
  if [ -f "hc.$2.slow" ]; then late=$(cat "hc.$2.slow"); rm "hc.$2.slow"; json=$(cat "hc.$2.json"); echo "$2" >> hc.gets
    if [ "$late" = held ]; then while [ -f hc ] && [ ! -f hc.released ]; do sleep 0.05; done; else sleep "$late"; fi
    echo "$json"; touch hc.late; exit; fi
  echo "$2" >> hc.gets
fi
if [ ! -f "hc.$2.json" ]; then exit 3; fi
cat "hc.$2.json"
`, { mode: 0o755 });
  writeFileSync(join(folder, 'herdr-app'), `#!/bin/sh\necho "$*" >> '${focused}'\n`, { mode: 0o755 });
  const lines = (file: string) => readFileSync(file, 'utf8').split('\n').filter(Boolean);
  const say = (line: unknown) => appendFileSync(events, `${typeof line === 'string' ? line : JSON.stringify(line)}\n`);
  let seq = 1;
  const event = (type: string, address: string, data: object = {}) =>
    say({ jsonrpc: '2.0', method: 'event', params: { seq: ++seq, terminal: address, type, data } });
  return {
    say,
    snapshot: (...terminals: object[]) => say({ channel: null, seq, terminals }),
    event,
    status: (address: string, status: object | null, statusMs = Date.now()) =>
      event('status', address, { status, status_ms: statusMs }),
    /** What `hc get` answers for a terminal. */
    place: (address: string, cwd: string, status: object | null = null) =>
      writeFileSync(join(folder, `hc.${address}.json`), JSON.stringify({ state: 'live', ...terminal(address, cwd, status) })),
    /** Whether `hc get` finds a terminal. */
    isPlaced: (address: string) => existsSync(join(folder, `hc.${address}.json`)),
    /** The process id and the arguments of each `hc events` so far. */
    starts: () => lines(starts).map((line) => ({ pid: Number(line.split(' ')[0]), args: line.split(' ').slice(1).join(' ') })),
    focused: () => lines(focused),
    /** The terminal of each `hc get` so far. */
    gets: () => lines(gets),
    /** Makes the next `hc get` of a terminal answer late, with what holds when it is asked. */
    slowGet: (address: string, seconds = 2) => writeFileSync(join(folder, `hc.${address}.slow`), String(seconds)),
    /** Holds the next `hc get` of a terminal, with what holds when it is asked, until the function that this returns is called. */
    holdGet(address: string) {
      writeFileSync(join(folder, `hc.${address}.slow`), 'held');
      return () => writeFileSync(join(folder, 'hc.released'), '');
    },
    /** Whether a late answer has gone out. */
    lateGet: () => existsSync(join(folder, 'hc.late')),
    /** Makes `hc get` of a terminal fail. */
    unplace: (address: string) => rmSync(join(folder, `hc.${address}.json`)),
    /** The arguments of each `hc run` so far. The terminal it starts is `t9`. */
    runs: () => lines(runs).map((line) => line.split('\x1f').slice(0, -1)),
    /** What `hc get` says of the terminal that `hc run` started. */
    started: (facts: object) =>
      writeFileSync(join(folder, 'hc.t9.json'), JSON.stringify({ address: 't9', state: 'live', status: null, foreground: { name: 'zsh' }, ...facts })),
    /** Makes `hc run` fail with these words, or work again. */
    refuseRuns: (message: string | null) =>
      message === null
        ? rmSync(join(folder, 'hc.refusal'))
        : writeFileSync(join(folder, 'hc.refusal'), JSON.stringify({ error: { kind: 'spawn_failed', message } })),
    /** Makes these the live terminals of `hc ls`. */
    listed: (...terminals: object[]) => writeFileSync(join(folder, 'hc.children'), JSON.stringify({ terminals })),
    /** Makes every `hc` but `hc events` fail. */
    down: () => writeFileSync(join(folder, 'hc.down'), ''),
  };
}

/** One answer in the log of a Claude Code session, with this many tokens in its context. */
export const reply = (tokens: number) => ({
  type: 'assistant',
  message: { usage: { input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: tokens, output_tokens: 0 } },
});

/** The files that Claude Code keeps in the home folder `user`. The process of a test stands in for a session. */
export function claude(user: string) {
  const [sessions, project] = ['sessions', 'projects/-projects-shop'].map((name) => join(user, '.claude', name));
  for (const folder of [sessions, project]) mkdirSync(folder, { recursive: true });
  return {
    /** Makes `sessionId` the session of a process. */
    is: (sessionId: string, pid = process.pid) => writeFileSync(join(sessions, `${pid}.json`), JSON.stringify({ pid, sessionId })),
    /** Adds entries to the log of a session, and returns its path. */
    log(sessionId: string, ...entries: object[]) {
      const path = join(project, `${sessionId}.jsonl`);
      appendFileSync(path, entries.map((entry) => `${JSON.stringify(entry)}\n`).join(''));
      return path;
    },
  };
}

export type Pages = {
  /** Makes a folder for a repository, which Claude Code trusts unless told otherwise. */
  repository(name: string, options?: { trusted?: boolean }): string;
  /** The folder that the server takes for the home folder of the user. */
  userHome: string;
  /** The notebook of the user. */
  notebook: string;
  /** The Herdr that the server follows. */
  herdr: ReturnType<typeof fakeHerdr>;
  /** Pushes a round to the grill `name`, with extra push fields (such as `agentPane`), and returns the address of the grill. */
  round(name: string, round: object, tenant?: string, extra?: Record<string, unknown>): Promise<string>;
  /** Ends the grill `name`, as its agent does. */
  done(name: string): Promise<void>;
  /** Closes the first round of the grill `name`, as its agent does when the user answered in the chat. */
  close(name: string): Promise<void>;
  /** Pushes a brief to the desk `name` and returns the address of the desk. */
  brief(name: string, ...workstreams: object[]): Promise<string>;
  /** Pushes a brief to the desk `name` with extra push fields (such as `agentPane`) or a `summary` and returns its address. */
  briefWith(name: string, extra: Record<string, unknown>, ...workstreams: object[]): Promise<string>;
  /** Pushes a brief for a specific tenant and returns the address of the desk. */
  briefIn(tenant: string, name: string, ...workstreams: object[]): Promise<string>;
  /** Writes in a conversation of the desk `name`, as the commands of an EA do. */
  write(name: string, entry: object): Promise<void>;
  /** The folder of the desk `name`. */
  folder(name: string): string;
  /** What the server saved for one question of the first round of the grill `name`. */
  draft(name: string, question: string): { selected: string[]; notes: string };
  /** What the server saved for submission `n` (default 1) of the desk `name`. */
  submission(name: string, n?: number): { brief: number; submission: any };
};

/**
 * Starts a server for one test, on a free port, with a home and an `open` that touch nothing of the user.
 * Tests that run at once must not share one: each would move the lists and get the news of the others.
 * Without the `env` of a fake Linear or a fake Slack, a server has nowhere to ask and no key.
 */
export async function startPages(t: TestContext, env: Record<string, string> = {}): Promise<Pages> {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'page-harness-')));
  const home = join(scratch, 'home');
  symlinkSync('/usr/bin/true', join(scratch, 'open'));
  const [userHome, notebook] = ['user', 'notebook'].map((name) => join(scratch, name));
  for (const folder of [userHome, notebook]) mkdirSync(folder);
  symlinkSync('/usr/bin/true', join(scratch, 'claude'));
  const herdr = fakeHerdr(scratch);
  const server = guard(scratch, [process.execPath, join(import.meta.dirname, '..', 'agent-pages', 'serve.mts')], {
    ...process.env,
    HOME: userHome,
    AI_NOTEBOOK_PATH: notebook,
    AGENT_PAGES_HOME: home,
    AGENT_PAGES_HOST: '127.0.0.1',
    AGENT_PAGES_URL: '',
    AGENT_PAGES_PORT: '0',
    AGENT_PAGES_LINEAR_URL: 'http://127.0.0.1:9/',
    AGENT_PAGES_LINEAR_SECRET: '',
    AGENT_PAGES_SLACK_URL: 'http://127.0.0.1:9/',
    AGENT_PAGES_SLACK_SECRET: '',
    PATH: `${scratch}:${process.env.PATH}`,
    ...env,
  });
  cleanUp(t, server.stop);
  let death: Error | undefined;
  server.ended.catch((err) => { death = err; });
  await until(() => {
    if (death) throw death;
    return existsSync(join(home, 'server.json'));
  }, true);
  const { port, token } = JSON.parse(readFileSync(join(home, 'server.json'), 'utf8'));
  const root = `http://127.0.0.1:${port}/${token}/`;

  // It does not push with the command-line tools: one that is cut off can start a new server, which nothing would stop.
  async function post(path: string, body: object) {
    const res = await fetch(root + path, { method: 'POST', body: JSON.stringify(body) });
    assert.equal(res.status, 200, await res.text());
  }
  const dir = (name: string) => join(scratch, name);
  const defaultTenant = '/projects/shop';
  const pushBrief = async (tenant: string, name: string, workstreams: object[], { summary = 'All is well.', ...extra }: Record<string, unknown> = {}) => {
    const brief = { title: name, asOf: '2026-01-02T03:04:05Z', summary, workstreams };
    await post('ea/api/push', { dir: dir(name), tenant, ...extra, brief });
    return `${root}${tenantPath(tenant)}ea/${dirId(dir(name))}/`;
  };
  const trusted: Record<string, object> = {};
  return {
    herdr,
    userHome,
    notebook,
    repository(name, { trusted: isTrusted = true } = {}) {
      const folder = join(userHome, 'code', name);
      mkdirSync(folder, { recursive: true });
      trusted[folder] = { hasTrustDialogAccepted: isTrusted };
      writeFileSync(join(userHome, '.claude.json'), JSON.stringify({ projects: trusted }));
      return folder;
    },
    async round(name, round, tenant = defaultTenant, extra = {}) {
      await post('api/push', { dir: dir(name), topic: name, tenant, ...extra, round: { title: name, ...round } });
      return `${root}${tenantPath(tenant)}#${dirId(dir(name))}`;
    },
    done(name) {
      claimRound(dir(name));
      return post('api/done', { session: dirId(dir(name)) });
    },
    close: (name) => post('api/close', { session: dirId(dir(name)), round: 1 }),
    brief: (name, ...workstreams) => pushBrief(defaultTenant, name, workstreams),
    briefWith: (name, extra, ...workstreams) => pushBrief(defaultTenant, name, workstreams, extra),
    briefIn: (tenant, name, ...workstreams) => pushBrief(tenant, name, workstreams),
    write: (name, entry) => post('ea/api/entry', { dir: dir(name), ...entry }),
    folder: dir,
    draft: (name, question) =>
      JSON.parse(readFileSync(join(dir(name), 'rounds', '1.json'), 'utf8')).questions
        .find((q: { id: string }) => q.id === question).draft,
    submission: (name, n = 1) =>
      JSON.parse(readFileSync(join(dir(name), 'submissions', `${n}.json`), 'utf8')),
  };
}

/**
 * What happens to a request: the server never sees it (`lost-request`), the server takes it but the page gets no
 * answer (`lost-reply`), it waits until `end()` (`hold`), its answer does (`hold-reply`), or the page gets this HTTP status.
 */
export type Outcome = 'lost-request' | 'lost-reply' | 'hold' | 'hold-reply' | number;
const NAMED_OUTCOMES = new Set(['lost-request', 'lost-reply', 'hold', 'hold-reply']);

/** Rejects typos like `'hang'` up front instead of letting CDP fail silently on the first request. */
export function assertOutcome(outcome: unknown): asserts outcome is Outcome {
  if (typeof outcome === 'string' && NAMED_OUTCOMES.has(outcome)) return;
  if (typeof outcome === 'number' && Number.isInteger(outcome) && outcome >= 100 && outcome <= 599) return;
  throw new TypeError(`invalid fault outcome: ${JSON.stringify(outcome)}`);
}
export type Fault = {
  /** Waits until the first request has met the outcome. */
  hit(): Promise<void>;
  /** Lets every request through again, the held ones too. */
  end(): void;
};

export type Page = {
  /** Runs `fn` in the page. It cannot see variables of the test, so pass them as `args`. */
  eval<A extends unknown[], T>(fn: (...args: A) => T, ...args: A): Promise<Awaited<T>>;
  until<A extends unknown[], T>(fn: (...args: A) => T, expected: Awaited<T>, ...args: A): Promise<void>;
  /** The text of each visible element that matches. */
  texts(selector: string): Promise<string[]>;
  value(selector: string): Promise<string>;
  /** Clicks with the mouse on the first visible match, or on the one with exactly this text. */
  click(selector: string, text?: string): Promise<void>;
  /** Taps with a finger like `click`, or `offset` pixels away from the centre. */
  tap(selector: string, text?: string, offset?: { x?: number; y?: number }): Promise<void>;
  /** Moves two fingers apart over the first visible match. */
  pinch(selector: string): Promise<void>;
  /** Drags from one visible element to another with real mouse or touch input. */
  drag(fromSelector: string, toSelector: string, options?: { touch?: boolean; steps?: number; hold?: boolean; longPressMs?: number }): Promise<{ release(): Promise<void> }>;
  /** Presses a keyboard key with optional modifiers. */
  press(key: string, options?: { alt?: boolean }): Promise<void>;
  /** Reloads the current page and waits for it to reconnect and draw. */
  reload(): Promise<void>;
  /** Types into whatever has the focus, one key at a time. */
  type(text: string): Promise<void>;
  /** Applies to the next `times` requests whose address has `path` at its `api/`, like `api/draft`, or for `stream`. */
  fault(path: string, outcome: Outcome, times?: number): Fault;
  /** Waits until no request but the event stream is on its way. A fault that comes later cannot stop an answer to one that is. */
  idle(): Promise<void>;
  /** Number of EventSource connections opened by this tab so far. */
  eventSourceCount(): number;
  /** Closes this tab cleanly (without disposing a shared browser context). */
  close(): Promise<void>;
  /** Browser context id, so another tab can open inside the same storage/BroadcastChannel partition. */
  contextId: string;
};

export type Browser = {
  /**
   * Opens a page in its own context (or inside `context`'s shared browser context) and closes it after the test.
   * `before` runs in the page ahead of its scripts. Pages move nothing unless `motion` is set. With `touch` the
   * page takes the sizes that it has for a finger; the clicks stay those of a mouse.
   */
  page(t: TestContext, url: string, options?: { width?: number; height?: number; context?: Page; waitForEventSource?: boolean; motion?: boolean; touch?: boolean; forcedColors?: boolean; before?: () => void }): Promise<Page>;
  stop(): Promise<void>;
};

type Send = (method: string, params?: object) => Promise<any>;
type Listener = (method: string, params: any) => void;

/** Where it is noon now, so that a time some minutes ago is of the same day, whenever the tests run. */
function zoneAtNoon(): string {
  const hour = new Date().getUTCHours();
  return hour === 12 ? 'Etc/GMT' : `Etc/GMT${hour > 12 ? '+' : ''}${hour - 12}`;
}

/** Starts Chrome without a window and with a new profile, and talks to it over a pipe, so it needs no port. */
export async function startBrowser(): Promise<Browser> {
  if (!chrome) throw new Error('no Chrome found, set CHROME_PATH');
  const profile = mkdtempSync(join(tmpdir(), 'page-harness-chrome-'));
  const { input, output, ended, stop } = guard(profile, [
    chrome, '--headless=new', '--remote-debugging-pipe', `--user-data-dir=${profile}`, '--no-first-run',
    '--no-default-browser-check', '--disable-extensions', '--disable-background-networking',
    // A server without a mouse would get the styles of a device without one. These numbers say hover and a fine pointer.
    '--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4',
    // macOS slows the renderer of a page that no window shows, and keeps a copy of Chrome from each start.
    '--disable-renderer-backgrounding', '--disable-features=MacAppCodeSignClone',
    '--disable-component-update', '--use-mock-keychain', '--password-store=basic', 'about:blank',
  ], { ...process.env, TZ: zoneAtNoon() }, { pipes: true });

  let id = 0;
  let rest = '';
  const replies = new Map<number, PromiseWithResolvers<any>>();
  const listeners = new Map<string, Listener>();
  input.on('error', () => {});
  output.setEncoding('utf8').on('data', (chunk: string) => {
    const messages = (rest + chunk).split('\0');
    rest = messages.pop()!;
    for (const { id, sessionId, method, params, error, result } of messages.map((text) => JSON.parse(text))) {
      if (!id) {
        listeners.get(sessionId)?.(method, params);
        continue;
      }
      if (error) replies.get(id)?.reject(new Error(error.message));
      else replies.get(id)?.resolve(result);
      replies.delete(id);
    }
  });
  function send(method: string, params: object = {}, sessionId?: string, ms?: number): Promise<any> {
    const reply = Promise.withResolvers<any>();
    replies.set(++id, reply);
    input.write(JSON.stringify({ id, method, params, sessionId }) + '\0');
    return within(Promise.race([reply.promise, ended]), `an answer of Chrome to ${method}`, ms);
  }
  await send('Browser.getVersion', {}, undefined, BROWSER_START_MS).catch(async (err) => {
    await stop();
    throw err;
  });

  return {
    async page(t, url, { width = 1280, height = 844, context, waitForEventSource = true, motion = false, touch = false, forcedColors = false, before } = {}) {
      const ownsContext = !context;
      const browserContextId = context
        ? context.contextId
        : (await send('Target.createBrowserContext')).browserContextId;
      const errors: string[] = [];
      let closing = false;
      let closed = false;
      const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId });
      const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
      const closeTarget = async () => {
        if (closed) return;
        closed = true;
        closing = true;
        listeners.delete(sessionId);
        await send('Target.closeTarget', { targetId }).catch(() => {});
      };
      cleanUp(t, async () => {
        closing = true;
        if (ownsContext) {
          listeners.delete(sessionId);
          await send('Target.disposeBrowserContext', { browserContextId });
        } else {
          await closeTarget();
        }
        assert.deepEqual(errors, [], 'the page threw');
      });
      if (before) {
        await send('Page.enable', {}, sessionId);
        await send('Page.addScriptToEvaluateOnNewDocument', { source: `(${before})()` }, sessionId);
      }
      return openPage(
        (method, params) => send(method, params, sessionId),
        (listener) => listeners.set(sessionId, listener),
        errors, () => closing, url, { width, height, motion, touch, forcedColors }, browserContextId, closeTarget, waitForEventSource,
      );
    },
    stop,
  };
}

/** Runs in the page. The line about the EA can come later than the rest of a brief, and moves what is below it by a part of a pixel. */
const isDrawn = () => document.querySelector('main .round, main .workstream, main .new-request, main .inbox, main .put-off li, main .put-off.empty') !== null &&
  document.querySelector('.ea-state .status')?.textContent !== '';

async function openPage(
  send: Send,
  listen: (listener: Listener) => void,
  errors: string[],
  isClosing: () => boolean,
  url: string,
  { width, height, motion, touch, forcedColors }: { width: number; height: number; motion: boolean; touch: boolean; forcedColors: boolean },
  contextId: string,
  close: () => Promise<void>,
  waitForEventSource: boolean,
): Promise<Page> {
  type Rule = { path: string; outcome: Outcome; left: number; hit(): void; held: (() => void)[] };
  const rules: Rule[] = [];
  const losing = new Map<string, Rule>();
  const connected = Promise.withResolvers<void>();
  connected.promise.catch(() => {});
  let eventSources = 0;
  /** The document that sent each request on its way, by the id of the request. */
  const underway = new Map<string, string>();
  let onEventSource = () => connected.resolve();

  function intercept({ requestId, request, responseStatusCode }: any) {
    // A page that closes or navigates takes its paused requests with it; surface any other CDP error.
    const act = (method: string, params = {}) => void send(`Fetch.${method}`, { requestId, ...params }).catch((err: unknown) => {
      if (isClosing()) return;
      const message = err instanceof Error ? err.message : String(err);
      if (/Invalid InterceptionId|Invalid state for continueInterceptedRequest|Session with given id not found|Target closed|Session closed/i.test(message)) {
        return;
      }
      errors.push(`Fetch.${method}: ${message}`);
    });
    const fail = () => act('failRequest', { errorReason: 'ConnectionReset' });
    if (responseStatusCode !== undefined) {
      const rule = losing.get(requestId);
      if (rule?.outcome === 'hold-reply') rule.held.push(() => act('continueResponse'));
      else fail();
      return rule?.hit();
    }
    const path = request.url.replace(/^.*?\/(?=api\/|stream$)/, '');
    const rule = rules.find((r) => r.left > 0 && path.startsWith(r.path));
    if (!rule) return act('continueRequest');
    rule.left -= 1;
    if (rule.outcome === 'lost-reply' || rule.outcome === 'hold-reply') {
      losing.set(requestId, rule);
      return act('continueRequest', { interceptResponse: true });
    }
    if (rule.outcome === 'hold') rule.held.push(() => act('continueRequest'));
    else if (rule.outcome === 'lost-request') fail();
    else act('fulfillRequest', { responseCode: rule.outcome, body: Buffer.from('refused').toString('base64') });
    rule.hit();
  }

  listen((method, params) => {
    if (method === 'Fetch.requestPaused') intercept(params);
    if (method === 'Network.requestWillBeSent' && params.type !== 'EventSource') underway.set(params.requestId, params.loaderId);
    if (method === 'Network.loadingFinished' || method === 'Network.loadingFailed') underway.delete(params.requestId);
    // Chrome does not always tell the end of a request that a page left behind.
    if (method === 'Page.frameNavigated' && !params.frame.parentId) {
      for (const [id, loader] of underway) if (loader !== params.frame.loaderId) underway.delete(id);
    }
    if (method === 'Network.responseReceived' && params.type === 'EventSource') {
      eventSources += 1;
      onEventSource();
    }
    if (method === 'Runtime.exceptionThrown') {
      const error = params.exceptionDetails.exception?.description ?? params.exceptionDetails.text;
      errors.push(error);
      connected.reject(new Error(`the page threw: ${error}`));
    }
  });
  await Promise.all([
    send('Page.enable'),
    send('Runtime.enable'),
    send('Network.enable'),
    send('Fetch.enable', { patterns: [{ urlPattern: '*/api/*' }, { urlPattern: '*/stream' }] }),
    send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 600 }),
    send('Emulation.setTouchEmulationEnabled', { enabled: touch }),
    // Every page acts as the one in front, so two of them can each have a focused field.
    send('Emulation.setFocusEmulationEnabled', { enabled: true }),
    send('Emulation.setEmulatedMedia', { features: [
      { name: 'prefers-reduced-motion', value: motion ? 'no-preference' : 'reduce' },
      { name: 'forced-colors', value: forcedColors ? 'active' : 'none' },
    ] }),
  ]);
  await send('Page.navigate', { url });

  /** The centre of the element, or null while it is missing, covered or moving. */
  async function target(selector: string, text?: string) {
    const element = [...document.querySelectorAll(selector)].find((e) =>
      e.checkVisibility({ visibilityProperty: true }) && (text === undefined || e.textContent!.replace(/\s+/g, ' ').trim() === text));
    if (!element) return null;
    const centre = () => {
      const { x, y, width, height } = element.getBoundingClientRect();
      return { x: x + width / 2, y: y + height / 2 };
    };
    const isOnTop = ({ x, y }: { x: number; y: number }) => {
      const top = document.elementFromPoint(x, y);
      return top !== null && (element.contains(top) || top.contains(element));
    };
    // It scrolls only when it must, because the scroll place is what some tests check.
    if (!isOnTop(centre())) element.scrollIntoView({ block: 'center', behavior: 'instant' });
    const before = centre();
    await new Promise(requestAnimationFrame);
    const now = centre();
    return isOnTop(now) && now.x === before.x && now.y === before.y ? now : null;
  }

  async function locate(selector: string, ...text: [string?]) {
    let at: Awaited<ReturnType<typeof target>> = null;
    const deadline = Date.now() + TIMEOUT_MS;
    while (!(at = await page.eval(target, selector, ...text)) && Date.now() < deadline) await sleep(POLL_MS);
    assert.ok(at, `nothing to point at: ${selector} ${text}`);
    return at;
  }

  const page: Page = {
    async eval(fn, ...args) {
      const { result, exceptionDetails } = await send('Runtime.evaluate', {
        expression: `(${fn})(...${JSON.stringify(args)})`, awaitPromise: true, returnByValue: true,
      });
      if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
      return result.value;
    },
    until: (fn, expected, ...args) => until(() => readAgain(() => page.eval(fn, ...args)), expected),
    texts: (selector) => readAgain(() => page.eval((s) =>
      [...document.querySelectorAll(s)].filter((e) => e.checkVisibility({ visibilityProperty: true })).map((e) => (e as HTMLElement).innerText.replace(/\s+/g, ' ').trim()), selector)),
    value: (selector) => page.eval((s) => (document.querySelector(s) as HTMLInputElement).value, selector),
    async click(selector, ...text) {
      const at = await locate(selector, ...text);
      for (const type of ['mousePressed', 'mouseReleased']) {
        await send('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: 1 });
      }
    },
    async tap(selector, text, { x = 0, y = 0 } = {}) {
      const at = await locate(selector, ...(text === undefined ? [] : [text]) as [string?]);
      await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: at.x + x, y: at.y + y, id: 1 }] });
      await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    },
    async pinch(selector) {
      const { x, y } = await locate(selector);
      const fingers = (gap: number) => [{ x: x - gap, y, id: 1 }, { x: x + gap, y, id: 2 }];
      await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: fingers(20) });
      for (const gap of [40, 60, 80, 100]) await send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: fingers(gap) });
      await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    },
    async drag(fromSelector, toSelector, { touch = false, steps = 8, hold = false, longPressMs = 0 } = {}) {
      const from = await locate(fromSelector);
      const to = await locate(toSelector);
      if (touch) {
        await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: from.x, y: from.y, id: 1 }] });
        if (longPressMs > 0) await sleep(longPressMs);
        for (let i = 1; i <= steps; i += 1) {
          const t = i / steps;
          await send('Input.dispatchTouchEvent', {
            type: 'touchMove',
            touchPoints: [{ x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t, id: 1 }],
          });
        }
        const release = async () => {
          await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        };
        if (!hold) await release();
        return { release };
      }
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x, y: from.y });
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: from.x, y: from.y, button: 'left', buttons: 1, clickCount: 1 });
      for (let i = 1; i <= steps; i += 1) {
        const t = i / steps;
        await send('Input.dispatchMouseEvent', {
          type: 'mouseMoved',
          x: from.x + (to.x - from.x) * t,
          y: from.y + (to.y - from.y) * t,
          button: 'left',
          buttons: 1,
        });
      }
      const release = async () => {
        await send('Input.dispatchMouseEvent', {
          type: 'mouseReleased',
          x: to.x,
          y: to.y,
          button: 'left',
          buttons: 0,
          clickCount: 1,
        });
      };
      if (!hold) await release();
      return { release };
    },
    async press(key, { alt = false } = {}) {
      const codes: Record<string, number> = {
        Backspace: 8, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Escape: 27, Tab: 9, Enter: 13,
      };
      const modifiers = alt ? 1 : 0;
      const windowsVirtualKeyCode = codes[key] ?? 0;
      // A button takes Enter only with its character.
      await send('Input.dispatchKeyEvent', { type: key === 'Enter' ? 'keyDown' : 'rawKeyDown', ...(key === 'Enter' && { text: '\r' }), key, code: key, modifiers, windowsVirtualKeyCode });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, modifiers, windowsVirtualKeyCode });
    },
    async reload() {
      const reconnected = Promise.withResolvers<void>();
      onEventSource = () => reconnected.resolve();
      await send('Page.reload');
      await within(reconnected.promise, 'the event stream after reload');
      await page.until(isDrawn, true);
    },
    async type(text) {
      for (const key of text) {
        await send('Input.dispatchKeyEvent', { type: 'keyDown', key, text: key });
        await send('Input.dispatchKeyEvent', { type: 'keyUp', key });
      }
    },
    fault(path, outcome, times = 1) {
      assertOutcome(outcome);
      const { promise, resolve } = Promise.withResolvers<void>();
      const rule: Rule = { path, outcome, left: times, hit: resolve, held: [] };
      rules.push(rule);
      return {
        hit: () => within(promise, `a request for ${path}`),
        end() {
          rule.left = 0;
          for (const release of rule.held.splice(0)) release();
        },
      };
    },
    async idle() {
      await until(() => underway.size, 0);
      // The page reads an answer a moment after it came.
      await page.eval(() => new Promise<void>((resolve) => setTimeout(resolve)));
    },
    eventSourceCount: () => eventSources,
    close,
    contextId,
  };
  // Before this the page would miss what another page or a push changes.
  if (waitForEventSource) await within(connected.promise, 'the event stream of the page');
  await page.until(isDrawn, true);
  return page;
}

// What several test files push, and how they read it from a page.
const options = [{ label: 'Yes', description: 'do it', recommended: true }, { label: 'No', description: 'do not' }];
export const question = (id: string) => ({ id, header: id, question: `Question ${id}?`, options });
export const questions = (...ids: string[]) => ({ questions: ids.map(question) });
export const NOTES = '#q-1-a-notes';
/** The state of each item that is sent and folded. An item can say that it is sent one view before it folds, and a click then closes it. */
export const FOLDED = '.item[data-state=sent]:not([open]) .state';
export const conflict = (page: Page) => page.texts('.conflict .newer');
export const workstream = (id: string, extra = {}) => ({ id, name: id, status: 'waiting-on-you', headline: 'It waits.', ...extra });
export const action = (message: string) => ({ actions: [{ id: 'send', text: 'Send it.', message }] });
/** A question that asks for the approval of an update to a ticket. */
export const update = (comment: string, changes: object = {}) => ({
  questions: [{ id: 'update', header: 'Update SHOP-88', question: 'Post it?', draft: { ticket: 'SHOP-88', comment, from: 'In Progress', to: 'Done', ...changes } }],
});
export const decision = { questions: [{ id: 'gate', question: 'Gate?', options: [{ label: 'Yes', recommended: true }, { label: 'No' }] }] };

// These two run in the page.
export const focused = () => document.activeElement?.id || document.activeElement?.className;
export const caret = () => (document.activeElement as HTMLTextAreaElement).selectionStart;

/** Presses "End grill" the second time, once the page takes it for more than a double tap. */
export async function confirmEnd(page: Page) {
  await until(() => page.texts('.ending [role=status]'), ['Press again to end. Nothing is sent.']);
  await sleep(550);
  await page.click('.ending .danger');
}

/** The place on the screen of all that a pick must not move: the parts of each item of a brief, and what stands around them. */
export const spots = () => [...document.querySelectorAll('.top h1, .requests, .item > summary, .option, .item .tools, .item textarea, #overall')]
  .map((e) => `${e.id || e.className || e.tagName} ${Math.round(e.getBoundingClientRect().top)}`);
export const threeKinds = { ...questions('a', 'b', 'c'), ...action('Hi'), concerns: [{ id: 'risk', level: 'medium', title: 'Risk', proposal: 'Rename it.' }] };
/** One answer for each item of `threeKinds`, the one in the middle of the page first. */
export const picksOfAll = ['b/Yes', 'a/Yes', 'c/No', 'send/Done', 'risk/Agree'];

export const settled = [{ id: 'gate', decision: 'Drop the retry', reason: 'It never fires.' }, { id: 'name', decision: 'Call it shop' }];
export const vetoBox = '[id="a/settled/gate/veto"]';
export const label = (page: Page) => page.texts('#send .primary');
export const vetoes = (page: Page) => page.texts('.settled li');
export const pasteFile = (page: Page, field: string) => page.eval((selector) => {
  const files = new DataTransfer();
  files.items.add(new File(['bytes'], 'shot.png', { type: 'image/png' }));
  document.querySelector(selector)!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: files, bubbles: true, cancelable: true }));
}, field);

export async function threeTenantBriefs(pages: Awaited<ReturnType<typeof startPages>>) {
  const atlas = await pages.briefIn('/projects/atlas', 'atlas-desk', workstream('routing', decision));
  const blog = await pages.briefIn('/projects/blog', 'blog-desk', workstream('posts', decision));
  const shop = await pages.briefIn('/projects/shop', 'shop-desk', workstream('checkout', decision));
  return { atlas, blog, shop };
}

/** Gives the page `brightness` and `contrast`, which work from the colours that Chrome has computed. */
export function measureColors() {
  const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
  const brightness = (...colors: string[]) => {
    for (const color of colors) { canvas.fillStyle = color; canvas.fillRect(0, 0, 1, 1); }
    const [r, g, b] = [...canvas.getImageData(0, 0, 1, 1).data].map((c) => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  /** The colours that lie over one another behind the content of `e`, from the lowest up. */
  const layers = (e: Element | null): string[] => {
    if (!e) return [];
    const { backgroundColor, backgroundImage } = getComputedStyle(e);
    return [...layers(e.parentElement), backgroundColor, ...(backgroundImage.match(/rgba?\([^)]*\)/)?.slice(0, 1) ?? [])];
  };
  const contrast = (color: string, behind: Element | null) => {
    const [dark, bright] = [brightness(...layers(behind)), brightness(...layers(behind), color)].sort((a, b) => a - b);
    return (bright + 0.05) / (dark + 0.05);
  };
  Object.assign(window, { fillOf: (selector: string) => brightness(...layers(document.querySelector(selector))), contrast });
}
declare global {
  function fillOf(selector: string): number;
  function contrast(color: string, behind: Element | null): number;
}
