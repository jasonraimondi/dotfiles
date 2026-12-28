import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { claimClose, type Exec, isTrusted, type LaunchDesk, Launcher } from '../agent-pages/ea/launch.mts';
import { dirId } from '../agent-pages/store.mts';
import { type Pages, startPages, until } from './page-harness.mts';

type Fake = { address: string; status: { state: string } | null; program: string; labels: Record<string, string>; records?: object };
const DAY = 24 * 60 * 60_000;

/** A home, a notebook, a trusted repository and a desk, with a Herdr that keeps its terminals in memory. */
function setUp(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'ea-launch-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const [home, notebook, tenant, dir, pagesHome] = ['user', 'notebook', 'code/shop', 'desk', 'home'].map((name) => {
    const folder = join(root, name);
    mkdirSync(folder, { recursive: true });
    return folder;
  });
  const before = { ...process.env };
  t.after(() => {
    for (const key of ['HOME', 'AI_NOTEBOOK_PATH', 'AGENT_PAGES_HOME']) process.env[key] = before[key];
    if (before.AI_NOTEBOOK_PATH === undefined) delete process.env.AI_NOTEBOOK_PATH;
    if (before.AGENT_PAGES_HOME === undefined) delete process.env.AGENT_PAGES_HOME;
  });
  Object.assign(process.env, { HOME: home, AI_NOTEBOOK_PATH: notebook, AGENT_PAGES_HOME: pagesHome });
  const trust = (projects: object | string) =>
    writeFileSync(join(home, '.claude.json'), typeof projects === 'string' ? projects : JSON.stringify({ projects }));
  trust({ [tenant]: { hasTrustDialogAccepted: true } });
  mkdirSync(join(dir, 'briefs'));
  writeFileSync(join(dir, 'briefs', '1.json'), '{}');

  const id = dirId(dir);
  const terminals = new Map<string, Fake>();
  const calls: string[][] = [];
  const herdr = {
    terminals,
    calls,
    runs: () => calls.filter(([command]) => command === 'run'),
    spaces: '{"spaces":[]}',
    /** Gives an answer in place of the usual one, or nothing to go on. */
    instead: (_args: string[]): Awaited<ReturnType<Exec>> | undefined => undefined,
    afterRun: async () => {},
  };
  const ok = (value: unknown) => ({ code: 0, stdout: JSON.stringify(value), stderr: '' });
  const refused = (code: number, kind: string, message: string) => ({ code, stdout: '', stderr: JSON.stringify({ error: { kind, message } }) });
  const exec: Exec = async (bin, args) => {
    if (bin === 'herdr-app') return { code: 0, stdout: herdr.spaces, stderr: '' };
    calls.push(args);
    await new Promise((resolve) => setTimeout(resolve, 5));
    const other = herdr.instead(args);
    if (other) return other;
    const shown = (f: Fake) => ({ address: f.address, state: 'live', status: f.status, foreground: { name: f.program }, labels: f.labels, records: f.records });
    const valueOf = (name: string) => args.flatMap((arg, i) => (arg === name ? [args[i + 1]] : []));
    if (args[0] === 'ls') {
      return ok({ terminals: [...terminals.values()].filter((f) => valueOf('--label').every((l) => `ea.desk=${f.labels['ea.desk']}` === l)).map(shown) });
    }
    if (args[0] === 'run') {
      if ([...terminals.values()].some((f) => f.labels.name === valueOf('--name')[0])) return refused(1, 'name_taken', 'taken');
      const address = `t${terminals.size + 100}`;
      const labels = Object.fromEntries(valueOf('--label').map((l) => l.split('=')));
      terminals.set(address, { address, status: null, program: 'zsh', labels: { ...labels, name: valueOf('--name')[0] } });
      await herdr.afterRun();
      return ok({ address });
    }
    const found = terminals.get(args[1]);
    if (!found) return refused(3, 'not_found', 'none');
    if (args[0] === 'kill') terminals.delete(args[1]);
    return ok(shown(found));
  };
  const desk: LaunchDesk = { dir, tenant };
  let idle = true;
  const make = (options: { quietMs?: number; find?: (name: string) => string | undefined } = {}) => new Launcher({
    desk: (asked) => (asked === id ? desk : undefined),
    ids: () => [id],
    isIdle: () => idle,
    onChange: () => {},
    exec,
    find: (name) => name,
    ...options,
  });
  /** A wait of this process, as if it ran in `terminal`. */
  const waitIn = (terminal?: string) => {
    const folder = join(pagesHome, 'waiters', id);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, `${process.pid}.json`), JSON.stringify({
      startedAt: new Date().toISOString(), ...(terminal && { agentPane: { host: 'herdr', id: terminal, label: 'x', raise: [] } }),
    }));
    return () => rmSync(folder, { recursive: true, force: true });
  };
  const pane = (address: string, host: 'herdr' | 'rex' = 'herdr') => ({ host, id: address, label: `${host} ${address}`, raise: [] });
  const age = (ms: number) => {
    const at = new Date(Date.now() - ms);
    for (const folder of ['', 'briefs', 'submissions']) {
      if (!existsSync(join(dir, folder))) continue;
      for (const f of readdirSync(join(dir, folder), { withFileTypes: true })) if (f.isFile()) utimesSync(join(dir, folder, f.name), at, at);
    }
    const launch = JSON.parse(readFileSync(join(dir, 'ea.json'), 'utf8'));
    writeFileSync(join(dir, 'ea.json'), JSON.stringify({ ...launch, at: at.toISOString() }));
  };
  return { root, home, notebook, tenant, dir, id, desk, herdr, terminals, make, waitIn, pane, trust, age, setIdle: (now: boolean) => { idle = now; } };
}

