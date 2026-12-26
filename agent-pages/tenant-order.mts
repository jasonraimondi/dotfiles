import { join } from 'node:path';
import { InputError } from './http.mts';
import { home, readJson, writeJson } from './store.mts';

const MAX_KEYS = 500;
const MAX_KEY_LENGTH = 200;

export const tenantOrderPath = () => join(home(), 'tenant-order.json');

function isValidKey(value: unknown): value is string {
  return typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_KEY_LENGTH &&
    value.trim() === value &&
    !/[/\x00-\x1f\x7f]/.test(value) &&
    value.toLowerCase() !== 'all';
}

/** Validates an incoming order array from the browser, rejecting malformed or reserved keys. */
export function parseTenantOrder(value: unknown): string[] {
  if (!Array.isArray(value)) throw new InputError('order must be an array');
  if (value.length > MAX_KEYS) throw new InputError(`order has over ${MAX_KEYS} tenants`);
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of value) {
    if (!isValidKey(item)) throw new InputError('invalid tenant key in order');
    if (seen.has(item)) throw new InputError(`duplicate tenant key: ${item}`);
    seen.add(item);
    result.push(item);
  }
  return result;
}

/** Reads the saved tenant key order, ignoring corrupt or invalid entries. */
export function readTenantOrder(): string[] {
  const raw = readJson(tenantOrderPath());
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of raw) {
    if (isValidKey(item) && !seen.has(item)) {
      seen.add(item);
      result.push(item);
    }
    if (result.length >= MAX_KEYS) break;
  }
  return result;
}

/**
 * Merges a visible reorder into the saved order so inactive tenants keep their slots
 * while every key in `submitted` appears in its exact submitted order.
 */
export function mergeTenantOrder(saved: readonly string[], submitted: readonly string[]): string[] {
  const active = new Set(submitted);
  const next = submitted[Symbol.iterator]();
  const merged: string[] = [];
  for (const key of saved) {
    merged.push(active.has(key) ? next.next().value! : key);
  }
  for (const key of next) merged.push(key);
  if (merged.length <= MAX_KEYS) return merged;
  let excess = merged.length - MAX_KEYS;
  const trimmed: string[] = [];
  for (let i = merged.length - 1; i >= 0; i -= 1) {
    if (excess > 0 && !active.has(merged[i])) {
      excess -= 1;
      continue;
    }
    trimmed.push(merged[i]);
  }
  return trimmed.reverse();
}

export function saveTenantOrder(submitted: readonly string[]): string[] {
  const merged = mergeTenantOrder(readTenantOrder(), submitted);
  writeJson(tenantOrderPath(), merged);
  return merged;
}

/** Compares two tenant keys under `order`; saved keys come first in order, else 0 to fall back. */
export function compareTenantOrder(
  aKey: string | undefined,
  bKey: string | undefined,
  order: readonly string[],
): number {
  const aRank = aKey === undefined ? -1 : order.indexOf(aKey);
  const bRank = bKey === undefined ? -1 : order.indexOf(bKey);
  if (aRank !== -1 && bRank !== -1) return aRank - bRank;
  if (aRank !== -1) return -1;
  if (bRank !== -1) return 1;
  return 0;
}
