import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { promisify } from 'node:util';
import { Tabs } from '../agent-pages/server.mts';
import { assertOutcome, guard, guardScratch, installIn, questions, startPages, terminal, until, workstream } from './page-harness.mts';
import { addWorktree, makeRepo } from './scratch-repo.mts';

test('the list of tenants opens the brief of a tenant that has one, else its grills', async (t) => {
  const scratch = mkdtempSync(join(tmpdir(), 'agent-pages-test-'));
  const guarded = guardScratch(scratch);
  symlinkSync('/usr/bin/true', join(scratch, 'open'));
  symlinkSync('/usr/bin/false', join(scratch, 'hc'));
  const runIn = (cwd: string, page: string, ...args: string[]) => execFileSync(process.execPath, [
    join(import.meta.dirname, '..', 'agent-pages', page, 'cli.mts'), ...args,
  ], {
    encoding: 'utf8',
    cwd,
    env: { ...process.env, AGENT_PAGES_HOME: join(scratch, 'home'), AGENT_PAGES_HOST: '127.0.0.1', AGENT_PAGES_URL: '', AGENT_PAGES_PORT: '0', PATH: `${scratch}:${process.env.PATH}` },
  });
  t.after(async () => {
    try {
      runIn(scratch, 'grill', 'stop');
    } finally {
      await guarded.stop();
    }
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
    ['blog', blogPage, 1],
    ['shop', shopPage, 1],
  ]);

  const file = join(scratch, 'brief.json');
  writeFileSync(file, JSON.stringify({ title: 'Shop brief', asOf: '2026-01-01T00:00:00Z', summary: 'Update', workstreams: [
    { id: 'api', name: 'API', headline: 'Decide', status: 'waiting-on-you', questions: [question('a'), question('b')] },
  ] }));
  const brief = runIn(shop, 'ea', 'brief', join(scratch, 'desk'), file).split('\n')[0];
  const withBrief = [
    ['blog', blogPage, 1],
    ['shop', `${shopPage}ea/`, 3],
  ];
  assert.deepEqual(await entries(shopPage), withBrief);
  assert.deepEqual(await entries(blogPage), withBrief);
  assert.equal((await fetch(`${shopPage}ea/`)).url, brief);
});

