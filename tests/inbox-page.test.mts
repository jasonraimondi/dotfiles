import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { makeRepo } from './scratch-repo.mts';

test('the Inbox groups live requests and keeps replies until a waiter collects them', async (t) => {
  const scratch = mkdtempSync(join(tmpdir(), 'inbox-test-'));
  symlinkSync('/usr/bin/true', join(scratch, 'open'));
  const run = (page: string, ...args: string[]) => execFileSync(process.execPath, [
    join(import.meta.dirname, '..', 'agent-pages', page, 'cli.mts'), ...args,
  ], {
    encoding: 'utf8',
    env: { ...process.env, AGENT_PAGES_HOME: join(scratch, 'home'), AGENT_PAGES_HOST: '127.0.0.1', AGENT_PAGES_PORT: '0', PATH: `${scratch}:${process.env.PATH}` },
  });
  t.after(() => {
    run('ea', 'stop');
    rmSync(scratch, { recursive: true, force: true });
  });
  const question = (id: string) => ({ id, question: 'Ready?', options: [{ label: 'Yes', recommended: true }, { label: 'No' }] });
  const file = join(scratch, 'input.json');
  const desk = join(scratch, 'desk');
  function brief(dir: string, title: string) {
    writeFileSync(file, JSON.stringify({ title, asOf: '2026-01-01T00:00:00Z', summary: 'Update', workstreams: [
      { id: 'api', name: 'API', headline: 'Decide', status: 'waiting-on-you', questions: [question('a'), question('b')] },
    ] }));
    return run('ea', 'brief', dir, file).split('\n')[0];
  }
  const url = brief(desk, 'First');
  const root = new URL('../..', url).href;
  const json = async (path: string) => (await fetch(root + path)).json();
  const rows = () => json('inbox/api/rows');
  const post = async (base: string, path: string, body: unknown) => {
    const res = await fetch(`${base}api/${path}`, { method: 'POST', body: JSON.stringify(body) });
    assert.equal(res.status, 200, await res.text());
  };
  const inbox = (await json('api/pages')).find((p: { name: string }) => p.name === 'Inbox');
  assert.equal(new URL(inbox.href, root).href, `${root}inbox/`);
  assert.equal((await fetch(root + 'inbox/')).status, 200);
  assert.equal((await fetch(new URL('/inbox/api/rows', root))).status, 404);
  const dir = join(scratch, 'grill');
  const round = join(scratch, 'round.json');
  const settled = ['a', 'b'].map((id) => ({ id, decision: `Keep ${id}`, reason: 'It works.' }));
  writeFileSync(round, JSON.stringify({ questions: [question('one')], settled }));
  const grill = () => run('grill', 'round', dir, round, '--topic', 'Design').match(/http\S+/)![0];
  const link = grill();
  const session = new URL(link).hash.slice(1);
  brief(join(scratch, 'other'), 'Second');
  const titles = async () => (await rows()).map((r: { title: string }) => r.title);
  assert.deepEqual(await titles(), ['First', 'Design', 'Second']);
  const veto = (id: string, vetoed: boolean) => post(root, 'veto', { session, round: 1, id, vetoed, reason: 'Change it' });
  await veto('a', true);
  await veto('a', false);
  assert.deepEqual(await titles(), ['First', 'Design', 'Second']);
  await post(root, 'draft', { session, round: 1, id: 'one', selected: ['Yes'], notes: '' });
  const [draft, first] = await rows();
  assert.equal(new URL(draft.href, root).href, link);
  assert.equal(new URL(first.href, root).href, url);
  assert.deepEqual([draft.drafts, draft.open, first.open], [1, 0, 2]);
  await veto('a', true);
  await veto('b', true);
  await post(root, 'round-note', { session, round: 1, notes: 'Check both' });
  assert.equal((await rows())[0].drafts, 4);
  await post(root, 'submit', { session, round: 1 });
  assert.deepEqual(await titles(), ['First', 'Second', 'Design']);
  grill();
  assert.equal((await rows())[2].uncollected, 1);
  run('grill', 'wait', dir, '--timeout', '0');
  assert.equal((await rows())[2].uncollected, 0);
  await post(root, 'abort', { session, round: 2 });
  assert.deepEqual(await titles(), ['First', 'Second']);
  await post(url, 'draft', { brief: 1, key: 'api/a', picked: ['Yes'], notes: '' });
  await post(url, 'submit', { brief: 1 });
  brief(desk, 'Revised');
  const revised = (await rows())[1];
  assert.deepEqual([revised.title, revised.open, revised.uncollected], ['Revised', 1, 1]);
  await post(url, 'note', { notes: 'More' });
  assert.equal((await rows())[0].drafts, 1);
  await post(url, 'submit', { brief: 2 });
  run('ea', 'wait', desk, '--timeout', '0');
  assert.equal((await rows())[1].uncollected, 1);
  run('ea', 'wait', desk, '--timeout', '0');
  assert.equal((await rows())[1].uncollected, 0);
});

