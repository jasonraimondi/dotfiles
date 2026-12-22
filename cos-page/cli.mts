import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, openSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  claimSubmission,
  hasBrief,
  home,
  lanPageUrls,
  pageUrl,
  readServerInfo,
  serve,
  type ServerInfo,
  version,
} from './server.mts';

const USAGE = `usage:
  cos-page brief <dir> <file>
      Show the brief in <file> as the current brief of the desk <dir>,
      starting the server if needed. A new brief replaces the last one, and
      the notes the user has typed stay on every item whose id still exists.
  cos-page wait <dir> [--timeout seconds]
      Print the oldest submission no other wait has printed, as JSON, once
      there is one (exit 0). Exit 2 if the timeout passes first.
  cos-page open <dir>
      Open the desk's page in the browser.
  cos-page stop
      Stop the server.
  cos-page serve
      Run the server in the foreground; brief and open start it for you.`;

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
    body === undefined ? undefined : { method: 'POST', body: JSON.stringify(body) },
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

function deskDir(arg: string): string {
  const dir = resolve(arg);
  if (!hasBrief(dir)) throw new Error(`no brief in ${dir}`);
  return dir;
}

async function brief(args: string[]): Promise<number> {
  const [dirArg, file] = positional(args, 2);
  const dir = resolve(dirArg);
  let content: unknown;
  try {
    content = JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    throw new Error(`can't read ${file}: ${(err as Error).message}`);
  }
  const info = await ensureServer();
  const { tabs } = await api(info, 'push', { dir, brief: content });
  const url = pageUrl(info, dir);
  console.log(url);
  for (const lan of lanPageUrls(info, dir)) console.log(`On the LAN: ${lan}`);
  if (tabs !== 0) {
    console.log('The page is already open; it shows the new brief.');
  } else if (openInBrowser(url)) {
    console.log('Opened the page in a new tab.');
  } else {
    console.log("Couldn't open a browser: ask the user to open the URL.");
  }
  return 0;
}

async function wait(args: string[]): Promise<number> {
  const timeout = flag(args, '--timeout');
  const [dirArg] = positional(args, 1);
  const seconds = timeout === undefined ? Infinity : Number(timeout);
  if (Number.isNaN(seconds)) throw new UsageError('--timeout takes seconds');
  const dir = deskDir(dirArg);
  const deadline = Date.now() + seconds * 1000;
  for (;;) {
    const submission = claimSubmission(dir);
    if (submission) {
      console.log(JSON.stringify(submission, null, 2));
      return 0;
    }
    if (Date.now() >= deadline) {
      console.error('nothing submitted yet');
      return 2;
    }
    await sleep(POLL_MS);
  }
}

async function open(args: string[]): Promise<number> {
  const [dirArg] = positional(args, 1);
  const dir = deskDir(dirArg);
  const url = pageUrl(await ensureServer(), dir);
  if (!openInBrowser(url)) console.log(`Open ${url}`);
  return 0;
}

async function main(argv: string[]): Promise<number> {
  const [command, ...args] = argv;
  switch (command) {
    case 'brief':
      return await brief(args);
    case 'wait':
      return await wait(args);
    case 'open':
      return await open(args);
    case 'stop': {
      positional(args, 0);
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
  console.error(`cos-page: ${(err as Error).message}`);
  if (err instanceof UsageError) console.error(USAGE);
  process.exit(err instanceof UsageError ? 64 : 1);
}
