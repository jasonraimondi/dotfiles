// The conversation of each workstream: the messages of the user, which are submissions, and what the EA wrote back.
import { appendFileSync, existsSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { type Attachment, isAttachment } from '../attach.mts';
import { InputError, isRecord, readRegularFile } from '../http.mts';
import { isTicketRef, type Place, PLACES, type TicketRef } from '../linear.mts';
import { isThreadRef, type ThreadRef } from '../slack/thread.mts';
import type { Brief } from './brief.mts';

export const MODES = ['auto', 'plan', 'brainstorm', 'research', 'build', 'later', 'ticket'] as const;
export type Mode = (typeof MODES)[number];
const SIZES = ['complete', 'short'] as const;
/** How much a new ticket says: a text that the agent writes for the team, or the words of the idea. */
type Size = (typeof SIZES)[number];
/**
 * `isNew` says that the message by itself starts a request, whose id the server made. `size` and `place` are there in the mode `ticket` alone.
 * `thread` links a Slack thread to the workstream, and `unlinked` takes such a link back, the one that message `linkedBy` made.
 */
export type Message = {
  workstream: string; isNew: boolean; mode: Mode; text: string; attachments?: Attachment[]; ticket?: TicketRef; size?: Size; place?: Place;
  thread?: ThreadRef; unlinked?: ThreadRef & { linkedBy?: number };
};
/** A stored message. `key` is what the page named it, so that a second try is not a second message. */
export type SentMessage = { n: number; at: string; key?: string; message: Message; deliveredAt: string | null; handled: boolean };

type Written = { at: string; kind: 'message' | 'progress'; workstream: string; text: string };
/** Says that the conversation of `workstream` goes on in `into`. */
type Fold = { at: string; kind: 'fold'; workstream: string; into: string };
export type Entry = Written | Fold;

export const MAX_TEXT = 20_000;
const MAX_LINE = 300;
const MAX_ATTACHMENTS = 20;
const MAX_FILE_BYTES = 32 * 1024 * 1024;
/** How many of the last lines a view holds, unless the page asks for all. */
const SHOWN = 8;

const ID = /^[\w.-]+$/;
const isId = (value: unknown): value is string => typeof value === 'string' && ID.test(value);

export const isMessage = (value: unknown): value is Message =>
  isRecord(value) && isId(value.workstream) && typeof value.isNew === 'boolean' &&
  MODES.some((mode) => mode === value.mode) && typeof value.text === 'string' &&
  (value.ticket === undefined || isTicketRef(value.ticket)) &&
  [value.thread, value.unlinked].every((ref) => ref === undefined || isThreadRef(ref)) &&
  (value.size === undefined || SIZES.some((size) => size === value.size)) &&
  (value.place === undefined || PLACES.some((place) => place === value.place)) &&
  (value.attachments === undefined || (Array.isArray(value.attachments) && value.attachments.every(isAttachment)));

const isEntry = (value: unknown): value is Entry =>
  isRecord(value) && typeof value.at === 'string' && !Number.isNaN(Date.parse(value.at)) && isId(value.workstream) &&
  (value.kind === 'fold'
    ? isId(value.into)
    : (value.kind === 'message' || value.kind === 'progress') && typeof value.text === 'string');

const fileOf = (dir: string) => join(dir, 'conversation.jsonl');

/** What the EA wrote, and how many lines cannot be read. */
export function readEntries(dir: string): { entries: Entry[]; unreadable: number } {
  if (!existsSync(fileOf(dir))) return { entries: [], unreadable: 0 };
  const entries: Entry[] = [];
  let unreadable = 0;
  try {
    for (const line of readRegularFile(fileOf(dir), MAX_FILE_BYTES).toString('utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        const entry: unknown = JSON.parse(line);
        if (!isEntry(entry)) throw new Error('not an entry');
        entries.push(entry);
      } catch {
        unreadable += 1;
      }
    }
  } catch {
    unreadable += 1;
  }
  return { entries, unreadable };
}

/** The line break comes first, so a line that was cut off spoils only itself. */
export function appendEntry(dir: string, entry: Entry): void {
  const line = `\n${JSON.stringify(entry)}\n`;
  const size = statSync(fileOf(dir), { throwIfNoEntry: false })?.size ?? 0;
  if (size + Buffer.byteLength(line) > MAX_FILE_BYTES) {
    throw new InputError('the conversations of this desk are full, so nothing was saved: tell the user on the brief, and go on with a new desk');
  }
  appendFileSync(fileOf(dir), line);
}

function parseText(value: unknown, limit: number): string {
  if (typeof value !== 'string' || value.trim() === '') throw new InputError('the text is empty');
  if (value.length > limit) {
    throw new InputError(`the text has ${value.length.toLocaleString('en')} characters, over the limit of ${limit.toLocaleString('en')}`);
  }
  return value;
}

/** Reads what the EA writes. `known` says whether there is such a workstream, and `onBrief` whether the brief has it. */
export function parseEntry(
  body: Record<string, unknown>,
  { known, onBrief }: { known: (id: string) => boolean; onBrief: (id: string) => boolean },
): Entry {
  const at = new Date().toISOString();
  const { workstream, into, kind } = body;
  if (!isId(workstream) || !known(workstream)) throw new InputError(`no workstream ${String(workstream)} on this desk`);
  if (kind === 'fold') {
    if (onBrief(workstream)) throw new InputError(`${workstream} is on the brief: take it off before you fold it`);
    if (!isId(into) || !onBrief(into)) throw new InputError(`no workstream ${String(into)} on the brief`);
    return { at, kind, workstream, into };
  }
  if (kind !== 'message' && kind !== 'progress') throw new InputError('"kind" must be message, progress or fold');
  const text = parseText(body.text, kind === 'progress' ? MAX_LINE : MAX_TEXT);
  if (kind === 'progress' && /[\r\n]/.test(text.trim())) throw new InputError('a progress update is one line');
  return { at, kind, workstream, text: text.trim() };
}

/** Takes only files that an upload put in the folder of the desk. */
function parseAttachments(dir: string, value: unknown, text: string): Attachment[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_ATTACHMENTS || !value.every(isAttachment)) {
    throw new InputError(`"attachments" must list at most ${MAX_ATTACHMENTS} uploaded files`);
  }
  return value.filter((a) => text.includes(a.marker)).map(({ marker, kind, name, path }) => {
    if (dirname(path) !== join(dir, 'attachments') || !statSync(path, { throwIfNoEntry: false })?.isFile()) {
      throw new InputError(`${marker} is not an uploaded file of this desk`);
    }
    return { marker, kind, name, path };
  });
}

