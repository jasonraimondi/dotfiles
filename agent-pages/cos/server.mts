import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
} from 'node:fs';
import type { ServerResponse } from 'node:http';
import { isAbsolute, join } from 'node:path';
import { show } from '../excerpt.mts';
import { grillsIn, STATUS_CHANNEL } from '../grill/server.mts';
import { HttpError, readJsonBody, sendHtml, sendJson, sendText } from '../http.mts';
import type { Page, Request, Tabs } from '../server.mts';
import { dirId as deskId, home, readJson, writeJson } from '../store.mts';
import { type Brief, DONE, type Item, itemsOf, parseBrief } from './brief.mts';

/** What the user has entered for one item: the labels they picked, and a note. */
type Answer = { picked: string[]; notes: string };
/** What the page keeps between submissions, keyed "workstream/item". */
type Desk = {
  notes: string;
  drafts: Record<string, Answer>;
  sent: Record<string, Answer & { at: string }>;
};
type SentWorkstream = {
  id: string;
  answers: { id: string; escalated: boolean; selected: string[]; notes: string; skipped: false }[];
  concerns: { id: string; response: string | null; notes: string }[];
  actions: { id: string; done: boolean; notes: string }[];
};
export type Submission = { submittedAt: string; notes: string; workstreams: SentWorkstream[] };

const MOUNT = 'cos/';

export const deskPath = (dir: string) => `${MOUNT}${deskId(dir)}/`;

/** The numbers of the files `1.json`, `2.json`, … in a folder, in order. */
function numbered(folder: string): number[] {
  if (!existsSync(folder)) return [];
  return readdirSync(folder)
    .filter((f) => /^\d+\.json$/.test(f))
    .map((f) => Number.parseInt(f, 10))
    .sort((a, b) => a - b);
}

export const hasBrief = (dir: string) => numbered(join(dir, 'briefs')).length > 0;

function currentBrief(dir: string): { n: number; brief: Brief } | null {
  const n = numbered(join(dir, 'briefs')).at(-1);
  if (n === undefined) return null;
  return { n, brief: JSON.parse(readFileSync(join(dir, 'briefs', `${n}.json`), 'utf8')) as Brief };
}

function readDesk(dir: string): Desk {
  return readJson(join(dir, 'desk.json')) as Desk | null ?? { notes: '', drafts: {}, sent: {} };
}

const writeDesk = (dir: string, desk: Desk) => writeJson(join(dir, 'desk.json'), desk);

/** Takes the oldest submission no `wait` has printed. Creating the marker file lets only one `wait` win. */
export function claimSubmission(dir: string): Submission | null {
  const folder = join(dir, 'submissions');
  for (const n of numbered(folder)) {
    try {
      closeSync(openSync(join(folder, `${n}.delivered`), 'wx'));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') continue;
      throw err;
    }
    const stored = JSON.parse(readFileSync(join(folder, `${n}.json`), 'utf8')) as {
      submission: Submission;
    };
    return stored.submission;
  }
  return null;
}

function itemsByKey(brief: Brief): Map<string, Item> {
  return new Map(
    brief.workstreams.flatMap((ws) =>
      itemsOf(ws).map((i): [string, Item] => [`${ws.id}/${i.item.id}`, i])
    ),
  );
}

/**
 * Moves the desk to a new brief. A pick answers the exact words it was made on,
 * so only a note survives a change to its item.
 */
function carryOver(desk: Desk, before: Brief, after: Brief): Desk {
  const old = itemsByKey(before);
  const next: Desk = { notes: desk.notes, drafts: {}, sent: {} };
  for (const [key, item] of itemsByKey(after)) {
    const same = JSON.stringify(old.get(key)) === JSON.stringify(item);
    const draft = desk.drafts[key];
    if (draft && (same || draft.notes)) {
      next.drafts[key] = same ? draft : { picked: [], notes: draft.notes };
    }
    if (same && desk.sent[key]) next.sent[key] = desk.sent[key];
  }
  return next;
}

function submissionOf(brief: Brief, desk: Desk, submittedAt: string): Submission {
  const workstreams = brief.workstreams.map((ws): SentWorkstream => {
    const sent: SentWorkstream = { id: ws.id, answers: [], concerns: [], actions: [] };
    for (const { kind, item } of itemsOf(ws)) {
      const draft = desk.drafts[`${ws.id}/${item.id}`];
      if (!draft) continue;
      const { picked, notes } = draft;
      const { id } = item;
      switch (kind) {
        case 'question':
          sent.answers.push({ id, escalated: item.escalated, selected: picked, notes, skipped: false });
          break;
        case 'concern':
          sent.concerns.push({ id, response: picked[0] ?? null, notes });
          break;
        case 'action':
          sent.actions.push({ id, done: picked.includes(DONE), notes });
          break;
        default: {
          const _exhaustive: never = kind;
        }
      }
    }
    return sent;
  });
  return {
    submittedAt,
    notes: desk.notes,
    workstreams: workstreams.filter((w) =>
      w.answers.length + w.concerns.length + w.actions.length > 0
    ),
  };
}

const desksPath = () => join(home(), 'desks.json');
const desks = () => (readJson(desksPath()) as Record<string, string> | null) ?? {};

