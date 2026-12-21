import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, openSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  allRounds,
  answersOf,
  home,
  latestRound,
  markDelivered,
  readRound,
  readServerInfo,
  readSessions,
  roundLog,
  roundToAwait,
  serve,
  type ServerInfo,
  sessionId,
  version,
} from './server.mts';
import { detectPane } from './hosts.mts';

const USAGE = `usage:
  grill-page round <dir> <file> [--topic text]
      Show a round of questions in the session <dir>, starting the server if
      needed. While the session's latest round is still open, the questions
      are added to the bottom of it.
  grill-page wait <dir> [--timeout seconds]
      Print the round's answers as JSON once it is submitted (exit 0). A
      submitted round that no wait has printed yet comes before a newer one.
      Exit 2 if the timeout passes first, 3 if the user aborted the round,
      4 if close ended it.
  grill-page close <dir> [--note text]
      Close the latest round as answered in chat. A running wait prints the
      note and exits 4.
  grill-page done <dir> [--handoff file]
      Mark the session finished once its last round is answered. The page
      says so and links the handoff. A new round reopens the session.
  grill-page log <dir>
      Print every submitted or closed round as markdown: each question, the
      choice, notes, rejected options and the settled decisions.
  grill-page list [--open]
      Print one line per session: topic, latest round and URL. With --open,
      only sessions whose latest round waits on the user.
  grill-page open <dir>
      Open the session's page in the browser.
  grill-page stop
      Stop the server.
  grill-page serve
      Run the server in the foreground; round and open start it for you.`;

const START_TIMEOUT_MS = 5_000;
const POLL_MS = 250;

class UsageError extends Error {}

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  if (i === -1) return undefined;
  const value = args[i + 1];
  if (value === undefined) throw new UsageError(`${name} needs a value`);
  args.splice(i, 2);
  return value;
}

function positional(args: string[], count: number): string[] {
  if (args.length !== count) throw new UsageError(`expected ${count} argument(s)`);
  return args;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function api(
  info: ServerInfo,
  path: string,
  body?: unknown,
): Promise<Record<string, unknown>> {
  const res = await fetch(
    `http://127.0.0.1:${info.port}/${info.token}/api/${path}`,
    body === undefined
      ? undefined
      : { method: 'POST', body: JSON.stringify(body) },
  );
  if (!res.ok) throw new Error(await res.text());
  return await res.json() as Record<string, unknown>;
}

async function running(): Promise<ServerInfo | null> {
  const info = readServerInfo();
  if (!info) return null;
  try {
    const ping = await api(info, 'ping');
    return ping.version === info.version ? info : null;
  } catch {
    return null;
  }
}

async function stopServer(info: ServerInfo): Promise<void> {
  await api(info, 'stop', {}).catch(() => {});
  const deadline = Date.now() + START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    try {
      await api(info, 'ping');
    } catch {
      return;
    }
    await sleep(100);
  }
}

/** Returns the running server, replacing one that runs older code. */
async function ensureServer(): Promise<ServerInfo> {
  const current = version();
  const live = await running();
  if (live?.version === current) return live;
  if (live) await stopServer(live);

  mkdirSync(home(), { recursive: true });
  const log = openSync(join(home(), 'serve.log'), 'a');
  spawn(process.execPath, [fileURLToPath(import.meta.url), 'serve'], {
    detached: true,
    stdio: ['ignore', log, log],
  }).unref();

  const deadline = Date.now() + START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const info = await running();
    if (info?.version === current) return info;
    await sleep(100);
  }
  throw new Error(`the server didn't start; see ${join(home(), 'serve.log')}`);
}