test('every page imports from the shared script only what it exports', async (t) => {
  const scratch = mkdtempSync(join(tmpdir(), 'agent-pages-test-'));
  const guarded = guardScratch(scratch);
  symlinkSync('/usr/bin/true', join(scratch, 'open'));
  symlinkSync('/usr/bin/false', join(scratch, 'hc'));
  const run = (page: string, ...args: string[]) => execFileSync(process.execPath, [
    join(import.meta.dirname, '..', 'agent-pages', page, 'cli.mts'), ...args,
  ], {
    encoding: 'utf8',
    env: { ...process.env, AGENT_PAGES_HOME: join(scratch, 'home'), AGENT_PAGES_HOST: '127.0.0.1', AGENT_PAGES_URL: '', AGENT_PAGES_PORT: '0', PATH: `${scratch}:${process.env.PATH}` },
  });
  t.after(async () => {
    try {
      run('ea', 'stop');
    } finally {
      await guarded.stop();
    }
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
  const guarded = guardScratch(scratch);
  symlinkSync('/usr/bin/true', join(scratch, 'open'));
  symlinkSync('/usr/bin/false', join(scratch, 'hc'));
  const run = (page: string, ...args: string[]) => execFileSync(process.execPath, [
    join(import.meta.dirname, '..', 'agent-pages', page, 'cli.mts'), ...args,
  ], {
    encoding: 'utf8',
    env: { ...process.env, AGENT_PAGES_HOME: join(scratch, 'home'), AGENT_PAGES_HOST: '127.0.0.1', AGENT_PAGES_URL: '', AGENT_PAGES_PORT: '0', PATH: `${scratch}:${process.env.PATH}` },
  });
  t.after(async () => {
    try {
      run('ea', 'stop');
    } finally {
      await guarded.stop();
    }
  });
  const file = join(scratch, 'input.json');
  writeFileSync(file, JSON.stringify({ title: 'Brief', asOf: '2026-01-01T00:00:00Z', summary: 'Update', workstreams: [
    { id: 'api', name: 'API', headline: 'Decide', status: 'on-track' },
  ] }));
  const brief = run('ea', 'brief', join(scratch, 'desk'), file).split('\n')[0];
  const tenantRoot = new URL('../..', brief).href;
  assert.match(tenantRoot, /\/t\/[^/]+\/$/);
  const noTenant = tenantRoot.replace(/t\/[^/]+\/$/, 't/no-tenant/');
  for (const base of [noTenant, tenantRoot]) {
    for (const name of ['pages.js', 'ui.js', 'message.mjs', 'answer.mjs', 'blank.mjs', 'settings.mjs', 'ea/ticket-state.mjs', 'vendor/preact.mjs', 'vendor/hooks.mjs', 'vendor/htm.mjs']) {
      const res = await fetch(base + name);
      assert.equal(res.status, 200, base + name);
      assert.match(res.headers.get('content-type')!, /javascript/);
      assert.match(await res.text(), /export\b/, `${name} is a module`);
    }
    const css = await fetch(base + 'base.css');
    assert.equal(css.status, 200, base + 'base.css');
    assert.match(css.headers.get('content-type')!, /text\/css/);
    assert.equal(css.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(css.headers.get('cross-origin-resource-policy'), 'same-origin');
    assert.equal(css.headers.get('referrer-policy'), 'same-origin');
    assert.equal(css.headers.get('cache-control'), 'no-store');
    assert.match(css.headers.get('content-security-policy')!, /frame-ancestors 'none'/);
    assert.match(await css.text(), /@layer tokens, base, shell, components/);
    const settings = await fetch(base + 'settings');
    assert.equal(settings.status, 200);
    assert.match(settings.headers.get('content-type')!, /html/);
    const html = await settings.text();
    assert.equal(/^<html[^>]* data-no-repository/m.test(html), base === noTenant, 'the settings say from the start that no repository is listed');
    const imported = html.match(/from '([^']*settings\.mjs)'/)![1];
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

const tenantKeyIn = (url: string) => url.match(/\/t\/([^/]+)\//)![1];
const currentPages = join(import.meta.dirname, '..', 'agent-pages');

/** Agents that push to a server of their own, and the URLs that they opened in a browser. */
function scratchAgents(t: TestContext, port = 0) {
  const scratch = mkdtempSync(join(tmpdir(), 'agent-pages-test-'));
  const guarded = guardScratch(scratch);
  installIn(scratch);
  const opened = join(scratch, 'opened');
  writeFileSync(join(scratch, 'open'), `#!/bin/sh\necho "$1" >> '${opened}'\n`, { mode: 0o755 });
  symlinkSync('/usr/bin/false', join(scratch, 'hc'));
  const env = { ...process.env, AGENT_PAGES_HOME: join(scratch, 'home'), AGENT_PAGES_HOST: '127.0.0.1', AGENT_PAGES_URL: '', AGENT_PAGES_PORT: String(port), PATH: `${scratch}:${process.env.PATH}` };
  const run = async (args: string[], { cwd = scratch, pages = currentPages } = {}) =>
    (await promisify(execFile)(process.execPath, [join(pages, args[0], 'cli.mts'), ...args.slice(1)], { cwd, env })).stdout;
  t.after(async () => {
    try {
      await run(['grill', 'stop']);
    } finally {
      await guarded.stop();
    }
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
  const serverPid = async () => (await (await fetch(`${grills}api/ping`)).json()).pid;
  const older = await serverPid();
  const tab = await openTab(grills);
  const reconnected = tab.ended.then(async () => {
    await until(() => serverPid().then((pid) => pid !== older, () => false), true);
    // A browser takes a while too, so the push asks for open tabs before this one is back.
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

test('saved tenant order reorders api/tenants, persists across restart, keeps returning tenants in slot, and broadcasts SSE', async (t) => {
  const scratch = mkdtempSync(join(tmpdir(), 'agent-pages-order-'));
  const guarded = guardScratch(scratch);
  symlinkSync('/usr/bin/true', join(scratch, 'open'));
  symlinkSync('/usr/bin/false', join(scratch, 'hc'));
  const env = {
    ...process.env,
    AGENT_PAGES_HOME: join(scratch, 'home'),
    AGENT_PAGES_HOST: '127.0.0.1',
    AGENT_PAGES_URL: '',
    AGENT_PAGES_PORT: '0',
    PATH: `${scratch}:${process.env.PATH}`,
  };
  const runIn = (cwd: string, page: string, ...args: string[]) => execFileSync(process.execPath, [
    join(import.meta.dirname, '..', 'agent-pages', page, 'cli.mts'), ...args,
  ], { encoding: 'utf8', cwd, env });
  t.after(async () => {
    try {
      runIn(scratch, 'grill', 'stop');
    } finally {
      await guarded.stop();
    }
  });
  const round = join(scratch, 'round.json');
  writeFileSync(round, JSON.stringify({
    questions: [{ id: 'one', question: 'Ready?', options: [{ label: 'Yes', recommended: true }, { label: 'No' }] }],
  }));
  const pushGrill = (cwd: string, topic: string) =>
    runIn(cwd, 'grill', 'round', join(scratch, 'sessions', topic), round, '--topic', topic).match(/http\S+/)![0];

  const atlas = makeRepo(join(scratch, 'atlas'));
  const blog = makeRepo(join(scratch, 'blog'));
  const shop = makeRepo(join(scratch, 'shop'));
  const atlasUrl = pushGrill(atlas, 'atlas-g');
  const blogUrl = pushGrill(blog, 'blog-g');
  const shopUrl = pushGrill(shop, 'shop-g');

  const keyOf = (url: string) => url.match(/\/t\/([^/]+)\//)![1];
  const [atlasKey, blogKey, shopKey] = [atlasUrl, blogUrl, shopUrl].map(keyOf);
  const shopPage = shopUrl.split('#')[0];
  const root = new URL('../..', shopPage).href;

  type TenantEntry = { name: string; href: string; waiting: number; current: boolean; links?: Record<string, { href: string; method: string }> };
  const listAt = async (base: string): Promise<TenantEntry[]> => (await fetch(`${base}api/tenants`)).json();

  const initialRes = await fetch(`${root}api/tenants`);
  const initial: TenantEntry[] = await initialRes.json();
  assert.ok(Array.isArray(initial), 'api/tenants remains an array for backward compatibility');
  assert.deepEqual(initial.map((e) => e.name), ['atlas', 'blog', 'shop']);
  const reorderHref = initialRes.headers.get('link')?.match(/<([^>]+)>;\s*rel="reorder"/)?.[1];
  assert.ok(reorderHref, 'api/tenants exposes rel="reorder" Link header when 2+ tenants exist');

  // Open an SSE stream to verify reordering broadcasts `event: links`.
  const abort = new AbortController();
  t.after(() => abort.abort());
  const sseRes = await fetch(`${root}events`, { signal: abort.signal });
  const reader = sseRes.body!.getReader();
  const decoder = new TextDecoder();
  await reader.read(); // `: connected`

  // Reorder as a proxied HTTPS/LAN device (must NOT be localOnly).
  const reorderUrl = new URL(reorderHref, root);
  const postRes = await fetch(reorderUrl, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-forwarded-for': '203.0.113.5',
      origin: `https://${reorderUrl.host}`,
    },
    body: JSON.stringify({ order: [shopKey, atlasKey, blogKey] }),
  });
  assert.equal(postRes.status, 200, await postRes.text());

  let sseChunk = '';
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    const chunk = decoder.decode(value);
    if (!chunk.startsWith(':')) {
      sseChunk = chunk;
      break;
    }
  }
  assert.match(sseChunk, /event: links/);
  abort.abort();

  assert.deepEqual((await listAt(root)).map((e) => e.name), ['shop', 'atlas', 'blog']);
  assert.deepEqual((await listAt(shopPage)).map((e) => e.name), ['shop', 'atlas', 'blog']);

  // Hide atlas (close + done + dismiss), reorder remaining [blog, shop], then bring atlas back and add new zebra.
  runIn(atlas, 'grill', 'close', join(scratch, 'sessions', 'atlas-g'));
  runIn(atlas, 'grill', 'done', join(scratch, 'sessions', 'atlas-g'));
  const atlasSessionId = new URL(atlasUrl).hash.slice(1);
  const dismissRes = await fetch(`${root}api/dismiss`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ session: atlasSessionId }),
  });
  assert.equal(dismissRes.status, 200);
  assert.deepEqual((await listAt(root)).map((e) => e.name), ['shop', 'blog']);

  const reorder2 = await fetch(`${shopPage}api/tenants/order`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ order: [blogKey, shopKey] }),
  });
  assert.equal(reorder2.status, 200);
  assert.deepEqual((await listAt(root)).map((e) => e.name), ['blog', 'shop']);

  // Returning tenant keeps its middle slot; brand-new tenant appends at the end.
  pushGrill(atlas, 'atlas-back');
  const zebra = makeRepo(join(scratch, 'zebra'));
  pushGrill(zebra, 'zebra-g');
  assert.deepEqual((await listAt(root)).map((e) => e.name), ['blog', 'atlas', 'shop', 'zebra']);

  // Saved order persists across a server stop and restart.
  runIn(scratch, 'grill', 'stop');
  const restarted = pushGrill(shop, 'shop-after-restart').split('#')[0];
  const restartedRoot = new URL('../..', restarted).href;
  assert.deepEqual((await listAt(restartedRoot)).map((e) => e.name), ['blog', 'atlas', 'shop', 'zebra']);
});

test('POST api/tenants/order rejects wrong origin, missing token, wrong method, and invalid payloads', async (t) => {
  const { pushRound } = scratchAgents(t);
  const grills = pageOf(await pushRound('first'));
  const root = new URL('../..', grills).href;
  const originHost = new URL(root).origin;

  // Missing or wrong token -> 404.
  assert.equal((await fetch(`${originHost}/api/tenants/order`, { method: 'POST', body: '{"order":[]}' })).status, 404);
  assert.equal((await fetch(`${originHost}/deadbeef/api/tenants/order`, { method: 'POST', body: '{"order":[]}' })).status, 404);

  // Wrong HTTP method -> 405.
  assert.equal((await fetch(`${root}api/tenants/order`)).status, 405);

  // Cross-origin POST -> 403.
  assert.equal((await fetch(`${root}api/tenants/order`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'https://evil.example' },
    body: JSON.stringify({ order: ['shop-123456'] }),
  })).status, 403);

  // Invalid bodies -> 400.
  const badBodies = [
    'not-json',
    JSON.stringify(['shop-123456']),
    JSON.stringify({}),
    JSON.stringify({ order: 'shop-123456' }),
    JSON.stringify({ order: [123] }),
    JSON.stringify({ order: [''] }),
    JSON.stringify({ order: ['shop-123456', 'shop-123456'] }),
    JSON.stringify({ order: ['bad/key'] }),
  ];
  for (const body of badBodies) {
    const res = await fetch(`${root}api/tenants/order`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    });
    assert.equal(res.status, 400, body);
  }
});

