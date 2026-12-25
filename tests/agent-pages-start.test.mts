import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { promisify } from 'node:util';

const BROWSER = { accept: 'text/html,application/xhtml+xml,*/*;q=0.8' };

async function freePort(): Promise<number> {
  const holder = createServer();
  await new Promise<void>((resolve) => holder.listen(0, '127.0.0.1', resolve));
  const address = holder.address();
  assert.ok(typeof address === 'object' && address);
  await new Promise((resolve) => holder.close(resolve));
  return address.port;
}

/** Agents of several tenants, a folder each, that push to a server of their own. */
async function scratchAgents(t: TestContext) {
  const scratch = mkdtempSync(join(tmpdir(), 'agent-pages-test-'));
  symlinkSync('/usr/bin/true', join(scratch, 'open'));
  const port = await freePort();
  const env = { ...process.env, AGENT_PAGES_HOME: join(scratch, 'home'), AGENT_PAGES_HOST: '127.0.0.1', AGENT_PAGES_PORT: String(port), PATH: `${scratch}:${process.env.PATH}` };
  const run = async (tenant: string, page: string, ...args: string[]) => {
    const cwd = join(scratch, 'tenants', tenant);
    mkdirSync(cwd, { recursive: true });
    const cli = join(import.meta.dirname, '..', 'agent-pages', page, 'cli.mts');
    return (await promisify(execFile)(process.execPath, [cli, ...args], { cwd, env })).stdout;
  };
  t.after(async () => {
    await run('any', 'grill', 'stop');
    rmSync(scratch, { recursive: true, force: true });
  });
  const questions = (n: number) => Array.from({ length: n }, (_, i) => ({
    id: `q${i}`, question: 'Ready?', options: [{ label: 'Yes', recommended: true }, { label: 'No' }],
  }));
  const input = join(scratch, 'input.json');
  const pageOf = (stdout: string) => stdout.match(/http\S+/)![0];
  return {
    scratch,
    root: `http://127.0.0.1:${port}/`,
    run,
    pushGrill: async (tenant: string, session: string, topic: string, waiting: number) => {
      writeFileSync(input, JSON.stringify({ questions: questions(waiting) }));
      return pageOf(await run(tenant, 'grill', 'round', join(scratch, session), input, '--topic', topic));
    },
    pushBrief: async (tenant: string, desk: string, title: string, waiting: number) => {
      writeFileSync(input, JSON.stringify({ title, asOf: '2026-01-01T00:00:00Z', summary: 'Update', workstreams: [
        { id: 'api', name: 'API', headline: 'Decide', status: 'on-track', questions: questions(waiting) },
      ] }));
      return pageOf(await run(tenant, 'ea', 'brief', join(scratch, desk), input));
    },
  };
}

const setCookie = async (url: string, init: RequestInit = { headers: BROWSER }) =>
  (await fetch(url, { redirect: 'manual', ...init })).headers.get('set-cookie');

async function cookieFrom(page: string): Promise<string> {
  const header = await setCookie(page);
  assert.ok(header, `${page} sets a cookie`);
  return header.split(';')[0];
}

async function answer(url: string, init?: RequestInit) {
  const res = await fetch(url, init);
  const { date: _date, ...headers } = Object.fromEntries(res.headers);
  return { status: res.status, headers, body: await res.text() };
}

const startPage = async (root: string, cookie: string) => {
  const res = await fetch(root, { headers: { ...BROWSER, cookie } });
  assert.equal(res.status, 200);
  return res.text();
};

const words = (html: string) => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();

/** The headings and links of the start page, in order. */
const listed = (html: string) =>
  [...html.matchAll(/<h2[^>]*>(.*?)<\/h2>|<a href="([^"]*)"[^>]*>(.*?)<\/a>/gs)]
    .map(([, heading, href, link]) => heading === undefined ? [words(link), href] : words(heading));

