import { createHash } from 'node:crypto';
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { homedir, networkInterfaces } from 'node:os';
import { dirname, join } from 'node:path';

export type ServerInfo = { port: number; token: string; pid: number; version: string };

/** Named after the first page, whose saved port, token and sessions are here. */
export function home(): string {
  return process.env.AGENT_PAGES_HOME ??
    join(process.env.XDG_CACHE_HOME ?? join(homedir(), '.cache'), 'grill-page');
}

/** Changes whenever the code of any page does, so a stale server gets replaced. */
export function version(): string {
  const hash = createHash('sha256');
  const files = readdirSync(import.meta.dirname, { recursive: true, encoding: 'utf8' });
  for (const file of files.filter((f) => f.endsWith('.mts')).sort()) {
    hash.update(file).update(readFileSync(join(import.meta.dirname, file)));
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

export function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n');
  renameSync(tmp, path);
}

export const serverInfoPath = () => join(home(), 'server.json');

export const readServerInfo = () => readJson(serverInfoPath()) as ServerInfo | null;

/** The id a page gives the folder it keeps its files in. */
export function dirId(dir: string): string {
  return createHash('sha256').update(realpathSync(dir)).digest('hex').slice(0, 12);
}

type Address = Pick<ServerInfo, 'port' | 'token'>;

export const pageUrl = (info: Address, path: string, host = '127.0.0.1') =>
  `http://${host}:${info.port}/${info.token}/${path}`;

/** A page's address for other devices, one per network this machine is on. */
export const lanUrls = (info: Address, path: string) =>
  Object.values(networkInterfaces())
    .flatMap((addresses) => addresses ?? [])
    .filter((a) => a.family === 'IPv4' && !a.internal)
    .map((a) => pageUrl(info, path, a.address));
