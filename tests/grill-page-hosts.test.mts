import { test } from 'node:test';
import assert from 'node:assert/strict';
import { type AgentPane, detectPane, focusPane, parseAgentPane, type Runner } from '../agent-pages/hosts.mts';

const which = (name: string) => `/bin/${name}`;

function fakeRunner(codes: Record<string, number> = {}) {
  const calls: string[] = [];
  const run: Runner = async (bin, args) => {
    calls.push([bin, ...args].join(' '));
    return codes[bin] ?? 0;
  };
  return { run, calls };
}

test('HC_TERMINAL_ID means a Herdr pane, ahead of the terminal app', () => {
  const pane = detectPane({ HC_TERMINAL_ID: 't7', TERM_PROGRAM: 'ghostty' }, which);
  assert.deepEqual(pane, {
    host: 'herdr', id: 't7', label: 'Herdr t7', bin: '/bin/herdr-app', raise: ['-b', 'dev.herdr.app'],
  });
});

test('REX_BLOCK means a Rex block', () => {
  const pane = detectPane({ REX_BLOCK: 'b42' }, which);
  assert.equal(pane?.host, 'rex');
  assert.equal(pane?.id, 'b42');
  assert.equal(pane?.bin, '/bin/rex');
  assert.deepEqual(pane?.raise, ['-b', 'com.superlogical.rex']);
});

test('TERM_PROGRAM alone only names the app to raise', () => {
  const pane = detectPane({ TERM_PROGRAM: 'iTerm.app' }, which);
  assert.deepEqual(pane, { host: 'app', id: 'iTerm.app', label: 'iTerm', raise: ['-a', 'iTerm'] });
  const bundled = detectPane({ TERM_PROGRAM: 'ghostty', __CFBundleIdentifier: 'com.mitchellh.ghostty' }, which);
  assert.deepEqual(bundled?.raise, ['-b', 'com.mitchellh.ghostty']);
});

test('no host in the environment means no link', () => {
  assert.equal(detectPane({}, which), undefined);
});

test('a host whose command is missing falls back to raising its app', () => {
  const pane = detectPane({ HC_TERMINAL_ID: 't7' }, () => undefined);
  assert.equal(pane?.host, 'app');
  assert.deepEqual(pane?.raise, ['-b', 'dev.herdr.app']);
});

const herdr: AgentPane = {
  host: 'herdr', id: 't7', label: 'Herdr t7', bin: '/bin/herdr-app', raise: ['-b', 'dev.herdr.app'],
};

test('focusing a Herdr pane focuses the terminal, then raises the app', async () => {
  const { run, calls } = fakeRunner();
  assert.equal(await focusPane(herdr, run), 'shown');
  assert.deepEqual(calls, ['/bin/herdr-app do agent.focus --terminal t7', 'open -b dev.herdr.app']);
});

test('a gone pane says so and still raises the app', async () => {
  const { run, calls } = fakeRunner({ '/bin/herdr-app': 1 });
  assert.equal(await focusPane(herdr, run), 'gone');
  assert.deepEqual(calls.at(-1), 'open -b dev.herdr.app');
});

test('focusing a Rex block runs rex focus', async () => {
  const { run, calls } = fakeRunner();
  const rex: AgentPane = { host: 'rex', id: 'b42', label: 'Rex b42', bin: '/bin/rex', raise: ['-b', 'com.superlogical.rex'] };
  assert.equal(await focusPane(rex, run), 'shown');
  assert.deepEqual(calls, ['/bin/rex focus b42', 'open -b com.superlogical.rex']);
});

test('an app pane only raises the app', async () => {
  const { run, calls } = fakeRunner();
  assert.equal(await focusPane({ host: 'app', id: 'iTerm.app', label: 'iTerm', raise: ['-a', 'iTerm'] }, run), 'shown');
  assert.deepEqual(calls, ['open -a iTerm']);
});

test('parseAgentPane accepts valid panes and refuses forged commands or shapes', () => {
  assert.equal(parseAgentPane(undefined), null);
  assert.equal(parseAgentPane(null), null);
  assert.deepEqual(parseAgentPane(herdr), herdr);
  const appPane = { host: 'app', id: 'iTerm.app', label: 'iTerm', raise: ['-a', 'iTerm'] };
  assert.deepEqual(parseAgentPane(appPane), appPane);
  for (const bad of [
    'herdr',
    { host: 'other', id: 't1', label: 'x', raise: ['-a', 'x'] },
    { host: 'herdr', id: '', label: 'x', bin: '/bin/herdr-app', raise: ['-b', 'dev.herdr.app'] },
    { host: 'herdr', id: 't1', label: 'x', bin: '/bin/rm', raise: ['-b', 'dev.herdr.app'] },
    { host: 'herdr', id: 't1', label: 'x', bin: 'herdr-app', raise: ['-b', 'dev.herdr.app'] },
    { host: 'herdr', id: 't1', label: 'x', bin: '/bin/herdr-app', raise: ['-x', 'dev.herdr.app'] },
  ]) {
    assert.throws(() => parseAgentPane(bad), /agentPane/);
  }
});
