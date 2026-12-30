import { createHash } from 'node:crypto';
import { createSocket } from 'node:dgram';
import {
  chmodSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { runtimePackages } from './installed.mts';

export type ServerInfo = { port: number; token: string; pid: number; version: string };

/** Named after the first page, whose saved port, token and sessions are here. */
export function home(): string {
  return process.env.AGENT_PAGES_HOME ??
    join(process.env.XDG_CACHE_HOME ?? join(homedir(), '.cache'), 'grill-page');
}

/** Changes whenever the code of any page or a package it runs with does, so a stale server gets replaced. */
export function version(): string {
  const hash = createHash('sha256').update(JSON.stringify(runtimePackages()));
  const files = readdirSync(import.meta.dirname, { recursive: true, encoding: 'utf8' });
  const isSource = (f: string) =>
    (f.endsWith('.mts') || f.endsWith('.mjs')) &&
    !f.startsWith('vendor/') && !f.startsWith('vendor\\');
  for (const file of files.filter(isSource).sort()) {
    hash.update(file).update(readFileSync(join(import.meta.dirname, file)));
  }
  return hash.digest('hex').slice(0, 12);
}

/** Changes whenever any browser-facing asset changes, so open tabs can reload or offer an update banner. */
export function assetVersion(): string {
  const hash = createHash('sha256');
  const files = readdirSync(import.meta.dirname, { recursive: true, encoding: 'utf8' });
  const isAsset = (f: string) =>
    (f.endsWith('.html') || f.endsWith('.js') || f.endsWith('.mjs') || f.endsWith('.css')) &&
    !f.startsWith('vendor/') && !f.startsWith('vendor\\');
  for (const file of files.filter(isAsset).sort()) {
    const full = join(import.meta.dirname, file);
    try {
      if (!statSync(full).isFile()) continue;
      hash.update(file).update(readFileSync(full));
    } catch {
      continue;
    }
  }
  return hash.digest('hex').slice(0, 12);
}

export function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

export function ensureHomeDir(): string {
  const dir = home();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try { chmodSync(dir, 0o700); } catch {}
  return dir;
}

export function writeJson(path: string, value: unknown, mode?: number): void {
  const dir = dirname(path);
  if (resolve(dir) === resolve(home())) {
    ensureHomeDir();
  } else {
    mkdirSync(dir, { recursive: true });
  }
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', mode === undefined ? undefined : { mode });
  renameSync(tmp, path);
}

export const serverInfoPath = () => join(home(), 'server.json');

export const readServerInfo = () => readJson(serverInfoPath()) as ServerInfo | null;

/** The id a page gives the folder it keeps its files in. */
export function dirId(dir: string): string {
  return createHash('sha256').update(realpathSync(dir)).digest('hex').slice(0, 12);
}

/** Fixed, so a reverse proxy can name it, and below the ports the OS hands to other programs. `AGENT_PAGES_PORT` overrides it, and 0 takes any free port. */
export const serverPort = () => Number(process.env.AGENT_PAGES_PORT ?? 7420);

type Address = Pick<ServerInfo, 'port' | 'token'>;

export const pageUrl = (info: Address, path: string, host = LOOPBACK) =>
  `http://${host}:${info.port}/${info.token}/${path}`;

const LOOPBACK = '127.0.0.1';

/**
 * The address other devices reach this machine at: the one its default route
 * leaves from, or loopback with no network. `AGENT_PAGES_HOST` overrides it.
 */
export function lanHost(): Promise<string> {
  const fixed = process.env.AGENT_PAGES_HOST;
  if (fixed) return Promise.resolve(fixed);
  return new Promise((resolve) => {
    const socket = createSocket('udp4');
    const settle = (host: string) => {
      socket.close();
      resolve(host);
    };
    socket.once('error', () => settle(LOOPBACK));
    // Connecting a UDP socket sends nothing: it only makes the OS choose the route.
    socket.connect(9, '192.0.2.1', () => settle(socket.address().address));
  });
}

/** The base address of a reverse proxy in front of the server, from `AGENT_PAGES_URL`. */
function publicBase(): string | undefined {
  const base = process.env.AGENT_PAGES_URL;
  if (!base) return undefined;
  if (/^https?:\/\/[^/]/i.test(base)) return base.replace(/\/+$/, '');
  console.error('warning: ignored AGENT_PAGES_URL, which must start with http(s)://');
  return undefined;
}

/**
 * Each address a page is served at, one per line to print. The first works on
 * the most devices and is bare, so a caller can take it as the page's address.
 */
export async function pageUrls(info: Address, path: string): Promise<string[]> {
  const base = publicBase();
  const host = await lanHost();
  const served = [['On this machine only: ', pageUrl(info, path)]];
  if (host !== LOOPBACK) served.unshift(['On this network only: ', pageUrl(info, path, host)]);
  if (base) served.unshift(['', `${base}/${info.token}/${path}`]);
  return served.map(([label, url], i) => i === 0 ? url : label + url);
}
