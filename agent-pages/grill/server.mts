import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { basename, isAbsolute, join } from 'node:path';
import { mayReplace } from '../answer.mjs';
import { type Attachment, readAttachmentBody, storeAttachment, usedAttachments } from '../attach.mts';
import { acceptedBlank, isBlank } from '../blank.mjs';
import { show, wrongExcerpts } from '../excerpt.mts';
import {
  HttpError,
  isRecord,
  readJsonBody,
  sendAsset,
  sendFileIn,
  sendHandoff,
  sendJson,
  sendText,
} from '../http.mts';
import { isMedia, keepPictures, pictureLines, sendPicture } from '../pictures.mts';
import { lenient, type Peer, type Question as AskedQuestion } from '../question.mts';
import { ignoredFields, list, object, parse, warningLines } from '../schema.mts';
import { isLate, type Saves, withSave } from '../saves.mts';
import type { Links, OpenItem, Page, Related, Request, Site, Tabs } from '../server.mts';
import { dirId as sessionId, home, readJson, writeJson } from '../store.mts';
import { requireOwner, shows, tenantKey, tenantOf, tenantPath } from '../tenant.mts';
import { shellQuote, type Unread, unreadAnswers } from '../unread.mts';
import { attachmentLines, oneLine, written } from '../written.mts';
import { type AgentPane, focusPane, parseAgentPane } from '../hosts.mts';

export { sessionId };

type Draft = {
  selected: string[];
  notes: string;
  unclear: boolean;
  attachments: Attachment[];
};
type Question = AskedQuestion & { panel: Peer[]; draft: Draft };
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
  /** Set by Submit, so that a page that did not get the reply can send the same one again. */
  submitKey?: string;
  /** Only while the round is open. */
  saves?: Saves;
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
  /** The tenant of the first round. Only a session from an older version whose folder is gone lacks it. */
  tenant?: string;
  agentPane: AgentPane | null;
  updated: number;
  /** Set by `grill-page done`; a new round clears it. */
  done?: { handoff: string | null; at: number } | null;
  /** Where the user moved the session on the page. Unset, it follows `done`. An open round overrides it. */
  group?: Group;
};
/** The open grill pages that list a session. */
const channelOf = ({ tenant }: Pick<Session, 'tenant'>) => `grill:${tenantKey(tenant)}`;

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

/** Whether a folder holds a grill. */
export const hasRound = (dir: string) => existsSync(roundPath(dir, 1));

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

const deliveredPath = (dir: string, n: number) =>
  join(dir, 'rounds', `${n}.delivered`);

const isDelivered = (dir: string, round: Round) =>
  round.delivered !== false || existsSync(deliveredPath(dir, round.n));

function markDelivered(dir: string, round: Round): void {
  if (round.delivered === false) {
    writeJson(roundPath(dir, round.n), { ...round, delivered: true });
  }
}

/**
 * The ended rounds no `wait` has printed, the oldest first: `submitted`, `aborted` after the last submitted round, or
 * `closed` when it is the newest, because the agent that closed it knows how it ended.
 */
export function claimableRounds(dir: string): Round[] {
  const rounds = allRounds(dir);
  const lastSubmitted = rounds.findLast((r) => r.status === 'submitted')?.n ?? 0;
  return rounds.filter((round) => (round.status === 'submitted' ||
    (round.status === 'aborted' && round.n > lastSubmitted) ||
    (round.status === 'closed' && round === rounds.at(-1))) && !isDelivered(dir, round));
}

/** Atomically claims the oldest of them. Creating `<n>.delivered` with `wx` guarantees only one waiter wins each round. */
export function claimRound(dir: string): Round | null {
  for (const round of claimableRounds(dir)) {
    try {
      writeFileSync(deliveredPath(dir, round.n), `${new Date().toISOString()}\n`, { flag: 'wx' });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') continue;
      throw err;
    }
    markDelivered(dir, round);
    return round;
  }
  return null;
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
      selected: q.draft.unclear ? [] : q.draft.selected,
      notes: q.draft.notes,
      skipped: skipped(q),
      unclear: q.draft.unclear,
      attachments: usedAttachments(q.draft.attachments, q.draft.notes),
    })),
  };
}

