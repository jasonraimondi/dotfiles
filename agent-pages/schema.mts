// How the pages read what an agent sends: a schema for each kind of field, and errors that name each wrong one.
import { isAbsolute } from 'node:path';
import { z } from 'zod';
import { InputError, isRecord } from './http.mts';

export const text = z.string('must be a non-empty string')
  .refine((value) => value.trim() !== '', { error: 'must be a non-empty string', abort: true });
export const absolute = text.refine(isAbsolute, { error: 'must be absolute', abort: true });
export const optionalText = z.string('must be a string').default('')
  .transform((value) => value.trim() === '' ? '' : value);
export const optionalFlag = z.boolean('must be true or false').default(false);
export const oneOf = <T extends string>(allowed: readonly T[]) => z.enum(allowed, `must be one of ${allowed.join(', ')}`);
export const list = <T extends z.ZodType>(entry: T) => z.array(entry, 'must be an array').default([]);
/** A list that the result leaves out when it is empty. */
export const optionalList = <T extends z.ZodType>(entry: T) => list(entry).transform((all) => all.length ? all : undefined);
/** A field that only another kind of entry has. */
export const absent = (message: string) => z.undefined(message).optional();
/** The result has the fields in the order of the shape, and none that is undefined. */
export const object = <T extends z.ZodRawShape>(shape: T) => z.object(shape, 'must be an object')
  .transform((value) => Object.fromEntries(Object.entries(value).filter(([, field]) => field !== undefined)) as typeof value);

export type Wrong = { path: PropertyKey[]; message: string };
/** Reads a value with the schema that `pick` finds for it. */
export const picked = <T,>(
  pick: (value: unknown) => z.ZodType<T>,
  across: (sent: Record<string, unknown>) => Wrong[] = () => [],
) => z.unknown().transform((value, ctx): T => {
  const { data, error } = pick(value).safeParse(value);
  const wrong = [...error?.issues ?? [], ...isRecord(value) ? across(value) : []];
  for (const { path, message } of wrong) ctx.addIssue({ code: 'custom', path, message });
  return wrong.length ? z.NEVER : data as T;
});

/**
 * Adds the mistakes that show only between fields. `across` gets the value as it was sent, because `zod` checks an object
 * as a whole only when each field is right.
 */
export const checked = <T,>(schema: z.ZodType<T>, across: (sent: Record<string, unknown>) => Wrong[]) => picked(() => schema, across);

/** A value that a function reads. Its error begins with what follows the path. */
export const readBy = <T,>(read: (value: string) => T) => z.string().transform((value, ctx): T => {
  try {
    return read(value);
  } catch (err) {
    if (!(err instanceof InputError)) throw err;
    ctx.addIssue(err.message);
    return z.NEVER;
  }
});

/** The path in words, where an entry also has its id. Not before the id itself, which is told on its own. */
function placeOf(sent: unknown, path: PropertyKey[]): string {
  let at = '';
  let value = sent;
  for (const [i, key] of path.entries()) {
    value = (value as Record<PropertyKey, unknown> | undefined)?.[key];
    if (typeof key !== 'number') {
      at += at === '' || at.endsWith(' ') ? String(key) : `.${String(key)}`;
      continue;
    }
    const id = path[i + 1] !== 'id' && isRecord(value) ? text.safeParse(value.id).data : undefined;
    if (id === undefined) at += `[${key}]`;
    else at = at === 'workstreams' ? `workstream "${id}": ` : `${at}[${key}] ("${id}")`;
  }
  return at;
}

function worded(sent: unknown, { path, message }: Wrong): string {
  const at = placeOf(sent, path);
  return `${at}${at === '' || at.endsWith(' ') || /^[.:]/.test(message) ? '' : ' '}${message}`;
}

/** Throws one error with a line for each wrong field. */
export function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const { data, error } = schema.safeParse(value);
  if (!error) return data;
  throw new InputError(error.issues.map((issue) => worded(value, issue)).join('\n'));
}

const isEmpty = (value: unknown) =>
  value === undefined || value === null || value === '' || (typeof value === 'object' && Object.keys(value).length === 0);

/** The fields that hold something and that a schema read as left out: `read` is what it made of `sent`. */
export function ignoredFields(sent: unknown, read: unknown, path: PropertyKey[] = []): Wrong[] {
  if (Array.isArray(sent) && Array.isArray(read)) return sent.flatMap((entry, i) => ignoredFields(entry, read[i], [...path, i]));
  if (isRecord(sent) && isRecord(read)) {
    return Object.entries(sent).filter(([, value]) => !isEmpty(value)).flatMap(([key, value]) =>
      Object.hasOwn(read, key)
        ? ignoredFields(value, read[key], [...path, key])
        : [{ path: [...path, key], message: 'is no field here, so the page ignores it' }]);
  }
  if (typeof sent === typeof read) return [];
  return [{ path, message: `must be ${typeof read === 'boolean' ? 'true or false' : 'a string'}, so the page ignores it` }];
}

const MAX_WARNINGS = 10;

/** The ids of the questions, settled decisions or workstreams that hold the mistakes. */
function holders(sent: unknown, wrong: Wrong[]): string[] {
  const ids = wrong.flatMap(({ path: [list, i] }) => {
    const entries = isRecord(sent) ? sent[String(list)] : undefined;
    const entry: unknown = Array.isArray(entries) ? entries[Number(i)] : undefined;
    return isRecord(entry) ? [String(entry.id)] : [];
  });
  return [...new Set(ids)];
}

const named = (before: string, ids: string[]) => ids.length ? `${before} ${ids.map((id) => `"${id}"`).join(', ')}` : '';

function lineOf(sent: unknown, same: Wrong[]): string {
  const [first, ...more] = same;
  if (more.length === 0) return worded(sent, first);
  const [, ...others] = holders(sent, same);
  return `${worded(sent, first)} (the same in ${more.length} more place${more.length === 1 ? '' : 's'}${named(', also in', others)})`;
}

const byKind = (all: Wrong[]) =>
  [...Map.groupBy(all, ({ path, message }) => `${path.filter((key) => typeof key !== 'number').join('.')} ${message}`).values()];

/** A line for each kind of mistake, at its first place. Only the ignored fields end in a count, so that no missing file is hidden. */
export function warningLines(sent: unknown, ignored: Wrong[], excerpts: Wrong[]): string[] {
  const kinds = byKind(ignored);
  const rest = kinds.slice(MAX_WARNINGS);
  return [
    ...kinds.slice(0, MAX_WARNINGS).map((same) => lineOf(sent, same)),
    ...rest.length ? [`and ${rest.length} more like these${named(', in', holders(sent, rest.flat()))}`] : [],
    ...byKind(excerpts).map((same) => lineOf(sent, same)),
  ];
}