test('two starts at once run one program, with only values that the server made', async (t) => {
  const { make, id, dir, tenant, herdr } = setUp(t);
  const launcher = make();
  const states = await Promise.all([launcher.start(id), launcher.start(id), launcher.start(id)]);
  assert.deepEqual(states.map((s) => s.state), ['starting', 'starting', 'starting']);
  assert.equal(herdr.runs().length, 1);
  const [args] = herdr.runs();
  const space = args.find((arg) => arg.startsWith('herdr.space='))!;
  assert.match(space, /^herdr\.space=sp[0-9a-f]{32}$/);
  assert.deepEqual(args, [
    'run', '--bg', '--json', '--no-parent', '--name', `ea-${id}`, '--label', `ea.desk=${id}`, '--label', 'ea.by=page',
    '--label', space, '--cwd', tenant, '--', '/bin/zsh', '-lc', 'exec "$0" "$1"', 'claude',
    `/ea The Briefs page started you for the desk '${dir}'. The user wrote there, so begin with ea-page next on it.`,
  ]);
});

test('an EA that waits, works, asks or failed is open, wherever it was started', async (t) => {
  const { make, id, desk, herdr, terminals, waitIn, pane } = setUp(t);
  const launcher = make();
  const stop = waitIn();
  assert.equal((await launcher.start(id)).state, 'waiting');
  stop();
  desk.agentPane = pane('t5');
  for (const [status, state] of [['working', 'working'], ['blocked', 'stuck'], ['error', 'stuck'], ['idle', 'stuck'], ['done', 'stuck']]) {
    terminals.set('t5', { address: 't5', status: { state: status }, program: 'claude', labels: {} });
    assert.equal((await launcher.start(id)).state, state, status);
  }
  terminals.set('t5', { address: 't5', status: null, program: 'some-agent', labels: {} });
  assert.equal((await launcher.start(id)).canStart, false, 'a program that reports no status');
  assert.deepEqual(herdr.runs(), []);
});

test('an EA that ended gives way to a new one, also when its terminal is back at the shell', async (t) => {
  for (const program of [null, 'zsh']) {
    const { make, id, desk, herdr, terminals, pane } = setUp(t);
    desk.agentPane = pane('t5');
    if (program) terminals.set('t5', { address: 't5', status: null, program, labels: {} });
    assert.equal((await make().start(id)).state, 'starting');
    assert.equal(herdr.runs().length, 1);
  }
});