/** What the user entered on the page in a round that ended in chat, if anything. He never pressed Submit. */
export function notSubmittedIn(round: Round) {
  const { roundNotes, vetoes, answers } = answersOf(round);
  const entered = answers.filter((a) => !a.skipped);
  if (!roundNotes.trim() && !vetoes.length && !entered.length) return {};
  return { notSubmitted: { roundNotes, vetoes, answers: entered } };
}

const NOT_SUBMITTED = 'entered on the page, not submitted';

/**
 * What `log` prints for one submitted or closed round. Each bullet that the user did not submit says so, for an agent
 * that copies only that one.
 */
export function roundLog(round: Round): string {
  const isClosed = round.status === 'closed';
  const entered = (label: string) => (isClosed ? `${label} (${NOT_SUBMITTED})` : label);
  const out = [`## Round ${round.n}: ${oneLine(round.title)}`, ''];
  if (isClosed) {
    out.push(...(round.closeNote?.trim() ? written('Answered in chat', round.closeNote) : ['- Answered in chat']), '');
  }
  if (round.notes.trim()) out.push(...written(entered('Note'), round.notes), '');
  for (const q of round.questions) {
    out.push(`### ${oneLine(q.header || q.id)}`, '', q.question, '');
    const accepted = acceptedBlank(round, q);
    const undecided = q.draft.unclear || (skipped(q) && accepted === null);
    const choice = q.draft.unclear
      ? 'unclear, so ask again'
      : skipped(q) && isClosed
      ? 'answered in chat'
      : skipped(q) && accepted === null
      ? 'skipped, still undecided, so ask again'
      : skipped(q)
      ? `skipped, so the recommendation: ${accepted}`
      : q.draft.selected.join(', ') || 'none';
    out.push(
      ...pictureLines(q.context),
      `- ${skipped(q) ? 'Choice' : entered('Choice')}: ${oneLine(choice)}`,
      ...written(entered('Notes'), q.draft.notes),
      ...attachmentLines(usedAttachments(q.draft.attachments, q.draft.notes), entered('Attachment')),
    );
    const rejected = q.options
      .filter((o) => !q.draft.selected.includes(o.label))
      .filter((o) => !(skipped(q) && o.recommended))
      .map((o) => (o.recommended ? `${o.label} (recommended)` : o.label));
    if (rejected.length && !undecided && !isClosed) {
      out.push(`- Rejected: ${oneLine(rejected.join(', '))}`);
    }
    out.push('');
  }
  if (round.settled.length) {
    out.push('### Settled', '');
    const vetoed = isClosed ? `vetoed: ${NOT_SUBMITTED}` : 'vetoed';
    const unvetoed = isClosed ? 'not vetoed on the page' : 'kept';
    for (const s of round.settled) {
      const why = s.reason ? ` — ${s.reason}` : '';
      out.push(oneLine(`- ${s.id}: ${s.decision}${why} (${s.veto.vetoed ? vetoed : unvetoed})`));
      if (s.veto.vetoed) out.push(...written(entered(oneLine(`Reason for the veto of ${s.id}`)), s.veto.reason));
    }
    out.push('');
  }
  return out.join('\n');
}

/** Fills fields that rounds written by older versions lack. */
export function readRound(dir: string, n: number): Round {
  const path = roundPath(dir, n);
  let round: Round;
  try {
    round = JSON.parse(readFileSync(path, 'utf8')) as Round;
    if (!isRecord(round) || !Array.isArray(round.questions)) throw new Error('it holds no round');
  } catch (err) {
    throw new Error(`cannot read ${path}: ${(err as Error).message}`);
  }
  round.notes ??= '';
  for (const q of round.questions) q.draft.unclear ??= false;
  return round;
}

