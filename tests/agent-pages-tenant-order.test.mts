import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { InputError } from '../agent-pages/http.mts';
import {
  compareTenantOrder,
  mergeTenantOrder,
  parseTenantOrder,
  readTenantOrder,
  saveTenantOrder,
  tenantOrderPath,
} from '../agent-pages/tenant-order.mts';

test('parseTenantOrder accepts unique valid keys and rejects malformed or reserved input', () => {
  assert.deepEqual(parseTenantOrder([]), []);
  assert.deepEqual(parseTenantOrder(['shop-a1b2c3', 'docs-d4e5f6']), ['shop-a1b2c3', 'docs-d4e5f6']);

  const invalid: unknown[] = [
    null,
    'shop-a1b2c3',
    { order: ['shop-a1b2c3'] },
    [123],
    [''],
    ['   '],
    [' shop-a1b2c3'],
    ['all'],
    ['All'],
    ['ALL'],
    ['shop/sub'],
    ['shop\nline'],
    ['a'.repeat(201)],
    ['shop-a1b2c3', 'shop-a1b2c3'],
    Array.from({ length: 501 }, (_, i) => `t-${i}`),
  ];
  for (const bad of invalid) {
    assert.throws(() => parseTenantOrder(bad), InputError, JSON.stringify(bad));
  }
});

test('mergeTenantOrder keeps inactive tenants in their saved slots while applying the exact visible order', () => {
  assert.deepEqual(mergeTenantOrder([], ['c', 'a', 'b']), ['c', 'a', 'b']);
  assert.deepEqual(mergeTenantOrder(['a', 'b', 'c', 'd'], ['d', 'a', 'c']), ['d', 'b', 'a', 'c']);
  assert.deepEqual(mergeTenantOrder(['a', 'b', 'c'], ['e', 'a', 'c']), ['e', 'b', 'a', 'c']);
  assert.deepEqual(mergeTenantOrder(['a', 'b', 'c'], ['d', 'c']), ['a', 'b', 'd', 'c']);
  assert.deepEqual(mergeTenantOrder(['a', 'b'], []), ['a', 'b']);

  const saved = Array.from({ length: 500 }, (_, i) => `old-${i}`);
  const merged = mergeTenantOrder(saved, ['new-1', 'new-2']);
  assert.equal(merged.length, 500);
  assert.ok(merged.includes('new-1') && merged.includes('new-2'));
});

test('compareTenantOrder orders saved keys first and leaves unsaved keys tied for fallback', () => {
  const order = ['shop-111111', 'docs-222222'];
  assert.ok(compareTenantOrder('shop-111111', 'docs-222222', order) < 0);
  assert.ok(compareTenantOrder('docs-222222', 'shop-111111', order) > 0);
  assert.ok(compareTenantOrder('docs-222222', 'atlas-333333', order) < 0);
  assert.ok(compareTenantOrder('atlas-333333', 'shop-111111', order) > 0);
  assert.equal(compareTenantOrder('atlas-333333', 'blog-444444', order), 0);
  assert.ok(compareTenantOrder('shop-111111', undefined, order) < 0);
  assert.equal(compareTenantOrder(undefined, undefined, order), 0);
});

test('saveTenantOrder and readTenantOrder persist atomically and ignore corrupt files', (t) => {
  const scratch = mkdtempSync(join(tmpdir(), 'tenant-order-test-'));
  const prev = process.env.AGENT_PAGES_HOME;
  process.env.AGENT_PAGES_HOME = scratch;
  t.after(() => {
    if (prev === undefined) delete process.env.AGENT_PAGES_HOME;
    else process.env.AGENT_PAGES_HOME = prev;
    rmSync(scratch, { recursive: true, force: true });
  });

  assert.deepEqual(readTenantOrder(), []);
  assert.deepEqual(saveTenantOrder(['shop-111111', 'blog-222222', 'atlas-333333']), ['shop-111111', 'blog-222222', 'atlas-333333']);
  assert.deepEqual(JSON.parse(readFileSync(tenantOrderPath(), 'utf8')), ['shop-111111', 'blog-222222', 'atlas-333333']);
  // Inactive middle tenant keeps its slot when remaining tenants reorder.
  assert.deepEqual(saveTenantOrder(['atlas-333333', 'shop-111111']), ['atlas-333333', 'blog-222222', 'shop-111111']);
  assert.deepEqual(readTenantOrder(), ['atlas-333333', 'blog-222222', 'shop-111111']);

  writeFileSync(tenantOrderPath(), 'not-json{');
  assert.deepEqual(readTenantOrder(), []);

  writeFileSync(tenantOrderPath(), JSON.stringify(['ok-1', 'all', 42, 'ok-1', 'bad/key', 'ok-2']));
  assert.deepEqual(readTenantOrder(), ['ok-1', 'ok-2']);
});
