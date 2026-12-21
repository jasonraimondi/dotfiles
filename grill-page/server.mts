import { createHash, randomBytes } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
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
import { homedir } from 'node:os';
import { basename, dirname, extname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type AgentPane, focusPane, PANE_COMMANDS } from './hosts.mts';

export type Context =
  | { path: string; lines?: string; highlight?: string }
  | { label: string; code: string };
type Option = { label: string; description: string; recommended: boolean };
type Attachment = {
  marker: string;
  kind: 'image' | 'file';
  name: string;
  path: string;
};
type Draft = {
  selected: string[];
  notes: string;
  unclear: boolean;
  attachments: Attachment[];
};
/** One panel member's answer to a question, shown above the options. */
type Peer = {
  name: string;
  answer: string;
  confidence: string;
  reason: string;
  evidence: string[];
};
type Question = {
  id: string;
  header: string;
  question: string;
  context: Context[];
  options: Option[];
  multiSelect: boolean;
  escalated: boolean;
  panel: Peer[];
  draft: Draft;
};
/** A decision made without the user, shown so they can veto it. */
type Settled = {
  id: string;
  decision: string;
  reason: string;
  veto: { vetoed: boolean; reason: string };
};
type Status = 'open' | 'submitted' | 'aborted' | 'closed';
export type Round = {
  n: number;
  title: string;
  status: Status;
  notes: string;
  /** Set by `grill-page close`, when the round was answered in chat. */
  closeNote?: string;
  /** False until `wait` prints how the round ended. Rounds from older versions lack it. */
  delivered?: boolean;
  settled: Settled[];
  questions: Question[];
};
const GROUPS = ['active', 'done'] as const;
type Group = typeof GROUPS[number];
export type Session = {
  id: string;
  dir: string;
  topic: string;
  cwd: string;
  repo: string | null;
  branch: string | null;
  agentPane: AgentPane | null;
  updated: number;
  /** Set by `grill-page done`; a new round clears it. */
  done?: { handoff: string | null; at: number } | null;
  /** Where the user moved the session on the page. Unset, it follows `done`. An open round overrides it. */
  group?: Group;
};
export type ServerInfo = {
  port: number;
  token: string;
  pid: number;
  version: string;
};

const here = dirname(fileURLToPath(import.meta.url));
const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
const MAX_JSON_BYTES = 1024 * 1024;
const MAX_SHOWN_LINES = 400;

export function home(): string {
  return process.env.GRILL_PAGE_HOME ??
    join(process.env.XDG_CACHE_HOME ?? join(homedir(), '.cache'), 'grill-page');
}

/** Changes whenever the server's code does, so a stale server gets replaced. */
export function version(): string {
  const hash = createHash('sha256');
  for (const file of ['server.mts', 'cli.mts', 'hosts.mts']) {
    hash.update(readFileSync(join(here, file)));
  }
  return hash.digest('hex').slice(0, 12);
}

export function readServerInfo(): ServerInfo | null {
  return readJson(join(home(), 'server.json')) as ServerInfo | null;
}

const sessionsPath = () => join(home(), 'sessions.json');

export function readSessions(): Session[] {
  return (readJson(sessionsPath()) as Session[] | null) ?? [];
}

export function sessionId(dir: string): string {
  return createHash('sha256').update(realpathSync(dir)).digest('hex').slice(
    0,
    12,
  );
}

export function latestRound(dir: string): Round | null {
  const roundsDir = join(dir, 'rounds');
  if (!existsSync(roundsDir)) return null;
  const numbers = readdirSync(roundsDir)
    .filter((f) => /^\d+\.json$/.test(f))
    .map((f) => Number.parseInt(f, 10));
  if (numbers.length === 0) return null;
  return readRound(dir, Math.max(...numbers));
}

export function allRounds(dir: string): Round[] {
  const rounds = [];
  for (let n = 1; existsSync(roundPath(dir, n)); n++) rounds.push(readRound(dir, n));
  return rounds;
}

/** The round `wait` reports on: the oldest one whose ending no `wait` has printed, else the latest. */
export function roundToAwait(dir: string): Round | null {
  const unread = allRounds(dir).find((r) =>
    (r.status === 'submitted' || r.status === 'aborted') && r.delivered === false
  );
  return unread ?? latestRound(dir);
}

export function markDelivered(dir: string, round: Round): void {
  if (round.delivered === false) {
    writeJson(roundPath(dir, round.n), { ...round, delivered: true });
  }
}

