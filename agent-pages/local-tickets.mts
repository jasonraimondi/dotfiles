// The tickets that live as files in the notebook, in a folder for each tenant. The user and agents can edit these files,
// so one that cannot be read hides only itself.
import { existsSync, linkSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { type Attachment, isAttachment } from './attach.mts';
import { HttpError, InputError, readRegularFile } from './http.mts';
import { list, object, oneOf, optionalList, optionalText, parse, text } from './schema.mts';
import { writeJson } from './store.mts';
import { attachmentLines, oneLine } from './written.mts';

/** Each state with what Linear calls that kind of state, which `ea/ticket-state.mjs` reads. */
const TYPES = { Todo: 'unstarted', 'In Progress': 'started', Done: 'completed', Canceled: 'canceled' } as const;
type State = keyof typeof TYPES;
export const STATES = Object.keys(TYPES) as State[];

/** Only what the user pressed on the page has `was`, the state before it. */
type Entry = { at: string; state: State; text: string; was?: State };
type Content = {
  title: string;
  state: State;
  /** What the user wrote, as he wrote it, each message under its time. */
  words: string;
  /** What an agent wrote for a complete ticket. */
  text: string;
  attachments?: Attachment[];
  /** The desk and the workstream of the idea, so that one idea makes one ticket. */
  from: string;
  history: Entry[];
};
export type LocalTicket = Content & { number: string; file: string };

export const MAX_TITLE = 255;
const MAX_LINE = 300;
const MAX_FILE_BYTES = 1024 * 1024;
const FILE = /^MAC-([1-9]\d{0,8})\.json$/;
/** Holds the last number, so that the number of a deleted ticket never comes back for another one. */
const LAST = 'last.txt';
/** How Syncthing names the version that it sets aside after a change on two machines. */
const CONFLICT = /^(MAC-[1-9]\d{0,8})\.sync-conflict-.*\.json$/;
/** What a process that ended in the middle of a write left behind. */
const LEFT = /^(new|MAC-\d+\.json)\.\d+\.tmp$/;
const LEFT_MS = 60_000;

const state = oneOf(STATES);
const content: z.ZodType<Content> = object({
  title: text.refine((title) => title.length <= MAX_TITLE, `must have at most ${MAX_TITLE} characters`).transform(oneLine),
  state,
  words: optionalText,
  text: optionalText,
  attachments: optionalList(z.custom<Attachment>(isAttachment, 'must be an attachment')),
  from: optionalText,
  history: list(object({
    at: z.string('must be a time').refine((at) => !Number.isNaN(Date.parse(at)), 'must be a time'),
    state,
    text: optionalText,
    was: state.optional(),
  })),
});

/** Where the tickets of the tenant with this key are. An artifact folder, because the root of the notebook is closed. */
export function ticketFolder(tenant: string): string {
  const { AI_NOTEBOOK_PATH: notebook } = process.env;
  if (!notebook || !existsSync(notebook)) throw new InputError('it is not known where your notebook is ($AI_NOTEBOOK_PATH)');
  return join(notebook, 'topics', 'ea', 'artifacts', '2026-12-31-0323-tickets', tenant);
}

/** Whether the notebook is there, so that this Mac can hold tickets. */
export function hasNotebook(): boolean {
  try {
    return ticketFolder('') !== '';
  } catch {
    return false;
  }
}

function filesIn(folder: string): string[] {
  try {
    return readdirSync(folder).filter((name) => name.endsWith('.json'));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }
}

function readTicket(folder: string, name: string): LocalTicket & { raw: { history: object[] } } {
  const file = join(folder, name);
  if (!FILE.test(name)) throw new InputError('the name must be a number, such as MAC-3.json');
  const raw = JSON.parse(readRegularFile(file, MAX_FILE_BYTES).toString('utf8'));
  return { ...parse(content, raw), number: name.replace('.json', ''), file, raw };
}

export const isOpen = ({ state }: Pick<LocalTicket, 'state'>) => state !== 'Done' && state !== 'Canceled';
const changedAt = ({ history }: LocalTicket) => Math.max(0, ...history.map(({ at }) => Date.parse(at)));
const inWorkThenNewest = (a: LocalTicket, b: LocalTicket) =>
  Number(b.state === 'In Progress') - Number(a.state === 'In Progress') || changedAt(b) - changedAt(a);

type Tickets = {
  all: LocalTicket[];
  open: LocalTicket[];
  /** The files that cannot be read, each with the reason. */
  damaged: { name: string; why: string }[];
  /** The other versions of a ticket that a sync set aside. None of them is a ticket. */
  conflicts: { name: string; number: string }[];
};

export function readTickets(tenant: string): Tickets {
  const folder = ticketFolder(tenant);
  const all: LocalTicket[] = [];
  const damaged: Tickets['damaged'] = [];
  const conflicts: Tickets['conflicts'] = [];
  for (const name of filesIn(folder)) {
    const number = CONFLICT.exec(name)?.[1];
    if (number) {
      conflicts.push({ name, number });
      continue;
    }
    try {
      const { raw, ...ticket } = readTicket(folder, name);
      all.push(ticket);
    } catch (err) {
      damaged.push({ name, why: oneLine((err as Error).message) });
    }
  }
  all.sort(inWorkThenNewest);
  return { all, open: all.filter(isOpen), damaged, conflicts };
}

/** Whether a tenant has any file here, also a closed or a damaged one. */
export function hasTickets(tenant: string): boolean {
  try {
    return filesIn(ticketFolder(tenant)).length > 0;
  } catch {
    return false;
  }
}

function lastNumber(folder: string): number {
  const last = join(folder, LAST);
  const noted = existsSync(last) ? /^\d{1,9}$/.exec(readFileSync(last, 'utf8').trim()) : null;
  return Math.max(Number(noted?.[0] ?? 0), ...filesIn(folder).map((name) => Number(FILE.exec(name)?.[1] ?? 0)));
}

/** Whether a file holds these words, also one that is no ticket. */
function holds(file: string, words: string): boolean {
  try {
    return readRegularFile(file, MAX_FILE_BYTES).includes(words);
  } catch {
    return false;
  }
}

/** The text of a file, never one that would be too large to read again. */
function written(ticket: object): string {
  const whole = `${JSON.stringify(ticket, null, 2)}\n`;
  if (Buffer.byteLength(whole) > MAX_FILE_BYTES) throw new InputError('the ticket would be larger than 1 MB, so nothing was written');
  return whole;
}

function clearLeft(folder: string): void {
  for (const name of readdirSync(folder)) {
    const at = LEFT.test(name) && statSync(join(folder, name), { throwIfNoEntry: false })?.mtimeMs;
    if (at && Date.now() - at > LEFT_MS) rmSync(join(folder, name), { force: true });
  }
}

/** The ticket of an idea, one that is not canceled first. Throws while a file that is no ticket names the idea. */
export function ticketFrom(tenant: string, from: string): LocalTicket | undefined {
  const { all, damaged, conflicts } = readTickets(tenant);
  const mine = all.filter((ticket) => ticket.from === from);
  if (mine.length) return mine.find(({ state }) => state !== 'Canceled') ?? mine[0];
  const folder = ticketFolder(tenant);
  const unclear = [...damaged, ...conflicts].find(({ name }) => holds(join(folder, name), JSON.stringify(from)));
  if (unclear) throw new InputError(`${join(folder, unclear.name)} is no ticket as it is, but it names this idea, so nothing was made. Tell the user, and have it mended first`);
  return undefined;
}

/** Makes the ticket of an idea, or gives the one that it has already. */
export function makeTicket(tenant: string, { title, text, words, attachments, from }: Pick<Content, 'words' | 'attachments' | 'from'> & { title: unknown; text: unknown }): LocalTicket {
  const known = ticketFrom(tenant, from);
  if (known) return known;
  const ticket = parse(content, { title, state: 'Todo', words, text, attachments, from, history: [{ at: new Date().toISOString(), state: 'Todo' }] });
  const json = written(ticket);
  const folder = ticketFolder(tenant);
  mkdirSync(folder, { recursive: true });
  clearLeft(folder);
  const whole = join(folder, `new.${process.pid}.tmp`);
  writeFileSync(whole, json);
  try {
    for (let n = lastNumber(folder) + 1; ; n += 1) {
      const file = join(folder, `MAC-${n}.json`);
      try {
        // A link fails when the name is taken, also by another process, and nobody sees half a file.
        linkSync(whole, file);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'EEXIST') continue;
        throw err;
      }
      writeFileSync(join(folder, LAST), `${n}\n`);
      return { ...ticket, number: `MAC-${n}`, file };
    }
  } finally {
    rmSync(whole, { force: true });
  }
}

