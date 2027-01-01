// The address that opens one HTML file of an agent in a tab of its own. Its scripts can read their own address, so it
// stands outside the token and opens nothing else.
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import { HttpError, sendHtmlIn } from './http.mts';
import { folderOf } from './pictures.mts';

/** Made from the token, so that no file can make the address of another, and its own does not give the token away. */
const keyOf = (token: string, id: string, name: string) =>
  createHmac('sha256', token).update(`agent-pages shown file ${id}/${name}`).digest('hex');

/** `id` is that of the desk or session that holds the file, and `name` that of its copy. */
export const shownHref = (token: string, id: string, name: string) => `/shown/${keyOf(token, id, name)}/${id}/${name}`;

/** Finds the desk or session and the file that an address opens, or null when this server made no such address. */
export function shownBy(token: string, pathname: string): { id: string; name: string } | null {
  const [, key, id, name] = /^\/shown\/([0-9a-f]{64})\/([0-9a-f]+)\/([0-9a-f]+\.html)$/.exec(pathname) ?? [];
  if (!key || !timingSafeEqual(Buffer.from(key), Buffer.from(keyOf(token, id, name)))) return null;
  return { id, name };
}

export function sendShown(res: ServerResponse, dir: string | undefined, name: string): void {
  if (dir === undefined) throw new HttpError(404, 'no such file');
  sendHtmlIn(res, folderOf(dir), name);
}
