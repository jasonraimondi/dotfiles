import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { claimClose, type Exec, isTrusted, type LaunchDesk, Launcher, recordPane } from '../agent-pages/ea/launch.mts';
import { dirId } from '../agent-pages/store.mts';
import { type Pages, startPages, until } from './page-harness.mts';

type Fake = { address: string; status: { state: string } | null; program: string; labels: Record<string, string>; records?: unknown; parent?: string };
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
    const shown = (f: Fake) => ({ address: f.address, state: 'live', status: f.status, foreground: { name: f.program }, labels: f.labels, records: f.records, ...(f.parent && { parent: f.parent }) });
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
  let unread = false;
  const changes: string[] = [];
  const make = (options: { quietMs?: number; freshMs?: number; exec?: Exec; find?: (name: string) => string | undefined } = {}) => new Launcher({
    desk: (asked) => (asked === id ? desk : undefined),
    ids: () => [id],
    isIdle: () => idle,
    hasUnread: () => unread,
    onChange: (changed) => { changes.push(changed); },
    exec,
    find: (name) => name,
    freshMs: 0,
    killMs: 300,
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
    for (const folder of ['', 'briefs', 'submissions', 'attachments']) {
      if (!existsSync(join(dir, folder))) continue;
      for (const f of readdirSync(join(dir, folder), { withFileTypes: true })) if (f.isFile()) utimesSync(join(dir, folder, f.name), at, at);
    }
    const launch = JSON.parse(readFileSync(join(dir, 'ea.json'), 'utf8'));
    writeFileSync(join(dir, 'ea.json'), JSON.stringify({ ...launch, at: at.toISOString() }));
  };
  return { root, home, notebook, tenant, dir, id, desk, herdr, terminals, make, waitIn, pane, trust, age, changes, setIdle: (now: boolean) => { idle = now; }, setUnread: (now: boolean) => { unread = now; } };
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
    `/ea The Briefs page started you for the desk '${dir}'. Begin with ea-page next on it.`,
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
    assert.match(state.text, /Anything you send is saved, but no EA starts until this page can tell. Try again later/);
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
  assert.match((await launcher.look(id)).text, /waits on a prompt. Answer it in Herdr on your Mac \(t100\)/);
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
    assert.match(state.text, /Open Claude Code in that folder on your Mac once/);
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
  const ended = launcher.close(id, own.address);
  const next = launcher.start(id);
  await ended;
  assert.deepEqual(herdr.calls.filter(([c]) => c === 'kill' || c === 'rm'), [['kill', own.address, '--json'], ['rm', own.address, '--json']]);
  assert.equal((await next).state, 'starting', 'a start in the meantime waits for the end, and then runs');
  assert.equal(herdr.runs().length, 2);
});

test('an EA that closed after a quiet day says so, until something that it should read is there', async (t) => {
  const { launcher, id, dir, own, waitIn, setUnread } = await quietEa(t);
  await launcher.askQuietOnes();
  claimClose(dir, own.address);
  waitIn()();
  await launcher.close(id, own.address);
  assert.equal((await launcher.look(id)).text, 'Your EA closed after a quiet day.');
  setUnread(true);
  const state = await launcher.look(id);
  assert.deepEqual([state.text, state.canStart], ['No EA is open, so nobody has read what you sent.', true]);
});