test('only a page opened with the right token sets the cookie of the start page', async (t) => {
  const { root, pushGrill, pushBrief } = await scratchAgents(t);
  const grill = await pushGrill('shop', 'one', 'Checkout', 1);
  const brief = await pushBrief('shop', 'desk', 'Shop', 1);
  const [, token] = new URL(grill).pathname.split('/');

  for (const page of [`${root}${token}/`, `${root}${token}/ea/`, grill, brief]) {
    const [pair, ...attributes] = (await setCookie(page))!.split('; ');
    assert.match(pair, new RegExp(`^agent-pages-start-${new URL(root).port}=[0-9a-f]{64}$`));
    assert.ok(!pair.includes(token), 'the cookie does not hold the token');
    assert.deepEqual(attributes, ['Path=/', 'Max-Age=7776000', 'HttpOnly', 'SameSite=Strict']);
  }
  const wrong = token.replace(/^./, (c) => c === '0' ? '1' : '0');
  for (const url of [root, `${root}${wrong}/`, `${root}${wrong}/ea/`]) assert.equal(await setCookie(url), null, url);
  assert.equal(await setCookie(grill, { headers: { accept: '*/*' } }), null, 'a script is not a page');
  assert.equal(await setCookie(`${root}${token}/pages.js`), null);
  assert.equal(await setCookie(`${root}${token}/api/draft`, { method: 'POST', headers: BROWSER, body: '{}' }), null);
});

test('the cookie is Secure only when a proxy says that the browser used TLS', async (t) => {
  const { pushGrill } = await scratchAgents(t);
  const grill = await pushGrill('shop', 'one', 'Checkout', 1);
  const over = (proto: string) => setCookie(grill, { headers: { ...BROWSER, 'x-forwarded-proto': proto } });
  assert.match((await over('https'))!, /; Secure$/);
  assert.doesNotMatch((await over('http'))!, /Secure/);
});

test('without the right cookie the root answers as an unknown path does', async (t) => {
  const { root, scratch, run, pushGrill } = await scratchAgents(t);
  const grill = await pushGrill('shop', 'one', 'Checkout', 1);
  const cookie = await cookieFrom(grill);
  const [name, value] = cookie.split('=');
  const unknown = await answer(`${root}nothing-here`, { headers: BROWSER });
  assert.equal(unknown.status, 404);
  const [, token] = new URL(grill).pathname.split('/');
  const wrong = [
    undefined, `${name}=`, `${name}=${value.slice(1)}`, `${name}=${'0'.repeat(64)}`, `${name}=${'é'.repeat(32)}`,
    `${name}=${token}`, `other=${value}`,
  ];
  for (const pair of wrong) {
    const headers = pair ? { ...BROWSER, cookie: Buffer.from(pair).toString('latin1') } : BROWSER;
    assert.deepEqual(await answer(root, { headers }), unknown, String(pair));
  }
  assert.deepEqual(await answer(root, { method: 'POST', headers: { cookie } }), unknown);
  assert.equal((await answer(root, { headers: { cookie } })).status, 200);
  const shadowed = `${name}=${'0'.repeat(64)}; ${cookie}`;
  assert.equal((await answer(root, { headers: { cookie: shadowed } })).status, 200, 'a cookie another service set does not hide the right one');

  await run('shop', 'grill', 'stop');
  rmSync(join(scratch, 'home', 'server.json'));
  const renewed = await pushGrill('shop', 'two', 'Checkout', 1);
  assert.notEqual(renewed, grill);
  assert.deepEqual(await answer(root, { headers: { cookie } }), unknown, 'a new token ends the old cookies');
});

test('the cookie opens nothing but the start page', async (t) => {
  const { root, pushGrill } = await scratchAgents(t);
  const grill = await pushGrill('shop', 'one', 'Checkout', 1);
  const headers = { ...BROWSER, cookie: await cookieFrom(grill) };
  const unknown = await answer(`${root}nothing-here`);
  for (const path of ['ea/', 'api/ping', 'api/tenants', 'api/sessions', 'events', 'pages.js', 'index.html', 't/shop/', 'wrong/api/sessions']) {
    assert.deepEqual(await answer(root + path, { headers }), unknown, path);
  }
  for (const path of ['api/stop', 'api/push', 'api/submit', 'api/draft']) {
    assert.deepEqual(await answer(root + path, { method: 'POST', headers, body: '{}' }), unknown, path);
  }
});