function openInBrowser(url: string): boolean {
  try {
    execFileSync('open', [url], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function git(args: string[]): string | null {
  try {
    return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
      .trim() || null;
  } catch {
    return null;
  }
}

async function round(args: string[]): Promise<number> {
  const topic = flag(args, '--topic');
  const [dirArg, file] = positional(args, 2);
  let questions: unknown;
  try {
    questions = JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    throw new Error(`can't read ${file}: ${(err as Error).message}`);
  }
  const info = await ensureServer();
  const pushed = await api(info, 'push', {
    dir: resolve(dirArg),
    topic,
    cwd: process.cwd(),
    repo: git(['rev-parse', '--show-toplevel']),
    branch: git(['branch', '--show-current']),
    agentPane: detectPane(process.env),
    round: questions,
  });
  const where = pushed.appended
    ? `Added to round ${pushed.round}`
    : `Round ${pushed.round}`;
  console.log(`${where}: ${pushed.url}`);
  if (pushed.tabs !== 0) {
    console.log('The page is already open; it notifies the user.');
  } else if (openInBrowser(String(pushed.url))) {
    console.log('Opened the page in a new tab.');
  } else {
    console.log("Couldn't open a browser: ask the user to open the URL.");
  }
  return 0;
}

async function wait(args: string[]): Promise<number> {
  const timeout = flag(args, '--timeout');
  const [dirArg] = positional(args, 1);
  const dir = resolve(dirArg);
  const seconds = timeout === undefined ? Infinity : Number(timeout);
  if (Number.isNaN(seconds)) throw new UsageError('--timeout takes seconds');
  const deadline = Date.now() + seconds * 1000;
  const n = roundToAwait(dir)?.n;
  if (n === undefined) throw new Error(`no round in ${dir}`);
  for (;;) {
    const round = readRound(dir, n);
    if (round.status === 'submitted') {
      console.log(JSON.stringify(answersOf(round), null, 2));
      markDelivered(dir, round);
      return 0;
    }
    if (round.status === 'aborted') {
      console.log(JSON.stringify({ round: n, aborted: true }));
      markDelivered(dir, round);
      return 3;
    }
    if (round.status === 'closed') {
      console.log(JSON.stringify({ round: n, closed: true, note: round.closeNote ?? '' }));
      return 4;
    }
    if (Date.now() >= deadline) {
      console.error(`round ${n} is still open`);
      return 2;
    }
    await sleep(POLL_MS);
  }
}

async function close(args: string[]): Promise<number> {
  const note = flag(args, '--note');
  const [dirArg] = positional(args, 1);
  const dir = resolve(dirArg);
  const latest = latestRound(dir);
  if (!latest) throw new Error(`no round in ${dir}`);
  const info = await ensureServer();
  await api(info, 'close', { session: sessionId(dir), round: latest.n, note });
  console.log(`Closed round ${latest.n}.`);
  return 0;
}

async function done(args: string[]): Promise<number> {
  const handoff = flag(args, '--handoff');
  const [dirArg] = positional(args, 1);
  const dir = resolve(dirArg);
  if (!existsSync(dir)) throw new Error(`no session in ${dir}`);
  const info = await ensureServer();
  await api(info, 'done', {
    session: sessionId(dir),
    handoff: handoff === undefined ? undefined : resolve(handoff),
  });
  console.log('Marked the session done.');
  return 0;
}

function log(args: string[]): number {
  const [dirArg] = positional(args, 1);
  const done = allRounds(resolve(dirArg))
    .filter((r) => r.status === 'submitted' || r.status === 'closed');
  console.log(done.map(roundLog).join('\n'));
  return 0;
}

function list(args: string[]): number {
  const onlyOpen = args[0] === '--open';
  positional(args, onlyOpen ? 1 : 0);
  const info = readServerInfo();
  for (const s of readSessions()) {
    const latest = latestRound(s.dir);
    if (!latest || (onlyOpen && latest.status !== 'open')) continue;
    const where = info ? `http://127.0.0.1:${info.port}/${info.token}/#${s.id}` : s.dir;
    console.log(`${s.topic}\tround ${latest.n} ${latest.status}\t${where}`);
  }
  return 0;
}

async function open(args: string[]): Promise<number> {
  const [dirArg] = positional(args, 1);
  const dir = resolve(dirArg);
  if (!existsSync(dir)) throw new Error(`no session in ${dir}`);
  const info = await ensureServer();
  const url = `http://127.0.0.1:${info.port}/${info.token}/#${sessionId(dir)}`;
  if (!openInBrowser(url)) console.log(`Open ${url}`);
  return 0;
}

async function main(argv: string[]): Promise<number> {
  const [command, ...args] = argv;
  switch (command) {
    case 'round':
      return await round(args);
    case 'wait':
      return await wait(args);
    case 'close':
      return await close(args);
    case 'done':
      return await done(args);
    case 'log':
      return log(args);
    case 'list':
      return list(args);
    case 'open':
      return await open(args);
    case 'stop': {
      const info = await running();
      if (info) await stopServer(info);
      return 0;
    }
    case 'serve':
      positional(args, 0);
      await serve();
      return -1;
    case '-h':
    case '--help':
      console.log(USAGE);
      return 0;
    default:
      throw new UsageError(command ? `unknown command ${command}` : 'no command');
  }
}

try {
  const code = await main(process.argv.slice(2));
  if (code >= 0) process.exit(code);
} catch (err) {
  console.error(`grill-page: ${(err as Error).message}`);
  if (err instanceof UsageError) console.error(USAGE);
  process.exit(err instanceof UsageError ? 64 : 1);
}
