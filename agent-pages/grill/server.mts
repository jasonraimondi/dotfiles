import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import type { ServerResponse } from 'node:http';
import { basename, dirname, extname, isAbsolute, join } from 'node:path';
import { mayReplace } from '../answer.mjs';
import { acceptedBlank, isBlank } from '../blank.mjs';
import { type Context, parseContext, show } from '../excerpt.mts';
import {
  HttpError,
  isRecord,
  readBody,
  readJsonBody,
  sendAsset,
  sendJson,
  sendText,
} from '../http.mts';
import type { Links, OpenItem, Page, Related, Request, Site, Tabs } from '../server.mts';
import { dirId as sessionId, home, readJson, writeJson } from '../store.mts';
import { shows, tenantKey, tenantOf, tenantPath } from '../tenant.mts';
import { type Unread, unreadAnswers } from '../unread.mts';
import { type AgentPane, focusPane, PANE_COMMANDS } from './hosts.mts';

export { sessionId };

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
  /** Set by Submit. A round submitted without it took the recommendation for each blank question that was not escalated. */
  blanksStayOpen?: true;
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
  /** The tenant of the first round. Only a session from an older version whose folder is gone lacks it, and shows only where every tenant does. */
  tenant?: string;
  agentPane: AgentPane | null;
  updated: number;
  /** Set by `grill-page done`; a new round clears it. */
  done?: { handoff: string | null; at: number } | null;
  /** Where the user moved the session on the page. Unset, it follows `done`. An open round overrides it. */
  group?: Group;
};
const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
/** Open grill pages that show every tenant. */
const PAGE = 'grill';
/** Open grill pages of the URL a request came to. */
const channel = (tenant: string | null) => (tenant === null ? PAGE : `${PAGE}:${tenant}`);
/** The open grill pages that list a session. */
const channelsOf = ({ tenant }: Pick<Session, 'tenant'>) =>
  tenant ? [PAGE, channel(tenantKey(tenant))] : [PAGE];

const sessionsPath = () => join(home(), 'sessions.json');

export function readSessions(): Session[] {
  return (readJson(sessionsPath()) as Session[] | null) ?? [];
}

const writeSessions = (sessions: Session[]) => writeJson(sessionsPath(), sessions);

/** Gives each session from an older version the tenant of the folder its agent ran in, if the folder is still there. */
export function adoptSessions(): void {
  const orphan = (s: Session) => !s.tenant && existsSync(s.cwd);
  const sessions = readSessions();
  if (!sessions.some(orphan)) return;
  writeSessions(sessions.map((s) => (orphan(s) ? { ...s, tenant: tenantOf(s.cwd) } : s)));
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

/**
 * The round `wait` reports on: the oldest one whose ending no `wait` has printed, else the latest.
 * An abort tells the agent to stop, so it no longer counts once the user has submitted a later round.
 */
export function roundToAwait(dir: string): Round | null {
  const rounds = allRounds(dir);
  const lastSubmitted = rounds.findLast((r) => r.status === 'submitted')?.n ?? 0;
  const unread = rounds.find((r) =>
    r.delivered === false &&
    (r.status === 'submitted' || (r.status === 'aborted' && r.n > lastSubmitted))
  );
  return unread ?? latestRound(dir);
}

export function markDelivered(dir: string, round: Round): void {
  if (round.delivered === false) {
    writeJson(roundPath(dir, round.n), { ...round, delivered: true });
  }
}

const skipped = (q: Question) => isBlank(q.draft);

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
    const accepted = acceptedBlank(round, q);
    const undecided = q.draft.unclear || (skipped(q) && accepted === null);
    const choice = q.draft.unclear
      ? 'unclear, so ask again'
      : skipped(q) && round.status === 'closed'
      ? 'answered in chat'
      : skipped(q) && accepted === null
      ? 'skipped, still undecided, so ask again'
      : skipped(q)
      ? `skipped, so the recommendation: ${accepted}`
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

const IMAGE_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
};

function groupOf(s: Session, open: boolean): Group {
  if (open) return 'active';
  // Older session files can hold a group that no longer exists.
  return GROUPS.find((g) => g === s.group) ?? (s.done ? 'done' : 'active');
}

