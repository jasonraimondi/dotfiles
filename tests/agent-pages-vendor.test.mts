import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const checkout = join(import.meta.dirname, '..');
const COPIES = {
  'preact.mjs': 'preact/dist/preact.mjs',
  'hooks.mjs': 'preact/hooks/dist/hooks.mjs',
  'htm.mjs': 'htm/dist/htm.mjs',
  'LICENSE-preact': 'preact/LICENSE',
  'LICENSE-htm': 'htm/LICENSE',
};
const installed = existsSync(join(checkout, 'node_modules/preact'));

test('the vendored browser libraries are those of the installed packages', { skip: !installed && !process.env.CI && 'run npm ci first' }, () => {
  for (const [copy, original] of Object.entries(COPIES)) {
    const [served, packaged] = [join('agent-pages/vendor', copy), join('node_modules', original)]
      .map((file) => readFileSync(join(checkout, file), 'utf8'));
    assert.ok(served === packaged, `${copy} differs from ${original}: run npm run vendor`);
  }
});
