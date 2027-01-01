import { homedir } from 'node:os';
import { isAbsolute } from 'node:path';
import { z } from 'zod';
import { isRecord, readRegularFile } from './http.mts';
import { isHtml, isMedia, isPicture, type Media, mediaFor } from './pictures.mts';
import { object, picked, type Wrong } from './schema.mts';

/** Shown as evidence: a range of a file, read when the page is, code or a diff the agent sent, or a picture, sound, video or HTML file. */
export type Context =
  | { path: string; lines?: string; highlight?: string }
  | { label: string; code: string }
  | { label: string; diff: string }
  | Media;

export type Shown =
  | { caption: string; rows: { n: number | null; text: string; hit: boolean }[]; diff?: true }
  | { caption: string; error: string }
  /** A tab from before pictures draws the empty `rows`, and without them no card at all. */
  | { caption: string; rows: []; picture: { href: string; width: number; height: number } }
  | { caption: string; rows: []; audio: { href: string } }
  | { caption: string; rows: []; video: { href: string; width: number; height: number } }
  | { caption: string; rows: []; html: { href: string } };

const MAX_SHOWN_LINES = 400;
const DEFAULT_LINES: [number, number] = [1, 60];
const SPAN = /^\d+(-\d+)?$/;
const SPANS = /^\d+(-\d+)?(,\d+(-\d+)?)*$/;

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

const isAscending = ([from, to]: [number, number]) => from >= 1 && to >= from;
const sizeOf = ([from, to]: [number, number]) => to - from + 1;
const spansOf = (spec: string) => spec.split(',').map(span);

const LINES = 'must look like "40" or "40-48"';
const HIGHLIGHT = 'must look like "42" or "42,44-45"';
const excerpt = object({
  path: z.string().refine(isAbsolute, 'must be absolute'),
  lines: z.string(LINES).regex(SPAN, { error: LINES, abort: true })
    .refine((lines) => isAscending(span(lines)) && sizeOf(span(lines)) <= MAX_SHOWN_LINES,
      `must be an ascending range of at most ${MAX_SHOWN_LINES} lines`)
    .optional(),
  highlight: z.string(HIGHLIGHT).regex(SPANS, { error: HIGHLIGHT, abort: true })
    .refine((spec) => spansOf(spec).every(isAscending), { error: 'must have ascending positive line numbers', abort: true })
    .refine((spec) => spansOf(spec).reduce((sum, s) => sum + sizeOf(s), 0) <= MAX_SHOWN_LINES, `may mark at most ${MAX_SHOWN_LINES} lines`)
    .optional(),
});
const code = object({ label: z.string(), code: z.string() });
const diff = object({
  label: z.string(),
  diff: z.string().refine((sent) => linesOfDiff(sent).length <= MAX_SHOWN_LINES, {
    error: ({ input }) =>
      `has ${linesOfDiff(input as string).length} lines, over the limit of ${MAX_SHOWN_LINES}: send only the lines that decide the answer`,
  }),
});

export const context = picked<Context>((sent) => {
  if (!isRecord(sent)) return z.never('must be an object');
  if (typeof sent.path === 'string') return excerpt;
  if (typeof sent.label === 'string' && typeof sent.code === 'string') return code;
  if (typeof sent.label === 'string' && typeof sent.diff === 'string') return diff;
  if (isMedia(sent)) return mediaFor(sent);
  return z.never('needs an absolute "path", both "label" and "code", both "label" and "diff", or "label" with "image", "audio", "video" or "html"');
});

function missingLines(c: Context): string[] {
  if (!('path' in c)) return [];
  let count: number;
  try {
    count = readRegularFile(c.path).toString('utf8').replace(/\n$/, '').split('\n').length;
  } catch (err) {
    return [`shows no lines: ${(err as Error).message}`];
  }
  const end = `the end of ${c.path}, which has ${count} line${count === 1 ? '' : 's'}`;
  const [from, to] = c.lines ? span(c.lines) : DEFAULT_LINES;
  const marks = c.highlight ? spansOf(c.highlight) : [];
  const wrong = from > count ? [`.lines starts past ${end}`] : [];
  if (marks.some(([first]) => first > count)) return [...wrong, `.highlight goes past ${end}`];
  if (from <= count && marks.some(([first, last]) => last < from || first > to)) {
    return [`.highlight has lines that are not shown: the page shows ${from}-${Math.min(to, count)} of ${c.path}`];
  }
  return wrong;
}

/** The excerpts of `questions`, found at `path`, that do not show what they name. */
export const wrongExcerpts = (questions: { context: Context[] }[], path: PropertyKey[]): Wrong[] =>
  questions.flatMap(({ context }, q) => context.flatMap((c, i) =>
    missingLines(c).map((message) => ({ path: [...path, q, 'context', i], message }))));

/** `pictureHref` gives the address of a picture, sound or video from the name of its copy, and `htmlHref` that of an HTML file. */
export function show(c: Context, pictureHref: (name: string) => string, htmlHref: (name: string) => string): Shown {
  if (isHtml(c)) return { caption: c.label, rows: [], html: { href: htmlHref(c.html) } };
  if (isPicture(c)) {
    return { caption: c.label, rows: [], picture: { href: pictureHref(c.image), width: c.width, height: c.height } };
  }
  if ('audio' in c) return { caption: c.label, rows: [], audio: { href: pictureHref(c.audio) } };
  if ('video' in c) {
    return { caption: c.label, rows: [], video: { href: pictureHref(c.video), width: c.width, height: c.height } };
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
  const [from, to] = c.lines ? span(c.lines) : DEFAULT_LINES;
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
