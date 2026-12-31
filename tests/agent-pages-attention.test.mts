import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { Attention, MAX_SUMMARY } from '../agent-pages/attention.mts';
import { fakeHerdr, startPages, terminal, until } from './page-harness.mts';
import { addWorktree, makeRepo } from './scratch-repo.mts';

const blocked = (msg: string, kind = 'permission') => ({ app: 'agy', state: 'blocked', kind, msg });
const working = { app: 'agy', state: 'working' };

function follow(t: TestContext, options: Partial<ConstructorParameters<typeof Attention>[0]> = {}) {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'attention-test-')));
  const herdr = fakeHerdr(folder);
  let changes = 0;
  const attention = new Attention({
    onChange: () => { changes += 1; }, hc: () => join(folder, 'hc'), graceMs: 50, retryMs: 20, ...options,
  });
  t.after(() => {
    attention.stop();
    // A fake hc that was just asked can still write there.
    rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });
  const shown = () => attention.alerts().map((a) => [a.terminal, a.kind, a.summary]);
  return { folder, herdr, attention, shown, changes: () => changes };
}

const alive = (pid: number) => {
  try { process.kill(pid, 0); return true; } catch { return false; }
};

const report = (extra: object = {}) => ({
  id: 'session.1', action: 'set', kind: 'permission', agent: 'claude-code', tool: 'Bash', summary: 'make deploy',
  cwd: tmpdir(), agentPane: { host: 'herdr', id: 't1' }, ...extra,
});

test('one hc runs while tabs are open, survives a reload, and ends after the last tab', async (t) => {
  const { herdr, attention, shown } = follow(t);
  herdr.snapshot(terminal('t1', tmpdir(), blocked('rm build')));
  assert.deepEqual(herdr.starts(), []);
  attention.tabsOpen(1);
  attention.tabsOpen(2);
  await until(shown, [['t1', 'permission', 'rm build']]);
  attention.tabsOpen(0);
  attention.tabsOpen(1);
  await sleep(120);
  assert.deepEqual(shown(), [['t1', 'permission', 'rm build']]);
  assert.equal(herdr.starts().length, 1);
  assert.equal(herdr.starts()[0].args, 'events --json');
  attention.tabsOpen(0);
  await until(() => alive(herdr.starts()[0].pid), false);
  assert.deepEqual(shown(), []);
  await sleep(60);
  assert.equal(herdr.starts().length, 1, 'an hc that was stopped does not start again');
  attention.tabsOpen(1);
  await until(() => herdr.starts().length, 2);
});

test('a look without a tab gets the first list, keeps one hc for a moment, and never ends that of a tab', async (t) => {
  const { herdr, attention, shown } = follow(t, { graceMs: 200 });
  herdr.snapshot(terminal('t1', tmpdir(), blocked('rm build')));
  await attention.look();
  assert.deepEqual(shown(), [['t1', 'permission', 'rm build']]);
  await attention.look();
  assert.equal(herdr.starts().length, 1);
  await until(() => alive(herdr.starts()[0].pid), false);
  assert.deepEqual(shown(), []);

  attention.tabsOpen(1);
  await attention.look();
  await sleep(400);
  assert.deepEqual(shown(), [['t1', 'permission', 'rm build']]);
  assert.equal(herdr.starts().length, 2);
});

test('a look waits for a silent hc only as long as it may, and not at all for one that is absent or ends', { timeout: 10_000 }, async (t) => {
  const { attention } = follow(t, { graceMs: 5_000 });
  const started = Date.now();
  await attention.look(200);
  const took = Date.now() - started;
  assert.ok(took >= 190 && took < 2_000, `${took} ms`);
  for (const hc of [() => undefined, () => '/nowhere/hc', () => '/usr/bin/false']) {
    await follow(t, { hc }).attention.look(60_000);
  }
});

