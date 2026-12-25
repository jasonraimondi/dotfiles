import { statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { type Context, parseContext } from '../excerpt.mts';
import { InputError, isRecord } from '../http.mts';

export const STATUSES = ['waiting-on-you', 'in-progress', 'blocked', 'on-track', 'done'] as const;
export const TASK_STATES = ['todo', 'doing', 'done', 'dropped'] as const;
export const LEVELS = ['high', 'medium', 'low'] as const;
export const RESPONSES = ['Do it', 'Leave it', 'Talk it through'];
export const DONE = 'Done';

type Option = { label: string; description: string; recommended: boolean };
export type Question = {
  id: string;
  header: string;
  question: string;
  context: Context[];
  options: Option[];
  multiSelect: boolean;
  escalated: boolean;
};
export type Concern = {
  id: string;
  level: typeof LEVELS[number];
  title: string;
  detail: string;
  proposal: string;
};
export type Action = {
  id: string;
  text: string;
  detail: string;
  command: string;
  /** Left out when there is none, so an action stored before messages existed still compares equal. */
  message?: string;
};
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
export type Source = { label: string; path: string } | { label: string; url: string };
export type Workstream = {
  id: string;
  name: string;
  status: typeof STATUSES[number];
  headline: string;
  nextStep: { goal: string; doneWhen: string; freeze: string } | null;
  tasks: Task[];
  progress: { done: string[]; inFlight: string[]; waitingOnOthers: Waiting[] };
  actions: Action[];
  concerns: Concern[];
  questions: Question[];
  sessions: AgentSession[];
  sources: Source[];
};
export type Brief = { title: string; asOf: string; summary: string; workstreams: Workstream[] };

/** Something in a workstream the user can answer by picking from `choices` or writing a note. */
export type Item =
  | { kind: 'question'; item: Question; choices: string[]; many: boolean }
  | { kind: 'concern'; item: Concern; choices: string[]; many: false }
  | { kind: 'action'; item: Action; choices: string[]; many: false };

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

function record(value: unknown, at: string): Record<string, unknown> {
  if (!isRecord(value)) throw new InputError(`${at} must be an object`);
  return value;
}

function text(from: Record<string, unknown>, key: string, at: string): string {
  const value = from[key];
  if (typeof value !== 'string' || value.trim() === '') {
    throw new InputError(`${at}${key} must be a non-empty string`);
  }
  return value;
}

function optionalText(from: Record<string, unknown>, key: string, at: string): string {
  return from[key] === undefined ? '' : text(from, key, at);
}

function optionalFlag(from: Record<string, unknown>, key: string, at: string): boolean {
  const value = from[key];
  if (value !== undefined && typeof value !== 'boolean') {
    throw new InputError(`${at}${key} must be true or false`);
  }
  return value === true;
}

function oneOf<T extends string>(
  from: Record<string, unknown>,
  key: string,
  allowed: readonly T[],
  at: string,
): T {
  const value = allowed.find((a) => a === from[key]);
  if (!value) throw new InputError(`${at}${key} must be one of ${allowed.join(', ')}`);
  return value;
}

function list<T>(
  from: Record<string, unknown>,
  key: string,
  at: string,
  parse: (entry: unknown, at: string) => T,
): T[] {
  const value = from[key];
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new InputError(`${at}${key} must be an array`);
  return value.map((entry, i) => parse(entry, `${at}${key}[${i}]`));
}

function line(value: unknown, at: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new InputError(`${at} must be a non-empty string`);
  }
  return value;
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

function parseQuestion(value: unknown, at: string): Question {
  const q = record(value, at);
  const id = parseId(q, `${at}.`);
  const where = `${at} ("${id}").`;
  const options = list(q, 'options', where, (entry, optionAt): Option => {
    const o = record(entry, optionAt);
    return {
      label: text(o, 'label', `${optionAt}.`),
      description: optionalText(o, 'description', `${optionAt}.`),
      recommended: optionalFlag(o, 'recommended', `${optionAt}.`),
    };
  });
  if (options.length < 2 || options.length > 4) {
    throw new InputError(`${where}options needs 2 to 4 options, not ${options.length}`);
  }
  if (new Set(options.map((o) => o.label)).size !== options.length) {
    throw new InputError(`${where}options have duplicate labels`);
  }
  const recommended = options.filter((o) => o.recommended).length;
  if (recommended !== 1) {
    throw new InputError(`${where}options need exactly one recommended option, not ${recommended}`);
  }
  return {
    id,
    header: optionalText(q, 'header', where),
    question: text(q, 'question', where),
    context: list(q, 'context', where, parseContext),
    options,
    multiSelect: optionalFlag(q, 'multiSelect', where),
    escalated: optionalFlag(q, 'escalated', where),
  };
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
  };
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
    url: t.url === undefined ? '' : webUrl(t, where),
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
  const path = text(s, 'path', `${at}.`);
  if (!isAbsolute(path)) throw new InputError(`${at}.path must be absolute`);
  if (!statSync(path, { throwIfNoEntry: false })?.isFile()) {
    throw new InputError(`${at}.path: no file ${path}`);
  }
  return { label, path };
}

function parseWorkstream(value: unknown, position: string): Workstream {
  const w = record(value, position);
  const id = parseId(w, `${position}.`);
  const at = `workstream "${id}": `;
  const next = w.nextStep === undefined ? null : record(w.nextStep, `${at}nextStep`);
  const progress = w.progress === undefined ? {} : record(w.progress, `${at}progress`);
  const ws: Workstream = {
    id,
    name: text(w, 'name', at),
    status: oneOf(w, 'status', STATUSES, at),
    headline: text(w, 'headline', at),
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
    questions: list(w, 'questions', at, parseQuestion),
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
  };
  refuseDuplicates(itemsOf(ws).map((i) => i.item.id), at);
  return ws;
}

export function parseBrief(input: unknown): Brief {
  const b = record(input, 'a brief');
  const asOf = text(b, 'asOf', '');
  if (Number.isNaN(Date.parse(asOf))) throw new InputError('asOf must be an ISO date and time');
  const workstreams = list(b, 'workstreams', '', parseWorkstream);
  if (workstreams.length === 0) throw new InputError('workstreams needs at least one workstream');
  refuseDuplicates(workstreams.map((w) => w.id), 'workstreams: ');
  checkTasks(workstreams);
  return { title: text(b, 'title', ''), asOf, summary: text(b, 'summary', ''), workstreams };
}
