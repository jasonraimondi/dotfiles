import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test, type TestContext } from 'node:test';
import { numbered, putOffItems } from '../agent-pages/ea/server.mts';
import { tenantPath } from '../agent-pages/tenant.mts';
import { questions, settled, startPages, terminal, until, update, workstream } from './page-harness.mts';

const COMMENT = 'Guests can pay with an email address.';
const send = { id: 'send', text: 'Send it.', message: 'Hi' };
const risk = { id: 'risk', level: 'medium', title: 'Risk', proposal: 'Rename it.' };
const SESSION = { terminal: 't-grill', name: 'Menu' };
/** A card with one item of each kind. */
const card = (extra: object = {}) => workstream('shop', { ...questions('gate'), actions: [send], concerns: [risk], ...extra });
const worded = (question: string, extra: object = {}) => card({ questions: [{ ...questions('gate').questions[0], question, ...extra }] });

async function setUp(t: TestContext, ...workstreams: object[]) {
  const pages = await startPages(t);
  const repository = pages.repository('harbour');
  const dir = pages.folder('desk');
  const scratch = join(dir, '..');
  const url = await pages.briefIn(repository, 'desk', ...workstreams);
  const brief = () => numbered(join(dir, 'briefs')).at(-1);
  const post = async (path: string, body: object, headers: Record<string, string> = { origin: new URL(url).origin }) =>
    (await fetch(`${url}api/${path}`, { method: 'POST', headers, body: JSON.stringify({ brief: brief(), ...body }) })).status;
  const get = async (path: string) => (await fetch(new URL(path, url))).json();
  const run = (...args: string[]) => new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
    execFile(process.execPath, [join(import.meta.dirname, '..', 'agent-pages', 'ea', 'cli.mts'), ...args], {
      cwd: repository,
      env: { ...process.env, HOME: pages.userHome, AGENT_PAGES_HOME: join(scratch, 'home'), EA_HANDOVER: '', HC_TERMINAL_ID: '', PATH: `${scratch}:${process.env.PATH}` },
    }, (err, stdout, stderr) => resolve({ code: err ? Number(err.code) : 0, stdout, stderr }));
  });
  return {
    pages, url, dir, scratch, post, get, run,
    push: (...next: object[]) => pages.briefIn(repository, 'desk', ...next),
    /** Pushes as the agent does, and returns the warnings. */
    async pushByCommand(...next: object[]) {
      const file = join(scratch, 'brief.json');
      writeFileSync(file, JSON.stringify({ title: 'Desk', summary: 'All is well.', workstreams: next }));
      const { code, stderr } = await run('brief', dir, file);
      assert.equal(code, 0, stderr);
      return stderr.split('\n').filter((line) => line.startsWith('warning:'));
    },
    later: (key: string, on: unknown = true) => post('later', { key, on }),
    save: (key: string, values: object) => post('draft', { key, picked: [], notes: '', ...values }),
    shown: async (): Promise<string[]> => (await get(`${url}api/view`)).later,
    next: async () => (await run('next', dir)).stdout.split('\n').filter((line) => /open for|put off|start a wait|task/.test(line)),
  };
}

