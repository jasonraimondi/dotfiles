// How the pages read what an agent sends: a schema for each kind of field, and errors that name each wrong one.
import { z } from 'zod';
import { InputError } from './http.mts';

export const text = z.string('must be a non-empty string')
  .refine((value) => value.trim() !== '', { error: 'must be a non-empty string', abort: true });
export const optionalText = z.string('must be a string').default('')
  .transform((value) => value.trim() === '' ? '' : value);
export const optionalFlag = z.boolean('must be true or false').default(false);
export const list = <T extends z.ZodType>(entry: T) => z.array(entry, 'must be an array').default([]);
export const object = <T extends z.ZodRawShape>(shape: T) => z.object(shape, 'must be an object');

/** A field that a parser without a schema reads. Its error begins with the rest of the path, or with a space. */
export const readBy = <T,>(read: (value: unknown, at: string) => T) => z.unknown().transform((value, ctx): T => {
  try {
    return read(value, '');
  } catch (err) {
    if (!(err instanceof InputError)) throw err;
    ctx.addIssue(err.message);
    return z.NEVER;
  }
});

/** Throws one error with a line for each wrong field. */
export function parse<T>(schema: z.ZodType<T>, value: unknown, at: string): T {
  const { data, error } = schema.safeParse(value);
  if (!error) return data;
  throw new InputError(error.issues.map(({ path, message }) => {
    const field = path.map((key) => typeof key === 'number' ? `[${key}]` : `.${String(key)}`).join('');
    return `${at}${field}${/^[. ]/.test(message) ? '' : ' '}${message}`;
  }).join('\n'));
}