test('Tabs isolates broken SSE responses without aborting broadcasts to healthy tabs', () => {
  const tabs = new Tabs(0);
  const makePair = (failAfter = Infinity) => {
    const req = new EventEmitter();
    const res = Object.assign(new EventEmitter(), {
      destroyed: false,
      writableEnded: false,
      writes: [] as string[],
      writeHead() {},
      write(chunk: string) {
        if (this.writes.length >= failAfter) throw new Error('EPIPE');
        this.writes.push(chunk);
        return true;
      },
      destroy() { this.destroyed = true; return this; },
      end() { this.writableEnded = true; return this; },
    });
    return { req: req as unknown as IncomingMessage, res: res as unknown as ServerResponse & { writes: string[]; destroyed: boolean } };
  };

  const broken = makePair(1);
  const errored = makePair();
  const healthy = makePair();
  tabs.open(broken.req, broken.res, 'ch');
  tabs.open(errored.req, errored.res, 'ch');
  tabs.open(healthy.req, healthy.res, 'ch');

  // res 'error' drops and destroys the tab.
  errored.res.emit('error', new Error('reset'));
  assert.equal(errored.res.destroyed, true);

  // broken fails on next write, but healthy still receives every broadcast.
  tabs.send('ch', { kind: 'brief' });
  assert.equal(broken.res.destroyed, true);
  assert.equal(healthy.res.writes.length, 2);
  assert.match(healthy.res.writes[1], /"kind":"brief"/);

  tabs.linksChanged();
  tabs.keepAlive();
  assert.equal(healthy.res.writes.length, 4);
  assert.equal(errored.res.writes.length, 1);

  // res 'close' removes healthy tab cleanly.
  healthy.res.emit('close');
  tabs.send('ch', { kind: 'after-close' });
  assert.equal(healthy.res.writes.length, 4);
});

