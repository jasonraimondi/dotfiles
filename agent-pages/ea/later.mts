// The items of one desk that the user put off, to answer when he wants.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { asksSame, isSameItem } from '../answer.mjs';
import { isRecord } from '../http.mts';
import { readJson, writeJson } from '../store.mts';
import type { Decision, Item } from './brief.mts';

/** An item as he put it off, and when. Other words are another question, which he has not put off. */
type Mark = Pick<Item, 'kind' | 'item'> & { at: string };
type Items = Map<string, Item | Decision>;

const pathIn = (dir: string) => join(dir, 'later.json');

function marksIn(dir: string): [string, Mark][] {
  const saved = readJson(pathIn(dir));
  return isRecord(saved) ? Object.entries(saved as Record<string, Mark>).filter(([, mark]) => isRecord(mark) && isRecord(mark.item)) : [];
}

function keep(dir: string, holds: (key: string, mark: Mark) => boolean): void {
  const marks = marksIn(dir);
  const kept = marks.filter(([key, mark]) => holds(key, mark));
  if (kept.length < marks.length) writeJson(pathIn(dir), Object.fromEntries(kept));
}

const asks = (mark: Mark, item: Item | Decision | undefined) =>
  item !== undefined && isSameItem(mark, item) && asksSame(mark.item, item.item);

/** Whether he ever put off an item of the desk. */
export const hasLater = (dir: string): boolean => existsSync(pathIn(dir));

/** The marks of the items of a brief that he put off, by key. A mark rests while its item is off the brief. */
export const marksOf = (dir: string, items: Items): [string, Mark][] =>
  marksIn(dir).filter(([key, mark]) => asks(mark, items.get(key)));

export const laterOf = (dir: string, items: Items): Set<string> => new Set(marksOf(dir, items).map(([key]) => key));

export function setLater(dir: string, key: string, { kind, item }: Item): void {
  writeJson(pathIn(dir), { ...Object.fromEntries(marksIn(dir)), [key]: { kind, item, at: new Date().toISOString() } });
}

export const takeBack = (dir: string, keys: string[]): void => keep(dir, (key) => !keys.includes(key));

/** Forgets the items that a brief asks in other words, so that a later brief with the old words hides nothing. */
export const dropReworded = (dir: string, items: Items): void =>
  keep(dir, (key, mark) => !items.has(key) || asks(mark, items.get(key)));
