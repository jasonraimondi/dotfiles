import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blankEffect, isBlank, submitLabel } from '../agent-pages/blank.mjs';

const question = (escalated: boolean) => ({
  escalated,
  options: [{ label: 'Wait', recommended: false }, { label: 'Start now', recommended: true }],
});

test('a pick, a note and "Explain this" each answer a question, and space alone does not', () => {
  const blank = { selected: [], notes: '', unclear: false };
  assert.equal(isBlank(blank), true);
  assert.equal(isBlank({ ...blank, notes: ' \n' }), true);
  assert.equal(isBlank({ ...blank, selected: ['Wait'] }), false);
  assert.equal(isBlank({ ...blank, notes: 'Why?' }), false);
  assert.equal(isBlank({ ...blank, unclear: true }), false);
});

test('a blank question goes with its recommended option, unless only the user can decide it', () => {
  assert.equal(blankEffect(question(false)), 'Start now');
  assert.equal(blankEffect(question(true)), 'asked again next round');
});

test('the Submit label counts the recommendations that it accepts', () => {
  const label = (open: number, escalated: number) =>
    submitLabel([...Array(open).fill(question(false)), ...Array(escalated).fill(question(true))]);
  assert.equal(label(0, 0), 'Submit');
  assert.equal(label(0, 2), 'Submit');
  assert.equal(label(1, 2), 'Submit, accept 1 recommendation');
  assert.equal(label(12, 0), 'Submit, accept 12 recommendations');
});
