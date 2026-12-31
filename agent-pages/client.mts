import { type ChildProcess, execFileSync, spawn, spawnSync } from 'node:child_process';
import { closeSync, fchmodSync, openSync, readFileSync, realpathSync, statSync, unlinkSync, writeSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { HttpError } from './http.mts';
import { requireInstalled } from './installed.mts';
import { ensureHomeDir, home, pageUrl, pageUrls, readServerInfo, type ServerInfo, version } from './store.mts';

const SERVER = join(import.meta.dirname, 'serve.mts');
const START_TIMEOUT_MS = 30_000;
const STOP_TIMEOUT_MS = 5_000;
const POLL_MS = 250;

export class UsageError extends Error {}

export function flag(args: string[], name: string): string | undefined {
  const prefix = `${name}=`;
  const eq = args.findIndex((a) => a.startsWith(prefix));
  const exact = args.indexOf(name);
  if (eq !== -1 && (exact === -1 || eq < exact)) {
    const value = args[eq].slice(prefix.length);
    args.splice(eq, 1);
    return value;
  }
  if (exact === -1) return undefined;
  const value = args[exact + 1];
  if (value === undefined || value.startsWith('--')) {
    throw new UsageError(`${name} needs a value`);
  }
  args.splice(exact, 2);
  return value;
}

export function hasFlag(args: string[], name: string): boolean {
  const i = args.indexOf(name);
  if (i === -1) return false;
  args.splice(i, 1);
  return true;
}

export function positional(args: string[], count: number): string[] {
  if (args.length !== count) throw new UsageError(`expected ${count} argument(s)`);
  return args;
}

export function readJsonFile(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    throw new Error(`can't read ${file}: ${(err as Error).message}`);
  }
}

/** Prints what a push that went through should have said. It never fails, because the agent would push again. */
export function printWarnings(warnings: () => string[]): void {
  try {
    for (const warning of warnings()) console.error(`warning: ${warning}`);
  } catch (err) {
    if (!(err instanceof HttpError)) throw err;
  }
}

function realOrResolved(path: string): string {
  const abs = resolve(path);
  try {
    return realpathSync(abs);
  } catch {
    return abs;
  }
}