const skipped = (q: Question) =>
  q.draft.selected.length === 0 && q.draft.notes.trim() === '' && !q.draft.unclear;

/** What `wait` prints. An attachment counts only while its marker is still in the notes. */
export function answersOf(round: Round) {
  return {
    round: round.n,
    roundNotes: round.notes,
    vetoes: round.settled
      .filter((s) => s.veto.vetoed)
      .map((s) => ({ id: s.id, decision: s.decision, reason: s.veto.reason })),
    answers: round.questions.map((q) => ({
      id: q.id,
      escalated: q.escalated,
      selected: q.draft.selected,
      notes: q.draft.notes,
      skipped: skipped(q),
      unclear: q.draft.unclear,
      attachments: q.draft.attachments.filter((a) =>
        q.draft.notes.includes(a.marker)
      ),
    })),
  };
}

/** What `log` prints for one submitted or closed round. */
export function roundLog(round: Round): string {
  const out = [`## Round ${round.n}: ${round.title}`, ''];
  if (round.status === 'closed') {
    out.push(`Answered in chat${round.closeNote ? `: ${round.closeNote}` : '.'}`, '');
  }
  if (round.notes.trim()) out.push(round.notes.trim(), '');
  for (const q of round.questions) {
    out.push(`### ${q.header || q.id}`, '', q.question, '');
    const recommended = q.options.find((o) => o.recommended)?.label;
    const undecided = q.draft.unclear ||
      (skipped(q) && (round.status === 'closed' || q.escalated));
    const choice = q.draft.unclear
      ? 'unclear, so ask again'
      : skipped(q) && round.status === 'closed'
      ? 'answered in chat'
      : skipped(q) && q.escalated
      ? 'skipped, still undecided, so ask again'
      : skipped(q)
      ? `skipped, so the recommendation: ${recommended}`
      : q.draft.selected.join(', ') || 'none';
    out.push(`- Choice: ${choice}`);
    if (q.draft.notes.trim()) out.push(`- Notes: ${q.draft.notes.trim()}`);
    const rejected = q.options
      .filter((o) => !q.draft.selected.includes(o.label))
      .filter((o) => !(skipped(q) && o.recommended))
      .map((o) => (o.recommended ? `${o.label} (recommended)` : o.label));
    if (rejected.length && !undecided) {
      out.push(`- Rejected: ${rejected.join(', ')}`);
    }
    out.push('');
  }
  if (round.settled.length) {
    out.push('### Settled', '');
    for (const s of round.settled) {
      const why = s.reason ? ` — ${s.reason}` : '';
      const veto = s.veto.vetoed
        ? `vetoed${s.veto.reason ? `: ${s.veto.reason}` : ''}`
        : 'kept';
      out.push(`- ${s.id}: ${s.decision}${why} (${veto})`);
    }
    out.push('');
  }
  return out.join('\n');
}

/** Fills fields that rounds written by older versions lack. */
export function readRound(dir: string, n: number): Round {
  const round = JSON.parse(readFileSync(roundPath(dir, n), 'utf8')) as Round;
  round.notes ??= '';
  for (const q of round.questions) q.draft.unclear ??= false;
  return round;
}

const roundPath = (dir: string, n: number) =>
  join(dir, 'rounds', `${n}.json`);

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

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const SPAN = /^\d+(-\d+)?$/;

function span(spec: string): [number, number] {
  const [from, to = from] = spec.split('-').map(Number);
  return [from, to];
}

function lineSet(spec: string): Set<number> {
  const lines = new Set<number>();
  for (const part of spec.split(',')) {
    const [from, to] = span(part);
    for (let n = from; n <= to; n++) lines.add(n);
  }
  return lines;
}

