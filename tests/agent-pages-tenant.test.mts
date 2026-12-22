import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { tenantKey, tenantOf } from '../agent-pages/tenant.mts';
import { addWorktree, makeRepo } from './scratch-repo.mts';

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'tenant-test-')));
after(() => rmSync(scratch, { recursive: true, force: true }));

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
  const home = join(scratch, 'home');
  const env = { ...process.env, AGENT_PAGES_HOME: home, AGENT_PAGES_HOST: '127.0.0.1', PATH: `${scratch}:${process.env.PATH}` };
  const grill = (cwd: string, ...args: string[]) => execFileSync(process.execPath, [
    join(import.meta.dirname, '..', 'agent-pages', 'grill', 'cli.mts'), ...args,
  ], { encoding: 'utf8', cwd, env });
  t.after(() => grill(scratch, 'stop'));
  const side = addWorktree(makeRepo(join(scratch, 'upgraded')), join(scratch, 'upgraded-side'));
  const round = join(scratch, 'round.json');
  writeFileSync(round, JSON.stringify({
    questions: [{ id: 'one', question: 'Ready?', options: [{ label: 'Yes', recommended: true }, { label: 'No' }] }],
  }));
  const push = (topic: string) =>
    grill(side, 'round', join(scratch, 'sessions', topic), round, '--topic', topic).match(/http\S+/)![0];
  const tenantPage = push('kept').split('#')[0];
  push('gone');

  grill(scratch, 'stop');
  const sessionsFile = join(home, 'sessions.json');
  const older = JSON.parse(readFileSync(sessionsFile, 'utf8')).map(
    ({ tenant, ...s }: { tenant: string; topic: string }) =>
      s.topic === 'gone' ? { ...s, cwd: join(scratch, 'removed') } : s,
  );
  writeFileSync(sessionsFile, JSON.stringify(older));
  grill(scratch, 'open', join(scratch, 'sessions', 'kept'));

  const topicsAt = async (page: string) =>
    (await (await fetch(`${page}api/sessions`)).json()).map((s: { topic: string }) => s.topic).sort();
  assert.deepEqual(await topicsAt(tenantPage), ['kept']);
  assert.deepEqual(await topicsAt(new URL('../..', tenantPage).href), ['gone', 'kept']);
});

test('a tenant key names the folder and keeps two folders of one name apart', () => {
  assert.match(tenantKey('/a/shop'), /^shop-[0-9a-f]{6}$/);
  assert.notEqual(tenantKey('/a/shop'), tenantKey('/b/shop'));
  assert.match(tenantKey('/a/my shop'), /^my-shop-[0-9a-f]{6}$/);
});