function isInsideDir(target: string, parent: string): boolean {
  const rel = relative(realOrResolved(parent), realOrResolved(target));
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/** The folder whose repository owns a push: `--repo`, or the working directory unless that is in the notebook. */
export function pushFolder(repo: string | undefined): string {
  if (repo !== undefined) {
    if (repo.trim() === '') throw new UsageError('--repo needs a directory');
    const repoDir = resolve(repo);
    if (!statSync(repoDir, { throwIfNoEntry: false })?.isDirectory()) {
      throw new Error(`--repo: no directory ${repoDir}`);
    }
    return repoDir;
  }
  const notebook = process.env.AI_NOTEBOOK_PATH;
  const cwd = process.cwd();
  if (notebook && isInsideDir(cwd, notebook)) {
    throw new Error(
      `refusing to push with cwd inside $AI_NOTEBOOK_PATH (${cwd}); run from the target repository or pass --repo <path>`,
    );
  }
  return cwd;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function parseTimeout(timeout: string | undefined): number {
  if (timeout === undefined) return Infinity;
  if (timeout.trim() === '') throw new UsageError('--timeout takes a non-negative number of seconds');
  const seconds = Number(timeout);
  if (!Number.isFinite(seconds) || seconds < 0) {
    throw new UsageError('--timeout takes a non-negative number of seconds');
  }
  return seconds;
}

/** Calls `check` until it gives an exit code, or returns 2 once `--timeout` seconds pass. */
export async function poll(
  timeout: number | string | undefined,
  pending: string | (() => string),
  check: () => number | undefined | Promise<number | undefined>,
): Promise<number> {
  const seconds = typeof timeout === 'number' ? timeout : parseTimeout(timeout);
  const deadline = Date.now() + seconds * 1000;
  for (;;) {
    const code = await check();
    if (code !== undefined) return code;
    if (Date.now() >= deadline) {
      console.error(typeof pending === 'function' ? pending() : pending);
      return 2;
    }
    await sleep(POLL_MS);
  }
}

/** Calls a path below the token: a GET, or a POST when there is a body. */
export async function call(
  info: ServerInfo,
  path: string,
  body?: unknown,
): Promise<Record<string, unknown>> {
  const res = await fetch(
    pageUrl(info, path),
    body === undefined ? undefined : { method: 'POST', body: JSON.stringify(body) },
  );
  if (!res.ok) throw new HttpError(res.status, await res.text());
  return await res.json() as Record<string, unknown>;
}

async function running(): Promise<ServerInfo | null> {
  const info = readServerInfo();
  if (!info) return null;
  try {
    const ping = await call(info, 'api/ping');
    return ping.version === info.version ? info : null;
  } catch {
    return null;
  }
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

async function withStartLock<T>(fn: () => Promise<T>): Promise<T> {
  const lockPath = join(ensureHomeDir(), 'server.lock');
  const deadline = Date.now() + STOP_TIMEOUT_MS + START_TIMEOUT_MS;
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
          stale = !isPidAlive(pid);
        } else {
          const age = Date.now() - statSync(lockPath).mtimeMs;
          stale = age > 2_000;
        }
      } catch {
        // Lock disappeared between EEXIST and read; retry immediately.
        continue;
      }
      if (stale) {
        try { unlinkSync(lockPath); } catch {}
        continue;
      }
      if (Date.now() >= deadline) {
        throw new Error(`timed out waiting for server startup lock ${lockPath}`);
      }
      await sleep(50);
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

async function stopServer(info: ServerInfo): Promise<void> {
  await call(info, 'api/stop', { pid: info.pid }).catch(() => {});
  const deadline = Date.now() + STOP_TIMEOUT_MS;
  while (Date.now() < deadline) {
    try {
      const ping = await call(info, 'api/ping');
      if (ping.pid !== info.pid) return;
    } catch {
      return;
    }
    await sleep(100);
  }
}

/** A server whose code does not load would leave the user with none, once the old one has stopped. */
function requireLoadable(): void {
  const { status, stderr } = spawnSync(process.execPath, [SERVER, '--check'], { encoding: 'utf8', timeout: START_TIMEOUT_MS });
  if (status === 0) return;
  const reason = stderr.split('\n    at ')[0].trim() || 'it did not end in time';
  throw new Error(`the new code of the server does not load. Nothing was sent, and the running server goes on.\n${reason}`);
}

/** Returns the running server, replacing one that runs older code. */
export async function ensureServer(): Promise<ServerInfo> {
  const current = version();
  const live = await running();
  if (live?.version === current) return live;

  return await withStartLock(async () => {
    const again = await running();
    if (again?.version === current) return again;
    requireInstalled();
    if (again) {
      requireLoadable();
      await stopServer(again);
    }

    const log = openSync(join(ensureHomeDir(), 'serve.log'), 'a', 0o600);
    let child: ChildProcess;
    try {
      try { fchmodSync(log, 0o600); } catch {}
      child = spawn(process.execPath, [SERVER], {
        detached: true,
        stdio: ['ignore', log, log],
      });
      child.unref();
    } finally {
      closeSync(log);
    }

    const deadline = Date.now() + START_TIMEOUT_MS;
    for (;;) {
      const over = child.exitCode !== null || child.signalCode !== null || Date.now() >= deadline;
      const info = await running();
      // The code can change while the server starts, and then it has another version than this command.
      if (info && (info.version === current || info.pid === child.pid)) return info;
      if (over) break;
      await sleep(100);
    }
    // A server that wrote its address has begun to answer, so other processes may already use it.
    if (readServerInfo()?.pid !== child.pid) child.kill();
    throw new Error(`the server didn't start; see ${join(home(), 'serve.log')}`);
  });
}

function openInBrowser(url: string): boolean {
  try {
    execFileSync('open', [url], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

/** Opens a page the agent just changed, unless a tab already shows any page. */
export async function announce(info: ServerInfo, path: string): Promise<void> {
  let open: unknown;
  try {
    ({ open } = await call(info, 'api/tabs'));
  } catch {
    console.log('The push is saved, but the server did not say whether a page is open, so no new tab.');
    return;
  }
  if (open) console.log('A page is already open, so no new tab. It may show something else.');
  else if (openInBrowser(pageUrl(info, path))) console.log('Opened the page in a new tab.');
  else console.log("Couldn't open a browser: ask the user to open the URL.");
}

export async function openPage(path: string): Promise<void> {
  const info = await ensureServer();
  console.log((await pageUrls(info, path)).join('\n'));
  if (!openInBrowser(pageUrl(info, path))) {
    console.log("Couldn't open a browser: ask the user to open the URL.");
  }
}

/** Exits once stdout is written. `process.exit` alone cuts what a pipe has not taken yet. */
function exit(code: number): void {
  process.stdout.once('error', () => process.exit(code));
  process.stdout.write('', () => process.exit(code));
}

/** Runs one command of a page and exits with its code. `stop` and `serve` are the same for each page. */
export async function runCli(
  name: string,
  usage: string,
  commands: Record<string, (args: string[]) => number | Promise<number>>,
): Promise<void> {
  const [command, ...args] = process.argv.slice(2);
  try {
    if (command === '-h' || command === '--help') {
      console.log(usage);
    } else if (command === 'serve') {
      positional(args, 0);
      await import('./serve.mts');
      return;
    } else if (command === 'stop') {
      positional(args, 0);
      const info = await running();
      if (info) await stopServer(info);
    } else if (command !== undefined && Object.hasOwn(commands, command)) {
      return exit(await commands[command](args));
    } else {
      throw new UsageError(command ? `unknown command ${command}` : 'no command');
    }
    exit(0);
  } catch (err) {
    console.error(`${name}: ${(err as Error).message}`);
    if (err instanceof UsageError) console.error(usage);
    process.exit(err instanceof UsageError ? 64 : 1);
  }
}
