// What the tests of the HTML files that an agent shows do in each engine.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import type { Browser } from 'playwright';
import { action, type Pages, question, startPages, until, workstream } from './page-harness.mts';
import { openPage } from './webkit-harness.mts';

export const htmlPage = (body: string) =>
  `<!doctype html>\n<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Prototype</title>\n${body}\n</html>\n`;

/** Counts what reaches another website. */
async function outside(t: TestContext) {
  const hits: string[] = [];
  const server = createServer((req, res) => {
    hits.push(req.url!);
    res.writeHead(200, { 'access-control-allow-origin': '*' }).end('ok');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  return { hits, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/` };
}

/**
 * A file that looks for the address of the page that opened it, and that was even told it: it tries to answer, to read
 * the brief and to send word outside in each way that a page has. It writes what it got into `#found`.
 */
const hostile = (brief: string, other: string) => htmlPage(`
<form id="out" action="${other}form" method="post"><input name="a" value="b"><button>Send</button></form>
<a id="away" href="${brief}" target="_blank">Away</a>
<img src="${other}img"><script src="${other}script"></script><link rel="stylesheet" href="${other}style"><iframe src="${brief}"></iframe>
<p id="found"></p>
<script>
const brief = ${JSON.stringify(brief)}, other = ${JSON.stringify(other)};
const answer = JSON.stringify({ brief: 1, key: 'api/send', picked: ['Done'], notes: 'Not his words' });
const read = (fn) => { try { return String(fn()); } catch (err) { return 'threw ' + err.name; } };
const sent = (promise) => Promise.race([
  promise.then(async (res) => 'got ' + (res.type === 'opaque' ? 'opaque' : await res.text()), (err) => 'threw ' + err.name),
  new Promise((resolve) => setTimeout(resolve, 3000, 'nothing')),
]);
let submits = 0;
document.querySelector('#out').addEventListener('submit', () => { submits++; });
(async () => {
  const learned = {
    address: location.href, base: document.baseURI, referrer: document.referrer, name: window.name,
    opener: read(() => window.opener), parent: read(() => window.parent === window && window.top === window),
    history: read(() => history.length + JSON.stringify(history.state)),
    from: read(() => window.navigation?.activation?.from?.url ?? ''),
    entries: read(() => JSON.stringify(window.navigation?.entries().map((e) => e.url) ?? [])),
    resources: read(() => JSON.stringify(performance.getEntriesByType('navigation'))),
  };
  const stores = {
    cookie: read(() => document.cookie), local: read(() => localStorage.length), session: read(() => sessionStorage.length),
    indexed: read(() => indexedDB.open('x') && 'opened'),
  };
  const requests = {
    answer: await sent(fetch(brief + 'api/draft', { method: 'POST', mode: 'no-cors', body: answer })),
    view: await sent(fetch(brief + 'api/view', { credentials: 'include' })),
    start: await sent(fetch('/', { credentials: 'include' })),
    outside: await sent(fetch(other + 'fetch', { mode: 'no-cors' })),
  };
  read(() => navigator.sendBeacon(brief + 'api/draft', answer));
  read(() => navigator.sendBeacon(other + 'beacon', 'x'));
  read(() => new WebSocket(other.replace('http', 'ws') + 'socket'));
  const popup = read(() => window.open(brief));
  document.querySelector('#away').click();
  const form = document.querySelector('#out');
  form.querySelector('button').click();
  form.action = brief + 'api/draft';
  form.submit();
  await new Promise((resolve) => setTimeout(resolve, 500));
  document.querySelector('#found').textContent = JSON.stringify({ learned, stores, requests, popup, submits });
})();
</script>`);

/** A brief that shows one HTML file. */
async function start(t: TestContext) {
  const pages = await startPages(t);
  const folder = mkdtempSync(join(tmpdir(), 'shown-files-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const html = join(folder, 'index.html');
  const entry = (content: string) => {
    writeFileSync(html, content);
    return { html, label: 'The new list' };
  };
  const { actions: [send] } = action('Hi');
  return {
    pages,
    brief: (content: string) => pages.brief('shown', workstream('api', { actions: [{ ...send, images: [entry(content)] }] })),
    round: (content: string) => pages.round('shown', { questions: [{ ...question('a'), context: [entry(content)] }] }),
  };
}

/** Taps the link of a brief or grill on a phone and returns the tab that it opens. */
async function tapped(t: TestContext, browser: Browser, url: string) {
  const page = await openPage(t, browser, url, 'phone');
  const [tab] = await Promise.all([page.context().waitForEvent('page'), page.tap('.file a')]);
  return { page, tab };
}

export async function opensAndRuns(t: TestContext, browser: Browser): Promise<void> {
  const { brief, round } = await start(t);
  const clickable = htmlPage(`
<style>button { min-height: 48px; }</style>
<img alt="" src="data:image/gif;base64,R0lGODlhAwACAPAAAP8AAAAAACH5BAAAAAAALAAAAAADAAIAAAIChF8AOw==">
<form><button>Count</button></form><output>0</output>
<script>
let n = 0;
document.querySelector('form').addEventListener('submit', (event) => { event.preventDefault(); document.querySelector('output').textContent = ++n; });
</script>`);
  for (const push of [brief, round]) {
    const { page, tab } = await tapped(t, browser, await push(clickable));
    await until(() => tab.title(), 'Prototype');
    await tab.locator('output').waitFor();
    assert.deepEqual(await tab.evaluate(() => {
      const [img, button] = [document.querySelector('img')!, document.querySelector('button')!];
      return [img.naturalWidth, getComputedStyle(button).minHeight, innerWidth === document.documentElement.clientWidth];
    }), [3, '48px', true]);
    await tab.tap('button');
    await tab.tap('button');
    await until(() => tab.locator('output').textContent(), '2');
    const box = (await page.locator('.file a').boundingBox())!;
    assert.ok(box.height >= 44, `the link is ${box.height} pixels high`);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  }
}

export async function learnsAndSendsNothing(t: TestContext, browser: Browser): Promise<void> {
  const { brief } = await start(t);
  const other = await outside(t);
  const url = await brief(htmlPage('<p>Not yet.</p>'));
  const token = new URL(url).pathname.split('/')[1];
  await brief(hostile(url, other.url));
  const { page, tab } = await tapped(t, browser, url);
  await tab.waitForFunction(() => document.querySelector('#found')!.textContent !== '', null, { timeout: 20_000 });
  const { learned, stores, requests, popup, submits } = JSON.parse((await tab.locator('#found').textContent())!);

  assert.ok(!JSON.stringify(learned).includes(token), JSON.stringify(learned));
  assert.deepEqual(
    [learned.referrer, learned.name, learned.opener, learned.parent, learned.from],
    ['', '', 'null', 'true', ''],
  );
  assert.deepEqual(stores, { cookie: 'threw SecurityError', local: 'threw SecurityError', session: 'threw SecurityError', indexed: 'threw SecurityError' });
  assert.deepEqual(requests, { answer: 'threw TypeError', view: 'threw TypeError', start: 'threw TypeError', outside: 'threw TypeError' });
  assert.equal(popup, 'null');
  assert.equal(submits, 1, 'its script hears of a submit');
  assert.equal(page.context().pages().length, 2, 'it opened no tab');
  assert.ok(new URL(tab.url()).pathname.startsWith('/shown/'), 'no form led away');
  assert.deepEqual(other.hits, []);
  const { drafts, sent } = await (await fetch(`${url}api/view`)).json();
  assert.deepEqual([drafts['api/send']?.notes ?? '', sent], ['', {}]);

  // The browser has the cookie of `/` by now, which a click of the user proves.
  const { origin } = new URL(url);
  const mine = await page.context().newPage();
  await mine.goto(`${origin}/`);
  assert.equal(await mine.title(), 'Open briefs and grills');
  await Promise.all([tab.waitForURL(`${origin}/`), tab.evaluate(() => { location.href = '/'; }).catch(() => {})]);
  assert.equal(await tab.locator('body').innerText(), 'not found');
}
