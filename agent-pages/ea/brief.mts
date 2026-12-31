import { statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { z } from 'zod';
import { draftText } from '../answer.mjs';
import { type Context, wrongExcerpts } from '../excerpt.mts';
import { InputError, isRecord } from '../http.mts';
import { isTicketNumber } from '../linear.mts';
import { hasHidden } from '../message.mjs';
import { finalTicket, ME, NOBODY, peopleOf, readTicket } from '../new-ticket.mjs';
import { isPicture, type Picture, picture } from '../pictures.mts';
import { type Question, strict } from '../question.mts';
import { absent, checked, ignoredFields, list, object, oneOf, optionalFlag, optionalList, optionalText, parse, picked, text, warningLines } from '../schema.mts';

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
type Update = { ticket: string; comment: string; from: string; to: string };
type Team = { key: string; name: string; states: string[]; people?: string[] };
type TicketFields = { title: string; team: string; state: string; person: string; text: string };
/** A new Linear ticket that waits for his approval, with the teams, states and people that he can change it to. */
type NewTicket = TicketFields & { teams: Team[] };
type Draft = Update | NewTicket;
/** What he approved: a comment word for word, with the new state only when he picked that too, or all of a new ticket. */
export type Approval = (Omit<Update, 'to'> & { to?: string }) | TicketFields;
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
  /** The numbers of its tickets. Left out when there are none. */
  tickets?: string[];
  /** Says that the card only names its tickets and is no work on them. Left out when it is. */
  isTicketCard?: true;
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

/** A warning for each finished card with a ticket that nobody began, which `states` tells for the tickets on this Mac. */
export const unbegunTickets = (brief: Brief, states: Map<string, string>): string[] =>
  brief.workstreams.filter(({ status, isTicketCard }) => status === 'done' && !isTicketCard).flatMap(({ id, tickets = [] }) =>
    tickets.filter((number) => states.get(number) === 'Todo').map((number) =>
      `workstream "${id}" is done, but nobody began ${number}. If the card only names the ticket, push it with "isTicketCard": true, or he cannot start the ticket. If the work is finished, move the ticket.`));

type Sent = Record<string, unknown>;

/** The entries of a list as they were sent, each in its place. */
const sentIn = (from: Sent, key: string): Sent[] =>
  Array.isArray(from[key]) ? from[key].map((entry) => isRecord(entry) ? entry : {}) : [];

const isFilled = (value: unknown): value is string => text.safeParse(value).success;

const usedTwice = (entries: Sent[], path: string[]) => {
  const ids = entries.map((entry) => entry.id).filter(isFilled);
  return [...new Set(ids.filter((id, i) => ids.indexOf(id) !== i))]
    .map((id) => ({ path, message: `${path.length ? ': ' : ''}id "${id}" appears twice` }));
};

/** A desk keeps an answer under "workstream/item", so the id must not hold a "/", which a grill allows. */
const id = text.refine((value) => /^[\w.-]+$/.test(value), {
  error: ({ input }) => `"${input}" may hold only letters, digits, ".", "_" and "-"`,
});

/** The longest text that the user can edit. Together with a note it fits in the 64 KiB that a browser sends when a page closes. */
export const MAX_EDIT_LENGTH = 20_000;
const MAX_STATE = 60;
const MAX_TITLE = 255;

const POST_ONLY = 'Post only';
const CREATE = 'Create the ticket';
const andSet = ({ to }: Update) => `Post and set to ${to}`;

/** Only the server words the options, so that no agent can say something else about what a pick approves. */
const optionsFor = (draft: Draft) => 'title' in draft ? [
  { label: CREATE, description: 'Creates exactly this ticket in Linear.', recommended: true },
  { label: "Don't create", description: 'Nothing reaches Linear. The idea stays under Saved for later.', recommended: false },
] : [
  { label: andSet(draft), description: 'Posts exactly this text and changes the state.', recommended: true },
  { label: POST_ONLY, description: 'Posts exactly this text. The state stays as it is.', recommended: false },
  { label: "Don't post", description: 'Nothing reaches Linear.', recommended: false },
];

/** What the picks on a question approve, with the edited text of the user when there is one. */
export function approvalOf({ draft }: BriefQuestion, picked: string[], edit?: string): Approval | undefined {
  if (!draft) return undefined;
  if ('title' in draft) {
    const ticket = picked.includes(CREATE) && readTicket(edit ?? draftText(draft));
    return ticket ? finalTicket(ticket) : undefined;
  }
  const isSet = picked.includes(andSet(draft));
  if (!isSet && !picked.includes(POST_ONLY)) return undefined;
  const { ticket, comment, from, to } = draft;
  // The `linear` command cuts the end off too, so he approves what arrives.
  return { ticket, comment: (edit ?? comment).trimEnd(), from, ...(isSet && { to }) };
}

const stateName = text.transform((state) => state.trim()).refine(
  (state) => state.length <= MAX_STATE && !/[\n\t]| {2}/.test(state) && !hasHidden(state),
  'must be the name of a state in Linear, such as In Progress',
);

const ticket = z.custom<string>(isTicketNumber, 'must be the number of a Linear ticket, such as SHOP-131');

const HIDDEN = 'has characters that do not show or a space that is no ordinary one, so the user could not approve them';
const markdown = (sent: z.ZodType<string>, max: number) => sent.transform((value) => value.replace(/\r\n?/g, '\n').trimEnd())
  .refine((value) => value.length <= max, `is over ${max.toLocaleString('en')} characters`)
  .refine((value) => !hasHidden(value), HIDDEN);

const update = checked<Update>(object({
  ticket,
  comment: markdown(text, MAX_EDIT_LENGTH),
  from: stateName,
  to: stateName,
}), ({ from, to }) =>
  isFilled(from) && isFilled(to) && from.trim() === to.trim() ? [{ path: ['to'], message: 'must be another state than from' }] : []);

const person = text.transform((name) => name.trim())
  .refine((name) => name.length <= MAX_STATE && !/[\n\t]/.test(name) && !hasHidden(name), 'must be a name or an email address on one line');

const team = object({
  key: text.refine((key) => /^[A-Z][A-Z0-9]*$/.test(key), 'must be the key of a team in Linear, such as SHOP'),
  name: person,
  states: list(stateName).refine((all) => all.length > 0, 'needs at least one state'),
  people: optionalList(person.refine((name) => ![ME, NOBODY].some((own) => own.toLowerCase() === name.toLowerCase()), 'is on every list already')),
});

const newTicket = checked<NewTicket>(object({
  title: text.transform((title) => title.trim())
    .refine((title) => title.length <= MAX_TITLE, `is over ${MAX_TITLE} characters`)
    .refine((title) => !/[\n\t]/.test(title), 'must be one line without tabs')
    .refine((title) => !hasHidden(title), HIDDEN),
  team: text,
  state: stateName,
  person: person.default(ME),
  // The fields around it count in the text that he edits.
  text: markdown(optionalText, MAX_EDIT_LENGTH - 1_000),
  teams: list(team).refine((all) => all.length > 0, 'needs at least one team'),
}), (sent) => {
  const own = sentIn(sent, 'teams').find(({ key }) => key === sent.team);
  if (!isFilled(sent.team)) return [];
  if (!own) return [{ path: ['team'], message: 'must be the key of one of the teams' }];
  const has = (all: unknown, name: string) => Array.isArray(all) && all.some((one) => typeof one === 'string' && one.trim() === name.trim());
  return [
    ...isFilled(sent.state) && !has(own.states, sent.state) ? [{ path: ['state'], message: `must be one of the states of the team ${sent.team}` }] : [],
    ...isFilled(sent.person) && !has(peopleOf(own), sent.person) ? [{ path: ['person'], message: `must be ${ME}, ${NOBODY} or one of the people of the team ${sent.team}` }] : [],
  ];
});

const draft = picked<Draft>((sent) => isRecord(sent) && 'title' in sent ? newTicket : update);

const named = { ...strict, id, images: absent('is not a field of a question: put its pictures in context') };
const plainQuestion = object(named);
const draftedQuestion = object({
  ...named,
  options: absent('is not a field of a question with a draft: the server writes the options'),
  multiSelect: absent('is not a field of a question with a draft'),
  escalated: z.unknown().optional(),
  draft,
}).transform(({ id, header, question, context, panel, draft }): BriefQuestion => ({
  id,
  header,
  question,
  context,
  options: optionsFor(draft),
  multiSelect: false,
  escalated: true,
  ...(panel && { panel }),
  draft,
}));

const figures = {
  images: optionalList(picture),
  context: absent('is only a field of a question: put pictures in images here'),
};

const isWebUrl = (url: string) => /^https?:\/\//i.test(url);
const NO_WEB_URL = 'must start with http(s)://';

const filePath = text.refine(isAbsolute, { error: 'must be absolute', abort: true })
  .refine((path) => statSync(path, { throwIfNoEntry: false })?.isFile() ?? false, { error: ({ input }) => `: no file ${input}` });

const briefQuestion = picked<BriefQuestion>((sent) => isRecord(sent) && sent.draft !== undefined ? draftedQuestion : plainQuestion);

const concern = object({ id, level: oneOf(LEVELS), title: text, detail: optionalText, proposal: text, ...figures });

const action = object({ id, text, detail: optionalText, command: optionalText, message: text.optional(), ...figures });

const task = object({
  id,
  text,
  state: oneOf(TASK_STATES),
  needs: list(text),
  waitsOn: optionalText,
  url: optionalText.refine((url) => url === '' || isWebUrl(url), NO_WEB_URL),
});

const source = checked<Source>(object({
  label: text,
  path: filePath.optional(),
  url: text.refine(isWebUrl, NO_WEB_URL).optional(),
}).transform((sent) => sent as Source), ({ path, url }) =>
  (path === undefined) === (url === undefined) ? [{ path: [], message: 'needs either "path" or "url"' }] : []);

/** One workstream makes one ticket, so the draft of a second one never reaches the user. */
function wrongNewTickets(sent: Sent) {
  const drafts = sentIn(sent, 'questions').filter(({ draft }) => isRecord(draft) && 'title' in draft);
  if (drafts.length > 1) return [{ path: ['questions'], message: 'draft more than one new ticket' }];
  return drafts.length && Array.isArray(sent.tickets) && sent.tickets.length
    ? [{ path: ['questions'], message: 'draft a new ticket, but the workstream has one already in tickets' }]
    : [];
}

const workstream = checked<Workstream>(object({
  id,
  name: text,
  status: oneOf(STATUSES),
  headline: text,
  ...figures,
  nextStep: object({ goal: text, doneWhen: text, freeze: optionalText }).nullable().default(null),
  tasks: list(task),
  progress: object({
    done: list(text),
    inFlight: list(text),
    waitingOnOthers: list(object({ who: text, text, asked: optionalFlag })),
  }).prefault({}),
  actions: list(action),
  concerns: list(concern),
  questions: list(briefQuestion),
  settled: optionalList(object({ id, decision: text, reason: optionalText })),
  sessions: list(object({
    terminal: text,
    name: text,
    agent: optionalText,
    worktree: optionalText,
    state: optionalText,
    closeWhen: optionalText,
  })),
  sources: list(source),
  tickets: optionalList(ticket),
  isTicketCard: z.boolean('must be true or false').optional().transform((is) => is || undefined),
  handoff: filePath.optional(),
}), (sent) => [
  ...usedTwice(['actions', 'questions', 'concerns'].flatMap((key) => sentIn(sent, key)), []),
  ...usedTwice(sentIn(sent, 'settled'), ['settled']),
  ...wrongNewTickets(sent),
  ...sent.handoff !== undefined && STATUSES.some((status) => status !== 'done' && status === sent.status)
    ? [{ path: ['handoff'], message: 'is only for a workstream with the status done' }]
    : [],
  ...sent.isTicketCard === true && (sent.status !== 'done' || !sentIn(sent, 'tickets').length || sentIn(sent, 'tasks').length)
    ? [{ path: ['isTicketCard'], message: 'is only for a workstream with the status done, a ticket in tickets and no tasks' }]
    : [],
]);

/** Names what keeps an order of tasks from being followed. Ids and needs cross workstreams. */
function wrongTasks(sent: Sent) {
  const all = sentIn(sent, 'workstreams').flatMap((ws, w) => sentIn(ws, 'tasks').map((from, i) => ({
    id: from.id,
    ws: isFilled(ws.id) ? `workstream "${ws.id}"` : `workstreams[${w}]`,
    path: ['workstreams', w, 'tasks', i],
    needs: Array.isArray(from.needs) ? from.needs.filter(isFilled) : [],
  })));
  const wrong: { path: (string | number)[]; message: string }[] = [];
  const tasks = new Map<string, typeof all[number]>();
  for (const task of all) {
    if (!isFilled(task.id)) continue;
    const first = tasks.get(task.id);
    if (first) wrong.push({ path: task.path, message: `.id is already used in ${first.ws}` });
    else tasks.set(task.id, task);
  }
  for (const { path, needs } of all) {
    for (const need of needs) {
      if (!tasks.has(need)) wrong.push({ path: [...path, 'needs'], message: `: no task "${need}"` });
    }
  }
  const followed = new Set<string>();
  const follow = (id: string, before: string[]): void => {
    const task = tasks.get(id);
    if (!task || followed.has(id)) return;
    if (before.includes(id)) {
      const loop = [...before.slice(before.indexOf(id)), id].join(' needs ');
      wrong.push({ path: [...task.path, 'needs'], message: `: a loop, ${loop}` });
      return;
    }
    for (const need of task.needs) follow(need, [...before, id]);
    followed.add(id);
  };
  for (const id of tasks.keys()) follow(id, []);
  return wrong;
}

const brief = checked<Brief>(object({
  title: text,
  asOf: optionalText.transform((asOf) => asOf || localIsoNow())
    .refine((asOf) => !Number.isNaN(Date.parse(asOf)), 'must be an ISO date and time'),
  summary: text,
  workstreams: list(workstream).refine((all) => all.length > 0, 'needs at least one workstream'),
}), (sent) => [...usedTwice(sentIn(sent, 'workstreams'), ['workstreams']), ...wrongTasks(sent)]);

function localIsoNow(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const offset = -now.getTimezoneOffset();
  const sign = offset >= 0 ? '+' : '-';
  const abs = Math.abs(offset);
  const tz = offset === 0 ? 'Z' : `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}${tz}`;
}

export function parseBrief(input: unknown): Brief {
  if (!isRecord(input)) throw new InputError('a brief must be an object');
  return parse(brief, input);
}

/** What a brief that can be read says without effect. The server writes `pushedAt` in each stored brief, which an agent may push again. */
export function briefWarnings(input: unknown): string[] {
  const read = parseBrief(input);
  return [
    ...warningLines(
      input,
      ignoredFields(input, read).filter(({ path }) => path[0] !== 'pushedAt'),
      read.workstreams.flatMap(({ questions }, w) => wrongExcerpts(questions, ['workstreams', w, 'questions'])),
    ),
    ...unaskedWaits(read),
  ];
}