const loggedRoundErrors = new Set<string>();

function safeLatestRound(dir: string): Round | null {
  try {
    return latestRound(dir);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const key = `${dir}:${message}`;
    if (!loggedRoundErrors.has(key)) {
      loggedRoundErrors.add(key);
      console.error(`grill: ignoring damaged round in ${dir}: ${message}`);
    }
    return null;
  }
}

const roundPath = (dir: string, n: number) =>
  join(dir, 'rounds', `${n}.json`);

function optionalArray(value: unknown, at: string): unknown[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new HttpError(400, `${at} must be an array`);
  return value;
}

function parseSettled(s: unknown, at: string): Omit<Settled, 'veto'> {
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
  };
}

const newSettled = (decided: Omit<Settled, 'veto'>): Settled => ({ ...decided, veto: { vetoed: false, reason: '' } });

const newQuestion = (asked: AskedQuestion): Question => ({
  panel: [],
  ...asked,
  draft: { selected: [], notes: '', unclear: false, attachments: [] },
});

function firstDuplicate(ids: string[]): string | undefined {
  return ids.find((id, i) => ids.indexOf(id) !== i);
}

function parseRound(
  input: unknown,
): { title?: string; questions: AskedQuestion[]; settled: Omit<Settled, 'veto'>[] } {
  if (!isRecord(input)) throw new HttpError(400, 'a round must be an object');
  const questions = parse(object({ questions: list(lenient) }), input).questions;
  const settled = optionalArray(input.settled, 'settled').map((s, i) =>
    parseSettled(s, `settled[${i}]`)
  );
  if (questions.length === 0 && settled.length === 0) {
    throw new HttpError(400, 'a round needs "questions" or "settled" entries');
  }
  const dupe = firstDuplicate([...questions.map((q) => q.id), ...settled.map((s) => s.id)]);
  if (dupe) throw new HttpError(400, `id "${dupe}" appears twice`);
  return {
    title: typeof input.title === 'string' ? input.title : undefined,
    questions,
    settled,
  };
}

/** What a round that can be read says without effect. */
export function roundWarnings(input: unknown): string[] {
  const read = parseRound(input);
  return warningLines(input, ignoredFields(input, read), wrongExcerpts(read.questions, ['questions']));
}

function groupOf(s: Session, open: boolean): Group {
  if (open) return 'active';
  // Older session files can hold a group that no longer exists.
  return GROUPS.find((g) => g === s.group) ?? (s.done ? 'done' : 'active');
}

const summaries = (tenant: string | null) =>
  readSessions().filter((s) => shows(tenant, s.tenant)).map((s) => {
    const latest = safeLatestRound(s.dir);
    const open = latest?.status === 'open';
    return {
      ...s,
      group: groupOf(s, open),
      open,
      unanswered: open ? latest.questions.filter(skipped).length : 0,
    };
  });

type Summary = ReturnType<typeof summaries>[number];

const unreadRounds = (dir: string) => allRounds(dir).filter((r) => r.status === 'submitted' && !isDelivered(dir, r));

/**
 * The submitted rounds of a grill no `wait` has printed. A finished grill needs no agent to read them.
 * A round that cannot be read must not take the list of every other grill with it.
 */
function unreadIn({ dir, done, group }: Summary): Unread | null {
  if (done || group === 'done') return null;
  try {
    const files = unreadRounds(dir).map(({ n }) => ({ n, path: roundPath(dir, n) }));
    return unreadAnswers(files, { where: 'the grill page', command: 'grill-page wait', dir });
  } catch {
    return null;
  }
}

/** Refuses to let an agent end a grill that holds answers no agent has read, or may hold them. */
function requireRead(dir: string): void {
  let unread: Round[];
  try {
    unread = unreadRounds(dir);
  } catch (err) {
    throw new HttpError(409, `${(err as Error).message}. Repair that file, or ask the user to move the grill to Done on the page.`);
  }
  if (unread.length) {
    throw new HttpError(409, `no agent has read round ${unread[0].n}. Read it first: grill-page wait ${shellQuote(dir)}`);
  }
}