const summaries = (tenant: string | null) =>
  readSessions().filter((s) => shows(tenant, s.tenant)).map((s) => {
    const latest = latestRound(s.dir);
    const open = latest?.status === 'open';
    return {
      ...s,
      group: groupOf(s, open),
      open,
      unanswered: open ? latest.questions.filter(skipped).length : 0,
    };
  });

type Summary = ReturnType<typeof summaries>[number];

/**
 * The submitted rounds of a grill no `wait` has printed. A finished grill needs no agent to read them.
 * A round that cannot be read must not take the list of every other grill with it.
 */
function unreadIn({ dir, done, group }: Summary): Unread | null {
  if (done || group === 'done') return null;
  try {
    const files = allRounds(dir)
      .filter((r) => r.status === 'submitted' && r.delivered === false)
      .map(({ n }) => ({ n, path: roundPath(dir, n) }));
    return unreadAnswers(files, { where: 'the grill page', command: 'grill-page wait', dir });
  } catch {
    return null;
  }
}

const waiting = (tenant: string | null): number =>
  summaries(tenant).reduce((sum, s) => sum + s.unanswered, 0);

export const sessionHref = (root: string, s: Pick<Session, 'id' | 'tenant'>) =>
  `${root}${tenantPath(s.tenant)}#${s.id}`;

const ENDED: Record<Exclude<Status, 'open'>, string> = {
  submitted: 'answered',
  aborted: 'aborted',
  closed: 'answered in chat',
};

/** The active grills whose agent runs in a terminal, the ones that wait on the user first. */
function related(terminal: string, root: string): Related[] {
  return summaries(null)
    .filter((s) => s.agentPane?.id === terminal && s.group === 'active')
    .sort((a, b) => Number(b.open) - Number(a.open))
    .flatMap((s) => {
      const { dir, topic, open, unanswered } = s;
      const latest = latestRound(dir);
      if (!latest) return [];
      const progress = latest.status === 'open'
        ? unanswered ? `open, ${unanswered} unanswered` : 'ready to submit'
        : ENDED[latest.status];
      return [{ title: topic, href: sessionHref(root, s), status: `Round ${latest.n} ${progress}`, open }];
    });
}

const openItems = (root: string): OpenItem[] =>
  summaries(null)
    .filter((s) => s.group === 'active')
    .map((s) => ({
      kind: 'Grill',
      title: s.topic,
      href: sessionHref(root, s),
      tenant: s.tenant,
      waiting: s.unanswered,
    }));

const get = (href: string) => ({ href, method: 'GET' as const });
const post = (href: string) => ({ href, method: 'POST' as const });

function sessionLinks(s: Summary, base: string): Links {
  const id = encodeURIComponent(s.id);
  return {
    self: get(`${base}api/session?id=${id}`),
    ...(s.agentPane && { focus: post(`${base}api/focus`) }),
    ...(!s.open && { move: post(`${base}api/move`) }),
    ...(s.group === 'done' && { dismiss: post(`${base}api/dismiss`) }),
    ...(s.done?.handoff && { handoff: get(`${base}api/handoff?session=${id}`) }),
  };
}

function roundLinks(round: Round, base: string): Links {
  if (round.status !== 'open') return {};
  return {
    draft: post(`${base}api/draft`),
    note: post(`${base}api/round-note`),
    veto: post(`${base}api/veto`),
    attach: post(`${base}api/attach`),
    submit: post(`${base}api/submit`),
    abort: post(`${base}api/abort`),
  };
}

const attachmentView = (session: string, a: Attachment, base: string) => ({
  ...a,
  href: `${base}api/file?${new URLSearchParams({ session, path: a.path })}`,
});

