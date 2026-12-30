import { homedir } from 'node:os';
import { isAbsolute } from 'node:path';
import { InputError, isRecord, readRegularFile } from './http.mts';
import { isPicture, parsePicture, type Picture } from './pictures.mts';

/** Shown as evidence: a range of a file, read when the page is, code or a diff the agent sent, or a picture. */
export type Context =
  | { path: string; lines?: string; highlight?: string }
  | { label: string; code: string }
  | { label: string; diff: string }
  | Picture;

export type Shown =
  | { caption: string; rows: { n: number | null; text: string; hit: boolean }[]; diff?: true }
  | { caption: string; error: string }
  /** A tab from before pictures draws the empty `rows`, and without them no card at all. */
  | { caption: string; rows: []; picture: { href: string; width: number; height: number } };

const MAX_SHOWN_LINES = 400;
const SPAN = /^\d+(-\d+)?$/;

function span(spec: string): [number, number] {
  const [from, to = from] = spec.split('-').map(Number);
  return [from, to];
}

const linesOfDiff = (diff: string) => diff.replace(/\r?\n$/, '').split(/\r\n?|\n/);
const plainRows = (lines: string[]) => lines.map((text) => ({ n: null, text, hit: false }));

function lineSet(spec: string): Set<number> {
  const lines = new Set<number>();
  for (const part of spec.split(',')) {
    const [from, to] = span(part);
    if (from < 1 || to < from) continue;
    for (let n = from; n <= to && lines.size < MAX_SHOWN_LINES; n++) lines.add(n);
  }
  return lines;
}

export function parseContext(c: unknown, at: string): Context {
  if (!isRecord(c)) throw new InputError(`${at} must be an object`);
  if (typeof c.path === 'string') {
    if (!isAbsolute(c.path)) throw new InputError(`${at}.path must be absolute`);
    const { lines, highlight } = c;
    if (lines !== undefined) {
      if (typeof lines !== 'string' || !SPAN.test(lines)) {
        throw new InputError(`${at}.lines must look like "40" or "40-48"`);
      }
      const [from, to] = span(lines);
      if (from < 1 || to < from || to - from >= MAX_SHOWN_LINES) {
        throw new InputError(
          `${at}.lines must be an ascending range of at most ${MAX_SHOWN_LINES} lines`,
        );
      }
    }
    if (highlight !== undefined) {
      if (typeof highlight !== 'string' || !highlight.split(',').every((s) => SPAN.test(s))) {
        throw new InputError(`${at}.highlight must look like "42" or "42,44-45"`);
      }
      let total = 0;
      for (const part of highlight.split(',')) {
        const [from, to] = span(part);
        if (from < 1 || to < from) {
          throw new InputError(`${at}.highlight must have ascending positive line numbers`);
        }
        total += to - from + 1;
        if (total > MAX_SHOWN_LINES) {
          throw new InputError(`${at}.highlight may mark at most ${MAX_SHOWN_LINES} lines`);
        }
      }
    }
    return { path: c.path, lines, highlight };
  }
  if (typeof c.label === 'string' && typeof c.code === 'string') {
    return { label: c.label, code: c.code };
  }
  if (typeof c.label === 'string' && typeof c.diff === 'string') {
    const { length } = linesOfDiff(c.diff);
    if (length > MAX_SHOWN_LINES) {
      throw new InputError(
        `${at}.diff has ${length} lines, over the limit of ${MAX_SHOWN_LINES}: send only the lines that decide the answer`,
      );
    }
    return { label: c.label, diff: c.diff };
  }
  if (c.image !== undefined) return parsePicture(c, at);
  throw new InputError(`${at} needs an absolute "path", both "label" and "code", both "label" and "diff", or both "label" and "image"`);
}

/** `pictureHref` gives the address of a picture from the name of its copy. */
export function show(c: Context, pictureHref: (name: string) => string): Shown {
  if (isPicture(c)) {
    return { caption: c.label, rows: [], picture: { href: pictureHref(c.image), width: c.width, height: c.height } };
  }
  if ('code' in c) {
    return { caption: c.label, rows: plainRows(c.code.split('\n')) };
  }
  if ('diff' in c) return { caption: c.label, rows: plainRows(linesOfDiff(c.diff)), diff: true };
  const caption = (c.lines ? `${c.path}:${c.lines}` : c.path).replace(homedir(), '~');
  let lines: string[];
  try {
    lines = readRegularFile(c.path).toString('utf8').split('\n');
  } catch (err) {
    return { caption, error: (err as Error).message };
  }
  const [from, to] = c.lines ? span(c.lines) : [1, Math.min(lines.length, 60)];
  const hits = c.highlight ? lineSet(c.highlight) : new Set<number>();
  return {
    caption,
    rows: lines.slice(from - 1, to).map((text, i) => ({
      n: from + i,
      text,
      hit: hits.has(from + i),
    })),
  };
}