test('open tabs hear once of page files that changed, with the next sign of life or the next tab', () => {
  let assets = 'one';
  const tabs = new Tabs(0, () => assets);
  const open = () => {
    const writes: string[] = [];
    const res = Object.assign(new EventEmitter(), { writeHead() {}, write: (chunk: string) => writes.push(chunk) });
    tabs.open(new EventEmitter() as IncomingMessage, res as unknown as ServerResponse, '*');
    return () => writes.splice(0).join('').match(/(?<="assets":")\w+/g) ?? [];
  };
  const first = open();
  assert.deepEqual(first(), ['one']);
  tabs.keepAlive();
  assert.deepEqual(first(), []);
  assets = 'two';
  tabs.keepAlive();
  tabs.keepAlive();
  assert.deepEqual(first(), ['two']);
  assets = 'three';
  const second = open();
  assert.deepEqual([first(), second()], [['three'], ['three']]);
});

test('a server whose folder is gone goes on, and tells no tab of new page files', async (t) => {
  const { scratch, pushRound } = scratchAgents(t);
  const copy = join(scratch, 'removed');
  cpSync(currentPages, copy, { recursive: true });
  const root = new URL('../..', pageOf(await pushRound('first', { pages: copy }))).href;
  const hello = async () => {
    const stop = new AbortController();
    const reader = (await fetch(`${root}stream`, { signal: stop.signal })).body!.getReader();
    const text = new TextDecoder().decode((await reader.read()).value);
    stop.abort();
    return text;
  };
  const before = await hello();
  assert.match(before, /"assets":"\w+"/);
  rmSync(copy, { recursive: true });
  assert.equal(await hello(), before);
  assert.equal((await fetch(`${root}api/ping`)).status, 200);
});

test('version() detects edits to server-imported .mjs files and replaces the running server', async (t) => {
  const { scratch, pushRound, pushBrief } = scratchAgents(t, await freePort());
  const copy = join(scratch, 'mjs-edited');
  cpSync(currentPages, copy, { recursive: true });
  appendFileSync(join(copy, 'answer.mjs'), '\n// edited\n');

  const grills = pageOf(await pushRound('first', { pages: copy }));
  const root = new URL('../..', grills).href;
  const before = await (await fetch(`${root}api/ping`)).json();

  await pushBrief('desk');
  const after = await (await fetch(`${root}api/ping`)).json();
  assert.notEqual(after.version, before.version);
  assert.notEqual(after.pid, before.pid);
});

test('the server offers to keep an idle connection longer than the 2 minutes for which a proxy keeps it', async (t) => {
  const page = await (await startPages(t)).round('first', questions('one'));
  const offer = (await fetch(page)).headers.get('keep-alive');
  const seconds = Number(offer?.match(/^timeout=(\d+)$/)?.[1]);
  assert.ok(seconds > 120, `Keep-Alive: ${offer}`);
});

test('POST api/stop rejects a mismatched pid with 409 and concurrent upgrades serialize cleanly', async (t) => {
  const port = await freePort();
  const { scratch, pushRound, pushBrief } = scratchAgents(t, port);
  const grills = pageOf(await pushRound('first', { pages: olderPages(scratch) }));
  const root = new URL('../..', grills).href;
  const v1 = await (await fetch(`${root}api/ping`)).json();

  // Mismatched pid is refused with 409 and leaves v1 running.
  const wrongPid = await fetch(`${root}api/stop`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ pid: v1.pid + 1 }),
  });
  assert.equal(wrongPid.status, 409);
  const stillV1 = await (await fetch(`${root}api/ping`)).json();
  assert.equal(stillV1.pid, v1.pid);

  // A stale lockfile with a dead PID is recovered automatically during concurrent upgrades.
  const dead = spawn(process.execPath, ['-e', '']);
  await once(dead, 'exit');
  writeFileSync(join(scratch, 'home', 'server.lock'), `${dead.pid}\n`);

  const results = await Promise.all([
    pushBrief('desk-1'),
    pushBrief('desk-2'),
    pushRound('session-2'),
  ]);
  assert.equal(results.length, 3);

  const v2 = await (await fetch(`${root}api/ping`)).json();
  assert.notEqual(v2.pid, v1.pid);
  assert.notEqual(v2.version, v1.version);
  assert.equal(existsSync(join(scratch, 'home', 'server.lock')), false);
});

