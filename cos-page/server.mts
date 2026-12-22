import { createHash, randomBytes } from 'node:crypto';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import { homedir, networkInterfaces } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Context, sessionId as deskId } from '../grill-page/server.mts';
import {
  type Brief,
  BriefError,
  DONE,
  isRecord,
  type Item,
  itemsOf,
  parseBrief,
  span,
} from './brief.mts';

export { deskId };

/** What the user has entered for one item: the labels they picked, and a note. */
type Answer = { picked: string[]; notes: string };
/** What the page keeps between submissions, keyed "workstream/item". */
type Desk = {
  notes: string;
  drafts: Record<string, Answer>;
  sent: Record<string, Answer & { at: string }>;
};
type SentWorkstream = {
  id: string;
  answers: { id: string; escalated: boolean; selected: string[]; notes: string; skipped: false }[];
  concerns: { id: string; response: string | null; notes: string }[];
  actions: { id: string; done: boolean; notes: string }[];
};
export type Submission = { submittedAt: string; notes: string; workstreams: SentWorkstream[] };
export type ServerInfo = { port: number; token: string; pid: number; version: string };

const here = dirname(fileURLToPath(import.meta.url));
const MAX_JSON_BYTES = 1024 * 1024;

export function home(): string {
  return process.env.COS_PAGE_HOME ??
    join(process.env.XDG_CACHE_HOME ?? join(homedir(), '.cache'), 'cos-page');
}

/** Changes whenever the server's code does, so a stale server gets replaced. */
export function version(): string {
  const hash = createHash('sha256');
  for (const file of ['server.mts', 'cli.mts', 'brief.mts']) {
    hash.update(readFileSync(join(here, file)));
  }
  return hash.digest('hex').slice(0, 12);
}

export function readServerInfo(): ServerInfo | null {
  return readJson(join(home(), 'server.json')) as ServerInfo | null;
}

export const pageUrl = (info: Pick<ServerInfo, 'port' | 'token'>, dir: string) =>
  `http://127.0.0.1:${info.port}/${info.token}/${deskId(dir)}/`;

/** The page's address for other devices, one per network this machine is on. */
export const lanPageUrls = (info: Pick<ServerInfo, 'port' | 'token'>, dir: string) =>
  Object.values(networkInterfaces())
    .flatMap((addresses) => addresses ?? [])
    .filter((a) => a.family === 'IPv4' && !a.internal)
    .map((a) => pageUrl(info, dir).replace('127.0.0.1', a.address));

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n');
  renameSync(tmp, path);
}

/** The numbers of the files `1.json`, `2.json`, … in a folder, in order. */
function numbered(folder: string): number[] {
  if (!existsSync(folder)) return [];
  return readdirSync(folder)
    .filter((f) => /^\d+\.json$/.test(f))
    .map((f) => Number.parseInt(f, 10))
    .sort((a, b) => a - b);
}

export const hasBrief = (dir: string) => numbered(join(dir, 'briefs')).length > 0;

function currentBrief(dir: string): { n: number; brief: Brief } | null {
  const n = numbered(join(dir, 'briefs')).at(-1);
  if (n === undefined) return null;
  return { n, brief: JSON.parse(readFileSync(join(dir, 'briefs', `${n}.json`), 'utf8')) as Brief };
}

function readDesk(dir: string): Desk {
  return readJson(join(dir, 'desk.json')) as Desk | null ?? { notes: '', drafts: {}, sent: {} };
}

const writeDesk = (dir: string, desk: Desk) => writeJson(join(dir, 'desk.json'), desk);

/** Takes the oldest submission no `wait` has printed. Creating the marker file lets only one `wait` win. */
export function claimSubmission(dir: string): Submission | null {
  const folder = join(dir, 'submissions');
  for (const n of numbered(folder)) {
    try {
      closeSync(openSync(join(folder, `${n}.delivered`), 'wx'));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') continue;
      throw err;
    }
    const stored = JSON.parse(readFileSync(join(folder, `${n}.json`), 'utf8')) as {
      submission: Submission;
    };
    return stored.submission;
  }
  return null;
}