const announce = (tabs: Tabs, session: Session, message: Record<string, unknown>) => {
  for (const pages of channelsOf(session)) tabs.send(pages, { session: session.id, ...message });
  tabs.linksChanged();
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

const close = (tabs: Tabs, body: Record<string, unknown>, status: Status) => {
  const session = sessionById(body.session);
  const round = openRound(session, body.round);
  const closeNote = status === 'closed' && typeof body.note === 'string'
    ? { closeNote: body.note }
    : {};
  const blankRule = status === 'submitted' ? { blanksStayOpen: true } : {};
  writeJson(roundPath(session.dir, round.n), { ...round, status, ...closeNote, ...blankRule });
  touch(session);
  announce(tabs, session, { kind: status });
};

const push = async (tabs: Tabs, req: Request['req']) => {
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
    tenant: existing?.tenant ?? str(body.tenant) ?? undefined,
    agentPane,
    updated: Date.now(),
    done: null,
  };
  writeSessions([session, ...sessions.filter((s) => s.id !== id)]);
  announce(tabs, session, { kind: 'round', topic: session.topic });
  return { round: round.n, appended };
};

/** Whether a save sets a field. A page that shares its fields names the `changed` ones, and an older page sets all. */
const sets = (body: Record<string, unknown>, field: string) =>
  !Array.isArray(body.changed) || body.changed.includes(field);

/**
 * Refuses a save that would replace an answer its page has not shown. `base` lists for each field the values the page
 * knew. An older page sends none.
 */
const requireSeen = ({ base, ...body }: Record<string, unknown>, saved: object) => {
  const now: [string, unknown][] = Object.entries(saved);
  if (isRecord(base) && now.some(([field, value]) => {
    const known = base[field];
    return sets(body, field) && Array.isArray(known) && !mayReplace(known, value);
  })) {
    throw new HttpError(412, 'another page has saved a newer answer');
  }
};

/** Tells the open pages that there is input to show. `page` lets the one that saved it skip that. */
const announceDraft = (tabs: Tabs, session: Session, page: unknown) => {
  for (const pages of channelsOf(session)) tabs.send(pages, { session: session.id, kind: 'draft', page });
};

const saveDraft = async (tabs: Tabs, req: Request['req']) => {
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
  requireSeen(body, question.draft);
  const wasSkipped = skipped(question);
  question.draft = {
    ...question.draft,
    ...(sets(body, 'selected') && { selected }),
    ...(sets(body, 'notes') && { notes: body.notes }),
    ...(sets(body, 'unclear') && { unclear: body.unclear ?? question.draft.unclear }),
  };
  writeJson(roundPath(session.dir, round.n), round);
  announceDraft(tabs, session, body.page);
  if (skipped(question) !== wasSkipped) tabs.linksChanged();
};

const saveRoundNote = async (tabs: Tabs, req: Request['req']) => {
  const body = await readJsonBody(req);
  const session = sessionById(body.session);
  const round = openRound(session, body.round);
  if (typeof body.notes !== 'string') {
    throw new HttpError(400, '"notes" must be a string');
  }
  requireSeen(body, { notes: round.notes });
  writeJson(roundPath(session.dir, round.n), { ...round, notes: body.notes });
  announceDraft(tabs, session, body.page);
};

const saveVeto = async (tabs: Tabs, req: Request['req']) => {
  const body = await readJsonBody(req);
  const session = sessionById(body.session);
  const round = openRound(session, body.round);
  const settled = round.settled.find((s) => s.id === body.id);
  if (!settled) throw new HttpError(404, `no settled decision ${String(body.id)}`);
  if (typeof body.vetoed !== 'boolean' || typeof body.reason !== 'string') {
    throw new HttpError(400, '"vetoed" must be a boolean and "reason" a string');
  }
  requireSeen(body, settled.veto);
  settled.veto = {
    vetoed: sets(body, 'vetoed') ? body.vetoed : settled.veto.vetoed,
    reason: sets(body, 'reason') ? body.reason : settled.veto.reason,
  };
  writeJson(roundPath(session.dir, round.n), round);
  announceDraft(tabs, session, body.page);
};

const attach = async (req: Request['req'], q: URLSearchParams, base: string) => {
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
  return attachmentView(session.id, attachment, base);
};

const finish = async (tabs: Tabs, req: Request['req']) => {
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
  announce(tabs, session, { kind: 'done' });
};