test('an hc that is absent or cannot run leaves the hooks working', async (t) => {
  for (const hc of [() => undefined, () => '/nowhere/hc']) {
    const { attention, shown } = follow(t, { hc });
    attention.tabsOpen(1);
    await sleep(60);
    attention.report(report());
    assert.deepEqual(shown(), [['t1', 'permission', 'Bash: make deploy']]);
  }
});

test('an hc that ends takes its terminals off the page, and its successor brings them back as the same incident', async (t) => {
  const { herdr, attention, shown, changes } = follow(t);
  herdr.snapshot(terminal('t1', tmpdir(), blocked('rm build'), 1_000));
  attention.tabsOpen(1);
  await until(() => shown().length, 1);
  const [{ id }] = attention.alerts();
  process.kill(herdr.starts()[0].pid);
  await until(() => herdr.starts().length, 2);
  await until(() => shown().length, 1);
  assert.equal(attention.alerts()[0].id, id);
  assert.equal(changes(), 3);
});

test('a list that is stopped while hc is gone does not start hc again', async (t) => {
  const { herdr, attention } = follow(t, { retryMs: 300 });
  attention.tabsOpen(1);
  await until(() => herdr.starts().length, 1);
  process.kill(herdr.starts()[0].pid);
  await until(() => alive(herdr.starts()[0].pid), false);
  await sleep(50);
  attention.stop();
  await sleep(500);
  assert.equal(herdr.starts().length, 1);
});

test('a request that outlasts its hook report and every tab is still the same incident', async (t) => {
  const { herdr, attention, shown } = follow(t);
  const realNow = Date.now;
  let ahead = 0;
  t.mock.method(Date, 'now', () => realNow() + ahead);
  attention.report(report());
  const [{ id }] = attention.alerts();
  herdr.snapshot(terminal('t1', tmpdir(), blocked('Bash')));
  attention.tabsOpen(1);
  await until(() => attention.isLive('t1'), true);
  ahead = 11 * 60_000;
  assert.equal(attention.alerts()[0].id, id);
  attention.tabsOpen(0);
  await until(shown, []);
  attention.tabsOpen(1);
  await until(() => shown().length, 1);
  assert.equal(attention.alerts()[0].id, id);

  herdr.status('t1', working);
  await until(shown, []);
  herdr.status('t1', blocked('Bash'));
  await until(() => shown().length, 1);
  assert.notEqual(attention.alerts()[0].id, id);
});

test('damaged and unknown lines change nothing, and the lines after them count', async (t) => {
  const { herdr, attention, shown } = follow(t);
  herdr.snapshot();
  for (const line of ['{"half', 'null', '7', '[]', '{"method":"event"}', { method: 'heartbeat', params: { seq: 1 } }]) herdr.say(line);
  herdr.say({ method: 'event', params: { seq: 2, terminal: 't1', type: 'status', data: null } });
  herdr.say({ channel: null, seq: 1, terminals: [null, { address: 5 }, { address: '--rm', status: blocked('no') }] });
  herdr.status('t2', blocked('go test'));
  attention.tabsOpen(1);
  await until(shown, [['t2', 'permission', 'go test']]);
});

test('a terminal leaves the list on any other status and when it ends, and a new request is a new incident', async (t) => {
  const { herdr, attention, shown } = follow(t);
  herdr.snapshot();
  attention.tabsOpen(1);
  for (const end of [
    () => herdr.status('t1', working), () => herdr.status('t1', null),
    () => herdr.event('finished', 't1'), () => herdr.event('removed', 't1'), () => herdr.event('lost', 't1'),
  ]) {
    herdr.status('t1', blocked('one'));
    await until(shown, [['t1', 'permission', 'one']]);
    end();
    await until(shown, []);
  }
  herdr.status('t1', blocked('one'), 1_000);
  await until(shown, [['t1', 'permission', 'one']]);
  const [first] = attention.alerts();
  herdr.status('t1', blocked('one'), 2_000);
  herdr.status('t1', blocked('Which?', 'question'), 3_000);
  await until(shown, [['t1', 'question', 'Which?']]);
  assert.equal(first.since, 1_000);
  assert.notEqual(attention.alerts()[0].id, first.id);
});

