import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { z } from 'zod';
import { InputError } from '../agent-pages/http.mts';
import { lenient, type Question, strict } from '../agent-pages/question.mts';
import { list, object, parse, readBy } from '../agent-pages/schema.mts';

const yes = { label: 'Yes', recommended: true };
const no = { label: 'No' };
const valid = { id: 'q', question: 'Go?', options: [yes, no] };
const peer = { name: 'opus', answer: 'Yes' };

const readAs = (question: z.ZodType<Question>) => (value: unknown) => parse(object({ questions: list(question) }), { questions: [value] }).questions[0];
const inBrief = readAs(object(strict));
const inRound = readAs(lenient);

function refusal(read: (value: unknown) => unknown, value: unknown): string | null {
  try {
    read(value);
    return null;
  } catch (err) {
    assert.equal((err as { status?: number }).status, 400, String(err));
    return (err as Error).message;
  }
}

const taken = {
  id: 'q', header: '', question: 'Go?', context: [],
  options: [{ label: 'Yes', description: '', recommended: true }, { label: 'No', description: '', recommended: false }],
  multiSelect: false, escalated: false,
};

test('a question gets the value of each field that was left out, and loses a field that is unknown', () => {
  for (const read of [inBrief, inRound]) {
    assert.deepEqual(read({ ...valid, multiselect: true }), taken);
    assert.deepEqual(read({ ...valid, context: [], panel: [] }), taken);
    assert.deepEqual(read({ ...valid, panel: [{ ...peer, confidence: '' }] }), {
      ...taken, panel: [{ ...peer, confidence: '', reason: '', evidence: [] }],
    });
    const full = {
      id: 'q', header: ' Gate ', question: ' Go? ',
      context: [{ path: '/a.ts', lines: '4-8', highlight: '5' }, { label: 'x', code: 'y' }],
      options: [{ label: ' Yes', description: 'a ', recommended: false }, { label: 'No', description: 'b', recommended: true }],
      multiSelect: true, escalated: true,
      panel: [{ ...peer, confidence: 'low', reason: ' r', evidence: ['a.ts:1 '] }],
    };
    assert.deepEqual(read(full), full);
  }
});

test('only a round takes blank text, and an optional field of the wrong type as left out', () => {
  assert.deepEqual(inBrief({ ...valid, header: '  ' }), taken);
  assert.deepEqual(inRound({ ...valid, header: '  ' }), { ...taken, header: '  ' });
  assert.deepEqual(inRound({ ...valid, header: null, multiSelect: 'yes', escalated: 1 }), taken);
  assert.deepEqual(inRound({ ...valid, options: [{ ...yes, description: 5 }, { ...no, recommended: 'no' }] }), taken);
  assert.deepEqual(inRound({ ...valid, id: ' ', question: ' ' }), { ...taken, id: ' ', question: ' ' });
  assert.deepEqual(inRound({ ...valid, panel: [{ ...peer, reason: null, evidence: ['', ' '] }] }).panel, [
    { ...peer, confidence: '', reason: '', evidence: ['', ' '] },
  ]);
});

const without = (key: keyof typeof valid) => ({ ...valid, [key]: undefined });
const four = ['a', 'b', 'c', 'd'].map((label) => ({ label }));