test('a launcher uses the global Node in place of the one a folder pins, and the Node on PATH without mise', async (t) => {
  const scratch = mkdtempSync(join(tmpdir(), 'agent-pages-test-'));
  const guarded = guardScratch(scratch);
  t.after(() => guarded.stop());
  const script = (folder: string, name: string, body: string) => {
    mkdirSync(join(scratch, folder), { recursive: true });
    writeFileSync(join(scratch, folder, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  };
  const node = `exec '${process.execPath}' "$@"`;
  script('pinned', 'node', 'echo "old Node" >&2; exit 1');
  script('global', 'node', node);
  // Like mise, it gives the global Node only to a caller that leaves the folder with -C.
  script('pinned', 'mise', `case "$*" in
  '-q -C / exec node -- '*) grep -q '^node ' "$MISE_GLOBAL_CONFIG_FILE" && [ "$MISE_ENABLE_TOOLS" = node ] || exit 1; shift 6; PATH='${join(scratch, 'global')}':$PATH exec "$@" ;;
  *) exit 1 ;;
esac`);
  const help = async (name: string, folder: string) => (await promisify(execFile)(
    join(import.meta.dirname, '..', 'bin', name), ['--help'],
    { cwd: scratch, env: { ...process.env, PATH: `${join(scratch, folder)}:/usr/bin:/bin` } },
  )).stdout;
  for (const name of ['ea-page', 'grill-page']) {
    assert.match(await help(name, 'pinned'), new RegExp(`^usage:\\n  ${name} `));
    assert.match(await help(name, 'global'), new RegExp(`^usage:\\n  ${name} `));
  }
});

test('a slow server gets time to start, a crash fails at once, and only a server that never answers is stopped', async (t) => {
  const scratch = mkdtempSync(join(tmpdir(), 'agent-pages-test-'));
  const guarded = guardScratch(scratch);
  const pids: number[] = [];
  t.after(async () => {
    for (const pid of pids) try { process.kill(pid, 'SIGKILL'); } catch {}
    await guarded.stop();
  });
  const alive = (pid: number) => {
    try { return process.kill(pid, 0); } catch { return false; }
  };
  symlinkSync('/usr/bin/true', join(scratch, 'open'));
  symlinkSync('/usr/bin/false', join(scratch, 'hc'));
  mkdirSync(join(scratch, 'rounds'));
  writeFileSync(join(scratch, 'rounds', '1.json'), '{}');
  const impatient = join(scratch, 'impatient');
  cpSync(currentPages, impatient, { recursive: true });
  installIn(scratch);
  const client = readFileSync(join(impatient, 'client.mts'), 'utf8');
  const shorter = client.replace(/START_TIMEOUT_MS = \d+_000;/, 'START_TIMEOUT_MS = 3_000;');
  assert.notEqual(shorter, client);
  writeFileSync(join(impatient, 'client.mts'), shorter);
  const changing = join(scratch, 'changing');
  cpSync(currentPages, changing, { recursive: true });
  const FOREVER = 'setInterval(() => {}, 1000); await new Promise(() => {});';
  /** Opens a page while the server first runs `start`, and returns the pid of that server. */
  const openWith = async (name: string, start: string, pages: string, failure?: RegExp) => {
    const home = join(scratch, name);
    const hook = join(scratch, `${name}.mjs`);
    mkdirSync(home);
    writeFileSync(hook, `import { writeFileSync } from 'node:fs';
if (process.argv[1].endsWith('serve.mts')) {
  writeFileSync(${JSON.stringify(join(home, 'pid'))}, String(process.pid));
  ${start}
}
`);
    const opened = promisify(execFile)(process.execPath, [join(pages, 'grill', 'cli.mts'), 'open', scratch], {
      env: { ...process.env, PATH: `${scratch}:${process.env.PATH}`, AGENT_PAGES_HOST: '127.0.0.1', AGENT_PAGES_URL: '', AGENT_PAGES_HOME: home, AGENT_PAGES_PORT: '0', NODE_OPTIONS: `--import=${hook}` },
    });
    await (failure ? assert.rejects(opened, failure) : opened);
    const pid = Number(readFileSync(join(home, 'pid'), 'utf8'));
    pids.push(pid);
    return pid;
  };
  const failed = /the server didn't start/;
  const began = Date.now();
  const [silent, answering, slow, changed] = await Promise.all([
    openWith('silent', FOREVER, impatient, failed),
    openWith('answering', `writeFileSync(${JSON.stringify(join(scratch, 'answering', 'server.json'))},
    JSON.stringify({ port: 1, token: 'x', pid: process.pid, version: 'other' }));
  ${FOREVER}`, impatient, failed),
    openWith('slow', 'await new Promise((r) => setTimeout(r, 6000));', currentPages),
    openWith('changed', `writeFileSync(${JSON.stringify(join(changing, 'store.mts'))}, '// A pull came in between.\\n', { flag: 'a' });`, changing),
    openWith('crash', 'process.exit(1);', currentPages, failed)
      .then(() => assert.ok(Date.now() - began < 20_000, 'a crash does not wait for the timeout')),
  ]);
  for (let i = 0; i < 100 && alive(silent); i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(alive(silent), false);
  assert.equal(alive(answering), true);
  assert.equal(alive(slow), true);
  assert.equal(alive(changed), true, 'a server whose code changed while it started is used');
});

test('home, server.json, and serve.log get strict permissions, serve.log omits raw token, and proxy headers are refused', async (t) => {
  const { scratch, pushRound } = scratchAgents(t);
  const grills = pageOf(await pushRound('perms'));
  const root = new URL('../..', grills).href;
  const homeDir = join(scratch, 'home');
  const infoPath = join(homeDir, 'server.json');
  const logPath = join(homeDir, 'serve.log');
  const info = JSON.parse(readFileSync(infoPath, 'utf8'));

  assert.equal(statSync(homeDir).mode & 0o777, 0o700);
  assert.equal(statSync(infoPath).mode & 0o777, 0o600);
  assert.equal(statSync(logPath).mode & 0o777, 0o600);

  const log = readFileSync(logPath, 'utf8');
  assert.ok(!log.includes(info.token), 'serve.log must not contain the raw bearer token');

  for (const [header, value] of [
    ['x-forwarded-for', '198.51.100.1'],
    ['forwarded', 'for=198.51.100.1'],
    ['x-forwarded-proto', 'https'],
    ['x-forwarded-host', 'proxy.example'],
  ] as const) {
    const res = await fetch(`${root}api/stop`, {
      method: 'POST',
      headers: { [header]: value },
    });
    assert.equal(res.status, 403, header);
  }
});

test('pre-existing loose home and serve.log permissions are tightened even with trailing-slash AGENT_PAGES_HOME', async (t) => {
  const scratch = mkdtempSync(join(tmpdir(), 'agent-pages-perms-'));
  const guarded = guardScratch(scratch);
  symlinkSync('/usr/bin/true', join(scratch, 'open'));
  symlinkSync('/usr/bin/false', join(scratch, 'hc'));
  const homeDir = join(scratch, 'home');
  const logPath = join(homeDir, 'serve.log');
  mkdirSync(homeDir, { mode: 0o755 });
  chmodSync(homeDir, 0o755);
  writeFileSync(logPath, 'old log\n', { mode: 0o644 });
  chmodSync(logPath, 0o644);
  const env = {
    ...process.env,
    AGENT_PAGES_HOME: `${homeDir}/`,
    AGENT_PAGES_HOST: '127.0.0.1',
    AGENT_PAGES_URL: '',
    AGENT_PAGES_PORT: '0',
    PATH: `${scratch}:${process.env.PATH}`,
  };
  const run = (...args: string[]) => execFileSync(process.execPath, [
    join(currentPages, 'grill', 'cli.mts'), ...args,
  ], { encoding: 'utf8', cwd: scratch, env });
  t.after(async () => {
    try {
      run('stop');
    } finally {
      await guarded.stop();
    }
  });
  const round = join(scratch, 'round.json');
  writeFileSync(round, JSON.stringify({
    questions: [{ id: 'one', question: 'Ready?', options: [{ label: 'Yes', recommended: true }, { label: 'No' }] }],
  }));
  run('round', join(scratch, 'session'), round, '--topic', 'tighten');

  assert.equal(statSync(homeDir).mode & 0o777, 0o700);
  assert.equal(statSync(join(homeDir, 'server.json')).mode & 0o777, 0o600);
  assert.equal(statSync(logPath).mode & 0o777, 0o600);
});

test('guard kills the child process group including stubborn helpers and removes its folder', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'guard-group-test-'));
  const pidsFile = join(folder, 'pids.json');
  const script = `
    const { spawn } = require('node:child_process');
    const { renameSync, writeFileSync } = require('node:fs');
    const helper = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);"], { stdio: 'ignore' });
    const tmp = process.argv[1] + '.tmp';
    writeFileSync(tmp, JSON.stringify({ parent: process.pid, helper: helper.pid }));
    renameSync(tmp, process.argv[1]);
    setInterval(() => {}, 1000);
  `;
  const guarded = guard(folder, [process.execPath, '-e', script, pidsFile]);
  for (let i = 0; i < 100 && !existsSync(pidsFile); i++) {
    await new Promise((r) => setTimeout(r, 25));
  }
  const { parent, helper } = JSON.parse(readFileSync(pidsFile, 'utf8')) as { parent: number; helper: number };
  await guarded.stop();

  const alive = (pid: number) => {
    try { process.kill(pid, 0); return true; }
    catch (err) { return (err as NodeJS.ErrnoException).code === 'EPERM'; }
  };
  assert.equal(alive(parent), false, 'parent process must be dead');
  assert.equal(alive(helper), false, 'helper in process group must be dead');
  assert.equal(existsSync(folder), false, 'guarded folder must be removed');
});