test('a snapshot after missed events replaces the list, and events from before it do not count', async (t) => {
  const { herdr, attention, shown } = follow(t);
  herdr.snapshot(terminal('t1', tmpdir(), blocked('one')));
  attention.tabsOpen(1);
  await until(() => shown().length, 1);
  herdr.say({ method: 'missed', params: { seq: 50, terminals: [terminal('t2', tmpdir(), blocked('two'))] } });
  herdr.status('t3', blocked('late'));
  herdr.say({ method: 'event', params: { seq: 51, terminal: 't4', type: 'status', data: { status: blocked('four') } } });
  await until(() => shown().map(([id]) => id).sort(), ['t2', 't4']);
});

test('a terminal belongs to the repository its agent is in now, worktrees included', async (t) => {
  const { folder, herdr, attention } = follow(t);
  const shop = makeRepo(join(folder, 'shop'));
  const tree = join(folder, 'tree');
  addWorktree(shop, tree);
  herdr.snapshot(terminal('t1', tree, blocked('one'), 1_000));
  herdr.place('t2', shop);
  herdr.status('t2', blocked('two'), 2_000);
  attention.tabsOpen(1);
  await until(() => attention.alerts().map((a) => [a.terminal, a.tenant]), [['t1', shop], ['t2', shop]]);
});

test('an alert says that its repository is still looked for, until hc answers, fails or takes too long', async (t) => {
  const told: unknown[] = [];
  const { folder, herdr, attention } = follow(t, {
    locateMs: 1_500,
    onChange: () => { told.push(attention.alerts().map((a) => [a.tenant, a.isLocating])); },
  });
  const shop = makeRepo(join(folder, 'shop'));
  herdr.snapshot();
  attention.tabsOpen(1);
  const tellsOf = async (address: string, expected: unknown[]) => {
    told.length = 0;
    herdr.status(address, blocked('one'));
    await until(() => told, expected);
    herdr.status(address, null);
    await until(() => attention.alerts(), []);
  };
  for (const address of ['t1', 't2']) herdr.place(address, shop);
  herdr.slowGet('t1', 0.5);
  await tellsOf('t1', [[[null, true]], [[shop, false]]]);
  herdr.slowGet('t2', 2.5);
  await tellsOf('t2', [[[null, true]], [[null, false]], [[shop, false]]]);
  await tellsOf('t3', [[[null, true]], [[null, false]]]);
});

test('an alert does not wait for a repository that nobody looks for, or that a hook named', async (t) => {
  const { herdr, attention } = follow(t);
  const waits = () => attention.alerts().map((a) => [a.terminal, a.tenant, a.isLocating]);
  herdr.snapshot(terminal('box/t2', tmpdir(), blocked('far'), 1_000));
  attention.tabsOpen(1);
  await until(waits, [['box/t2', null, false]]);
  attention.report(report());
  herdr.place('t1', tmpdir());
  herdr.slowGet('t1');
  herdr.status('t1', blocked('Bash'));
  await until(() => herdr.gets(), ['t1']);
  assert.deepEqual(waits(), [['box/t2', null, false], ['t1', tmpdir(), false]]);
});

