import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, openSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { home, pageUrl, pageUrls, readServerInfo, type ServerInfo, version } from './store.mts';

const START_TIMEOUT_MS = 5_000;
const POLL_MS = 250;

export class UsageError extends Error {}

export function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  if (i === -1) return undefined;
  const value = args[i + 1];
  if (value === undefined) throw new UsageError(`${name} needs a value`);
  args.splice(i, 2);
  return value;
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

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Calls `check` until it gives an exit code, or returns 2 once `--timeout` seconds pass. */
export async function poll(
  timeout: string | undefined,
  pending: string,
  check: () => number | undefined,
): Promise<number> {
  const seconds = timeout === undefined ? Infinity : Number(timeout);
  if (Number.isNaN(seconds)) throw new UsageError('--timeout takes seconds');
  const deadline = Date.now() + seconds * 1000;
  for (;;) {
    const code = check();
    if (code !== undefined) return code;
    if (Date.now() >= deadline) {
      console.error(pending);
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
  if (!res.ok) throw new Error(await res.text());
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

async function stopServer(info: ServerInfo): Promise<void> {
  await call(info, 'api/stop', {}).catch(() => {});
  const deadline = Date.now() + START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    try {
      await call(info, 'api/ping');
    } catch {
      return;
    }
    await sleep(100);
  }
}

/** Returns the running server, replacing one that runs older code. */
export async function ensureServer(): Promise<ServerInfo> {
  const current = version();
  const live = await running();
  if (live?.version === current) return live;
  if (live) await stopServer(live);

  mkdirSync(home(), { recursive: true });
  const log = openSync(join(home(), 'serve.log'), 'a');
  spawn(process.execPath, [join(import.meta.dirname, 'serve.mts')], {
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
      process.exit(await commands[command](args));
    } else {
      throw new UsageError(command ? `unknown command ${command}` : 'no command');
    }
    process.exit(0);
  } catch (err) {
    console.error(`${name}: ${(err as Error).message}`);
    if (err instanceof UsageError) console.error(usage);
    process.exit(err instanceof UsageError ? 64 : 1);
  }
}
