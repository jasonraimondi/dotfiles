// The tickets that live as files in the notebook, in a folder for each tenant. The user and agents can edit these files,
// so one that cannot be read hides only itself.
import { existsSync, linkSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { type Attachment, isAttachment } from './attach.mts';
import { InputError, readRegularFile } from './http.mts';
import { list, object, oneOf, optionalList, optionalText, parse, text } from './schema.mts';
import { writeJson } from './store.mts';
import { attachmentLines, oneLine } from './written.mts';

/** Each state with what Linear calls that kind of state, which `ea/ticket-state.mjs` reads. */
const TYPES = { Todo: 'unstarted', 'In Progress': 'started', Done: 'completed', Canceled: 'canceled' } as const;
type State = keyof typeof TYPES;
export const STATES = Object.keys(TYPES) as State[];

type Content = {
  title: string;
  state: State;
  /** What the user wrote, as he wrote it. */
  words: string;
  /** What an agent wrote for a complete ticket. */
  text: string;
  attachments?: Attachment[];
  /** The desk and the workstream of the idea, so that one idea makes one ticket. */
  from: string;
  history: { at: string; state: State; text: string }[];
};
export type LocalTicket = Content & { number: string; file: string };

export const MAX_TITLE = 255;
const MAX_LINE = 300;
const MAX_FILE_BYTES = 1024 * 1024;
const FILE = /^MAC-([1-9]\d{0,8})\.json$/;
/** Holds the last number, so that the number of a deleted ticket never comes back for another one. */
const LAST = 'last.txt';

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
  })),
});

/** Where the tickets of the tenant with this key are. An artifact folder, because the root of the notebook is closed. */
export function ticketFolder(tenant: string): string {
  const { AI_NOTEBOOK_PATH: notebook } = process.env;
  if (!notebook || !existsSync(notebook)) throw new InputError('it is not known where your notebook is ($AI_NOTEBOOK_PATH)');
  return join(notebook, 'topics', 'ea', 'artifacts', '2026-12-31-0323-tickets', tenant);
}

function filesIn(folder: string): string[] {
  try {
    return readdirSync(folder).filter((name) => name.endsWith('.json'));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }
}

function readTicket(folder: string, name: string): LocalTicket & { raw: object } {
  const file = join(folder, name);
  if (!FILE.test(name)) throw new InputError('the name must be a number, such as MAC-3.json');
  const raw = JSON.parse(readRegularFile(file, MAX_FILE_BYTES).toString('utf8'));
  return { ...parse(content, raw), number: name.replace('.json', ''), file, raw };
}

const isOpen = ({ state }: LocalTicket) => state !== 'Done' && state !== 'Canceled';
const changedAt = ({ history }: LocalTicket) => Math.max(0, ...history.map(({ at }) => Date.parse(at)));
const inWorkThenNewest = (a: LocalTicket, b: LocalTicket) =>
  Number(b.state === 'In Progress') - Number(a.state === 'In Progress') || changedAt(b) - changedAt(a);

/** All tickets of a tenant, the open ones also by themselves, and the files that cannot be read, each with the reason. */
export function readTickets(tenant: string): { all: LocalTicket[]; open: LocalTicket[]; damaged: { name: string; why: string }[] } {
  const folder = ticketFolder(tenant);
  const all: LocalTicket[] = [];
  const damaged: { name: string; why: string }[] = [];
  for (const name of filesIn(folder)) {
    try {
      const { raw, ...ticket } = readTicket(folder, name);
      all.push(ticket);
    } catch (err) {
      damaged.push({ name, why: oneLine((err as Error).message) });
    }
  }
  all.sort(inWorkThenNewest);
  return { all, open: all.filter(isOpen), damaged };
}

function lastNumber(folder: string): number {
  const last = join(folder, LAST);
  const noted = existsSync(last) ? /^\d{1,9}$/.exec(readFileSync(last, 'utf8').trim()) : null;
  return Math.max(Number(noted?.[0] ?? 0), ...filesIn(folder).map((name) => Number(FILE.exec(name)?.[1] ?? 0)));
}

/** Makes the ticket of an idea, or gives the one that it has already. */
export function makeTicket(tenant: string, { title, text, words, attachments, from }: Pick<Content, 'words' | 'attachments' | 'from'> & { title: unknown; text: unknown }): LocalTicket {
  const known = readTickets(tenant).all.find((ticket) => ticket.from === from);
  if (known) return known;
  const ticket = parse(content, { title, state: 'Todo', words, text, attachments, from, history: [{ at: new Date().toISOString(), state: 'Todo' }] });
  const folder = ticketFolder(tenant);
  mkdirSync(folder, { recursive: true });
  const whole = join(folder, `new.${process.pid}.tmp`);
  writeFileSync(whole, `${JSON.stringify(ticket, null, 2)}\n`);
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

/** Notes a new state, a line about the work, or both. What else is in the file stays. */
export function moveTicket(tenant: string, number: string, to: unknown, line: unknown): LocalTicket {
  const next = parse(state, to);
  const note = oneLine(parse(optionalText, line));
  if (note.length > MAX_LINE) throw new InputError(`the line has more than ${MAX_LINE} characters`);
  const folder = ticketFolder(tenant);
  const name = `${number}.json`;
  if (!filesIn(folder).includes(name)) throw new InputError(`there is no ticket ${number}`);
  let known: ReturnType<typeof readTicket>;
  try {
    known = readTicket(folder, name);
  } catch (err) {
    throw new InputError(`${join(folder, name)} cannot be read, so nothing changed. Mend it first: ${(err as Error).message}`);
  }
  const { raw, ...ticket } = known;
  if (next === ticket.state && !note) return ticket;
  const history = [...ticket.history, { at: new Date().toISOString(), state: next, text: note }];
  writeJson(ticket.file, { ...raw, state: next, history });
  return { ...ticket, state: next, history };
}

/** Whether a number is that of a file here, so that Linear is not asked for it after the user changed the setting. */
export function hasTicket(tenant: string, number: string): boolean {
  try {
    return existsSync(join(ticketFolder(tenant), `${number}.json`));
  } catch {
    return false;
  }
}

export const kindOf = ({ state }: LocalTicket) => TYPES[state];

const minute = (at: string) => new Date(at).toLocaleString('sv', { dateStyle: 'short', timeStyle: 'short' });

/** The whole ticket to read. */
export const ticketText = ({ number, title, state, words, text, attachments, history }: LocalTicket) => [
  `${number}: ${title}`, `State: ${state}`,
  ...(text ? ['', text.trim()] : []),
  '', 'In your words:', '', words.trim() || '(none)',
  ...(attachments ? ['', ...attachmentLines(attachments)] : []),
  '', 'History:', ...history.map(({ at, state, text }) => `${minute(at)}  ${state}${text ? `: ${oneLine(text)}` : ''}`), '',
].join('\n');
