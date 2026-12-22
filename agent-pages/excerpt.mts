import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute } from 'node:path';
import { InputError, isRecord } from './http.mts';

/** Code shown as evidence: a range of a file, read when the page is, or text the agent sent. */
export type Context =
  | { path: string; lines?: string; highlight?: string }
  | { label: string; code: string };

export type Shown =
  | { caption: string; rows: { n: number | null; text: string; hit: boolean }[] }
  | { caption: string; error: string };

const MAX_SHOWN_LINES = 400;
const SPAN = /^\d+(-\d+)?$/;

function span(spec: string): [number, number] {
  const [from, to = from] = spec.split('-').map(Number);
  return [from, to];
}

function lineSet(spec: string): Set<number> {
  const lines = new Set<number>();
  for (const part of spec.split(',')) {
    const [from, to] = span(part);
    for (let n = from; n <= to; n++) lines.add(n);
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
    if (
      highlight !== undefined &&
      (typeof highlight !== 'string' || !highlight.split(',').every((s) => SPAN.test(s)))
    ) {
      throw new InputError(`${at}.highlight must look like "42" or "42,44-45"`);
    }
    return { path: c.path, lines, highlight };
  }
  if (typeof c.label === 'string' && typeof c.code === 'string') {
    return { label: c.label, code: c.code };
  }
  throw new InputError(`${at} needs either an absolute "path" or both "label" and "code"`);
}

export function show(c: Context): Shown {
  if ('code' in c) {
    return {
      caption: c.label,
      rows: c.code.split('\n').map((text) => ({ n: null, text, hit: false })),
    };
  }
  const caption = (c.lines ? `${c.path}:${c.lines}` : c.path).replace(homedir(), '~');
  let lines: string[];
  try {
    lines = readFileSync(c.path, 'utf8').split('\n');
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
