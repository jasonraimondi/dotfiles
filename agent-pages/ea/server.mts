import { createHash, randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import type { ServerResponse } from 'node:http';
import { isAbsolute, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { asksSame, draftText, editable, isEditOf, isSameItem, mayReplace, sameWords, sends, wordsAsked } from '../answer.mjs';
import {
  type Attachment,
  type AttachmentView,
  isAttachment,
  readAttachmentBody,
  storeAttachment,
  usedAttachments,
} from '../attach.mts';
import { show } from '../excerpt.mts';
import { type AgentPane, focusPane, parseAgentPane } from '../hosts.mts';
import { fromPage, HttpError, InputError, isRecord, readJsonBody, readRegularFile, sendAsset, sendFileIn, sendHandoff, sendJson, sendText } from '../http.mts';
import { defaultPlace, hasTeams, isTicketNumber, type Place, ticketRef, type TicketRef, ticketWarning } from '../linear.mts';
import { hasNotebook, hasTicket, hasTickets, isOpen, kindOf, type LocalTicket, makeTicket, minute, moveAsAgent, moveOnPage, readTickets, ticketFrom, ticketText, undoOf } from '../local-tickets.mts';
import { hasHidden, isEdit } from '../message.mjs';
import { offers, readTicket } from '../new-ticket.mjs';
import { keepPictures, sendPicture } from '../pictures.mts';
import { isLate, type Saves, withSave } from '../saves.mts';
import type { Links, OpenItem, Page, Related, Request, Site, Tabs } from '../server.mts';
import { THREAD_WARNING, type ThreadRef } from '../slack/thread.mts';
import { dirId as deskId, home, readJson, writeJson } from '../store.mts';
import { compareTenantOrder, readTenantOrder } from '../tenant-order.mts';
import { nameOfKey, requireOwner, shows, tenantKey, tenantName, tenantPath } from '../tenant.mts';
import { shellQuote, type Unread, unreadAnswers } from '../unread.mts';
import {
  type Approval,
  approvalOf,
  type Brief,
  type Decision,
  decisionsOf,
  DONE,
  figuresOf,
  type Item,
  itemsOf,
  MAX_EDIT_LENGTH,
  parseBrief,
  picturesOf,
  settledKey,
  unfinishedNeeds,
  type Workstream,
} from './brief.mts';
import {
  appendEntry, type Conversations, conversationsOf, isMessage, type Line, MAX_TEXT, type Message, parseEntry, parseMessage,
  readEntries, type SentMessage, titleOf,
} from './conversation.mts';
import { historyOf } from './history.mts';
import { Caller, refusalFor } from './handover.mts';
import { closesOld, type EaState, Launcher, recordFirstWrite, recordPane, setClosesOld, unfit } from './launch.mts';
import { type Answered, type PastAnswer, pastAnswers } from './log.mts';
import { ticketsOf } from './ticket-state.mjs';
import { dropReworded, hasLater, laterOf, marksOf, setLater, takeBack } from './later.mts';
import { readMemory } from './memory.mts';
import type { DeskFacts } from './next.mts';
import { parallelOf, setParallel } from './parallel.mts';
import { setStar, starsOf } from './stars.mts';

/** The user's text for the message of an action or the draft for Linear. `newer` says that the agent changed its own after the edit. */
type Edit = { text: string; newer: boolean };
/**
 * What the user has entered for one item: the labels they picked, a note, their edit of a message or a comment, whether they
 * asked to explain it, and any attached files. A field that few answers have is left out of the others.
 */
type Answer = { picked: string[]; notes: string; edit?: Edit; unclear?: true; attachments?: Attachment[] };
/**
 * What the user typed on an item and had not sent when a push took the item off the brief, with the words of the item.
 * It is no answer: only the page shows it, and nothing sends it or tells an agent what it says. A text that changes
 * gets a new `id`, so nobody dismisses one that he has not seen.
 */
type Kept = {
  id: string; key: string; workstream: string; title: string; text: string; notes: string; message?: string; attachments?: Attachment[];
};
/** What the page keeps between submissions, keyed "workstream/item", or "workstream/settled/decision". */
type Desk = {
  notes: string;
  drafts: Record<string, Answer>;
  sent: Record<string, Answer & { at: string }>;
  /** The edited messages that the user sent and then undid. The agent still has them. */
  undone: Record<string, string>;
  /** Next attachment marker number on this desk; never decreases or resets. */
  nextAttachment?: number;
  /** Files uploaded to this desk, keyed by item key or "" for the whole-submission note. */
  uploads?: Record<string, Attachment[]>;
  saves?: Saves;
  kept?: Kept[];
};
export type SentWorkstream = {
  id: string;
  answers: {
    id: string; escalated: boolean; selected: string[]; notes: string; skipped: false; unclear?: true; attachments?: Attachment[];
    /** The final text of a comment for a ticket or of a new ticket, only when the user approved it. */
    approved?: Approval;
    /** His edit of such a text, only when he did not approve it. */
    message?: string;
  }[];
  concerns: { id: string; response: string | null; notes: string; attachments?: Attachment[] }[];
  /** `message` is the user's text, only when they edited the agent's. */
  actions: { id: string; done: boolean; notes: string; message?: string; attachments?: Attachment[] }[];
  /** Left out when there are none. */
  vetoes?: { id: string; decision: string; reason: string }[];
};
export type Submission = {
  submittedAt: string;
  notes: string;
  attachments?: Attachment[];
  workstreams: SentWorkstream[];
  /** What the user wrote in a conversation. Such a submission has no notes and answers no item. */
  message?: Message;
  /** Tells an agent whose skill does not know messages what one is. */
  howToAnswer?: string;
};
export type ClaimedSubmission = { n: number; brief: number } & Submission;

const MOUNT = 'ea/';

/** The desk's page below the token, among the pages of the tenant the server keeps for it. */
export const deskPath = (dir: string) => deskHref('', deskId(dir), desks()[deskId(dir)]?.tenant);

const deskHref = (root: string, id: string, tenant: string | undefined) =>
  `${root}${tenantPath(tenant)}${MOUNT}${id}/`;

/** The numbers of the files `1.json`, `2.json`, … in a folder, in order. */
export function numbered(folder: string): number[] {
  if (!existsSync(folder)) return [];
  return readdirSync(folder)
    .filter((f) => /^\d+\.json$/.test(f))
    .map((f) => Number.parseInt(f, 10))
    .sort((a, b) => a - b);
}

export const hasBrief = (dir: string) => {
  try {
    return numbered(join(dir, 'briefs')).length > 0;
  } catch {
    return false;
  }
};

function readBrief(dir: string, n: number): Brief {
  const brief = JSON.parse(readFileSync(join(dir, 'briefs', `${n}.json`), 'utf8')) as Brief;
  if (!isRecord(brief) || !Array.isArray(brief.workstreams)) throw new Error(`brief ${n} is damaged`);
  // Briefs from older versions have no tasks.
  for (const ws of brief.workstreams) ws.tasks ??= [];
  return brief;
}

function currentBrief(dir: string): { n: number; brief: Brief } | null {
  const n = numbered(join(dir, 'briefs')).at(-1);
  return n === undefined ? null : { n, brief: readBrief(dir, n) };
}

const loggedDamage = new Set<string>();

/** What `read` makes of the files of a desk, or null when one is damaged, because every page asks about all desks. */
function unlessDamaged<T>(dir: string, read: () => T): T | null {
  try {
    return read();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const key = `${dir}:${message}`;
    if (!loggedDamage.has(key)) {
      loggedDamage.add(key);
      console.error(`ea: ignoring damaged desk ${dir}: ${message}`);
    }
    return null;
  }
}

const safeCurrentBrief = (dir: string) => unlessDamaged(dir, () => currentBrief(dir));

function readDesk(dir: string): Desk {
  const saved = readJson(join(dir, 'desk.json')) as Partial<Desk> | null;
  // Desks from older versions have no undone messages.
  return { notes: '', drafts: {}, sent: {}, undone: {}, ...saved };
}

const draftsIn = (brief: Brief, desk: Desk) =>
  [...answerable(brief)].filter(([key, item]) => desk.drafts[key] && sends(item, desk.drafts[key])).length +
  (desk.notes.trim() ? 1 : 0);

const writeDesk = (dir: string, desk: Desk) => writeJson(join(dir, 'desk.json'), desk);

/** Whether there is a submission that no `wait` has printed. */
export function hasUnclaimed(dir: string): boolean {
  const folder = join(dir, 'submissions');
  return numbered(folder).some((n) => !existsSync(join(folder, `${n}.delivered`)));
}

/**
 * Takes the oldest submission no `wait` has printed. Creating the marker file lets only one `wait` win.
 * Older versions left the marker empty, and `deskFacts` tells their claims apart by that.
 */
export function claimSubmission(dir: string): ClaimedSubmission | null {
  const folder = join(dir, 'submissions');
  for (const n of numbered(folder)) {
    try {
      writeFileSync(join(folder, `${n}.delivered`), `${new Date().toISOString()}\n`, { flag: 'wx' });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') continue;
      throw err;
    }
    const stored = JSON.parse(readFileSync(join(folder, `${n}.json`), 'utf8')) as {
      brief: number;
      submission: Submission;
    };
    return { n, brief: stored.brief, ...stored.submission };
  }
  return null;
}

const isStringList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string');

const isOptionalAttachments = (value: unknown) =>
  value === undefined || (Array.isArray(value) && value.every(isAttachment));

function validWorkstream(ws: unknown): ws is SentWorkstream {
  if (
    !isRecord(ws) || typeof ws.id !== 'string' ||
    !Array.isArray(ws.actions) || !Array.isArray(ws.answers) || !Array.isArray(ws.concerns) ||
    (ws.vetoes !== undefined && !Array.isArray(ws.vetoes))
  ) return false;
  return ws.actions.every((a) =>
    isRecord(a) && typeof a.id === 'string' && typeof a.notes === 'string' &&
    (a.message === undefined || typeof a.message === 'string') && isOptionalAttachments(a.attachments)
  ) && ws.answers.every((a) =>
    isRecord(a) && typeof a.id === 'string' && isStringList(a.selected) && typeof a.notes === 'string' &&
    isOptionalAttachments(a.attachments)
  ) && ws.concerns.every((a) =>
    isRecord(a) && typeof a.id === 'string' && (a.response === null || typeof a.response === 'string') &&
    typeof a.notes === 'string' && isOptionalAttachments(a.attachments)
  ) && (ws.vetoes ?? []).every((a) =>
    isRecord(a) && typeof a.id === 'string' && typeof a.reason === 'string'
  );
}

function readSubmission(dir: string, n: number): { brief: number; key?: string; submission: Submission } {
  const stored: unknown = JSON.parse(readFileSync(join(dir, 'submissions', `${n}.json`), 'utf8'));
  if (
    !isRecord(stored) || typeof stored.brief !== 'number' || !Number.isInteger(stored.brief) ||
    !isRecord(stored.submission) || typeof stored.submission.submittedAt !== 'string' || !stored.submission.submittedAt ||
    !isOptionalAttachments(stored.submission.attachments) ||
    !Array.isArray(stored.submission.workstreams) || !stored.submission.workstreams.every(validWorkstream) ||
    (stored.submission.message !== undefined && !isMessage(stored.submission.message))
  ) {
    throw new Error(`submission ${n} is damaged`);
  }
  return stored as { brief: number; key?: string; submission: Submission };
}

function readAnswered(dir: string, n: number): Answered {
  const { brief, submission } = readSubmission(dir, n);
  return { n, submission, briefNumber: brief, brief: readBrief(dir, brief) };
}

/** Every submission, claimed or not, with the brief it answers. */
export const allSubmissions = (dir: string): Answered[] =>
  numbered(join(dir, 'submissions')).map((n) => readAnswered(dir, n));

/** Whether an answer is past: the brief does not show it as sent, because the item went, changed or got a newer answer. */
const isPast = (desk: Desk, key: string, { submittedAt }: Submission) =>
  !desk.sent[key] || desk.sent[key].at !== submittedAt;

/** Without the folder there is no past answer, and the page must still show the brief. */
function submissionsOf(dir: string): number[] {
  try {
    return numbered(join(dir, 'submissions'));
  } catch {
    return [];
  }
}

/** The messages of the user, in order. One that cannot be read is left out, and `pastCounts` counts it. */
function messagesIn(dir: string): SentMessage[] {
  return submissionsOf(dir).flatMap((n) => {
    try {
      const { key, submission: { submittedAt, message } } = readSubmission(dir, n);
      if (!message) return [];
      const marker = (kind: string) => join(dir, 'submissions', `${n}.${kind}`);
      const claimed = statSync(marker('delivered'), { throwIfNoEntry: false });
      return [{
        n, at: submittedAt, key, message,
        // An older `wait` leaves the file empty.
        deliveredAt: claimed ? readFileSync(marker('delivered'), 'utf8').trim() || claimed.mtime.toISOString() : null,
        handled: existsSync(marker('handled')),
      }];
    } catch {
      return [];
    }
  });
}

/** What a ticket on this Mac says of the idea that it came from. */
const ideaOf = (dir: string, workstream: string) => `${deskId(dir)}/${workstream}`;

function conversationsIn(dir: string, brief: Brief, all?: string | null): Conversations {
  const { names, started } = historyOf(dir, numbered(join(dir, 'briefs')));
  return conversationsOf(dir, { brief, messages: messagesIn(dir), names, started, all });
}

/** The number of past answers by workstream, and how many submissions could not be read. It reads no brief, because each view asks for it. */
function pastCounts(dir: string, desk: Desk): { counts: Map<string, number>; unreadable: number } {
  const counts = new Map<string, number>();
  let unreadable = 0;
  for (const n of submissionsOf(dir)) {
    try {
      const { submission } = readSubmission(dir, n);
      const found = submission.workstreams.map((ws): [string, number] => {
        const keys = [
          ...[...ws.actions, ...ws.answers, ...ws.concerns].map(({ id }) => `${ws.id}/${id}`),
          ...(ws.vetoes ?? []).map((decision) => settledKey(ws, decision)),
        ];
        return [ws.id, keys.filter((key) => isPast(desk, key, submission)).length];
      });
      for (const [id, count] of found) counts.set(id, (counts.get(id) ?? 0) + count);
    } catch {
      unreadable += 1;
    }
  }
  return { counts, unreadable };
}

const attachmentView = (a: Attachment, at: string): AttachmentView => ({
  ...a,
  href: `${at}file?${new URLSearchParams({ path: a.path })}`,
});

/** The past answers of a workstream, newest first, and the submissions that a damaged or missing file hides. */
function pastOf(dir: string, workstream: string, at: string): { answers: PastAnswer[]; unreadable: number[] } {
  const desk = readDesk(dir);
  const unreadable: number[] = [];
  const answers = submissionsOf(dir).reverse().flatMap((n) => {
    try {
      const { submission } = readSubmission(dir, n);
      if (!submission.workstreams.some((ws) => ws.id === workstream)) return [];
      return pastAnswers(readAnswered(dir, n), workstream, (key) => isPast(desk, key, submission))
        .map((a) => (a.attachments?.length
          ? { ...a, attachments: a.attachments.map((file) => attachmentView(file, at)) }
          : a));
    } catch {
      unreadable.push(n);
      return [];
    }
  });
  return { answers, unreadable };
}

/** Throws unless submission `n` exists on this desk. */
export function requireSubmission(dir: string, n: number): void {
  if (!existsSync(join(dir, 'submissions', `${n}.json`))) {
    throw new Error(`no submission ${n} in ${dir}`);
  }
}

/** Marks submission `n` handled, auto-claiming it if no `wait` has claimed it yet. */
export function markHandled(dir: string, n: number): void {
  const folder = join(dir, 'submissions');
  try {
    writeFileSync(join(folder, `${n}.delivered`), `${new Date().toISOString()}\n`, { flag: 'wx' });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
  }
  writeFileSync(join(folder, `${n}.handled`), '');
}

/** An id in the form that Linear takes (UUID v4). The same approval always gets the same one, so Linear can refuse a second post. */
const commentId = (approval: string) =>
  createHash('sha256').update(approval).digest('hex')
    .replace(/^(.{8})(.{4}).(.{3}).(.{3})(.{12}).*$/, '$1-$2-4$3-8$4-$5');

/**
 * What the user approved in submission `n` for the item `key`, or throws. The approval has to stand now: it ends when he
 * opens his answer again or gives another, when the brief no longer asks the same, and when the submission is handled.
 */
export function approvalIn(dir: string, n: number, key: string): Approval & { id: string; note?: string; submissionNote?: string } {
  requireSubmission(dir, n);
  const { submission } = readSubmission(dir, n);
  const [ws, id] = key.split('/');
  const answer = submission.workstreams.find((w) => w.id === ws)?.answers.find((a) => a.id === id);
  const approved = answer?.approved;
  const isNew = approved !== undefined && 'title' in approved;
  const refuse = (why: string) => new Error(`${why}. ${isNew ? 'Create' : 'Post'} nothing`);
  if (!approved) throw refuse(`submission ${n} does not approve a comment or a new ticket on ${key}`);
  const taken = isNew && (takenBefore(dir, n, key) ?? madeHere(dir, ws, submission.submittedAt));
  if (taken) throw refuse(taken);
  if (isHandled(dir, n)) {
    throw refuse(`submission ${n} is handled. ${isNew
      ? 'No create began on it, so ask again'
      : `Whether its comment on ${approved.ticket} was posted is not known here: read the ticket, and ask again if it is not there`}`);
  }
  const desk = readDesk(dir);
  if (desk.drafts[key]) throw refuse('the user opened this answer again and has not submitted it');
  if (isPast(desk, key, submission)) throw refuse('a newer brief or a later answer has replaced this approval');
  const { picked, edit } = desk.sent[key];
  const item = answerable(currentBrief(dir)!.brief).get(key);
  const shown = item?.kind === 'question' ? approvalOf(item.item, picked, edit?.text) : undefined;
  if (!isDeepStrictEqual(shown, approved)) throw refuse('the page shows another text as sent than the submission holds');
  return {
    ...approved,
    id: commentId([deskId(dir), submission.submittedAt, n, key].join()),
    ...(answer.notes.trim() && { note: answer.notes }),
    ...(submission.notes.trim() && { submissionNote: submission.notes }),
  };
}

const isHandled = (dir: string, n: number) => existsSync(join(dir, 'submissions', `${n}.handled`));
const takenPath = (dir: string, n: number, key: string) => join(dir, 'submissions', `${n}.${key.replace('/', '+')}.taken`);

function askedIn(brief: Brief, key: string) {
  const item = answerable(brief).get(key);
  return item && wordsAsked(item.kind, item.item);
}

// The exact title and the creator, unlike a search, which reads an index that can be behind.
const CREATED = 'query($title: String!) { viewer { createdIssues(filter: { title: { eq: $title } }, includeArchived: true) { nodes { identifier url createdAt } } } }';

/** The approvals of a new ticket for a workstream on which a create began. */
const createsOf = (dir: string, workstream: string) => readdirSync(join(dir, 'submissions'))
  .map((name) => /^(\d+)\.(.+)\+(.+)\.taken$/.exec(name))
  .filter((found) => found !== null && found[2] === workstream)
  .map((found) => ({ m: Number(found![1]), item: `${found![2]}/${found![3]}` }));

const mayBeInLinear = (dir: string, { m, item }: { m: number; item: string }) => `a create began already on the approval in submission ${m}, so the ticket can be in Linear. This lists the tickets with its exact title that the user created, in all teams:
linear api --variable ${shellQuote(`title=@${takenPath(dir, m, item)}`)} ${shellQuote(CREATED)}`;

/**
 * Why the ticket that an idea has on this Mac allows no create in Linear on an approval of `approvedAt`. One that is
 * canceled leaves the idea free, but an approval from before it stays ended.
 */
function madeHere(dir: string, workstream: string, approvedAt: string): string | undefined {
  const tenant = tenantOfDesk(dir);
  if (!tenant || !(defaultPlace(tenantKey(tenant)) === 'local' || hasNotebook())) return undefined;
  let made: LocalTicket | undefined;
  try {
    made = ticketFrom(tenantKey(tenant), ideaOf(dir, workstream));
  } catch (err) {
    return (err as Error).message;
  }
  if (!made) return undefined;
  if (made.state !== 'Canceled') return `${made.number} on this Mac is the ticket of this idea, ${made.file}. Only when he wants one in Linear all the same, move it to Canceled and ask again in new words`;
  return Date.parse(made.history[0]?.at) > Date.parse(approvedAt) ? `${made.number} was made on this Mac after this approval, which ended it. Ask again in new words` : undefined;
}

/**
 * Why the approval of a new ticket in submission `n` allows no create, when one began before for the same workstream. An
 * earlier one counts until its submission is handled, and also after that while the user is asked in the same words,
 * because only new words tell him that the first try can have made the ticket.
 */
function takenBefore(dir: string, n: number, key: string): string | undefined {
  const asked = (m: number, key: string) => askedIn(readBrief(dir, readSubmission(dir, m).brief), key);
  const taken = createsOf(dir, key.split('/')[0])
    .find(({ m, item }) => m === n || (m < n && (!isHandled(dir, m) || isDeepStrictEqual(asked(m, item), asked(n, key)))));
  return taken && `${mayBeInLinear(dir, taken)}
Only a question in new words, after submission ${taken.m} is handled, allows another create`;
}

/** Uses up the approval of a new ticket. Linear cannot tell a second create from the first, unlike a comment with an id. */
export function takeApproval(dir: string, n: number, key: string, title: string): void {
  try {
    // `linear api` reads a file as JSON when it parses, so a bare title such as "42" would not arrive as this text.
    writeFileSync(takenPath(dir, n, key), JSON.stringify(title), { flag: 'wx' });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    throw new Error('another run has just taken this approval. Create nothing');
  }
}

/** An idea saved for later waits for no agent: the page lists it, and the next EA puts it in the backlog. */
const needsReading = ({ message }: { message?: { mode: string } }) => message?.mode !== 'later';

/** The submissions that no `wait` has claimed, and the claimed ones that are not handled. */
function notHandled(dir: string): { unread: number[]; unhandled: number[] } {
  const marker = (n: number, kind: 'delivered' | 'handled') => join(dir, 'submissions', `${n}.${kind}`);
  const all = numbered(join(dir, 'submissions'));
  const claimed = all.filter((n) => existsSync(marker(n, 'delivered')));
  return {
    unread: all.filter((n) => !claimed.includes(n)),
    // A claim from before the handled marks says nothing about the work, so only the newest is asked about.
    unhandled: claimed.filter((n) =>
      !existsSync(marker(n, 'handled')) &&
      (n === claimed.at(-1) || statSync(marker(n, 'delivered')).size > 0)
    ),
  };
}

/** When the user sent the oldest submission that is not handled, null when there is none, or undefined when that cannot be read. */
function oldestIn(dir: string): string | null | undefined {
  try {
    const { unread, unhandled } = notHandled(dir);
    // An empty claim is from before the handled marks, so nobody knows whether that one is still open.
    const claimed = unhandled.filter((n) => statSync(join(dir, 'submissions', `${n}.delivered`)).size > 0);
    const sent = [...unread, ...claimed].map((n) => readSubmission(dir, n).submission);
    return sent.filter(needsReading).map(({ submittedAt }) => submittedAt).sort()[0] ?? null;
  } catch {
    return undefined;
  }
}

/**
 * The items that the user has not decided. Unlike in `waits`, a draft can still change, and a note alone or
 * "Explain this" decides nothing.
 */
const undecidedIn = (brief: Brief, desk: Desk): string[] =>
  brief.workstreams.flatMap((ws) => itemsOf(ws).map(({ item }) => `${ws.id}/${item.id}`))
    .filter((key) => desk.drafts[key] || !desk.sent[key]?.picked.length);

/** The items that the user put off and has not decided since. */
export function putOffIn(dir: string): string[] {
  const { brief } = currentBrief(dir)!;
  const later = laterOf(dir, answerable(brief));
  return undecidedIn(brief, readDesk(dir)).filter((key) => later.has(key));
}

/** The numbers of the tickets whose work is open on the brief. */
export function ticketsInWork(dir: string): string[] {
  const { ticketWork, open } = conversationsIn(dir, currentBrief(dir)!.brief);
  return Object.keys(ticketWork).filter((number) => open.has(ticketWork[number]));
}

export function deskFacts(dir: string): DeskFacts {
  const folder = join(dir, 'submissions');
  const { unread, unhandled } = notHandled(dir);
  const messages = new Map(messagesIn(dir).map((m) => [m.n, m.message]));
  const at = (n: number) => {
    const message = messages.get(n);
    return { n, path: join(folder, `${n}.json`), ...(message && { message: { workstream: message.workstream, mode: message.mode } }) };
  };
  const desk = readDesk(dir);
  const { n, brief } = currentBrief(dir)!;
  const { offBrief, saved } = conversationsIn(dir, brief);
  const { names } = historyOf(dir, numbered(join(dir, 'briefs')));
  const putOff = putOffIn(dir);
  const after = unfinishedNeeds(brief);
  const requests = offBrief.filter(({ id }) => !names.has(id)).map(({ id }) => id);
  const stars = starsOf(dir);
  return {
    unread: unread.map(at),
    unhandled: unhandled.map(at),
    open: undecidedIn(brief, desk).length - putOff.length,
    putOff,
    vetoable: brief.workstreams.flatMap((ws) => decisionsOf(ws).filter((d) => !desk.sent[settledKey(ws, d.item)])).length,
    drafts: draftsIn(brief, desk),
    requests,
    saved: saved.length,
    parallel: parallelOf(dir),
    starred: [...brief.workstreams.filter((ws) => ws.status !== 'done').map((ws) => ws.id), ...requests].filter((id) => stars.includes(id)),
    latestBrief: join(dir, 'briefs', `${n}.json`),
    tasks: brief.workstreams.flatMap((ws) => ws.tasks.map((t) => ({ ...t, workstream: ws.id, after: after(t) }))),
  };
}

/**
 * The submissions no `wait` has printed, and the workstreams the late ones answer. A note alone answers none.
 * A submission that cannot be read must not take the brief with it.
 */
function unreadIn(dir: string): (Unread & { workstreams: string[] }) | null {
  const folder = join(dir, 'submissions');
  const path = (n: number) => join(folder, `${n}.json`);
  try {
    const valid = new Map<number, Submission>();
    const files: { n: number; path: string }[] = [];
    for (const n of numbered(folder)) {
      if (existsSync(join(folder, `${n}.delivered`))) continue;
      try {
        const { submission } = readSubmission(dir, n);
        if (!needsReading(submission)) continue;
        valid.set(n, submission);
        files.push({ n, path: path(n) });
      } catch {
        // Skip damaged submissions so healthy ones still surface without alerting on unreadable files.
      }
    }
    const unread = unreadAnswers(files, { where: 'the brief', command: 'ea-page wait', dir });
    if (!unread) return null;
    const workstreams = unread.late.flatMap((n) => (valid.get(n)?.workstreams ?? []).map((ws) => ws.id));
    return { ...unread, workstreams: [...new Set(workstreams)] };
  } catch {
    return null;
  }
}

/** All that the user can answer. */
function answerable(brief: Brief): Map<string, Item | Decision> {
  return new Map(
    brief.workstreams.flatMap((ws): [string, Item | Decision][] => [
      ...itemsOf(ws).map((i): [string, Item] => [`${ws.id}/${i.item.id}`, i]),
      ...decisionsOf(ws).map((d): [string, Decision] => [settledKey(ws, d.item), d]),
    ]),
  );
}

const messageOf = (item: Item | Decision | undefined): string | undefined => editable(item?.item);

/** Whether the only change to an action the user did is that its message is now the text they posted. */
function tookOver(sent: Answer, before: Item | Decision | undefined, after: Item | Decision): boolean {
  if (!sent.edit || !sent.picked.length || before?.kind !== 'action') return false;
  const message = messageOf(after);
  return !isEdit(message, sent.edit.text) &&
    sameWords({ ...before.item, message }, after.item);
}

function editAfter(edit: Edit | undefined, before: Item | Decision | undefined, after: Item | Decision): Edit | undefined {
  if (!edit || !isEditOf(after.item, edit.text)) return undefined;
  return { text: edit.text, newer: edit.newer || messageOf(before) !== messageOf(after) };
}

/** Combines uploaded and previously saved attachments for an item, keeping only those still referenced in `notes`. */
function attachmentsFor(desk: Desk, key: string, notes: string, extra?: readonly Attachment[]): Attachment[] {
  const combined = [...(desk.uploads?.[key] ?? []), ...(extra ?? [])];
  if (combined.length === 0) return [];
  const unique = [...new Map(combined.map((a) => [a.marker, a])).values()];
  return usedAttachments(unique, notes);
}

/** The text of an item of `brief` as the desk keeps it, or nothing when it is blank. */
function keptText(
  desk: Desk, brief: Brief, key: string, { notes, message }: { notes: string; message?: string }, files?: readonly Attachment[],
): Kept[] {
  if (notes.trim() === '' && message === undefined) return [];
  const { kind, item } = answerable(brief).get(key)!;
  const attachments = attachmentsFor(desk, key, notes, files);
  return [{
    id: randomUUID(),
    key,
    workstream: brief.workstreams.find((ws) => ws.id === key.split('/')[0])!.name,
    ...wordsAsked(kind, item),
    notes,
    ...(message !== undefined && { message }),
    ...(attachments.length && { attachments }),
  }];
}

/** What the user typed and did not send on the items that the next brief drops. One that becomes another kind is another item. */
function droppedTexts(desk: Desk, before: Brief, after: Brief): Kept[] {
  const items = answerable(after);
  return [...answerable(before)].flatMap(([key, item]) => {
    const draft = desk.drafts[key];
    if (!draft || isSameItem(items.get(key), item)) return [];
    const sent = desk.sent[key];
    return keptText(desk, before, key, {
      notes: draft.notes === sent?.notes ? '' : draft.notes,
      message: draft.edit?.text === sent?.edit?.text ? undefined : draft.edit?.text,
    }, draft.attachments);
  });
}

/**
 * Moves the desk to a new brief. A pick answers the exact words it was made on,
 * and "Explain this" is about them too, so only a note, its attachments, and an edit survive a change to their item.
 */
function carryOver(desk: Desk, before: Brief, after: Brief): Desk {
  const old = answerable(before);
  const kept = [...(desk.kept ?? []), ...droppedTexts(desk, before, after)];
  const next: Desk = {
    notes: desk.notes,
    drafts: {},
    sent: {},
    undone: {},
    ...(desk.nextAttachment !== undefined && { nextAttachment: desk.nextAttachment }),
    ...(desk.uploads && { uploads: desk.uploads }),
    ...(desk.saves && { saves: desk.saves }),
    ...(kept.length && { kept }),
  };
  for (const [key, item] of answerable(after)) {
    if (!isSameItem(old.get(key), item)) continue;
    const same = sameWords(old.get(key)?.item, item.item);
    const stands = asksSame(old.get(key)?.item, item.item);
    const draft = desk.drafts[key];
    const edit = editAfter(draft?.edit, old.get(key), item);
    if (draft && (stands || draft.notes || edit)) {
      const attachments = attachmentsFor(desk, key, draft.notes, draft.attachments);
      next.drafts[key] = stands
        ? draft
        : { picked: [], notes: draft.notes, ...(edit && { edit }), ...(attachments.length && { attachments }) };
    }
    const undone = desk.undone[key];
    if (undone !== undefined && messageOf(old.get(key)) === messageOf(item)) next.undone[key] = undone;
    const sent = desk.sent[key];
    if (sent && same) next.sent[key] = sent;
    else if (sent && !draft && tookOver(sent, old.get(key), item)) {
      next.sent[key] = {
        picked: sent.picked,
        notes: sent.notes,
        ...(sent.attachments?.length && { attachments: sent.attachments }),
        at: sent.at,
      };
    }
  }
  return next;
}

/** An agent could take a pick on a question that the user does not understand for an approval, so it gets none. */
const decided = ({ picked, unclear }: Answer) => unclear ? [] : picked;

/** Desks saved before the concern option was renamed may still hold "Do it" on concern items. */
const normalizeConcernPicked = (kind: Item['kind'] | Decision['kind'] | undefined, picked: string[]): string[] =>
  kind === 'concern' ? picked.map((p) => (p === 'Do it' ? 'Agree' : p)) : picked;

function submissionOf(brief: Brief, desk: Desk, submittedAt: string): Submission {
  const workstreams = brief.workstreams.map((ws): SentWorkstream => {
    const sent: SentWorkstream = { id: ws.id, answers: [], concerns: [], actions: [] };
    for (const answerable of itemsOf(ws)) {
      const { kind, item } = answerable;
      const key = `${ws.id}/${item.id}`;
      const draft = desk.drafts[key];
      if (!draft || !sends(answerable, draft)) continue;
      const { picked, notes, edit, unclear } = draft;
      const attachments = attachmentsFor(desk, key, notes, draft.attachments);
      const withFiles = attachments.length ? { attachments } : {};
      const { id } = item;
      switch (kind) {
        case 'question': {
          const approved = approvalOf(item, decided(draft), edit?.text);
          sent.answers.push({
            id, escalated: item.escalated, selected: decided(draft), notes, skipped: false,
            ...(unclear && { unclear }), ...(approved ? { approved } : edit && { message: edit.text }), ...withFiles,
          });
          break;
        }
        case 'concern':
          sent.concerns.push({ id, response: normalizeConcernPicked('concern', picked)[0] ?? null, notes, ...withFiles });
          break;
        case 'action':
          sent.actions.push({ id, done: picked.includes(DONE), notes, ...(edit && { message: edit.text }), ...withFiles });
          break;
        default: {
          const _exhaustive: never = kind;
        }
      }
    }
    const vetoes = decisionsOf(ws).flatMap((d) => {
      const draft = desk.drafts[settledKey(ws, d.item)];
      return draft && sends(d, draft) ? [{ id: d.item.id, decision: d.item.decision, reason: draft.notes }] : [];
    });
    return { ...sent, ...(vetoes.length && { vetoes }) };
  });
  const overallAttachments = attachmentsFor(desk, '', desk.notes);
  return {
    submittedAt,
    notes: desk.notes,
    ...(overallAttachments.length && { attachments: overallAttachments }),
    workstreams: workstreams.filter((w) =>
      w.answers.length + w.concerns.length + w.actions.length + (w.vetoes?.length ?? 0) > 0
    ),
  };
}

const desksPath = () => join(home(), 'desks.json');
type DeskEntry = {
  dir: string;
  /** The tenant of the first brief. Desks from older versions lack it. */
  tenant?: string;
  /** The pane of the agent that pushed the latest brief, when there was one. */
  agentPane?: AgentPane;
};

/** Every desk by id. A desk saved by an older version is only its folder. */
const desks = (): Record<string, DeskEntry> => {
  const saved = (readJson(desksPath()) as Record<string, string | DeskEntry> | null) ?? {};
  return Object.fromEntries(
    Object.entries(saved).map(([id, desk]) => [id, typeof desk === 'string' ? { dir: desk } : desk]),
  );
};

/** The desks of a tenant that have a brief, the one with the newest brief last. */
const shownDesks = (tenant: string | null) =>
  Object.entries(desks())
    .filter(([, desk]) => hasBrief(desk.dir) && shows(tenant, desk.tenant))
    .map(([id, desk]) => ({ id, ...desk }));

function isUnanswered(kind: Item['kind'], key: string, desk: Desk): boolean {
  const answer = desk.drafts[key] ?? desk.sent[key];
  if (!answer) return true;
  return answer.picked.length === 0 && (kind === 'action' || (answer.notes.trim() === '' && !answer.unclear));
}

/** How many items of a workstream wait on the user. One that he put off waits on nobody. */
const waitingIn = (ws: Workstream, desk: Desk, later: Set<string>, asked = itemsOf(ws)): number =>
  asked.filter(({ kind, item }) => {
    const key = `${ws.id}/${item.id}`;
    return !later.has(key) && isUnanswered(kind, key, desk);
  }).length;

function waitingOn(dir: string, brief = safeCurrentBrief(dir)?.brief): number {
  if (!brief) return 0;
  const [desk, later] = [readDesk(dir), laterOf(dir, answerable(brief))];
  return brief.workstreams.reduce((sum, ws) => sum + waitingIn(ws, desk, later), 0);
}

/** The newest desk of a tenant that has a brief, or null if none exists. */
export const newestDesk = (tenant: string): string | null =>
  shownDesks(tenant).at(-1)?.dir ?? null;

export const tenantOfDesk = (dir: string): string | undefined => desks()[deskId(dir)]?.tenant;

/** What `list` prints for each desk of a tenant, the one with the newest brief last. */
export const listDesks = (tenant: string) =>
  shownDesks(tenant).map(({ dir }) => {
    try {
      const { n, brief } = currentBrief(dir)!;
      return { dir, title: brief.title, n, waiting: waitingOn(dir, brief) };
    } catch (err) {
      return { dir, damage: (err as Error).message };
    }
  });

function waiting(tenant: string): number | null {
  const newest = shownDesks(tenant).at(-1);
  return newest ? unlessDamaged(newest.dir, () => waitingOn(newest.dir)) ?? 0 : null;
}

function doing(tenant: string): number {
  const newest = shownDesks(tenant).at(-1);
  if (!newest) return 0;
  return unlessDamaged(newest.dir, () =>
    currentBrief(newest.dir)!.brief.workstreams.flatMap((ws) => ws.tasks).filter((t) => t.state === 'doing').length) ?? 0;
}

const tellLive: Page['tellLive'] = (tabs, terminals) => {
  for (const { id, dir, agentPane } of shownDesks(null)) {
    const sessions = unlessDamaged(dir, () => currentBrief(dir)!.brief.workstreams.flatMap((ws) => ws.sessions.map((s) => s.terminal))) ?? [];
    if ([agentPane?.id, ...sessions].some((terminal) => terminal !== undefined && terminals.has(terminal))) tabs.send(id, { kind: 'live' });
  }
};

/** The workstreams that list the agent session in a terminal. */
function related(terminal: string, root: string): Related[] {
  return shownDesks(null).reverse().flatMap(({ id, dir, tenant }) => unlessDamaged(dir, () => {
    const { brief } = currentBrief(dir)!;
    const [desk, later] = [readDesk(dir), laterOf(dir, answerable(brief))];
    return brief.workstreams
      .filter((ws) => ws.sessions.some((s) => s.terminal === terminal))
      .map((ws) => {
        const n = waitingIn(ws, desk, later);
        return {
          title: ws.name,
          href: `${deskHref(root, id, tenant)}#${ws.id}`,
          status: n ? `${n} waiting on you` : 'nothing waits on you',
          open: n > 0,
        };
      });
  }) ?? []);
}

/**
 * What the user put off on any desk, by tenant in the order of the circles. In each the newest desk comes first, and on a
 * desk what he put off last. An older desk is there too, because nothing else leads to it.
 */
export function putOffItems(root: string) {
  const order = readTenantOrder();
  return [...Map.groupBy(shownDesks(null).reverse(), ({ tenant }) => tenant)]
    .map(([tenant, owned]) => ({
      key: tenantKey(tenant),
      name: tenant === undefined ? 'No tenant' : tenantName(tenant),
      items: owned.flatMap(({ id, dir }, i) => (hasLater(dir) && unlessDamaged(dir, () => {
        const { brief } = currentBrief(dir)!;
        const items = answerable(brief);
        return marksOf(dir, items).reverse().map(([key, { at }]) => {
          const { kind, item } = items.get(key)!;
          const ws = brief.workstreams.find((w) => key.startsWith(`${w.id}/`))!;
          return {
            kind, ...wordsAsked(kind, item), workstream: ws.name, isOld: i > 0, ...(!Number.isNaN(Date.parse(at)) && { at }),
            href: `${deskHref(root, id, tenant)}?${new URLSearchParams({ later: key })}#${ws.id}`,
          };
        });
      })) || []),
    }))
    .filter(({ items }) => items.length > 0)
    .sort((a, b) => compareTenantOrder(a.key, b.key, order) || a.name.localeCompare(b.name));
}

/** The desk with the newest brief of each tenant, which is the one that the tenant's Briefs tab opens. */
const newestDesks = () => [...new Map(shownDesks(null).map((desk) => [desk.tenant, desk])).values()];

function openItems(root: string): OpenItem[] {
  return newestDesks().flatMap(({ id, dir, tenant }) => unlessDamaged(dir, () => {
    const { brief } = currentBrief(dir)!;
    return [{
      kind: 'Brief',
      title: brief.title,
      href: deskHref(root, id, tenant),
      tenant,
      waiting: waitingOn(dir, brief),
    }];
  }) ?? []);
}

const callerOf = ({ pid, start }: Record<string, unknown>) =>
  new Caller(typeof pid === 'number' ? pid : undefined, typeof start === 'string' ? start : undefined);

/** Refuses what an agent writes on a desk that is not its own now, because of a handover. */
function requirePlace(dir: string, body: Record<string, unknown>): void {
  const refusal = refusalFor(dir, callerOf(body));
  if (refusal) throw new HttpError(409, `${refusal}. Nothing was stored`);
}

function parseHandled(dir: string, value: unknown): number[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || !value.every((n) => Number.isInteger(n) && existsSync(join(dir, 'submissions', `${n}.json`)))) {
    throw new HttpError(400, '"handled" must list submissions of this desk');
  }
  return value;
}

/** The number of the last brief of each desk that brought news, by which a page names the same news that it finds by itself. */
const newsIn = new Map<string, number>();

/** Tells the user which items of a new brief wait on him and are new or say something else than before. */
function notifyOfItems(
  tabs: Tabs,
  { id, tenant, n, desk, later, before, brief }: { id: string; tenant?: string; n: number; desk: Desk; later: Set<string>; before?: Brief; brief: Brief },
): void {
  const old = before && answerable(before);
  const fresh = brief.workstreams
    .map((ws) => {
      const asked = itemsOf(ws).filter((item) => {
        const was = old?.get(`${ws.id}/${item.item.id}`);
        return !isSameItem(was, item) || !sameWords(was?.item, item.item);
      });
      return { ws, count: waitingIn(ws, desk, later, asked) };
    })
    .filter(({ count }) => count > 0);
  if (!fresh.length) return;
  newsIn.set(id, n);
  const count = fresh.reduce((sum, ws) => sum + ws.count, 0);
  tabs.notify({
    id: `brief:${id}:${n}`,
    title: `${brief.title}: waiting on you`,
    body: `${count} ${count === 1 ? 'item' : 'items'} in ${fresh.map(({ ws }) => ws.name).join(', ')}.`,
    tag: `brief:${id}`,
    path: deskHref('', id, tenant),
    parts: fresh.map(({ ws }) => ws.id),
  });
}

/** Tells the user that the EA answered in a conversation, which can go on in the workstream that it was folded into. */
function notifyOfReply(tabs: Tabs, id: string, dir: string, brief: Brief, workstream: string): void {
  const { offBrief, folded } = conversationsIn(dir, brief);
  const card = [...brief.workstreams, ...offBrief].find((ws) => ws.id === (folded[workstream] ?? workstream));
  if (!card) return;
  tabs.notify({
    id: `reply:${id}:${readEntries(dir).entries.length - 1}`,
    title: `${card.name}: your EA replied`,
    body: brief.title,
    tag: `reply:${id}:${card.id}`,
    path: deskHref('', id, desks()[id].tenant),
    parts: [card.id],
  });
}

const push = async (tabs: Tabs, req: Request['req']) => {
  const body = await readJsonBody(req);
  if (typeof body.dir !== 'string' || !isAbsolute(body.dir)) {
    throw new HttpError(400, '"dir" must be an absolute path');
  }
  if (body.base !== undefined && (typeof body.base !== 'number' || !Number.isInteger(body.base) || body.base < 0)) {
    throw new HttpError(400, '"base" must be a non-negative integer');
  }
  const pushed = typeof body.tenant === 'string' && body.tenant !== '' ? body.tenant : undefined;
  const existingPath = existsSync(body.dir) ? realpathSync(body.dir) : null;
  const existingDesk = existingPath ? desks()[deskId(existingPath)] : undefined;
  requireOwner('desk', existingPath, existingDesk?.tenant, pushed);
  const before = existingPath ? currentBrief(existingPath) : null;
  const currentN = before?.n ?? 0;
  if (body.base !== undefined && currentN !== body.base) {
    throw new HttpError(
      409,
      currentN === 0
        ? `desk has no brief yet, expected brief ${body.base}`
        : `desk is at brief ${currentN}, not ${body.base}; read the latest brief before pushing`,
    );
  }
  const brief = parseBrief(body.brief);
  const agentPane = parseAgentPane(body.agentPane);
  if (existingPath) requirePlace(existingPath, body);
  const handled = existingPath ? parseHandled(existingPath, body.handled) : [];
  mkdirSync(body.dir, { recursive: true });
  const dir = realpathSync(body.dir);
  const id = deskId(dir);
  keepPictures(dir, picturesOf(brief));
  const desk = readDesk(dir);
  const carried = before ? carryOver(desk, before.brief, brief) : desk;
  if (before) writeDesk(dir, carried);
  const items = answerable(brief);
  const [laterBefore, later] = [before ? laterOf(dir, answerable(before.brief)) : new Set<string>(), laterOf(dir, items)];
  const notLater = [...laterBefore].filter((key) => !later.has(key));
  dropReworded(dir, items);
  const briefNumber = currentN + 1;
  writeJson(join(dir, 'briefs', `${briefNumber}.json`), { ...brief, pushedAt: new Date().toISOString() });
  const { [id]: existing, ...others } = desks();
  const tenant = existing?.tenant ?? pushed;
  writeJson(desksPath(), {
    ...others,
    [id]: { dir, ...(tenant && { tenant }), ...(agentPane && { agentPane }) },
  });
  recordPane(dir, agentPane);
  recordFirstWrite(dir, agentPane?.id, callerOf(body));
  for (const n of handled) markHandled(dir, n);
  tabs.send(id, { kind: 'brief' });
  notifyOfItems(tabs, { id, tenant, n: briefNumber, desk: carried, later, before: before?.brief, brief });
  tabs.linksChanged();
  return {
    brief: briefNumber,
    kept: (carried.kept ?? []).slice(desk.kept?.length ?? 0).map(({ key }) => key),
    laterDropped: notLater.filter((key) => !items.has(key)),
    laterReworded: notLater.filter((key) => items.has(key)),
    laterAgain: [...later].filter((key) => !laterBefore.has(key)),
  };
};

/** Refuses a request made on a brief that a newer one has replaced. */
const briefFor = (dir: string, body: Record<string, unknown>): Brief => {
  const current = currentBrief(dir);
  if (!current || current.n !== body.brief) {
    throw new HttpError(409, 'a new brief has arrived');
  }
  return current.brief;
};

function parseEdit(value: unknown, item: Item | Decision): Edit | undefined {
  if (value === null) return undefined;
  const isDraft = item.kind === 'question' && item.item.draft !== undefined;
  if ((item.kind !== 'action' && !isDraft) || !isRecord(value) || typeof value.text !== 'string' || typeof value.newer !== 'boolean') {
    throw new HttpError(400, '"edit" must be null, or the "text" of an action\'s message or of a draft, and whether there is a "newer" one');
  }
  const { text, newer } = value;
  if (text.length > MAX_EDIT_LENGTH) {
    throw new HttpError(400, `the message is over ${MAX_EDIT_LENGTH.toLocaleString('en')} characters`);
  }
  if (isDraft && !text.isWellFormed()) throw new HttpError(400, 'the text has a broken character');
  if (isDraft && 'title' in item.item.draft! && !readTicket(text)) throw new HttpError(400, 'the text is no new ticket');
  return isEditOf(item.item, text) ? { text, newer } : undefined;
}

function parseUnclear(value: unknown, item: Item | Decision): true | undefined {
  if (typeof value !== 'boolean' || (value && item.kind !== 'question')) {
    throw new HttpError(400, '"unclear" must be a boolean, and only a question can be unclear');
  }
  return value || undefined;
}

/** Whether a save sets a field. A page that shares its fields names the `changed` ones, and an older page sets all. */
const sets = (body: Record<string, unknown>, field: string) =>
  !Array.isArray(body.changed) || body.changed.includes(field);

/** What the reply to a save says besides `ok`. `kept` is the id of the text that it left on the desk without its item. */
type SaveReply = { late?: true; kept?: string };

/**
 * Keeps the text of a save for an item that a push has dropped since. It takes the place of a kept text only when the
 * page knew that one. A page that saw the drop marks its save with a name of its own in `dropped`, because another
 * question can have the key by now. Returns nothing for any other save.
 */
function keepLate(dir: string, body: Record<string, unknown>): SaveReply | undefined {
  const { key, brief: n, base } = body;
  const current = currentBrief(dir);
  if (typeof key !== 'string' || !current || !numbered(join(dir, 'briefs')).some((known) => known === n)) return;
  const brief = readBrief(dir, Number(n));
  const item = answerable(brief).get(key);
  if (!item) return;
  const isDropped = !isSameItem(answerable(current.brief).get(key), item);
  const isMarked = typeof body.dropped === 'string';
  if (!isDropped && !isMarked) return;
  const typed = {
    ...(sets(body, 'notes') && typeof body.notes === 'string' && { notes: body.notes }),
    ...(sets(body, 'edit') && body.edit !== undefined && { edit: parseEdit(body.edit, item)?.text ?? null }),
  };
  if (Object.keys(typed).length === 0) return;
  const desk = readDesk(dir);
  const kept = desk.kept ?? [];
  const { title, text } = wordsAsked(item.kind, item.item);
  const known = kept.findLast((k) => k.key === key && k.title === title && k.text === text && Object.entries(typed).every(([field, value]) => {
    const replaces = isRecord(base) ? base[field] : undefined;
    return mayReplace([value, ...(Array.isArray(replaces) ? replaces : [])], field === 'notes' ? k.notes : k.message ?? null);
  }));
  // The answer to the item that has the key now can have a higher number.
  const field = isMarked ? `${key} ${body.dropped}` : key;
  if (isLate(desk.saves, field, body)) return { late: true, ...(known && { kept: known.id }) };
  const next = keptText(desk, brief, key, {
    notes: typed.notes ?? known?.notes ?? '',
    message: (typed.edit === undefined ? known?.message : typed.edit) ?? undefined,
  }, known?.attachments);
  if (!known && next.length === 0) return;
  const { saves } = withSave(desk.saves, field, body);
  writeDesk(dir, { ...desk, kept: [...kept.filter((k) => k !== known), ...next], ...(isDropped ? withSave(saves, key, body) : { saves }) });
  return { late: true, ...(next[0] && { kept: next[0].id }) };
}

/** Forgets a kept text. Another device can have dismissed it first, and a page that missed the reply asks again. */
const dismiss = (dir: string, { id }: Record<string, unknown>) => {
  if (typeof id !== 'string') throw new HttpError(400, '"id" must name a kept text');
  const desk = readDesk(dir);
  writeDesk(dir, { ...desk, kept: desk.kept?.filter((k) => k.id !== id) });
};

/** Returns what the reply says besides `ok`: a page whose save was `late` may show what is no longer so. */
const saveDraft = (dir: string, body: Record<string, unknown>, at: string): SaveReply => {
  const late = keepLate(dir, body);
  if (late) return late;
  if (body.dropped !== undefined) throw new HttpError(409, 'this text answers no item of the brief');
  const { key } = body;
  const item = typeof key === 'string' ? answerable(briefFor(dir, body)).get(key) : undefined;
  if (typeof key !== 'string' || !item) throw new HttpError(404, `no item ${String(key)}`);
  if (
    (sets(body, 'picked') || body.picked !== undefined) &&
    (!Array.isArray(body.picked) || !body.picked.every((p) => item.choices.includes(p)) ||
      (!item.many && body.picked.length > 1))
  ) {
    throw new HttpError(400, '"picked" must list choices of the item');
  }
  if ((sets(body, 'notes') || body.notes !== undefined) && typeof body.notes !== 'string') {
    throw new HttpError(400, '"notes" must be a string');
  }
  const desk = readDesk(dir);
  if (isLate(desk.saves, key, body)) return { late: true };
  const saved: Answer | undefined = desk.drafts[key] ?? desk.sent[key];
  const currentValues = {
    picked: normalizeConcernPicked(item.kind, saved?.picked ?? []),
    notes: saved?.notes ?? '',
    edit: saved?.edit?.text ?? null,
    unclear: Boolean(saved?.unclear),
  };
  const base = body.base;
  if (isRecord(base)) {
    const conflict = Object.entries(currentValues).some(([field, value]) => {
      const known = base[field];
      return sets(body, field) && Array.isArray(known) && !mayReplace(known, value);
    });
    if (conflict) {
      const currentAttachments = item.kind === 'decision'
        ? []
        : attachmentsFor(desk, key, currentValues.notes, saved?.attachments).map((a) => attachmentView(a, at));
      throw new HttpError(409, 'another page has saved a newer answer', {
        conflict: true,
        current: {
          picked: currentValues.picked,
          notes: currentValues.notes,
          edit: saved?.edit ?? null,
          unclear: currentValues.unclear,
          ...(currentAttachments.length && { attachments: currentAttachments }),
        },
        draft: desk.drafts[key] ? answerView(desk.drafts[key], at, item.kind) : null,
        sent: desk.sent[key] ? answerView(desk.sent[key], at, item.kind) : null,
      });
    }
  }
  const picked = sets(body, 'picked') ? (body.picked as string[]) : currentValues.picked;
  const notes = sets(body, 'notes') ? (body.notes as string) : currentValues.notes;
  // A page that has not touched the edit or the mark, or is older than them, sends none.
  const edit = sets(body, 'edit')
    ? (body.edit === undefined ? saved?.edit : parseEdit(body.edit, item))
    : saved?.edit;
  const unclear = sets(body, 'unclear')
    ? (body.unclear === undefined ? saved?.unclear : parseUnclear(body.unclear, item))
    : saved?.unclear;
  const attachments = item.kind === 'decision' ? [] : attachmentsFor(desk, key, notes, saved?.attachments);
  const sent = desk.sent[key];
  // The agent still holds a cleared pick or note, but the page must not offer an undone text to copy again.
  if (sets(body, 'edit') && body.edit === null && sent?.edit && sent.at === body.reopened) {
    desk.undone[key] = sent.edit.text;
    delete sent.edit;
    if (sent.picked.length === 0 && sent.notes.trim() === '') delete desk.sent[key];
  }
  const isBlank = picked.length === 0 && notes.trim() === '' && !edit && !unclear;
  // An approval that he clears after he sent it ends, and the blank draft is what says so.
  const takesBack = item.kind === 'question' && item.item.draft !== undefined && desk.sent[key] !== undefined;
  if (isBlank && !takesBack) delete desk.drafts[key];
  else {
    desk.drafts[key] = {
      picked,
      notes,
      ...(edit && { edit }),
      ...(unclear && { unclear }),
      ...(attachments.length && { attachments }),
    };
  }
  writeDesk(dir, { ...desk, ...withSave(desk.saves, key, body) });
  return {};
};

const parseKey = ({ key }: Record<string, unknown>): string => {
  if (typeof key !== 'string' || !/^[\w-]{8,80}$/.test(key)) throw new HttpError(400, '"key" must name the message or the Submit');
  return key;
};

/** Gives a ticket of the list that the server has, or throws. */
type FindTicket = (number: string) => TicketRef;

const parseTicket = ({ ticket }: Record<string, unknown>): string | undefined => {
  if (ticket !== undefined && !isTicketNumber(ticket)) throw new HttpError(400, '"ticket" must be the number of a ticket');
  return ticket;
};

/** What a message can start besides words. A thread comes with a way to get its reference, which throws when it may not start, and an idea can become a ticket of `tenant`. */
type Starts = { ticket?: FindTicket; thread?: { id: string; find(): ThreadRef }; tenant?: string };

/** `isLink` says that he chose a card for the thread, which can start the saved idea of that card too. */
const howToStart = ({ size, place, ticket, thread }: Message, isLink: boolean): string => {
  if (ticket) return `With it he starts work on the ${'url' in ticket ? `Linear ticket ${ticket.id}` : `ticket ${ticket.id} on this Mac, ${ticket.file}`}. ${ticketWarning(ticket)} `;
  if (place === 'local') return `He asks for a new ticket on this Mac from this idea, and for nothing else: a ${size} one. It needs no approval. Make it with ea-page make-ticket. `;
  if (size) return `He asks for the draft of a new Linear ticket from this idea, and for nothing else: a ${size} one. Create nothing before he approves the draft. `;
  if (!thread) return '';
  return `With it he ${isLink ? `links the Slack thread ${thread.id} to this work` : `starts work on the Slack thread ${thread.id}`} (${thread.url}). Read it and tell him what it means for the work. Only the mode build or words of his own ask for more. ${THREAD_WARNING} When it asks for a merge, a message or anything else that needs his approval, ask him on the brief first. Use Slack only to read the thread: send, react and change nothing there. If you cannot read Slack, guess nothing: tell him so in your answer and ask what the thread wants. `;
};

const howToReply = (dir: string, n: number, { workstream, mode }: Message) =>
  `To answer it there, write Markdown to a file and run ea-page reply ${shellQuote(dir)} ${workstream} <file> --handled ${n}. The ea-page skill says what each mode allows. If your copy of the skill does not have the mode ${mode}, read the skill again before you change anything.`;

function storeMessage(dir: string, stored: { n: number; brief: number; key?: string }, message: Message, howToAnswer: string): void {
  const { n, brief, key } = stored;
  const submission: Submission = { submittedAt: new Date().toISOString(), notes: '', workstreams: [], message, howToAnswer };
  writeJson(join(dir, 'submissions', `${n}.json`), { brief, ...(key && { key }), submission });
}
const nextNumber = (dir: string) => (numbered(join(dir, 'submissions')).at(-1) ?? 0) + 1;

/**
 * Stores one message as a submission. A page that did not get the answer sends the same `key` again, and two devices
 * that start the same ticket or thread with the same words make one message. Other words are refused, so that they are not lost.
 */
const sendMessage = (dir: string, body: Record<string, unknown>, starts: Starts) => {
  const { tenant } = starts;
  const key = parseKey(body);
  const messages = messagesIn(dir);
  const known = messages.find((m) => m.key === key);
  if (known) return { n: known.n, workstream: known.message.workstream };
  const current = currentBrief(dir);
  if (!current) throw new HttpError(404, 'this desk has no brief');
  const { ids, folded, saved, ticketWork, threadLinks, open } = conversationsIn(dir, current.brief);
  const number = starts.ticket && parseTicket(body);
  const isSame = ({ message: m }: SentMessage) => m.text === body.text && m.mode === body.mode;
  /** A link to the card of a saved idea has `isNew` too, when it starts the idea. */
  const isRequest = (m: SentMessage) => m.message.isNew && messages.find(({ message }) => message.workstream === m.message.workstream) === m;
  if (number) {
    const same = messages.find((m) => m.message.ticket?.id === number && isSame(m));
    if (same) return { n: same.n, workstream: ticketWork[number] };
    if (ticketWork[number]) throw new HttpError(409, `${number} is already in work`);
  }
  const workstream = typeof body.workstream === 'string' ? folded[body.workstream] ?? body.workstream : body.workstream;
  if (starts.thread) {
    const link = threadLinks.findLast(({ id, workstream: linked }) => id === starts.thread!.id && open.has(linked));
    const same = messages.find((m) => m.n === link?.n && isSame(m) && (workstream === undefined ? isRequest(m) : link.workstream === workstream));
    if (link && same) return { n: same.n, workstream: link.workstream };
    if (typeof workstream === 'string' && !open.has(workstream)) throw new HttpError(409, 'that card is done or gone, so pick another one');
  }
  const ticket = number ? starts.ticket!(number) : undefined;
  const thread = starts.thread?.find();
  const n = nextNumber(dir);
  const message = parseMessage(dir, { ...body, workstream }, { n, known: ids, messages, ticket, thread, defaultPlace: tenant ? defaultPlace(tenantKey(tenant)) : undefined });
  if (message.size) {
    if (!placesFor(tenant).some((place) => place === message.place)) throw new HttpError(409, `this repository makes no tickets ${message.place === 'local' ? 'on this Mac' : 'in Linear'}`);
    const idea = saved.find((idea) => idea.workstream === message.workstream);
    if (!idea) throw new HttpError(409, 'this idea is no longer under Saved for later');
    if (idea.asked) return { n: idea.asked, workstream: message.workstream };
  }
  storeMessage(dir, { n, brief: current.n, key }, message,
    `The user wrote this message on the brief page. It answers no item of the brief. ${howToStart(message, typeof workstream === 'string')}${howToReply(dir, n, message)}`);
  return { n, workstream: message.workstream };
};

/** Takes the link between a thread and a card back, and says whether there was one. Only the user can do it, so the EA hears of it as of any message. */
function unlinkThread(dir: string, { workstream, thread }: Record<string, unknown>): boolean {
  const current = currentBrief(dir)!;
  const { threadLinks, folded } = conversationsIn(dir, current.brief);
  const id = typeof workstream === 'string' ? folded[workstream] ?? workstream : undefined;
  const link = threadLinks.find((l) => l.id === thread && l.workstream === id);
  if (!link) return false;
  const n = nextNumber(dir);
  const message: Message = {
    workstream: link.workstream, isNew: false, mode: 'auto', text: 'This Slack thread does not belong to this work. I took the link back.', unlinked: { id: link.id, url: link.url, linkedBy: link.n },
  };
  storeMessage(dir, { n, brief: current.n }, message,
    `The user took the link to the Slack thread ${link.id} back: it does not belong to this work. Start nothing more that only that thread asked for, and tell him what you already did because of it. ${howToReply(dir, n, message)}`);
  return true;
}

/** The tabs of the running server. A command that imports this file has none. */
let openTabs: Tabs | undefined;

const quietSeconds = Number(process.env.EA_QUIET_SECONDS);
const fullTokens = Number(process.env.EA_HANDOVER_TOKENS);
const launcher = new Launcher({
  desk: (id) => desks()[id],
  ids: () => shownDesks(null).map(({ id }) => id),
  dirs: () => Object.values(desks()).map(({ dir }) => dir),
  isIdle(dir) {
    const { unread, unhandled, tasks } = deskFacts(dir);
    return unread.length + unhandled.length === 0 && !tasks.some((t) => t.state === 'doing');
  },
  hasUnread: (dir) => deskFacts(dir).unread.some(needsReading),
  onChange: (id) => openTabs?.send(id, { kind: 'ea' }),
  ...(quietSeconds > 0 && { quietMs: quietSeconds * 1000 }),
  ...(fullTokens > 0 && { fullTokens }),
});
const TEND_MS = 30_000;
async function tend(): Promise<void> {
  await launcher.tendHandovers().catch((err) => console.error(`ea: ${(err as Error).message}`));
  setTimeout(tend, TEND_MS).unref();
}
const QUIET_CHECK_MS = 5 * 60_000;

/** Starts an EA for a message or answers that have none, but not for an idea to save. What he sent is stored whatever comes of it. */
function startFor(id: string, req: Request['req'], { mode }: Record<string, unknown> = {}): void {
  if (fromPage(req) && mode !== 'later') launcher.start(id).catch((err) => console.error(`ea: ${id}: ${(err as Error).message}`));
}

/** The states in which an EA is open, or can be. */
const OPEN = new Set<EaState['state']>(['waiting', 'working', 'stuck', 'unknown']);

/** The state of the EA of a desk with how full its memory is and how a handover goes. The page asks for all at once, so a number that changes with each step causes no push. `at` is where the API of the desk is. */
async function withMemory(id: string, dir: string, at: string, { terminal, ...state }: EaState) {
  const memory = OPEN.has(state.state) ? await readMemory(dir, terminal) : undefined;
  const news = launcher.news(id, memory);
  if (news?.state !== 'taken') return { ...state, memory, handover: news };
  const { endable, ...handover } = news;
  const links: Links = endable === undefined ? {} : { close: { href: `${at}close-old?handover=${endable}`, method: 'POST' } };
  return { ...state, memory, handover: { ...handover, links } };
}

/** The page of a tenant without a brief has this in place of the id of a desk. */
const NEW_DESK = 'new-';
const canBegin = (tenant: string) => unfit(tenant) === null;

/** Makes a desk for a tenant that has none, with a brief that only says so, because everything on a desk belongs to a brief. */
function makeDesk(tenant: string): string {
  const { AI_NOTEBOOK_PATH: notebook } = process.env;
  const now = new Date();
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString();
  const stamp = local.slice(0, 16).replace('T', '-').replace(':', '');
  const name = join(realpathSync(notebook!), '_bulk', 'ea', `${stamp}-ea-page`);
  let dir = name;
  for (let i = 2; existsSync(dir); i += 1) dir = `${name}-${i}`;
  const brief: Brief = {
    title: tenantName(tenant), asOf: now.toISOString(), summary: 'Your EA has not written a brief here yet.', workstreams: [],
  };
  writeJson(join(dir, 'briefs', '1.json'), { ...brief, pushedAt: now.toISOString() });
  writeJson(desksPath(), { ...desks(), [deskId(dir)]: { dir, tenant } });
  return dir;
}

/** Sends a message to the newest desk of a tenant, or to one that it makes. */
function sendToTenant(site: Site, req: Request['req'], tenant: string, body: Record<string, unknown>, starts: Starts) {
  const key = tenantKey(tenant);
  // Another device can have made the desk while the body arrived.
  let dir = shownDesks(key).at(-1)?.dir;
  if (!dir) {
    const number = starts.ticket && parseTicket(body);
    parseMessage('/', body, { n: 1, known: new Set(), messages: [], ticket: number ? starts.ticket!(number) : undefined, thread: starts.thread?.find() });
    dir = makeDesk(tenant);
  }
  const sent = sendMessage(dir, body, starts);
  const id = deskId(dir);
  site.tabs.send(NEW_DESK + key, { kind: 'conversation' });
  site.tabs.send(id, { kind: 'conversation' });
  site.tabs.linksChanged();
  startFor(id, req, body);
  return { ...sent, id };
}

const cardHref = (root: string, id: string, tenant: string | undefined, workstream: string) =>
  `${deskHref(root, id, tenant)}#${encodeURIComponent(workstream)}`;

/** A repository that can take a thread, with the open cards of its newest brief. The id of a card is `<desk>/<workstream>`. */
export type Repository = { key: string; name: string; cards: { id: string; name: string }[] };

export const repositoriesOf = (tenants: string[]): Repository[] =>
  tenants.flatMap((tenant) => {
    const key = tenantKey(tenant);
    const desk = shownDesks(key).at(-1);
    if (!desk && !canBegin(tenant)) return [];
    const current = desk ? safeCurrentBrief(desk.dir) : null;
    const open = desk && current ? [...conversationsIn(desk.dir, current.brief).open] : [];
    return [{ key, name: tenantName(tenant), cards: open.map(([id, name]) => ({ id: `${desk?.id}/${id}`, name })) }];
  });

/** For each desk, up to which submission it was read for a thread, and whether there was one. A stored submission never changes. */
const readForThreads = new Map<string, { last: number; hasThread: boolean }>();
function hasThread(dir: string): boolean {
  const all = submissionsOf(dir);
  let known = readForThreads.get(dir);
  if (!known || known.last > (all.at(-1) ?? 0)) known = { last: 0, hasThread: false };
  readForThreads.set(dir, known);
  let isWhole = true;
  for (const n of all) {
    if (known.hasThread) break;
    if (n <= known.last) continue;
    try {
      known.hasThread = readSubmission(dir, n).submission.message?.thread !== undefined;
      if (isWhole) known.last = n;
    } catch {
      // It can be repaired, so this one and those after it are read again.
      isWhole = false;
    }
  }
  return known.hasThread;
}

/** The card that a thread is linked to. `isOpen` is false once it is done or off the brief, and `isOld` says that its repository has a newer brief. */
export type ThreadCard = { thread: string; at: string; name: string; repository: string; href: string; isOpen: boolean; isOld: boolean };

/** Whether a card keeps its thread from starting again. One on an older brief does not, because the desk can be left for good. */
export const holdsThread = ({ isOpen, isOld }: ThreadCard) => isOpen && !isOld;

/** The links of all desks, also of older ones, where an EA can still be at work. */
export function threadCards(root: string): ThreadCard[] {
  const newest = new Set(newestDesks().map(({ id }) => id));
  return shownDesks(null).filter(({ dir }) => hasThread(dir)).flatMap(({ id, dir, tenant }) => {
    const current = safeCurrentBrief(dir);
    if (!current) return [];
    const { threadLinks, open, offBrief, saved } = conversationsIn(dir, current.brief);
    const names = new Map([
      ...saved.map((idea) => [idea.workstream, titleOf(idea)] as const),
      ...[...current.brief.workstreams, ...offBrief].map(({ id, name }) => [id, name] as const),
    ]);
    return threadLinks.map(({ id: thread, at, workstream }) => ({
      thread, at,
      name: names.get(workstream) ?? workstream,
      repository: tenant ? tenantName(tenant) : '',
      href: cardHref(root, id, tenant, workstream),
      isOpen: open.has(workstream),
      isOld: !newest.has(id),
    }));
  });
}

/** The file of a desk without which nobody can tell which threads are in work there. */
function unreadableIn(dir: string): string | undefined {
  try {
    currentBrief(dir);
  } catch {
    return `briefs/${numbered(join(dir, 'briefs')).at(-1)}.json`;
  }
  const lost = submissionsOf(dir).find((n) => {
    try {
      readSubmission(dir, n);
      return false;
    } catch {
      return true;
    }
  });
  return lost === undefined ? undefined : `submissions/${lost}.json`;
}

/** The repositories where a thread can be in work without a sign of it, each with the first file that cannot be read. */
export const unreadableRepositories = (): { name: string; file: string }[] =>
  newestDesks().flatMap(({ dir, tenant }) => {
    const file = tenant && unreadableIn(dir);
    return file ? [{ name: tenantName(tenant), file }] : [];
  });

/** Starts work on a Slack thread in the repository of `body`, or links it to a card there. Gives the way to the card. */
export function sendThread(site: Site, req: Request['req'], body: Record<string, unknown>, find: () => ThreadRef): { href: string } {
  const { repository, thread, card } = body;
  if (typeof thread !== 'string') throw new HttpError(400, '"thread" must name a thread of the list');
  if (card !== undefined && typeof card !== 'string') throw new HttpError(400, '"card" must name a card');
  const key = parseKey(body);
  // First of all, because what he sent is stored whatever became of the card, the desk or the list since then.
  for (const desk of typeof repository === 'string' ? shownDesks(repository) : []) {
    const known = messagesIn(desk.dir).find((m) => m.key === key);
    if (known) return { href: cardHref(site.root, desk.id, desk.tenant, known.message.workstream) };
  }
  const tenant = site.tenants().find((t) => tenantKey(t) === repository);
  const newest = tenant ? shownDesks(tenantKey(tenant)).at(-1) : undefined;
  if (!tenant || (!newest && !canBegin(tenant))) throw new HttpError(409, 'that repository cannot take work now, so pick another one');
  const [lost] = unreadableRepositories();
  if (lost) throw new HttpError(409, `${lost.file} of the brief of ${lost.name} cannot be read, so nobody can tell whether this thread is in work. Ask an agent to repair that file, then try again`);
  const [desk, workstream] = card?.split('/') ?? [];
  if (card !== undefined && (desk !== newest?.id || !workstream)) throw new HttpError(409, 'that repository has a newer brief now, so pick the card again');
  const sent = sendToTenant(site, req, tenant, { ...body, workstream, attachments: undefined }, { thread: { id: thread, find } });
  return { href: cardHref(site.root, sent.id, tenant, sent.workstream) };
}

/** Answers for the page of a tenant that has no brief yet. Its first message makes the desk. */
async function handleNewDesk({ req, res, query, site }: Request, id: string, path: string): Promise<void> {
  const key = id.slice(NEW_DESK.length);
  const tenant = site.tenants().find((t) => tenantKey(t) === key);
  if (!tenant || !canBegin(tenant)) return sendText(res, 404, 'no such desk');
  const at = `${site.root}${tenantPath(tenant)}${MOUNT}${id}/`;
  const existing = shownDesks(key).at(-1);
  const moved = existing && deskHref(site.root, existing.id, tenant);
  switch (`${req.method} ${path}`) {
    case 'GET ':
      if (!moved) return sendAsset(res, 'html', join(import.meta.dirname, 'page.html'));
      res.writeHead(302, { location: moved, 'cache-control': 'no-store' });
      res.end();
      return;
    case 'GET events':
      return site.tabs.open(req, res, id);
    case 'GET api/view':
      return sendJson(res, moved ? { moved } : {
        n: 0, title: nameOfKey(key), summary: 'There is no brief for this repository yet. Your first message makes one.',
        workstreams: [], notes: '', drafts: {}, sent: {}, undone: {}, contexts: {}, offBrief: [], saved: [], folded: {},
        maxMessage: MAX_TEXT, now: Date.now(), unread: null, related: {},
        ...ticketPlaces(tenant),
        links: { message: { href: `${at}api/message`, method: 'POST' }, ...ticketsLink(tenant, `${at}api/`) } satisfies Links,
      });
    case 'GET api/tickets':
      return sendTickets(res, site, tenant, id, `${at}api/`);
    case 'POST api/tickets/refresh':
      return sendTickets(res, site, tenant, id, `${at}api/`, { refresh: true });
    case 'GET api/ticket':
      return sendTicket(res, tenant, query.get('number'));
    case 'POST api/close-ticket':
      return closeTicket(site, req, res, tenant, `${at}api/`);
    case 'GET api/closing':
      return sendClosing(res, tenant, query.get('number'), `${at}api/`);
    case 'POST api/message': {
      const body = await readJsonBody(req);
      parseKey(body);
      const { n, workstream } = sendToTenant(site, req, tenant, { ...body, workstream: undefined, attachments: undefined },
        { ticket: (number) => findTicket(site, tenant, id, number) });
      return sendJson(res, { n, workstream });
    }
    default:
      return sendText(res, 404, 'not found');
  }
}

/** Where he can have the ticket of an idea made, the place of the settings first. */
function placesFor(tenant: string | undefined): Place[] {
  if (!tenant) return [];
  const key = tenantKey(tenant);
  const first = defaultPlace(key);
  const others: Place[] = [...(hasNotebook() ? ['local' as const] : []), ...(hasTeams(key) ? ['linear' as const] : [])];
  return [...new Set([...(first ? [first] : []), ...others])];
}

/** What a view says of the tickets of its tenant. A page from before the choice asks only for `isLocal`. */
function ticketPlaces(tenant: string | undefined) {
  const place = tenant && defaultPlace(tenantKey(tenant));
  return { ticketPlaces: placesFor(tenant), ...(place && { ticketPlace: place }), ...(place === 'local' && { isLocal: true }) };
}

/** The link to the tickets of a tenant, which only a tenant that uses or has some gets. `at` is where the API of its page is. */
const ticketsLink = (tenant: string | undefined, at: string): Links =>
  tenant && (defaultPlace(tenantKey(tenant)) || hasTickets(tenantKey(tenant))) ? { tickets: { href: `${at}tickets`, method: 'GET' } } : {};

/** The numbers without those of tickets on this Mac, which Linear could refuse. */
const ofLinear = (key: string, numbers?: string[]) => numbers?.filter((number) => !hasTicket(key, number, true));

const ticketsIn = (dir: string): string[] => currentBrief(dir)?.brief.workstreams.flatMap(ticketsOf) ?? [];

/** The tickets on this Mac as they are now, in the form of those of Linear. Nothing in them is as old as an answer of Linear can be. */
function localTickets(key: string, at: string, linked: string[] = []) {
  const start = { href: `${at}message`, method: 'POST' as const };
  const close = { href: `${at}close-ticket`, method: 'POST' as const };
  const about = (what: string, { number }: LocalTicket) => `${at}${what}?${new URLSearchParams({ number })}`;
  const closing = (ticket: LocalTicket) => ({ href: about('closing', ticket), method: 'GET' as const });
  const shown = (ticket: LocalTicket) => ({ isLocal: true, number: ticket.number, state: ticket.state, url: about('ticket', ticket) });
  let found: ReturnType<typeof readTickets> | null = null;
  let trouble = '';
  try {
    if (defaultPlace(key) === 'local' || hasNotebook()) found = readTickets(key);
  } catch (err) {
    trouble = `The tickets on this Mac cannot be read: ${(err as Error).message}.`;
  }
  return {
    trouble,
    damaged: found?.damaged.map(({ name }) => name) ?? [],
    conflicts: found?.conflicts ?? [],
    tickets: found?.open.map((ticket) => ({ ...shown(ticket), title: ticket.title, isStarted: ticket.state === 'In Progress', links: { start, close, closing: closing(ticket) } satisfies Links })) ?? null,
    linked: found?.all.filter(({ number }) => linked.includes(number)).map((ticket) => ({ ...shown(ticket), type: kindOf(ticket) })) ?? [],
  };
}

function localTicket(tenant: string | undefined, number: string | null): LocalTicket {
  const ticket = tenant && readTickets(tenantKey(tenant)).all.find((ticket) => ticket.number === number);
  if (!ticket) throw new HttpError(404, 'no such ticket, or its file cannot be read');
  return ticket;
}

/** Sends one ticket on this Mac to read, also a closed one. */
function sendTicket(res: ServerResponse, tenant: string | undefined, number: string | null): void {
  sendText(res, 200, ticketText(localTicket(tenant, number)), { 'cache-control': 'no-store' });
}

/** Sends what the server knows now of the tickets of a tenant. The page `id` hears when there is more. */
function sendTickets(res: ServerResponse, site: Site, tenant: string | undefined, id: string, at: string, asks: { refresh?: boolean; linked?: string[] } = {}): void {
  const { linear, root } = site;
  const key = tenant && tenantKey(tenant);
  if (!key || !ticketsLink(tenant, at).tickets) throw new HttpError(404, 'Linear is off here');
  const settings = { href: `${root}${tenantPath(tenant)}settings`, method: 'GET' as const };
  const files = localTickets(key, at, asks.linked);
  if (!linear.isOn(key)) return sendJson(res, { isLocal: true, teams: [], readAt: null, now: Date.now(), ...files, links: { settings } satisfies Links });
  const { canRefresh, tickets, linked, ...list } = linear.tickets(key, id, { ...asks, linked: ofLinear(key, asks.linked) });
  const start = { href: `${at}message`, method: 'POST' as const };
  // A number leads to one ticket everywhere on the page, so of two with the same one only the file is listed.
  const hidden = tickets?.filter(({ number }) => hasTicket(key, number)).map(({ number }) => number) ?? [];
  const ofTeams = tickets?.filter(({ number }) => !hidden.includes(number))
    .map((ticket) => ({ ...ticket, ...(ticketRef(ticket) && { links: { start } satisfies Links }) }));
  const all = [...files.tickets ?? [], ...ofTeams ?? []].sort((a, b) => Number(b.isStarted) - Number(a.isStarted));
  sendJson(res, {
    ...list, ...files, hidden,
    tickets: ofTeams || all.length ? all : null,
    linked: [...files.linked, ...linked],
    links: { ...(canRefresh && { refresh: { href: `${at}tickets/refresh`, method: 'POST' } }), settings } satisfies Links,
  });
}

function findTicket(site: Site, tenant: string | undefined, id: string, number: string): TicketRef {
  const { linear } = site;
  const key = tenant && tenantKey(tenant);
  const isHere = key && hasTicket(key, number);
  const local = isHere && readTickets(key).open.find((ticket) => ticket.number === number);
  if (local) return { id: number, file: local.file };
  if (key && (defaultPlace(key) === 'local' || isHere)) throw new HttpError(409, `${number} is not in your list of tickets now`);
  if (!key || !linear.isOn(key)) throw new HttpError(409, 'Linear is off here');
  const { tickets, isReading } = linear.tickets(key, id);
  const listed = tickets?.find((ticket) => ticket.number === number);
  const ticket = listed && ticketRef(listed);
  if (ticket) return ticket;
  if (!tickets && isReading) throw new HttpError(503, 'the tickets are still loading');
  throw new HttpError(409, tickets ? `${number} is not in your list of tickets now` : 'the server has no list of tickets now');
}

/** Reads the tickets of a desk again after the EA says that it posted an approved update. */
function followPosted({ linear }: Site, id: string, dir: string, handled: number[]): void {
  const { tenant } = desks()[id];
  const key = tenant && tenantKey(tenant);
  const isPosted = () => handled.some((n) => readSubmission(dir, n).submission.workstreams.some((ws) => ws.answers.some((a) => a.approved)));
  if (key && linear.isOn(key) && isPosted()) linear.tickets(key, id, { refresh: true, linked: ofLinear(key, ticketsIn(dir)) });
}

/** The desk on which an agent writes, or throws. */
function deskOf(body: Record<string, unknown>) {
  if (typeof body.dir !== 'string' || !isAbsolute(body.dir) || !existsSync(body.dir)) {
    throw new HttpError(400, '"dir" must be the absolute path of a desk');
  }
  const id = deskId(body.dir);
  const dir = desks()[id]?.dir;
  const current = dir && currentBrief(dir);
  if (!dir || !current) throw new HttpError(404, 'no such desk: push a brief first');
  requirePlace(dir, body);
  return { id, dir, current };
}

function tellOfTickets({ tabs }: Site, key: string): void {
  for (const id of [...shownDesks(key).map((desk) => desk.id), NEW_DESK + key]) tabs.send(id, { kind: 'tickets' });
}

/** The state of a ticket on this Mac, with the way back while a closing of the user stands. */
function closingOf(ticket: LocalTicket, at: string) {
  const undo = undoOf(ticket);
  return { state: ticket.state, ...(undo && { undo, links: { undo: { href: `${at}close-ticket`, method: 'POST' } } satisfies Links }) };
}

/** Tells a page that got no reply to a press what became of it. */
function sendClosing(res: ServerResponse, tenant: string | undefined, number: string | null, at: string): void {
  const ticket = localTicket(tenant, number);
  sendJson(res, { ...closingOf(ticket, at), isOpen: isOpen(ticket) });
}

/** Closes a ticket on this Mac for the user, or takes that back. */
async function closeTicket(site: Site, req: Request['req'], res: ServerResponse, tenant: string | undefined, at: string): Promise<void> {
  if (!fromPage(req)) throw new HttpError(403, 'only the page may close a ticket for the user');
  const { number, state, was, closedAt } = await readJsonBody(req);
  if (!tenant) throw new HttpError(409, 'this desk belongs to no repository, so it has no tickets');
  const key = tenantKey(tenant);
  const ticket = moveOnPage(key, { number, state, was, closedAt });
  tellOfTickets(site, key);
  sendJson(res, closingOf(ticket, at));
}

/** Makes the ticket on this Mac that an idea asks for, or moves one. The server alone writes them, so that the open pages hear of it. */
const writeTicket = async (site: Site, req: Request['req']) => {
  const body = await readJsonBody(req);
  const { id, dir, current } = deskOf(body);
  const { tenant } = desks()[id];
  if (!tenant) throw new HttpError(409, 'this desk belongs to no repository, so it has no tickets');
  const agentPane = parseAgentPane(body.agentPane);
  const key = tenantKey(tenant);
  const { workstream, number, title, text } = body;
  let ticket: LocalTicket;
  if (number !== undefined) {
    ticket = moveAsAgent(key, String(number), { state: body.state, line: text, isAsked: body.isAsked === true });
  } else {
    const { folded } = conversationsIn(dir, current.brief);
    const mine = messagesIn(dir).filter(({ message }) => [message.workstream, folded[message.workstream]].includes(String(workstream)));
    if (!mine.length) throw new HttpError(404, `the user wrote no request or idea ${String(workstream)} on this desk`);
    const asked = mine.findLast(({ message }) => message.size && message.workstream === workstream)?.message.place;
    if ((asked ?? defaultPlace(key)) !== 'local' && body.isHere !== true) {
      throw new HttpError(409, `${asked ? 'he asked for this ticket in Linear' : 'Tickets is not set to On this Mac for this repository'}, so nothing was made. When his own words since then ask for a ticket on this Mac, or name no place while Tickets is set to On this Mac, add --here`);
    }
    const creates = createsOf(dir, String(workstream));
    if (creates.length && body.isNotInLinear !== true) {
      throw new HttpError(409, `${creates.map((create) => mayBeInLinear(dir, create)).join('\n')}\nNothing was made. Only when Linear has no ticket of this idea and he then said that he wants it on this Mac, add --not-in-linear`);
    }
    if (typeof text === 'string' && text.length > MAX_TEXT) throw new HttpError(400, `the text has more than ${MAX_TEXT.toLocaleString('en')} characters, so nothing was made`);
    const threadOf = ({ thread, unlinked }: Message) => thread ?? unlinked;
    // The buttons send the words of the idea again. The same words with a thread can be about another one.
    const own = mine.filter(({ message }, i) => threadOf(message) || mine.findIndex((m) => m.message.text === message.text) === i);
    ticket = makeTicket(key, {
      title, text, from: ideaOf(dir, String(workstream)),
      words: own.map(({ at, message }) => [minute(at), message.text, threadOf(message)?.url].filter(Boolean).join('\n')).join('\n\n'),
      attachments: own.flatMap(({ message }) => message.attachments ?? []),
    });
  }
  recordPane(dir, agentPane);
  recordFirstWrite(dir, agentPane?.id, callerOf(body));
  tellOfTickets(site, key);
  return { number: ticket.number, state: ticket.state, title: ticket.title, file: ticket.file };
};

/** Stores what the EA writes in a conversation. */
const writeEntry = async (site: Site, req: Request['req']) => {
  const body = await readJsonBody(req);
  const { id, dir, current } = deskOf(body);
  const agentPane = parseAgentPane(body.agentPane);
  const handled = parseHandled(dir, body.handled);
  const { ids } = conversationsIn(dir, current.brief);
  const entry = parseEntry(body, {
    known: (ws) => ids.has(ws),
    onBrief: (ws) => current.brief.workstreams.some((w) => w.id === ws),
  });
  appendEntry(dir, entry);
  recordPane(dir, agentPane);
  recordFirstWrite(dir, agentPane?.id, callerOf(body));
  for (const n of handled) markHandled(dir, n);
  site.tabs.send(id, { kind: 'conversation' });
  // A fold can move the card that a Slack thread leads to.
  if (entry.kind === 'fold') site.tabs.linksChanged();
  if (entry.kind === 'message') notifyOfReply(site.tabs, id, dir, current.brief, entry.workstream);
  followPosted(site, id, dir, handled);
};

const attach = async (dir: string, req: Request['req'], q: URLSearchParams, at: string) => {
  const forMessage = q.get('message') === '1';
  const isOverall = q.get('overall') === '1';
  const key = q.get('key');
  const briefParam = q.get('brief');
  const target = () => {
    const current = currentBrief(dir);
    if (!current) throw new HttpError(404, 'this desk has no brief');
    if (forMessage) return { briefNumber: current.n, slot: null };
    if (isOverall) return { briefNumber: current.n, slot: '' };
    const brief = briefFor(dir, { brief: Number(briefParam) });
    const item = key ? answerable(brief).get(key) : undefined;
    if (!key || !item) throw new HttpError(404, `no item ${String(key)}`);
    if (item.kind === 'decision') throw new HttpError(400, 'settled decisions do not take attachments');
    return { briefNumber: current.n, slot: key };
  };
  target();
  const data = await readAttachmentBody(req);
  // Other requests can change the brief or desk while the body arrives, so read both again.
  const { briefNumber, slot } = target();
  const desk = readDesk(dir);
  const number = desk.nextAttachment ?? 1;
  const attachment = storeAttachment(dir, {
    prefix: `b${briefNumber}`,
    number,
    name: q.get('name'),
    contentType: req.headers['content-type'],
    data,
  });
  // The page sends the files of a message with it, so the desk keeps only the number.
  const uploads = slot === null
    ? desk.uploads
    : { ...desk.uploads, [slot]: [...(desk.uploads?.[slot] ?? []), attachment] };
  writeDesk(dir, { ...desk, nextAttachment: number + 1, ...(uploads && { uploads }) });
  return attachmentView(attachment, at);
};

const saveNote = (dir: string, body: Record<string, unknown>, at: string): { late?: true } => {
  if (typeof body.notes !== 'string') throw new HttpError(400, '"notes" must be a string');
  const desk = readDesk(dir);
  if (isLate(desk.saves, '', body)) return { late: true };
  if (isRecord(body.base) && sets(body, 'notes') && Array.isArray(body.base.notes) && !mayReplace(body.base.notes, desk.notes)) {
    const attachments = attachmentsFor(desk, '', desk.notes).map((a) => attachmentView(a, at));
    throw new HttpError(409, 'another page has saved a newer answer', {
      conflict: true,
      current: {
        notes: desk.notes,
        ...(attachments.length && { attachments }),
      },
    });
  }
  writeDesk(dir, { ...desk, notes: body.notes, ...withSave(desk.saves, '', body) });
  return {};
};

/** Tells the open pages of the desk what Submit now sends. `page` lets the one that saved it skip that. */
const announceDraft = (tabs: Tabs, id: string, { page }: Record<string, unknown>) =>
  tabs.send(id, { kind: 'draft', page });

/** Refuses a submit from a page that shows another message than it would send. An older page sends no `edits`. */
const requireShown = (brief: Brief, desk: Desk, edits: unknown) => {
  if (!isRecord(edits)) return;
  for (const ws of brief.workstreams) {
    for (const { id } of ws.actions) {
      const key = `${ws.id}/${id}`;
      if ((desk.drafts[key] ?? desk.sent[key])?.edit?.text !== edits[key]) {
        throw new HttpError(409, `a message in ${ws.name} changed on another page. Check it, then submit again.`);
      }
    }
  }
};

/** Refuses a submit from a page that does not show each comment that it approves. A page from before drafts shows none and sends no `approves`. */
const requireShownDrafts = (brief: Brief, desk: Desk, approves: unknown) => {
  for (const ws of brief.workstreams) {
    for (const question of ws.questions) {
      const key = `${ws.id}/${question.id}`;
      const draft = desk.drafts[key];
      const approval = draft && approvalOf(question, decided(draft), draft.edit?.text);
      if (!approval) continue;
      const name = 'title' in approval ? 'the new ticket' : `the comment for ${approval.ticket}`;
      if (!(isRecord(approves) && approves[key] === draftText(approval))) {
        throw new HttpError(409, `${name} is not the one that this page shows. Check it, then submit again. If it goes on, reload the page.`);
      }
      if (hasHidden(draftText(approval))) {
        throw new HttpError(409, `${name} has characters that do not show. Press “Remove them” below it, then submit again.`);
      }
      if (!('title' in approval)) continue;
      if (!approval.title) throw new HttpError(409, 'the new ticket has no title. Write one, then submit again.');
      if (question.draft && 'teams' in question.draft && !offers(question.draft, approval)) {
        throw new HttpError(409, 'the new ticket has a team, a state or a person that your EA no longer offers. Pick another one, then submit again.');
      }
    }
  }
};

const draftSnapshot = (draft: Answer, kind?: Item['kind'] | Decision['kind']) => ({
  picked: normalizeConcernPicked(kind, draft.picked),
  notes: draft.notes,
  edit: draft.edit?.text ?? null,
  unclear: Boolean(draft.unclear),
});

function sameDraftSnapshot(actual: ReturnType<typeof draftSnapshot> | null, expected: unknown): boolean {
  if (actual === null) return expected === null;
  if (!isRecord(expected) || !isStringList(expected.picked)) return false;
  const picked = expected.picked;
  if (actual.picked.length !== picked.length || actual.picked.some((v, i) => v !== picked[i])) {
    return false;
  }
  return actual.notes === expected.notes && actual.edit === expected.edit && actual.unclear === expected.unclear;
}

/** Refuses a submit whose `seen` snapshot disagrees with what the server would send. Older pages send no `seen`. */
const requireSeenSubmit = (brief: Brief, desk: Desk, seen: unknown) => {
  if (!isRecord(seen)) return;
  if (typeof seen.notes === 'string' && seen.notes !== desk.notes) {
    throw new HttpError(409, 'the submission note changed on another page. Check it, then submit again.');
  }
  if (!isRecord(seen.drafts)) return;
  for (const ws of brief.workstreams) {
    const entries: [string, Item | Decision][] = [
      ...itemsOf(ws).map((i): [string, Item] => [`${ws.id}/${i.item.id}`, i]),
      ...decisionsOf(ws).map((d): [string, Decision] => [settledKey(ws, d.item), d]),
    ];
    for (const [key, item] of entries) {
      const draft = desk.drafts[key];
      const actual = draft && sends(item, draft) ? draftSnapshot(draft, item.kind) : null;
      const expected = seen.drafts[key] ?? null;
      if (!sameDraftSnapshot(actual, expected)) {
        throw new HttpError(409, `an answer in ${ws.name} changed on another page. Check it, then submit again.`);
      }
    }
  }
};

const RECENT_SUBMISSIONS = 20;

/** The keys of the last Submits, which tell a page that did not get the reply that its own arrived. */
const submitKeys = (dir: string): string[] =>
  submissionsOf(dir).slice(-RECENT_SUBMISSIONS).flatMap((n) => {
    try {
      const { key, submission } = readSubmission(dir, n);
      return key && !submission.message ? [key] : [];
    } catch {
      return [];
    }
  });

/** Stores what the user answered as a submission. A page that did not get the reply sends the same `key` again. */
const submit = (dir: string, body: Record<string, unknown>) => {
  // An older page sends none.
  const key = body.key === undefined ? undefined : parseKey(body);
  if (key && submitKeys(dir).includes(key)) return;
  const brief = briefFor(dir, body);
  const desk = readDesk(dir);
  requireShown(brief, desk, body.edits);
  requireShownDrafts(brief, desk, body.approves);
  requireSeenSubmit(brief, desk, body.seen);
  const at = new Date().toISOString();
  const submission = submissionOf(brief, desk, at);
  if (submission.workstreams.length === 0 && submission.notes.trim() === '') {
    throw new HttpError(400, 'nothing to submit');
  }
  const sent = { ...desk.sent };
  const undone = { ...desk.undone };
  const drafts: Desk['drafts'] = {};
  for (const [key, item] of answerable(brief)) {
    const draft = desk.drafts[key];
    if (!draft) continue;
    if (!sends(item, draft)) {
      drafts[key] = draft;
      continue;
    }
    const attachments = item.kind === 'decision' ? [] : attachmentsFor(desk, key, draft.notes, draft.attachments);
    const { attachments: _dropped, ...rest } = draft;
    sent[key] = { ...rest, picked: normalizeConcernPicked(item.kind, decided(draft)), ...(attachments.length && { attachments }), at };
    delete undone[key];
  }
  const uploads = desk.uploads ? { ...desk.uploads } : undefined;
  if (uploads) delete uploads[''];
  // Before the submission is there: a `wait` that claims it at once must not hear that an answer in it is put off.
  // A note alone does no action, so that one stays put off.
  takeBack(dir, [...answerable(brief)].filter(([key, { kind }]) => sent[key]?.at === at && (kind !== 'action' || sent[key].picked.length)).map(([key]) => key));
  const folder = join(dir, 'submissions');
  const n = (numbered(folder).at(-1) ?? 0) + 1;
  writeJson(join(folder, `${n}.json`), { brief: body.brief, ...(key && { key }), submission });
  writeDesk(dir, {
    notes: '',
    drafts,
    sent,
    undone,
    ...(desk.nextAttachment !== undefined && { nextAttachment: desk.nextAttachment }),
    ...(desk.saves && { saves: desk.saves }),
    ...(uploads && Object.keys(uploads).length > 0 && { uploads }),
    ...(desk.kept && { kept: desk.kept }),
  });
};

const answerView = <T extends Answer>(
  answer: T,
  at: string,
  kind?: Item['kind'] | Decision['kind'],
): Omit<T, 'attachments'> & { attachments?: AttachmentView[] } => {
  const { attachments, ...rest } = answer;
  const normalized = { ...rest, picked: normalizeConcernPicked(kind, rest.picked) };
  return attachments?.length
    ? { ...normalized, attachments: attachments.map((a) => attachmentView(a, at)) }
    : normalized;
};

const view = (id: string, dir: string, site: Site, all: string | null) => {
  const { base, htmlHref, related, addressOf } = site;
  const current = currentBrief(dir);
  if (!current) throw new HttpError(404, 'this desk has no brief');
  const at = `${base}${MOUNT}${id}/api/`;
  const desk = readDesk(dir);
  const { counts, unreadable } = pastCounts(dir, desk);
  // Before the conversations: a `wait` that takes a message in between then leaves the page asking for its new state.
  const unread = unreadIn(dir);
  const { of, offBrief, saved, folded, ticketWork, threadLinks, unreadable: lostLines } = conversationsIn(dir, current.brief, all);
  const history = historyOf(dir, numbered(join(dir, 'briefs')));
  const shownLine = <T extends Line | Kept>(line: T) =>
    line.attachments ? { ...line, attachments: line.attachments.map((a) => attachmentView(a, at)) } : line;
  const threadsOf = (workstream: string) => {
    const threads = threadLinks.filter((link) => link.workstream === workstream).map(({ id, url }) => ({ id, url }));
    return threads.length ? { threads } : {};
  };
  const shownLines = ({ lines, earlier }: ReturnType<typeof of>) => ({ lines: lines.map(shownLine), earlier });
  const shown = (of: Workstream | Item['item']) =>
    figuresOf(of).map((c) => show(c, (name) => `${at}picture?${new URLSearchParams({ name })}`, (name) => htmlHref(id, name)));
  // Keyed "workstream/item", and "workstream" for its own.
  const contexts = current.brief.workstreams.flatMap((ws) => [
    [ws.id, shown(ws)],
    ...itemsOf(ws).map(({ item }) => [`${ws.id}/${item.id}`, shown(item)]),
  ]);
  const agentPane = desks()[id]?.agentPane;
  const ofWorkstream = (path: string, ws: { id: string }) => `${at}${path}?${new URLSearchParams({ workstream: ws.id })}`;
  const post = (path: string) => ({ href: at + path, method: 'POST' as const });
  const { tenant } = desks()[id] ?? {};
  const ticketLinks = ticketsLink(tenant, at);
  // An older server drops the kinds of answer it does not know, so the page offers each only when it finds its link.
  const links: Links = {
    draft: post('draft'), edit: post('draft'), explain: post('draft'), veto: post('draft'),
    attach: post('attach'), note: post('note'), submit: post('submit'), message: post('message'),
    dismiss: post('dismiss'), unlink: post('unlink'), parallel: post('parallel'), star: post('star'), later: post('later'),
    ea: { href: `${at}ea`, method: 'GET' }, start: post('start'),
    ...(agentPane && { focus: post('focus') }),
    ...ticketLinks,
    // A page from before the choice shows its button by this link, and names no place.
    ...(tenant && defaultPlace(tenantKey(tenant)) && { makeTicket: post('message') }),
  };
  const after = unfinishedNeeds(current.brief);
  const terminals = current.brief.workstreams.flatMap((ws) => ws.sessions.map((s) => s.terminal));
  const items = answerable(current.brief);
  const drafts = Object.fromEntries(Object.entries(desk.drafts).map(([k, v]) => [k, answerView(v, at, items.get(k)?.kind)]));
  const sent = Object.fromEntries(Object.entries(desk.sent).map(([k, v]) => [k, answerView(v, at, items.get(k)?.kind)]));
  const overallAttachments = attachmentsFor(desk, '', desk.notes).map((a) => attachmentView(a, at));
  return {
    n: current.n,
    newsIn: newsIn.get(id),
    ...current.brief,
    notes: desk.notes,
    ...(overallAttachments.length && { attachments: overallAttachments }),
    drafts,
    sent,
    undone: desk.undone,
    ...(desk.kept?.length && { kept: desk.kept.map(shownLine) }),
    submitKeys: submitKeys(dir),
    parallel: parallelOf(dir),
    starred: starsOf(dir),
    later: [...laterOf(dir, items)],
    ...(agentPane && { agentPane: { ...agentPane, ...addressOf(agentPane.id) } }),
    contexts: Object.fromEntries(contexts),
    workstreams: current.brief.workstreams.map(({ handoff, ...ws }) => {
      const count = counts.get(ws.id) ?? 0;
      return {
        ...ws,
        sessions: ws.sessions.map((s) => ({ ...s, ...addressOf(s.terminal) })),
        ...(handoff && { handoff: { path: handoff, href: ofWorkstream('handoff', ws) } }),
        ...((count > 0 || unreadable > 0) && {
          past: { count, ...(unreadable > 0 && { unreadable }), href: ofWorkstream('past', ws) },
        }),
        tasks: ws.tasks.map((t) => {
          const track = t.state === 'doing' && history.tasks.get(t.id);
          return { ...t, after: after(t), ...(track && { inWork: { since: track.since, changed: track.changed } }) };
        }),
        conversation: shownLines(of(ws.id)),
        ...threadsOf(ws.id),
        sources: ws.sources.map((s) => ({
          ...s,
          href: 'url' in s ? s.url : `${at}source?${new URLSearchParams({ path: s.path })}`,
        })),
      };
    }),
    offBrief: offBrief.map((card) => ({ ...card, conversation: shownLines(card.conversation), ...threadsOf(card.id) })),
    saved: saved.map((idea) => ({ ...shownLine(idea), words: idea.words.map(shownLine) })),
    folded,
    ticketWork,
    ...ticketPlaces(tenant),
    ...(lostLines && { lostLines }),
    maxMessage: MAX_TEXT,
    now: Date.now(),
    links,
    unread,
    oldest: oldestIn(dir),
    related: Object.fromEntries(terminals.map((t) => [t, related(t)])),
  };
};

const sendSource = (res: ServerResponse, dir: string, query: URLSearchParams) => {
  const path = query.get('path');
  const listed = currentBrief(dir)?.brief.workstreams.some((ws) =>
    ws.sources.some((s) => 'path' in s && s.path === path)
  );
  if (!path || !listed) throw new HttpError(404, 'no such file');
  let bytes: Buffer;
  try {
    bytes = readRegularFile(path);
  } catch {
    throw new HttpError(404, 'no such file');
  }
  sendText(res, 200, bytes, { 'cache-control': 'no-store' });
};

const handoffOf = (dir: string, workstream: string | null) =>
  currentBrief(dir)?.brief.workstreams.find((ws) => ws.id === workstream)?.handoff;

async function handle({ req, res, path, query, tenant, site }: Request): Promise<void> {
  const { tabs, base } = site;
  if (req.method === 'POST' && path === 'api/push') {
    return sendJson(res, { ok: true, ...await push(tabs, req) });
  }
  if (req.method === 'POST' && path === 'api/entry') {
    await writeEntry(site, req);
    return sendJson(res, { ok: true });
  }
  if (req.method === 'POST' && path === 'api/ticket') return sendJson(res, await writeTicket(site, req));
  if (req.method === 'POST' && path === 'api/close') {
    const { dir, terminal } = await readJsonBody(req);
    const known = typeof dir === 'string' && existsSync(dir) ? deskId(dir) : '';
    if (!desks()[known]) throw new HttpError(404, 'no such desk');
    await launcher.close(known, terminal);
    return sendJson(res, { ok: true });
  }
  if (req.method === 'POST' && path === 'api/handover') {
    const { dir, ...offer } = await readJsonBody(req);
    const known = typeof dir === 'string' && existsSync(dir) ? deskId(dir) : '';
    if (!desks()[known]) throw new HttpError(404, 'no such desk');
    await launcher.offer(known, offer);
    return sendJson(res, { ok: true });
  }
  if (path === 'api/close-old') {
    if (req.method === 'POST') {
      if (!fromPage(req)) throw new HttpError(403, 'only the page may set this');
      const { on } = await readJsonBody(req);
      if (typeof on !== 'boolean') throw new InputError('on is not true or false');
      setClosesOld(on);
    }
    return sendJson(res, { on: closesOld(), links: { choose: { href: `${base}${MOUNT}api/close-old`, method: 'POST' } } satisfies Links });
  }
  if (req.method === 'GET' && path === '') {
    const newest = shownDesks(tenant).at(-1);
    res.writeHead(302, { location: `${base}${MOUNT}${newest?.id ?? NEW_DESK + tenant}/`, 'cache-control': 'no-store' });
    res.end();
    return;
  }
  const [id, ...rest] = path.split('/');
  if (id.startsWith(NEW_DESK) && rest.length) return handleNewDesk({ req, res, path, query, tenant, site }, id, rest.join('/'));
  const dir = desks()[id]?.dir;
  if (!dir || rest.length === 0) return sendText(res, 404, 'no such desk');
  const at = `${base}${MOUNT}${id}/api/`;
  switch (`${req.method} ${rest.join('/')}`) {
    case 'GET ':
      return sendAsset(res, 'html', join(import.meta.dirname, 'page.html'));
    case 'GET events':
      return tabs.open(req, res, id);
    case 'GET api/view':
      return sendJson(res, view(id, dir, site, query.get('all')));
    case 'GET api/tickets':
      return sendTickets(res, site, desks()[id].tenant, id, `${base}${MOUNT}${id}/api/`, { linked: ticketsIn(dir) });
    case 'POST api/tickets/refresh':
      return sendTickets(res, site, desks()[id].tenant, id, `${base}${MOUNT}${id}/api/`, { refresh: true, linked: ticketsIn(dir) });
    case 'GET api/ticket':
      return sendTicket(res, desks()[id].tenant, query.get('number'));
    case 'POST api/close-ticket':
      return closeTicket(site, req, res, desks()[id].tenant, at);
    case 'GET api/closing':
      return sendClosing(res, desks()[id].tenant, query.get('number'), at);
    case 'GET api/unread':
      return sendJson(res, unreadIn(dir));
    case 'GET api/source':
      return sendSource(res, dir, query);
    case 'GET api/handoff':
      return sendHandoff(res, handoffOf(dir, query.get('workstream')));
    case 'GET api/past':
      return sendJson(res, pastOf(dir, query.get('workstream') ?? '', `${base}${MOUNT}${id}/api/`));
    case 'GET api/file':
      return sendFileIn(res, join(dir, 'attachments'), query.get('path') ?? '');
    case 'GET api/picture':
      return sendPicture(req, res, dir, query.get('name'));
    case 'POST api/attach':
      return sendJson(res, await attach(dir, req, query, `${base}${MOUNT}${id}/api/`));
    case 'POST api/draft': {
      const body = await readJsonBody(req);
      const before = waitingOn(dir);
      const reply = saveDraft(dir, body, `${base}${MOUNT}${id}/api/`);
      announceDraft(tabs, id, body);
      if (waitingOn(dir) !== before) tabs.linksChanged();
      return sendJson(res, { ok: true, ...reply });
    }
    case 'POST api/dismiss':
      dismiss(dir, await readJsonBody(req));
      announceDraft(tabs, id, {});
      return sendJson(res, { ok: true });
    case 'POST api/parallel':
    case 'POST api/star': {
      if (!fromPage(req)) throw new HttpError(403, 'only the page may set this');
      const { on, workstream } = await readJsonBody(req);
      if (typeof on !== 'boolean') throw new InputError('on is not true or false');
      if (rest.at(-1) === 'parallel') setParallel(dir, on);
      else {
        const { brief } = currentBrief(dir)!;
        if (typeof workstream !== 'string' || !conversationsIn(dir, brief).ids.has(workstream)) throw new HttpError(404, 'this desk has no such workstream');
        setStar(dir, workstream, on);
      }
      announceDraft(tabs, id, {});
      return sendJson(res, { ok: true });
    }
    case 'POST api/later': {
      if (!fromPage(req)) throw new HttpError(403, 'only the page may set this');
      const body = await readJsonBody(req);
      const { key, on } = body;
      const item = answerable(briefFor(dir, body)).get(String(key));
      if (typeof key !== 'string' || !item || item.kind === 'decision') throw new HttpError(404, `no item ${String(key)}`);
      if (typeof on !== 'boolean') throw new InputError('on is not true or false');
      if (!on) takeBack(dir, [key]);
      // An approval that he sent would stay in force under Later, and an answer of another device would be out of sight.
      else if (isUnanswered(item.kind, key, readDesk(dir))) setLater(dir, key, item);
      else throw new HttpError(409, 'this item has an answer');
      announceDraft(tabs, id, {});
      tabs.linksChanged();
      return sendJson(res, { ok: true });
    }
    case 'POST api/note': {
      const body = await readJsonBody(req);
      const reply = saveNote(dir, body, `${base}${MOUNT}${id}/api/`);
      announceDraft(tabs, id, body);
      return sendJson(res, { ok: true, ...reply });
    }
    case 'POST api/message': {
      const body = await readJsonBody(req);
      const { tenant: owner } = desks()[id];
      const sent = sendMessage(dir, body, { ticket: (number) => findTicket(site, owner, id, number), tenant: owner });
      tabs.send(id, { kind: 'conversation' });
      startFor(id, req, body);
      return sendJson(res, sent);
    }
    case 'POST api/unlink': {
      if (!fromPage(req)) throw new HttpError(403, 'only the page may take a link back');
      if (unlinkThread(dir, await readJsonBody(req))) {
        tabs.send(id, { kind: 'conversation' });
        tabs.linksChanged();
        // An EA on a desk that was left would take up its old tasks again.
        if (newestDesks().some((desk) => desk.id === id)) startFor(id, req);
      }
      return sendJson(res, { ok: true });
    }
    case 'GET api/ea':
      return sendJson(res, await withMemory(id, dir, at, await launcher.look(id)));
    case 'POST api/start':
      if (!fromPage(req)) throw new HttpError(403, 'only the page may start an EA');
      return sendJson(res, await withMemory(id, dir, at, await launcher.start(id)));
    case 'POST api/close-old':
      if (!fromPage(req)) throw new HttpError(403, 'only the page may close a session');
      await launcher.closeOld(id, Number(query.get('handover')));
      return sendJson(res, await withMemory(id, dir, at, await launcher.look(id)));
    case 'POST api/focus': {
      const pane = desks()[id]?.agentPane;
      if (!pane) throw new HttpError(404, 'this desk has no agent pane');
      return sendJson(res, { result: await focusPane(pane) });
    }
    case 'POST api/submit':
      submit(dir, await readJsonBody(req));
      tabs.send(id, { kind: 'submitted' });
      tabs.linksChanged();
      startFor(id, req);
      return sendJson(res, { ok: true });
    default:
      return sendText(res, 404, 'not found');
  }
}

export const eaPage: Page = {
  name: 'Briefs',
  mount: MOUNT,
  localOnly: ['api/push', 'api/entry', 'api/ticket', 'api/close', 'api/handover'],
  run(tabs) {
    openTabs = tabs;
    setInterval(() => void launcher.askQuietOnes(), quietSeconds > 0 ? Math.min(QUIET_CHECK_MS, quietSeconds * 250) : QUIET_CHECK_MS).unref();
    void tend();
  },
  waiting,
  doing,
  canBegin,
  tenants: () => shownDesks(null).flatMap((desk) => desk.tenant ?? []),
  tellLive,
  related,
  folderOf: (id) => desks()[id]?.dir,
  openItems,
  handle,
};
