// The stars that the user puts on the cards of one desk.
import { rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { isRecord } from '../http.mts';
import { readJson, writeJson } from '../store.mts';
import { shellQuote } from '../unread.mts';
import { type Caller, placeOf } from './handover.mts';
import { waitFirst } from './parallel.mts';

/** How long a `wait` holds a change back, so that several quick taps reach the EA as one. */
export const REST_MS = 3_000;

const chosenPath = (dir: string) => join(dir, 'stars.json');
/** What a `wait` told the EA of the desk. */
const toldPath = (dir: string) => join(dir, 'stars.told.json');
/** The stars that `ea-page next` named since. */
const saidPath = (dir: string) => join(dir, 'stars.said.json');

function idsIn(path: string): string[] {
  const saved = readJson(path);
  return isRecord(saved) && Array.isArray(saved.ids) ? saved.ids.filter((id) => typeof id === 'string') : [];
}

const without = (ids: string[], others: string[]) => ids.filter((id) => !others.includes(id));

export const starsOf = (dir: string) => idsIn(chosenPath(dir));

export function setStar(dir: string, id: string, on: boolean): void {
  const others = without(starsOf(dir), [id]);
  writeJson(chosenPath(dir), { ids: on ? [...others, id] : others });
}

/** `ea-page next` names these stars, so a `wait` has to tell when one goes. */
export function noteStarsSaid(dir: string, ids: string[]): void {
  const said = idsIn(saidPath(dir));
  const fresh = without(ids, said);
  if (fresh.length) writeJson(saidPath(dir), { ids: [...said, ...fresh] });
}

const howToFollow = (desk: string) =>
  `The user changed the stars on the cards of this brief: "added" and "removed" name the workstreams. ${waitFirst(desk)} Then run ea-page next ${desk}. It names the tasks of starred cards first, so start them before the others. Stop nothing that runs. A star approves nothing: a task that he did not approve, a merge, an install and anything that is sent still need his own answer.`;

/** The stars and the briefs at the last look at the cards that found nothing to tell. A look reads too much of the desk for every turn of a `wait`. */
let looked = '';

/**
 * The changes that the EA has not heard of. An EA that is to hand the desk over starts nothing more, so the next one hears them.
 * A star that is not in `starredNow` rests, and stays untold until a brief brings its card back.
 */
function starNews(dir: string, caller: Caller, starredNow: () => string[]): { added: string[]; removed: string[]; told: string[] } | null {
  const [stars, told] = [starsOf(dir), idsIn(toldPath(dir))];
  const untold = without(stars, told);
  const removed = without([...new Set([...told, ...idsIn(saidPath(dir))])], stars);
  if (!untold.length && !removed.length) return null;
  if (Date.now() - statSync(chosenPath(dir)).mtimeMs < REST_MS || placeOf(dir, caller) === 'asked') return null;
  const look = `${statSync(join(dir, 'briefs')).mtimeMs} ${stars}`;
  const resting = untold.length && look !== looked ? without(untold, starredNow()) : untold;
  const added = without(untold, resting);
  if (!added.length && !removed.length) {
    looked = look;
    return null;
  }
  return { added, removed, told: without(stars, resting) };
}

export const hasStarNews = (dir: string, caller: Caller, starredNow: () => string[]) => starNews(dir, caller, starredNow) !== null;

export function claimStars(dir: string, caller: Caller, starredNow: () => string[]): Record<string, unknown> | null {
  const news = starNews(dir, caller, starredNow);
  if (!news) return null;
  const { added, removed, told } = news;
  writeJson(toldPath(dir), { ids: told });
  rmSync(saidPath(dir), { force: true });
  return { stars: { added, removed }, howToAnswer: howToFollow(shellQuote(dir)) };
}
