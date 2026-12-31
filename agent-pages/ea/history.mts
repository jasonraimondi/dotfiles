// What the stored briefs of a desk say about the past: how long a task has been in its state, and which workstreams
// there were. It needs no live agent.
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { isRecord } from '../http.mts';

type Track = { state: unknown; words: string; since: number; changed: number };
export type History = {
  /** The last name of each workstream that any brief had, by id. */
  names: Map<string, string>;
  /** The ids of the workstreams that a brief had as done without the draft of a ticket, or with a task that had begun. */
  started: Set<string>;
  /** When each task of the newest brief got its state, and when a brief last changed it, in milliseconds. */
  tasks: Map<string, Track>;
};

// A stored brief never changes, so each one is read once and only this much of it is kept.
const cache = new Map<string, History & { last: number; count: number; stamp: string }>();

const records = (value: unknown) => (Array.isArray(value) ? value.filter(isRecord) : []);

const briefPath = (dir: string, n: number) => join(dir, 'briefs', `${n}.json`);
/** Tells a brief from one that took its place, as in a desk that was deleted and made again. */
function stampOf(dir: string, n: number): string {
  const info = statSync(briefPath(dir, n), { throwIfNoEntry: false });
  return info ? `${info.ino} ${info.mtimeMs}` : '';
}

/** `numbers` are those of the briefs in `dir`, in order. A damaged brief is left out. */
export function historyOf(dir: string, numbers: number[]): History {
  let known = cache.get(dir);
  if (!known || numbers.filter((n) => n <= known!.last).length !== known.count || stampOf(dir, known.last) !== known.stamp) {
    known = { names: new Map(), started: new Set(), tasks: new Map(), last: 0, count: 0, stamp: '' };
    cache.set(dir, known);
  }
  for (const n of numbers) {
    if (n <= known.last) continue;
    known.last = n;
    known.count += 1;
    known.stamp = stampOf(dir, n);
    try {
      const path = briefPath(dir, n);
      const { workstreams, pushedAt } = JSON.parse(readFileSync(path, 'utf8')) as { workstreams?: unknown; pushedAt?: unknown };
      if (!Array.isArray(workstreams)) continue;
      // A brief from before `pushedAt` has only the time of its file, which a copy can change.
      const at = Date.parse(String(pushedAt)) || statSync(path).mtimeMs;
      const before = known.tasks;
      known.tasks = new Map();
      for (const ws of records(workstreams)) {
        known.names.set(String(ws.id), String(ws.name));
        const isDone = ws.status === 'done' && !records(ws.questions).some(({ draft }) => draft);
        if (isDone || records(ws.tasks).some(({ state }) => state === 'doing' || state === 'done')) known.started.add(String(ws.id));
        for (const { id, state, ...rest } of records(ws.tasks)) {
          const old = before.get(String(id));
          const words = JSON.stringify([state, rest]);
          known.tasks.set(String(id), {
            state,
            words,
            since: old?.state === state ? old!.since : at,
            changed: old?.words === words ? old.changed : at,
          });
        }
      }
    } catch {
      continue;
    }
  }
  return known;
}