function parseContext(c: unknown, at: string): Context {
  if (!isRecord(c)) throw new HttpError(400, `${at} is not an object`);
  if (typeof c.path === 'string') {
    if (!isAbsolute(c.path)) {
      throw new HttpError(400, `${at}.path must be absolute`);
    }
    if (c.lines !== undefined) {
      if (typeof c.lines !== 'string' || !SPAN.test(c.lines)) {
        throw new HttpError(400, `${at}.lines must look like "40" or "40-48"`);
      }
      const [from, to] = span(c.lines);
      if (from < 1 || to < from || to - from >= MAX_SHOWN_LINES) {
        throw new HttpError(
          400,
          `${at}.lines must be an ascending range of at most ${MAX_SHOWN_LINES} lines`,
        );
      }
    }
    if (
      c.highlight !== undefined &&
      (typeof c.highlight !== 'string' ||
        !c.highlight.split(',').every((s) => SPAN.test(s)))
    ) {
      throw new HttpError(400, `${at}.highlight must look like "42" or "42,44-45"`);
    }
    return { path: c.path, lines: c.lines, highlight: c.highlight };
  }
  if (typeof c.label === 'string' && typeof c.code === 'string') {
    return { label: c.label, code: c.code };
  }
  throw new HttpError(
    400,
    `${at} needs either an absolute "path" or both "label" and "code"`,
  );
}

function optionalArray(value: unknown, at: string): unknown[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new HttpError(400, `${at} must be an array`);
  return value;
}

const CONFIDENCE = ['high', 'medium', 'low'];

function parsePeer(p: unknown, at: string): Peer {
  if (!isRecord(p)) throw new HttpError(400, `${at} is not an object`);
  if (typeof p.name !== 'string' || p.name === '') {
    throw new HttpError(400, `${at}.name must be a non-empty string`);
  }
  if (typeof p.answer !== 'string' || p.answer === '') {
    throw new HttpError(400, `${at}.answer must be a non-empty string`);
  }
  if (p.confidence !== undefined && !CONFIDENCE.includes(p.confidence as string)) {
    throw new HttpError(400, `${at}.confidence must be high, medium or low`);
  }
  const evidence = optionalArray(p.evidence, `${at}.evidence`);
  if (!evidence.every((e) => typeof e === 'string')) {
    throw new HttpError(400, `${at}.evidence must list strings`);
  }
  return {
    name: p.name,
    answer: p.answer,
    confidence: (p.confidence as string | undefined) ?? '',
    reason: typeof p.reason === 'string' ? p.reason : '',
    evidence: evidence as string[],
  };
}

function parseSettled(s: unknown, at: string): Settled {
  if (!isRecord(s)) throw new HttpError(400, `${at} is not an object`);
  if (typeof s.id !== 'string' || s.id === '') {
    throw new HttpError(400, `${at}.id must be a non-empty string`);
  }
  if (typeof s.decision !== 'string' || s.decision === '') {
    throw new HttpError(400, `${at}.decision must be a non-empty string`);
  }
  return {
    id: s.id,
    decision: s.decision,
    reason: typeof s.reason === 'string' ? s.reason : '',
    veto: { vetoed: false, reason: '' },
  };
}

function parseQuestion(q: unknown, at: string): Question {
  if (!isRecord(q)) throw new HttpError(400, `${at} is not an object`);
  if (typeof q.id !== 'string' || q.id === '') {
    throw new HttpError(400, `${at}.id must be a non-empty string`);
  }
  if (typeof q.question !== 'string' || q.question === '') {
    throw new HttpError(400, `${at}.question must be a non-empty string`);
  }
  if (
    !Array.isArray(q.options) || q.options.length < 2 || q.options.length > 4
  ) {
    throw new HttpError(400, `${at}.options needs 2 to 4 options`);
  }
  const options = q.options.map((o, j): Option => {
    if (!isRecord(o) || typeof o.label !== 'string' || o.label === '') {
      throw new HttpError(400, `${at}.options[${j}] needs a "label"`);
    }
    return {
      label: o.label,
      description: typeof o.description === 'string' ? o.description : '',
      recommended: o.recommended === true,
    };
  });
  if (new Set(options.map((o) => o.label)).size !== options.length) {
    throw new HttpError(400, `${at}.options have duplicate labels`);
  }
  const recommended = options.filter((o) => o.recommended).length;
  if (recommended !== 1) {
    throw new HttpError(
      400,
      `${at}.options need exactly one recommended option, not ${recommended}`,
    );
  }
  return {
    id: q.id,
    header: typeof q.header === 'string' ? q.header : '',
    question: q.question,
    context: optionalArray(q.context, `${at}.context`).map((c, j) =>
      parseContext(c, `${at}.context[${j}]`)
    ),
    options,
    multiSelect: q.multiSelect === true,
    escalated: q.escalated === true,
    panel: optionalArray(q.panel, `${at}.panel`).map((p, j) =>
      parsePeer(p, `${at}.panel[${j}]`)
    ),
    draft: { selected: [], notes: '', unclear: false, attachments: [] },
  };
}