test('the hook and Herdr tell of one incident, with the words of the hook, whichever comes first', async (t) => {
  for (const hookFirst of [true, false]) {
    const { herdr, attention, shown } = follow(t);
    herdr.snapshot();
    attention.tabsOpen(1);
    await until(() => herdr.starts().length, 1);
    const tell = [
      () => attention.report(report()),
      async () => {
        herdr.status('t1', blocked('Bash'));
        // A terminal that only marks that the line above it was read.
        herdr.status('mark', blocked('mark'));
        await until(() => shown().some(([id]) => id === 'mark'), true);
        herdr.status('mark', working);
      },
    ];
    if (!hookFirst) tell.reverse();
    await tell[0]();
    const [{ id }] = attention.alerts();
    await tell[1]();
    await until(shown, [['t1', 'permission', 'Bash: make deploy']]);
    assert.equal(attention.alerts()[0].id, id, hookFirst ? 'hook first' : 'Herdr first');

    herdr.status('t1', working);
    await until(shown, []);
  }
});

test('what a hook said of an earlier request does not describe the next one', async (t) => {
  const { herdr, attention, shown } = follow(t);
  attention.report(report());
  herdr.snapshot(terminal('t1', tmpdir(), blocked('rm -r other'), Date.now() + 60_000));
  attention.tabsOpen(1);
  await until(shown, [['t1', 'permission', 'rm -r other']]);
});

test('a hook alert that Herdr never saw blocked ends once Herdr says that the agent went on later', async (t) => {
  const { herdr, attention, shown } = follow(t);
  herdr.snapshot(terminal('mark', tmpdir(), blocked('mark')));
  attention.tabsOpen(1);
  await until(() => shown().length, 1);
  attention.report(report());
  herdr.status('t1', working);
  herdr.status('mark', working);
  await until(shown, [['t1', 'permission', 'Bash: make deploy']]);
  herdr.status('t1', working, Date.now() + 10_000);
  await until(shown, []);
});

test('a question keeps its own words, and a terminal of another machine has no tenant here', async (t) => {
  const { herdr, attention, shown } = follow(t);
  attention.report(report());
  herdr.snapshot(terminal('t1', tmpdir(), blocked('Which?', 'question')), terminal('box/t1', tmpdir(), blocked('far')));
  attention.tabsOpen(1);
  await until(() => shown().sort(), [['box/t1', 'permission', 'far'], ['t1', 'question', 'Which?']]);
  assert.equal(attention.alerts().find((a) => a.terminal === 'box/t1')!.tenant, null);
});

test('a hook alert ends with its clear, and by itself after its time', async (t) => {
  const { attention, shown, changes } = follow(t, { ttlMs: 80 });
  attention.report(report({ agentPane: null }));
  attention.report(report({ id: 'session.2', agentPane: null, summary: 'other' }));
  attention.report({ id: 'session.1', action: 'clear' });
  assert.deepEqual(shown(), [[null, 'permission', 'Bash: other']]);
  const before = changes();
  await until(() => changes(), before + 1);
  assert.deepEqual(shown(), []);
});

test('a summary is one short line without characters that hide or reorder text', (t) => {
  const { attention } = follow(t);
  attention.report(report({ tool: undefined, summary: `rm\u202e a\n\tb\u0007\u200b${'x'.repeat(5_000)}` }));
  const [{ summary }] = attention.alerts();
  assert.match(summary, /^rm a b x+…$/);
  assert.equal([...summary].length, MAX_SUMMARY);
});

test('a hook cannot name a command, a path to one, or an option', (t) => {
  const { attention } = follow(t);
  attention.report(report({ agentPane: { host: 'herdr', id: 't1', bin: '/tmp/evil/herdr-app', raise: ['-a', 'Evil'] } }));
  const [{ pane }] = attention.alerts();
  assert.notEqual(pane?.bin, '/tmp/evil/herdr-app');
  assert.deepEqual(pane?.raise, ['-b', 'dev.herdr.app']);
  for (const agentPane of [{ host: 'app', id: 'Evil' }, { host: 'herdr', id: '--help' }, { host: 'herdr', id: 't1 x' }, 't1']) {
    assert.throws(() => attention.report(report({ agentPane })), /agentPane/);
  }
  for (const bad of [{ id: '' }, { action: 'run' }, { kind: 'other' }, { cwd: '../x' }]) {
    assert.throws(() => attention.report(report(bad)), { status: 400 });
  }
});