function itemsByKey(brief: Brief): Map<string, Item> {
  return new Map(
    brief.workstreams.flatMap((ws) =>
      itemsOf(ws).map((i): [string, Item] => [`${ws.id}/${i.item.id}`, i])
    ),
  );
}

/**
 * Moves the desk to a new brief. A pick answers the exact words it was made on,
 * so only a note survives a change to its item.
 */
function carryOver(desk: Desk, before: Brief, after: Brief): Desk {
  const old = itemsByKey(before);
  const next: Desk = { notes: desk.notes, drafts: {}, sent: {} };
  for (const [key, item] of itemsByKey(after)) {
    const same = JSON.stringify(old.get(key)) === JSON.stringify(item);
    const draft = desk.drafts[key];
    if (draft && (same || draft.notes)) {
      next.drafts[key] = same ? draft : { picked: [], notes: draft.notes };
    }
    if (same && desk.sent[key]) next.sent[key] = desk.sent[key];
  }
  return next;
}

function submissionOf(brief: Brief, desk: Desk, submittedAt: string): Submission {
  const workstreams = brief.workstreams.map((ws): SentWorkstream => {
    const sent: SentWorkstream = { id: ws.id, answers: [], concerns: [], actions: [] };
    for (const { kind, item } of itemsOf(ws)) {
      const draft = desk.drafts[`${ws.id}/${item.id}`];
      if (!draft) continue;
      const { picked, notes } = draft;
      const { id } = item;
      switch (kind) {
        case 'question':
          sent.answers.push({ id, escalated: item.escalated, selected: picked, notes, skipped: false });
          break;
        case 'concern':
          sent.concerns.push({ id, response: picked[0] ?? null, notes });
          break;
        case 'action':
          sent.actions.push({ id, done: picked.includes(DONE), notes });
          break;
        default: {
          const _exhaustive: never = kind;
        }
      }
    }
    return sent;
  });
  return {
    submittedAt,
    notes: desk.notes,
    workstreams: workstreams.filter((w) =>
      w.answers.length + w.concerns.length + w.actions.length > 0
    ),
  };
}

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function lineSet(spec: string): Set<number> {
  const lines = new Set<number>();
  for (const part of spec.split(',')) {
    const [from, to] = span(part);
    for (let n = from; n <= to; n++) lines.add(n);
  }
  return lines;
}

type Shown =
  | { caption: string; rows: { n: number | null; text: string; hit: boolean }[] }
  | { caption: string; error: string };

function show(c: Context): Shown {
  if ('code' in c) {
    return {
      caption: c.label,
      rows: c.code.split('\n').map((text) => ({ n: null, text, hit: false })),
    };
  }
  const caption = (c.lines ? `${c.path}:${c.lines}` : c.path).replace(homedir(), '~');
  let lines: string[];
  try {
    lines = readFileSync(c.path, 'utf8').split('\n');
  } catch (err) {
    return { caption, error: (err as Error).message };
  }
  const [from, to] = c.lines ? span(c.lines) : [1, Math.min(lines.length, 60)];
  const hits = c.highlight ? lineSet(c.highlight) : new Set<number>();
  return {
    caption,
    rows: lines.slice(from - 1, to).map((text, i) => ({
      n: from + i,
      text,
      hit: hits.has(from + i),
    })),
  };
}

function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
        reject(new HttpError(413, `body is over ${limit} bytes`));
        req.destroy();
      } else chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const body = await readBody(req, MAX_JSON_BYTES);
  let value: unknown;
  try {
    value = JSON.parse(body.toString('utf8'));
  } catch {
    throw new HttpError(400, 'body is not JSON');
  }
  if (!isRecord(value)) throw new HttpError(400, 'body is not a JSON object');
  return value;
}

function sendJson(res: ServerResponse, value: unknown): void {
  res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(value));
}

function sendText(res: ServerResponse, status: number, text: string | Buffer): void {
  res.writeHead(status, {
    'content-type': 'text/plain; charset=utf-8',
    'x-content-type-options': 'nosniff',
  });
  res.end(text);
}