function ticketToMove(folder: string, number: string): ReturnType<typeof readTicket> {
  const name = `${number}.json`;
  if (!filesIn(folder).includes(name)) throw new InputError(`there is no ticket ${number}`);
  try {
    return readTicket(folder, name);
  } catch (err) {
    throw new InputError(`${join(folder, name)} cannot be read, so nothing changed. Mend it first: ${(err as Error).message}`);
  }
}

/** Notes a new state, a line about the work, or both. What else is in the file stays. */
function moveTicket(tenant: string, number: string, to: unknown, line: unknown, was?: State): LocalTicket {
  const next = parse(state, to);
  const note = oneLine(parse(optionalText, line));
  if (note.length > MAX_LINE) throw new InputError(`the line has more than ${MAX_LINE} characters`);
  const folder = ticketFolder(tenant);
  const { raw, ...ticket } = ticketToMove(folder, number);
  if (next === ticket.state && !note) return ticket;
  const entry = { at: new Date().toISOString(), state: next, text: note, ...(was && { was }) };
  const changed = { ...raw, state: next, history: [...raw.history, entry] };
  written(changed);
  clearLeft(folder);
  writeJson(ticket.file, changed);
  return { ...ticket, state: next, history: [...ticket.history, entry] };
}

const CLOSED_BY_USER = 'The user closed it on the page';
const REOPENED_BY_USER = 'The user took that back on the page';