test('an EA is not asked to end while something is left to do, before a day, without its wait, or when it is not the page\'s own', async (t) => {
  for (const [what, change] of Object.entries<(set: Awaited<ReturnType<typeof quietEa>>) => void>({
    'work left': ({ setIdle }) => setIdle(false),
    'less than a day': ({ age }) => age(DAY - 60_000),
    'a draft of today': ({ dir }) => writeFileSync(join(dir, 'desk.json'), '{}'),
    ...Object.fromEntries(['briefs', 'submissions', 'attachments'].map((folder) => [`a file of today in ${folder}`, ({ dir }: { dir: string }) => {
      mkdirSync(join(dir, folder), { recursive: true });
      writeFileSync(join(dir, folder, 'new'), '');
    }])),
    'a record without a date': ({ dir, own }) => writeFileSync(join(dir, 'ea.json'), JSON.stringify({ terminal: own.address })),
    'a date that is none': ({ dir, own }) => writeFileSync(join(dir, 'ea.json'), JSON.stringify({ at: '2026-01-01T00:00:00Z', askedAt: 'x', terminal: own.address })),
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

/** A quiet EA that was asked to end, and whose `wait` told it so. */
async function askedEa(t: TestContext) {
  const set = await quietEa(t);
  await set.launcher.askQuietOnes();
  claimClose(set.dir, set.own.address);
  // A file system can round the time of a change down to that of the request.
  await new Promise((resolve) => setTimeout(resolve, 5));
  return set;
}
const silent = { code: null, stdout: '', stderr: '' };

test('an EA that agreed stays when something speaks against it', async (t) => {
  const told = (at: string) => ({ dir, own }: Awaited<ReturnType<typeof quietEa>>) =>
    writeFileSync(join(dir, 'close.told.json'), JSON.stringify({ at, terminal: own.address }));
  for (const [what, [change, why]] of Object.entries<[(set: Awaited<ReturnType<typeof quietEa>>) => void, RegExp]>({
    'work left': [({ setIdle }) => setIdle(false), /something changed/],
    'a change on the desk': [({ dir }) => writeFileSync(join(dir, 'desk.json'), '{}'), /something changed/],
    'something runs': [({ own }) => { own.records = { a: { state: 'working' } }; }, /still runs in it/],
    'something asks': [({ own }) => { own.records = { a: { state: 'blocked' } }; }, /still runs in it/],
    'a state that is new': [({ own }) => { own.records = { a: { state: 'paused' } }; }, /still runs in it/],
    'records in another shape': [({ own }) => { own.records = [{ state: 'working' }]; }, /still runs in it/],
    'records that are nothing': [({ own }) => { own.records = null; }, /still runs in it/],
    'a terminal that it started': [({ own, terminals }) => {
      terminals.set('t200', { address: 't200', status: null, program: 'sleep', labels: {}, parent: own.address });
    }, /terminals that it started still run: t200/],
    'Herdr does not list': [({ herdr }) => { herdr.instead = ([command]) => (command === 'ls' ? silent : undefined); }, /does not say whether a terminal/],
    'no label': [({ own }) => { delete own.labels['ea.by']; }, /not show this terminal/],
    'Herdr does not know the terminal': [({ herdr }) => { herdr.instead = ([command]) => (command === 'get' ? silent : undefined); }, /not show this terminal/],
    'an agreement after two hours': [told(new Date(Date.now() - 2 * 60 * 60_000).toISOString()), /did not ask/],
    'a request without a date': [told('x'), /did not ask/],
  })) {
    const set = await askedEa(t);
    change(set);
    await assert.rejects(set.launcher.close(set.id, set.own.address), why, what);
    assert.ok(set.terminals.has(set.own.address), what);
    assert.equal(set.herdr.calls.some(([command]) => command === 'kill'), false, what);
  }
});

test('work that is over and a terminal of somebody else do not hold the end', async (t) => {
  const { launcher, id, own, terminals } = await askedEa(t);
  own.records = { a: { state: 'done' }, b: { state: 'idle' }, c: { state: 'error' } };
  terminals.set('t200', { address: 't200', status: null, program: 'sleep', labels: {}, parent: 't1' });
  await launcher.close(id, own.address);
  assert.deepEqual([...terminals.keys()], ['t200']);
});

test('a terminal that does not end is told as such, and stays the EA of the desk', async (t) => {
  const { launcher, id, dir, own, herdr } = await askedEa(t);
  herdr.instead = ([command]) => (command === 'kill' ? silent : undefined);
  await assert.rejects(launcher.close(id, own.address), /did not end/);
  assert.equal(JSON.parse(readFileSync(join(dir, 'ea.json'), 'utf8')).closedAt, undefined);
  assert.equal((await launcher.start(id)).canStart, false);
});

test('a message after the request takes the request back, and one that comes during the end starts the next EA', async (t) => {
  const early = await quietEa(t);
  await early.launcher.askQuietOnes();
  await new Promise((resolve) => setTimeout(resolve, 5));
  writeFileSync(join(early.dir, 'desk.json'), '{}');
  assert.equal(claimClose(early.dir, early.own.address), null);
  assert.equal(early.isAsked(), false);

  const { launcher, id, dir, own, herdr, waitIn } = await askedEa(t);
  waitIn()();
  let next: Promise<{ state: string }> | undefined;
  herdr.instead = ([command]) => {
    if (command === 'kill') {
      writeFileSync(join(dir, 'desk.json'), '{}');
      next = launcher.start(id);
    }
    return undefined;
  };
  await launcher.close(id, own.address);
  assert.equal((await next!).state, 'starting');
  assert.equal(herdr.runs().length, 2);
});

test('an EA that took the desk over without a brief is open, also when a helper wrote last and ended', async (t) => {
  const { make, id, dir, desk, herdr, terminals, pane } = setUp(t);
  desk.agentPane = pane('t1');
  recordPane(dir, pane('t2'));
  terminals.set('t2', { address: 't2', status: { state: 'working' }, program: 'claude', labels: {} });
  assert.equal((await make().start(id)).state, 'working');
  await new Promise((resolve) => setTimeout(resolve, 5));
  for (const [helper, what] of [[pane('t3'), 'gone'], [pane('b1', 'rex'), 'outside Herdr']] as const) {
    recordPane(dir, helper);
    assert.equal((await make().start(id)).state, 'working', what);
  }
  terminals.set('t4', { address: 't4', status: { state: 'done' }, program: 'claude', labels: {} });
  recordPane(dir, pane('t4'));
  assert.equal((await make().look(id)).state, 'working', 'the one that works speaks for the EA');
  assert.deepEqual(herdr.runs(), []);

  terminals.clear();
  assert.equal((await make().start(id)).state, 'unknown', 'the one outside Herdr can still be open');
  await new Promise((resolve) => setTimeout(resolve, 5));
  recordPane(dir, pane('t5'));
  assert.equal((await make().start(id)).state, 'unknown', 'also when a terminal in Herdr came after it');
  recordPane(dir, pane('t6'));
  const old = new Date(Date.now() - 2 * DAY);
  utimesSync(join(process.env.AGENT_PAGES_HOME!, 'panes', id, 'rex%3Ab1.json'), old, old);
  assert.equal((await make().start(id)).state, 'starting', 'but not for longer than a day');
});

test('a day after its last act on the desk, a terminal counts only while its agent works or asks', async (t) => {
  const { make, id, dir, desk, terminals, pane, waitIn } = setUp(t);
  const old = new Date(Date.now() - 1.1 * DAY);
  const panes = join(process.env.AGENT_PAGES_HOME!, 'panes', id);
  const recordOld = (...of: Parameters<typeof pane>) => {
    recordPane(dir, pane(...of));
    utimesSync(join(panes, `${of[1] ?? 'herdr'}%3A${of[0]}.json`), old, old);
  };
  const state = async () => (await make().look(id)).state;

  recordOld('b1', 'rex');
  assert.equal(await state(), 'none', 'the only record, outside Herdr');
  assert.deepEqual(readdirSync(panes), [], 'which is deleted');

  for (const [status, program, expected] of [['idle', 'claude', 'none'], [null, 'vim', 'none'], ['working', 'claude', 'working'], ['blocked', 'claude', 'stuck']] as const) {
    terminals.set('t5', { address: 't5', status: status && { state: status }, program, labels: {} });
    recordOld('t5');
    assert.equal(await state(), expected, `${status} ${program}`);
    assert.equal(await state(), expected, `${status} ${program}, and a look is no act`);
    assert.equal(readdirSync(panes).length, 1, `${status} ${program}, and the record of a live terminal stays`);
  }
  Object.assign(terminals.get('t5')!, { status: { state: 'idle' }, program: 'claude', records: { a: { state: 'working' } } });
  assert.equal(await state(), 'stuck', 'idle between two turns, with work that still runs');
  delete terminals.get('t5')!.records;
  assert.equal(await state(), 'none', 'idle, and that work is over');
  terminals.get('t5')!.status = { state: 'working' };
  assert.equal(await state(), 'working', 'its next turn, after it looked idle');
  terminals.delete('t5');
  assert.equal(await state(), 'none', 'it is gone');
  assert.deepEqual(readdirSync(panes), [], 'and so is its record');
  terminals.set('t5', { address: 't5', status: { state: 'idle' }, program: 'claude', labels: {} });
  recordOld('t5');
  terminals.get('t5')!.status = { state: 'idle' };
  recordPane(dir, pane('t5'));
  assert.equal(await state(), 'stuck', 'it acted again');
  recordOld('t5');
  const stop = waitIn('t5');
  assert.equal(await state(), 'waiting', 'a live wait counts at any age');
  stop();

  terminals.clear();
  desk.agentPane = pane('b1', 'rex');
  assert.equal(await state(), 'unknown', 'a push of today from an older version');
  utimesSync(join(dir, 'briefs', '1.json'), old, old);
  assert.equal(await state(), 'none', 'and one of the day before');
});

test('Herdr is asked about a few terminals at once, and about each', async (t) => {
  const { make, id, dir, herdr, pane } = setUp(t);
  for (let i = 0; i < 11; i += 1) recordPane(dir, pane(`t${i}`));
  let [now, most] = [0, 0];
  const launcher = make({ exec: async (_bin, args) => {
    if (args[0] !== 'get') return { code: 0, stdout: '{"terminals":[]}', stderr: '' };
    herdr.calls.push(args);
    most = Math.max(most, now += 1);
    await new Promise((resolve) => setTimeout(resolve, 5));
    now -= 1;
    return { code: 3, stdout: '', stderr: '' };
  } });
  assert.equal((await launcher.look(id)).state, 'none');
  assert.deepEqual([most, herdr.calls.length], [4, 11]);
});

test('a damaged record of a start is made again from the terminal of the page', async (t) => {
  for (const damaged of ['{"at": "20', 'null', '{"terminal":"t100"}']) {
    const { make, id, dir, terminals, pane } = setUp(t);
    await make().start(id);
    const [own] = terminals.values();
    Object.assign(own, { program: 'claude', status: { state: 'working' } });
    writeFileSync(join(dir, 'ea.json'), damaged);
    recordPane(dir, pane(own.address));
    assert.equal((await make().look(id)).state, 'working', damaged);
    const { at, terminal, upAt } = JSON.parse(readFileSync(join(dir, 'ea.json'), 'utf8'));
    assert.deepEqual([Number.isFinite(Date.parse(at)), terminal, Boolean(upAt)], [true, own.address, true]);
  }
});

test('many tabs share one look, which a change drops', async (t) => {
  const { make, id, herdr, changes } = setUp(t);
  const launcher = make({ freshMs: 60_000 });
  await Promise.all(Array.from({ length: 10 }, () => launcher.look(id)));
  await launcher.look(id);
  assert.equal(herdr.calls.length, 1);
  await launcher.start(id);
  assert.equal((await launcher.look(id)).state, 'starting');
  assert.deepEqual(changes, [id, id]);
});

test('a start that finds Herdr silent tells the tabs, which see it at once', async (t) => {
  const { make, id, herdr, changes } = setUp(t);
  const launcher = make({ freshMs: 60_000 });
  assert.equal((await launcher.look(id)).state, 'none');
  herdr.instead = () => silent;
  await launcher.start(id);
  assert.deepEqual(changes, [id]);
  const asked = herdr.calls.length;
  assert.equal((await launcher.look(id)).state, 'unknown');
  assert.equal(herdr.calls.length, asked);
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
  const listed = await (await fetch(url.replace(/\/ea\/.*/, '/api/pages'))).json();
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
    const listed = await (await fetch(url.replace(/\/ea\/.*/, '/api/pages'))).json();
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

/** Runs `ea-page` as an agent in the Herdr terminal `terminal` does. */
function eaPage(pages: Pages, terminal: string, ...args: string[]) {
  const scratch = join(pages.folder('home'), '..');
  return new Promise<{ code: number | null; out: string }>((resolve) => {
    execFile(process.execPath, [join(import.meta.dirname, '..', 'agent-pages', 'ea', 'cli.mts'), ...args], {
      env: { ...process.env, HC_TERMINAL_ID: terminal, AGENT_PAGES_HOME: pages.folder('home'), PATH: `${scratch}:${process.env.PATH}` },
    }, (err, stdout, stderr) => resolve({ code: err ? Number(err.code) : 0, out: stdout + stderr }));
  });
}

test('wait, reply and progress each make their terminal one of the desk', async (t) => {
  const pages = await startPages(t);
  const url = await pages.briefIn(pages.repository('shop'), 'desk', ws);
  const dir = pages.folder('desk');
  const text = join(dir, 'reply.md');
  writeFileSync(text, 'Hello.');
  for (const [terminal, ...args] of [
    ['t31', 'wait', dir, '--timeout', '0'], ['t32', 'reply', dir, 'api', text], ['t33', 'progress', dir, 'api', 'Reading'],
  ]) {
    assert.equal(await stateOf(url), 'none', terminal);
    pages.herdr.place(terminal, dir);
    await eaPage(pages, terminal, ...args);
    await until(() => stateOf(url), 'stuck');
    rmSync(join(pages.folder('home'), '..', `hc.${terminal}.json`));
    await until(() => stateOf(url), 'none');
  }
});

test('a wait counts as an act on the desk when it ends, however long ago it began', async (t) => {
  const pages = await startPages(t);
  await pages.briefIn(pages.repository('shop'), 'desk', ws);
  const dir = pages.folder('desk');
  const at = join(pages.folder('home'), 'panes', dirId(dir), 'herdr%3At43.json');
  const ended = eaPage(pages, 't43', 'wait', dir, '--timeout', '3');
  await until(() => existsSync(at), true);
  const old = new Date(Date.now() - 2 * DAY);
  utimesSync(at, old, old);
  await ended;
  assert.ok(statSync(at).mtimeMs > Date.now() - DAY);
});

/** A desk whose EA was started by the page in `t9`, and was asked to end just now. */
async function askedDesk(t: TestContext) {
  const pages = await startPages(t);
  const url = await pages.briefIn(pages.repository('shop'), 'desk', ws);
  const dir = pages.folder('desk');
  await fetch(`${url}api/start`, { method: 'POST', headers: { origin: new URL(url).origin } });
  const own = { foreground: { name: 'claude' }, labels: { 'ea.desk': dirId(dir), 'ea.by': 'page' }, records: {} };
  pages.herdr.started(own);
  await new Promise((resolve) => setTimeout(resolve, 5));
  writeFileSync(join(dir, 'close.told.json'), JSON.stringify({ at: new Date().toISOString(), terminal: 't9' }));
  return { pages, url, dir };
}

test('ea-page close fails and names the next step when the session stays, and is told when it ends', async (t) => {
  const { pages, url, dir } = await askedDesk(t);
  pages.herdr.listed({ address: 't12', parent: 't9' });
  const held = await eaPage(pages, 't9', 'close', dir);
  assert.equal(held.code, 1);
  assert.match(held.out, /this session stays open: terminals that it started still run: t12. Run ea-page wait again/);
  pages.herdr.listed();
  const ended = await eaPage(pages, 't9', 'close', dir);
  assert.deepEqual([ended.code, ended.out], [0, 'This terminal ends now, as agreed. Nothing is left to do.\n']);
  assert.equal((await (await fetch(`${url}api/ea`)).json()).text, 'Your EA closed after a quiet day.');
});

test('a close whose terminal goes first reads as the end that was agreed', async (t) => {
  const { pages, dir } = await askedDesk(t);
  const folder = join(pages.folder('home'), '..');
  // The end of the terminal hangs up on the command, before the server can answer it.
  writeFileSync(join(folder, 'hc'), readFileSync(join(folder, 'hc'), 'utf8').replace('if [ "$1" = kill ]; then', 'if [ "$1" = kill ]; then kill -HUP "$(cat closer.pid)"; sleep 1;'), { mode: 0o755 });
  const child = spawn(process.execPath, [join(import.meta.dirname, '..', 'agent-pages', 'ea', 'cli.mts'), 'close', dir], {
    env: { ...process.env, HC_TERMINAL_ID: 't9', AGENT_PAGES_HOME: pages.folder('home') }, stdio: ['ignore', 'pipe', 'ignore'],
  });
  writeFileSync(join(folder, 'closer.pid'), String(child.pid));
  let out = '';
  child.stdout.on('data', (data) => { out += data; });
  const code = await new Promise((resolve) => { child.once('close', resolve); });
  assert.deepEqual([code, out], [0, 'This terminal ends now, as agreed. Nothing is left to do.\n']);
});

test('an idea saved for later starts no EA and waits for nobody, and starting it later does', async (t) => {
  const pages = await startPages(t);
  const url = await pages.briefIn(pages.repository('shop'), 'desk', ws);
  const { workstream } = await (await send(url, { mode: 'later' })).json();
  const fresh = await withoutBrief(pages, pages.repository('garden'));
  await send(fresh, { mode: 'later' });
  const view = await (await fetch(`${url}api/view`)).json();
  assert.deepEqual([view.saved.length, view.unread], [1, null]);
  await until(async () => (await (await fetch(`${url}api/ea`)).json()).text, 'No EA is open. A message or your answers start one.');
  assert.deepEqual(pages.herdr.runs(), []);
  await send(url, { key: 'key-0000002', workstream });
  await until(() => pages.herdr.runs().length, 1);
});

test('answers that no agent has read are named while no EA is open', async (t) => {
  const pages = await startPages(t);
  const url = await pages.briefIn(pages.repository('shop'), 'desk', ws);
  await send(url, {}, {});
  await until(async () => (await (await fetch(`${url}api/ea`)).json()).text, 'No EA is open, so nobody has read what you sent.');
});

/** Puts an agent that works in the terminal `terminal`, and makes that terminal one of the desk. */
function openIn(pages: Pages, terminal: string) {
  const at = join(pages.folder('home'), 'panes', dirId(pages.folder('desk')));
  mkdirSync(at, { recursive: true });
  writeFileSync(join(at, `herdr%3A${terminal}.json`), JSON.stringify({ host: 'herdr', id: terminal, label: 'x', raise: [] }));
  writeFileSync(join(pages.folder('home'), '..', `hc.${terminal}.json`), JSON.stringify({ address: terminal, state: 'live', status: { state: 'working' }, foreground: { name: 'claude' }, records: {} }));
}

test('submitted answers start one EA, none while one is open or its state is unknown, and are kept in each case', async (t) => {
  const gate = { ...ws, questions: [{ id: 'gate', question: 'Gate?', options: [{ label: 'Yes', recommended: true }, { label: 'No' }] }] };
  for (const [what, prepare, state, runs] of [
    ['none open', () => {}, 'starting', 1],
    ['one open', (pages) => openIn(pages, 't31'), 'working', 0],
    ['Herdr down', (pages) => pages.herdr.down(), 'unknown', 0],
    ['a start that fails', (pages) => pages.herdr.refuseRuns('no room'), 'failed', 1],
    ['a folder without trust', (pages) => rmSync(join(pages.userHome, '.claude.json')), 'refused', 0],
  ] as [string, (pages: Pages) => void, string, number][]) {
    const pages = await startPages(t);
    const url = await pages.briefIn(pages.repository('shop'), 'desk', gate);
    prepare(pages);
    const headers = { origin: new URL(url).origin };
    const post = (path: string, body: object) => fetch(`${url}api/${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
    assert.equal((await post('draft', { brief: 1, key: 'api/gate', picked: ['Yes'], notes: '' })).status, 200, what);
    // Two devices that press Submit at once.
    const statuses = await Promise.all([1, 2].map(async () => (await post('submit', { brief: 1 })).status));
    assert.deepEqual(statuses.sort(), [200, 400], what);
    await until(() => stateOf(url), state);
    await until(() => pages.herdr.runs().length, runs);
    assert.deepEqual(pages.submission('desk').submission.workstreams[0].answers[0].selected, ['Yes'], what);
    assert.ok((await (await fetch(`${url}api/view`)).json()).unread, `${what}: nobody has read them`);
  }
});