function listen(server: Server, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '0.0.0.0', () => {
      server.off('error', reject);
      const address = server.address();
      resolve(typeof address === 'object' && address ? address.port : port);
    });
  });
}

/**
 * Runs the one server every desk shares. It reuses the last port and token so
 * a tab left open reconnects after a restart.
 */
export async function serve(): Promise<void> {
  const saved = readServerInfo();
  const token = saved?.token ?? randomBytes(16).toString('hex');
  const ownVersion = version();
  const clients = new Map<ServerResponse, string>();
  let origin = '';

  const desksPath = join(home(), 'desks.json');
  const desks = () => (readJson(desksPath) as Record<string, string> | null) ?? {};

  const broadcast = (id: string) => {
    for (const [client, desk] of clients) if (desk === id) client.write('data: changed\n\n');
  };

  const push = async (req: IncomingMessage) => {
    const body = await readJsonBody(req);
    if (typeof body.dir !== 'string' || !isAbsolute(body.dir)) {
      throw new HttpError(400, '"dir" must be an absolute path');
    }
    const brief = parseBrief(body.brief);
    mkdirSync(body.dir, { recursive: true });
    const dir = realpathSync(body.dir);
    const id = deskId(dir);
    const before = currentBrief(dir);
    if (before) writeDesk(dir, carryOver(readDesk(dir), before.brief, brief));
    writeJson(join(dir, 'briefs', `${(before?.n ?? 0) + 1}.json`), brief);
    writeJson(desksPath, { ...desks(), [id]: dir });
    broadcast(id);
    return { tabs: [...clients.values()].filter((desk) => desk === id).length };
  };

  /** Refuses a request made on a brief that a newer one has replaced. */
  const briefFor = (dir: string, body: Record<string, unknown>): Brief => {
    const current = currentBrief(dir);
    if (!current || current.n !== body.brief) {
      throw new HttpError(409, 'a new brief has arrived');
    }
    return current.brief;
  };

  const saveDraft = (dir: string, body: Record<string, unknown>) => {
    const { key, picked, notes } = body;
    const item = typeof key === 'string' ? itemsByKey(briefFor(dir, body)).get(key) : undefined;
    if (typeof key !== 'string' || !item) throw new HttpError(404, `no item ${String(key)}`);
    if (
      !Array.isArray(picked) || !picked.every((p) => item.choices.includes(p)) ||
      (!item.many && picked.length > 1)
    ) {
      throw new HttpError(400, '"picked" must list choices of the item');
    }
    if (typeof notes !== 'string') throw new HttpError(400, '"notes" must be a string');
    const desk = readDesk(dir);
    if (picked.length === 0 && notes.trim() === '') delete desk.drafts[key];
    else desk.drafts[key] = { picked, notes };
    writeDesk(dir, desk);
  };

  const saveNote = (dir: string, body: Record<string, unknown>) => {
    if (typeof body.notes !== 'string') throw new HttpError(400, '"notes" must be a string');
    writeDesk(dir, { ...readDesk(dir), notes: body.notes });
  };

  const submit = (dir: string, body: Record<string, unknown>) => {
    const brief = briefFor(dir, body);
    const desk = readDesk(dir);
    const at = new Date().toISOString();
    const submission = submissionOf(brief, desk, at);
    if (submission.workstreams.length === 0 && submission.notes.trim() === '') {
      throw new HttpError(400, 'nothing to submit');
    }
    const folder = join(dir, 'submissions');
    const n = (numbered(folder).at(-1) ?? 0) + 1;
    writeJson(join(folder, `${n}.json`), { brief: body.brief, submission });
    const sent = { ...desk.sent };
    for (const [key, draft] of Object.entries(desk.drafts)) sent[key] = { ...draft, at };
    writeDesk(dir, { notes: '', drafts: {}, sent });
  };

  const view = (dir: string) => {
    const current = currentBrief(dir);
    if (!current) throw new HttpError(404, 'this desk has no brief');
    const contexts = current.brief.workstreams.flatMap((ws) =>
      ws.questions.map((q) => [`${ws.id}/${q.id}`, q.context.map(show)])
    );
    return { n: current.n, ...current.brief, ...readDesk(dir), contexts: Object.fromEntries(contexts) };
  };

  const sendSource = (res: ServerResponse, dir: string, url: URL) => {
    const path = url.searchParams.get('path');
    const listed = currentBrief(dir)?.brief.workstreams.some((ws) =>
      ws.sources.some((s) => 'path' in s && s.path === path)
    );
    if (!path || !listed || !existsSync(path)) throw new HttpError(404, 'no such file');
    sendText(res, 200, readFileSync(path));
  };

  const handleDesk = async (
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
    { id, dir, path }: { id: string; dir: string; path: string },
  ) => {
    switch (`${req.method} ${path}`) {
      case 'GET ':
        res.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
        });
        return res.end(readFileSync(join(here, 'page.html')));
      case 'GET events':
        res.writeHead(200, {
          'content-type': 'text/event-stream',
          'cache-control': 'no-store',
          connection: 'keep-alive',
        });
        res.write(': connected\n\n');
        clients.set(res, id);
        req.on('close', () => clients.delete(res));
        return;
      case 'GET api/view':
        return sendJson(res, view(dir));
      case 'GET api/source':
        return sendSource(res, dir, url);
      case 'POST api/draft':
        saveDraft(dir, await readJsonBody(req));
        return sendJson(res, { ok: true });
      case 'POST api/note':
        saveNote(dir, await readJsonBody(req));
        return sendJson(res, { ok: true });
      case 'POST api/submit':
        submit(dir, await readJsonBody(req));
        broadcast(id);
        return sendJson(res, { ok: true });
      default:
        return sendText(res, 404, 'not found');
    }
  };

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', origin);
    const prefix = `/${token}/`;
    if (!url.pathname.startsWith(prefix)) return sendText(res, 404, 'not found');
    // The page is reached by loopback or a LAN address, so a write must come from
    // a page this server served: the origin has to be the host that was asked.
    const sameOrigin = req.headers.origin === `http://${req.headers.host}`;
    if (req.method !== 'GET' && req.headers.origin && !sameOrigin) {
      return sendText(res, 403, 'wrong origin');
    }
    const rest = url.pathname.slice(prefix.length);
    // A brief names the files the page may read, so only this machine may push
    // one: a LAN device that learns the token must not be able to list a file.
    const cliOnly = rest === 'api/push' || rest === 'api/stop';
    if (cliOnly && req.socket.remoteAddress !== '127.0.0.1') {
      return sendText(res, 403, 'only this machine may do that');
    }
    switch (`${req.method} ${rest}`) {
      case 'GET api/ping':
        return sendJson(res, { version: ownVersion, pid: process.pid });
      case 'POST api/push':
        return sendJson(res, await push(req));
      case 'POST api/stop':
        sendJson(res, { ok: true });
        for (const client of clients.keys()) client.end();
        server.close();
        setImmediate(() => process.exit(0));
        return;
    }
    const [id, ...path] = rest.split('/');
    const dir = desks()[id];
    if (!dir || path.length === 0) return sendText(res, 404, 'no such desk');
    return await handleDesk(req, res, url, { id, dir, path: path.join('/') });
  };

  const server = createServer((req, res) => {
    handle(req, res).catch((err: unknown) => {
      if (res.headersSent) return res.end();
      if (err instanceof HttpError) sendText(res, err.status, err.message);
      else if (err instanceof BriefError) sendText(res, 400, err.message);
      else {
        console.error(err);
        sendText(res, 500, (err as Error).message);
      }
    });
  });
  let port: number;
  try {
    port = await listen(server, saved?.port ?? 0);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw err;
    port = await listen(server, 0);
  }
  origin = `http://127.0.0.1:${port}`;
  setInterval(() => {
    for (const client of clients.keys()) client.write(': keepalive\n\n');
  }, 25_000);
  writeJson(join(home(), 'server.json'), {
    port,
    token,
    pid: process.pid,
    version: ownVersion,
  } satisfies ServerInfo);
  console.log(`cos-page serving ${origin}/${token}/`);
}
