import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseBrief } from '../agent-pages/ea/brief.mts';

const workstream = (extra: object = {}) => ({ id: 'api', name: 'API', status: 'on-track', headline: 'Runs.', ...extra });
const brief = (...workstreams: unknown[]) => ({ title: 'Brief', asOf: '2026-01-02T03:04:05Z', summary: 'Well.', workstreams });
const draft = { ticket: 'SHOP-1', comment: 'Shipped.', from: 'Todo', to: 'Done' };
const drafted = (extra: object = {}, change: object = {}) =>
  brief(workstream({ questions: [{ id: 'post', question: 'Post it?', draft: { ...draft, ...change }, ...extra }] }));

function refusal(value: unknown): string[] {
  try {
    parseBrief(value);
    return [];
  } catch (err) {
    assert.equal((err as { status?: number }).status, 400, String(err));
    return (err as Error).message.split('\n');
  }
}

test('every mistake of a brief is named at once', () => {
  assert.deepEqual(refusal({
    ...brief(
      workstream({
        status: 'paused',
        headline: ' ',
        context: [],
        images: [{ image: 'a.png' }],
        nextStep: { freeze: 5 },
        tasks: [{ id: 'a', state: 'later', url: 'x' }, 'b'],
        progress: { done: [''], waitingOnOthers: [{ who: 'Sam', asked: 'no' }] },
        actions: [{ id: 'a/b', message: '' }],
        concerns: [{ id: 'risk', level: 'huge', title: 'A risk' }],
        questions: [{ id: 'a/b', images: [], question: 'Go?' }],
        settled: [{ id: 'retry' }],
        sessions: [{ terminal: 't1' }],
        sources: [{ path: 'a.md' }, {}],
        tickets: ['shop-1'],
      }),
      workstream({ id: 'a b', name: 7 }),
    ),
    title: '',
    asOf: 'soon',
  }), [
    'title must be a non-empty string',
    'asOf must be an ISO date and time',
    'workstream "api": status must be one of waiting-on-you, in-progress, blocked, on-track, done',
    'workstream "api": headline must be a non-empty string',
    'workstream "api": images[0].image must be absolute',
    'workstream "api": images[0].label must be a non-empty string',
    'workstream "api": context is only a field of a question: put pictures in images here',
    'workstream "api": nextStep.goal must be a non-empty string',
    'workstream "api": nextStep.doneWhen must be a non-empty string',
    'workstream "api": nextStep.freeze must be a string',
    'workstream "api": tasks[0] ("a").text must be a non-empty string',
    'workstream "api": tasks[0] ("a").state must be one of todo, doing, done, dropped',
    'workstream "api": tasks[0] ("a").url must start with http(s)://',
    'workstream "api": tasks[1] must be an object',
    'workstream "api": progress.done[0] must be a non-empty string',
    'workstream "api": progress.waitingOnOthers[0].text must be a non-empty string',
    'workstream "api": progress.waitingOnOthers[0].asked must be true or false',
    'workstream "api": actions[0].id "a/b" may hold only letters, digits, ".", "_" and "-"',
    'workstream "api": actions[0] ("a/b").text must be a non-empty string',
    'workstream "api": actions[0] ("a/b").message must be a non-empty string',
    'workstream "api": concerns[0] ("risk").level must be one of high, medium, low',
    'workstream "api": concerns[0] ("risk").proposal must be a non-empty string',
    'workstream "api": questions[0].id "a/b" may hold only letters, digits, ".", "_" and "-"',
    'workstream "api": questions[0] ("a/b").options needs 2 to 4 options, not 0',
    'workstream "api": questions[0] ("a/b").images is not a field of a question: put its pictures in context',
    'workstream "api": settled[0] ("retry").decision must be a non-empty string',
    'workstream "api": sessions[0].name must be a non-empty string',
    'workstream "api": sources[0].label must be a non-empty string',
    'workstream "api": sources[0].path must be absolute',
    'workstream "api": sources[1].label must be a non-empty string',
    'workstream "api": sources[1] needs either "path" or "url"',
    'workstream "api": tickets[0] must be the number of a Linear ticket, such as SHOP-131',
    'workstream "api": id "a/b" appears twice',
    'workstreams[1].id "a b" may hold only letters, digits, ".", "_" and "-"',
    'workstream "a b": name must be a non-empty string',
  ]);
});

