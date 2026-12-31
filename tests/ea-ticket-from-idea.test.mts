import assert from 'node:assert/strict';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test, type TestContext } from 'node:test';
import { numbered, takeApproval } from '../agent-pages/ea/server.mts';
import { readTicket, writeTicket } from '../agent-pages/new-ticket.mjs';
import { decision, runFromSkill, startPages, workstream } from './page-harness.mts';
import { fakeLinear, SHOP, turnOn } from './fake-linear.mts';

const IDEA = 'request-1';
const KEY = `${IDEA}/ticket`;
const [CREATE, NOT] = ['Create the ticket', "Don't create"];
const teams = [
  { key: 'SHOP', name: 'Shop', states: ['Backlog', 'Todo'], people: ['Kim Park'] },
  { key: 'WARE', name: 'Warehouse', states: ['Icebox'] },
];
const TICKET = { title: 'Show the size of the pot', team: 'SHOP', state: 'Backlog', person: 'Me', text: 'Shoppers ask how big a pot is.\n\n- Show it **below** the price' };
const drafting = (changes: object = {}, { question = {}, ...extra }: { question?: object; [field: string]: unknown } = {}) => workstream(IDEA, {
  name: 'Pot sizes',
  questions: [{ id: 'ticket', header: 'New ticket', question: 'Create this ticket?', draft: { ...TICKET, teams, ...changes }, ...question }],
  ...extra,
});
/** What a shell hands to `linear`, in each shell that an agent types its commands in. */
function argsIn(file: string): string[][] {
  const shells = [['bash'], ['zsh', '-f'], ['zsh', '-f', '-o', 'rcquotes', '-o', 'shwordsplit']]
    .filter(([shell]) => !spawnSync(shell, ['-c', ':']).error);
  assert.ok(shells.length);
  return shells.map(([shell, ...flags]) => execFileSync(shell,
    [...flags, '-c', `. "$1" && printf '%s\\0' "\${args[@]}"`, 'sh', file], { encoding: 'utf8' }).split('\0').slice(0, -1));
}
/** What `linear api` sends as the title for the printed command: the file as JSON when it parses, and else as a string. */
function titleAsked(refusal: string): unknown {
  const text = readFileSync(/--variable 'title=@([^']+)'/.exec(refusal)![1], 'utf8').trim();
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
const shownOf = (changes: Partial<typeof TICKET> = {}) => writeTicket({ ...TICKET, ...changes });

/** A desk with one saved idea, in a repository that uses Linear unless `isOff`. */
async function setUp(t: TestContext, { isOff = false } = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'ticket-idea-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const linear = await fakeLinear(t, folder);
  const pages = await startPages(t, linear.env);
  const url = await pages.brief('desk', workstream('api', decision));
  const root = new URL('../..', url).href;
  if (!isOff) await turnOn(root, SHOP);
  const dir = pages.folder('desk');
  const send = async (path: string, body: object) => {
    const res = await fetch(`${url}api/${path}`, { method: 'POST', body: JSON.stringify(body) });
    const text = await res.text();
    return { status: res.status, body: res.ok ? JSON.parse(text) : text };
  };
  const brief = () => numbered(join(dir, 'briefs')).at(-1);
  const out = join(dir, '..', 'out');
  mkdirSync(out);
  const cli = (...args: string[]) => new Promise<{ code: number; stderr: string; stdout: string }>((resolve) => {
    execFile(process.execPath, [join(import.meta.dirname, '..', 'agent-pages', 'ea', 'cli.mts'), ...args],
      { env: { ...process.env, AGENT_PAGES_HOME: join(dir, '..', 'home'), AI_NOTEBOOK_PATH: pages.notebook, EA_HANDOVER: '' } },
      (err, stdout, stderr) => resolve({ code: err ? 1 : 0, stderr, stdout }));
  });
  const view = async () => (await fetch(`${url}api/view`)).json();
  const make = (extra: object = {}) =>
    send('message', { key: `ticket-${IDEA}-0`, workstream: IDEA, mode: 'ticket', size: 'complete', text: 'Pot sizes', ...extra });
  assert.equal((await send('message', { key: 'save-the-idea', mode: 'later', text: 'Pot sizes' })).status, 200);
  return {
    linear, pages, url, root, dir, out, send, view, make,
    /** The ideas in the list, each with what its button stands on. */
    ideas: async () => (await view()).saved.map(({ workstream, wish, asks }: any) => [workstream, wish, asks]),
    sent: () => numbered(join(dir, 'submissions')),
    handled: (...handled: number[]) => pages.write('desk', { kind: 'progress', workstream: IDEA, text: 'Read.', handled }),
    save: async (values: object) => (await send('draft', { brief: brief(), key: KEY, picked: [], notes: '', ...values })).status,
    submit: (text: string | null) => send('submit', { brief: brief(), ...(text !== null && { approves: { [KEY]: text } }) }),
    answer: (n: number) => pages.submission('desk', n).submission.workstreams[0].answers[0],
    async approved(n: number, ...flags: string[]) {
      const { code, stderr, stdout } = await cli('approved', dir, String(n), KEY, out, ...flags);
      return { code, stderr, found: stdout ? JSON.parse(stdout) : undefined };
    },
    cli,
  };
}