const done = { app: 'agy', state: 'done' };
const workingIn = (attention: Attention) => [...attention.working()].sort();

test('working agents count for the repository they are in, and hc is asked once for each turn', async (t) => {
  const { folder, herdr, attention, shown } = follow(t);
  const [shop, blog] = ['shop', 'blog'].map((name) => makeRepo(join(folder, name)));
  const tree = join(folder, 'tree');
  addWorktree(shop, tree);
  herdr.snapshot(
    terminal('t1', tree, working), terminal('t2', shop, working), terminal('t3', shop, done),
    terminal('t4', shop, blocked('rm build')), terminal('box/t5', shop, working), terminal('t6', shop, null),
  );
  attention.tabsOpen(1);
  await until(() => workingIn(attention), [[shop, 2]]);
  assert.deepEqual(shown(), [['t4', 'permission', 'rm build']]);
  herdr.status('t3', working);
  await until(() => workingIn(attention), [[shop, 3]]);
  await until(() => herdr.gets(), ['t3']);

  herdr.place('t6', blog);
  for (const msg of ['one', 'two', 'three']) herdr.status('t6', { ...working, msg });
  await until(() => workingIn(attention), [[blog, 1], [shop, 3]]);
  assert.deepEqual(herdr.gets(), ['t3', 't6']);
  herdr.status('t6', null);
  herdr.place('t6', shop);
  herdr.status('t6', working);
  await until(() => workingIn(attention), [[shop, 4]]);
  assert.deepEqual(herdr.gets(), ['t3', 't6', 't6']);

  herdr.status('t2', blocked('Which?', 'question'));
  herdr.event('finished', 't3');
  await until(() => workingIn(attention), [[shop, 2]]);
  assert.deepEqual(shown().map(([id]) => id).sort(), ['t2', 't4']);
});

test('an agent that moved counts for its new repository from its next turn, and a failed hc get changes nothing', async (t) => {
  const { folder, herdr, attention } = follow(t);
  const [shop, blog] = ['shop', 'blog'].map((name) => makeRepo(join(folder, name)));
  herdr.snapshot(terminal('t1', shop, working));
  attention.tabsOpen(1);
  await until(() => workingIn(attention), [[shop, 1]]);
  herdr.place('t1', blog);
  herdr.status('t1', done);
  herdr.status('t1', working);
  await until(() => workingIn(attention), [[blog, 1]]);

  herdr.unplace('t1');
  herdr.status('t1', done);
  herdr.status('t1', working);
  await until(() => herdr.gets().length, 2);
  await sleep(300);
  assert.deepEqual(workingIn(attention), [[blog, 1]]);
});

test('a late answer of hc get about an earlier turn does not replace the answer about the last one', async (t) => {
  const { folder, herdr, attention } = follow(t);
  const [shop, blog] = ['shop', 'blog'].map((name) => makeRepo(join(folder, name)));
  herdr.snapshot(terminal('t1', shop, done));
  herdr.place('t1', shop);
  const release = herdr.holdGet('t1');
  attention.tabsOpen(1);
  herdr.status('t1', working);
  await until(() => herdr.gets().length, 1);
  assert.deepEqual(workingIn(attention), [[shop, 1]], 'the known folder holds until the answer comes');
  herdr.place('t1', blog);
  for (let turn = 0; turn < 3; turn += 1) {
    herdr.status('t1', done);
    herdr.status('t1', working);
  }
  await until(() => workingIn(attention), [[blog, 1]]);
  assert.equal(herdr.lateGet(), false);
  release();
  await until(() => herdr.lateGet(), true);
  await sleep(300);
  assert.deepEqual(workingIn(attention), [[blog, 1]]);
});

