import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { tenantKey, tenantOf } from '../agent-pages/tenant.mts';
import { guardScratch } from './page-harness.mts';
import { addWorktree, makeRepo } from './scratch-repo.mts';

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'tenant-test-')));
const guarded = guardScratch(scratch);
after(() => guarded.stop());

test('a repository, its subfolders and its worktrees are one tenant', () => {
  const repo = makeRepo(join(scratch, 'shop'));
  const sub = join(repo, 'src', 'deep');
  mkdirSync(sub, { recursive: true });
  const worktree = addWorktree(repo, join(scratch, 'elsewhere', 'shop-side'));

  assert.equal(tenantOf(repo), repo);
  assert.equal(tenantOf(sub), repo);
  assert.equal(tenantOf(worktree), repo);
});

test('a folder outside a repository is its own tenant', () => {
  const loose = join(scratch, 'loose');
  mkdirSync(loose);
  assert.equal(tenantOf(loose), loose);
});

test('a server start gives a session from an older version its tenant, unless its folder is gone', async (t) => {
  symlinkSync('/usr/bin/true', join(scratch, 'open'));
  symlinkSync('/usr/bin/false', join(scratch, 'hc'));
  const home = join(scratch, 'home');
  const env = { ...process.env, AGENT_PAGES_HOME: home, AGENT_PAGES_HOST: '127.0.0.1', AGENT_PAGES_URL: '', AGENT_PAGES_PORT: '0', PATH: `${scratch}:${process.env.PATH}` };
  const grill = (cwd: string, ...args: string[]) => execFileSync(process.execPath, [
    join(import.meta.dirname, '..', 'agent-pages', 'grill', 'cli.mts'), ...args,
  ], { encoding: 'utf8', cwd, env });
  t.after(() => { try { grill(scratch, 'stop'); } catch {} });
  const side = addWorktree(makeRepo(join(scratch, 'upgraded')), join(scratch, 'upgraded-side'));
  const round = join(scratch, 'round.json');
  writeFileSync(round, JSON.stringify({
    questions: [{ id: 'one', question: 'Ready?', options: [{ label: 'Yes', recommended: true }, { label: 'No' }] }],
  }));
  const push = (topic: string) =>
    grill(side, 'round', join(scratch, 'sessions', topic), round, '--topic', topic).match(/http\S+/)![0];
  const keptUrl = push('kept');
  push('gone');

  grill(scratch, 'stop');
  const sessionsFile = join(home, 'sessions.json');
  type Stored = { tenant?: string; topic: string };
  const stored = (): Stored[] => JSON.parse(readFileSync(sessionsFile, 'utf8'));
  writeFileSync(sessionsFile, JSON.stringify(stored().map(
    ({ tenant, ...s }) => (s.topic === 'gone' ? { ...s, cwd: join(scratch, 'removed') } : s),
  )));
  const reopened = grill(scratch, 'open', join(scratch, 'sessions', 'kept')).split('\n')[0];
  const onPort = (url: string, port: string) => Object.assign(new URL(url), { port }).href;
  assert.equal(reopened, onPort(keptUrl, new URL(reopened).port));
  const tenantPage = reopened.split('#')[0];

  const topicsAt = async (page: string) =>
    (await (await fetch(`${page}api/sessions`)).json()).map((s: { topic: string }) => s.topic).sort();
  assert.deepEqual(await topicsAt(tenantPage), ['kept']);
  assert.deepEqual(await topicsAt(new URL('../no-tenant/', tenantPage).href), ['gone']);
  const reached = grill(scratch, 'open', join(scratch, 'sessions', 'gone')).split('\n')[0];
  assert.match(new URL(reached).pathname, /\/t\/no-tenant\/$/);
  assert.equal((await fetch(reached)).status, 200);
  assert.equal(stored().find((s) => s.topic === 'gone')!.tenant, undefined);
});

test('list shows a session from an older version before any server has started', (t) => {
  const home = join(scratch, 'list-home');
  const env = { ...process.env, AGENT_PAGES_HOME: home, AGENT_PAGES_HOST: '127.0.0.1', AGENT_PAGES_URL: '', AGENT_PAGES_PORT: '0', PATH: `${scratch}:${process.env.PATH}` };
  const grill = (cwd: string, ...args: string[]) => execFileSync(process.execPath, [
    join(import.meta.dirname, '..', 'agent-pages', 'grill', 'cli.mts'), ...args,
  ], { encoding: 'utf8', cwd, env });
  t.after(() => { try { grill(scratch, 'stop'); } catch {} });
  const repo = makeRepo(join(scratch, 'listed'));
  grill(repo, 'round', join(scratch, 'sessions', 'waits'), join(scratch, 'round.json'), '--topic', 'waits');
  grill(scratch, 'stop');
  const sessionsFile = join(home, 'sessions.json');
  const older = JSON.parse(readFileSync(sessionsFile, 'utf8')).map(({ tenant, ...s }: { tenant: string }) => s);
  writeFileSync(sessionsFile, JSON.stringify(older));

  assert.match(grill(repo, 'list', '--open'), /^waits\tround 1 open\t/m);
});

test('a worktree of a bare repository belongs to the bare repository', () => {
  const bare = join(scratch, 'bare.git');
  execFileSync('git', ['clone', '--quiet', '--bare', makeRepo(join(scratch, 'bare-source')), bare], { stdio: 'ignore' });
  const worktree = join(scratch, 'bare-worktree');
  execFileSync('git', ['worktree', 'add', '--quiet', '-b', 'side', worktree], { cwd: bare, stdio: 'ignore' });

  assert.equal(tenantOf(worktree), bare);
});

test('a tenant key names the folder and keeps two folders of one name apart', () => {
  assert.match(tenantKey('/a/shop'), /^shop-[0-9a-f]{6}$/);
  assert.notEqual(tenantKey('/a/shop'), tenantKey('/b/shop'));
  assert.match(tenantKey('/a/my shop'), /^my-shop-[0-9a-f]{6}$/);
});