/** What the user pressed on the page, unless the ticket got another state since. Lines that an agent added do not count. */
export function pressOn({ history, state }: LocalTicket): Entry | undefined {
  const press = history.findLastIndex(({ was }) => was);
  return history.slice(press).every((entry) => entry.state === state) ? history[press] : undefined;
}

/** What an agent sends in place of a state to add only a line, because the state that it knows can be an old one. */
export const SAME = 'same';

/** What an agent sets. A closing of the user stands until he asks for another state, because the agent can have no news of it yet. */
export function moveAsAgent(tenant: string, number: string, { state: to, line, isAsked }: { state: unknown; line: unknown; isAsked: boolean }): LocalTicket {
  const { raw, ...known } = ticketToMove(ticketFolder(tenant), number);
  const next = to === SAME ? known.state : parse(state, to);
  if (!isAsked && next !== known.state && !isOpen(known) && pressOn(known)) {
    throw new HttpError(409, `the user closed ${number} as ${known.state} on the page, so nothing was changed. Start nothing more for it, and ask him on the brief what to do with work that is left. A line for its history goes in with "${SAME}" as the state. Only when his own words since then ask for ${next}, add --he-asked`);
  }
  return moveTicket(tenant, number, next, line);
}

type Press = { number: unknown; state: unknown; was: unknown; closedAt?: unknown };

/** The press that takes back the closing of the user, while that stands. */
export function undoOf(ticket: LocalTicket): Press | undefined {
  const press = pressOn(ticket);
  return press && !isOpen(ticket) ? { number: ticket.number, state: press.was, was: ticket.state, closedAt: press.at } : undefined;
}

/**
 * Closes a ticket that has the state `was`, or with `closedAt` takes that closing back. A second press changes nothing,
 * because the first reply can be lost. That is also so for one that closes the ticket in another way, so the state of the
 * ticket can differ from the one that was sent.
 */
export function moveOnPage(tenant: string, { number: sent, state: to, was: seen, closedAt }: Press): LocalTicket {
  const [number, next, was] = [String(sent), parse(state, to), parse(state, seen)];
  const isUndo = closedAt !== undefined;
  if (isOpen({ state: next }) !== isUndo || isOpen({ state: was }) === isUndo) throw new InputError('the page can only close an open ticket, or take that back');
  const { raw, ...known } = ticketToMove(ticketFolder(tenant), number);
  const press = pressOn(known);
  const isDone = press && isOpen(known) === isUndo && (!isUndo || known.state === next);
  if (!isDone && (known.state !== was || (isUndo && press?.at !== closedAt))) {
    throw new HttpError(409, `${number} changed in between and is ${known.state} now, so nothing was changed here`);
  }
  return isDone ? known : moveTicket(tenant, number, next, isUndo ? REOPENED_BY_USER : CLOSED_BY_USER, was);
}

/** Whether a number is or was that of a file here. `ifUnknown` is the answer for a number of this form while the folder cannot be read. */
export function hasTicket(tenant: string, number: string, ifUnknown = false): boolean {
  const n = Number(FILE.exec(`${number}.json`)?.[1] ?? 0);
  try {
    return n > 0 && n <= lastNumber(ticketFolder(tenant));
  } catch {
    return n > 0 && ifUnknown;
  }
}

export const kindOf = ({ state }: LocalTicket) => TYPES[state];

export const minute = (at: string) => new Date(at).toLocaleString('sv', { dateStyle: 'short', timeStyle: 'short' });

/** The whole ticket to read. */
export const ticketText = ({ number, title, state, words, text, attachments, history }: LocalTicket) => [
  `${number}: ${title}`, `State: ${state}`,
  ...(text ? ['', text.trim()] : []),
  '', 'In your words:', '', words.trim() || '(none)',
  ...(attachments ? ['', ...attachmentLines(attachments)] : []),
  '', 'History:', ...history.map(({ at, state, text }) => `${minute(at)}  ${state}${text ? `: ${oneLine(text)}` : ''}`), '',
].join('\n');
