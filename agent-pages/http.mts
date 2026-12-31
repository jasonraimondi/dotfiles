import { closeSync, constants, fstatSync, openSync, readFileSync, readSync, realpathSync, statSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { dirname, extname } from 'node:path';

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

export function sendAsset(res: ServerResponse, type: 'html' | 'javascript' | 'css', file: string): void {
  res.writeHead(200, {
    'content-type': `text/${type}; charset=utf-8`,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'cross-origin-resource-policy': 'same-origin',
    'referrer-policy': 'same-origin',
    'content-security-policy': "frame-ancestors 'none'; object-src 'none'; base-uri 'none'",
  });
  res.end(readFileSync(file));
}

/** Sends a file only when it is right in `folder` once every link is followed. */
export function sendFileIn(res: ServerResponse, folder: string, path: string): void {
  let real: string;
  let bytes: Buffer;
  try {
    real = realpathSync(path);
    if (dirname(real) !== realpathSync(folder)) throw new Error('outside the folder');
    // Reading a named pipe would stop the server.
    if (!statSync(real).isFile()) throw new Error('not a file');
    bytes = readFileSync(real);
  } catch {
    throw new HttpError(404, 'no such file');
  }
  const type = IMAGE_TYPES[extname(real).toLowerCase()];
  res.writeHead(200, {
    'content-type': type ?? 'application/octet-stream',
    'x-content-type-options': 'nosniff',
    'cache-control': 'no-store',
    ...(type ? {} : { 'content-disposition': 'attachment' }),
  });
  res.end(bytes);
}