/**
 * Whether these messages leave an idea as it is, so that its work has not started. After he asked for a ticket, the
 * others are about its draft, unless they come from Start or ask for a build.
 */
function isIdea(sent: { key?: string; mode?: Mode; size?: Size }[]): boolean {
  const asked = sent.findIndex(({ size }) => size);
  return sent.length > 0 && sent.every(({ key, mode, size }, i) =>
    mode === 'later' || size || (asked >= 0 && i > asked && mode !== 'build' && !key?.startsWith('start-')));
}

/** Reads a message of the user. `n` is the number it will have, `known` holds the ids that are taken, and `ticket` or `thread` is what it starts. */
export function parseMessage(
  dir: string,
  body: Record<string, unknown>,
  { n, known, messages, ticket, thread, defaultPlace }: { n: number; known: Set<string>; messages: SentMessage[]; ticket?: TicketRef; thread?: ThreadRef; defaultPlace?: Place },
): Message {
  const mode = MODES.find((m) => m === body.mode);
  if (!mode) throw new InputError(`"mode" must be one of ${MODES.join(', ')}`);
  const text = parseText(body.text, MAX_TEXT);
  const attachments = parseAttachments(dir, body.attachments, text);
  const size = mode === 'ticket' ? SIZES.find((s) => s === body.size) : undefined;
  if (mode === 'ticket' && !size) throw new InputError(`"size" must be one of ${SIZES.join(', ')}`);
  // A page from before the choice sends no place.
  const place = size && (body.place === undefined ? defaultPlace : PLACES.find((p) => p === body.place));
  if (size && body.place !== undefined && !place) throw new InputError(`"place" must be one of ${PLACES.join(', ')}`);
  const message = { mode, text, ...(attachments.length && { attachments }), ...(ticket && { ticket }), ...(size && { size }), ...(place && { place }), ...(thread && { thread }) };
  const { workstream } = body;
  if (ticket && (typeof workstream === 'string' || mode === 'later')) throw new InputError('only a new request that begins now can start a ticket');
  if (thread && (mode === 'later' || size)) throw new InputError('only work that begins now can take a thread');
  if (workstream === undefined || workstream === null) {
    if (size) throw new InputError('only an idea saved for later can become a ticket');
    let id = `request-${n}`;
    while (known.has(id)) id += '-new';
    return { workstream: id, isNew: true, ...message };
  }
  if (!isId(workstream) || !known.has(workstream)) throw new InputError('this desk has no such workstream');
  if (mode === 'later') throw new InputError('only a new request can be saved for later');
  const earlier = messages.filter((m) => m.message.workstream === workstream);
  const sent = earlier.map((m) => ({ key: m.key, ...m.message }));
  return { workstream, isNew: isIdea(sent) && !isIdea([...sent, { key: String(body.key), mode, size }]), ...message };
}