test('a burst of agents that start is told once or twice, and nothing is told of tenants that no page lists', async (t) => {
  const folder = tmpdir();
  const { herdr, attention, changes } = follow(t, { pauseMs: 1_000, lists: (tenant) => tenant === folder });
  const agents = Array.from({ length: 20 }, (_, i) => `t${i}`);
  herdr.snapshot(terminal('far', '/', done), ...agents.map((id) => terminal(id, folder, done)));
  attention.tabsOpen(1);
  herdr.status('far', working);
  await until(() => workingIn(attention), [['/', 1]]);
  await sleep(1_100);
  assert.equal(changes(), 0);
  for (const id of agents) herdr.status(id, working);
  await until(() => workingIn(attention), [['/', 1], [folder, 20]]);
  await until(() => changes() >= 2, true);
  await sleep(1_100);
  assert.ok(changes() <= 3, `told ${changes()} times`);
  const before = changes();
  for (const id of agents) herdr.status(id, { ...working, msg: 'next step' });
  herdr.status('mark', blocked('mark'));
  await until(() => attention.alerts().map((a) => [a.terminal, a.isLocating]), [['mark', false]]);
  assert.equal(changes(), before + 2, 'the block is told, and that hc knows no folder for it');
});

test('the start and the end of a terminal are told by name, and an hc that ends leaves the last list', async (t) => {
  const told: string[][] = [];
  const { herdr, attention, changes } = follow(t, {
    pauseMs: 0, retryMs: 60_000, lists: () => false, onLive: (terminals) => told.push([...terminals].sort()),
  });
  const live = () => ['t1', 't2', 't3'].filter((address) => attention.isLive(address));
  herdr.snapshot(terminal('t1', tmpdir(), null), { ...terminal('t3', tmpdir(), null), state: 'finished' });
  attention.tabsOpen(1);
  await until(live, ['t1']);
  await until(() => told, [['t1']]);
  herdr.event('created', 't2');
  await until(() => told.at(-1), ['t2']);
  assert.deepEqual(live(), ['t1', 't2']);
  herdr.event('lost', 't1');
  await until(() => told.at(-1), ['t1']);
  assert.deepEqual(live(), ['t2']);
  herdr.event('restarted', 't1');
  await until(live, ['t1', 't2']);
  await until(() => told.length, 4);
  herdr.snapshot(terminal('t2', tmpdir(), working));
  await until(live, ['t2']);
  await until(() => told.at(-1), ['t1']);
  assert.equal(attention.working().size, 1);
  process.kill(herdr.starts()[0].pid);
  await until(() => attention.working().size, 0);
  assert.deepEqual(live(), ['t2']);
  assert.equal(changes(), 0);
});

test('terminals that end together are told once or twice, and one that comes back at once is not', async (t) => {
  const told: string[][] = [];
  const { herdr, attention } = follow(t, { pauseMs: 400, onLive: (terminals) => told.push([...terminals]) });
  const all = Array.from({ length: 20 }, (_, i) => `t${i + 1}`);
  herdr.snapshot(...all.map((address) => terminal(address, tmpdir(), null)));
  attention.tabsOpen(1);
  await until(() => told.length, 1);
  await sleep(500);
  for (const address of all) herdr.event('finished', address);
  await until(() => told.slice(1).flat().sort(), [...all].sort());
  assert.ok(told.length <= 3, `${told.length - 1} times`);
  await sleep(500);
  const before = told.length;
  herdr.event('created', 't30');
  await until(() => told.length, before + 1);
  herdr.event('created', 't31');
  herdr.event('lost', 't31');
  await until(() => attention.isLive('t31'), false);
  await sleep(500);
  assert.equal(told.length, before + 1);
});

test('a blocked agent that only its hook told of is told again once Herdr lists its terminal', async (t) => {
  const { herdr, attention, shown, changes } = follow(t);
  attention.report(report());
  assert.equal(changes(), 1);
  herdr.snapshot(terminal('t1', tmpdir(), null, 1_000));
  attention.tabsOpen(1);
  await until(() => attention.isLive('t1'), true);
  assert.deepEqual(shown(), [['t1', 'permission', 'Bash: make deploy']]);
  assert.equal(changes(), 2);
});