test('assertOutcome accepts valid fault outcomes and rejects typos or out-of-range statuses', () => {
  for (const ok of ['lost-request', 'lost-reply', 'hold', 'hold-reply', 200, 500, 503]) {
    assert.doesNotThrow(() => assertOutcome(ok), String(ok));
  }
  for (const bad of ['hang', '', 0, 99, 600, 500.5, Number.NaN, null, undefined]) {
    assert.throws(() => assertOutcome(bad), TypeError, String(bad));
  }
});

test('an old address without a tenant leads to the page at `/`, and lets the browser in there', async (t) => {
  const pages = await startPages(t);
  const desk = await pages.brief('desk', workstream('api'));
  const root = new URL('../../../../', desk).href;
  const accept = 'text/html';
  for (const path of ['', 'settings', 'ea/', 'slack/', 'later/', desk.slice(new URL('../../', desk).href.length), 'inbox/']) {
    const res = await fetch(root + path, { redirect: 'manual', headers: { accept } });
    // A redirect would lose the cookie after a click on another website.
    assert.equal(res.status, 200, path);
    const text = await res.text();
    assert.match(text, /<meta http-equiv="refresh" content="0;url=\/">/, path);
    assert.doesNotMatch(text, new RegExp(new URL(root).pathname.split('/')[1]), 'the token');
    assert.match(res.headers.get('set-cookie')!, /; SameSite=Strict/);
    const cookie = res.headers.get('set-cookie')!.split(';')[0];
    assert.match(await (await fetch(new URL('/', root), { headers: { cookie } })).text(), /<h1>Open briefs and grills/, path);
  }
  const wrong = await fetch(new URL(`/${'0'.repeat(32)}/`, root), { redirect: 'manual', headers: { accept } });
  assert.deepEqual([wrong.status, wrong.headers.get('set-cookie')], [404, null]);
  assert.equal((await fetch(`${root}api/pages`)).status, 404);
});

