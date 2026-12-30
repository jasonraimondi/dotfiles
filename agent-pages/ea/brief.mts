import { statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { line, list, oneOf, optionalFlag, optionalText, record, text } from '../fields.mts';
import type { Context } from '../excerpt.mts';
import { InputError } from '../http.mts';
import { isTicketNumber } from '../linear.mts';
import { hasHidden } from '../message.mjs';
import { isPicture, parsePicture, type Picture } from '../pictures.mts';
import { parseQuestion, type Question } from '../question.mts';

export const STATUSES = ['waiting-on-you', 'in-progress', 'blocked', 'on-track', 'done'] as const;
export const TASK_STATES = ['todo', 'doing', 'done', 'dropped'] as const;
export const LEVELS = ['high', 'medium', 'low'] as const;
export const RESPONSES = ['Agree', 'Leave it', 'Talk it through'];
export const DONE = 'Done';
export const VETO = 'Veto';

export type Concern = {
  id: string;
  level: typeof LEVELS[number];
  title: string;
  detail: string;
  proposal: string;
  /** Left out when there are none, as in every item and workstream stored before pictures existed. */
  images?: Picture[];
};
export type Action = {
  id: string;
  text: string;
  detail: string;
  command: string;
  /** Left out when there is none, so an action stored before messages existed still compares equal. */
  message?: string;
  images?: Picture[];
};
/** A decision made without the user, shown so they can veto it. */
type Settled = { id: string; decision: string; reason: string };
export type Task = {
  id: string;
  text: string;
  state: typeof TASK_STATES[number];
  /** Ids of tasks in any workstream. */
  needs: string[];
  /** A wait that is not a task, such as a person or a check. */
  waitsOn: string;
  url: string;
};
type Waiting = { who: string; text: string; asked: boolean };
type AgentSession = {
  terminal: string;
  name: string;
  agent: string;
  worktree: string;
  state: string;
  closeWhen: string;
};
/** An update of a Linear ticket that waits for the approval of the user: the comment, and the state before and after it. */
type Draft = { ticket: string; comment: string; from: string; to: string };
/** What he approved: the comment word for word, and the new state only when he picked that too. */
export type Approval = Omit<Draft, 'to'> & { to?: string };
export type BriefQuestion = Question & { draft?: Draft };
export type Source = { label: string; path: string } | { label: string; url: string };
export type Workstream = {
  id: string;
  name: string;
  status: typeof STATUSES[number];
  headline: string;
  images?: Picture[];
  nextStep: { goal: string; doneWhen: string; freeze: string } | null;
  tasks: Task[];
  progress: { done: string[]; inFlight: string[]; waitingOnOthers: Waiting[] };
  actions: Action[];
  concerns: Concern[];
  questions: BriefQuestion[];
  /** Left out when there are none, as in a workstream stored before a brief could list them. */
  settled?: Settled[];
  sessions: AgentSession[];
  sources: Source[];
  /** The numbers of its Linear tickets. Left out when there are none. */
  tickets?: string[];
  /** The document for the next agent. Left out when there is none, as in a workstream stored before there were any. */
  handoff?: string;
};
export type Brief = { title: string; asOf: string; summary: string; workstreams: Workstream[] };

/** Something in a workstream the user can answer by picking from `choices` or writing a note. */
export type Item =
  | { kind: 'question'; item: BriefQuestion; choices: string[]; many: boolean }
  | { kind: 'concern'; item: Concern; choices: string[]; many: false }
  | { kind: 'action'; item: Action; choices: string[]; many: false };

/** A veto is an answer the user can give, but a decision asks for none, so it is no item. */
export type Decision = { kind: 'decision'; item: Settled; choices: string[]; many: false };

export const decisionsOf = (ws: Workstream): Decision[] =>
  (ws.settled ?? []).map((item) => ({ kind: 'decision', item, choices: [VETO], many: false }));

export function itemsOf(ws: Workstream): Item[] {
  return [
    ...ws.actions.map((item): Item => ({ kind: 'action', item, choices: [DONE], many: false })),
    ...ws.questions.map((item): Item => ({
      kind: 'question',
      item,
      choices: item.options.map((o) => o.label),
      many: item.multiSelect,
    })),
    ...ws.concerns.map((item): Item => ({ kind: 'concern', item, choices: RESPONSES, many: false })),
  ];
}

/** The key of an answer to a decision. An id holds no "/", so no item has it, whatever its id. */
export const settledKey = (ws: { id: string }, decision: { id: string }) => `${ws.id}/settled/${decision.id}`;

/** What the page shows with the words of a workstream or of one of its items. */
export const figuresOf = (shown: Workstream | Item['item']): Context[] =>
  'context' in shown ? shown.context : shown.images ?? [];

export const picturesOf = (brief: Brief): Picture[] =>
  brief.workstreams.flatMap((ws) => [ws, ...itemsOf(ws).map((i) => i.item)].flatMap(figuresOf).filter(isPicture));

/** Finds the texts of the tasks a task still comes after. A dropped task holds nothing up. */
export function unfinishedNeeds(brief: Brief): (task: Task) => string[] {
  const unfinished = new Map(
    brief.workstreams.flatMap((ws) => ws.tasks)
      .filter((t) => t.state === 'todo' || t.state === 'doing')
      .map((t) => [t.id, t.text]),
  );
  return (task) => task.needs.flatMap((id) => unfinished.get(id) ?? []);
}

/**
 * A warning for each wait on the user that no item asks him about. A workstream with a session gets
 * none, because a grill of that session may ask him, and a brief does not repeat its questions.
 */
export function unaskedWaits(brief: Brief): string[] {
  const needsOf = unfinishedNeeds(brief);
  return brief.workstreams.flatMap((ws) => {
    if (itemsOf(ws).length || ws.sessions.length) return [];
    const waits = ws.tasks.filter((t) =>
      (t.state === 'todo' || t.state === 'doing') && /^your?\b/i.test(t.waitsOn) && !needsOf(t).length
    );
    const warn = (wait: string, otherwise: string) =>
      `workstream "${ws.id}": ${wait}, but the workstream has nothing for the user to answer. Add a question, an action or a concern, or ${otherwise}.`;
    if (!waits.length && ws.status === 'waiting-on-you') {
      return [warn('the status is waiting-on-you', 'change the status')];
    }
    return waits.map((t) => warn(`task "${t.id}" waits on ${t.waitsOn}`, 'remove waitsOn if the wait is over'));
  });
}

function parseId(from: Record<string, unknown>, at: string): string {
  const id = text(from, 'id', at);
  if (!/^[\w.-]+$/.test(id)) {
    throw new InputError(`${at}id "${id}" may hold only letters, digits, ".", "_" and "-"`);
  }
  return id;
}

function refuseDuplicates(ids: string[], at: string): void {
  const dupe = ids.find((id, i) => ids.indexOf(id) !== i);
  if (dupe) throw new InputError(`${at}id "${dupe}" appears twice`);
}

/** The longest text that the user can edit. Together with a note it fits in the 64 KiB that a browser sends when a page closes. */
export const MAX_EDIT_LENGTH = 20_000;
const MAX_STATE = 60;

const POST_ONLY = 'Post only';
const andSet = ({ to }: Draft) => `Post and set to ${to}`;

/** Only the server words the options, so that no agent can say something else about what a pick approves. */
const optionsFor = (draft: Draft) => [
  { label: andSet(draft), description: 'Posts exactly this text and changes the state.', recommended: true },
  { label: POST_ONLY, description: 'Posts exactly this text. The state stays as it is.' },
  { label: "Don't post", description: 'Nothing reaches Linear.' },
];

/** What the picks on a question approve, with the edited text of the user when there is one. */
export function approvalOf({ draft }: BriefQuestion, picked: string[], edit?: string): Approval | undefined {
  if (!draft) return undefined;
  const isSet = picked.includes(andSet(draft));
  if (!isSet && !picked.includes(POST_ONLY)) return undefined;
  const { ticket, comment, from, to } = draft;
  // The `linear` command cuts the end off too, so he approves what arrives.
  return { ticket, comment: (edit ?? comment).trimEnd(), from, ...(isSet && { to }) };
}

function parseState(from: Record<string, unknown>, key: string, at: string): string {
  const state = text(from, key, at).trim();
  if (state.length > MAX_STATE || /[\n\t]| {2}/.test(state) || hasHidden(state)) {
    throw new InputError(`${at}${key} must be the name of a state in Linear, such as In Progress`);
  }
  return state;
}

function parseDraft(value: unknown, at: string): Draft {
  const d = record(value, at);
  const where = `${at}.`;
  if (!isTicketNumber(d.ticket)) throw new InputError(`${where}ticket must be the number of a Linear ticket, such as SHOP-131`);
  const comment = text(d, 'comment', where).replace(/\r\n?/g, '\n').trimEnd();
  if (comment.length > MAX_EDIT_LENGTH) throw new InputError(`${where}comment is over ${MAX_EDIT_LENGTH.toLocaleString('en')} characters`);
  if (hasHidden(comment)) {
    throw new InputError(`${where}comment has characters that do not show or a space that is no ordinary one, so the user could not approve them`);
  }
  const [from, to] = [parseState(d, 'from', where), parseState(d, 'to', where)];
  if (from === to) throw new InputError(`${where}to must be another state than from`);
  return { ticket: d.ticket, comment, from, to };
}

/** A desk keeps an answer under "workstream/item", so the id must not hold a "/", which a grill allows. */
function parseBriefQuestion(value: unknown, at: string): BriefQuestion {
  const q = record(value, at);
  const id = parseId(q, `${at}.`);
  if (q.images !== undefined) {
    throw new InputError(`${at} ("${id}").images is not a field of a question: put its pictures in context`);
  }
  if (q.draft === undefined) return parseQuestion(value, at);
  const where = `${at} ("${id}").`;
  if (q.options !== undefined) throw new InputError(`${where}options is not a field of a question with a draft: the server writes the options`);
  if (q.multiSelect !== undefined) throw new InputError(`${where}multiSelect is not a field of a question with a draft`);
  const draft = parseDraft(q.draft, `${where}draft`);
  return { ...parseQuestion({ ...q, options: optionsFor(draft), escalated: true }, at), draft };
}

function parseImages(from: Record<string, unknown>, at: string): { images?: Picture[] } {
  if (from.context !== undefined) {
    throw new InputError(`${at}context is only a field of a question: put pictures in images here`);
  }
  const images = list(from, 'images', at, parsePicture);
  return images.length ? { images } : {};
}

function parseConcern(value: unknown, at: string): Concern {
  const c = record(value, at);
  const id = parseId(c, `${at}.`);
  const where = `${at} ("${id}").`;
  return {
    id,
    level: oneOf(c, 'level', LEVELS, where),
    title: text(c, 'title', where),
    detail: optionalText(c, 'detail', where),
    proposal: text(c, 'proposal', where),
    ...parseImages(c, where),
  };
}

function parseAction(value: unknown, at: string): Action {
  const a = record(value, at);
  const id = parseId(a, `${at}.`);
  const where = `${at} ("${id}").`;
  return {
    id,
    text: text(a, 'text', where),
    detail: optionalText(a, 'detail', where),
    command: optionalText(a, 'command', where),
    ...(a.message === undefined ? {} : { message: text(a, 'message', where) }),
    ...parseImages(a, where),
  };
}

function parseSettled(value: unknown, at: string): Settled {
  const s = record(value, at);
  const id = parseId(s, `${at}.`);
  const where = `${at} ("${id}").`;
  return { id, decision: text(s, 'decision', where), reason: optionalText(s, 'reason', where) };
}

function parseTask(value: unknown, at: string): Task {
  const t = record(value, at);
  const id = parseId(t, `${at}.`);
  const where = `${at} ("${id}").`;
  return {
    id,
    text: text(t, 'text', where),
    state: oneOf(t, 'state', TASK_STATES, where),
    needs: list(t, 'needs', where, line),
    waitsOn: optionalText(t, 'waitsOn', where),
    url: optionalText(t, 'url', where) && webUrl(t, where),
  };
}

/** Refuses an order of tasks that cannot be followed. Ids and needs cross workstreams. */
function checkTasks(workstreams: Workstream[]): void {
  const tasks = new Map<string, { ws: string; at: string; needs: string[] }>();
  for (const ws of workstreams) {
    for (const [i, { id, needs }] of ws.tasks.entries()) {
      const at = `workstream "${ws.id}": tasks[${i}] ("${id}").`;
      const first = tasks.get(id);
      if (first) throw new InputError(`${at}id is already used in workstream "${first.ws}"`);
      tasks.set(id, { ws: ws.id, at, needs });
    }
  }
  const checked = new Set<string>();
  const follow = (id: string, path: string[]): void => {
    if (checked.has(id)) return;
    const { at, needs } = tasks.get(id)!;
    if (path.includes(id)) {
      const loop = [...path.slice(path.indexOf(id)), id].join(' needs ');
      throw new InputError(`${at}needs: a loop, ${loop}`);
    }
    for (const need of needs) {
      if (!tasks.has(need)) throw new InputError(`${at}needs: no task "${need}"`);
      follow(need, [...path, id]);
    }
    checked.add(id);
  };
  for (const id of tasks.keys()) follow(id, []);
}

function webUrl(from: Record<string, unknown>, at: string): string {
  const url = text(from, 'url', at);
  if (!/^https?:\/\//i.test(url)) throw new InputError(`${at}url must start with http(s)://`);
  return url;
}

function parseSource(value: unknown, at: string): Source {
  const s = record(value, at);
  const label = text(s, 'label', `${at}.`);
  if ((s.path === undefined) === (s.url === undefined)) {
    throw new InputError(`${at} needs either "path" or "url"`);
  }
  if (s.url !== undefined) return { label, url: webUrl(s, `${at}.`) };
  return { label, path: filePath(s, 'path', `${at}.`) };
}

function filePath(from: Record<string, unknown>, key: string, at: string): string {
  const path = text(from, key, at);
  if (!isAbsolute(path)) throw new InputError(`${at}${key} must be absolute`);
  if (!statSync(path, { throwIfNoEntry: false })?.isFile()) throw new InputError(`${at}${key}: no file ${path}`);
  return path;
}

function parseTicket(value: unknown, at: string): string {
  if (!isTicketNumber(value)) throw new InputError(`${at} must be the number of a Linear ticket, such as SHOP-131`);
  return value;
}

function parseHandoff(w: Record<string, unknown>, at: string): { handoff?: string } {
  if (w.handoff === undefined) return {};
  if (w.status !== 'done') throw new InputError(`${at}handoff is only for a workstream with the status done`);
  return { handoff: filePath(w, 'handoff', at) };
}

function parseWorkstream(value: unknown, position: string): Workstream {
  const w = record(value, position);
  const id = parseId(w, `${position}.`);
  const at = `workstream "${id}": `;
  const next = w.nextStep == null ? null : record(w.nextStep, `${at}nextStep`);
  const settled = list(w, 'settled', at, parseSettled);
  const tickets = list(w, 'tickets', at, parseTicket);
  const progress = w.progress === undefined ? {} : record(w.progress, `${at}progress`);
  const ws: Workstream = {
    id,
    name: text(w, 'name', at),
    status: oneOf(w, 'status', STATUSES, at),
    headline: text(w, 'headline', at),
    ...parseImages(w, at),
    nextStep: next && {
      goal: text(next, 'goal', `${at}nextStep.`),
      doneWhen: text(next, 'doneWhen', `${at}nextStep.`),
      freeze: optionalText(next, 'freeze', `${at}nextStep.`),
    },
    tasks: list(w, 'tasks', at, parseTask),
    progress: {
      done: list(progress, 'done', `${at}progress.`, line),
      inFlight: list(progress, 'inFlight', `${at}progress.`, line),
      waitingOnOthers: list(progress, 'waitingOnOthers', `${at}progress.`, (entry, where) => {
        const o = record(entry, where);
        return {
          who: text(o, 'who', `${where}.`),
          text: text(o, 'text', `${where}.`),
          asked: optionalFlag(o, 'asked', `${where}.`),
        };
      }),
    },
    actions: list(w, 'actions', at, parseAction),
    concerns: list(w, 'concerns', at, parseConcern),
    questions: list(w, 'questions', at, parseBriefQuestion),
    ...(settled.length ? { settled } : {}),
    sessions: list(w, 'sessions', at, (entry, where) => {
      const s = record(entry, where);
      return {
        terminal: text(s, 'terminal', `${where}.`),
        name: text(s, 'name', `${where}.`),
        agent: optionalText(s, 'agent', `${where}.`),
        worktree: optionalText(s, 'worktree', `${where}.`),
        state: optionalText(s, 'state', `${where}.`),
        closeWhen: optionalText(s, 'closeWhen', `${where}.`),
      };
    }),
    sources: list(w, 'sources', at, parseSource),
    ...(tickets.length ? { tickets } : {}),
    ...parseHandoff(w, at),
  };
  refuseDuplicates(itemsOf(ws).map((i) => i.item.id), at);
  refuseDuplicates(settled.map((s) => s.id), `${at}settled: `);
  return ws;
}

function localIsoNow(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const offset = -now.getTimezoneOffset();
  const sign = offset >= 0 ? '+' : '-';
  const abs = Math.abs(offset);
  const tz = offset === 0 ? 'Z' : `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}${tz}`;
}

export function parseBrief(input: unknown): Brief {
  const b = record(input, 'a brief');
  const rawAsOf = optionalText(b, 'asOf', '');
  const asOf = rawAsOf || localIsoNow();
  if (Number.isNaN(Date.parse(asOf))) throw new InputError('asOf must be an ISO date and time');
  const workstreams = list(b, 'workstreams', '', parseWorkstream);
  if (workstreams.length === 0) throw new InputError('workstreams needs at least one workstream');
  refuseDuplicates(workstreams.map((w) => w.id), 'workstreams: ');
  checkTasks(workstreams);
  return { title: text(b, 'title', ''), asOf, summary: text(b, 'summary', ''), workstreams };
}
