import { execFile, execFileSync } from 'node:child_process';
import {
  closeSync,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import { constants } from 'node:os';
import { join } from 'node:path';
import { type AgentPane, detectPane } from './hosts.mts';
import { dirId, home, readJson, writeJson } from './store.mts';
import { shellQuote } from './unread.mts';

/** `core` is the socket of the Herdr core that has the terminal. Each core counts its terminals from `t1`. */
export type LiveWaiter = { pid: number; startedAt: string; agentPane?: AgentPane; core?: string };

type Target = 'desk' | 'session';

type WaiterRecord = Omit<LiveWaiter, 'pid'>;

const waitersOf = (dir: string) => join(home(), 'waiters', dirId(dir));

/** Linux works a start time out from the boot time, which can put it a second or so late. */
const START_TOLERANCE_MS = 2_000;
const LOCK_TIMEOUT_MS = 5_000;
const TERM_TIMEOUT_MS = 2_000;
const KILL_TIMEOUT_MS = 500;
const HERDR_TIMEOUT_MS = 3_000;
/** The exit code with which `hc` says that it knows no such terminal. */
export const NOT_FOUND = 3;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function waiterPids(folder: string): number[] {
  if (!existsSync(folder)) return [];
  return readdirSync(folder)
    .filter((f) => /^\d+\.json$/.test(f))
    .map((f) => Number.parseInt(f, 10))
    .sort((a, b) => a - b);
}

/** Formats a live waiter for human-readable status and error messages. */
export const formatWaiter = ({ pid, agentPane }: Pick<LiveWaiter, 'pid' | 'agentPane'>): string =>
  `pid ${pid}${agentPane?.id ? ` (${agentPane.id})` : ''}`;

/** Records that this process waits on a desk or session, until it exits. Only SIGKILL leaves the record behind. */
export function recordWaiter(dir: string, target: Target): void {
  const path = join(waitersOf(dir), `${process.pid}.json`);
  const agentPane = detectPane(process.env);
  const core = process.env.HC_TERMINAL_SOCKET;
  const again = `${target === 'desk' ? 'ea-page next' : 'grill-page log'} ${shellQuote(dir)}`;
  process.once('exit', () => rmSync(path, { force: true }));
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    process.once(signal, () => {
      if (signal === 'SIGTERM') console.error(`this wait was stopped. Unless you did that, another session can have this ${target} now. If it was printing an answer, run ${again} to find that again`);
      process.exit(128 + constants.signals[signal]);
    });
  }
  writeJson(path, { startedAt: new Date().toISOString(), ...(agentPane && { agentPane }), ...(core && { core }) });
}

/**
 * Checks whether `pid` is still the waiter recorded at `startedAt`.
 * Returns `false` if the process is gone or the PID was reused by a newer process,
 * `true` if `ps` confirms the start time matches, or `null` if `ps` cannot verify it.
 */
export function matchesWaiter(pid: number, startedAt: string): boolean | null {
  const recordedMs = Date.parse(startedAt);
  if (!Number.isFinite(recordedMs) || !isAlive(pid)) return false;
  const started = processStart(pid);
  if (started === null) return null;
  return started <= recordedMs + START_TOLERANCE_MS;
}

/** The live waits that run on a desk or session now, sweeping any dead or PID-reused records left behind. */
export function liveWaiters(dir: string): LiveWaiter[] {
  const folder = waitersOf(dir);
  const live: LiveWaiter[] = [];
  for (const pid of waiterPids(folder)) {
    const file = join(folder, `${pid}.json`);
    const record = readJson(file) as WaiterRecord | null;
    const startedAt = typeof record?.startedAt === 'string' ? record.startedAt : '';
    const recordedMs = Date.parse(startedAt);
    const alive = Number.isFinite(recordedMs) && matchesWaiter(pid, startedAt) !== false;
    if (!alive) {
      try { rmSync(file, { force: true }); } catch {}
      continue;
    }
    const pane = record?.agentPane && typeof record.agentPane.id === 'string' ? record.agentPane : undefined;
    live.push({ pid, startedAt, ...(pane && { agentPane: pane }), ...(typeof record?.core === 'string' && { core: record.core }) });
  }
  return live;
}

function isStaleLock(text: string, mtimeMs: number): boolean {
  const pid = Number.parseInt(text, 10);
  if (Number.isInteger(pid) && pid > 0) return !isAlive(pid);
  return Date.now() - mtimeMs > 2_000;
}

function tryReapStaleLock(folder: string, lockPath: string, staleIno: number, staleText: string): void {
  const reapPath = join(folder, 'waiter.lock.reap');
  let fd: number;
  try {
    fd = openSync(reapPath, 'wx', 0o600);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') {
      try {
        const reapStat = statSync(reapPath);
        const reapText = readFileSync(reapPath, 'utf8').trim();
        if (isStaleLock(reapText, reapStat.mtimeMs) && statSync(reapPath).ino === reapStat.ino) {
          unlinkSync(reapPath);
        }
      } catch {}
    }
    return;
  }
  try {
    writeSync(fd, `${process.pid}\n`);
    closeSync(fd);
    const nowStat = statSync(lockPath);
    const nowText = readFileSync(lockPath, 'utf8').trim();
    if (nowStat.ino === staleIno && nowText === staleText && isStaleLock(nowText, nowStat.mtimeMs)) {
      unlinkSync(lockPath);
    }
  } catch {
    try { closeSync(fd); } catch {}
  } finally {
    try { unlinkSync(reapPath); } catch {}
  }
}