test('nothing starts while Herdr is missing, slow, failing or unclear, or cannot know the terminal', async (t) => {
  const { make, id, desk, herdr, pane } = setUp(t);
  assert.equal((await make({ find: () => undefined }).start(id)).state, 'unknown');
  for (const answer of [{ code: null, stdout: '', stderr: '' }, { code: 1, stdout: '', stderr: '' }, { code: 0, stdout: 'what?', stderr: '' }, { code: 0, stdout: '{}', stderr: '' }]) {
    herdr.instead = () => answer;
    const state = await make().start(id);
    assert.equal(state.state, 'unknown');
    assert.match(state.text, /started none. What you send is kept/);
  }
  desk.agentPane = pane('t5');
  herdr.instead = ([command]) => (command === 'get' ? { code: null, stdout: '', stderr: '' } : undefined);
  assert.equal((await make().start(id)).state, 'unknown', 'only the recorded terminal is unclear');
  herdr.instead = () => undefined;
  desk.agentPane = pane('b1', 'rex');
  assert.equal((await make().start(id)).state, 'unknown', 'a terminal outside Herdr');
  assert.deepEqual(herdr.runs(), []);
});

test('a start that Herdr refuses says why, and can be tried again', async (t) => {
  const { make, id, herdr } = setUp(t);
  const launcher = make();
  herdr.instead = ([command]) => (command === 'run' ? { code: 1, stdout: '', stderr: '{"error":{"kind":"spawn_failed","message":"no such program"}}' } : undefined);
  const failed = await launcher.start(id);
  assert.equal(failed.state, 'failed');
  assert.match(failed.text, /no such program/);
  assert.equal((await make().look(id)).state, 'failed', 'also after the server starts again');
  herdr.instead = () => undefined;
  assert.equal((await launcher.start(id)).state, 'starting');
  assert.equal((await make({ find: (name) => (name === 'claude' ? undefined : name) }).start(id)).state, 'starting');
  assert.equal(herdr.runs().length, 2);
});

test('a server that starts again in the middle of a start finds the terminal and starts no second one', async (t) => {
  const { make, id, dir, herdr, terminals, waitIn } = setUp(t);
  let reached = () => {};
  const isRunning = new Promise<void>((resolve) => { reached = resolve; });
  herdr.afterRun = () => { reached(); return new Promise(() => {}); };
  void make().start(id);
  await isRunning;
  const next = make();
  assert.equal((await next.start(id)).state, 'starting');
  assert.equal(herdr.runs().length, 1);
  waitIn([...terminals.keys()][0]);
  assert.equal((await next.look(id)).state, 'waiting');
  assert.ok(JSON.parse(readFileSync(join(dir, 'ea.json'), 'utf8')).upAt, 'it knows the terminal as its own');
});

test('a start that was cut off before Herdr had it is told as such', async (t) => {
  const { make, id, dir } = setUp(t);
  writeFileSync(join(dir, 'ea.json'), JSON.stringify({ at: new Date().toISOString() }));
  const state = await make().look(id);
  assert.equal(state.state, 'failed');
  assert.equal(state.canStart, true);
});

test('a name that is taken is the EA when it has the label of the desk, and else a reason', async (t) => {
  const { make, id, herdr, terminals } = setUp(t);
  terminals.set('t7', { address: 't7', status: null, program: 'vim', labels: { name: `ea-${id}` } });
  const failed = await make().start(id);
  assert.equal(failed.state, 'failed');
  assert.match(failed.text, new RegExp(`has the name ea-${id}`));

  terminals.get('t7')!.labels['ea.desk'] = id;
  let asked = 0;
  // Its label comes into sight only after the first look.
  herdr.instead = ([command]) => (command === 'ls' && ++asked === 1 ? { code: 0, stdout: '{"terminals":[]}', stderr: '' } : undefined);
  assert.equal((await make().start(id)).state, 'starting');
  assert.equal(terminals.size, 1);
});

