// "Work in parallel", which the user sets for one desk.
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { isRecord } from '../http.mts';
import { readJson, writeJson } from '../store.mts';
import { shellQuote } from '../unread.mts';
import { type Caller, placeOf } from './handover.mts';

export const MOST_AT_ONCE = 3;

const chosenPath = (dir: string) => join(dir, 'parallel.json');
/** What a `wait` told the EA of the desk. */
const toldPath = (dir: string) => join(dir, 'parallel.told.json');
/** There once `ea-page next` said that it is on. */
const saidPath = (dir: string) => join(dir, 'parallel.said.json');

function isOn(path: string): boolean {
  const saved = readJson(path);
  return isRecord(saved) && saved.on === true;
}

export const parallelOf = (dir: string) => isOn(chosenPath(dir));
export const setParallel = (dir: string, on: boolean) => writeJson(chosenPath(dir), { on });

/** `ea-page next` says that it is on, so a `wait` has to tell when it goes off. */
export function noteSaid(dir: string): void {
  if (!isOn(saidPath(dir))) writeJson(saidPath(dir), { on: true });
}

export const waitFirst = (desk: string) =>
  `First run ea-page wait ${desk} in the background again, so that you hear him while tasks run (on Pi run it last, in the foreground).`;
const howToTurnOn = (desk: string) =>
  `The user turned "Work in parallel" on for this brief. ${waitFirst(desk)} Then: (1) Go through needs in the tasks of the brief, and keep an entry only where a task builds on the result of the other one. Push the brief when that changes it. (2) Run ea-page next ${desk}, and start what it names, by "Working in parallel" in the skill ea-page. While it is on, the switch approves a worktree of its own for each task on this brief that he already approved. Remove each one after its merge if it is clean. It approves nothing else: a task that he did not approve, a merge, an install and anything that is sent still need his own answer.`;
const howToTurnOff = (desk: string) =>
  `The user turned "Work in parallel" off for this brief. ${waitFirst(desk)} Stop nothing that runs, and make no new worktree on the approval of the switch. From now on you choose again how many tasks run side by side, as on a brief where he never turned it on.`;

/** Whether there is a change that the EA has not heard of. An EA that is to hand the desk over starts nothing more, so the next one hears it. */
export function hasParallelNews(dir: string, caller: Caller): boolean {
  const on = parallelOf(dir);
  const heard = isOn(toldPath(dir)) || (!on && isOn(saidPath(dir)));
  return on !== heard && placeOf(dir, caller) !== 'asked';
}

export function claimParallel(dir: string, caller: Caller): Record<string, unknown> | null {
  if (!hasParallelNews(dir, caller)) return null;
  const on = parallelOf(dir);
  writeJson(toldPath(dir), { on });
  if (!on) rmSync(saidPath(dir), { force: true });
  return { parallel: { on }, howToAnswer: (on ? howToTurnOn : howToTurnOff)(shellQuote(dir)) };
}