/** The text of a brief, then that of a round where it differs: null when a round takes the value. */
const REFUSED: [value: unknown, brief: string, round?: string | null][] = [
  [null, 'questions[0] must be an object'],
  [undefined, 'questions[0] must be an object'],
  ['q', 'questions[0] must be an object'],
  [[valid], 'questions[0] must be an object'],
  [without('id'), 'questions[0].id must be a non-empty string'],
  [{ ...valid, id: 7 }, 'questions[0].id must be a non-empty string'],
  [{ ...valid, id: '' }, 'questions[0].id must be a non-empty string'],
  [{ ...valid, id: ' ' }, 'questions[0].id must be a non-empty string', null],
  [without('question'), 'questions[0] ("q").question must be a non-empty string'],
  [{ ...valid, question: null }, 'questions[0] ("q").question must be a non-empty string'],
  [{ ...valid, question: '' }, 'questions[0] ("q").question must be a non-empty string'],
  [{ ...valid, question: ' ' }, 'questions[0] ("q").question must be a non-empty string', null],
  [{ ...valid, header: 7 }, 'questions[0] ("q").header must be a string', null],
  [{ ...valid, header: null }, 'questions[0] ("q").header must be a string', null],
  [{ ...valid, multiSelect: 'yes' }, 'questions[0] ("q").multiSelect must be true or false', null],
  [{ ...valid, multiSelect: null }, 'questions[0] ("q").multiSelect must be true or false', null],
  [{ ...valid, escalated: 1 }, 'questions[0] ("q").escalated must be true or false', null],
  [without('options'), 'questions[0] ("q").options needs 2 to 4 options, not 0'],
  [{ ...valid, options: null }, 'questions[0] ("q").options must be an array'],
  [{ ...valid, options: { 0: yes } }, 'questions[0] ("q").options must be an array'],
  [{ ...valid, options: [yes] }, 'questions[0] ("q").options needs 2 to 4 options, not 1'],
  [{ ...valid, options: [yes, ...four] }, 'questions[0] ("q").options needs 2 to 4 options, not 5'],
  [{ ...valid, options: [yes, yes] }, 'questions[0] ("q").options have duplicate labels'],
  [{ ...valid, options: [no, { label: 'Yes' }] }, 'questions[0] ("q").options need exactly one recommended option, not 0'],
  [{ ...valid, options: [yes, { ...no, recommended: true }] }, 'questions[0] ("q").options need exactly one recommended option, not 2'],
  [{ ...valid, options: [yes, 'No'] }, 'questions[0] ("q").options[1] must be an object'],
  [{ ...valid, options: [yes, {}] }, 'questions[0] ("q").options[1].label must be a non-empty string'],
  [{ ...valid, options: [yes, { label: ' ' }] }, 'questions[0] ("q").options[1].label must be a non-empty string', null],
  [{ ...valid, options: [yes, { ...no, description: 5 }] }, 'questions[0] ("q").options[1].description must be a string', null],
  [{ ...valid, options: [yes, { ...no, recommended: 'no' }] }, 'questions[0] ("q").options[1].recommended must be true or false', null],
  [{ ...valid, panel: 'opus' }, 'questions[0] ("q").panel must be an array'],
  [{ ...valid, panel: null }, 'questions[0] ("q").panel must be an array'],
  [{ ...valid, panel: ['opus'] }, 'questions[0] ("q").panel[0] must be an object'],
  [{ ...valid, panel: [{ answer: 'Yes' }] }, 'questions[0] ("q").panel[0].name must be a non-empty string'],
  [{ ...valid, panel: [peer, { name: 'sol' }] }, 'questions[0] ("q").panel[1].answer must be a non-empty string'],
  [{ ...valid, panel: [{ ...peer, confidence: 'sure' }] }, 'questions[0] ("q").panel[0].confidence must be high, medium or low'],
  [{ ...valid, panel: [{ ...peer, confidence: null }] }, 'questions[0] ("q").panel[0].confidence must be high, medium or low'],
  [{ ...valid, panel: [{ ...peer, reason: 5 }] }, 'questions[0] ("q").panel[0].reason must be a string', null],
  [{ ...valid, panel: [{ ...peer, evidence: 'a.ts' }] }, 'questions[0] ("q").panel[0].evidence must be an array'],
  [{ ...valid, panel: [{ ...peer, evidence: [' '] }] }, 'questions[0] ("q").panel[0].evidence[0] must be a non-empty string', null],
  [{ ...valid, panel: [{ ...peer, evidence: ['a', 5] }] },
    'questions[0] ("q").panel[0].evidence[1] must be a non-empty string', 'questions[0] ("q").panel[0].evidence[1] must be a string'],
  [{ ...valid, context: {} }, 'questions[0] ("q").context must be an array'],
  [{ ...valid, context: ['a.ts'] }, 'questions[0] ("q").context[0] must be an object'],
  [{ ...valid, context: [{}] }, 'questions[0] ("q").context[0] needs an absolute "path", both "label" and "code", both "label" and "diff", or "label" with "image", "audio", "video" or "html"'],
  [{ ...valid, context: [{ path: 'a.ts' }] }, 'questions[0] ("q").context[0].path must be absolute'],
  [{ ...valid, context: [{ path: '/a.ts', lines: 'x' }] }, 'questions[0] ("q").context[0].lines must look like "40" or "40-48"'],
  [{ ...valid, context: [{ path: '/a.ts', lines: null }] }, 'questions[0] ("q").context[0].lines must look like "40" or "40-48"'],
  [{ ...valid, context: [{ path: '/a.ts', lines: '0' }] }, 'questions[0] ("q").context[0].lines must be an ascending range of at most 400 lines'],
  [{ ...valid, context: [{ path: '/a.ts', lines: '8-4' }] }, 'questions[0] ("q").context[0].lines must be an ascending range of at most 400 lines'],
  [{ ...valid, context: [{ path: '/a.ts', lines: '1-401' }] }, 'questions[0] ("q").context[0].lines must be an ascending range of at most 400 lines'],
  [{ ...valid, context: [{ path: '/a.ts', highlight: '4,' }] }, 'questions[0] ("q").context[0].highlight must look like "42" or "42,44-45"'],
  [{ ...valid, context: [{ path: '/a.ts', highlight: '1,0' }] }, 'questions[0] ("q").context[0].highlight must have ascending positive line numbers'],
  [{ ...valid, context: [{ path: '/a.ts', highlight: '1,5-4' }] }, 'questions[0] ("q").context[0].highlight must have ascending positive line numbers'],
  [{ ...valid, context: [{ path: '/a.ts', highlight: '1-400,2' }] }, 'questions[0] ("q").context[0].highlight may mark at most 400 lines'],
  [{ ...valid, context: [{ label: 'x', code: 'y' }, { label: 'x', image: '/none.png' }] }, 'questions[0] ("q").context[1].image: no file /none.png'],
];