test('started means that it waits for messages: before that it is starting, stuck on a prompt, slow or gone', async (t) => {
  const { make, id, dir, terminals, waitIn, age } = setUp(t);
  const launcher = make();
  await launcher.start(id);
  const [own] = terminals.values();
  Object.assign(own, { program: 'claude', status: { state: 'working' } });
  assert.equal((await launcher.look(id)).state, 'starting');
  own.status = { state: 'blocked' };
  assert.match((await launcher.look(id)).text, /waits on a prompt/);
  own.status = { state: 'working' };
  age(5 * 60_000);
  assert.match((await launcher.look(id)).text, /5 minutes after its start/);

  const stop = waitIn(own.address);
  assert.equal((await launcher.look(id)).state, 'waiting');
  stop();
  assert.equal((await launcher.look(id)).state, 'working');
  Object.assign(own, { program: 'zsh', status: null });
  assert.match((await launcher.look(id)).text, /Close that tab/);
  terminals.clear();
  assert.equal((await launcher.look(id)).state, 'none');

  rmSync(join(dir, 'ea.json'));
  await launcher.start(id);
  terminals.clear();
  assert.match((await launcher.look(id)).text, /ended before it was ready/);
});

test('only a folder that Claude Code trusts starts an EA, and a trust record that cannot be read trusts none', async (t) => {
  const { root, home, tenant, make, id, herdr, trust } = setUp(t);
  const yes = { hasTrustDialogAccepted: true };
  for (const projects of [{}, { [tenant]: { hasTrustDialogAccepted: false } }, { [`${tenant}-2`]: yes }, '{ "projects": {', '[]']) {
    trust(projects);
    const state = await make().start(id);
    assert.equal(state.state, 'refused', JSON.stringify(projects));
    assert.match(state.text, /Open Claude Code there once/);
  }
  rmSync(join(home, '.claude.json'));
  assert.equal((await make().start(id)).state, 'refused');
  assert.deepEqual(herdr.runs(), []);

  trust({ [join(root, 'code')]: yes });
  assert.equal(isTrusted(tenant), true, 'a folder above is trusted');
  trust({ [home]: yes });
  assert.equal(isTrusted(join(home, 'code')), false, 'the trust of the home folder holds for one session');
  trust({ [tenant]: yes });
  const before = readFileSync(join(home, '.claude.json'), 'utf8');
  await make().start(id);
  assert.equal(readFileSync(join(home, '.claude.json'), 'utf8'), before);
});

test('no EA starts in the home folder, in the notebook, in a folder that is gone, or without a tenant', async (t) => {
  const { root, home, notebook, make, id, desk, herdr, trust } = setUp(t);
  trust({ [root]: { hasTrustDialogAccepted: true } });
  mkdirSync(join(notebook, 'topics'));
  for (const [tenant, why] of [
    [home, /home folder/], [root, /home folder/], [notebook, /notebook/], [join(notebook, 'topics'), /notebook/], [join(root, 'gone'), /is gone/], [undefined, /which repository/],
  ] as const) {
    desk.tenant = tenant;
    const state = await make().start(id);
    assert.equal(state.state, 'refused', tenant);
    assert.match(state.text, why);
  }
  desk.tenant = join(root, 'code/shop');
  delete process.env.AI_NOTEBOOK_PATH;
  assert.equal((await make().start(id)).state, 'refused', 'the notebook is not known');
  assert.deepEqual(herdr.runs(), []);
});

test('an EA opens in the space with the name of the repository, else in one in its folder, and never on another machine', async (t) => {
  const { make, id, dir, tenant, herdr, terminals } = setUp(t);
  const space = (id: string, name: string, folder: string, machine: string | null = null) => ({ id, name, folder, machine });
  for (const [spaces, expected] of [
    [[space('a', 'other', '/x'), space('b', 'here', tenant), space('c', 'shop', '/y')], 'c'],
    [[space('a', 'shop', '/x', 'far'), space('b', 'here', tenant)], 'b'],
    [[space('a', 'shop', '/x', 'far')], undefined],
  ] as const) {
    herdr.spaces = JSON.stringify({ spaces });
    rmSync(join(dir, 'ea.json'), { force: true });
    terminals.clear();
    await make().start(id);
    const label = herdr.runs().at(-1)!.find((arg) => arg.startsWith('herdr.space='))!;
    if (expected) assert.equal(label, `herdr.space=${expected}`);
    else assert.match(label, /=sp[0-9a-f]{32}$/);
  }
});

