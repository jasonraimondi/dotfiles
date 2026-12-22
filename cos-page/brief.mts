import { statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import type { Context } from '../grill-page/server.mts';

export const STATUSES = ['waiting-on-you', 'in-progress', 'blocked', 'on-track', 'done'] as const;
export const LEVELS = ['high', 'medium', 'low'] as const;
export const RESPONSES = ['Do it', 'Leave it', 'Talk it through'];
export const DONE = 'Done';
export const MAX_SHOWN_LINES = 400;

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
export type Action = { id: string; text: string; detail: string; command: string };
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

export class BriefError extends Error {}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function record(value: unknown, at: string): Record<string, unknown> {
  if (!isRecord(value)) throw new BriefError(`${at} must be an object`);
  return value;
}

function text(from: Record<string, unknown>, key: string, at: string): string {
  const value = from[key];
  if (typeof value !== 'string' || value.trim() === '') {
    throw new BriefError(`${at}${key} must be a non-empty string`);
  }
  return value;
}

function optionalText(from: Record<string, unknown>, key: string, at: string): string {
  return from[key] === undefined ? '' : text(from, key, at);
}

function optionalFlag(from: Record<string, unknown>, key: string, at: string): boolean {
  const value = from[key];
  if (value !== undefined && typeof value !== 'boolean') {
    throw new BriefError(`${at}${key} must be true or false`);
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
  if (!value) throw new BriefError(`${at}${key} must be one of ${allowed.join(', ')}`);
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
  if (!Array.isArray(value)) throw new BriefError(`${at}${key} must be an array`);
  return value.map((entry, i) => parse(entry, `${at}${key}[${i}]`));
}

function line(value: unknown, at: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new BriefError(`${at} must be a non-empty string`);
  }
  return value;
}

function parseId(from: Record<string, unknown>, at: string): string {
  const id = text(from, 'id', at);
  if (!/^[\w.-]+$/.test(id)) {
    throw new BriefError(`${at}id "${id}" may hold only letters, digits, ".", "_" and "-"`);
  }
  return id;
}

function refuseDuplicates(ids: string[], at: string): void {
  const dupe = ids.find((id, i) => ids.indexOf(id) !== i);
  if (dupe) throw new BriefError(`${at}id "${dupe}" appears twice`);
}

const SPAN = /^\d+(-\d+)?$/;

export function span(spec: string): [number, number] {
  const [from, to = from] = spec.split('-').map(Number);
  return [from, to];
}

function parseContext(value: unknown, at: string): Context {
  const c = record(value, at);
  if (typeof c.path === 'string') {
    if (!isAbsolute(c.path)) throw new BriefError(`${at}.path must be absolute`);
    const { lines, highlight } = c;
    if (lines !== undefined) {
      if (typeof lines !== 'string' || !SPAN.test(lines)) {
        throw new BriefError(`${at}.lines must look like "40" or "40-48"`);
      }
      const [from, to] = span(lines);
      if (from < 1 || to < from || to - from >= MAX_SHOWN_LINES) {
        throw new BriefError(
          `${at}.lines must be an ascending range of at most ${MAX_SHOWN_LINES} lines`,
        );
      }
    }
    if (
      highlight !== undefined &&
      (typeof highlight !== 'string' || !highlight.split(',').every((s) => SPAN.test(s)))
    ) {
      throw new BriefError(`${at}.highlight must look like "42" or "42,44-45"`);
    }
    return { path: c.path, lines, highlight };
  }
  if (typeof c.label === 'string' && typeof c.code === 'string') {
    return { label: c.label, code: c.code };
  }
  throw new BriefError(`${at} needs either an absolute "path" or both "label" and "code"`);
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
    throw new BriefError(`${where}options needs 2 to 4 options, not ${options.length}`);
  }
  if (new Set(options.map((o) => o.label)).size !== options.length) {
    throw new BriefError(`${where}options have duplicate labels`);
  }
  const recommended = options.filter((o) => o.recommended).length;
  if (recommended !== 1) {
    throw new BriefError(`${where}options need exactly one recommended option, not ${recommended}`);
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
  };
}

function parseSource(value: unknown, at: string): Source {
  const s = record(value, at);
  const label = text(s, 'label', `${at}.`);
  if ((s.path === undefined) === (s.url === undefined)) {
    throw new BriefError(`${at} needs either "path" or "url"`);
  }
  if (s.url !== undefined) {
    const url = text(s, 'url', `${at}.`);
    if (!/^https?:\/\//i.test(url)) throw new BriefError(`${at}.url must start with http(s)://`);
    return { label, url };
  }
  const path = text(s, 'path', `${at}.`);
  if (!isAbsolute(path)) throw new BriefError(`${at}.path must be absolute`);
  if (!statSync(path, { throwIfNoEntry: false })?.isFile()) {
    throw new BriefError(`${at}.path: no file ${path}`);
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
  if (Number.isNaN(Date.parse(asOf))) throw new BriefError('asOf must be an ISO date and time');
  const workstreams = list(b, 'workstreams', '', parseWorkstream);
  if (workstreams.length === 0) throw new BriefError('workstreams needs at least one workstream');
  refuseDuplicates(workstreams.map((w) => w.id), 'workstreams: ');
  return { title: text(b, 'title', ''), asOf, summary: text(b, 'summary', ''), workstreams };
}