const waiting = (tenant: string): number =>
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
      const latest = safeLatestRound(dir);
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
  tabs.send(channelOf(session), { session: session.id, ...message });
  tabs.linksChanged();
};

/** Tells the user of news in a grill, on whatever page he has open. */
const notify = (tabs: Tabs, { id, tenant, topic }: Session, title: string, body: string) =>
  tabs.notify({ id: `grill:${id}:${randomUUID()}`, title: `${topic}: ${title}`, body, tag: `grill:${id}`, path: tenantPath(tenant), parts: [id] });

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

/** Refuses a Submit from a page that showed another answer than the round holds. An older page sends no `seen`. */
const requireSeenSubmit = (round: Round, seen: unknown) => {
  if (!isRecord(seen) || !isRecord(seen.inputs)) return;
  const { notes, inputs } = seen;
  if (![...round.questions, ...round.settled].every(({ id }) => isRecord(inputs[id]))) {
    throw new HttpError(409, 'something was added to the round. Check it, then submit again.');
  }
  const isSeen = (now: object, input: unknown) =>
    isRecord(input) && Object.entries(input).every(([field, value]) => mayReplace([value], (now as Record<string, unknown>)[field]));
  if (
    notes !== round.notes || !round.questions.every((q) => isSeen(q.draft, inputs[q.id])) ||
    !round.settled.every((s) => isSeen(s.veto, inputs[s.id]))
  ) {
    throw new HttpError(409, 'an answer changed on another page. Check it, then submit again.');
  }
};

const isSubmittedBy = ({ dir }: Session, n: unknown, key: string) =>
  typeof n === 'number' && existsSync(roundPath(dir, n)) && readRound(dir, n).submitKey === key;

const close = (tabs: Tabs, body: Record<string, unknown>, status: Status) => {
  const session = sessionById(body.session);
  if (status === 'submitted' && typeof body.key === 'string' && isSubmittedBy(session, body.round, body.key)) return;
  const { saves: _over, ...round } = openRound(session, body.round);
  if (status === 'submitted') requireSeenSubmit(round, body.seen);
  const closeNote = status === 'closed' && typeof body.note === 'string'
    ? { closeNote: body.note }
    : {};
  const blankRule = status === 'submitted'
    ? { blanksStayOpen: true, ...(typeof body.key === 'string' && { submitKey: body.key }) }
    : {};
  writeJson(roundPath(session.dir, round.n), { ...round, status, ...closeNote, ...blankRule });
  touch(session);
  announce(tabs, session, { kind: status });
};