/** An EA that the page started, that waits, and whose desk has been quiet for two days. */
async function quietEa(t: TestContext) {
  const set = setUp(t);
  const launcher = set.make();
  await launcher.start(set.id);
  const [own] = set.terminals.values();
  Object.assign(own, { program: 'claude', status: { state: 'working' } });
  set.waitIn(own.address);
  await launcher.look(set.id);
  set.age(2 * DAY);
  return { ...set, launcher, own, isAsked: () => existsSync(join(set.dir, 'close.json')) };
}

test('a quiet EA that the page started is asked once, agrees, and its terminal ends', async (t) => {
  const { launcher, id, dir, own, isAsked, terminals, herdr, waitIn } = await quietEa(t);
  await launcher.askQuietOnes();
  assert.ok(isAsked());
  assert.equal(claimClose(dir, 't1'), null, 'a wait in another terminal does not get it');
  const asked = claimClose(dir, own.address)!;
  assert.match(String(asked.howToAnswer), /nothing has happened on its desk for 24 hours, .*ea-page close/);
  assert.equal(claimClose(dir, own.address), null, 'only one wait gets it');
  await launcher.askQuietOnes();
  assert.equal(isAsked(), false, 'it is not asked again for a day');

  waitIn()();
  await assert.rejects(launcher.close(id, 't1'), /did not ask this terminal/);
  const { ended } = await launcher.close(id, own.address);
  assert.equal(terminals.size, 1, 'the command that agreed gets its answer first');
  const next = launcher.start(id);
  await ended;
  assert.deepEqual(herdr.calls.filter(([c]) => c === 'kill' || c === 'rm'), [['kill', own.address, '--json'], ['rm', own.address, '--json']]);
  assert.equal((await next).state, 'starting', 'a start in the meantime waits for the end, and then runs');
  assert.equal(herdr.runs().length, 2);
});

test('an EA is not asked to end while something is left to do, before a day, without its wait, or when it is not the page\'s own', async (t) => {
  for (const [what, change] of Object.entries<(set: Awaited<ReturnType<typeof quietEa>>) => void>({
    'work left': ({ setIdle }) => setIdle(false),
    'less than a day': ({ age }) => age(DAY - 60_000),
    'a draft of today': ({ dir }) => writeFileSync(join(dir, 'desk.json'), '{}'),
    'no wait': ({ waitIn }) => waitIn()(),
    'a wait elsewhere': ({ waitIn }) => { waitIn('t1'); },
    'no label': ({ own }) => { own.labels = {}; },
    'the label of another desk': ({ own }) => { own.labels['ea.desk'] = 'x'; },
    'started by the user': ({ dir }) => rmSync(join(dir, 'ea.json')),
    'Herdr is silent': ({ herdr }) => { herdr.instead = () => ({ code: null, stdout: '', stderr: '' }); },
  })) {
    const set = await quietEa(t);
    change(set);
    await set.launcher.askQuietOnes();
    assert.equal(set.isAsked(), false, what);
  }
});

test('an EA that agreed stays when something came up since it was asked', async (t) => {
  for (const [what, change] of Object.entries<(set: Awaited<ReturnType<typeof quietEa>>) => void>({
    'work left': ({ setIdle }) => setIdle(false),
    'a change on the desk': ({ dir }) => writeFileSync(join(dir, 'desk.json'), '{}'),
    'something runs': ({ own }) => { own.records = { a: { state: 'working' } }; },
    'no label': ({ own }) => { delete own.labels['ea.by']; },
    'Herdr is silent': ({ herdr }) => { herdr.instead = () => ({ code: null, stdout: '', stderr: '' }); },
  })) {
    const set = await quietEa(t);
    await set.launcher.askQuietOnes();
    claimClose(set.dir, set.own.address);
    // A file system can round the time of a change down to that of the request.
    await new Promise((resolve) => setTimeout(resolve, 5));
    change(set);
    await assert.rejects(set.launcher.close(set.id, set.own.address), /stays open/, what);
    assert.equal(set.terminals.size, 1, what);
  }
});