test('ids used twice and an order of tasks that fails are named with the other mistakes', () => {
  const task = (id: string, ...needs: string[]) => ({ id, text: id, state: 'todo', needs });
  const settled = [{ id: 'x', decision: 'x' }, { id: 'x', decision: 'y' }];
  assert.deepEqual(refusal(brief(
    workstream({ headline: '', tasks: [task('a', 'b'), task('b', 'a'), task('c', 'gone', 'lost')], settled }),
    workstream({ tasks: [task('a', 'gone')], handoff: 'next.md' }),
  )), [
    'workstream "api": headline must be a non-empty string',
    'workstream "api": settled: id "x" appears twice',
    'workstream "api": handoff must be absolute',
    'workstream "api": handoff is only for a workstream with the status done',
    'workstreams: id "api" appears twice',
    'workstream "api": tasks[0] ("a").id is already used in workstream "api"',
    'workstream "api": tasks[2] ("c").needs: no task "gone"',
    'workstream "api": tasks[2] ("c").needs: no task "lost"',
    'workstream "api": tasks[0] ("a").needs: no task "gone"',
    'workstream "api": tasks[0] ("a").needs: a loop, a needs b needs a',
  ]);
});

test('two ids that are missing or blank are not told as one id used twice', () => {
  const twice = (entry: object) => [{ ...entry, id: ' ' }, { ...entry, id: ' ' }];
  const tasks = twice({ text: 'a', state: 'todo' });
  const actions = twice({ text: 'a' });
  assert.deepEqual(refusal(brief(workstream({ tasks, actions }))), ['tasks[0]', 'tasks[1]', 'actions[0]', 'actions[1]']
    .map((at) => `workstream "api": ${at}.id must be a non-empty string`));
});

test('a wrong draft hides no other mistake of its question, and none of its own', () => {
  const at = 'workstream "api": questions[0] ("post")';
  assert.deepEqual(refusal(drafted({ question: '', options: [], multiSelect: false }, { ticket: 'x', comment: 'a\u200bb', to: 'Todo ' })), [
    `${at}.question must be a non-empty string`,
    `${at}.options is not a field of a question with a draft: the server writes the options`,
    `${at}.multiSelect is not a field of a question with a draft`,
    `${at}.draft.ticket must be the number of a Linear ticket, such as SHOP-131`,
    `${at}.draft.comment has characters that do not show or a space that is no ordinary one, so the user could not approve them`,
    `${at}.draft.to must be another state than from`,
  ]);
});

test('a draft is refused unless the user can approve all of it', () => {
  const state = 'must be the name of a state in Linear, such as In Progress';
  const hidden = 'comment has characters that do not show or a space that is no ordinary one, so the user could not approve them';
  for (const [change, message] of [
    [{ ticket: undefined }, 'ticket must be the number of a Linear ticket, such as SHOP-131'],
    [{ comment: ' ' }, 'comment must be a non-empty string'],
    [{ comment: 'x'.repeat(20_001) }, 'comment is over 20,000 characters'],
    [{ comment: 'a\u00a0b' }, hidden],
    [{ comment: 'a\u202eb' }, hidden],
    [{ from: 'In  Progress' }, `from ${state}`],
    [{ to: 'x'.repeat(61) }, `to ${state}`],
    [{ to: 'Do\u200bne' }, `to ${state}`],
    [{ to: null }, 'to must be a non-empty string'],
    [{ from: 'Done' }, 'to must be another state than from'],
  ] as const) {
    assert.deepEqual(refusal(drafted({}, change)), [`workstream "api": questions[0] ("post").draft.${message}`], JSON.stringify(change));
  }
  for (const value of [null, 'x']) {
    assert.deepEqual(refusal(drafted({ draft: value })), ['workstream "api": questions[0] ("post").draft must be an object']);
  }
  assert.deepEqual(refusal(drafted({ options: null })), [
    'workstream "api": questions[0] ("post").options is not a field of a question with a draft: the server writes the options',
  ]);
  assert.deepEqual(refusal(drafted({}, { comment: 'x'.repeat(20_000) + '\r\n' })), []);
});