test('a wrong field is refused with its place and what it must be', () => {
  for (const [value, brief, round = brief] of REFUSED) {
    const sent = JSON.stringify(value);
    assert.equal(refusal(inBrief, value), brief, sent);
    assert.equal(refusal(inRound, value), round, sent);
  }
});

test('every wrong field of a question is named at once', () => {
  const value = {
    header: 7,
    context: [{ path: 'a.ts', lines: 'x', highlight: '0' }, 5],
    options: [{ label: ' ' }, { label: ' ', recommended: 'no' }],
    panel: [{ name: 'opus', confidence: 'sure' }],
  };
  assert.deepEqual(refusal(inBrief, value)?.split('\n'), [
    'questions[0].id must be a non-empty string',
    'questions[0].header must be a string',
    'questions[0].question must be a non-empty string',
    'questions[0].context[0].path must be absolute',
    'questions[0].context[0].lines must look like "40" or "40-48"',
    'questions[0].context[0].highlight must have ascending positive line numbers',
    'questions[0].context[1] must be an object',
    'questions[0].options[0].label must be a non-empty string',
    'questions[0].options[1].label must be a non-empty string',
    'questions[0].options[1].recommended must be true or false',
    'questions[0].panel[0].answer must be a non-empty string',
    'questions[0].panel[0].confidence must be high, medium or low',
  ]);
  // Two labels without text are the same, but that is no fault of its own.
  for (const [read, label] of [[inBrief, ' '], [inRound, '']] as const) {
    assert.deepEqual(refusal(read, { ...valid, options: [{ ...yes, label }, { label }] })?.split('\n'), [
      'questions[0] ("q").options[0].label must be a non-empty string',
      'questions[0] ("q").options[1].label must be a non-empty string',
    ]);
  }
});

test('a fault of our own is not told to the agent as its mistake', () => {
  const fault = new TypeError('a bug');
  const read = (value: unknown): never => {
    throw value === 'wrong' ? new InputError('is wrong') : fault;
  };
  assert.throws(() => parse(list(readBy(read)), ['wrong', 'x']), (err) => err === fault);
});
