import { closeSync, constants, createReadStream, fstatSync, openSync, readFileSync, readSync, realpathSync, statSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { dirname, extname, join } from 'node:path';
import { pipeline } from 'node:stream';

const MAX_JSON_BYTES = 1024 * 1024;
export const MAX_TEXT_FILE_BYTES = 2 * 1024 * 1024;

/** Reads a regular file up to `maxBytes`, refusing directories, FIFOs, and oversized files. */
export function readRegularFile(path: string, maxBytes = MAX_TEXT_FILE_BYTES): Buffer {
  // O_NONBLOCK prevents opening a named pipe from blocking the event loop.
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const info = fstatSync(fd);
    if (!info.isFile()) throw new Error('not a regular file');
    if (info.size > maxBytes) throw new Error(`file is over ${maxBytes} bytes`);
    const chunks: Buffer[] = [];
    let total = 0;
    const buf = Buffer.allocUnsafe(Math.min(Math.max(info.size, 4096), 65_536));
    for (;;) {
      const want = Math.min(buf.length, maxBytes + 1 - total);
      const n = readSync(fd, buf, 0, want, null);
      if (n === 0) break;
      total += n;
      if (total > maxBytes) throw new Error(`file is over ${maxBytes} bytes`);
      chunks.push(Buffer.from(buf.subarray(0, n)));
    }
    return chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, total);
  } finally {
    closeSync(fd);
  }
}

/** The images a page shows. An SVG can hold a script, so it is not one of them. */
export const IMAGE_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
};

/** The sounds and videos that an agent can show. */
export const MEDIA_TYPES: Record<string, string> = {
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.mp4': 'video/mp4',
};

export class HttpError extends Error {
  status: number;
  data?: Record<string, unknown>;
  constructor(status: number, message: string, data?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

/** Something an agent or the page sent does not have the right form. */
export class InputError extends HttpError {
  constructor(message: string) {
    super(400, message);
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let over = false;
    req.on('data', (chunk: Buffer) => {
      if (over) return;
      size += chunk.length;
      if (size > limit) {
        over = true;
        req.pause();
        reject(new HttpError(413, `body is over ${limit} bytes`));
      } else chunks.push(chunk);
    });
    req.on('end', () => { if (!over) resolve(Buffer.concat(chunks)); });
    req.on('error', (err) => { if (!over) reject(err); });
  });
}

export async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const body = await readBody(req, MAX_JSON_BYTES);
  let value: unknown;
  try {
    value = JSON.parse(body.toString('utf8'));
  } catch {
    throw new InputError('body is not JSON');
  }
  if (!isRecord(value)) throw new InputError('body is not a JSON object');
  return value;
}

/** Only a page that this server served may start a program, so unlike for other writes a missing origin is refused too. The server has checked that it matches. */
export const fromPage = ({ headers }: IncomingMessage) => headers.origin !== undefined;

export function sendJson(res: ServerResponse, value: unknown, headers?: Record<string, string>, status = 200): void {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers });
  res.end(JSON.stringify(value));
}

export function sendText(
  res: ServerResponse,
  status: number,
  text: string | Buffer,
  headers?: Record<string, string>,
): void {
  res.writeHead(status, {
    'content-type': 'text/plain; charset=utf-8',
    'x-content-type-options': 'nosniff',
    ...headers,
  });
  res.end(text);
}

/** Sends the handoff document as it is now. It can be gone since an agent named it. */
export function sendHandoff(res: ServerResponse, path: string | null | undefined): void {
  let bytes: Buffer;
  try {
    if (!path) throw new Error('not a file');
    bytes = readRegularFile(path);
  } catch {
    throw new HttpError(404, 'no handoff');
  }
  res.writeHead(200, {
    'content-type': 'text/plain; charset=utf-8',
    'x-content-type-options': 'nosniff',
    'cache-control': 'no-store',
  });
  res.end(bytes);
}

export function sendAsset(res: ServerResponse, type: 'html' | 'javascript' | 'css', file: string, change = (text: string) => text): void {
  res.writeHead(200, {
    'content-type': `text/${type}; charset=utf-8`,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'cross-origin-resource-policy': 'same-origin',
    'referrer-policy': 'same-origin',
    'content-security-policy': "frame-ancestors 'none'; object-src 'none'; base-uri 'none'",
  });
  res.end(change(readFileSync(file, 'utf8')));
}

