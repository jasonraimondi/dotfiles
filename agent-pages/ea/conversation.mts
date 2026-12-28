// The conversation of each workstream: the messages of the user, which are submissions, and what the EA wrote back.
import { appendFileSync, existsSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { type Attachment, isAttachment } from '../attach.mts';
import { InputError, isRecord, readRegularFile } from '../http.mts';
import type { Brief } from './brief.mts';

export const MODES = ['auto', 'brainstorm', 'research', 'build', 'later'] as const;
export type Mode = (typeof MODES)[number];
/** `isNew` says that the message starts a request, whose id the server made. */
export type Message = { workstream: string; isNew: boolean; mode: Mode; text: string; attachments?: Attachment[] };
/** A stored message. `key` is what the page named it, so that a second try is not a second message. */
export type SentMessage = { n: number; at: string; key?: string; message: Message; deliveredAt: string | null; handled: boolean };

type Written = {
  at: string;
  kind: 'message' | 'progress';
  workstream: string;
  text: string;
  /** The messages it answers. Without them it answers all that the EA had received in the workstream. */
  submissions?: number[];
};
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
  (value.attachments === undefined || (Array.isArray(value.attachments) && value.attachments.every(isAttachment)));

const isEntry = (value: unknown): value is Entry =>
  isRecord(value) && typeof value.at === 'string' && !Number.isNaN(Date.parse(value.at)) && isId(value.workstream) &&
  (value.kind === 'fold'
    ? isId(value.into)
    : (value.kind === 'message' || value.kind === 'progress') && typeof value.text === 'string' &&
      (value.submissions === undefined || (Array.isArray(value.submissions) && value.submissions.every(Number.isInteger))));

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
export const appendEntry = (dir: string, entry: Entry) =>
  appendFileSync(fileOf(dir), `\n${JSON.stringify(entry)}\n`);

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
  const { handled } = body;
  const submissions = Array.isArray(handled) ? handled.filter((n): n is number => Number.isInteger(n)) : [];
  return { at, kind, workstream, text: text.trim(), ...(submissions.length && { submissions }) };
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

/** Reads a message of the user. `n` is the number it will have, and `known` holds the ids that are taken. */
export function parseMessage(
  dir: string,
  body: Record<string, unknown>,
  { n, known, messages }: { n: number; known: Set<string>; messages: SentMessage[] },
): Message {
  const mode = MODES.find((m) => m === body.mode);
  if (!mode) throw new InputError(`"mode" must be one of ${MODES.join(', ')}`);
  const text = parseText(body.text, MAX_TEXT);
  const attachments = parseAttachments(dir, body.attachments, text);
  const message = { mode, text, ...(attachments.length && { attachments }) };
  const { workstream } = body;
  if (workstream === undefined || workstream === null) {
    let id = `request-${n}`;
    while (known.has(id)) id += '-new';
    return { workstream: id, isNew: true, ...message };
  }
  if (!isId(workstream) || !known.has(workstream)) throw new InputError('this desk has no such workstream');
  if (mode === 'later') throw new InputError('only a new request can be saved for later');
  const earlier = messages.filter((m) => m.message.workstream === workstream);
  return { workstream, isNew: earlier.length > 0 && earlier.every((m) => m.message.mode === 'later'), ...message };
}

/**
 * `sent` until a `wait` prints the message, `received` until the EA does something about it, then `acted`. A `wait`
 * runs beside the EA, so `received` does not say that the EA works.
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
  attachments?: Attachment[];
  state?: State;
  /** When the message got its state, in milliseconds. */
  since?: number;
};
export type Conversation = { lines: Line[]; earlier: number };
export type OffBrief = { id: string; name: string; status: 'request' | 'left'; conversation: Conversation };
export type Conversations = {
  of(workstream: string): Conversation;
  /** Cards for the conversations whose workstream the brief does not have: it has not taken them up yet, or dropped them. */
  offBrief: OffBrief[];
  /** New requests that he saved for later and has not started. */
  saved: (Line & { workstream: string; answer: string })[];
  folded: Record<string, string>;
  ids: Set<string>;
  unreadable: number;
};

function titleOf(text: string): string {
  const line = text.trim().split('\n')[0];
  return line.length > 60 ? `${line.slice(0, 60).replace(/\s+\S*$/, '')}…` : line;
}

export function conversationsOf(
  dir: string,
  { brief, messages, names, all }: { brief: Brief; messages: SentMessage[]; names: Map<string, string>; all?: string | null },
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
  const answered = new Set<number>();
  const lastWritten = new Map<string, string>();
  for (const [i, entry] of entries.entries()) {
    if (entry.kind === 'fold') continue;
    const { at, kind, text, submissions } = entry;
    const id = resolve(entry.workstream);
    add(id, { id: `e${i}`, at, from: 'ea', kind, text });
    if (submissions) for (const n of submissions) answered.add(n);
    else if (at > (lastWritten.get(id) ?? '')) lastWritten.set(id, at);
  }
  for (const { n, at, key, message, deliveredAt, handled } of messages) {
    const id = resolve(message.workstream);
    const acted = handled || answered.has(n) || (deliveredAt !== null && (lastWritten.get(id) ?? '') >= deliveredAt);
    const state = acted ? 'acted' : deliveredAt !== null ? 'received' : 'sent';
    add(id, {
      id: `m${n}`, at, from: 'user', kind: 'message', text: message.text, mode: message.mode,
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
    if (onBrief.has(id) || !found.some((line) => line.kind === 'message')) continue;
    const mine = found.filter((line) => line.from === 'user');
    if (!names.has(id) && mine.length && mine.every((line) => line.mode === 'later')) {
      saved.push({ ...mine[0], workstream: id, answer: found.findLast((line) => line.from === 'ea')?.text ?? '' });
      continue;
    }
    offBrief.push({
      id,
      name: names.get(id) ?? titleOf(found[0].text),
      status: !names.has(id) || found.some(waits) ? 'request' : 'left',
      conversation: of(id),
    });
  }
  const folded = Object.fromEntries([...folds.keys()].filter((id) => resolve(id) !== id).map((id) => [id, resolve(id)]));
  return {
    of, offBrief, saved, folded, unreadable,
    ids: new Set([
      ...onBrief, ...names.keys(), ...entries.map((e) => e.workstream), ...messages.map((m) => m.message.workstream),
    ]),
  };
}