test('a short pause between two turns is not told, and a longer one is', async (t) => {
  const { herdr, attention, changes } = follow(t, { pauseMs: 1_000 });
  herdr.snapshot(terminal('t1', tmpdir(), working));
  attention.tabsOpen(1);
  await until(() => changes(), 1);
  await sleep(1_100);
  herdr.status('t1', done);
  herdr.status('t1', working);
  await sleep(1_500);
  assert.equal(changes(), 1);
  assert.deepEqual(workingIn(attention), [[tmpdir(), 1]]);
  herdr.status('t1', done);
  await until(() => changes(), 2);
  assert.deepEqual(workingIn(attention), []);
});

test('no agent counts as working once hc ends', async (t) => {
  const { herdr, attention, changes } = follow(t, { pauseMs: 60_000, retryMs: 60_000 });
  herdr.snapshot(terminal('t1', tmpdir(), working));
  attention.tabsOpen(1);
  await until(() => workingIn(attention), [[tmpdir(), 1]]);
  process.kill(herdr.starts()[0].pid);
  await until(() => changes(), 2);
  assert.deepEqual(workingIn(attention), []);
});

test('an hc that says nothing for long is started again, and one that only beats is not', async (t) => {
  const { herdr, attention } = follow(t, { silentMs: 4_000, retryMs: 60_000 });
  herdr.snapshot(terminal('t1', tmpdir(), working));
  attention.tabsOpen(1);
  await until(() => workingIn(attention), [[tmpdir(), 1]]);
  for (let beat = 0; beat < 50; beat += 1) {
    herdr.say({ method: 'heartbeat', params: { seq: 1 } });
    await sleep(100);
  }
  assert.deepEqual(workingIn(attention), [[tmpdir(), 1]]);
  await until(() => workingIn(attention), []);
  await until(() => alive(herdr.starts()[0].pid), false);
});

test('an hc that never sends a heartbeat may stay silent', async (t) => {
  const { herdr, attention } = follow(t, { silentMs: 300 });
  herdr.snapshot(terminal('t1', tmpdir(), working));
  attention.tabsOpen(1);
  await until(() => workingIn(attention), [[tmpdir(), 1]]);
  await sleep(1_500);
  assert.deepEqual(workingIn(attention), [[tmpdir(), 1]]);
  assert.equal(herdr.starts().length, 1);
});

/** Asks with headers and addresses that `fetch` does not let a test choose. */
const status = (url: string, options: { headers?: Record<string, string>; host?: string }, body: object) =>
  new Promise<number | undefined>((resolve, reject) => {
    const { port, pathname } = new URL(url);
    request({ host: '127.0.0.1', port, path: pathname, method: 'POST', ...options }, (res) => {
      res.resume();
      resolve(res.statusCode);
    }).on('error', reject).end(JSON.stringify(body));
  });

