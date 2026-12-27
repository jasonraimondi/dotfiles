import { test } from 'node:test';
import assert from 'node:assert/strict';
import { acceptedBlank, isBlank, pastTally, submitLabel } from '../agent-pages/blank.mjs';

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

test('a blank question took its recommendation only in a round submitted under the old rule', () => {
  const accepted = (round: { status: string; blanksStayOpen?: boolean }, escalated = false) =>
    acceptedBlank(round, question(escalated));
  assert.equal(accepted({ status: 'submitted' }), 'Start now');
  assert.equal(accepted({ status: 'submitted' }, true), null);
  assert.equal(accepted({ status: 'submitted', blanksStayOpen: true }), null);
  for (const status of ['open', 'aborted', 'closed']) assert.equal(accepted({ status }), null, status);
});

test('the Submit label says how many answers it sends', () => {
  assert.equal(submitLabel(0, 6), 'Submit 0 of 6 answers');
  assert.equal(submitLabel(4, 6), 'Submit 4 of 6 answers');
  assert.equal(submitLabel(6, 6), 'Submit 6 answers');
  assert.equal(submitLabel(1, 1), 'Submit 1 answer');
});

test('a past round counts what the user decided, and says what the agent did not get', () => {
  const blank = { selected: [], notes: '', unclear: false };
  const picked = { ...blank, selected: ['Wait'] };
  const noted = { ...blank, notes: 'Only in winter.' };
  const unclear = { ...picked, unclear: true };
  const tally = (status: string, ...drafts: object[]) => pastTally({ status, questions: drafts.map((draft) => ({ draft })) });
  assert.equal(tally('submitted', picked, noted, blank), '2 of 3 answered');
  assert.equal(tally('submitted', picked, unclear, blank), '1 of 3 answered, 1 to explain');
  assert.equal(tally('submitted', blank), '0 of 1 answered');
  assert.equal(tally('aborted', picked, blank), '1 of 2 answered, not sent');
  assert.equal(tally('aborted', blank), '0 of 1 answered');
  assert.equal(tally('closed', blank, blank), '2 questions');
  assert.equal(tally('closed', blank), '1 question');
  assert.equal(tally('closed', picked, blank), '1 of 2 answered here');
  assert.equal(tally('submitted'), '');
});