/** Opens a file only when it is right in `folder` once every link is followed. */
function openIn<T>(folder: string, path: string, open: (real: string) => T): { real: string; opened: T } {
  try {
    const real = realpathSync(path);
    if (dirname(real) !== realpathSync(folder)) throw new Error('outside the folder');
    // Reading a named pipe would stop the server.
    if (!statSync(real).isFile()) throw new Error('not a file');
    return { real, opened: open(real) };
  } catch {
    throw new HttpError(404, 'no such file');
  }
}

/** The first and last byte that a request asks for, or null for the whole file. A header that is not understood counts as none. */
function rangeOf({ headers }: IncomingMessage, size: number): { start: number; end: number } | null {
  const [, from, to] = /^bytes=(\d*)-(\d*)$/i.exec(headers.range ?? '') ?? [];
  // The answers have no validator that `If-Range` could match.
  if (headers['if-range'] !== undefined || (!from && !to) || (from && to && Number(from) > Number(to))) return null;
  if (!from) return { start: to === undefined || Number(to) === 0 ? size : Math.max(0, size - Number(to)), end: size - 1 };
  return { start: Number(from), end: to ? Math.min(Number(to), size - 1) : size - 1 };
}

/** Sends a sound or video, or the part of it that was asked for: Safari plays a video only from a server that sends parts. */
export function sendMediaIn(req: IncomingMessage, res: ServerResponse, folder: string, path: string): void {
  const { real, opened: { fd, size } } = openIn(folder, path, (file) => {
    const fd = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK);
    return { fd, size: fstatSync(fd).size };
  });
  const range = rangeOf(req, size);
  const headers = {
    'content-type': MEDIA_TYPES[extname(real).toLowerCase()] ?? 'application/octet-stream',
    'x-content-type-options': 'nosniff',
    'cache-control': 'no-store',
    'accept-ranges': 'bytes',
  };
  if (range && range.start >= size) {
    closeSync(fd);
    res.writeHead(416, { ...headers, 'content-range': `bytes */${size}` });
    res.end();
    return;
  }
  const { start, end } = range ?? { start: 0, end: size - 1 };
  res.writeHead(range ? 206 : 200, {
    ...headers,
    'content-length': end - start + 1,
    ...(range && { 'content-range': `bytes ${start}-${end}/${size}` }),
  });
  if (size === 0) {
    closeSync(fd);
    res.end();
    return;
  }
  // A player drops a request whenever it has enough, which is no fault.
  pipeline(createReadStream('', { fd, start, end }), res, () => {});
}

/**
 * What an HTML file of an agent may do. The sandbox gives it an origin of its own, so it reads no page, cookie or storage
 * of this server. It may have forms, or Chrome would not even tell its script of a submit, but they lead nowhere.
 */
const SHOWN_POLICY = [
  'sandbox allow-scripts allow-forms allow-modals',
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  'img-src data: blob:',
  'media-src data: blob:',
  'font-src data:',
  "form-action 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join('; ');

/** Sends an HTML file of an agent to run. Any other way to send one has to make it a download. */
export function sendHtmlIn(res: ServerResponse, folder: string, name: string): void {
  const { opened: bytes } = openIn(folder, join(folder, name), (file) => readFileSync(file));
  res.writeHead(200, {
    'content-type': 'text/html; charset=utf-8',
    'x-content-type-options': 'nosniff',
    'cache-control': 'no-store',
    'referrer-policy': 'no-referrer',
    'content-security-policy': SHOWN_POLICY,
  });
  res.end(bytes);
}

/** Sends a picture to show, and any other file to download. */
export function sendFileIn(res: ServerResponse, folder: string, path: string): void {
  const { real, opened: bytes } = openIn(folder, path, (file) => readFileSync(file));
  const type = IMAGE_TYPES[extname(real).toLowerCase()];
  res.writeHead(200, {
    'content-type': type ?? 'application/octet-stream',
    'x-content-type-options': 'nosniff',
    'cache-control': 'no-store',
    ...(type ? {} : { 'content-disposition': 'attachment' }),
  });
  res.end(bytes);
}