test('a message after the request takes the request back, also in the second before the end', async (t) => {
  const early = await quietEa(t);
  await early.launcher.askQuietOnes();
  await new Promise((resolve) => setTimeout(resolve, 5));
  writeFileSync(join(early.dir, 'desk.json'), '{}');
  assert.equal(claimClose(early.dir, early.own.address), null);
  assert.equal(early.isAsked(), false);

  const late = await quietEa(t);
  await late.launcher.askQuietOnes();
  claimClose(late.dir, late.own.address);
  t.mock.method(console, 'error', () => {});
  const { ended } = await late.launcher.close(late.id, late.own.address);
  writeFileSync(join(late.dir, 'desk.json'), '{}');
  await assert.rejects(ended, /something changed/);
  assert.equal(late.terminals.size, 1);
});

const SECRET = 'words of the user; $(touch /tmp/x) --label ea.by=me';
const send = (url: string, body: object, headers: Record<string, string> = { origin: new URL(url).origin }) =>
  fetch(`${url}api/message`, { method: 'POST', headers, body: JSON.stringify({ key: 'key-0000001', mode: 'auto', text: SECRET, ...body }) });
const ws = { id: 'api', name: 'API', status: 'on-track', headline: 'Fine.' };
const stateOf = async (url: string) => (await (await fetch(`${url}api/ea`)).json()).state;

/** The address of the page for a tenant that has only a grill. */
async function withoutBrief(pages: Pages, tenant: string): Promise<string> {
  const grill = await pages.round(`grill-${basename(tenant)}`, { questions: [{ id: 'q', question: 'Which?', options: [{ label: 'A', recommended: true }, { label: 'B' }] }] }, tenant);
  return (await fetch(`${grill.split('#')[0]}ea/`)).url;
}

test('a message starts one EA, whose arguments hold nothing of the message', async (t) => {
  const pages = await startPages(t);
  const url = await pages.briefIn(pages.repository('shop'), 'desk', ws);
  assert.equal(await stateOf(url), 'none');
  await Promise.all(['key-0000001', 'key-0000002', 'key-0000003'].map((key) => send(url, { key })));
  await until(() => pages.herdr.runs().length, 1);
  await until(() => stateOf(url), 'starting');
  await send(url, { key: 'key-0000004' });
  const body = JSON.stringify({ command: 'evil', path: '/evil', prompt: 'evil', tenant: '/evil' });
  await fetch(`${url}api/start`, { method: 'POST', headers: { origin: new URL(url).origin }, body });
  const runs = pages.herdr.runs();
  assert.equal(runs.length, 1);
  assert.doesNotMatch(runs[0].join(' '), /words|touch|evil|ea\.by=me/);
});

test('a message is kept when the start fails, and the page can try again', async (t) => {
  const pages = await startPages(t);
  const url = await pages.briefIn(pages.repository('shop'), 'desk', ws);
  pages.herdr.refuseRuns('no room');
  assert.equal((await send(url, {})).status, 200);
  await until(() => stateOf(url), 'failed');
  assert.equal(pages.submission('desk').submission.message.text, SECRET);
  pages.herdr.refuseRuns(null);
  const again = await fetch(`${url}api/start`, { method: 'POST', headers: { origin: new URL(url).origin } });
  assert.equal((await again.json()).state, 'starting');
});

test('a start needs the token and the origin of the page, and the cookie of the start page does not help', async (t) => {
  const pages = await startPages(t);
  const url = await pages.briefIn(pages.repository('shop'), 'desk', ws);
  const { origin, pathname } = new URL(url);
  const start = (at: string, headers: Record<string, string>) => fetch(at, { method: 'POST', headers }).then((res) => res.status);
  assert.equal(await start(`${url}api/start`, {}), 403);
  assert.equal(await start(`${url}api/start`, { origin: 'http://evil.example' }), 403);
  assert.equal(await start(`${url}api/start`, { origin: 'null' }), 403);
  const cookie = (await fetch(url, { headers: { accept: 'text/html' } })).headers.get('set-cookie')!.split(';')[0];
  assert.equal((await fetch(`${origin}/`, { headers: { cookie } })).status, 200, 'the cookie works');
  const bare = pathname.replace(/^\/[^/]+/, '');
  for (const path of [bare, `/wrong${bare}`]) assert.equal(await start(`${origin}${path}api/start`, { origin, cookie }), 404);
  assert.equal(await start(`${origin}/`, { origin, cookie }), 404);

  assert.equal((await send(url, {}, {})).status, 200, 'a message without an origin is kept');
  assert.equal(await stateOf(url), 'none', 'but starts nothing');
  assert.deepEqual(pages.herdr.runs(), []);
});

