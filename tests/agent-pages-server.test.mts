import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { promisify } from 'node:util';
import { makeRepo } from './scratch-repo.mts';

test('the list of tenants opens the brief of a tenant that has one, else its grills', async (t) => {
  const scratch = mkdtempSync(join(tmpdir(), 'agent-pages-test-'));
  symlinkSync('/usr/bin/true', join(scratch, 'open'));
  const runIn = (cwd: string, page: string, ...args: string[]) => execFileSync(process.execPath, [
    join(import.meta.dirname, '..', 'agent-pages', page, 'cli.mts'), ...args,
  ], {
    encoding: 'utf8',
    cwd,
    env: { ...process.env, AGENT_PAGES_HOME: join(scratch, 'home'), AGENT_PAGES_HOST: '127.0.0.1', AGENT_PAGES_URL: '', AGENT_PAGES_PORT: '0', PATH: `${scratch}:${process.env.PATH}` },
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
  const entries = async (page: string) =>
    (await (await fetch(`${page}api/tenants`)).json())
      .map(({ name, href, waiting }: Entry) => [name, new URL(href, root).href, waiting]);

  assert.deepEqual(await entries(root), [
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
  assert.deepEqual(await entries(shopPage), withBrief);
  assert.deepEqual(await entries(blogPage), withBrief);
  assert.equal((await fetch(`${shopPage}ea/`)).url, brief);
});

test('every page imports from the shared script only what it exports', async (t) => {
  const scratch = mkdtempSync(join(tmpdir(), 'agent-pages-test-'));
  symlinkSync('/usr/bin/true', join(scratch, 'open'));
  const run = (page: string, ...args: string[]) => execFileSync(process.execPath, [
    join(import.meta.dirname, '..', 'agent-pages', page, 'cli.mts'), ...args,
  ], {
    encoding: 'utf8',
    env: { ...process.env, AGENT_PAGES_HOME: join(scratch, 'home'), AGENT_PAGES_HOST: '127.0.0.1', AGENT_PAGES_URL: '', AGENT_PAGES_PORT: '0', PATH: `${scratch}:${process.env.PATH}` },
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
    env: { ...process.env, AGENT_PAGES_HOME: join(scratch, 'home'), AGENT_PAGES_HOST: '127.0.0.1', AGENT_PAGES_URL: '', AGENT_PAGES_PORT: '0', PATH: `${scratch}:${process.env.PATH}` },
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
    for (const name of ['pages.js', 'ui.js', 'message.mjs', 'answer.mjs', 'blank.mjs', 'settings.mjs', 'vendor/preact.mjs', 'vendor/hooks.mjs', 'vendor/htm.mjs']) {
      const res = await fetch(base + name);
      assert.equal(res.status, 200, base + name);
      assert.match(res.headers.get('content-type')!, /javascript/);
      assert.match(await res.text(), /export\b/, `${name} is a module`);
    }
    const settings = await fetch(base + 'settings');
    assert.equal(settings.status, 200);
    assert.match(settings.headers.get('content-type')!, /html/);
    const imported = (await settings.text()).match(/from '([^']*settings\.mjs)'/)![1];
    assert.equal(new URL(imported, settings.url).href, base + 'settings.mjs', 'the settings page keeps the tenant');
    for (const name of ['server.mts', 'store.mts', 'vendor/LICENSE-preact', 'vendor/README.md', 'vendor/preact.mjs.map']) {
      assert.equal((await fetch(base + name)).status, 404, base + name);
    }
    for (const page of [base, base + brief.slice(tenantRoot.length)]) {
      const html = await (await fetch(page)).text();
      for (const id of ['tenants', 'page-header']) {
        const [, content] = html.split(new RegExp(`id="${id}"[^>]*>([^<]*<[^>]*)`));
        assert.match(content, /^<\/(nav|header)$/, `${page} has one empty #${id} for pages.js to fill`);
      }
      const map: Record<string, string> = JSON.parse(html.match(/<script type="importmap">([\s\S]*?)<\/script>/)![1]).imports;
      assert.deepEqual(Object.keys(map).sort(), ['htm', 'preact', 'preact/hooks']);
      const ui = html.match(/from '([^']*ui\.js)'/)![1];
      for (const target of [...Object.values(map), ui]) {
        assert.equal((await fetch(new URL(target, page))).status, 200, `${target} from ${page}`);
      }
    }
  }
});

const currentPages = join(import.meta.dirname, '..', 'agent-pages');

/** Agents that push to a server of their own, and the URLs that they opened in a browser. */
function scratchAgents(t: TestContext, port = 0) {
  const scratch = mkdtempSync(join(tmpdir(), 'agent-pages-test-'));
  const opened = join(scratch, 'opened');
  writeFileSync(join(scratch, 'open'), `#!/bin/sh\necho "$1" >> '${opened}'\n`, { mode: 0o755 });
  const env = { ...process.env, AGENT_PAGES_HOME: join(scratch, 'home'), AGENT_PAGES_HOST: '127.0.0.1', AGENT_PAGES_URL: '', AGENT_PAGES_PORT: String(port), PATH: `${scratch}:${process.env.PATH}` };
  const run = async (args: string[], { cwd = scratch, pages = currentPages } = {}) =>
    (await promisify(execFile)(process.execPath, [join(pages, args[0], 'cli.mts'), ...args.slice(1)], { cwd, env })).stdout;
  t.after(async () => {
    await run(['grill', 'stop']);
    rmSync(scratch, { recursive: true, force: true });
  });
  const round = join(scratch, 'round.json');
  writeFileSync(round, JSON.stringify({ questions: [{ id: 'one', question: 'Ready?', options: [{ label: 'Yes', recommended: true }, { label: 'No' }] }] }));
  const brief = join(scratch, 'brief.json');
  writeFileSync(brief, JSON.stringify({ title: 'Brief', asOf: '2026-01-01T00:00:00Z', summary: 'Update', workstreams: [
    { id: 'api', name: 'API', headline: 'Decide', status: 'on-track' },
  ] }));
  return {
    scratch,
    env,
    brief,
    run,
    pushRound: (session: string, options = {}) => run(['grill', 'round', join(scratch, session), round], options),
    pushBrief: (desk: string, options = {}) => run(['ea', 'brief', join(scratch, desk), brief], options),
    opened: () => existsSync(opened) ? readFileSync(opened, 'utf8').trim().split('\n') : [],
  };
}

const pageOf = (stdout: string) => stdout.match(/http\S+/)![0].split('#')[0];

/** Connects to a page's events, as a browser tab does while it shows the page. */
async function openTab(page: string) {
  const abort = new AbortController();
  const stream = (await fetch(`${page}events`, { signal: abort.signal })).body!.getReader();
  await stream.read();
  const ended = (async () => {
    while (!(await stream.read()).done);
  })().catch(() => {});
  return { ended, close: () => abort.abort() };
}

async function freePort(): Promise<number> {
  const holder = createServer();
  await new Promise<void>((resolve) => holder.listen(0, '127.0.0.1', resolve));
  const { port } = holder.address() as { port: number };
  await new Promise((resolve) => holder.close(resolve));
  return port;
}

/** A copy of the pages whose code differs, so its server is one that a push replaces. */
function olderPages(scratch: string): string {
  const older = join(scratch, 'older');
  cpSync(currentPages, older, { recursive: true });
  appendFileSync(join(older, 'serve.mts'), '// older\n');
  return older;
}

test('a push opens a tab only while no page of any tenant is open', async (t) => {
  const { scratch, run, pushRound, pushBrief, opened } = scratchAgents(t);
  const grills = pageOf(await pushRound('first'));
  assert.equal(opened().length, 1);
  const brief = pageOf(await pushBrief('desk'));
  assert.equal(opened().length, 2);

  const onGrills = await openTab(grills);
  assert.match(await pushBrief('desk'), /A page is already open/);
  onGrills.close();
  await onGrills.ended;

  const onBrief = await openTab(brief);
  assert.match(await pushRound('second'), /A page is already open/);
  const elsewhere = join(scratch, 'elsewhere');
  mkdirSync(elsewhere);
  await pushRound('third', { cwd: elsewhere });
  await pushBrief('other-desk', { cwd: elsewhere });
  assert.equal(opened().length, 2);

  await run(['grill', 'open', join(scratch, 'first')]);
  await run(['ea', 'open', join(scratch, 'desk')]);
  assert.equal(opened().length, 4);
  onBrief.close();
});

test('a push that replaces the server opens no tab when an open one connects again', async (t) => {
  const { scratch, pushRound, pushBrief, opened } = scratchAgents(t, await freePort());
  const pages = olderPages(scratch);
  const grills = pageOf(await pushRound('first', { pages }));
  const tab = await openTab(grills);
  const reconnected = tab.ended.then(async () => {
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    return openTab(grills);
  });

  assert.match(await pushBrief('desk'), /A page is already open/);
  assert.equal(opened().length, 1);
  (await reconnected).close();
});

test('a push that replaces the server opens a tab when none connects again', async (t) => {
  const { scratch, pushRound, pushBrief, opened } = scratchAgents(t);
  await pushRound('first', { pages: olderPages(scratch) });
  assert.match(await pushBrief('desk'), /Opened the page in a new tab/);
  assert.equal(opened().length, 2);
});

test('a closed tab does not count as open', async (t) => {
  const { pushRound, opened } = scratchAgents(t);
  const tab = await openTab(pageOf(await pushRound('first')));
  assert.match(await pushRound('second'), /A page is already open/);
  tab.close();
  await tab.ended;
  assert.match(await pushRound('third'), /Opened the page in a new tab/);
  assert.equal(opened().length, 2);
});

test('a saved push succeeds when the server stops before it says whether a page is open', async (t) => {
  const { scratch, env, brief, pushRound, opened } = scratchAgents(t);
  await pushRound('first', { pages: olderPages(scratch) });
  // The new server waits for the tabs of the older one before it answers, which leaves time to stop it.
  const push = spawn(process.execPath, [join(currentPages, 'ea', 'cli.mts'), 'brief', join(scratch, 'desk'), brief], { cwd: scratch, env });
  const ended = once(push, 'close');
  let stdout = '';
  for await (const chunk of push.stdout) {
    if (stdout === '') await fetch(new URL('../../../../api/stop', String(chunk).trim()), { method: 'POST' });
    stdout += chunk;
  }
  assert.deepEqual(await ended, [0, null]);
  assert.match(stdout, /did not say whether a page is open/);
  assert.equal(opened().length, 1);
});
