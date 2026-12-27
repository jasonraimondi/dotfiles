import { execFileSync } from 'node:child_process';
import {
  closeSync,
  existsSync,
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

export type LiveWaiter = { pid: number; agentPane?: AgentPane };

type WaiterRecord = { startedAt: string; agentPane?: AgentPane };

const waitersOf = (dir: string) => join(home(), 'waiters', dirId(dir));

/** Linux works a start time out from the boot time, which can put it a second or so late. */
const START_TOLERANCE_MS = 2_000;
const LOCK_TIMEOUT_MS = 5_000;
const TERM_TIMEOUT_MS = 2_000;
const KILL_TIMEOUT_MS = 500;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function waiterPids(folder: string): number[] {
  if (!existsSync(folder)) return [];
  return readdirSync(folder)
    .filter((f) => /^\d+\.json$/.test(f))
    .map((f) => Number.parseInt(f, 10))
    .sort((a, b) => a - b);
}

/** Formats a live waiter for human-readable status and error messages. */
export const formatWaiter = ({ pid, agentPane }: LiveWaiter): string =>
  `pid ${pid}${agentPane?.id ? ` (${agentPane.id})` : ''}`;

/** Records that this process waits on a desk or session, until it exits. Only SIGKILL leaves the record behind. */
export function recordWaiter(dir: string): void {
  const path = join(waitersOf(dir), `${process.pid}.json`);
  const agentPane = detectPane(process.env);
  process.once('exit', () => rmSync(path, { force: true }));
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    process.once(signal, () => process.exit(128 + constants.signals[signal]));
  }
  writeJson(path, { startedAt: new Date().toISOString(), ...(agentPane && { agentPane }) });
}

/** The live waits that run on a desk or session now, sweeping any dead or PID-reused records left behind. */
export function liveWaiters(dir: string): LiveWaiter[] {
  const folder = waitersOf(dir);
  const live: LiveWaiter[] = [];
  for (const pid of waiterPids(folder)) {
    const file = join(folder, `${pid}.json`);
    const record = readJson(file) as WaiterRecord | null;
    const alive = Boolean(record?.startedAt) && isAlive(pid) && (() => {
      // A process younger than the record has reused the pid of a wait that was killed.
      const started = processStart(pid);
      return started === null || started <= Date.parse(record!.startedAt) + START_TOLERANCE_MS;
    })();
    if (!alive) {
      try { rmSync(file, { force: true }); } catch {}
      continue;
    }
    const pane = record?.agentPane && typeof record.agentPane.id === 'string' ? record.agentPane : undefined;
    live.push(pane ? { pid, agentPane: pane } : { pid });
  }
  return live;
}

async function withWaiterLock<T>(folder: string, fn: () => Promise<T>): Promise<T> {
  mkdirSync(folder, { recursive: true });
  const lockPath = join(folder, 'waiter.lock');
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  for (;;) {
    try {
      const fd = openSync(lockPath, 'wx', 0o600);
      try {
        writeSync(fd, `${process.pid}\n`);
      } finally {
        closeSync(fd);
      }
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      let stale = false;
      try {
        const text = readFileSync(lockPath, 'utf8').trim();
        const pid = Number.parseInt(text, 10);
        if (Number.isInteger(pid) && pid > 0) {
          stale = !isAlive(pid);
        } else {
          stale = Date.now() - statSync(lockPath).mtimeMs > 2_000;
        }
      } catch {
        continue;
      }
      if (stale) {
        try { unlinkSync(lockPath); } catch {}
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
      if (readFileSync(lockPath, 'utf8').trim() === String(process.pid)) unlinkSync(lockPath);
    } catch {}
  }
}

async function terminateWaiters(folder: string, waiters: LiveWaiter[]): Promise<void> {
  for (const { pid } of waiters) {
    try { process.kill(pid, 'SIGTERM'); } catch {}
  }
  const waitGone = async (timeoutMs: number) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline && waiters.some(({ pid }) => isAlive(pid))) {
      await sleep(25);
    }
  };
  await waitGone(TERM_TIMEOUT_MS);
  for (const { pid } of waiters) {
    if (isAlive(pid)) {
      try { process.kill(pid, 'SIGKILL'); } catch {}
    }
  }
  await waitGone(KILL_TIMEOUT_MS);
  for (const { pid } of waiters) {
    try { rmSync(join(folder, `${pid}.json`), { force: true }); } catch {}
  }
}

/**
 * Registers this process as the waiter on `dir`, refusing when another wait is already running
 * unless `replace` is true (in which case the old waiter process(es) are terminated first).
 */
export async function acquireWaiter(
  dir: string,
  options: { replace: boolean; target: 'desk' | 'session' },
): Promise<void> {
  const folder = waitersOf(dir);
  await withWaiterLock(folder, async () => {
    const existing = liveWaiters(dir).filter((w) => w.pid !== process.pid);
    if (existing.length > 0) {
      if (!options.replace) {
        throw new Error(
          `a wait already runs on this ${options.target}: ${existing.map(formatWaiter).join(', ')}; pass --replace to take over`,
        );
      }
      await terminateWaiters(folder, existing);
    }
    recordWaiter(dir);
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

/** When a process started, or null where `ps` cannot say, as in a sandbox. */
function processStart(pid: number): number | null {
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