/** What a browser would tell the user, as the stream of every open tab brings it. */
async function noticesOf(t: TestContext, root: string) {
  const tab = new AbortController();
  t.after(() => tab.abort());
  const stream = await fetch(`${root}stream`, { signal: tab.signal });
  const notices: any[] = [];
  let rest = '';
  void (async () => {
    for await (const chunk of stream.body!.pipeThrough(new TextDecoderStream())) {
      const events = (rest + chunk).split('\n\n');
      rest = events.pop()!;
      for (const event of events) {
        const data = /^event: update\ndata: (.*)$/.exec(event)?.[1];
        const { channel, message } = data ? JSON.parse(data) : {};
        if (channel === 'notice') notices.push(message);
      }
    }
  })().catch(() => {});
  return notices;
}

test('every open tab hears once of each round, finished grill, new item and reply of every tenant', async (t) => {
  const pages = await startPages(t);
  const ask = (id: string, words = 'Gate?') => ({ id, question: words, options: [{ label: 'Yes', recommended: true }, { label: 'No' }] });
  const desk = await pages.briefIn('/projects/blog', 'blog-desk', workstream('api', { questions: [ask('gate')] }), workstream('web'));
  const { pathname } = new URL(desk);
  const token = `/${pathname.split('/')[1]}/`;
  const notices = await noticesOf(t, new URL(token, desk).href);
  const told = (n: number) => until(() => notices.length, n).then(() => {
    const { id: _id, tag: _tag, ...notice } = notices[n - 1];
    return notice;
  });
  const at = pathname.slice(token.length);
  const id = desk.split('/').at(-2);

  await pages.briefIn('/projects/blog', 'blog-desk', workstream('api', { questions: [ask('gate')], headline: 'Nothing new.' }), workstream('web'));
  await pages.briefIn('/projects/blog', 'blog-desk', workstream('api', { questions: [ask('gate', 'Another gate?')] }), workstream('web', { questions: [ask('a'), ask('b')] }));
  assert.deepEqual(await told(1), { title: 'blog-desk: waiting on you', body: '3 items in api, web.', path: at, parts: ['api', 'web'] });
  assert.equal(notices[0].id, `brief:${id}:3`, 'the page of the brief makes the same id');
  await pages.briefIn('/projects/blog', 'blog-desk', workstream('api', { questions: [ask('gate', 'Another gate?')], headline: 'Nothing new.' }), workstream('web', { questions: [ask('a'), ask('b')] }));
  const { n, newsIn } = await (await fetch(`${desk}api/view`)).json();
  assert.deepEqual([n, newsIn], [4, 3]);

  await pages.write('blog-desk', { kind: 'progress', workstream: 'web', text: 'Working' });
  await pages.write('blog-desk', { kind: 'message', workstream: 'web', text: 'A secret line' });
  assert.deepEqual(await told(2), { title: 'web: your EA replied', body: 'blog-desk', path: at, parts: ['web'] });
  assert.equal(notices[1].id, `reply:${id}:1`);

  const grill = await pages.round('checkout', questions('a'));
  const session = new URL(grill).hash.slice(1);
  const path = new URL(grill).pathname.slice(token.length);
  assert.deepEqual(await told(3), { title: 'checkout: your turn', body: 'New questions are waiting.', path, parts: [session] });
  await pages.round('checkout', questions('b'));
  await told(4);
  await pages.close('checkout');
  await pages.done('checkout');
  assert.deepEqual(await told(5), { title: 'checkout: grill finished', body: 'The handoff is ready.', path, parts: [session] });
  assert.equal(new Set(notices.map((n) => n.id)).size, 5);
});