function parseAgentPane(p: unknown): AgentPane | null {
  if (p === undefined || p === null) return null;
  const bad = (why: string) => new HttpError(400, `agentPane ${why}`);
  if (!isRecord(p)) throw bad('is not an object');
  const { host, id, label, bin, raise } = p;
  if (host !== 'herdr' && host !== 'rex' && host !== 'app') {
    throw bad('.host must be herdr, rex or app');
  }
  if (typeof id !== 'string' || id === '' || typeof label !== 'string') {
    throw bad('needs an "id" and a "label"');
  }
  if (
    !Array.isArray(raise) || raise.length !== 2 ||
    (raise[0] !== '-a' && raise[0] !== '-b') || typeof raise[1] !== 'string'
  ) {
    throw bad('.raise must be ["-a", app] or ["-b", bundle id]');
  }
  if (host === 'app') return { host, id, label, raise };
  if (
    typeof bin !== 'string' || !isAbsolute(bin) || basename(bin) !== PANE_COMMANDS[host]
  ) {
    throw bad(`.bin must be an absolute path to ${PANE_COMMANDS[host]}`);
  }
  return { host, id, label, bin, raise };
}

function firstDuplicate(ids: string[]): string | undefined {
  return ids.find((id, i) => ids.indexOf(id) !== i);
}

function parseRound(
  input: unknown,
): { title?: string; questions: Question[]; settled: Settled[] } {
  if (!isRecord(input)) throw new HttpError(400, 'a round must be an object');
  const questions = optionalArray(input.questions, 'questions').map((q, i) =>
    parseQuestion(q, `questions[${i}]`)
  );
  const settled = optionalArray(input.settled, 'settled').map((s, i) =>
    parseSettled(s, `settled[${i}]`)
  );
  if (questions.length === 0 && settled.length === 0) {
    throw new HttpError(400, 'a round needs "questions" or "settled" entries');
  }
  const dupe = firstDuplicate(questions.map((q) => q.id)) ??
    firstDuplicate(settled.map((s) => s.id));
  if (dupe) throw new HttpError(400, `id "${dupe}" appears twice`);
  return {
    title: typeof input.title === 'string' ? input.title : undefined,
    questions,
    settled,
  };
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
  const caption = (c.lines ? `${c.path}:${c.lines}` : c.path).replace(
    homedir(),
    '~',
  );
  let lines: string[];
  try {
    lines = readFileSync(c.path, 'utf8').split('\n');
  } catch (err) {
    return { caption, error: (err as Error).message };
  }
  const [from, to] = c.lines
    ? span(c.lines)
    : [1, Math.min(lines.length, 60)];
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

const IMAGE_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
};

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

function sendJson(res: ServerResponse, value: unknown, status = 200): void {
  res.writeHead(status, {
    'content-type': 'application/json',
    'cache-control': 'no-store',
  });
  res.end(JSON.stringify(value));
}

function sendText(res: ServerResponse, status: number, text: string): void {
  res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' });
  res.end(text);
}

function listen(server: Server, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', reject);
      const address = server.address();
      resolve(typeof address === 'object' && address ? address.port : port);
    });
  });
}

/**
 * Runs the one server every agent session shares. It reuses the last port and
 * token so a tab left open reconnects after a restart.
 */