// `sameWords` compares the JSON of an item with the stored one, so another order would drop the answers of the user.
test('the fields of each item are stored in the order that briefs already have', () => {
  const [ws] = parseBrief(brief(workstream({
    questions: [
      { panel: [{ evidence: ['a'], name: 'sol', answer: 'Yes' }], draft: { to: ' Done', from: 'Todo', comment: 'One\r\ntwo\n', ticket: 'SHOP-1' }, escalated: 'x', question: 'Post it?', id: 'post' },
      { options: [{ recommended: true, label: 'Yes' }, { label: 'No' }], context: [{ highlight: '2', lines: '1-3', path: '/a.ts' }, { code: 'y', label: 'x' }], question: 'Go?', id: 'go', panel: [] },
    ],
    actions: [{ message: 'Hi', text: 'Send it.', id: 'send', images: [] }],
    concerns: [{ proposal: 'Fix it.', title: 'A risk', level: 'low', id: 'risk' }],
    settled: [{ decision: 'Retry.', id: 'retry' }],
  }))).workstreams;
  assert.deepEqual([...ws.questions, ...ws.actions, ...ws.concerns, ...ws.settled!].map((item) => JSON.stringify(item)), [
    '{"id":"post","header":"","question":"Post it?","context":[],"options":['
      + '{"label":"Post and set to Done","description":"Posts exactly this text and changes the state.","recommended":true},'
      + '{"label":"Post only","description":"Posts exactly this text. The state stays as it is.","recommended":false},'
      + '{"label":"Don\'t post","description":"Nothing reaches Linear.","recommended":false}],"multiSelect":false,"escalated":true,'
      + '"panel":[{"name":"sol","answer":"Yes","confidence":"","reason":"","evidence":["a"]}],'
      + '"draft":{"ticket":"SHOP-1","comment":"One\\ntwo","from":"Todo","to":"Done"}}',
    '{"id":"go","header":"","question":"Go?","context":[{"path":"/a.ts","lines":"1-3","highlight":"2"},{"label":"x","code":"y"}],'
      + '"options":[{"label":"Yes","description":"","recommended":true},{"label":"No","description":"","recommended":false}],"multiSelect":false,"escalated":false}',
    '{"id":"send","text":"Send it.","detail":"","command":"","message":"Hi"}',
    '{"id":"risk","level":"low","title":"A risk","detail":"","proposal":"Fix it."}',
    '{"id":"retry","decision":"Retry.","reason":""}',
  ]);
});

test('a brief gets the value of each field that was left out, and loses a field that is unknown', () => {
  const empty = {
    id: 'api', name: 'API', status: 'on-track', headline: 'Runs.', nextStep: null, tasks: [],
    progress: { done: [], inFlight: [], waitingOnOthers: [] }, actions: [], concerns: [], questions: [], sessions: [], sources: [],
  };
  assert.deepEqual(parseBrief({ ...brief(workstream()), pushedAt: '2026-01-02T03:04:06Z' }), brief(empty));
  assert.deepEqual(parseBrief(brief(workstream({ nextStep: null, images: [], settled: [], tickets: [], old: 1 }))), brief(empty));
  assert.deepEqual(parseBrief(brief(workstream({ sources: [{ url: 'HTTPS://a.example', label: 'x', old: 1 }] }))).workstreams[0].sources, [
    { label: 'x', url: 'HTTPS://a.example' },
  ]);
  for (const [value, message] of [
    [null, 'a brief must be an object'],
    [brief(), 'workstreams needs at least one workstream'],
    [{ ...brief(), workstreams: null }, 'workstreams must be an array'],
    [brief(null), 'workstreams[0] must be an object'],
    [brief(workstream({ sources: [{ label: 'x', url: 'https://a.example', path: import.meta.filename }] })), 'workstream "api": sources[0] needs either "path" or "url"'],
    [brief(workstream({ progress: null })), 'workstream "api": progress must be an object'],
    [brief(workstream({ handoff: null, status: 'done' })), 'workstream "api": handoff must be a non-empty string'],
    [brief(workstream({ isTicketCard: 'yes', status: 'done', tickets: ['SHOP-88'] })), 'workstream "api": isTicketCard must be true or false'],
    ...[{ tickets: ['SHOP-88'] }, { status: 'done' }, { status: 'done', tickets: ['SHOP-88'], tasks: [{ id: 'a', text: 'a', state: 'done' }] }].map((changes) =>
      [brief(workstream({ isTicketCard: true, ...changes })), 'workstream "api": isTicketCard is only for a workstream with the status done, a ticket in tickets and no tasks'] as const),
  ] as const) assert.deepEqual(refusal(value), [message]);
});