describe('an item that the user put off', { concurrency: 4 }, () => {
  test('leaves every number of the server, and is back in each when he takes it back', async (t) => {
    const { pages, url, later, get, run, shown } = await setUp(t, card({ sessions: [SESSION] }));
    const grill = await pages.round('menu', { questions: questions('q').questions }, undefined, { agentPane: { host: 'herdr', id: SESSION.terminal, label: 'Menu', bin: '/x/herdr-app', raise: ['-b', 'x'] } });
    const root = url.replace(/t\/.*$/, '');
    const cookie = (await fetch(url, { headers: { accept: 'text/html', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' } })).headers.get('set-cookie')!.split(';')[0];
    const numbers = async () => ({
      tab: (await get(`${url}../../api/pages`)).find(({ name }: { name: string }) => name === 'Briefs').waiting,
      circles: (await get(`${root}api/tenants`)).map(({ name, waiting }: { name: string; waiting: number }) => `${name} ${waiting}`),
      list: (await run('list')).stdout.match(/(\d+) waiting/)?.[1],
      isListed: (await run('list', '--open')).stdout !== '',
      fromGrill: (await get(`${root}api/session?id=${grill.split('#')[1]}`)).related[0].status,
      start: (await (await fetch(new URL('/', url), { headers: { accept: 'text/html', cookie } })).text()).replace(/<[^>]*>/g, ' ').match(/(\d+) waiting/)?.[1],
    });
    const counts = (waiting: number, start = waiting) => ({
      tab: waiting,
      circles: [`harbour ${waiting}`, 'shop 1'],
      list: waiting ? `${waiting}` : undefined,
      isListed: waiting > 0,
      fromGrill: waiting ? `${waiting} waiting on you` : 'nothing waits on you',
      start: `${start}`,
    });
    assert.deepEqual(await numbers(), counts(3));
    assert.equal(await later('shop/gate'), 200);
    assert.deepEqual(await numbers(), counts(2));
    assert.equal(await later('shop/send'), 200);
    assert.equal(await later('shop/risk'), 200);
    assert.deepEqual((await shown()).sort(), ['shop/gate', 'shop/risk', 'shop/send']);
    // The first number of the start page is now that of the grill.
    assert.deepEqual(await numbers(), counts(0, 1));
    for (const key of ['shop/gate', 'shop/send', 'shop/risk']) assert.equal(await later(key, false), 200);
    assert.deepEqual(await numbers(), counts(3));
  });

  test('stays put off while it asks the same, also after it was off the brief, and other words end that for good', async (t) => {
    const { url, get, later, push, pushByCommand, shown } = await setUp(t, worded('Ship it?'));
    await later('shop/gate');
    await push(worded('Ship it?', { panel: [{ name: 'peer', answer: 'No' }] }));
    assert.deepEqual(await shown(), ['shop/gate'], 'what another agent says asks nothing else');

    assert.match((await pushByCommand(card({ questions: [] }))).join(), /^warning: "shop\/gate" is off the brief, but the user had put it off.*word for word/);
    assert.deepEqual(await shown(), []);
    assert.deepEqual(await pushByCommand(worded('Ship it?')), [
      'warning: "shop/gate" is on the brief again in the words that the user put off, so it is still under Later and does not wait on him. If you ask it anew, change its words.',
    ]);
    assert.deepEqual(await shown(), ['shop/gate'], 'back with the same words');
    assert.equal((await get(`${url}api/view`)).newsIn, 1, 'and no notification says that it waits');
    assert.deepEqual(await pushByCommand(worded('Ship it?', { panel: [{ name: 'peer', answer: 'Yes' }] })), [], 'said once');

    assert.match((await pushByCommand(worded('Ship it today?'))).join(), /^warning: the user had put off "shop\/gate", and its new words wait on him again/);
    assert.deepEqual(await shown(), []);
    assert.deepEqual(await pushByCommand(worded('Ship it?')), []);
    assert.deepEqual(await shown(), [], 'the old words do not hide it');

    await later('shop/gate');
    await push(card({ questions: [] }));
    await push(worded('Ship it today?'));
    assert.deepEqual(await shown(), [], 'other words after it was off the brief');
  });

  test('is one of a page, on the newest brief, that waits', async (t) => {
    const { post, later, push, save, shown } = await setUp(t, card({ settled }));
    assert.equal(await post('later', { key: 'shop/gate', on: true }, {}), 403);
    assert.equal(await later('shop/gate', 'yes'), 400);
    for (const key of ['shop/nothing', 'shop/settled/gate', 7]) assert.equal(await post('later', { key, on: true }), 404, String(key));
    await push(card({ settled, headline: 'Pushed.' }));
    assert.equal(await post('later', { key: 'shop/gate', on: true, brief: 1 }), 409);
    await save('shop/gate', { notes: 'typed on another device' });
    await save('shop/risk', { picked: ['Agree'] });
    assert.deepEqual([await later('shop/gate'), await later('shop/risk')], [409, 409]);
    assert.deepEqual(await shown(), []);
    await save('shop/send', { notes: 'on Monday' });
    assert.equal(await later('shop/send'), 200, 'a note does no action');
  });

  test('is an answer again once he submits one, and an action with only a note stays put off', async (t) => {
    const { pages, later, save, post, shown } = await setUp(t, card());
    for (const key of ['shop/gate', 'shop/send', 'shop/risk']) await later(key);
    await save('shop/gate', { picked: ['Yes'] });
    await save('shop/send', { notes: 'on Monday' });
    assert.deepEqual((await shown()).sort(), ['shop/gate', 'shop/risk', 'shop/send'], 'a pick moves nothing before he submits it');
    assert.equal(await post('submit', {}), 200);
    assert.deepEqual((await shown()).sort(), ['shop/risk', 'shop/send']);
    const { answers, actions, concerns } = pages.submission('desk').submission.workstreams[0];
    assert.deepEqual([answers[0].selected, actions, concerns], [['Yes'], [{ id: 'send', done: false, notes: 'on Monday' }], []]);
    await save('shop/send', { picked: ['Done'], notes: 'on Monday' });
    assert.equal(await post('submit', {}), 200);
    assert.deepEqual(await shown(), ['shop/risk']);
  });

  test('is put off no more before the agent can claim its answer', async (t) => {
    const { dir, later, save, post, run, shown } = await setUp(t, card());
    await later('shop/gate');
    await later('shop/risk');
    await save('shop/gate', { picked: ['Yes'] });
    const folder = join(dir, 'submissions');
    mkdirSync(folder, { recursive: true });
    chmodSync(folder, 0o555);
    assert.equal(await post('submit', {}), 500);
    chmodSync(folder, 0o755);
    assert.deepEqual(await shown(), ['shop/risk'], 'when the submission cannot be stored yet');
    assert.equal(await post('submit', {}), 200);
    const { workstreams, putOff } = JSON.parse((await run('wait', dir, '--timeout', '0')).stdout);
    assert.deepEqual([workstreams[0].answers.map(({ id }: { id: string }) => id), putOff], [['gate'], ['shop/risk']]);
  });

  test('is skipped when its mark is damaged, and the other marks count', async (t) => {
    const { url, dir, later, push, get, shown } = await setUp(t, card());
    await later('shop/gate');
    const file = join(dir, 'later.json');
    const marks = JSON.parse(readFileSync(file, 'utf8'));
    writeFileSync(file, JSON.stringify({ 'shop/send': { kind: 'action' }, 'shop/risk': { kind: 'concern', item: null }, ...marks }));
    assert.deepEqual(await shown(), ['shop/gate']);
    assert.equal((await get(`${url}../../api/pages`)).find(({ name }: { name: string }) => name === 'Briefs').waiting, 2);
    await push(card({ headline: 'Pushed.' }));
    assert.equal(await later('shop/risk'), 200);
    assert.deepEqual((await shown()).sort(), ['shop/gate', 'shop/risk']);
  });

  test('stops no Submit when its mark is damaged', async (t) => {
    const { pages, dir, later, save, post } = await setUp(t, card());
    await later('shop/risk');
    await save('shop/gate', { picked: ['Yes'] });
    const file = join(dir, 'later.json');
    const marks = JSON.parse(readFileSync(file, 'utf8'));
    marks['shop/risk'].item.context = [null];
    writeFileSync(file, JSON.stringify(marks));
    assert.equal(await post('submit', {}), 200);
    assert.deepEqual(pages.submission('desk').submission.workstreams[0].answers.map(({ selected }: { selected: string[] }) => selected), [['Yes']]);
  });

  test('leaves a Submit without its brief a conflict', async (t) => {
    const { dir, later, save, post } = await setUp(t, card());
    await later('shop/risk');
    await save('shop/gate', { picked: ['Yes'] });
    rmSync(join(dir, 'briefs', '1.json'));
    assert.equal(await post('submit', { brief: 1 }), 409);
  });

  test('is named in the log, once, when its desk is damaged', async (t) => {
    const { dir, scratch, later } = await setUp(t, card());
    await later('shop/gate');
    writeFileSync(join(dir, 'briefs', '1.json'), '{');
    const { mock } = t.mock.method(console, 'error', () => {});
    process.env.AGENT_PAGES_HOME = join(scratch, 'home');
    for (let i = 0; i < 2; i += 1) assert.deepEqual(putOffItems(''), []);
    delete process.env.AGENT_PAGES_HOME;
    const lines = mock.calls.map(({ arguments: [line] }) => String(line)).filter((line) => line.includes(dir));
    assert.equal(lines.length, 1);
    assert.match(lines[0], /^ea: ignoring damaged desk /);
  });

  test('is named to the agent as undecided at its next step, wakes no wait and makes no task ready', async (t) => {
    const tasks = [{ id: 'ship', text: 'Ship', state: 'todo', waitsOn: 'your answer' }];
    const { dir, later, next, run, save, post } = await setUp(t, card({ tasks }));
    const wait = () => run('wait', dir, '--timeout', '0');
    const start = 'do start a wait: items are open and no wait is running';
    const task = 'wait task ship: Ship (waits on your answer)';
    const note = (keys: string) =>
      `note he put off ${keys}: unanswered, so it approves nothing. Keep it on the brief word for word, and do not ask again or remind him`;
    assert.deepEqual(await next(), [start, 'wait 3 open for the user', task]);
    await later('shop/gate');
    assert.deepEqual(await next(), [start, 'wait 2 open for the user', task, note('shop/gate')]);
    assert.equal((await wait()).code, 2);

    await save('shop/risk', { picked: ['Agree'] });
    await post('submit', {});
    assert.deepEqual(JSON.parse((await wait()).stdout).putOff, ['shop/gate']);
    await later('shop/send');
    assert.deepEqual(await next(), [start, task, note('shop/send, shop/gate')]);

    writeFileSync(join(dir, 'briefs', '1.json'), '{');
    writeFileSync(join(dir, 'submissions', '2.json'), readFileSync(join(dir, 'submissions', '1.json')));
    assert.equal(JSON.parse((await wait()).stdout).n, 2, 'a brief that cannot be read loses no answer');
  });

  test('cannot be an approved update, which stands until he clears it, and then posts nothing', async (t) => {
    const { dir, scratch, later, save, post, run, shown } = await setUp(t, workstream('shop', { ...update(COMMENT), concerns: [risk] }));
    const approved = async () => (await run('approved', dir, '1', 'shop/update', scratch)).code;
    const submit = () => post('submit', { approves: { 'shop/update': COMMENT } });
    await save('shop/update', { picked: ['Post only'] });
    assert.equal(await later('shop/update'), 409);
    assert.equal(await submit(), 200);
    assert.equal(await later('shop/update'), 409);
    assert.deepEqual([await approved(), await shown()], [0, []]);

    await save('shop/update', {});
    assert.equal(await later('shop/update'), 200);
    assert.equal(await approved(), 1);
    await save('shop/update', { edit: { text: 'Mine', newer: false } });
    await save('shop/risk', { picked: ['Agree'] });
    assert.equal(await submit(), 200);
    assert.deepEqual([await approved(), await shown()], [1, ['shop/update']]);
    assert.equal(existsSync(join(scratch, '1+shop+update.md')), false);
    assert.equal(JSON.parse(readFileSync(join(dir, 'desk.json'), 'utf8')).drafts['shop/update'].edit.text, 'Mine', 'his text stays');
  });
});

describe('the list of all that the user put off', { concurrency: 4 }, () => {
  /** A harbour with an older and a newer desk, a garden with a brief, and a library with only a grill. */
  async function setUpList(t: TestContext) {
    const pages = await startPages(t);
    const old = await pages.briefIn('/projects/harbour', 'old', card());
    const harbour = await pages.briefIn('/projects/harbour', 'new', workstream('boats', { name: 'Boats', concerns: [risk] }));
    const garden = await pages.briefIn('/projects/garden', 'garden', worded('Water at noon?', { header: 'Watering' }));
    await pages.round('menu', questions('q'), '/projects/library');
    const root = old.replace(/t\/.*$/, '');
    const at = (name: string) => root + tenantPath(`/projects/${name}`);
    const get = async (url: string) => (await fetch(url)).json();
    const post = async (desk: string, path: string, body: object) =>
      assert.equal((await fetch(`${desk}api/${path}`, { method: 'POST', headers: { origin: new URL(root).origin }, body: JSON.stringify({ brief: 1, ...body }) })).status, 200);
    return {
      pages, old, harbour, garden, root, at, get, post,
      later: (desk: string, key: string, on = true) => post(desk, 'later', { key, on }),
      /** The list without the times, which one test checks. */
      groups: async (name = 'harbour') => (await get(`${at(name)}later/api/view`)).groups
        .map(({ items, ...group }: any) => ({ ...group, items: items.map(({ at: _, ...item }: any) => item) })),
      titles: async () => (await get(`${at('harbour')}later/api/view`)).groups.map(({ name, items }: any) => [name, ...items.map(({ title }: any) => title)]),
      tab: async (name = 'harbour') => (await get(`${at(name)}api/pages`)).find((page: { name: string }) => page.name === 'Later'),
    };
  }

  test('has the items of each repository, in the order of the circles, with a link to each and a mark on an older brief', async (t) => {
    const { old, harbour, garden, root, at, get, later, groups, tab } = await setUpList(t);
    assert.deepEqual(await groups(), []);
    await later(garden, 'shop/gate');
    await later(old, 'shop/send');
    await later(harbour, 'boats/risk');
    await later(old, 'shop/gate');
    const link = (desk: string, key: string) => `${new URL(desk).pathname}?later=${encodeURIComponent(key)}#${key.split('/')[0]}`;
    const [gardenRows, harbourRows] = [
      { name: 'garden', items: [{ kind: 'question', title: 'Watering', text: 'Water at noon?', workstream: 'shop', isOld: false, href: link(garden, 'shop/gate') }] },
      { name: 'harbour', items: [
        { kind: 'concern', title: 'Risk', text: 'Rename it.', workstream: 'Boats', isOld: false, href: link(harbour, 'boats/risk') },
        { kind: 'question', title: 'gate', text: 'Question gate?', workstream: 'shop', isOld: true, href: link(old, 'shop/gate') },
        { kind: 'action', title: 'Send it.', text: '', workstream: 'shop', isOld: true, href: link(old, 'shop/send') },
      ] },
    ];
    const keyOf = (name: string) => tenantPath(`/projects/${name}`).split('/')[1];
    const shown = [{ key: keyOf('garden'), ...gardenRows }, { key: keyOf('harbour'), ...harbourRows }];
    for (const name of ['harbour', 'garden', 'library']) {
      assert.deepEqual(await groups(name), shown, name);
      assert.deepEqual(await tab(name), { name: 'Later', href: `${new URL(at(name)).pathname}later/`, waiting: 0, aside: 4 });
    }
    await fetch(`${root}api/tenants/order`, { method: 'POST', body: JSON.stringify({ order: [keyOf('harbour'), keyOf('garden')] }) });
    assert.deepEqual(await groups(), shown.toReversed());
    assert.equal((await fetch(`${root}later/api/view`)).status, 404, 'no list without a tenant');
    assert.deepEqual((await get(`${at('garden')}api/pages`)).map(({ name }: { name: string }) => name), ['Briefs', 'Grills', 'Later']);
  });

  test('adds to no number, and no repository opens on it', async (t) => {
    const { root, old, at, get, later } = await setUpList(t);
    const tenants = async () => (await get(`${root}api/tenants`)).map(({ name, href, waiting }: any) => [name, href, waiting]);
    const before = await tenants();
    assert.deepEqual(before.find(([name]: string[]) => name === 'library'), ['library', new URL(at('library')).pathname, 1]);
    await later(old, 'shop/gate');
    assert.deepEqual(await tenants(), before, 'the item is on an older brief, which no number counts');
    assert.deepEqual((await get(`${at('library')}api/pages`)).map(({ name, waiting }: any) => [name, waiting]), [['Grills', 1], ['Later', 0]]);
  });

  test('loses an item that he takes back or answers, or that the agent asks in other words', async (t) => {
    const { pages, old, garden, later, post, titles, tab } = await setUpList(t);
    for (const key of ['shop/gate', 'shop/risk']) await later(old, key);
    await later(garden, 'shop/gate');
    assert.deepEqual(await titles(), [['garden', 'Watering'], ['harbour', 'Risk', 'gate']]);
    await later(old, 'shop/gate', false);
    assert.deepEqual(await titles(), [['garden', 'Watering'], ['harbour', 'Risk']]);
    await pages.briefIn('/projects/garden', 'garden', worded('Water at dusk?', { header: 'Watering' }));
    assert.deepEqual(await titles(), [['harbour', 'Risk']]);
    await post(old, 'draft', { key: 'shop/risk', picked: ['Agree'], notes: '' });
    assert.deepEqual(await titles(), [['harbour', 'Risk']], 'an answer that is not submitted');
    await post(old, 'submit', {});
    assert.deepEqual([await titles(), (await tab()).aside], [[], 0]);
  });

  test('says when he put an item off, and nothing where the file has no such time', async (t) => {
    const { pages, old, at, get, later } = await setUpList(t);
    for (const key of ['shop/gate', 'shop/send', 'shop/risk']) await later(old, key);
    const file = join(pages.folder('old'), 'later.json');
    const marks = JSON.parse(readFileSync(file, 'utf8'));
    marks['shop/gate'].at = '2025-03-04T05:06:07.000Z';
    delete marks['shop/send'].at;
    marks['shop/risk'].at = 'soon';
    writeFileSync(file, JSON.stringify(marks));
    const [{ items }] = (await get(`${at('harbour')}later/api/view`)).groups;
    assert.deepEqual(items.map(({ title, at }: any) => [title, at]), [['Risk', undefined], ['Send it.', undefined], ['gate', '2025-03-04T05:06:07.000Z']]);
  });

  type Damage = [what: string, desk: 'old' | 'garden', file: string, spoil: (saved: any) => unknown];
  const inCard = (change: object) => (brief: any) => ({ ...brief, workstreams: [{ ...brief.workstreams[0], ...change }] });
  const inMark = (change: object) => (marks: any) => ({ 'shop/gate': { ...marks['shop/gate'], item: { ...marks['shop/gate'].item, ...change } } });
  const damages: Damage[] = [
    ...(['old', 'garden'] as const).flatMap((desk): Damage[] => [
      [`a brief without questions on the desk "${desk}"`, desk, 'briefs/1.json', inCard({ questions: undefined })],
      [`a question without options on the desk "${desk}"`, desk, 'briefs/1.json', inCard({ questions: [{ id: 'gate', question: 'Gate?' }] })],
      [`a mark whose context is no list on the desk "${desk}"`, desk, 'later.json', inMark({ context: 'here' })],
    ]),
    ['a mark whose context holds nothing', 'garden', 'later.json', inMark({ context: [null] })],
    ['a brief that is no JSON', 'garden', 'briefs/1.json', () => undefined],
    ['a task that is nothing', 'garden', 'briefs/1.json', inCard({ tasks: [null] })],
    ['a card without sessions', 'garden', 'briefs/1.json', inCard({ sessions: undefined })],
    ['answers that are nothing', 'garden', 'desk.json', (desk) => ({ ...desk, drafts: null })],
  ];
  for (const [what, desk, file, spoil] of damages) {
    test(`keeps the tabs, the names, the circles and the other rows with ${what}`, async (t) => {
      const { pages, old, harbour, garden, root, at, get, later, titles } = await setUpList(t);
      const menu = await pages.round('orders', questions('q'), '/projects/library', { agentPane: { host: 'herdr', id: 't-menu', label: 'Menu', bin: '/x/herdr-app', raise: ['-b', 'x'] } });
      await later(harbour, 'boats/risk');
      await later(old, 'shop/gate');
      await later(garden, 'shop/gate');
      const cookie = (await fetch(harbour, { headers: { accept: 'text/html', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' } })).headers.get('set-cookie')!.split(';')[0];
      const session = `${root}api/session?id=${new URL(menu).hash.slice(1)}`;
      const path = join(pages.folder(desk), file);
      writeFileSync(path, JSON.stringify(spoil(existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {})) ?? '{');

      const statuses = async () => Promise.all([
        `${at('library')}api/pages`, `${at('garden')}api/pages`, `${root}api/tenants`, session, `${new URL(root).origin}/`,
      ].map(async (url) => (await fetch(url, { headers: { cookie, accept: '*/*' } })).status));
      assert.deepEqual(await statuses(), [200, 200, 200, 200, 200]);
      assert.deepEqual((await get(`${root}api/tenants`)).map(({ name }: { name: string }) => name), ['garden', 'harbour', 'library']);
      assert.deepEqual((await get(`${at('garden')}api/pages`)).map(({ name }: { name: string }) => name), ['Briefs', 'Grills', 'Later']);
      const list = await titles();
      assert.deepEqual(list.find(([name]: string[]) => name === 'harbour').slice(0, 2), ['harbour', 'Risk']);
      if (desk === 'old') assert.deepEqual(list[0], ['garden', 'Watering']);

      const stop = new AbortController();
      t.after(() => stop.abort());
      await (await fetch(`${root}stream`, { signal: stop.signal })).body!.getReader().read();
      pages.herdr.snapshot(terminal('t-menu', '/', null));
      await until(async () => JSON.stringify(await get(session)).includes('"address":"t-menu"'), true);
      assert.deepEqual(await statuses(), [200, 200, 200, 200, 200], 'after a terminal started');
    });
  }
});