const push = async (tabs: Tabs, req: Request['req']) => {
  const body = await readJsonBody(req);
  if (typeof body.dir !== 'string' || !isAbsolute(body.dir)) {
    throw new HttpError(400, '"dir" must be an absolute path');
  }
  const brief = parseBrief(body.brief);
  mkdirSync(body.dir, { recursive: true });
  const dir = realpathSync(body.dir);
  const id = deskId(dir);
  const before = currentBrief(dir);
  if (before) writeDesk(dir, carryOver(readDesk(dir), before.brief, brief));
  writeJson(join(dir, 'briefs', `${(before?.n ?? 0) + 1}.json`), brief);
  writeJson(desksPath(), { ...desks(), [id]: dir });
  tabs.send(id, 'changed');
  return { tabs: tabs.count(id) };
};

/** Refuses a request made on a brief that a newer one has replaced. */
const briefFor = (dir: string, body: Record<string, unknown>): Brief => {
  const current = currentBrief(dir);
  if (!current || current.n !== body.brief) {
    throw new HttpError(409, 'a new brief has arrived');
  }
  return current.brief;
};

const saveDraft = (dir: string, body: Record<string, unknown>) => {
  const { key, picked, notes } = body;
  const item = typeof key === 'string' ? itemsByKey(briefFor(dir, body)).get(key) : undefined;
  if (typeof key !== 'string' || !item) throw new HttpError(404, `no item ${String(key)}`);
  if (
    !Array.isArray(picked) || !picked.every((p) => item.choices.includes(p)) ||
    (!item.many && picked.length > 1)
  ) {
    throw new HttpError(400, '"picked" must list choices of the item');
  }
  if (typeof notes !== 'string') throw new HttpError(400, '"notes" must be a string');
  const desk = readDesk(dir);
  if (picked.length === 0 && notes.trim() === '') delete desk.drafts[key];
  else desk.drafts[key] = { picked, notes };
  writeDesk(dir, desk);
};

const saveNote = (dir: string, body: Record<string, unknown>) => {
  if (typeof body.notes !== 'string') throw new HttpError(400, '"notes" must be a string');
  writeDesk(dir, { ...readDesk(dir), notes: body.notes });
};

const submit = (dir: string, body: Record<string, unknown>) => {
  const brief = briefFor(dir, body);
  const desk = readDesk(dir);
  const at = new Date().toISOString();
  const submission = submissionOf(brief, desk, at);
  if (submission.workstreams.length === 0 && submission.notes.trim() === '') {
    throw new HttpError(400, 'nothing to submit');
  }
  const folder = join(dir, 'submissions');
  const n = (numbered(folder).at(-1) ?? 0) + 1;
  writeJson(join(folder, `${n}.json`), { brief: body.brief, submission });
  const sent = { ...desk.sent };
  for (const [key, draft] of Object.entries(desk.drafts)) sent[key] = { ...draft, at };
  writeDesk(dir, { notes: '', drafts: {}, sent });
};

const view = (dir: string) => {
  const current = currentBrief(dir);
  if (!current) throw new HttpError(404, 'this desk has no brief');
  const contexts = current.brief.workstreams.flatMap((ws) =>
    ws.questions.map((q) => [`${ws.id}/${q.id}`, q.context.map(show)])
  );
  const terminals = current.brief.workstreams.flatMap((ws) => ws.sessions.map((s) => s.terminal));
  return {
    n: current.n,
    ...current.brief,
    ...readDesk(dir),
    contexts: Object.fromEntries(contexts),
    grills: Object.fromEntries(terminals.map((t) => [t, grillsIn(t)])),
  };
};

const sendSource = (res: ServerResponse, dir: string, query: URLSearchParams) => {
  const path = query.get('path');
  const listed = currentBrief(dir)?.brief.workstreams.some((ws) =>
    ws.sources.some((s) => 'path' in s && s.path === path)
  );
  if (!path || !listed || !existsSync(path)) throw new HttpError(404, 'no such file');
  sendText(res, 200, readFileSync(path));
};

async function handle({ req, res, path, query }: Request, tabs: Tabs): Promise<void> {
  if (req.method === 'POST' && path === 'api/push') return sendJson(res, await push(tabs, req));
  const [id, ...rest] = path.split('/');
  const dir = desks()[id];
  if (!dir || rest.length === 0) return sendText(res, 404, 'no such desk');
  switch (`${req.method} ${rest.join('/')}`) {
    case 'GET ':
      return sendHtml(res, join(import.meta.dirname, 'page.html'));
    case 'GET events':
      return tabs.open(req, res, id, STATUS_CHANNEL);
    case 'GET api/view':
      return sendJson(res, view(dir));
    case 'GET api/source':
      return sendSource(res, dir, query);
    case 'POST api/draft':
      saveDraft(dir, await readJsonBody(req));
      return sendJson(res, { ok: true });
    case 'POST api/note':
      saveNote(dir, await readJsonBody(req));
      return sendJson(res, { ok: true });
    case 'POST api/submit':
      submit(dir, await readJsonBody(req));
      tabs.send(id, 'changed');
      return sendJson(res, { ok: true });
    default:
      return sendText(res, 404, 'not found');
  }
}

export const cosPage: Page = { mount: MOUNT, localOnly: ['api/push'], handle };
