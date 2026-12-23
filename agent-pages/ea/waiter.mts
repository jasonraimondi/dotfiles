import { execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { constants } from 'node:os';
import { join } from 'node:path';
import { dirId, home, readJson, writeJson } from '../store.mts';
import { numbered } from './server.mts';

const waitersOf = (dir: string) => join(home(), 'waiters', dirId(dir));

/** Records that this process waits on a desk, until it exits. Only SIGKILL leaves the record behind. */
export function recordWaiter(dir: string): void {
  const path = join(waitersOf(dir), `${process.pid}.json`);
  process.once('exit', () => rmSync(path, { force: true }));
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    process.once(signal, () => process.exit(128 + constants.signals[signal]));
  }
  writeJson(path, { startedAt: new Date().toISOString() });
}

/** Linux works a start time out from the boot time, which can put it a second or so late. */
const START_TOLERANCE_MS = 2_000;

/** The pids of the waits that run on a desk now. */
export function liveWaiters(dir: string): number[] {
  const folder = waitersOf(dir);
  return numbered(folder).filter((pid) => {
    const record = readJson(join(folder, `${pid}.json`)) as { startedAt: string } | null;
    if (!record || !isAlive(pid)) return false;
    // A process younger than the record has reused the pid of a wait that was killed.
    const started = processStart(pid);
    return started === null || started <= Date.parse(record.startedAt) + START_TOLERANCE_MS;
  });
}

function isAlive(pid: number): boolean {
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