/**
 * `sent` until a `wait` prints the message, `received` until the EA marks it handled, then `acted`. A `wait` runs
 * beside the EA, so neither `received` nor a later line in the conversation says that the EA has read the message.
 */
type State = 'sent' | 'received' | 'acted';
export type Line = {
  id: string;
  at: string;
  from: 'user' | 'ea';
  kind: 'message' | 'progress';
  text: string;
  key?: string;
  mode?: Mode;
  /** Stands for the mode `plan`, because an open page of an older version cannot draw a mode that it does not know. */
  isPlan?: true;
  /** Stands for the mode `ticket`, as `isPlan` does for its own. */
  size?: Size;
  ticket?: TicketRef;
  thread?: ThreadRef;
  attachments?: Attachment[];
  state?: State;
  /** When the message got its state, in milliseconds. */
  since?: number;
};
export type Conversation = { lines: Line[]; earlier: number };
export type OffBrief = { id: string; name: string; status: 'request' | 'left'; conversation: Conversation };
/** A thread that the user linked to a workstream with message `n`. Only his messages say so, so no brief can drop the link. */
export type ThreadLink = ThreadRef & { workstream: string; n: number; at: string };
export type Conversations = {
  of(workstream: string): Conversation;
  /** Cards for the conversations whose workstream the brief does not have: it has not taken them up yet, or dropped them. */
  offBrief: OffBrief[];
  /**
   * New requests that he saved for later and has not started. `asks` counts how often he asked for a ticket, and `wish`
   * says where the last of them is: with the EA, which has not acted on message `asked`, or on a card of the brief.
   * `words` is what else he wrote on it, while no card shows that.
   */
  saved: (Line & { workstream: string; answer: string; words: Line[]; asks: number; asked?: number; wish?: 'asked' | 'card' })[];
  folded: Record<string, string>;
  /** The workstream of each ticket that is in work, by its number. */
  ticketWork: Record<string, string>;
  /** The oldest first. One thread can be here twice, when the earlier work on it was done. */
  threadLinks: ThreadLink[];
  /** The workstreams that are not done and the new requests, by id with their names. */
  open: Map<string, string>;
  ids: Set<string>;
  unreadable: number;
};

export function titleOf({ text, ticket }: Line): string {
  const line = text.trim().split('\n')[0];
  const title = line.length > 60 ? `${line.slice(0, 60).replace(/\s+\S*$/, '')}…` : line;
  return ticket && !title.includes(ticket.id) ? `${ticket.id}: ${title}` : title;
}