const move = async (tabs: Tabs, req: Request['req']) => {
  const body = await readJsonBody(req);
  const session = sessionById(body.session);
  const group = GROUPS.find((g) => g === body.group);
  if (!group) throw new HttpError(400, `"group" must be one of ${GROUPS.join(', ')}`);
  if (group === 'done' && latestRound(session.dir)?.status === 'open') {
    throw new HttpError(409, 'a session with an open round stays active');
  }
  writeSessions(readSessions().map((s) => s.id === session.id ? { ...s, group } : s));
  announce(tabs, session, { kind: 'moved' });
};

const sendHandoff = (res: ServerResponse, query: URLSearchParams) => {
  const handoff = sessionById(query.get('session')).done?.handoff;
  if (!handoff || !existsSync(handoff)) throw new HttpError(404, 'no handoff');
  sendText(res, 200, readFileSync(handoff));
};

const sendFile = (res: ServerResponse, query: URLSearchParams) => {
  const session = sessionById(query.get('session'));
  let real: string;
  try {
    real = realpathSync(query.get('path') ?? '');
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

const sessionView = (id: string | null, { base, related }: Site) => {
  const session = summaries(null).find((s) => s.id === id);
  if (!session) throw new HttpError(404, `no session ${String(id)}`);
  const rounds = allRounds(session.dir).map((round) => ({
    ...round,
    links: roundLinks(round, base),
    settledHeading: round.questions.some((q) => q.panel.length > 0)
      ? 'Settled by the panel'
      : 'Decided without you',
    questions: round.questions.map((q) => ({
      ...q,
      context: q.context.map(show),
      draft: {
        ...q.draft,
        attachments: q.draft.attachments.map((a) => attachmentView(session.id, a, base)),
      },
    })),
  }));
  return {
    ...session,
    links: sessionLinks(session, base),
    related: related(session.agentPane?.id),
    rounds,
  };
};

async function handle({ req, res, path, query, tenant, site }: Request): Promise<void> {
  const { tabs, base } = site;
  switch (`${req.method} ${path}`) {
    case 'GET ':
      return sendAsset(res, 'html', join(import.meta.dirname, 'page.html'));
    case 'GET events':
      return tabs.open(req, res, channel(tenant));
    case 'GET api/sessions':
      return sendJson(res, summaries(tenant).map((s) => ({
        ...s,
        unread: unreadIn(s),
        links: sessionLinks(s, base),
      })));
    case 'GET api/session':
      return sendJson(res, sessionView(query.get('id'), site));
    case 'GET api/file':
      return sendFile(res, query);
    case 'GET api/handoff':
      return sendHandoff(res, query);
    case 'POST api/push':
      return sendJson(res, await push(tabs, req));
    case 'POST api/draft':
      await saveDraft(tabs, req);
      return sendJson(res, { ok: true });
    case 'POST api/round-note':
      await saveRoundNote(tabs, req);
      return sendJson(res, { ok: true });
    case 'POST api/veto':
      await saveVeto(tabs, req);
      return sendJson(res, { ok: true });
    case 'POST api/attach':
      return sendJson(res, await attach(req, query, base));
    case 'POST api/submit':
      close(tabs, await readJsonBody(req), 'submitted');
      return sendJson(res, { ok: true });
    case 'POST api/abort':
      close(tabs, await readJsonBody(req), 'aborted');
      return sendJson(res, { ok: true });
    case 'POST api/close':
      close(tabs, await readJsonBody(req), 'closed');
      return sendJson(res, { ok: true });
    case 'POST api/done':
      await finish(tabs, req);
      return sendJson(res, { ok: true });
    case 'POST api/move':
      await move(tabs, req);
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
      announce(tabs, session, { kind: 'dismissed' });
      return sendJson(res, { ok: true });
    }
    default:
      return sendText(res, 404, 'not found');
  }
}

export const grillPage: Page = {
  name: 'Grills',
  mount: '',
  localOnly: ['api/push', 'api/done'],
  waiting,
  tenants: () => readSessions().flatMap((s) => s.tenant ?? []),
  related,
  openItems,
  handle,
};