const push = async (tabs: Tabs, req: Request['req']) => {
  const body = await readJsonBody(req);
  if (typeof body.dir !== 'string' || !isAbsolute(body.dir)) {
    throw new HttpError(400, '"dir" must be an absolute path');
  }
  const { title, ...sent } = parseRound(body.round);
  const incoming = { title, questions: sent.questions.map(newQuestion), settled: sent.settled.map(newSettled) };
  const agentPane = parseAgentPane(body.agentPane);
  const str = (v: unknown) => (typeof v === 'string' && v !== '' ? v : null);
  mkdirSync(body.dir, { recursive: true });
  const dir = realpathSync(body.dir);
  const id = sessionId(dir);
  requireOwner('session', dir, readSessions().find((s) => s.id === id)?.tenant, str(body.tenant) ?? undefined);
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
  keepPictures(dir, incoming.questions.flatMap((q) => q.context.filter(isMedia)));
  writeJson(roundPath(dir, round.n), round);

  const sessions = readSessions();
  const existing = sessions.find((s) => s.id === id);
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
  notify(tabs, session, 'your turn', 'New questions are waiting.');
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
const announceDraft = (tabs: Tabs, session: Session, page: unknown) =>
  tabs.send(channelOf(session), { session: session.id, kind: 'draft', page });

const tellLive: Page['tellLive'] = (tabs, terminals) => {
  for (const session of readSessions()) {
    if (!session.agentPane || !terminals.has(session.agentPane.id)) continue;
    tabs.send(channelOf(session), { session: session.id, kind: 'live' });
  }
};

/** Returns what the reply says besides `ok`: a page whose save was `late` may show what is no longer so. */
const saveDraft = async (tabs: Tabs, req: Request['req']): Promise<{ late?: true }> => {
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
  if (isLate(round.saves, question.id, body)) return { late: true };
  requireSeen(body, question.draft);
  const wasSkipped = skipped(question);
  question.draft = {
    ...question.draft,
    ...(sets(body, 'selected') && { selected }),
    ...(sets(body, 'notes') && { notes: body.notes }),
    ...(sets(body, 'unclear') && { unclear: body.unclear ?? question.draft.unclear }),
  };
  writeJson(roundPath(session.dir, round.n), { ...round, ...withSave(round.saves, question.id, body) });
  announceDraft(tabs, session, body.page);
  if (skipped(question) !== wasSkipped) tabs.linksChanged();
  return {};
};

const saveRoundNote = async (tabs: Tabs, req: Request['req']): Promise<{ late?: true }> => {
  const body = await readJsonBody(req);
  const session = sessionById(body.session);
  const round = openRound(session, body.round);
  if (typeof body.notes !== 'string') {
    throw new HttpError(400, '"notes" must be a string');
  }
  if (isLate(round.saves, '', body)) return { late: true };
  requireSeen(body, { notes: round.notes });
  writeJson(roundPath(session.dir, round.n), { ...round, notes: body.notes, ...withSave(round.saves, '', body) });
  announceDraft(tabs, session, body.page);
  return {};
};

const saveVeto = async (tabs: Tabs, req: Request['req']): Promise<{ late?: true }> => {
  const body = await readJsonBody(req);
  const session = sessionById(body.session);
  const round = openRound(session, body.round);
  const settled = round.settled.find((s) => s.id === body.id);
  if (!settled) throw new HttpError(404, `no settled decision ${String(body.id)}`);
  if (typeof body.vetoed !== 'boolean' || typeof body.reason !== 'string') {
    throw new HttpError(400, '"vetoed" must be a boolean and "reason" a string');
  }
  if (isLate(round.saves, settled.id, body)) return { late: true };
  requireSeen(body, settled.veto);
  settled.veto = {
    vetoed: sets(body, 'vetoed') ? body.vetoed : settled.veto.vetoed,
    reason: sets(body, 'reason') ? body.reason : settled.veto.reason,
  };
  writeJson(roundPath(session.dir, round.n), { ...round, ...withSave(round.saves, settled.id, body) });
  announceDraft(tabs, session, body.page);
  return {};
};

const attach = async (req: Request['req'], q: URLSearchParams, base: string) => {
  const target = () => {
    const session = sessionById(q.get('session'));
    const round = openRound(session, Number(q.get('round')));
    return { session, round, question: questionIn(round, q.get('id')) };
  };
  target();
  const data = await readAttachmentBody(req);
  // Other requests can change the round while the body arrives, so read it again.
  const { session, round, question } = target();
  const k = round.questions.reduce((sum, x) => sum + x.draft.attachments.length, 0) + 1;
  const attachment = storeAttachment(session.dir, {
    prefix: `r${round.n}`,
    number: k,
    name: q.get('name'),
    contentType: req.headers['content-type'],
    data,
  });
  question.draft.attachments.push(attachment);
  writeJson(roundPath(session.dir, round.n), round);
  return attachmentView(session.id, attachment, base);
};

const finish = async (tabs: Tabs, req: Request['req']) => {
  const body = await readJsonBody(req);
  const session = sessionById(body.session);
  const latest = safeLatestRound(session.dir);
  if (latest?.status === 'open') {
    throw new HttpError(409, `round ${latest.n} is still open`);
  }
  requireRead(session.dir);
  let handoff: string | null = null;
  if (body.handoff !== undefined) {
    if (typeof body.handoff !== 'string' || !isAbsolute(body.handoff)) {
      throw new HttpError(400, '"handoff" must be an absolute path');
    }
    if (!statSync(body.handoff, { throwIfNoEntry: false })?.isFile()) throw new HttpError(400, `no file ${body.handoff}`);
    handoff = body.handoff;
  }
  const at = Date.now();
  writeSessions(
    readSessions().map((s) =>
      s.id === session.id ? { ...s, updated: at, done: { handoff, at }, group: undefined } : s
    ),
  );
  announce(tabs, session, { kind: 'done' });
  notify(tabs, session, 'grill finished', 'The handoff is ready.');
};

const move = async (tabs: Tabs, req: Request['req']) => {
  const body = await readJsonBody(req);
  const session = sessionById(body.session);
  const group = GROUPS.find((g) => g === body.group);
  if (!group) throw new HttpError(400, `"group" must be one of ${GROUPS.join(', ')}`);
  if (group === 'done' && safeLatestRound(session.dir)?.status === 'open') {
    throw new HttpError(409, 'a session with an open round stays active');
  }
  writeSessions(readSessions().map((s) => s.id === session.id ? { ...s, group } : s));
  announce(tabs, session, { kind: 'moved' });
};

const sessionView = (id: string | null, { base, htmlHref, related, addressOf }: Site) => {
  const session = summaries(null).find((s) => s.id === id);
  if (!session) throw new HttpError(404, `no session ${String(id)}`);
  const pictureHref = (name: string) => `${base}api/picture?${new URLSearchParams({ session: session.id, name })}`;
  const rounds = allRounds(session.dir).map(({ saves: _saves, submitKey: _key, ...round }) => ({
    ...round,
    links: roundLinks(round, base),
    settledHeading: round.questions.some((q) => q.panel.length > 0)
      ? 'Settled by the panel'
      : 'Decided without you',
    questions: round.questions.map((q) => ({
      ...q,
      context: q.context.map((c) => show(c, pictureHref, (name) => htmlHref(session.id, name))),
      draft: {
        ...q.draft,
        attachments: q.draft.attachments.map((a) => attachmentView(session.id, a, base)),
      },
    })),
  }));
  return {
    ...session,
    ...(session.agentPane && { agentPane: { ...session.agentPane, ...addressOf(session.agentPane.id) } }),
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
      return tabs.open(req, res, `grill:${tenant}`);
    case 'GET api/sessions':
      return sendJson(res, summaries(tenant).map((s) => ({
        ...s,
        unread: unreadIn(s),
        links: sessionLinks(s, base),
      })));
    case 'GET api/session':
      return sendJson(res, sessionView(query.get('id'), site));
    case 'GET api/file':
      return sendFileIn(res, join(sessionById(query.get('session')).dir, 'attachments'), query.get('path') ?? '');
    case 'GET api/picture':
      return sendPicture(req, res, sessionById(query.get('session')).dir, query.get('name'));
    case 'GET api/handoff':
      return sendHandoff(res, sessionById(query.get('session')).done?.handoff);
    case 'POST api/push':
      return sendJson(res, await push(tabs, req));
    case 'POST api/draft':
      return sendJson(res, { ok: true, ...await saveDraft(tabs, req) });
    case 'POST api/round-note':
      return sendJson(res, { ok: true, ...await saveRoundNote(tabs, req) });
    case 'POST api/veto':
      return sendJson(res, { ok: true, ...await saveVeto(tabs, req) });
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
      if (groupOf(session, safeLatestRound(session.dir)?.status === 'open') !== 'done') {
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
  localOnly: ['api/push', 'api/done', 'api/close'],
  waiting,
  tenants: () => readSessions().flatMap((s) => s.tenant ?? []),
  tellLive,
  related,
  folderOf: (id) => readSessions().find((s) => s.id === id)?.dir,
  openItems,
  handle,
};