test('a repository without a brief takes a request, which makes one desk for any number of devices', async (t) => {
  const pages = await startPages(t);
  const tenant = pages.repository('shop');
  const url = await withoutBrief(pages, tenant);
  assert.match(url, /\/ea\/new-shop-[0-9a-f]{6}\/$/);
  const listed = await (await fetch(url.replace(/ea\/.*/, 'api/pages'))).json();
  assert.deepEqual(listed.map((p: { name: string }) => p.name), ['Briefs', 'Grills']);
  assert.equal((await send(url, { text: ' ' })).status, 400);
  assert.equal((await send(url, { mode: 'rm' })).status, 400);
  assert.deepEqual(readdirSync(pages.notebook), [], 'a message that is refused makes no desk');

  const replies = await Promise.all(['key-0000001', 'key-0000002', 'key-0000001'].map(async (key) => (await send(url, { key })).json()));
  assert.deepEqual(replies.map((r) => r.workstream).sort(), ['request-1', 'request-1', 'request-2']);
  const desks = readdirSync(join(pages.notebook, '_bulk', 'ea'));
  assert.equal(desks.length, 1);
  assert.match(desks[0], /^\d{4}-\d\d-\d\d-\d{4}-ea-page$/);
  await until(() => pages.herdr.runs().length, 1);
  assert.equal(pages.herdr.runs()[0][pages.herdr.runs()[0].indexOf('--cwd') + 1], tenant);

  const { moved } = await (await fetch(`${url}api/view`)).json();
  const view = await (await fetch(`${new URL(url).origin}${moved}api/view`)).json();
  assert.equal(view.title, 'shop');
  assert.deepEqual(view.offBrief.map((card: { id: string }) => card.id), ['request-1', 'request-2']);
});

test('the home folder, the notebook and an unknown tenant get no page for a first request', async (t) => {
  const pages = await startPages(t);
  for (const tenant of [pages.userHome, pages.notebook]) {
    const url = await withoutBrief(pages, tenant);
    assert.equal((await fetch(url)).status, 404);
    assert.equal((await send(url, {})).status, 404);
    const listed = await (await fetch(url.replace(/ea\/.*/, 'api/pages'))).json();
    assert.deepEqual(listed.map((p: { name: string }) => p.name), ['Grills']);
  }
  const url = await withoutBrief(pages, pages.repository('shop'));
  assert.equal((await send(url.replaceAll(/shop-[0-9a-f]{6}/g, 'shop-000000'), {})).status, 404);
  assert.deepEqual(readdirSync(pages.notebook), []);
});

test('a request to end reaches the wait of the EA, and only this machine may agree to it', async (t) => {
  const pages = await startPages(t);
  const url = await pages.briefIn(pages.repository('shop'), 'desk', ws);
  const dir = pages.folder('desk');
  await new Promise((resolve) => setTimeout(resolve, 5));
  writeFileSync(join(dir, 'close.json'), JSON.stringify({ at: new Date().toISOString(), terminal: 't9' }));
  const cli = join(import.meta.dirname, '..', 'agent-pages', 'ea', 'cli.mts');
  const wait = (terminal: string) => new Promise<string>((resolve) => {
    execFile(process.execPath, [cli, 'wait', dir, '--timeout', '0'], {
      env: { ...process.env, HC_TERMINAL_ID: terminal, AGENT_PAGES_HOME: join(dir, '..', 'home') },
    }, (_err, stdout) => resolve(stdout));
  });
  assert.equal(await wait('t8'), '');
  assert.ok(JSON.parse(await wait('t9')).close.askedAt);

  const agree = (headers: Record<string, string>) => fetch(url.replace(/t\/.*/, 'ea/api/close'), {
    method: 'POST', headers, body: JSON.stringify({ dir, terminal: 't9' }),
  });
  assert.equal((await agree({ 'x-forwarded-for': '10.0.0.1' })).status, 403);
  const refused = await agree({});
  assert.equal(refused.status, 409);
  assert.match(await refused.text(), /not show this terminal as one that the page started/);
});