test('the start page is not stored, framed, shared with other origins or named in a referrer', async (t) => {
  const { root, pushGrill } = await scratchAgents(t);
  const cookie = await cookieFrom(await pushGrill('shop', 'one', 'Checkout', 1));
  const { headers } = await answer(root, { headers: { cookie, origin: 'https://example.com' } });
  assert.equal(headers['content-type'], 'text/html; charset=utf-8');
  assert.equal(headers['cache-control'], 'no-store');
  assert.equal(headers['referrer-policy'], 'no-referrer');
  assert.equal(headers['x-content-type-options'], 'nosniff');
  assert.equal(headers['cross-origin-resource-policy'], 'same-origin');
  assert.equal(headers['access-control-allow-origin'], undefined);
  const policy = headers['content-security-policy'].split('; ');
  for (const rule of ["default-src 'none'", "frame-ancestors 'none'", "base-uri 'none'", "form-action 'none'"]) {
    assert.ok(policy.includes(rule), rule);
  }
  assert.doesNotMatch(headers['content-security-policy'], /unsafe/);
});

test('the start page lists the open briefs and grills of each tenant, those that wait first', async (t) => {
  const { root, scratch, run, pushGrill, pushBrief } = await scratchAgents(t);
  const quiet = await pushGrill('atlas', 'quiet', 'Atlas naming', 1);
  await run('atlas', 'grill', 'close', join(scratch, 'quiet'));
  await pushBrief('shop', 'old-desk', 'Old shop brief', 5);
  const shopBrief = await pushBrief('shop', 'desk', 'Shop brief', 0);
  const checkout = await pushGrill('shop', 'checkout', 'Checkout flow', 2);
  await pushGrill('shop', 'finished', 'Finished grill', 1);
  await run('shop', 'grill', 'close', join(scratch, 'finished'));
  await run('shop', 'grill', 'done', join(scratch, 'finished'));
  const blogBrief = await pushBrief('blog', 'blog-desk', 'Blog brief', 3);

  const html = await startPage(root, await cookieFrom(quiet));
  const path = (url: string) => url.slice(new URL(url).origin.length);
  assert.deepEqual(listed(html), [
    'blog',
    ['Blog brief Brief 3 waiting on you', path(blogBrief)],
    'shop',
    ['Checkout flow Grill 2 waiting on you', path(checkout)],
    ['Shop brief Brief', path(shopBrief)],
    'atlas',
    ['Atlas naming Grill', path(quiet)],
  ]);
  assert.doesNotMatch(html, /<(form|button|input|textarea)/);
});

test('the start page shows a name from an agent as text', async (t) => {
  const { root, pushGrill, pushBrief } = await scratchAgents(t);
  const evil = `</a><script>alert(1)</script>"' &amp;`;
  const escaped = '&lt;/a&gt;&lt;script&gt;alert(1)&lt;/script&gt;&quot;&#39; &amp;amp;';
  const grill = await pushGrill('<b onclick="x">', 'one', `grill ${evil}`, 1);
  await pushBrief('shop', 'desk', `brief ${evil}`, 1);
  const html = await startPage(root, await cookieFrom(grill));
  assert.ok(html.includes(`grill ${escaped}`));
  assert.ok(html.includes(`brief ${escaped}`));
  assert.ok(html.includes('&lt;b onclick=&quot;x&quot;&gt;'));
  assert.ok(!html.includes('alert(1)</script>'));
  assert.ok(!html.includes('<b onclick'));
});

test('the start page says when nothing is open', async (t) => {
  const { root, scratch, run, pushGrill } = await scratchAgents(t);
  const cookie = await cookieFrom(await pushGrill('shop', 'one', 'Checkout', 1));
  assert.doesNotMatch(await startPage(root, cookie), /Nothing is open/);
  await run('shop', 'grill', 'close', join(scratch, 'one'));
  await run('shop', 'grill', 'done', join(scratch, 'one'));
  const html = await startPage(root, cookie);
  assert.match(html, /Nothing is open/);
  assert.deepEqual(listed(html), []);
});