async function withWaiterLock<T>(folder: string, fn: () => Promise<T>): Promise<T> {
  mkdirSync(folder, { recursive: true });
  const lockPath = join(folder, 'waiter.lock');
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  let ownIno: number;
  for (;;) {
    try {
      const fd = openSync(lockPath, 'wx', 0o600);
      try {
        writeSync(fd, `${process.pid}\n`);
        ownIno = fstatSync(fd).ino;
      } finally {
        closeSync(fd);
      }
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      let beforeStat: ReturnType<typeof statSync>;
      let text: string;
      try {
        beforeStat = statSync(lockPath);
        text = readFileSync(lockPath, 'utf8').trim();
      } catch {
        continue;
      }
      if (isStaleLock(text, beforeStat.mtimeMs)) {
        tryReapStaleLock(folder, lockPath, beforeStat.ino, text);
        continue;
      }
      if (Date.now() >= deadline) {
        throw new Error(`timed out waiting for waiter lock ${lockPath}`);
      }
      await sleep(25);
    }
  }
  try {
    return await fn();
  } finally {
    try {
      if (statSync(lockPath).ino === ownIno && readFileSync(lockPath, 'utf8').trim() === String(process.pid)) {
        unlinkSync(lockPath);
      }
    } catch {}
  }
}

function verifiedWaiterAlive(waiter: LiveWaiter): boolean {
  const match = matchesWaiter(waiter.pid, waiter.startedAt);
  if (match === null) {
    throw new Error(
      `cannot verify start time of ${formatWaiter(waiter)}; stop pid ${waiter.pid} manually and retry`,
    );
  }
  return match;
}

async function terminateWaiters(folder: string, waiters: LiveWaiter[]): Promise<void> {
  for (const waiter of waiters) {
    if (verifiedWaiterAlive(waiter)) {
      try { process.kill(waiter.pid, 'SIGTERM'); } catch {}
    }
  }
  const waitGone = async (timeoutMs: number) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline && waiters.some((w) => matchesWaiter(w.pid, w.startedAt) === true)) {
      await sleep(25);
    }
  };
  await waitGone(TERM_TIMEOUT_MS);
  for (const waiter of waiters) {
    if (verifiedWaiterAlive(waiter)) {
      try { process.kill(waiter.pid, 'SIGKILL'); } catch {}
    }
  }
  await waitGone(KILL_TIMEOUT_MS);
  for (const waiter of waiters) {
    if (matchesWaiter(waiter.pid, waiter.startedAt) === false) {
      try { rmSync(join(folder, `${waiter.pid}.json`), { force: true }); } catch {}
    }
  }
}

/** Stops these waits on a desk. */
export const stopWaiters = (dir: string, waiters: LiveWaiter[]): Promise<void> => terminateWaiters(waitersOf(dir), waiters);

/**
 * Throws when Herdr says that the terminal of this process has ended, because nobody would read what a wait takes then.
 * While Herdr does not answer, the wait goes on. A signal has to get through in that time, or a wait that was replaced takes the answer.
 */
export async function requireTerminal(): Promise<void> {
  const terminal = process.env.HC_TERMINAL_ID;
  if (!terminal) return;
  const { status, stdout } = await new Promise<{ status: unknown; stdout: string }>((resolve) => {
    execFile('hc', ['get', terminal, '--json'], { timeout: HERDR_TIMEOUT_MS, killSignal: 'SIGKILL' }, (err, stdout) => resolve({ status: err ? err.code : 0, stdout }));
  });
  if (status !== NOT_FOUND && !(status === 0 && isFinished(stdout))) return;
  throw new Error(`this wait took nothing, because its terminal ${terminal} is gone from Herdr. If you still read this, run it again with HC_TERMINAL_ID= before the command`);
}

function isFinished(answer: string): boolean {
  try {
    return JSON.parse(answer)?.state === 'finished';
  } catch {
    return false;
  }
}

/**
 * Registers this process as the waiter on `dir`, refusing when another wait is already running
 * unless `replace` is true (in which case the old waiter process(es) are terminated first).
 */
export async function acquireWaiter(
  dir: string,
  options: { replace: boolean; target: Target },
): Promise<void> {
  const folder = waitersOf(dir);
  await withWaiterLock(folder, async () => {
    const existing = liveWaiters(dir).filter((w) => w.pid !== process.pid);
    if (existing.length > 0) {
      if (!options.replace) {
        throw new Error(
          `a wait already runs on this ${options.target}: ${existing.map(formatWaiter).join(', ')}; leave this ${options.target} to that session, or pass --replace if it is gone or is your own`,
        );
      }
      await terminateWaiters(folder, existing);
    }
    recordWaiter(dir, options.target);
  });
}

function isAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Whether a process is suspended, as with Ctrl-Z, or null where `ps` cannot say. */
export function isSuspended(pid: number): boolean | null {
  try {
    return execFileSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).startsWith('T');
  } catch {
    return null;
  }
}

/** When a process started, or null where `ps` cannot say, as in a sandbox. */
export function processStart(pid: number): number | null {
  try {
    const started = Date.parse(execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], {
      encoding: 'utf8',
      env: { ...process.env, LC_ALL: 'C' },
      stdio: ['ignore', 'pipe', 'ignore'],
    }));
    return Number.isNaN(started) ? null : started;
  } catch {
    return null;
  }
}