export function conversationsOf(
  dir: string,
  { brief, messages, names, started, all }: {
    brief: Brief; messages: SentMessage[]; names: Map<string, string>; started: Set<string>; all?: string | null;
  },
): Conversations {
  const { entries, unreadable } = readEntries(dir);
  const onBrief = new Set(brief.workstreams.map((ws) => ws.id));
  const folds = new Map(entries.flatMap((e) => (e.kind === 'fold' ? [[e.workstream, e.into] as const] : [])));
  /** A workstream that is on the brief again is itself, whatever it was folded into. */
  const resolve = (id: string): string => {
    const seen = new Set<string>();
    while (!onBrief.has(id) && folds.has(id) && !seen.has(id)) {
      seen.add(id);
      id = folds.get(id)!;
    }
    return id;
  };

  const lines = new Map<string, Line[]>();
  const add = (id: string, line: Line) => lines.set(id, [...(lines.get(id) ?? []), line]);
  for (const [i, entry] of entries.entries()) {
    if (entry.kind === 'fold') continue;
    const { at, kind, text } = entry;
    add(resolve(entry.workstream), { id: `e${i}`, at, from: 'ea', kind, text });
  }
  for (const { n, at, key, message, deliveredAt, handled } of messages) {
    const id = resolve(message.workstream);
    const state = handled ? 'acted' : deliveredAt !== null ? 'received' : 'sent';
    add(id, {
      id: `m${n}`, at, from: 'user', kind: 'message', text: message.text,
      ...(message.mode === 'plan' ? { isPlan: true } : message.size ? { size: message.size } : { mode: message.mode }), ...(message.ticket && { ticket: message.ticket }),
      ...((message.thread ?? message.unlinked) && { thread: message.thread ?? message.unlinked }),
      ...(key && { key }), ...(message.attachments && { attachments: message.attachments }),
      state, since: Date.parse(state === 'received' ? deliveredAt! : at),
    });
  }
  for (const list of lines.values()) list.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));

  const waits = (line: Line) => line.state === 'sent' || line.state === 'received';
  const of = (id: string): Conversation => {
    const found = lines.get(id) ?? [];
    const waiting = found.findIndex(waits);
    const start = id === all ? 0 : Math.max(0, Math.min(found.length - SHOWN, waiting === -1 ? Infinity : waiting));
    return { lines: found.slice(start), earlier: start };
  };
  const offBrief: OffBrief[] = [];
  const saved: Conversations['saved'] = [];
  for (const [id, found] of lines) {
    // What was folded into a workstream says nothing of whether that is an idea.
    const own = new Set(messages.filter(({ message }) => message.workstream === id).map(({ n }) => `m${n}`));
    const mine = found.filter((line) => own.has(line.id));
    const asked = mine.filter((line) => line.size);
    // A card that an EA made of an idea by itself is work, but the one of a draft leaves the idea where it was.
    if (isIdea(mine) && !started.has(id) && (asked.length || !names.has(id))) {
      const last = asked.at(-1);
      const wish = onBrief.has(id) ? 'card' : last && waits(last) ? 'asked' : undefined;
      saved.push({
        ...mine[0], workstream: id, answer: found.findLast((line) => line.from === 'ea')?.text ?? '', asks: asked.length,
        words: onBrief.has(id) ? [] : found.filter((line) => line.from === 'user' && line !== mine[0] && !line.size),
        ...(wish && last && { wish, asked: Number(last.id.slice(1)) }),
      });
      continue;
    }
    if (onBrief.has(id) || !found.some((line) => line.kind === 'message')) continue;
    offBrief.push({
      id,
      name: names.get(id) ?? titleOf(found[0]),
      status: !names.has(id) || found.some(waits) ? 'request' : 'left',
      conversation: of(id),
    });
  }
  const folded = Object.fromEntries([...folds.keys()].filter((id) => resolve(id) !== id).map((id) => [id, resolve(id)]));
  const ticketWork = Object.fromEntries([
    ...messages.flatMap(({ message: { ticket, workstream } }) => (ticket ? [[ticket.id, resolve(workstream)]] : [])),
    ...brief.workstreams.filter(({ isTicketCard }) => !isTicketCard).flatMap(({ id, tickets = [] }) => tickets.map((number) => [number, id])),
  ]);
  let threadLinks: ThreadLink[] = [];
  for (const { n, at, message: { thread, unlinked, workstream } } of messages) {
    const id = resolve(workstream);
    // A fold can end, so a link that he took back in the other card is known by its message too.
    threadLinks = threadLinks.filter((link) => link.id !== (thread ?? unlinked)?.id || (link.workstream !== id && link.n !== unlinked?.linkedBy));
    if (thread) threadLinks.push({ ...thread, workstream: id, n, at });
  }
  const open = new Map([
    ...brief.workstreams.filter(({ status }) => status !== 'done'), ...offBrief.filter(({ status }) => status === 'request'),
  ].map(({ id, name }) => [id, name]));
  return {
    of, offBrief, saved, folded, ticketWork, threadLinks, open, unreadable,
    ids: new Set([
      ...onBrief, ...names.keys(), ...entries.map((e) => e.workstream), ...messages.map((m) => m.message.workstream),
    ]),
  };
}