test('every page imports from the shared script only what it exports', async (t) => {
  const scratch = mkdtempSync(join(tmpdir(), 'inbox-test-'));
  symlinkSync('/usr/bin/true', join(scratch, 'open'));
  const run = (page: string, ...args: string[]) => execFileSync(process.execPath, [
    join(import.meta.dirname, '..', 'agent-pages', page, 'cli.mts'), ...args,
  ], {
    encoding: 'utf8',
    env: { ...process.env, AGENT_PAGES_HOME: join(scratch, 'home'), AGENT_PAGES_HOST: '127.0.0.1', AGENT_PAGES_PORT: '0', PATH: `${scratch}:${process.env.PATH}` },
  });
  t.after(() => {
    run('ea', 'stop');
    rmSync(scratch, { recursive: true, force: true });
  });
  const file = join(scratch, 'input.json');
  writeFileSync(file, JSON.stringify({ title: 'Brief', asOf: '2026-01-01T00:00:00Z', summary: 'Update', workstreams: [
    { id: 'api', name: 'API', headline: 'Decide', status: 'on-track' },
  ] }));
  const brief = run('ea', 'brief', join(scratch, 'desk'), file).split('\n')[0];
  const root = new URL('../..', brief).href;
  for (const page of [root, brief, `${root}inbox/`]) {
    const html = await (await fetch(page)).text();
    const [, names, specifier] = html.match(/import \{([^}]+)\} from '([^']*pages\.js)'/)!;
    const script = await fetch(new URL(specifier, page));
    assert.equal(script.status, 200, `${specifier} from ${page}`);
    assert.match(script.headers.get('content-type')!, /javascript/);
    const body = await script.text();
    for (const name of names.split(',').map((n) => n.trim())) {
      assert.match(body, new RegExp(`export (async )?function ${name}\\b`), `${name}, imported by ${page}`);
    }
  }
});

test('the Inbox of a tenant shows its rows, and the Inbox of every tenant names the tenant of each row', async (t) => {
  const scratch = mkdtempSync(join(tmpdir(), 'inbox-test-'));
  symlinkSync('/usr/bin/true', join(scratch, 'open'));
  const runIn = (cwd: string, page: string, ...args: string[]) => execFileSync(process.execPath, [
    join(import.meta.dirname, '..', 'agent-pages', page, 'cli.mts'), ...args,
  ], {
    encoding: 'utf8',
    cwd,
    env: { ...process.env, AGENT_PAGES_HOME: join(scratch, 'home'), AGENT_PAGES_HOST: '127.0.0.1', AGENT_PAGES_PORT: '0', PATH: `${scratch}:${process.env.PATH}` },
  });
  t.after(() => {
    runIn(scratch, 'grill', 'stop');
    rmSync(scratch, { recursive: true, force: true });
  });
  const round = join(scratch, 'round.json');
  writeFileSync(round, JSON.stringify({
    questions: [{ id: 'one', question: 'Ready?', options: [{ label: 'Yes', recommended: true }, { label: 'No' }] }],
  }));
  const grill = (cwd: string, topic: string) =>
    runIn(cwd, 'grill', 'round', join(scratch, 'sessions', topic), round, '--topic', topic).match(/http\S+/)![0];
  const shopLink = grill(makeRepo(join(scratch, 'shop')), 'Shop design');
  const blogLink = grill(makeRepo(join(scratch, 'blog')), 'Blog design');
  const brief = join(scratch, 'brief.json');
  writeFileSync(brief, JSON.stringify({ title: 'Notes brief', asOf: '2026-01-01T00:00:00Z', summary: 'Update', workstreams: [
    { id: 'api', name: 'API', headline: 'Decide', status: 'waiting-on-you', questions: [
      { id: 'a', question: 'Ready?', options: [{ label: 'Yes', recommended: true }, { label: 'No' }] },
    ] },
  ] }));
  runIn(makeRepo(join(scratch, 'notes')), 'ea', 'brief', join(scratch, 'desk'), brief);
  const shopPages = shopLink.split('#')[0];
  const everyTenant = new URL('../..', shopPages).href;
  const rows = async (pages: string) => (await fetch(`${pages}inbox/api/rows`)).json();

  const ofShop = await rows(shopPages);
  assert.deepEqual(ofShop.map((r: { title: string }) => r.title), ['Shop design']);
  assert.equal(ofShop[0].tenantName, undefined);

  const ofAll = await rows(everyTenant);
  assert.deepEqual(
    ofAll.map((r: { title: string; tenantName: string }) => [r.title, r.tenantName]),
    [['Shop design', 'shop'], ['Blog design', 'blog'], ['Notes brief', 'notes']],
  );
  assert.equal(new URL(ofAll[1].href, everyTenant).href, blogLink);

  const menu = await (await fetch(`${everyTenant}api/tenants`)).json();
  assert.deepEqual(menu.map((t: { name: string }) => t.name), ['All tenants', 'blog', 'notes', 'shop']);
});