test('a ticket is one text that gives back each of its parts, also what looks like a part inside the text', () => {
  for (const ticket of [
    TICKET, { ...TICKET, text: '' }, { ...TICKET, title: '' }, { ...TICKET, title: ' Team: WARE ' },
    { ...TICKET, text: '\nTitle: Other\nTeam: WARE\n\n  x' }, { ...TICKET, person: 'kim@example.com' },
  ]) assert.deepEqual(readTicket(writeTicket(ticket)), ticket);
  assert.deepEqual(readTicket('Title: A\nTeam: SHOP\nState: Backlog\nAssigned to: Me'), { title: 'A', team: 'SHOP', state: 'Backlog', person: 'Me', text: '' });
  for (const other of ['', 'Hello', 'Title: A\nTeam: SHOP\nState: Backlog', `${shownOf()}`.replace('Team: ', 'Team '), `x${shownOf()}`]) {
    assert.equal(readTicket(other), undefined, other);
  }
});

describe('a ticket from an idea', { concurrency: 4 }, () => {
  test('a choice saved before the update gives Linear or None', async (t) => {
    for (const [saved, isOn] of [[{ on: true, teams: { [SHOP.id]: SHOP.name } }, true], [{ on: false, teams: {} }, false], [null, false]] as const) {
      const { dir, root, view } = await setUp(t, { isOff: true });
      const home = join(dir, '..', 'home');
      if (saved) {
        await turnOn(root, SHOP);
        const file = readdirSync(home, { recursive: true, encoding: 'utf8' }).find((name) => name.endsWith('linear.json'))!;
        const all = JSON.parse(readFileSync(join(home, file), 'utf8'));
        const [tenant] = Object.keys(all);
        assert.deepEqual(Object.keys(all[tenant]).sort(), ['on', 'teams'], 'the format is that of before');
        writeFileSync(join(home, file), JSON.stringify({ [tenant]: { ...all[tenant], on: saved.on } }));
      }
      assert.equal((await (await fetch(`${root}api/linear`)).json()).on, isOn);
      assert.equal('makeTicket' in (await view()).links, isOn);
    }
  });

  test('without Linear no idea can become a ticket', async (t) => {
    const { make, sent } = await setUp(t, { isOff: true });
    assert.deepEqual(await make(), { status: 409, body: 'this repository makes no tickets in Linear' });
    assert.deepEqual(sent(), [1]);
  });

  test('two taps and two devices make one request, which the idea stays in the list for', async (t) => {
    const { make, sent, ideas, view, pages } = await setUp(t);
    const first = { status: 200, body: { n: 2, workstream: IDEA } };
    assert.deepEqual(await Promise.all([make(), make()]), [first, first]);
    assert.deepEqual(await make({ size: 'short' }), first);
    assert.deepEqual(await make({ key: 'another-key', size: 'short' }), first);
    assert.deepEqual(sent(), [1, 2]);
    const { message, howToAnswer } = pages.submission('desk', 2).submission;
    assert.deepEqual([message.mode, message.size, message.text], ['ticket', 'complete', 'Pot sizes']);
    assert.match(howToAnswer, /draft of a new Linear ticket.*a complete one\. Create nothing/);
    assert.deepEqual([await ideas(), (await view()).offBrief], [[[IDEA, 'asked', 1]], []]);
  });

  test('only a saved idea takes the request, and only with a size', async (t) => {
    const { make, send, sent } = await setUp(t);
    assert.equal((await make({ workstream: 'api' })).status, 409);
    assert.equal((await make({ workstream: null })).status, 400);
    assert.equal((await make({ size: 'huge' })).status, 400);
    assert.equal((await make({ size: undefined })).status, 400);
    assert.equal((await send('message', { key: `start-${IDEA}`, workstream: IDEA, mode: 'auto', text: 'Pot sizes' })).status, 200);
    assert.deepEqual(await make(), { status: 409, body: 'this idea is no longer under Saved for later' });
    assert.deepEqual(sent(), [1, 2]);
  });

  test('the idea is in the list again after "Don\'t create", a dropped draft and no draft, without an EA running', async (t) => {
    const { make, ideas, handled, pages, save, submit, answer, sent } = await setUp(t);
    const api = workstream('api', decision);
    await make();
    await pages.brief('desk', api, drafting());
    await handled(2);
    assert.deepEqual(await ideas(), [[IDEA, 'card', 1]]);
    await save({ picked: [NOT] });
    assert.equal((await submit(null)).status, 200);
    assert.equal('approved' in answer(3), false);
    await pages.brief('desk', api);
    assert.deepEqual(await ideas(), [[IDEA, undefined, 1]]);

    assert.equal((await make({ key: `ticket-${IDEA}-1` })).body.n, 4);
    assert.deepEqual(await ideas(), [[IDEA, 'asked', 2]]);
    await handled(4);
    assert.deepEqual(await ideas(), [[IDEA, undefined, 2]], 'the EA made no draft');

    await make({ key: `ticket-${IDEA}-2` });
    await pages.brief('desk', api, drafting());
    await handled(5);
    await pages.brief('desk', api);
    assert.deepEqual(await ideas(), [[IDEA, undefined, 3]], 'the draft was dropped without an answer');
    assert.deepEqual(sent(), [1, 2, 3, 4, 5]);
  });

  test('what he writes about the draft starts no work, and Start and a build do', async (t) => {
    for (const start of [{ key: `start-${IDEA}`, mode: 'auto' }, { key: 'build-it-now', mode: 'build' }]) {
      const { make, ideas, handled, pages, send, view } = await setUp(t);
      await make();
      await pages.brief('desk', drafting());
      await handled(2);
      assert.equal((await send('message', { key: 'about-the-draft', workstream: IDEA, mode: 'auto', text: 'Use the other team' })).status, 200);
      assert.deepEqual([2, 3].map((n) => pages.submission('desk', n).submission.message.isNew), [false, false]);
      assert.deepEqual(await ideas(), [[IDEA, 'card', 1]]);
      await pages.brief('desk', workstream('api', decision));
      const words = async () => (await view()).saved[0].words.map(({ text, state }: any) => [text, state]);
      assert.deepEqual(await words(), [['Use the other team', 'sent']], 'his words stay in sight without the card');
      await handled(3);
      assert.deepEqual([await ideas(), await words(), (await view()).offBrief], [[[IDEA, undefined, 1]], [['Use the other team', 'acted']], []]);
      await send('message', { ...start, workstream: IDEA, text: 'Pot sizes' });
      assert.deepEqual([await ideas(), pages.submission('desk', 4).submission.message.isNew], [[], true]);
    }
  });

  test('an idea that he had built in his own words is no idea any more, with its card and after it', async (t) => {
    const { make, ideas, handled, pages, send, view } = await setUp(t);
    await make();
    await pages.brief('desk', drafting());
    await handled(2);
    await send('message', { key: 'just-build-it', workstream: IDEA, mode: 'auto', text: 'No ticket needed, just build it' });
    const built = (state: string, status: string) => workstream(IDEA, { status, tasks: [{ id: 'build', text: 'Build it', state }] });
    await pages.brief('desk', built('doing', 'in-progress'));
    await handled(3);
    assert.deepEqual([await ideas(), (await make({ key: `ticket-${IDEA}-1` })).status], [[], 409]);
    await pages.brief('desk', built('done', 'done'));
    await pages.brief('desk', workstream('api', decision));
    assert.deepEqual([await ideas(), (await view()).offBrief.map(({ id }: any) => id)], [[], [IDEA]]);
  });

  test('small work that he asked for in his own words ends the idea without a task, and a card with only a draft does not', async (t) => {
    for (const [card, left] of [
      [workstream(IDEA, { status: 'done' }), []],
      [drafting({}, { status: 'done' }), [[IDEA, undefined, 1]]],
    ] as const) {
      const { make, ideas, handled, pages, send } = await setUp(t);
      await make();
      await pages.brief('desk', drafting());
      await send('message', { key: 'just-do-it', workstream: IDEA, mode: 'auto', text: 'No ticket, just do it' });
      await pages.brief('desk', card);
      await handled(2, 3);
      await pages.brief('desk', workstream('api', decision));
      assert.deepEqual(await ideas(), left);
    }
  });

  test('a card that an idea was folded into is no idea, and an idea stays one', async (t) => {
    const { make, ideas, handled, pages, send, view } = await setUp(t);
    const api = workstream('api', decision);
    const fold = (from: string, into: string) => pages.write('desk', { kind: 'fold', workstream: from, into });
    await make();
    await fold(IDEA, 'api');
    await handled(2);
    assert.deepEqual(await ideas(), []);
    await pages.brief('desk', workstream('other'));
    assert.deepEqual([(await ideas()).filter(([id]: string[]) => id === 'api')], [[]]);

    await send('message', { key: 'second-idea', mode: 'later', text: 'Pot colors' });
    await send('message', { key: 'third-idea', mode: 'later', text: 'Pot colours' });
    await make({ key: 'ticket-of-second', workstream: 'request-3' });
    await pages.brief('desk', api, workstream('request-3', { name: 'Pot colors' }));
    await fold('request-4', 'request-3');
    await pages.brief('desk', api);
    const [idea] = (await view()).saved;
    assert.deepEqual([idea.workstream, idea.text, idea.words.map(({ text }: any) => text)], ['request-3', 'Pot colors', ['Pot colours']]);
  });

  test('once the ticket exists the idea leaves the list, and a done card holds the ticket and no difference', async (t) => {
    const { make, ideas, handled, pages, view } = await setUp(t);
    await make();
    await pages.brief('desk', workstream(IDEA, { status: 'done', tickets: ['SHOP-131'], isTicketCard: true }));
    await handled(2);
    const { workstreams: [card], ticketWork } = await view();
    assert.deepEqual([await ideas(), card.status, card.tickets, card.isTicketCard], [[], 'done', ['SHOP-131'], true]);
    assert.deepEqual(ticketWork, {}, 'he can start the new ticket');
    assert.equal((await make({ key: `ticket-${IDEA}-1` })).status, 409);
    await pages.brief('desk', workstream('api', decision));
    assert.deepEqual(await ideas(), [], 'also after the card left the brief');
  });

  test('a card that only names a ticket leaves it free to start, and no draft or button makes one of it', async (t) => {
    const { pages, view, make } = await setUp(t);
    await make();
    await pages.brief('desk', drafting());
    const card = async (changes = {}) => {
      await pages.brief('desk', workstream(IDEA, { status: 'done', tickets: ['SHOP-131'], ...changes }));
      const { workstreams: [ws], ticketWork } = await view();
      return [ws.isTicketCard, ticketWork];
    };
    assert.deepEqual(await card(), [undefined, { 'SHOP-131': IDEA }]);
    assert.deepEqual(await card({ isTicketCard: true }), [true, {}]);
  });

  test('a card with a ticket takes no draft of a second one', async (t) => {
    const { pages, view } = await setUp(t);
    await assert.rejects(pages.brief('desk', drafting({}, { tickets: ['SHOP-88'] })), /has one already/);
    const { questions: [question] } = drafting() as unknown as { questions: object[] };
    await assert.rejects(pages.brief('desk', drafting({}, { questions: [question, { ...question, id: 'more' }] })), /more than one new ticket/);
    await pages.brief('desk', workstream(IDEA, { tickets: ['SHOP-88'], ...decision }));
    assert.deepEqual((await view()).workstreams[0].tickets, ['SHOP-88']);
  });

  test('the server writes the options, and refuses a draft that he could not approve as it is', async (t) => {
    const { pages, view } = await setUp(t);
    await pages.brief('desk', drafting({ person: undefined }));
    const [question] = (await view()).workstreams[0].questions;
    assert.deepEqual(question.options.map(({ label, recommended }: any) => [label, recommended]), [[CREATE, true], [NOT, false]]);
    assert.deepEqual([question.draft.person, question.escalated], ['Me', true]);
    const bad: [object, RegExp][] = [
      [{ title: ' ' }, /draft\.title/], [{ title: 'x'.repeat(256) }, /255/], [{ title: 'a\nb' }, /one line/], [{ title: 'a\u200bb' }, /do not show/],
      [{ text: 'a\u202eb' }, /do not show/], [{ text: 'x'.repeat(19_001) }, /19,000/],
      [{ team: 'ATL' }, /draft\.team/], [{ state: 'Icebox' }, /draft\.state/], [{ person: 'Lee' }, /draft\.person/], [{ teams: [] }, /draft\.teams/],
    ];
    for (const [changes, why] of bad) await assert.rejects(pages.brief('desk', drafting(changes)), why, JSON.stringify(changes).slice(0, 80));
  });

  test('the approved files hold his title and text, byte for byte, with the team, state and person he picked', async (t) => {
    const { pages, save, submit, approved, answer, out } = await setUp(t);
    await pages.brief('desk', drafting());
    const mine = { title: '--team=SHOP Kim\'s “pot” "sizes" $(id) `x` \\ !! é e\u0301', team: 'WARE', state: 'Icebox', person: 'Nobody', text: '  Mine.  \n\n\ttab' };
    assert.equal(await save({ picked: [CREATE], edit: { text: writeTicket(mine), newer: false } }), 200);
    assert.equal((await submit(writeTicket(mine))).status, 200);
    assert.deepEqual(answer(2).approved, mine);
    const look = await approved(2);
    assert.equal(look.code, 0, look.stderr);
    const { file, argsFile, ...rest } = look.found;
    const { title, team, state, person } = mine;
    assert.deepEqual([rest, readdirSync(out)], [{ title, team, state, person }, []], 'a look takes nothing');
    assert.equal((await approved(2, '--create')).code, 0);
    assert.deepEqual(readFileSync(file), Buffer.from(mine.text));
    for (const args of argsIn(argsFile)) {
      assert.deepEqual(args, [`--title=${mine.title}`, `--description-file=${file}`, '--team=WARE', '--state=Icebox', '--no-use-default-template', '--no-input']);
    }
  });

  test('a person and a state reach the command whole, and no shell runs a part of them', async (t) => {
    const { pages, save, submit, approved } = await setUp(t);
    const states = ["Won't do $(id) `id`", 'In Review'];
    for (const [i, [person, state, assignee]] of ([['Kim Park', states[0], 'Kim Park'], ["Sam O'Lee; id", states[1], "Sam O'Lee; id"], ['Me', states[1], '@me']] as const).entries()) {
      const draft = { title: `Pot ${i}`, person, state, teams: [{ key: 'SHOP', name: 'Shop', states, people: ['Kim Park', "Sam O'Lee; id"] }] };
      await pages.brief('desk', drafting(draft, { question: { question: `Create pot ${i}?` } }));
      await save({ picked: [CREATE] });
      assert.equal((await submit(shownOf({ title: draft.title, person, state }))).status, 200);
      const { found, stderr } = await approved(i + 2, '--create');
      assert.ok(found, stderr);
      for (const args of argsIn(found.argsFile)) assert.deepEqual(args.slice(3, 5), [`--state=${state}`, `--assignee=${assignee}`]);
      await pages.write('desk', { kind: 'progress', workstream: IDEA, text: 'Not created.', handled: [i + 2] });
      await pages.brief('desk', workstream('api', decision));
    }
  });

  test('a folder that is not there leaves the approval as it was', async (t) => {
    const { pages, save, submit, cli, dir, out } = await setUp(t);
    await pages.brief('desk', drafting());
    await save({ picked: [CREATE] });
    await submit(shownOf());
    const later = join(out, 'later');
    for (const flags of [[], ['--create']]) assert.match((await cli('approved', dir, '2', KEY, later, ...flags)).stderr, /no such file or directory/);
    mkdirSync(later);
    assert.equal((await cli('approved', dir, '2', KEY, later, '--create')).code, 0);
  });

  test('the command of the skill creates the ticket from any folder that is not refused before it takes the approval', async (t) => {
    const { pages, save, submit, dir, out } = await setUp(t);
    await pages.brief('desk', drafting({ person: 'Nobody' }));
    await save({ picked: [CREATE] });
    await submit(shownOf({ person: 'Nobody' }));
    const run = (name: string) => {
      const folder = join(out, name);
      mkdirSync(folder);
      return { folder, ...runFromSkill('linear issue create', { dir, submission: 2, key: KEY, folder }) };
    };
    for (const name of ["O'Lee", "it's Kim's", 'a"b', 'a\\b', 'a\nb']) {
      const { args, stderr } = run(name);
      assert.deepEqual(args, []);
      assert.match(stderr, /another folder/);
    }
    const { folder, args, assignSelf, stderr } = run('a $(id) `id` b');
    assert.deepEqual(args, ['issue', 'create', `--title=${TICKET.title}`, `--description-file=${join(folder, `2+${IDEA}+ticket.md`)}`,
      '--team=SHOP', '--state=Backlog', '--no-use-default-template', '--no-input'], stderr);
    assert.equal(assignSelf, 'never', 'no setting of the CLI turns Nobody into him');
  });

  test('the search after a lost reply asks for the exact title, whatever it looks like', async (t) => {
    const { pages, save, submit, approved, handled } = await setUp(t);
    for (const [i, title] of ['"Show the size"', '42', 'true', 'null', '["a"]', 'A \\ and "b"'].entries()) {
      await pages.brief('desk', drafting({ title }, { question: { question: `Create ticket ${i}?` } }));
      await save({ picked: [CREATE] });
      assert.equal((await submit(shownOf({ title }))).status, 200);
      assert.equal((await approved(i + 2, '--create')).code, 0);
      assert.equal(titleAsked((await approved(i + 2)).stderr), title);
      await handled(i + 2);
      await pages.brief('desk', workstream('api', decision));
    }
  });

  test('a title or text that differs by one character from the page is refused, and so is what no team offers', async (t) => {
    const { pages, save, submit, sent } = await setUp(t);
    await pages.brief('desk', drafting());
    await save({ picked: [CREATE] });
    for (const shown of [shownOf({ title: `${TICKET.title}.` }), shownOf({ text: TICKET.text.replace('ask', 'asks') }), shownOf({ state: 'Todo' }), shownOf({ person: 'Nobody' })]) {
      assert.match((await submit(shown)).body, /new ticket is not the one that this page shows/);
    }
    assert.equal((await submit(null)).status, 409);
    const edits: [Partial<typeof TICKET>, RegExp][] = [
      [{ title: ' ' }, /no title/], [{ title: 'a\u200bb' }, /do not show/], [{ team: 'WARE' }, /no longer offers/], [{ person: 'Lee' }, /no longer offers/],
    ];
    for (const [changes, why] of edits) {
      const text = shownOf(changes);
      await save({ picked: [CREATE], edit: { text, newer: false } });
      assert.match((await submit(text.replace('Title:  \n', 'Title: \n'))).body, why);
    }
    assert.equal(await save({ picked: [CREATE], edit: { text: 'No ticket at all', newer: false } }), 400);
    assert.deepEqual(sent(), [1]);
  });

  test('an approval gives its files once, so a create whose reply was lost has no second try', async (t) => {
    const { pages, save, submit, approved, out, view, handled, send, cli, dir } = await setUp(t);
    await pages.brief('desk', drafting());
    await save({ picked: [CREATE] });
    await submit(shownOf());
    const runs = await Promise.all([approved(2, '--create'), approved(2, '--create')]);
    assert.deepEqual(runs.map(({ code }) => code).sort(), [0, 1]);
    assert.throws(() => takeApproval(pages.folder('desk'), 2, KEY, 'x'), /another run has just taken this approval/);
    const refused = async (n: number) => {
      for (const flags of [[], ['--create']]) {
        const { code, stderr } = await approved(n, ...flags);
        assert.deepEqual([code, readdirSync(out).filter((name) => name.startsWith(`${n}+`))], [1, []]);
        assert.match(stderr, /create began already[^]*Create nothing/);
        assert.equal(titleAsked(stderr), TICKET.title, 'it says how to find the ticket');
      }
    };
    await refused(2);
    // He sends the same question again, which does not say that the first try may have worked.
    await save({ picked: [CREATE], edit: { text: shownOf({ title: 'Other' }), newer: false }, reopened: (await view()).sent[KEY].at });
    assert.equal((await submit(shownOf({ title: 'Other' }))).status, 200);
    await refused(3);
    // Neither other words nor another id lets a second create through while nothing says what came of the first.
    await pages.brief('desk', drafting({}, { question: { id: 'again', question: 'The first try failed, and Linear has no such ticket. Create it now?' } }));
    const again = `${IDEA}/again`;
    await save({ key: again, picked: [CREATE] });
    assert.equal((await send('submit', { brief: 3, approves: { [again]: shownOf() } })).status, 200);
    const create = () => cli('approved', dir, '4', again, out, '--create');
    assert.match((await create()).stderr, /create began already on the approval in submission 2[^]*Create nothing/);
    await handled(2);
    await refused(3);
    assert.equal((await create()).code, 0);
    await handled(4);
    assert.match((await cli('approved', dir, '4', again, out)).stderr, /create began already on the approval in submission 4/);
  });

  test('a changed draft ends the approval of the one before', async (t) => {
    const { pages, save, submit, approved } = await setUp(t);
    await pages.brief('desk', drafting());
    await save({ picked: [CREATE] });
    await submit(shownOf());
    await pages.brief('desk', drafting({ title: 'Another title' }));
    const { code, stderr } = await approved(2, '--create');
    assert.equal(code, 1);
    assert.match(stderr, /Create nothing/);
  });

  test('the log says what he approved', async (t) => {
    const { pages, make, save, submit, cli, dir } = await setUp(t);
    await make();
    await pages.brief('desk', drafting());
    await save({ picked: [CREATE] });
    await submit(shownOf());
    const { stdout } = await cli('log', dir);
    assert.match(stdout, /Mode: ticket, complete/);
    assert.match(stdout, /New ticket, approved[^]*Title: Show the size of the pot/);
    assert.equal(existsSync(join(dir, 'submissions', '3.json')), true);
  });
});
