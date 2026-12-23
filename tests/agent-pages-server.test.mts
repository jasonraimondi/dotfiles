import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { makeRepo } from './scratch-repo.mts';

test('the tenant menu opens the brief of a tenant that has one, else its grills', async (t) => {
  const scratch = mkdtempSync(join(tmpdir(), 'agent-pages-test-'));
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
  const question = (id: string) => ({ id, question: 'Ready?', options: [{ label: 'Yes', recommended: true }, { label: 'No' }] });
  const round = join(scratch, 'round.json');
  writeFileSync(round, JSON.stringify({ questions: [question('one')] }));
  const grill = (cwd: string, topic: string) =>
    runIn(cwd, 'grill', 'round', join(scratch, 'sessions', topic), round, '--topic', topic).match(/http\S+/)![0];
  const shop = makeRepo(join(scratch, 'shop'));
  const shopPage = grill(shop, 'shop-grill').split('#')[0];
  const blogPage = grill(makeRepo(join(scratch, 'blog')), 'blog-grill').split('#')[0];
  const root = new URL('../..', shopPage).href;
  type Entry = { name: string; href: string; waiting: number };
  const menu = async (page: string) =>
    (await (await fetch(`${page}api/tenants`)).json())
      .map(({ name, href, waiting }: Entry) => [name, new URL(href, root).href, waiting]);

  assert.deepEqual(await menu(root), [
    ['All tenants', root, 2],
    ['blog', blogPage, 1],
    ['shop', shopPage, 1],
  ]);

  const file = join(scratch, 'brief.json');
  writeFileSync(file, JSON.stringify({ title: 'Shop brief', asOf: '2026-01-01T00:00:00Z', summary: 'Update', workstreams: [
    { id: 'api', name: 'API', headline: 'Decide', status: 'waiting-on-you', questions: [question('a'), question('b')] },
  ] }));
  const brief = runIn(shop, 'ea', 'brief', join(scratch, 'desk'), file).split('\n')[0];
  const withBrief = [
    ['All tenants', `${root}ea/`, 4],
    ['blog', blogPage, 1],
    ['shop', `${shopPage}ea/`, 3],
  ];
  assert.deepEqual(await menu(shopPage), withBrief);
  assert.deepEqual(await menu(blogPage), withBrief);
  assert.equal((await fetch(`${shopPage}ea/`)).url, brief);
});

test('every page imports from the shared script only what it exports', async (t) => {
  const scratch = mkdtempSync(join(tmpdir(), 'agent-pages-test-'));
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
  for (const page of [root, brief]) {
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

test('a page loads the shared scripts and the library below every tenant, and no other file', async (t) => {
  const scratch = mkdtempSync(join(tmpdir(), 'agent-pages-test-'));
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
    for (const page of [base, base + brief.slice(tenantRoot.length)]) {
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