test('a page loads the shared scripts and the library below every tenant, and no other file', async (t) => {
  const scratch = mkdtempSync(join(tmpdir(), 'inbox-test-'));
  symlinkSync('/usr/bin/true', join(scratch, 'open'));
  const run = (page: string, ...args: string[]) => execFileSync(process.execPath, [
    join(import.meta.dirname, '..', 'agent-pages', page, 'cli.mts'), ...args,
  ], {
    encoding: 'utf8',
    env: { ...process.env, AGENT_PAGES_HOME: join(scratch, 'home'), AGENT_PAGES_HOST: '127.0.0.1', AGENT_PAGES_PORT: '0', PATH: `${scratch}:${process.env.PATH}` },
  });
  t.after(() => {
    run('ea', 'stop');
    rmSync(scratch, { recursive: true, force: true });
  });
  const file = join(scratch, 'input.json');
  writeFileSync(file, JSON.stringify({ title: 'Brief', asOf: '2026-01-01T00:00:00Z', summary: 'Update', workstreams: [
    { id: 'api', name: 'API', headline: 'Decide', status: 'on-track' },
  ] }));
  const brief = run('ea', 'brief', join(scratch, 'desk'), file).split('\n')[0];
  const tenantRoot = new URL('../..', brief).href;
  assert.match(tenantRoot, /\/t\/[^/]+\/$/);
  const root = tenantRoot.replace(/t\/[^/]+\/$/, '');
  for (const base of [root, tenantRoot]) {
    for (const name of ['pages.js', 'ui.js', 'vendor/preact.mjs', 'vendor/hooks.mjs', 'vendor/htm.mjs']) {
      const res = await fetch(base + name);
      assert.equal(res.status, 200, base + name);
      assert.match(res.headers.get('content-type')!, /javascript/);
      assert.match(await res.text(), /export\b/, `${name} is a module`);
    }
    for (const name of ['server.mts', 'store.mts', 'vendor/LICENSE-preact', 'vendor/README.md', 'vendor/preact.mjs.map']) {
      assert.equal((await fetch(base + name)).status, 404, base + name);
    }
    for (const page of [base, `${base}inbox/`, base + brief.slice(tenantRoot.length)]) {
      const html = await (await fetch(page)).text();
      const map: Record<string, string> = JSON.parse(html.match(/<script type="importmap">([\s\S]*?)<\/script>/)![1]).imports;
      assert.deepEqual(Object.keys(map).sort(), ['htm', 'preact', 'preact/hooks']);
      const ui = html.match(/from '([^']*ui\.js)'/)![1];
      for (const target of [...Object.values(map), ui]) {
        assert.equal((await fetch(new URL(target, page))).status, 200, `${target} from ${page}`);
      }
    }
  }
});