export async function serve(): Promise<void> {
  const saved = readServerInfo();
  const token = saved?.token ?? randomBytes(16).toString('hex');
  const ownVersion = version();
  const clients = new Set<ServerResponse>();
  let origin = '';

  const writeSessions = (sessions: Session[]) =>
    writeJson(sessionsPath(), sessions);

  const broadcast = (message: Record<string, unknown>) => {
    const line = `data: ${JSON.stringify(message)}\n\n`;
    for (const client of clients) client.write(line);
  };

  const sessionById = (id: unknown): Session => {
    const session = readSessions().find((s) => s.id === id);
    if (!session) throw new HttpError(404, `no session ${String(id)}`);
    return session;
  };

  const openRound = (session: Session, n: unknown): Round => {
    if (typeof n !== 'number') throw new HttpError(400, '"round" must be a number');
    let round: Round;
    try {
      round = readRound(session.dir, n);
    } catch {
      throw new HttpError(404, `no round ${n}`);
    }
    if (round.status !== 'open') {
      throw new HttpError(409, `round ${n} is already ${round.status}`);
    }
    return round;
  };

  const questionIn = (round: Round, id: unknown): Question => {
    const question = round.questions.find((q) => q.id === id);
    if (!question) throw new HttpError(404, `no question ${String(id)}`);
    return question;
  };

  const touch = (session: Session) => {
    writeSessions(
      readSessions().map((s) =>
        s.id === session.id ? { ...s, updated: Date.now() } : s
      ),
    );
  };

  const close = (body: Record<string, unknown>, status: Status) => {
    const session = sessionById(body.session);
    const round = openRound(session, body.round);
    const closeNote = status === 'closed' && typeof body.note === 'string'
      ? { closeNote: body.note }
      : {};
    writeJson(roundPath(session.dir, round.n), { ...round, status, ...closeNote });
    touch(session);
    broadcast({ session: session.id, kind: status });
  };

  const push = async (req: IncomingMessage) => {
    const body = await readJsonBody(req);
    if (typeof body.dir !== 'string' || !isAbsolute(body.dir)) {
      throw new HttpError(400, '"dir" must be an absolute path');
    }
    const incoming = parseRound(body.round);
    const agentPane = parseAgentPane(body.agentPane);
    mkdirSync(body.dir, { recursive: true });
    const dir = realpathSync(body.dir);
    const id = sessionId(dir);
    const latest = latestRound(dir);
    let round: Round;
    const appended = latest?.status === 'open';
    if (latest && appended) {
      const taken = [...incoming.questions, ...incoming.settled].find((x) =>
        [...latest.questions, ...latest.settled].some((old) => old.id === x.id)
      );
      if (taken) {
        throw new HttpError(
          400,
          `id "${taken.id}" is already in round ${latest.n}`,
        );
      }
      round = {
        ...latest,
        settled: [...latest.settled, ...incoming.settled],
        questions: [...latest.questions, ...incoming.questions],
      };
    } else {
      if (incoming.questions.length === 0) {
        throw new HttpError(
          400,
          'settled decisions alone can only join an open round; a new round needs a question',
        );
      }
      const n = (latest?.n ?? 0) + 1;
      round = {
        n,
        title: incoming.title ?? `Round ${n}`,
        status: 'open',
        notes: '',
        delivered: false,
        settled: incoming.settled,
        questions: incoming.questions,
      };
    }
    writeJson(roundPath(dir, round.n), round);

    const sessions = readSessions();
    const existing = sessions.find((s) => s.id === id);
    const str = (v: unknown) => (typeof v === 'string' && v !== '' ? v : null);
    const session: Session = {
      id,
      dir,
      topic: str(body.topic) ?? existing?.topic ?? basename(dir),
      cwd: str(body.cwd) ?? existing?.cwd ?? dir,
      repo: str(body.repo),
      branch: str(body.branch),
      agentPane,
      updated: Date.now(),
      done: null,
    };
    writeSessions([session, ...sessions.filter((s) => s.id !== id)]);
    broadcast({ session: id, kind: 'round', topic: session.topic });
    return {
      url: `${origin}/${token}/#${id}`,
      round: round.n,
      appended,
      tabs: clients.size,
    };
  };

  const saveDraft = async (req: IncomingMessage) => {
    const body = await readJsonBody(req);
    const session = sessionById(body.session);
    const round = openRound(session, body.round);
    const question = questionIn(round, body.id);
    const selected = body.selected;
    if (
      !Array.isArray(selected) ||
      !selected.every((s) => question.options.some((o) => o.label === s))
    ) {
      throw new HttpError(400, '"selected" must list option labels');
    }
    if (!question.multiSelect && selected.length > 1) {
      throw new HttpError(400, 'this question takes one option');
    }
    if (typeof body.notes !== 'string') {
      throw new HttpError(400, '"notes" must be a string');
    }
    if (body.unclear !== undefined && typeof body.unclear !== 'boolean') {
      throw new HttpError(400, '"unclear" must be a boolean');
    }
    question.draft = {
      ...question.draft,
      selected,
      notes: body.notes,
      unclear: body.unclear ?? question.draft.unclear,
    };
    writeJson(roundPath(session.dir, round.n), round);
  };

  const saveRoundNote = async (req: IncomingMessage) => {
    const body = await readJsonBody(req);
    const session = sessionById(body.session);
    const round = openRound(session, body.round);
    if (typeof body.notes !== 'string') {
      throw new HttpError(400, '"notes" must be a string');
    }
    writeJson(roundPath(session.dir, round.n), { ...round, notes: body.notes });
  };

  const saveVeto = async (req: IncomingMessage) => {
    const body = await readJsonBody(req);
    const session = sessionById(body.session);
    const round = openRound(session, body.round);
    const settled = round.settled.find((s) => s.id === body.id);
    if (!settled) throw new HttpError(404, `no settled decision ${String(body.id)}`);
    if (typeof body.vetoed !== 'boolean' || typeof body.reason !== 'string') {
      throw new HttpError(400, '"vetoed" must be a boolean and "reason" a string');
    }
    settled.veto = { vetoed: body.vetoed, reason: body.reason };
    writeJson(roundPath(session.dir, round.n), round);
  };

  const attach = async (req: IncomingMessage, url: URL) => {
    const q = url.searchParams;
    const target = () => {
      const session = sessionById(q.get('session'));
      const round = openRound(session, Number(q.get('round')));
      return { session, round, question: questionIn(round, q.get('id')) };
    };
    target();
    const data = await readBody(req, MAX_ATTACHMENT_BYTES);
    // Other requests can change the round while the body arrives, so read it again.
    const { session, round, question } = target();
    const name = basename(q.get('name') || 'pasted');
    const k = round.questions.reduce((sum, x) => sum + x.draft.attachments.length, 0) + 1;
    const isImage = (req.headers['content-type'] ?? '').startsWith('image/');
    const safe = name.replace(/[^\w.-]+/g, '_');
    const path = join(session.dir, 'attachments', `r${round.n}-${k}-${safe}`);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, data);
    const attachment: Attachment = {
      marker: isImage ? `[Image #${k}]` : `[File #${k}: ${name}]`,
      kind: isImage ? 'image' : 'file',
      name,
      path,
    };
    question.draft.attachments.push(attachment);
    writeJson(roundPath(session.dir, round.n), round);
    return attachment;
  };

  const finish = async (req: IncomingMessage) => {
    const body = await readJsonBody(req);
    const session = sessionById(body.session);
    const latest = latestRound(session.dir);
    if (latest?.status === 'open') {
      throw new HttpError(409, `round ${latest.n} is still open`);
    }
    let handoff: string | null = null;
    if (body.handoff !== undefined) {
      if (typeof body.handoff !== 'string' || !isAbsolute(body.handoff)) {
        throw new HttpError(400, '"handoff" must be an absolute path');
      }
      if (!existsSync(body.handoff)) throw new HttpError(400, `no file ${body.handoff}`);
      handoff = body.handoff;
    }
    const at = Date.now();
    writeSessions(
      readSessions().map((s) =>
        s.id === session.id ? { ...s, updated: at, done: { handoff, at }, group: undefined } : s
      ),
    );
    broadcast({ session: session.id, kind: 'done' });
  };

  const move = async (req: IncomingMessage) => {
    const body = await readJsonBody(req);
    const session = sessionById(body.session);
    const group = GROUPS.find((g) => g === body.group);
    if (!group) throw new HttpError(400, `"group" must be one of ${GROUPS.join(', ')}`);
    if (group === 'done' && latestRound(session.dir)?.status === 'open') {
      throw new HttpError(409, 'a session with an open round stays active');
    }
    writeSessions(readSessions().map((s) => s.id === session.id ? { ...s, group } : s));
    broadcast({ session: session.id, kind: 'moved' });
  };

  const sendHandoff = (res: ServerResponse, url: URL) => {
    const handoff = sessionById(url.searchParams.get('session')).done?.handoff;
    if (!handoff || !existsSync(handoff)) throw new HttpError(404, 'no handoff');
    res.writeHead(200, {
      'content-type': 'text/plain; charset=utf-8',
      'x-content-type-options': 'nosniff',
    });
    res.end(readFileSync(handoff));
  };

  const sendFile = (res: ServerResponse, url: URL) => {
    const session = sessionById(url.searchParams.get('session'));
    let real: string;
    try {
      real = realpathSync(url.searchParams.get('path') ?? '');
    } catch {
      throw new HttpError(404, 'no such file');
    }
    if (dirname(real) !== realpathSync(join(session.dir, 'attachments'))) {
      throw new HttpError(404, 'no such file');
    }
    const type = IMAGE_TYPES[extname(real).toLowerCase()];
    res.writeHead(200, {
      'content-type': type ?? 'application/octet-stream',
      'x-content-type-options': 'nosniff',
      ...(type ? {} : { 'content-disposition': 'attachment' }),
    });
    res.end(readFileSync(real));
  };

  const groupOf = (s: Session, open: boolean): Group => {
    if (open) return 'active';
    // Older session files can hold a group that no longer exists.
    return GROUPS.find((g) => g === s.group) ?? (s.done ? 'done' : 'active');
  };

  const summaries = () =>
    readSessions().map((s) => {
      const latest = latestRound(s.dir);
      const open = latest?.status === 'open';
      return {
        ...s,
        group: groupOf(s, open),
        open,
        unanswered: open ? latest.questions.filter(skipped).length : 0,
      };
    });

  const sessionView = (id: string | null) => {
    const session = sessionById(id);
    const rounds = allRounds(session.dir).map((round) => ({
      ...round,
      settledHeading: round.questions.some((q) => q.panel.length > 0)
        ? 'Settled by the panel'
        : 'Decided without you',
      questions: round.questions.map((q) => ({
        ...q,
        context: q.context.map(show),
      })),
    }));
    return { ...session, rounds };
  };

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', origin);
    const prefix = `/${token}/`;
    if (!url.pathname.startsWith(prefix)) return sendText(res, 404, 'not found');
    if (
      req.method !== 'GET' && req.headers.origin &&
      req.headers.origin !== origin
    ) {
      return sendText(res, 403, 'wrong origin');
    }
    const route = `${req.method} ${url.pathname.slice(prefix.length)}`;
    switch (route) {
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
        clients.add(res);
        req.on('close', () => clients.delete(res));
        return;
      case 'GET api/ping':
        return sendJson(res, { version: ownVersion, pid: process.pid });
      case 'GET api/sessions':
        return sendJson(res, summaries());
      case 'GET api/session':
        return sendJson(res, sessionView(url.searchParams.get('id')));
      case 'GET api/file':
        return sendFile(res, url);
      case 'GET api/handoff':
        return sendHandoff(res, url);
      case 'POST api/push':
        return sendJson(res, await push(req));
      case 'POST api/draft':
        await saveDraft(req);
        return sendJson(res, { ok: true });
      case 'POST api/round-note':
        await saveRoundNote(req);
        return sendJson(res, { ok: true });
      case 'POST api/veto':
        await saveVeto(req);
        return sendJson(res, { ok: true });
      case 'POST api/attach':
        return sendJson(res, await attach(req, url));
      case 'POST api/submit':
        close(await readJsonBody(req), 'submitted');
        return sendJson(res, { ok: true });
      case 'POST api/abort':
        close(await readJsonBody(req), 'aborted');
        return sendJson(res, { ok: true });
      case 'POST api/close':
        close(await readJsonBody(req), 'closed');
        return sendJson(res, { ok: true });
      case 'POST api/done':
        await finish(req);
        return sendJson(res, { ok: true });
      case 'POST api/move':
        await move(req);
        return sendJson(res, { ok: true });
      case 'POST api/focus': {
        const session = sessionById((await readJsonBody(req)).session);
        if (!session.agentPane) throw new HttpError(404, 'this session has no agent pane');
        return sendJson(res, { result: await focusPane(session.agentPane) });
      }
      case 'POST api/dismiss': {
        const session = sessionById((await readJsonBody(req)).session);
        if (groupOf(session, latestRound(session.dir)?.status === 'open') !== 'done') {
          throw new HttpError(409, 'only a done session can be removed');
        }
        writeSessions(readSessions().filter((s) => s.id !== session.id));
        broadcast({ session: session.id, kind: 'dismissed' });
        return sendJson(res, { ok: true });
      }
      case 'POST api/stop':
        sendJson(res, { ok: true });
        for (const client of clients) client.end();
        server.close();
        setImmediate(() => process.exit(0));
        return;
      default:
        return sendText(res, 404, 'not found');
    }
  };

  const server = createServer((req, res) => {
    handle(req, res).catch((err: unknown) => {
      if (res.headersSent) return res.end();
      if (err instanceof HttpError) sendText(res, err.status, err.message);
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
    for (const client of clients) client.write(': keepalive\n\n');
  }, 25_000);
  writeJson(join(home(), 'server.json'), {
    port,
    token,
    pid: process.pid,
    version: ownVersion,
  } satisfies ServerInfo);
  console.log(`grill-page serving ${origin}/${token}/`);
}