test('the server scopes alerts to a tenant, counts them, and focuses a pane by the id of its alert only', async (t) => {
  const pages = await startPages(t);
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'attention-test-')));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const [shop, blog] = ['shop', 'blog'].map((name) => makeRepo(join(folder, name)));
  const outside = join(folder, 'notes');
  mkdirSync(outside);
  const ws = (sessions: object[] = []) => ({ id: 'a', name: 'a', status: 'on-track', headline: 'Fine.', sessions });
  const desk = await pages.briefIn(shop, 'shop-desk', ws([{ terminal: 't3', name: 'helper', state: 'working', detail: 'helps' }]));
  await pages.briefIn(blog, 'blog-desk', ws());
  const shopRoot = new URL('../../', desk).href;
  const root = shopRoot.replace(/t\/[^/]+\/$/, '');

  const secret = 'deploy --key hunter2';
  pages.herdr.snapshot(
    terminal('t1', shop, blocked(secret), 1_000), terminal('t2', blog, blocked('two'), 2_000),
    terminal('t3', outside, blocked('three'), 3_000), terminal('t4', outside, working), terminal('t5', outside, blocked(secret), 4_000),
  );
  const get = async (url: string) => (await fetch(url)).json();
  assert.deepEqual(await get(`${root}api/attention`), []);
  assert.deepEqual(pages.herdr.starts(), [], 'a plain request does not start hc');
  const tab = new AbortController();
  t.after(() => tab.abort());
  await fetch(`${root}stream`, { signal: tab.signal });

  const ids = async (base: string, here = true) => (await get(`${base}api/attention`))
    .filter((a: { isHere: boolean }) => a.isHere === here).map((a: { terminal: string }) => a.terminal);
  await until(() => ids(shopRoot, false), ['t2', 't5']);
  assert.deepEqual(await ids(shopRoot), ['t1', 't3'], 'a brief of the shop lists t3');
  const counts = (await get(`${root}api/tenants`)).map(({ name, blocked }: { name: string; blocked: number }) => [name, blocked]);
  assert.deepEqual(counts, [['blog', 1], ['shop', 2]]);

  const [first] = await get(`${shopRoot}api/attention`);
  assert.deepEqual(Object.keys(first).sort(), ['address', 'agent', 'id', 'isHere', 'isLocating', 'kind', 'links', 'since', 'summary', 'tenantHref', 'tenantName', 'terminal']);
  assert.equal(new URL(first.tenantHref, root).href, `${shopRoot}ea/`);

  const start = await (await fetch(new URL('/', root), {
    headers: { cookie: (await fetch(desk, { headers: { accept: 'text/html' } })).headers.get('set-cookie')!.split(';')[0] },
  })).text();
  assert.deepEqual(start.match(/\d+ blocked/g), ['1 blocked', '1 blocked', '2 blocked']);
  assert.match(start, /<span class="blocked">1 blocked outside this list</, 't5 works in no repository');
  assert.ok(!start.includes('hunter2') && !start.includes('t1<'), 'the start page shows no command');

  const focus = new URL(first.links.focus.href, root).href;
  const go = (body: object) => fetch(focus, { method: 'POST', body: JSON.stringify(body) });
  assert.equal((await go({ id: 'nope', agentPane: { host: 'herdr', id: 't9' }, bin: '/bin/sh' })).status, 404);
  assert.equal((await go({})).status, 404);
  assert.deepEqual(pages.herdr.focused(), []);
  assert.deepEqual(await (await go({ id: first.id, terminal: 't9' })).json(), { result: 'shown' });
  assert.deepEqual(pages.herdr.focused(), ['do agent.focus --terminal t1']);
  assert.equal(await status(focus, { headers: { origin: 'https://evil.example' } }, { id: first.id }), 403);
});

test('only this machine may report an alert', async (t) => {
  const pages = await startPages(t);
  const root = new URL('../../../../', await pages.briefIn(tmpdir(), 'desk', { id: 'a', name: 'a', status: 'on-track', headline: 'Fine.' })).href;
  const url = `${root}api/attention`;
  assert.equal(await status(url, {}, report()), 200);
  assert.equal(await status(url, { headers: { 'x-forwarded-for': '10.0.0.9' } }, report()), 403);
  assert.equal(await status(url, { headers: { origin: 'https://evil.example' } }, report()), 403);
  assert.equal(await status(url.replace(/\/[0-9a-f]{32}\//, '/wrong/'), {}, report()), 404);
  const lan = Object.values(networkInterfaces()).flat().find((i) => i?.family === 'IPv4' && !i.internal)?.address;
  if (lan) assert.equal(await status(url, { host: lan }, report()), 403);
  assert.equal((await (await fetch(url)).json()).length, 1);
});
