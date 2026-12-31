// How the pages read what an agent sends: each function takes a field, or throws an error that names it.
// Only `list` goes on after a mistake, and names those of all its entries.
import { InputError, isRecord } from './http.mts';

export function record(value: unknown, at: string): Record<string, unknown> {
  if (!isRecord(value)) throw new InputError(`${at} must be an object`);
  return value;
}

export function text(from: Record<string, unknown>, key: string, at: string): string {
  const value = from[key];
  if (typeof value !== 'string' || value.trim() === '') {
    throw new InputError(`${at}${key} must be a non-empty string`);
  }
  return value;
}

export function optionalText(from: Record<string, unknown>, key: string, at: string): string {
  const value = from[key];
  if (value === undefined) return '';
  if (typeof value !== 'string') throw new InputError(`${at}${key} must be a string`);
  return value.trim() === '' ? '' : value;
}

export function optionalFlag(from: Record<string, unknown>, key: string, at: string): boolean {
  const value = from[key];
  if (value !== undefined && typeof value !== 'boolean') {
    throw new InputError(`${at}${key} must be true or false`);
  }
  return value === true;
}

export function oneOf<T extends string>(
  from: Record<string, unknown>,
  key: string,
  allowed: readonly T[],
  at: string,
): T {
  const value = allowed.find((a) => a === from[key]);
  if (!value) throw new InputError(`${at}${key} must be one of ${allowed.join(', ')}`);
  return value;
}

export function list<T>(
  from: Record<string, unknown>,
  key: string,
  at: string,
  parse: (entry: unknown, at: string) => T,
): T[] {
  const value = from[key];
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new InputError(`${at}${key} must be an array`);
  const wrong: string[] = [];
  const entries = value.flatMap((entry, i) => {
    try {
      return [parse(entry, `${at}${key}[${i}]`)];
    } catch (err) {
      if (!(err instanceof InputError)) throw err;
      wrong.push(err.message);
      return [];
    }
  });
  if (wrong.length) throw new InputError(wrong.join('\n'));
  return entries;
}

export function line(value: unknown, at: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new InputError(`${at} must be a non-empty string`);
  }
  return value;
}
