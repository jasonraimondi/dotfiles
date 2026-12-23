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

export function hasWaiter(dir: string): boolean {
  const folder = waitersOf(dir);
  return numbered(folder).some((pid) => {
    const record = readJson(join(folder, `${pid}.json`)) as { startedAt: string } | null;
    const started = processStart(pid);
    // A process younger than the record has reused the pid of a wait that was killed.
    return record !== null && started !== null && started <= Date.parse(record.startedAt);
  });
}

function processStart(pid: number): number | null {
  try {
    const started = execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], {
      encoding: 'utf8',
      env: { ...process.env, LC_ALL: 'C' },
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return Date.parse(started);
  } catch {
    return null;
  }
}