test('SSE stream emits hello with asset version and relays channel updates', async (t) => {
  const { pushRound } = scratchAgents(t);
  const grills = pageOf(await pushRound('first'));
  const root = new URL('../..', grills).href;
  const abort = new AbortController();
  t.after(() => abort.abort());

  const res = await fetch(`${root}stream`, { signal: abort.signal });
  assert.equal(res.status, 200);
  const reader = res.body!.getReader();
  const decode = new TextDecoder();
  const firstChunk = decode.decode((await reader.read()).value);
  assert.match(firstChunk, /: connected/);
  assert.match(firstChunk, /event: hello\ndata: \{"assets":"[0-9a-f]{12}"\}/);

  const nextUpdate = (async () => {
    let buf = '';
    while (true) {
      const { value, done } = await reader.read();
      if (done) return '';
      buf += decode.decode(value, { stream: true });
      const match = /event: update\ndata: (.+)\n\n/.exec(buf);
      if (match) return JSON.parse(match[1]);
    }
  })();

  await pushRound('second');
  const update = await nextUpdate;
  assert.equal(update.channel, `grill:${tenantKeyIn(grills)}`);
  assert.equal(update.message.kind, 'round');
  abort.abort();
});

test('the list of tenants counts working agents and tasks in progress, tells of each change, and / shows neither', async (t) => {
  const pages = await startPages(t);
  const [shop, blog, quiet] = ['shop', 'blog', 'quiet'].map((name) => makeRepo(pages.repository(name)));
  const tree = join(pages.userHome, 'tree');
  addWorktree(shop, tree);
  const tasks = (...states: string[]) => workstream('api', { status: 'on-track', tasks: states.map((state, i) => ({ id: `t${i}`, text: `Task ${i}`, state })) });
  await pages.briefIn(blog, 'old-desk', tasks('doing', 'doing', 'doing'));
  await pages.briefIn(blog, 'blog-desk', tasks('doing'), { ...tasks(), id: 'web', tasks: [{ id: 'other', text: 'Other', state: 'doing' }, { id: 'last', text: 'Last', state: 'todo' }] });
  await pages.briefIn(quiet, 'quiet-desk', tasks('todo', 'done', 'dropped'));
  const desk = await pages.briefIn(shop, 'shop-desk', tasks('doing'));
  const root = new URL('../../../../', desk).href;
  const counts = async () => (await (await fetch(`${root}api/tenants`)).json())
    .map(({ name, working, doing }: { name: string; working: number; doing: number }) => [name, working, doing]);
  assert.deepEqual(await counts(), [['blog', 0, 2], ['quiet', 0, 0], ['shop', 0, 1]]);

  const tab = new AbortController();
  t.after(() => tab.abort());
  const stream = await fetch(`${root}stream`, { signal: tab.signal });
  let told = 0;
  void (async () => {
    for await (const chunk of stream.body!.pipeThrough(new TextDecoderStream())) told += chunk.split('event: links').length - 1;
  })().catch(() => {});
  pages.herdr.snapshot(terminal('t1', tree, { app: 'agy', state: 'working' }), terminal('t2', tmpdir(), { app: 'agy', state: 'working' }));
  await until(() => told, 1);
  assert.deepEqual(await counts(), [['blog', 0, 2], ['quiet', 0, 0], ['shop', 1, 1]]);

  const cookie = (await fetch(desk, { headers: { accept: 'text/html' } })).headers.get('set-cookie')!.split(';')[0];
  const start = await (await fetch(new URL('/', root), { headers: { cookie } })).text();
  assert.match(start, /shop-desk/);
  assert.doesNotMatch(start, /working|in progress/);

  await pages.briefIn(blog, 'blog-desk', tasks('done'));
  await until(() => told, 2);
  assert.deepEqual((await counts())[0], ['blog', 0, 0]);
});
