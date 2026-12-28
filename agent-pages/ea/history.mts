// What the stored briefs of a desk say about the past: how long a task has been in its state, and which workstreams
// there were. It needs no live agent.
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { isRecord } from '../http.mts';

type Track = { state: unknown; words: string; since: number; changed: number };
export type History = {
  /** The last name of each workstream that any brief had, by id. */
  names: Map<string, string>;
  /** When each task of the newest brief got its state, and when a brief last changed it, in milliseconds. */
  tasks: Map<string, Track>;
};

// A stored brief never changes, so each one is read once and only this much of it is kept.
const cache = new Map<string, History & { last: number; count: number }>();

const records = (value: unknown) => (Array.isArray(value) ? value.filter(isRecord) : []);

/** `numbers` are those of the briefs in `dir`, in order. A damaged brief is left out. */
export function historyOf(dir: string, numbers: number[]): History {
  let known = cache.get(dir);
  if (!known || numbers.filter((n) => n <= known!.last).length !== known.count) {
    known = { names: new Map(), tasks: new Map(), last: 0, count: 0 };
    cache.set(dir, known);
  }
  for (const n of numbers) {
    if (n <= known.last) continue;
    known.last = n;
    known.count += 1;
    try {
      const path = join(dir, 'briefs', `${n}.json`);
      const { workstreams } = JSON.parse(readFileSync(path, 'utf8')) as { workstreams?: unknown };
      if (!Array.isArray(workstreams)) continue;
      const at = statSync(path).mtimeMs;
      const before = known.tasks;
      known.tasks = new Map();
      for (const ws of records(workstreams)) {
        known.names.set(String(ws.id), String(ws.name));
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
