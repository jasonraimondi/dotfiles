import assert from 'node:assert/strict';
import { appendFileSync, cpSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test, type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { dirId } from '../agent-pages/store.mts';
import { tenantPath } from '../agent-pages/tenant.mts';
import { fakeLinear, SHOP, turnOn } from './fake-linear.mts';
import { wav } from './media-files.mts';
import {
  action, type Browser, caret, chrome, decision, focused, guard, installIn, linkOnOtherSite, NOTES, type Page, pasteFile, questions, settled, startBrowser,
  startPages, terminal, threeTenantBriefs, until, workstream,
} from './page-harness.mts';

/** The widths of phones, each in the usual font and in a wide one like that of Linux. */
const PHONES = [390, 320].flatMap((width) => ['', 'Verdana, "DejaVu Sans"'].map((font) => [width, font] as const));

let browser: Browser;

describe('what all pages share in a browser', { concurrency: 4, skip: !chrome && !process.env.CI && 'no Chrome' }, () => {
  before(async () => { browser = await startBrowser(); });
  after(() => browser?.stop());

  const tenantCircles = (page: Page) => page.eval(() =>
    [...document.querySelectorAll('#tenants a .circle')].map((el) => el.textContent!.trim()));

  test('dragging a tenant circle reorders without navigating, survives reload, syncs via SSE, and normal click still navigates', async (t) => {
    const pages = await startPages(t);
    const { blog, shop } = await threeTenantBriefs(pages);
    const [desktop, phone] = await Promise.all([
      browser.page(t, shop),
      browser.page(t, shop, { width: 390 }),
    ]);
    await until(() => tenantCircles(desktop), ['AT', 'BL', 'SH']);
    await until(() => tenantCircles(phone), ['AT', 'BL', 'SH']);

    const shopPath = new URL(shop).pathname;
    await desktop.drag('#tenants a[data-tenant^="shop-"]', '#tenants a[data-tenant^="atlas-"]');
    await until(() => tenantCircles(desktop), ['SH', 'AT', 'BL']);
    assert.equal(await desktop.eval(() => location.pathname), shopPath, 'drag suppresses link navigation');
    await until(() => tenantCircles(phone), ['SH', 'AT', 'BL']);

    await desktop.reload();
    await until(() => tenantCircles(desktop), ['SH', 'AT', 'BL']);

    // Normal click without drag navigates immediately to the clicked tenant.
    const blogTenantPath = new URL('../..', blog).pathname;
    await desktop.click('#tenants a[data-tenant^="blog-"]');
    await desktop.until((prefix) => location.pathname.startsWith(prefix), true, blogTenantPath);
  });

  test('Alt+Arrow keys reorder a focused tenant, keep focus, never move past the first link, and persist', async (t) => {
    const pages = await startPages(t);
    const { shop } = await threeTenantBriefs(pages);
    const [desktop, other] = await Promise.all([browser.page(t, shop), browser.page(t, shop)]);
    await until(() => tenantCircles(desktop), ['AT', 'BL', 'SH']);

    await desktop.eval(() => document.querySelector<HTMLElement>('#tenants a[data-tenant^="shop-"]')!.focus());
    await desktop.press('ArrowUp', { alt: true });
    await until(() => tenantCircles(desktop), ['AT', 'SH', 'BL']);
    assert.match(await desktop.eval(() => (document.activeElement as HTMLElement)?.dataset.tenant ?? ''), /^shop-/);

    await desktop.press('ArrowUp', { alt: true });
    await until(() => tenantCircles(desktop), ['SH', 'AT', 'BL']);
    await desktop.press('ArrowUp', { alt: true });
    assert.deepEqual(await tenantCircles(desktop), ['SH', 'AT', 'BL'], 'nothing goes above the first tenant');
    assert.match(await desktop.eval(() => (document.activeElement as HTMLElement)?.dataset.tenant ?? ''), /^shop-/);
    await until(() => tenantCircles(other), ['SH', 'AT', 'BL']);

    await desktop.press('ArrowRight', { alt: true });
    await until(() => tenantCircles(desktop), ['AT', 'SH', 'BL']);
    await until(() => tenantCircles(other), ['AT', 'SH', 'BL']);

    await desktop.reload();
    await until(() => tenantCircles(desktop), ['AT', 'SH', 'BL']);
  });

  test('touch dragging on the mobile horizontal tenant strip reorders and syncs to desktop', async (t) => {
    const pages = await startPages(t);
    const { shop } = await threeTenantBriefs(pages);
    const [phone, desktop] = await Promise.all([
      browser.page(t, shop, { width: 390, touch: true }),
      browser.page(t, shop),
    ]);
    await until(() => tenantCircles(phone), ['AT', 'BL', 'SH']);
    const shopPath = new URL(shop).pathname;

    // A quick touch swipe does not start dragging (leaves native touch scrolling unobstructed).
    await phone.drag('#tenants a[data-tenant^="shop-"]', '#tenants a[data-tenant^="atlas-"]', { touch: true });
    assert.deepEqual(await tenantCircles(phone), ['AT', 'BL', 'SH']);

    // Holding for a long press activates touch drag to reorder and syncs to desktop.
    await phone.drag('#tenants a[data-tenant^="shop-"]', '#tenants a[data-tenant^="atlas-"]', { touch: true, longPressMs: 320 });
    await until(() => tenantCircles(phone), ['SH', 'AT', 'BL']);
    assert.equal(await phone.eval(() => location.pathname), shopPath, 'touch drag suppresses tap navigation');
    await until(() => tenantCircles(desktop), ['SH', 'AT', 'BL']);
  });

  test('a finger that lands beside a tenant circle opens that tenant, and the next tenant shows at the edge of a phone', async (t) => {
    const pages = await startPages(t);
    const names = ['atlas', 'blog', 'cargo', 'depot', 'easel', 'forum', 'garden', 'harbor', 'index'];
    for (const name of names) await pages.briefIn(`/projects/${name}`, `${name}-desk`, workstream('api', decision));
    const url = await pages.briefIn('/projects/atlas', 'atlas-desk', workstream('api', decision));
    const sizes = (page: Page) => page.eval(() => {
      const [target, next] = [...document.querySelectorAll('#tenants a[data-tenant]')].map((a) => a.getBoundingClientRect());
      const [circle, nextCircle] = [...document.querySelectorAll('#tenants [data-tenant] .circle')].map((c) => c.getBoundingClientRect());
      return { target: [target.width, target.height], next: [next.x - target.x, next.y - target.y], circle: [circle.width, circle.height], room: nextCircle.x - circle.right };
    });
    const [phone, desktop] = await Promise.all([browser.page(t, url, { width: 390, touch: true }), browser.page(t, url)]);
    for (const page of [phone, desktop]) await until(async () => (await tenantCircles(page)).length, 9);
    assert.deepEqual(await sizes(phone), { target: [52, 52], next: [52, 0], circle: [36, 36], room: 16 });
    assert.deepEqual(await sizes(desktop), { target: [49, 44], next: [0, 44], circle: [32, 32], room: -32 });
    assert.equal(await phone.eval(() => [...document.querySelectorAll('#tenants .circle')].filter((circle) => {
      const { left, right } = circle.getBoundingClientRect();
      return left < innerWidth && right > innerWidth;
    }).length), 1, 'a circle is cut by the edge, which shows that there are more');

    await phone.tap('#tenants a[data-tenant^="cargo-"]', undefined, { x: 24 });
    await phone.until(() => document.querySelector('#tenant')?.textContent, 'cargo');
  });

  test('SSE refresh during active drag does not clobber drag, and failed save re-syncs from server', async (t) => {
    const pages = await startPages(t);
    const { shop } = await threeTenantBriefs(pages);
    const desktop = await browser.page(t, shop);
    await until(() => tenantCircles(desktop), ['AT', 'BL', 'SH']);

    const held = await desktop.drag('#tenants a[data-tenant^="shop-"]', '#tenants a[data-tenant^="atlas-"]', { hold: true });
    await until(() => tenantCircles(desktop), ['SH', 'AT', 'BL']);
    assert.deepEqual(
      await desktop.eval(() => [
        document.querySelector('#tenants')!.hasAttribute('data-dragging'),
        document.querySelector('#tenant-drag-ghost') !== null,
        document.querySelector('#tenants a.drag-slot')?.getAttribute('data-tenant')?.startsWith('shop-') ?? false,
      ]),
      [true, true, true],
    );

    // Push a brief update mid-drag so SSE `links` arrives and triggers refreshPages().
    await pages.briefIn('/projects/shop', 'shop-desk', workstream('checkout', { ...decision, headline: 'Updated mid-drag.' }));
    await until(() => desktop.texts('.headline'), ['Updated mid-drag.']);
    assert.equal(await desktop.eval(() => document.querySelector('#tenants')!.hasAttribute('data-dragging')), true);
    assert.deepEqual(await tenantCircles(desktop), ['SH', 'AT', 'BL']);

    // Fail the reorder POST on drop and confirm the rail re-syncs cleanly back to the server order.
    const failed = desktop.fault('api/tenants/order', 500);
    await held.release();
    await failed.hit();
    await until(() => tenantCircles(desktop), ['AT', 'BL', 'SH']);
    assert.equal(await desktop.eval(() => document.querySelector('#tenant-drag-ghost')), null);
  });

  test('an older server without a reorder link disables tenant dragging cleanly', async (t) => {
    const pages = await startPages(t);
    const { shop } = await threeTenantBriefs(pages);
    const desktop = await browser.page(t, shop);
    await until(() => tenantCircles(desktop), ['AT', 'BL', 'SH']);

    await desktop.eval(() => {
      const real = window.fetch;
      window.fetch = async (...args) => {
        const res = await real(...args);
        if (!String(args[0]).endsWith('api/tenants')) return res;
        return Response.json(await res.json());
      };
    });
    await pages.briefIn('/projects/shop', 'shop-desk', workstream('checkout', { ...decision, headline: 'Older server.' }));
    await until(() => desktop.texts('.headline'), ['Older server.']);
    await desktop.until(() => document.querySelector('#tenants')!.hasAttribute('data-reorder'), false);
    await desktop.drag('#tenants a[data-tenant^="shop-"]', '#tenants a[data-tenant^="atlas-"]');
    assert.deepEqual(await tenantCircles(desktop), ['AT', 'BL', 'SH']);
  });

  test('a single in-flight tenant reorder flushes via sendBeacon on pagehide', async (t) => {
    const pages = await startPages(t);
    const { shop } = await threeTenantBriefs(pages);
    const desktop = await browser.page(t, shop);
    await until(() => tenantCircles(desktop), ['AT', 'BL', 'SH']);

    await desktop.eval(() => {
      (window as any).__beacons = [];
      const realBeacon = navigator.sendBeacon.bind(navigator);
      navigator.sendBeacon = (url: string | URL, data?: BodyInit | null) => {
        (window as any).__beacons.push(String(url));
        return realBeacon(url, data);
      };
    });

    assert.throws(() => desktop.fault('api/tenants/order', 'hang' as never), TypeError);
    const hung = desktop.fault('api/tenants/order', 'hold');
    await desktop.drag('#tenants a[data-tenant^="shop-"]', '#tenants a[data-tenant^="atlas-"]');
    await hung.hit();
    await desktop.eval(() => window.dispatchEvent(new Event('pagehide')));
    const beacons = await desktop.eval(() => (window as any).__beacons as string[]);
    assert.equal(beacons.length, 1);
    assert.ok(beacons[0].endsWith('/api/tenants/order'));

    const fresh = await browser.page(t, shop);
    await until(() => tenantCircles(fresh), ['SH', 'AT', 'BL']);
  });

  test('SSE asset-version hello auto-reloads a clean tab, shows sticky reload banner on a dirty tab, and displays reconnecting banner during server restart', async (t) => {
    const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'page-reload-')));
    const home = join(scratch, 'home');
    const copy = join(scratch, 'agent-pages');
    cpSync(join(import.meta.dirname, '..', 'agent-pages'), copy, { recursive: true });
    installIn(scratch);
    symlinkSync('/usr/bin/true', join(scratch, 'open'));
    symlinkSync('/usr/bin/false', join(scratch, 'hc'));

    const holder = createServer();
    await new Promise<void>((resolve) => holder.listen(0, '127.0.0.1', resolve));
    const port = (holder.address() as { port: number }).port;
    await new Promise((resolve) => holder.close(resolve));

    const startCopyServer = () => guard(join(scratch, 'run-noop'), [
      process.execPath, join(copy, 'serve.mts'),
    ], {
      ...process.env,
      AGENT_PAGES_HOME: home,
      AGENT_PAGES_HOST: '127.0.0.1',
      AGENT_PAGES_URL: '',
      AGENT_PAGES_PORT: String(port),
      PATH: `${scratch}:${process.env.PATH}`,
    });

    let srv = startCopyServer();
    t.after(async () => {
      await srv.stop();
      rmSync(scratch, { recursive: true, force: true });
    });

    await until(() => existsSync(join(home, 'server.json')), true);
    const { token } = JSON.parse(readFileSync(join(home, 'server.json'), 'utf8'));
    const root = `http://127.0.0.1:${port}/${token}/`;
    const deskDir = join(scratch, 'desk');
    const res = await fetch(`${root}ea/api/push`, {
      method: 'POST',
      body: JSON.stringify({
        dir: deskDir,
        tenant: '/projects/shop',
        brief: {
          title: 'Reload Brief',
          asOf: '2026-01-02T03:04:05Z',
          summary: 'Testing asset reload.',
          workstreams: [workstream('a', decision)],
        },
      }),
    });
    assert.equal(res.status, 200);
    const url = `${root}${tenantPath('/projects/shop')}ea/${dirId(deskDir)}/`;

    const [clean, dirty] = await Promise.all([browser.page(t, url), browser.page(t, url)]);
    const cleanFollower = await browser.page(t, url, { context: clean, waitForEventSource: false });
    assert.equal(cleanFollower.eventSourceCount(), 0, 'clean follower shares leader EventSource');
    await clean.eval(() => { (window as any).__beforeReload = true; });
    await cleanFollower.eval(() => { (window as any).__beforeReload = true; });
    await dirty.eval(() => { (window as any).__beforeReload = true; });

    // Hold a save on `dirty` so it has unsaved input when the new server comes up.
    const offline = dirty.fault('api/draft', 'lost-request', Infinity);
    await dirty.click('[id="a/gate/notes"]');
    await dirty.type('unsaved note');
    await offline.hit();

    // Stop server -> both tabs display the reconnecting status banner.
    await srv.stop();
    await until(() => clean.texts('.conn-banner'), ['Reconnecting to server…']);
    await until(() => dirty.texts('.conn-banner'), ['Reconnecting to server…']);

    // Mutate a frontend asset (base.css) so assetVersion() changes, then restart server on the same port.
    appendFileSync(join(copy, 'base.css'), '\n/* wave3-reload-test */\n');
    srv = startCopyServer();

    // Clean leader and its same-context follower both auto-reload; dirty tab keeps unsaved input and shows sticky update banner.
    await clean.until(() => (window as any).__beforeReload === undefined && document.querySelector('.workstream') !== null, true);
    await cleanFollower.until(() => (window as any).__beforeReload === undefined && document.querySelector('.workstream') !== null, true);
    await until(() => dirty.texts('.conn-banner'), []);
    await until(() => dirty.texts('.update-banner span'), ['Update available']);
    assert.equal(await dirty.eval(() => (window as any).__beforeReload), true);
    assert.equal(await dirty.value('[id="a/gate/notes"]'), 'unsaved note');

    // Let dirty save finish, then click the sticky Reload button to accept the update.
    offline.end();
    await until(() => dirty.texts('.item .saved'), ['Saved']);
    await dirty.click('.update-banner button', 'Reload');
    await dirty.until(() => (window as any).__beforeReload === undefined && document.querySelector('.workstream') !== null, true);
  });

  test('same-context tabs share a single SSE stream, relay cross-tab updates and reloads, and fail over on leader close', async (t) => {
    const pages = await startPages(t);
    const briefUrl = await pages.brief('shared-sse', workstream('a', decision));
    const grillUrl = await pages.round('shared-grill', questions('a'));

    // Open leader (Brief) and two followers (Brief + Grill) inside the SAME browser context.
    const leader = await browser.page(t, briefUrl);
    assert.equal(leader.eventSourceCount(), 1, 'leader tab opens one EventSource');
    const followerBrief = await browser.page(t, briefUrl, { context: leader, waitForEventSource: false });
    const followerGrill = await browser.page(t, grillUrl, { context: leader, waitForEventSource: false });

    assert.equal(followerBrief.eventSourceCount(), 0, 'same-context Brief follower opens no EventSource');
    assert.equal(followerGrill.eventSourceCount(), 0, 'same-context Grill follower opens no EventSource');

    // Cross-page server pushes reach both follower tabs via BroadcastChannel relay from leader.
    await pages.brief('shared-sse', workstream('a', { ...decision, headline: 'Relayed to follower.' }));
    await until(() => followerBrief.texts('.headline'), ['Relayed to follower.']);
    await pages.round('shared-grill', questions('b'));
    await followerGrill.until(() => document.querySelector('#q-1-b') !== null, true);

    // Closing the leader releases the Web Lock; one follower takes over and receives subsequent pushes.
    await leader.close();
    await until(() => followerBrief.eventSourceCount() + followerGrill.eventSourceCount(), 1);
    await pages.brief('shared-sse', workstream('a', { ...decision, headline: 'After leader failover.' }));
    await until(() => followerBrief.texts('.headline'), ['After leader failover.']);
    await pages.round('shared-grill', questions('c'));
    await followerGrill.until(() => document.querySelector('#q-1-c') !== null, true);
  });

  for (const [name, withoutLocks] of [
    ['', () => {}],
    // A page over plain HTTP, as on the network address, has no Web Locks.
    [' without Web Locks', () => Object.defineProperty(navigator, 'locks', { value: undefined })],
  ] as const) {
    test(`pages${name} whose event stream is late show their content, and catch up when it opens`, async (t) => {
      const pages = await startPages(t);
      const urls = [await pages.brief('late', workstream('a', decision)), await pages.round('late-grill', questions('a'))];
      const [brief, grill] = await Promise.all(urls.map((url) => browser.page(t, url, { before: withoutLocks })));
      const held = [brief, grill].map((page) => page.fault('stream', 'hold'));
      await Promise.all([brief, grill].map((page) => page.eval(() => {
        (window as any).__beforeReload = true;
        location.reload();
      })));
      await Promise.all(held.map((fault) => fault.hit()));

      const isDrawn = (selector: string) => (window as any).__beforeReload === undefined && document.querySelector(selector) !== null;
      await brief.until(isDrawn, true, '.workstream .headline');
      await grill.until(isDrawn, true, '#q-1-a');
      assert.deepEqual(await Promise.all([brief, grill].map((page) => page.texts('.conn-banner'))), [[], []]);

      await pages.brief('late', workstream('a', { ...decision, headline: 'Pushed before the stream.' }));
      await pages.round('late-grill', questions('b'));
      assert.deepEqual(await brief.texts('.headline'), ['It waits.'], 'the stream is still held');
      for (const fault of held) fault.end();
      await until(() => brief.texts('.headline'), ['Pushed before the stream.']);
      await grill.until(isDrawn, true, '#q-1-b');
    });
  }

  test('two tabs without Web Locks that open together both show the brief when the stream of the leading one fails', async (t) => {
    const pages = await startPages(t);
    const url = await pages.brief('together', workstream('a', decision));
    // The random number sets how long a tab waits before it leads: here 162 ms and 358 ms.
    const first = await browser.page(t, url, { before: () => {
      Object.defineProperty(navigator, 'locks', { value: undefined });
      Math.random = () => 0.01;
    } });
    const second = await browser.page(t, url, { context: first, waitForEventSource: false, before: () => {
      Object.defineProperty(navigator, 'locks', { value: undefined });
      Math.random = () => 0.99;
    } });
    const failed = first.fault('stream', 502, Infinity);
    await Promise.all([first, second].map((page) => page.eval(() => {
      (window as any).__beforeReload = true;
      location.reload();
    })));
    await failed.hit();
    for (const page of [first, second]) {
      await page.until(() => (window as any).__beforeReload === undefined && document.querySelector('.workstream .headline') !== null, true);
    }
  });

  const blocked = (msg: string, kind = 'permission') => ({ app: 'agy', state: 'blocked', kind, msg });
  function block(pages: Awaited<ReturnType<typeof startPages>>, address: string, status: object, since?: number) {
    pages.herdr.place(address, '/projects/shop');
    pages.herdr.status(address, status, since);
  }
  const rows = (page: Page) => page.texts('#attention li');
  const topOf = (page: Page, selector: string) =>
    page.eval((s) => Math.round(document.querySelector(s)!.getBoundingClientRect().top), selector);

  test('a blocked agent shows on Briefs and Grills with its command as text, and leaves when it goes on', async (t) => {
    const pages = await startPages(t);
    pages.herdr.snapshot(terminal('t7', '/projects/shop', blocked('echo "<img src=x onerror=alert(1)>"'), Date.now() - 125_000));
    const url = await pages.brief('blocked-brief', workstream('api', decision));
    const [brief, grill] = await Promise.all([
      browser.page(t, url),
      browser.page(t, await pages.round('blocked-grill', questions('a')), { width: 390 }),
    ]);
    const row = 'Blocked on permission t7 agy in shop waiting 2m echo "<img src=x onerror=alert(1)>" Go to session';
    for (const page of [brief, grill]) {
      await until(() => rows(page), [row]);
      assert.equal(await page.eval(() => document.querySelectorAll('#attention img').length), 0);
      await until(() => page.eval(() => document.querySelector('#tenants-live')?.textContent), 'Blocked on permission: t7 agy');
    }
    await brief.click('#attention button');
    await until(() => pages.herdr.focused(), ['do agent.focus --terminal t7']);

    const phone = await browser.page(t, url, { width: 390, touch: true });
    await until(() => rows(phone), [row.replace('t7', 'Copy t7')]);
    assert.equal(await phone.eval(() => {
      const [address, go] = ['.address', '.go'].map((s) => document.querySelector(`#attention ${s}`)!.getBoundingClientRect());
      return address.height >= 44 && address.right < go.left && go.right <= 390 && Math.abs(address.top - go.top) < 5;
    }), true);

    pages.herdr.status('t7', { app: 'agy', state: 'working' });
    for (const page of [brief, grill]) {
      await until(() => rows(page), []);
      assert.equal(await page.eval(() => document.querySelector<HTMLElement>('#attention')!.offsetHeight), 0);
    }
  });

  test('a tenant circle counts its blocked agents, also those of a tenant the page does not show', async (t) => {
    const pages = await startPages(t);
    await pages.briefIn('/projects/blog', 'blog-desk', workstream('posts', decision));
    const page = await browser.page(t, await pages.briefIn('/projects/shop', 'shop-desk', workstream('api', decision)));
    pages.herdr.snapshot(terminal('t1', '/projects/blog', blocked('one')), terminal('t2', '/projects/blog', blocked('Which?', 'question')));
    await until(() => page.texts('#tenants .blocked'), ['2']);
    assert.deepEqual(
      await page.eval(() => [...document.querySelectorAll('#tenants a')].map((a) => a.getAttribute('aria-label'))),
      ['All open briefs and grills', 'blog, 1 waiting on you, 2 blocked', 'shop, 1 waiting on you'],
    );
    assert.deepEqual(await rows(page), []);
  });

  test('a circle has a moving ring while an agent works, and a still one while only a task is in progress', async (t) => {
    const pages = await startPages(t);
    const doing = { status: 'on-track', tasks: [{ id: 'one', text: 'One', state: 'doing' }, { id: 'two', text: 'Two', state: 'doing' }] };
    await pages.briefIn('/projects/atlas', 'atlas-desk', workstream('maps', { status: 'on-track' }));
    await pages.briefIn('/projects/blog', 'blog-desk', workstream('posts', doing));
    const shop = await pages.briefIn('/projects/shop', 'shop-desk', workstream('api', decision));
    const [moving, still] = await Promise.all([browser.page(t, shop, { motion: true }), browser.page(t, shop, { width: 390 })]);
    const circles = (page: Page) => page.eval(() => [...document.querySelectorAll<HTMLElement>('#tenants a[data-tenant]')].map((a) => {
      const ring = getComputedStyle(a.querySelector('.circle')!, '::after');
      return [a.getAttribute('aria-label'), a.title, ring.content === 'none' ? 'no ring' : ring.borderTopStyle];
    }));
    const turning = (page: Page) => page.eval(() => document.getAnimations()
      .filter((a) => (a.effect as KeyframeEffect).target!.matches('#tenants *') && a.playState === 'running').length);
    const places = (page: Page) => page.eval(() => [...document.querySelectorAll('#tenants a, #tenants .circle')].map((e) => JSON.stringify(e.getBoundingClientRect())));
    const quiet = [
      ['atlas', 'atlas', 'no ring'],
      ['blog, 2 tasks in progress', 'blog, 2 tasks in progress', 'dashed'],
      ['shop, 1 waiting on you', 'shop', 'no ring'],
    ];
    for (const page of [moving, still]) {
      await until(() => circles(page), quiet);
      assert.equal(await turning(page), 0);
    }
    const before = await Promise.all([moving, still].map(places));

    pages.herdr.snapshot(terminal('t1', '/projects/shop', { app: 'agy', state: 'working' }));
    for (const page of [moving, still]) {
      await until(() => circles(page), [
        ...quiet.slice(0, 2),
        ['shop, 1 waiting on you, 1 agent working', 'shop, 1 agent working', 'solid'],
      ]);
    }
    assert.deepEqual([await turning(moving), await turning(still)], [1, 0]);
    assert.deepEqual(await Promise.all([moving, still].map(places)), before);
    assert.equal(await moving.eval(() => document.querySelector('#tenants-live')?.textContent ?? ''), '');

    pages.herdr.event('finished', 't1');
    for (const page of [moving, still]) await until(() => circles(page), quiet);
    assert.equal(await turning(moving), 0);
  });

  test('two wide letters fit in the smaller disc of a circle with a ring', async (t) => {
    const pages = await startPages(t);
    const doing = { status: 'on-track', tasks: [{ id: 'one', text: 'One', state: 'doing' }] };
    const page = await browser.page(t, await pages.briefIn('/projects/wwise', 'wide-desk', workstream('api', doing)));
    await page.until(() => document.querySelector('#tenants [data-tenant] .circle')?.textContent, 'WW');
    const { reach, radius } = await page.eval(() => {
      const circle = document.querySelector('#tenants [data-tenant] .circle')!;
      const letters = document.createRange();
      letters.selectNodeContents(circle);
      const { fontSize, paddingLeft } = getComputedStyle(circle);
      const capHeight = 0.72 * parseFloat(fontSize);
      return {
        reach: Math.hypot(letters.getBoundingClientRect().width, capHeight) / 2,
        radius: circle.getBoundingClientRect().width / 2 - parseFloat(paddingLeft),
      };
    });
    assert.ok(reach < radius, `the letters reach ${reach}px from the centre of a disc of ${radius}px`);
  });

  test('a banner that comes, grows and goes leaves the field, the caret and the scroll place alone', async (t) => {
    const pages = await startPages(t);
    pages.herdr.snapshot();
    const ids = Array.from({ length: 12 }, (_, i) => `q${i}`);
    for (const width of [1280, 390]) {
      for (const id of ['q0', 'q9']) {
        const page = await browser.page(t, await pages.round(`typing-${width}-${id}`, questions(...ids)), { width });
        const field = `#q-1-${id}-notes`;
        await page.click(field);
        await page.type('abc');
        await page.press('ArrowLeft');
        const top = await topOf(page, field);
        const steady = async (count: number) => {
          await until(async () => (await rows(page)).length, count);
          await page.eval(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
          assert.equal(await page.eval(focused), field.slice(1));
          assert.equal(await page.eval(caret), 2);
          assert.ok(Math.abs(await topOf(page, field) - top) <= 1, `${width} ${id} ${count}: ${top} is now ${await topOf(page, field)}`);
        };
        block(pages, 't1', blocked('one'));
        await steady(1);
        block(pages, 't2', blocked('two'));
        await steady(2);
        await page.type('X');
        assert.equal(await page.value(field), 'abXc');
        await page.press('ArrowLeft');
        pages.herdr.status('t1', null);
        pages.herdr.status('t2', null);
        await steady(0);
        await page.close();
      }
    }
  });

  test('a banner does not move the text that the user reads, at the top of the page or further down', async (t) => {
    const pages = await startPages(t);
    pages.herdr.snapshot();
    const long = workstream('a', { questions: Array.from({ length: 12 }, (_, i) => ({ ...decision.questions[0], id: `q${i}` })) });
    const urls = [
      await pages.round('reading', questions(...Array.from({ length: 12 }, (_, i) => `q${i}`))), await pages.brief('reading-brief', long),
    ];
    for (const width of [1280, 390]) {
      for (const url of urls) {
        for (const from of [0, 700]) {
          const page = await browser.page(t, url, { width });
          // The first list of alerts, which is empty, has to be there before the banner comes.
          await sleep(300);
          await page.eval((y) => scrollTo(0, y), from);
          await page.eval(() => { (window as any).__read = document.elementFromPoint(innerWidth / 2, innerHeight / 2); });
          const top = () => page.eval(() => new Promise<number>((done) => requestAnimationFrame(() => requestAnimationFrame(() =>
            done((window as any).__read.getBoundingClientRect().top)))));
          const before = await top();
          for (const [status, count] of [[blocked('one'), 1], [null, 0]] as const) {
            if (status) block(pages, 't1', status);
            else pages.herdr.status('t1', null);
            await until(async () => (await rows(page)).length, count);
            assert.ok(Math.abs(await top() - before) <= 1, `${width} ${from} ${count}: ${before} is now ${await top()}`);
          }
          await page.close();
        }
      }
    }
  });

  test('the banner stays in view and what sticks below it does not cover it', async (t) => {
    const pages = await startPages(t);
    pages.herdr.snapshot(terminal('t1', '/projects/shop', blocked('one')));
    const url = await pages.round('sticky', questions(...Array.from({ length: 12 }, (_, i) => `q${i}`)));
    for (const [width, bar] of [[1280, '.round > header'], [390, '#drawer-toggle']] as const) {
      const page = await browser.page(t, url, { width });
      await until(async () => (await rows(page)).length, 1);
      await page.eval(() => scrollTo(0, 900));
      await page.until((bar) => {
        const banner = document.querySelector('#attention')!.getBoundingClientRect();
        const other = document.querySelector(bar)!.getBoundingClientRect();
        const covered = document.elementFromPoint(banner.x + banner.width / 2, banner.y + banner.height / 2);
        return scrollY > 500 && banner.top >= 0 && banner.bottom < innerHeight / 2 &&
          (other.top >= banner.bottom - 1 || other.bottom <= banner.top + 1) && Boolean(covered?.closest('#attention'));
      }, true, bar);
    }
  });

  test('the line about the connection stays in view, covers no heading and says what is true', async (t) => {
    const pages = await startPages(t);
    pages.herdr.snapshot(terminal('t1', '/projects/shop', blocked('one')));
    const ids = Array.from({ length: 12 }, (_, i) => `q${i}`);
    const kinds = [
      [await pages.round('line', questions(...ids)), '#q-1-q6 input', '#q-1-q6 .saved', '.round > header', 'api/session?'],
      [await pages.brief('line', workstream('a', questions(...ids))), '[id="a/q6/Yes"]', '.item:nth-child(7) .saved', '.workstream > header', 'api/view'],
    ] as const;
    for (const [url, pick, saved, header] of kinds) {
      for (const width of [1280, 390]) {
        const page = await browser.page(t, url, { width });
        await until(async () => (await rows(page)).length, 1);
        await page.eval(() => { dispatchEvent(new Event('offline')); });
        await page.click(pick);
        await until(() => page.texts(saved), ['Saved']);
        await until(() => page.texts('.conn-banner'), ['Offline. You can go on reading and answering.']);
        const bar = width === 390 ? '#drawer-toggle' : header;
        await page.until((selectors) => {
          const [line, ...others] = selectors.map((s) => document.querySelector(s)!);
          const isOnTop = (e: Element) => {
            const { left, top, height } = e.getBoundingClientRect();
            const found = document.elementFromPoint(left + 20, top + height / 2);
            return top >= 0 && found !== null && (e.contains(found) || found.contains(e));
          };
          return scrollY > 500 && line.getBoundingClientRect().bottom < innerHeight / 2 && [line, ...others].every(isOnTop);
        }, true, ['.conn-banner', '#attention', bar]);
        const offline = page.fault('api/draft', 'lost-request', Infinity);
        await page.click(pick.replace('q6 input', 'q6 input[value=No]').replace('q6/Yes', 'q6/No'));
        await until(() => page.texts('.conn-banner'), ['Offline. Keep this page open to save your changes.']);
        offline.end();
        await until(() => page.texts('.conn-banner'), ['Offline. You can go on reading and answering.']);
        await page.close();
      }
    }
  });

  test('the jump to an open item ends below the line about the connection', async (t) => {
    const pages = await startPages(t);
    const url = await pages.brief('jump', workstream('z', { headline: 'long word '.repeat(300) }), workstream('a', questions('x', 'y', 'z')));
    for (const [width, height, touch] of [[1280, 844, false], [390, 844, false], [844, 390, true]] as const) {
      const page = await browser.page(t, url, { width, height, touch });
      await page.eval(() => { dispatchEvent(new Event('offline')); });
      await until(() => page.texts('.conn-banner'), ['Offline. You can go on reading and answering.']);
      await page.click('.tally .waiting');
      await page.until(() => document.activeElement?.id, 'a/x/summary');
      assert.equal(await page.eval(() => {
        const edges = ['.app-banners', '#drawer-toggle', '.workstream > header'].map((s) => document.querySelector(s)!.getBoundingClientRect()).filter((r) => r.height > 2);
        return Math.round(document.activeElement!.closest('.item')!.getBoundingClientRect().top - Math.max(...edges.map((r) => r.bottom)));
      }), 16, `${width}x${height}`);
      await page.close();
    }
  });

  test('the jump to a new question on a low touch screen ends below the line about the connection', async (t) => {
    const pages = await startPages(t);
    const page = await browser.page(t, await pages.round('low', questions('a', 'b', 'c')), { width: 844, height: 390, touch: true });
    await page.eval(() => { dispatchEvent(new Event('offline')); });
    await until(() => page.texts('.conn-banner'), ['Offline. You can go on reading and answering.']);
    await pages.round('low', questions('d', 'e', 'f'));
    await page.click('#new-below');
    await page.until(() => Math.round(document.querySelector('#q-1-d')!.getBoundingClientRect().top - document.querySelector('.app-banners')!.getBoundingClientRect().bottom), 16);
  });

  test('a page that has nothing to show yet does not offer to go on reading', async (t) => {
    const pages = await startPages(t);
    const url = await pages.brief('bare', workstream('a', decision));
    const page = await browser.page(t, url, { before: () => {
      const real = window.fetch;
      window.fetch = (...args) => (String(args[0]).includes('api/view') && !(window as any).__online ? Promise.reject(new TypeError('Failed to fetch')) : real(...args));
      const goOffline = () => {
        dispatchEvent(new Event('offline'));
        const look = setInterval(() => {
          const seen = document.querySelector<HTMLElement>('.conn-banner')?.innerText;
          if (!seen?.startsWith('Offline')) return;
          clearInterval(look);
          (window as any).__seen = seen;
          (window as any).__online = true;
        }, 20);
      };
      // A stream that opens after the event would take the page online again.
      const Real = window.EventSource;
      window.EventSource = class extends Real {
        constructor(url: string | URL) {
          super(url);
          this.addEventListener('open', () => setTimeout(goOffline), { once: true });
        }
      };
    } });
    await page.until(() => (window as any).__seen, 'Offline.');
    await until(() => page.texts('.conn-banner'), ['Offline. You can go on reading and answering.']);
  });

  test('tabs of one browser send one notification for each incident, without the command, also after a reload', async (t) => {
    const pages = await startPages(t);
    pages.herdr.snapshot();
    const url = await pages.brief('notify-blocked', workstream('api', decision));
    const first = await browser.page(t, url);
    const tabs = [first, ...await Promise.all([
      browser.page(t, url, { context: first, waitForEventSource: false }),
      browser.page(t, await pages.round('notify-grill', questions('a')), { context: first, waitForEventSource: false }),
    ])];
    const spy = (page: Page) => page.eval(() => {
      (window as any).__sent = [];
      class FakeNotification {
        static permission = 'granted';
        constructor(title: string, { body, tag }: { body: string; tag: string }) { (window as any).__sent.push({ title, body, tag }); }
      }
      Object.defineProperty(window, 'Notification', { configurable: true, value: FakeNotification });
    });
    const sent = async () => (await Promise.all(tabs.map((tab) => tab.eval(() => (window as any).__sent)))).flat()
      .map(({ title, body }) => [title, body]).sort();
    await Promise.all(tabs.map(spy));
    block(pages, 't1', blocked('deploy --key hunter2'), 1_000);
    for (const tab of tabs) await until(async () => (await rows(tab)).length, 1);
    await until(sent, [['Blocked on permission', 't1 agy in shop']]);

    // Every tab has the second alert only after it had its chance to send the first one again.
    block(pages, 't2', blocked('Which?', 'question'), 2_000);
    for (const tab of tabs) await until(async () => (await rows(tab)).length, 2);
    await until(sent, [['Blocked on permission', 't1 agy in shop'], ['Waiting on an answer', 't2 agy in shop']]);
    await sleep(1_500);
    assert.equal((await sent()).length, 2);

    const later = await browser.page(t, url, { context: first, waitForEventSource: false });
    await spy(later);
    for (const tab of tabs) await tab.close();
    // A new copy of the script knows of no alert, like the page after a reload.
    await later.eval(async () => (await import(new URL('../../attention.js?again', location.href).href)).refreshAttention());
    await sleep(1_500);
    assert.deepEqual(await later.eval(() => (window as any).__sent), []);
  });

  test('a notification of a blocked agent waits a moment for its repository, and the banner does not', async (t) => {
    const pages = await startPages(t);
    pages.herdr.snapshot();
    const grill = await pages.round('named-grill', questions('a'));
    // The brief lists these agents, so its banner shows them also while their folder is not known.
    const sessions = ['t1', 't2', 't3', 't4'].map((address) => ({ terminal: address, name: address, state: 'working', detail: 'helps' }));
    const page = await browser.page(t, await pages.brief('named', workstream('api', { ...decision, sessions })), { before: () => {
      (window as any).Notification = class {
        static permission = 'granted';
        constructor(_: string, { body }: { body: string }) { localStorage.setItem('sent', `${localStorage.getItem('sent') ?? ''}${body}. `); }
        close() {}
      };
    } });
    const sent = () => page.eval(() => localStorage.getItem('sent'));
    const named = async () => (await rows(page)).map((row) => row.includes('in shop'));

    pages.herdr.slowGet('t1', 1.5);
    block(pages, 't1', blocked('one'), 1_000);
    await until(named, [false]);
    await until(sent, 't1 agy in shop. ');

    const answer = pages.herdr.holdGet('t2');
    block(pages, 't2', blocked('two'), 2_000);
    await until(sent, 't1 agy in shop. t2 agy. ');
    answer();
    await until(named, [true, true]);
    pages.herdr.status('t3', blocked('three'), 3_000);
    await until(sent, 't1 agy in shop. t2 agy. t3 agy. ');

    // Only its folder says that this one belongs here.
    pages.herdr.slowGet('t5', 1);
    block(pages, 't5', blocked('five'), 3_500);
    await until(() => page.eval(() => document.querySelector('#tenants-live')?.textContent), 'Blocked on permission: t5 agy');
    pages.herdr.status('t5', null);
    await until(async () => (await rows(page)).length, 3);
    await until(sent, 't1 agy in shop. t2 agy. t3 agy. t5 agy in shop. ');

    pages.herdr.slowGet('t4', 1.5);
    block(pages, 't4', blocked('four'), 4_000);
    await until(named, [true, true, false, false]);
    await page.eval((url) => { location.href = url; }, grill);
    await until(sent, 't1 agy in shop. t2 agy. t3 agy. t5 agy in shop. t4 agy in shop. ');
    await sleep(1_500);
    assert.equal(await sent(), 't1 agy in shop. t2 agy. t3 agy. t5 agy in shop. t4 agy in shop. ');
  });

  test('a tab of any tenant tells the news of another once, and none tells what one of them shows', async (t) => {
    const pages = await startPages(t);
    pages.herdr.snapshot();
    const ask = (...ids: string[]) => workstream('api', { actions: ids.map((id) => ({ id, text: `Do ${id}.` })) });
    const spy = () => {
      (window as any).__sent = [];
      (window as any).Notification = class {
        static permission = 'granted';
        title: string;
        constructor(title: string) { this.title = title; (window as any).__sent.push(this); }
        close() {}
      };
    };
    const desks = [await pages.briefIn('/projects/atlas', 'atlas-desk', ask()), await pages.briefIn('/projects/shop', 'shop-desk', ask())];
    const grill = await pages.round('shop-grill', questions('a'));
    const atlas = await browser.page(t, desks[0], { before: spy });
    const shop = await browser.page(t, desks[1], { context: atlas, waitForEventSource: false, before: spy });
    const grills = await browser.page(t, grill, { context: atlas, waitForEventSource: false, before: spy });
    for (const tab of [shop, grills]) await tab.eval(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); });
    const sent = async () => (await Promise.all([atlas, shop, grills].map((tab) => tab.eval(() => (window as any).__sent.map((n: { title: string }) => n.title))))).flat().sort();

    await pages.briefIn('/projects/atlas', 'atlas-desk', ask('one'));
    await until(() => atlas.texts('.item h4'), ['Do one.']);
    await sleep(1_500);
    assert.deepEqual(await sent(), [], 'the user sees it in the tab of atlas');

    const blog = await pages.round('blog-grill', questions('b'), '/projects/blog');
    await until(sent, ['blog-grill: your turn']);
    await pages.briefIn('/projects/blog', 'blog-desk', ask('two'));
    pages.herdr.status('t9', { app: 'agy', cwd: '/', state: 'blocked', kind: 'permission', msg: 'deploy --key hunter2' });
    await until(sent, ['Blocked on permission', 'blog-desk: waiting on you', 'blog-grill: your turn']);
    for (const tab of [atlas, shop, grills]) assert.deepEqual(await rows(tab), [], 'the banner is only for the agents of its tenant');
    await sleep(1_500);
    assert.equal((await sent()).length, 3);

    for (const tab of [atlas, shop, grills]) await tab.eval(() => (window as any).__sent.find((n: { title: string }) => n.title === 'blog-grill: your turn')?.onclick());
    const { pathname, hash } = new URL(blog);
    await until(async () => (await Promise.all([atlas, shop, grills].map((tab) => tab.eval(() => location.pathname + location.hash).catch(() => '')))).includes(pathname + hash), true);
  });

  test('the only tab tells the news also when it leaves its page just after it heard of them', async (t) => {
    const pages = await startPages(t);
    const page = await browser.page(t, await pages.round('one', questions('a')), { before: () => {
      (window as any).Notification = class {
        static permission = 'granted';
        constructor(title: string) { localStorage.setItem('sent', `${localStorage.getItem('sent') ?? ''}${title}. `); }
        close() {}
      };
      const Source = window.EventSource;
      window.EventSource = class extends Source {
        constructor(url: string | URL) {
          super(url);
          this.addEventListener('update', ({ data }) => {
            // Not to a page of the server, which could make good what is lost here, or to `/`, which answers late.
            if (JSON.parse(data).channel === 'notice') setTimeout(() => { location.href = '/elsewhere'; }, 300);
          });
        }
      };
    } });
    await pages.round('two', questions('b'));
    await page.until(() => location.pathname, '/elsewhere');
    await sleep(1_500);
    assert.equal(await page.eval(() => localStorage.getItem('sent')), 'two: your turn. ');
  });

  test('an old link on another website leads to the page at the bare address', async (t) => {
    const pages = await startPages(t);
    const url = await pages.brief('home', workstream('api', decision));
    const page = await browser.page(t, await linkOnOtherSite(t, new URL('../../../../', url).href), { waitForEventSource: false });
    await page.click('a');
    await page.until(() => [location.pathname, document.querySelector('h1')?.textContent], ['/', 'Open briefs and grills']);
  });

  test('the first link of the bar leads to the page at the bare address', async (t) => {
    const pages = await startPages(t);
    const page = await browser.page(t, await pages.brief('home', workstream('api', decision)), { width: 390, touch: true });
    assert.deepEqual(await page.eval(() => {
      const { width, height } = document.querySelector('#tenants a')!.getBoundingClientRect();
      return [width, height];
    }), [52, 52]);
    await page.tap('#tenants a');
    await page.until(() => [location.pathname, document.querySelector('h1')?.textContent], ['/', 'Open briefs and grills']);
  });

  test('a list of alerts that fails or comes late does not replace a newer one', async (t) => {
    const pages = await startPages(t);
    pages.herdr.snapshot();
    const page = await browser.page(t, await pages.brief('late', workstream('api', decision)));
    block(pages, 't1', blocked('one'));
    await until(async () => (await rows(page)).length, 1);
    const lost = page.fault('api/attention', 500);
    block(pages, 't2', blocked('two'));
    await lost.hit();
    await until(async () => (await rows(page)).length, 2);
    // A held fault would hold the request, and the server would answer it with what is new by then.
    await page.eval(() => {
      const real = window.fetch;
      window.fetch = async (...args) => {
        const res = await real(...args);
        if (!String(args[0]).endsWith('api/attention')) return res;
        window.fetch = real;
        const late = new Response(await res.text());
        await new Promise<void>((release) => { (window as any).__release = release; });
        return late;
      };
    });
    block(pages, 't3', blocked('three'));
    await page.until(() => '__release' in window, true);
    pages.herdr.status('t1', null);
    pages.herdr.status('t2', null);
    const terminals = () => page.texts('#attention li b');
    await until(terminals, ['t3']);
    await page.eval(() => (window as any).__release());
    await sleep(100);
    assert.deepEqual(await terminals(), ['t3']);
  });

  /** What takes text and has a font under 16px, at which a phone zooms in on the focus. */
  const smallFields = (page: Page) => page.eval(() =>
    [...document.querySelectorAll<HTMLElement>('input, textarea, select, [contenteditable]')]
      .filter((e) => !(e instanceof HTMLInputElement && ['checkbox', 'radio', 'file'].includes(e.type)))
      .map((e) => ({ name: e.id || e.outerHTML.slice(0, 60), size: parseFloat(getComputedStyle(e).fontSize) }))
      .filter(({ size }) => size < 16)
      .map(({ name, size }) => `${name}: ${size}px`));

  test('no field on any page is small enough for a phone to zoom in on it', async (t) => {
    const pages = await startPages(t);
    const desk = await pages.brief('fields', workstream('api', { ...decision, ...action('One'), settled }));
    const grill = await pages.round('fields-grill', { ...questions('a'), settled });
    const requests = `${(await pages.round('no-desk', questions('a'), pages.repository('empty'))).split('#')[0]}ea/`;
    const open = (url: string) => browser.page(t, url, { width: 390, touch: true });
    const [brief, asked, first] = await Promise.all([desk, grill, requests].map(open));

    const states: [Page, string, string | undefined, string][] = [
      [brief, '[id="api/gate/Yes"]', undefined, '[id="api/gate/notes"]'],
      [brief, '[id="api/send/edit"]', undefined, '[id="api/send/message"]'],
      [brief, '[id="api/settled/gate/veto"]', undefined, '[id="api/settled/gate/notes"]'],
      [brief, 'button', 'Message', '[id="api/steer"]'],
      [brief, 'button', 'New request', '#new-request'],
      [brief, '#overall-notes', undefined, '#overall-notes'],
      [asked, NOTES, undefined, NOTES],
      [asked, 'label.veto', undefined, 'input.veto-reason'],
      [first, 'button', 'New request', '.composer select'],
    ];
    for (const [page, button, text, field] of states) {
      await page.tap(button, text);
      await page.until((field) => document.querySelector(field)?.checkVisibility() ?? false, true, field);
      assert.deepEqual(await smallFields(page), [], `after a tap on ${text ?? button}`);
    }
  });

  test('a double tap zooms nothing on any page, and a pinch still does', async (t) => {
    const pages = await startPages(t);
    await threeTenantBriefs(pages);
    const desk = await pages.brief('double-tap', workstream('api', { ...decision, ...action('One'), settled }));
    const [page, grill] = await Promise.all([desk, await pages.round('double-tap-grill', { ...questions('a'), settled })]
      .map((url) => browser.page(t, url, { width: 390, touch: true })));
    const actions = (page: Page) => page.eval(() =>
      [...new Set([...document.querySelectorAll('html, body, body *')].map((e) => getComputedStyle(e).touchAction))]);
    assert.equal(await page.eval(() => document.querySelectorAll('#tenants[data-reorder] a[data-tenant]').length), 3);
    assert.deepEqual(await actions(page), ['manipulation']);
    assert.deepEqual(await actions(grill), ['manipulation']);
    await grill.pinch('.question h3');
    await grill.until(() => visualViewport!.scale > 1.5, true);
    await page.tap('#header-icons a[aria-label=Settings]');
    await page.until(() => document.querySelector('.about') !== null, true);
    await until(() => actions(page), ['manipulation']);
    await page.eval(() => { location.href = '/'; });
    await page.until(() => document.querySelector('main .title') !== null, true);
    await until(() => actions(page), ['manipulation']);
  });

  test('the text to read on a phone is no smaller than 16px on any page', async (t) => {
    const pages = await startPages(t);
    const desk = await pages.brief('sizes', workstream('api', questions('a')));
    const [brief, grill] = await Promise.all([desk, await pages.round('sizes-grill', questions('a'))]
      .map((url) => browser.page(t, url, { width: 390, touch: true })));
    const sizes = (page: Page, selector: string) => page.eval((selector) =>
      ['body', selector].map((s) => getComputedStyle(document.querySelector(s)!).fontSize), selector);
    for (const page of [brief, grill]) assert.deepEqual(await sizes(page, '.option .desc'), ['16px', '16px']);
    await brief.tap('#header-icons a[aria-label=Settings]');
    await brief.until(() => document.querySelector('.about') !== null, true);
    assert.deepEqual(await sizes(brief, '.about'), ['16px', '16px']);
    await brief.eval(() => { location.href = '/'; });
    await brief.until(() => document.querySelector('main .title') !== null, true);
    assert.deepEqual(await sizes(brief, 'main .title'), ['16px', '16px']);
  });

  test('the theme and the notification switch survive a reload of the settings, and the pages follow the theme', async (t) => {
    const pages = await startPages(t);
    const page = await browser.page(t, await pages.brief('settings', workstream('a', decision)), {
      before: () => {
        (window as any).Notification = class { static permission = 'granted'; static requestPermission = async () => 'granted'; };
      },
    });
    const chosen = () => page.eval(() => [
      document.querySelector<HTMLInputElement>('#theme input:checked')?.value,
      document.querySelector<HTMLInputElement>('#notifications')?.checked,
      document.documentElement.style.colorScheme,
    ]);
    const reload = async () => {
      await page.eval(() => { (window as any).__old = true; location.reload(); });
      await page.until(() => !('__old' in window) && document.querySelector('#theme input:checked') !== null, true);
    };
    await page.click('#header-icons a[aria-label=Settings]');
    await until(chosen, ['', true, '']);
    await page.click('.option', 'Dark');
    await page.click('#notifications');
    await until(chosen, ['dark', false, 'dark']);
    await reload();
    assert.deepEqual(await chosen(), ['dark', false, 'dark']);

    await page.click('#back');
    await page.until(() => document.querySelector('main .workstream') !== null, true);
    assert.equal(await page.eval(() => document.documentElement.style.colorScheme), 'dark');

    await page.click('#header-icons a[aria-label=Settings]');
    await until(chosen, ['dark', false, 'dark']);
    await page.click('.option', 'Same as system');
    await page.click('#notifications');
    await until(chosen, ['', true, '']);
    await reload();
    assert.deepEqual(await chosen(), ['', true, '']);
  });

  test('the switch that closes old EA sessions is off at first, counts on every device, and stays as it was when a save fails', async (t) => {
    const pages = await startPages(t);
    const url = await pages.brief('close-old', workstream('a', decision));
    const state = (page: Page) => page.eval(() => {
      const input = document.querySelector<HTMLInputElement>('#close-old');
      return [input?.checked, input?.getAttribute('aria-disabled')];
    });
    const open = async () => {
      const page = await browser.page(t, url, { width: 390 });
      await page.click('#header-icons a[aria-label=Settings]');
      await until(() => state(page), [false, 'false']);
      return page;
    };
    const [page, other] = [await open(), await open()];
    const refused = page.fault('api/close-old', 500);
    await page.click('#close-old');
    await refused.hit();
    await until(() => page.texts('#close-old-problem'), ['Not saved: refused.']);
    await until(() => state(page), [false, 'false']);
    await page.click('#close-old');
    await until(() => state(page), [true, 'false']);
    assert.equal((await page.texts('#close-old-problem')).join(''), '');
    await until(async () => {
      await other.eval(() => { dispatchEvent(new Event('focus')); });
      return state(other);
    }, [true, 'false']);
    assert.equal(await page.eval(() => document.documentElement.scrollWidth), 390);
  });

  test('with forced colors a switch that is off has the colors of a button of the system', async (t) => {
    const pages = await startPages(t);
    const page = await browser.page(t, await pages.brief('forced', workstream('a', decision)), { forcedColors: true });
    await page.click('#header-icons a[aria-label=Settings]');
    await page.until(() => document.querySelector('#close-old')?.getAttribute('aria-disabled'), 'false');
    const [shown, system] = await page.eval(() => {
      const button = document.createElement('i');
      button.style.cssText = 'forced-color-adjust: none; border: 1px solid ButtonText; background: ButtonFace';
      document.body.append(button);
      return [document.querySelector('#close-old')!, button].map((e) => {
        const { backgroundColor, borderTopColor } = getComputedStyle(e);
        return { backgroundColor, borderTopColor };
      });
    });
    assert.deepEqual(shown, system);
  });

  test('a late answer about Tickets moves no other setting', async (t) => {
    const pages = await startPages(t);
    const page = await browser.page(t, await pages.brief('late-settings', workstream('a', decision)));
    const late = page.fault('api/linear', 'hold');
    await page.click('#header-icons a[aria-label=Settings]');
    await late.hit();
    const places = () => page.eval(() => [...document.querySelectorAll('input[name=scheme], #notifications')].map((e) => e.getBoundingClientRect().top));
    await page.until(() => document.querySelector('#slack')?.getAttribute('aria-disabled'), 'false');
    const before = await places();
    assert.equal(await page.eval(() => document.querySelector('#linear-on')!.getAttribute('aria-disabled')), 'true');
    late.end();
    await page.until(() => document.querySelector('#linear-on')!.getAttribute('aria-disabled'), 'false');
    assert.deepEqual(await places(), before);
  });

  test('Linear turns on only with a key, and each team is a choice of its own that every device sees', async (t) => {
    const folder = mkdtempSync(join(tmpdir(), 'shell-linear-'));
    t.after(() => rmSync(folder, { recursive: true, force: true }));
    const linear = await fakeLinear(t, folder);
    linear.setKey(null);
    const pages = await startPages(t, linear.env);
    const url = await pages.brief('linear-desk', workstream('a', decision));
    const page = await browser.page(t, url, { width: 390, touch: true });
    const toSettings = async (page: Page) => {
      await page.click('#header-icons a[aria-label=Settings]');
      await page.until(() => document.querySelector('#linear-on:not([aria-disabled=true])') !== null, true);
    };
    const state = (page: Page) => page.eval(() => {
      const input = document.querySelector<HTMLInputElement>('#linear-on');
      return [input?.checked, input?.getAttribute('aria-disabled')];
    });
    const teams = (page: Page) => page.eval(() =>
      [...document.querySelectorAll('#linear li')].map((li) => `${li.textContent} ${li.querySelector('input')!.checked}`));
    await toSettings(page);
    await until(() => page.texts('#repository-name'), [': shop']);
    assert.deepEqual([await state(page), linear.keyCalls()], [[false, 'false'], []], 'a look at the settings reads no key');

    await page.click('#linear-on');
    await until(() => state(page), [false, 'true']);
    assert.match((await page.texts('#linear .problem p'))[0], /cannot read a key.*LINEAR_READ_KEY/);
    const calls = linear.keyCalls().length;
    await page.click('#linear-on');
    assert.deepEqual([await state(page), linear.keyCalls().length], [[false, 'true'], calls]);
    linear.setKey('lin_api_FAKE');
    await page.click('#linear button', 'Check again');
    await until(() => state(page), [false, 'false']);
    assert.equal(linear.asked.length, 0, 'nothing is asked while it is off');

    await page.click('#linear-on');
    await until(() => teams(page), ['Shop false', 'Warehouse false', 'Atlas false']);
    assert.deepEqual(await state(page), [true, 'false']);
    // Two quick picks, the first of which is slow.
    const slow = page.fault('api/linear', 'hold');
    await page.click('#linear li label', 'Shop');
    await slow.hit();
    await page.click('#linear li label', 'Warehouse');
    assert.deepEqual(await teams(page), ['Shop true', 'Warehouse true', 'Atlas false']);
    slow.end();
    const other = await browser.page(t, url);
    await toSettings(other);
    await until(async () => {
      await other.eval(() => { dispatchEvent(new Event('focus')); });
      return teams(other);
    }, ['Shop true', 'Warehouse true', 'Atlas false']);
    assert.deepEqual(await teams(page), ['Shop true', 'Warehouse true', 'Atlas false']);

    const refused = page.fault('api/linear', 500);
    await page.click('#linear li label', 'Shop');
    await refused.hit();
    await until(() => teams(page), ['Shop true', 'Warehouse true', 'Atlas false']);
    assert.deepEqual(await page.texts('#linear .problem p'), ['Not saved: refused.']);

    // The first of two changes is saved, and then the server answers nothing more.
    await page.idle();
    const first = page.fault('api/linear', 'hold');
    await page.click('#linear li label', 'Atlas');
    await first.hit();
    await page.click('#linear-off');
    const down = page.fault('api/linear', 500, Infinity);
    first.end();
    await down.hit();
    await until(() => page.texts('#linear .problem p'), ['Not saved: refused.']);
    await until(async () => [(await state(page))[0], await teams(page)], [true, ['Shop true', 'Warehouse true', 'Atlas true']]);
    down.end();

    await other.click('#linear-off');
    await until(() => state(other), [false, 'false']);
    await other.eval(() => { location.href = location.pathname.replace(/t\/[^/]+\//, ''); });
    await other.until(() => [location.pathname, document.querySelector('h1')?.textContent], ['/', 'Open briefs and grills']);
  });

  /** The settings with a look at Linear on its way, which is the oldest request of the page that has not ended. */
  async function withOldLook(t: TestContext, outcome: 'hold' | 'hold-reply') {
    const folder = mkdtempSync(join(tmpdir(), 'shell-linear-'));
    t.after(() => rmSync(folder, { recursive: true, force: true }));
    const pages = await startPages(t, (await fakeLinear(t, folder)).env);
    const page = await browser.page(t, await pages.brief('linear-desk', workstream('a', decision)));
    await page.click('#header-icons a[aria-label=Settings]');
    await page.until(() => document.querySelector('#linear-on:not([aria-disabled=true])') !== null, true);
    const old = page.fault('api/linear', outcome);
    return {
      page, old,
      async look() {
        await page.eval(() => { dispatchEvent(new Event('focus')); });
        await old.hit();
      },
      state: async () => [await page.eval(() => document.querySelector<HTMLInputElement>('#linear-on')!.checked), ...await page.texts('#linear .problem p')],
    };
  }

  for (const [outcome, isOn, message] of [[500, false, 'Not saved: refused.'], ['lost-reply', true, 'Not saved: no connection.']] as const) {
    test(`an old look at Linear that ends after a change that failed (${outcome}) shows nothing`, async (t) => {
      const { page, old, look, state } = await withOldLook(t, 'hold-reply');
      page.fault('api/linear', outcome);
      const newer = page.fault('api/linear', 'hold-reply');
      await look();
      await page.click('#linear-on');
      await newer.hit();
      assert.deepEqual(await state(), [false, message]);
      const answers = () => page.eval(() => performance.getEntriesByType('resource').filter(({ name }) => name.endsWith('api/linear')).length);
      const before = await answers();
      old.end();
      await until(async () => await answers() > before, true);
      await page.eval(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
      assert.deepEqual(await state(), [false, message]);
      newer.end();
      await until(state, [isOn, message]);
    });
  }

  test('an old look at Linear that gets no answer leaves the message of a change that failed after it', async (t) => {
    const { page, look, state } = await withOldLook(t, 'hold');
    page.fault('api/linear', 500);
    await page.eval(() => {
      const timeout = AbortSignal.timeout.bind(AbortSignal);
      AbortSignal.timeout = (ms) => {
        const signal = timeout(ms === 15_000 ? 3_000 : ms);
        signal.addEventListener('abort', () => { (window as any).__isOver = true; });
        return signal;
      };
    });
    await look();
    await page.click('#linear-on');
    await until(state, [false, 'Not saved: refused.']);
    await page.until(() => (window as any).__isOver, true);
    await page.eval(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    assert.deepEqual(await state(), [false, 'Not saved: refused.']);
  });

  test('the start page opens again after a reload, and lists what is new with the focus kept when the user comes back', async (t) => {
    const pages = await startPages(t);
    const url = await pages.brief('start-desk', workstream('a', decision));
    const page = await browser.page(t, url);
    const titles = () => page.texts('main .title');
    const link = new URL(url).pathname;
    await page.eval(() => { location.href = '/'; });
    await until(titles, ['start-desk']);
    await page.eval(() => { (window as any).__old = true; location.reload(); });
    await page.until(() => !('__old' in window) && document.querySelector('main .title') !== null, true);
    assert.deepEqual(await titles(), ['start-desk']);

    await page.eval((href) => document.querySelector<HTMLElement>(`a[href="${href}"]`)!.focus(), link);
    await pages.round('start-grill', questions('a'));
    await page.eval(() => { dispatchEvent(new Event('focus')); });
    await until(async () => (await titles()).toSorted(), ['start-desk', 'start-grill']);
    assert.equal(await page.eval(() => document.activeElement?.getAttribute('href')), link);
    await page.click('main .title', 'start-grill');
    await page.until(() => document.querySelector('#q-1-a') !== null, true);
  });

  /** A server of a copy of the pages, which can stop, change and start again at the same address. */
  async function restartable(t: TestContext, env: Record<string, string> = {}) {
    const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'page-restart-')));
    const [home, copy] = ['home', 'agent-pages'].map((name) => join(scratch, name));
    cpSync(join(import.meta.dirname, '..', 'agent-pages'), copy, { recursive: true });
    installIn(scratch);
    symlinkSync('/usr/bin/true', join(scratch, 'open'));
    symlinkSync('/usr/bin/false', join(scratch, 'hc'));
    const holder = createServer();
    await new Promise<void>((resolve) => holder.listen(0, '127.0.0.1', resolve));
    const { port } = holder.address() as { port: number };
    await new Promise((resolve) => holder.close(resolve));
    const start = () => guard(join(scratch, 'run-noop'), [process.execPath, join(copy, 'serve.mts')], {
      ...process.env,
      HOME: scratch,
      AI_NOTEBOOK_PATH: join(scratch, 'notebook'),
      AGENT_PAGES_HOME: home,
      AGENT_PAGES_HOST: '127.0.0.1',
      AGENT_PAGES_URL: '',
      AGENT_PAGES_PORT: String(port),
      PATH: `${scratch}:${process.env.PATH}`,
      ...env,
    });
    let server = start();
    t.after(async () => {
      await server.stop();
      rmSync(scratch, { recursive: true, force: true });
    });
    await until(() => existsSync(join(home, 'server.json')), true);
    const { token } = JSON.parse(readFileSync(join(home, 'server.json'), 'utf8'));
    const root = `http://127.0.0.1:${port}/${token}/`;
    const tenant = '/projects/shop';
    const post = async (path: string, name: string, body: object) => {
      const res = await fetch(root + path, { method: 'POST', body: JSON.stringify({ dir: join(scratch, name), tenant, ...body }) });
      assert.equal(res.status, 200, await res.text());
      return dirId(join(scratch, name));
    };
    return {
      stop: () => server.stop(),
      start: () => { server = start(); },
      changeAssets: () => appendFileSync(join(copy, 'base.css'), '\n/* changed */\n'),
      changeCode: () => appendFileSync(join(copy, 'serve.mts'), '\n// changed\n'),
      /** Opens an event stream, for which the server looks at the page files as it does every 25 seconds. */
      look: async () => {
        const stop = new AbortController();
        const reader = (await fetch(`${root}stream`, { signal: stop.signal })).body!.getReader();
        const hello = new TextDecoder().decode((await reader.read()).value);
        stop.abort();
        return hello.match(/"assets":"(\w+)"/)![1];
      },
      round: async (round: object) => `${root}${tenantPath(tenant)}#${await post('api/push', 'grill', { topic: 'grill', round: { title: 'grill', ...round } })}`,
      brief: async (extra: object, ...others: object[]) =>
        `${root}${tenantPath(tenant)}ea/${await post('ea/api/push', 'desk', {
          brief: { title: 'desk', asOf: '2026-01-02T03:04:05Z', summary: 'All is well.', workstreams: [workstream('a', { ...decision, ...extra }), ...others] },
        })}/`,
      note: () => JSON.parse(readFileSync(join(scratch, 'grill', 'rounds', '1.json'), 'utf8')).questions[0].draft.notes,
    };
  }

  test('a Grill and a Brief that are open while the server restarts keep what he types, save it and get the next push', async (t) => {
    const server = await restartable(t);
    const grill = await browser.page(t, await server.round(questions('a')));
    const brief = await browser.page(t, await server.brief({}));
    const SAVED = ':is(#q-1-a, .item) .saved';
    const open = [[grill, NOTES], [brief, '[id="a/gate/notes"]']] as const;
    for (const [page, notes] of open) {
      await page.eval(() => { (window as any).__old = true; });
      await page.click(notes);
      await page.type('half');
    }
    await server.stop();
    for (const [page] of open) {
      await until(() => page.texts('.conn-banner'), ['Reconnecting to server…']);
      await page.type(' typed');
      await page.eval(() => (document.activeElement as HTMLTextAreaElement).setSelectionRange(2, 2));
      await until(() => page.texts(SAVED), ['Not saved yet: no connection. Trying again…']);
    }
    server.start();
    for (const [page, notes] of open) {
      await until(() => page.texts('.conn-banner'), []);
      await until(() => page.texts(SAVED), ['Saved']);
      assert.deepEqual([await page.value(notes), await page.eval(caret)], ['half typed', 2]);
    }
    assert.equal(server.note(), 'half typed');
    await server.round(questions('b'));
    await server.brief({ headline: 'After the restart.' });
    await grill.until(() => document.querySelector('#q-1-b') !== null, true);
    await until(() => brief.texts('.headline'), ['After the restart.']);
    for (const [page] of open) {
      assert.deepEqual([await page.eval(() => (window as any).__old), await page.eval(caret)], [true, 2]);
    }
  });

  test('a Brief that says that the key cannot be read lists the tickets once a new server can read it', async (t) => {
    const folder = mkdtempSync(join(tmpdir(), 'shell-linear-'));
    t.after(() => rmSync(folder, { recursive: true, force: true }));
    const linear = await fakeLinear(t, folder);
    const server = await restartable(t, linear.env);
    const url = await server.brief({});
    const root = new URL('../..', url).href;
    await turnOn(root, SHOP);
    linear.setKey(null);
    await fetch(`${root}api/linear/check`, { method: 'POST' });
    const page = await browser.page(t, url);
    await page.click('#open-tickets');
    await until(() => page.texts('.tickets .about p'), ['The server cannot read the key.']);
    await page.eval(() => { (window as any).__old = true; });
    await server.stop();
    linear.setKey('lin_api_FAKE');
    const [asked, keys] = [linear.asked.length, linear.keyCalls().length];
    server.start();
    await until(() => page.texts('.tickets > summary'), ['Your tickets (3)']);
    assert.equal(await page.eval(() => (window as any).__old), true, 'without a reload');
    assert.deepEqual([linear.asked.length - asked, linear.keyCalls().length - keys], [1, 1]);
  });

  test('a Brief that waits for a key asks once for each view, and nothing goes to Linear', async (t) => {
    const folder = mkdtempSync(join(tmpdir(), 'shell-linear-'));
    t.after(() => rmSync(folder, { recursive: true, force: true }));
    const linear = await fakeLinear(t, folder);
    const pages = await startPages(t, linear.env);
    const push = (headline: string) => pages.brief('waiting-desk', workstream('a', { headline }));
    const url = await push('View 0');
    const root = new URL('../..', url).href;
    await turnOn(root, SHOP);
    linear.setKey(null);
    await fetch(`${root}api/linear/check`, { method: 'POST' });
    const page = await browser.page(t, url);
    await page.click('#open-tickets');
    await until(() => page.texts('.tickets .about p'), ['The server cannot read the key.']);
    const count = (path: string) => page.eval((end) => performance.getEntriesByType('resource').filter(({ name }) => name.includes(end)).length, path);
    const [asked, keys, tickets, views] = [linear.asked.length, linear.keyCalls().length, await count('api/tickets'), await count('api/view')];
    for (const n of [1, 2, 3]) {
      await push(`View ${n}`);
      await until(() => page.texts('.headline'), [`View ${n}`]);
    }
    await until(async () => await count('api/tickets') > tickets, true);
    assert.ok(await count('api/tickets') - tickets <= await count('api/view') - views);
    assert.deepEqual([linear.asked.length, linear.keyCalls().length], [asked, keys]);
  });

  test('a Grill with text that is not saved offers the update of a new server, and one without reloads', async (t) => {
    const server = await restartable(t);
    const url = await server.round(questions('a'));
    const [clean, dirty] = await Promise.all([browser.page(t, url), browser.page(t, url)]);
    for (const page of [clean, dirty]) await page.eval(() => { (window as any).__old = true; });
    const offline = dirty.fault('api/draft', 'lost-request', Infinity);
    await dirty.click(NOTES);
    await dirty.type('kept');
    await offline.hit();
    await server.stop();
    server.changeAssets();
    server.start();
    await clean.until(() => !('__old' in window) && document.querySelector('#q-1-a') !== null, true);
    await until(() => dirty.texts('.update-banner span'), ['Update available']);
    assert.deepEqual([await dirty.eval(() => (window as any).__old), await dirty.value(NOTES)], [true, 'kept']);
    offline.end();
    await until(() => clean.value(NOTES), 'kept');
  });

  test('a change to page files leaves a tab that plays a sound until he asks', async (t) => {
    const server = await restartable(t);
    const folder = mkdtempSync(join(tmpdir(), 'browser-media-'));
    t.after(() => rmSync(folder, { recursive: true, force: true }));
    const audio = join(folder, 'mix.wav');
    writeFileSync(audio, wav(30));
    const url = await server.round({ questions: [{ ...questions('a').questions[0], context: [{ audio, label: 'The mix' }] }] });
    const [idle, playing] = await Promise.all([browser.page(t, url), browser.page(t, url)]);
    for (const page of [idle, playing]) await page.eval(() => { (window as any).__old = true; });
    await playing.click('h1');
    await playing.eval(() => document.querySelector('audio')!.play());
    server.changeAssets();
    await server.look();
    await idle.until(() => !('__old' in window) && document.querySelector('#q-1-a') !== null, true);
    await until(() => playing.texts('.update-banner span'), ['Update available']);
    assert.deepEqual(await playing.eval(() => [(window as any).__old, document.querySelector('audio')!.paused]), [true, false]);
  });

  test('a change to page files alone reloads an idle tab, and leaves one with a caret, unsaved text or an upload until he asks', async (t) => {
    const server = await restartable(t);
    const url = await server.round(questions('a', 'b', 'c'));
    const [idle, caretIn, unsaved, uploading] = await Promise.all([1, 2, 3, 4].map(() => browser.page(t, url)));
    const busy = [caretIn, unsaved, uploading];
    for (const page of [idle, ...busy]) await page.eval(() => { (window as any).__old = true; });
    await caretIn.click(NOTES);
    await caretIn.type('saved');
    await until(() => caretIn.texts('#q-1-a .saved'), ['Saved']);
    const failing = unsaved.fault('api/draft', 'lost-request', Infinity);
    await unsaved.click('#q-1-b-notes');
    await unsaved.type('kept');
    await failing.hit();
    await unsaved.eval(() => (document.activeElement as HTMLElement).blur());
    const upload = uploading.fault('api/attach', 'hold');
    await pasteFile(uploading, '#q-1-c-notes');
    await upload.hit();

    server.changeAssets();
    await server.look();
    await idle.until(() => !('__old' in window) && document.querySelector('#q-1-a') !== null, true);
    for (const page of busy) {
      await until(() => page.texts('.update-banner span'), ['Update available']);
      assert.equal(await page.eval(() => (window as any).__old), true);
    }
    await caretIn.type(' and more');
    assert.equal(await caretIn.value(NOTES), 'saved and more');
    assert.equal(await unsaved.value('#q-1-b-notes'), 'kept');
    upload.end();
    await until(() => uploading.texts('#q-1-c .saved'), ['Saved']);
    assert.equal(await uploading.value('#q-1-c-notes'), '[Image #1] ');
    await until(() => caretIn.texts('#q-1-a .saved'), ['Saved']);
    await caretIn.click('.update-banner button', 'Reload');
    await caretIn.until(() => !('__old' in window) && document.querySelector('#q-1-a') !== null, true);
    failing.end();
  });

  test('a change that needs a new server too reaches no tab before that server runs', async (t) => {
    const server = await restartable(t);
    const page = await browser.page(t, await server.round(questions('a')));
    await page.eval(() => { (window as any).__old = true; });
    const before = await server.look();
    server.changeCode();
    server.changeAssets();
    assert.equal(await server.look(), before);
    assert.equal(await page.eval(() => (window as any).__old), true);
    await server.stop();
    server.start();
    await page.until(() => !('__old' in window) && document.querySelector('#q-1-a') !== null, true);
  });

  test('a change to page files does not reload a Brief with unsaved text or a Grill whose Submit is on its way', async (t) => {
    const server = await restartable(t);
    const brief = await browser.page(t, await server.brief({}));
    const grill = await browser.page(t, await server.round(questions('a')));
    const save = brief.fault('api/draft', 'hold');
    await brief.click('[id="a/gate/notes"]');
    await brief.type('kept');
    await save.hit();
    await brief.eval(() => (document.activeElement as HTMLElement).blur());
    await grill.click('#q-1-a input');
    await until(() => grill.texts('#q-1-a .saved'), ['Saved']);
    const submit = grill.fault('api/submit', 'hold');
    await grill.click('.actions .primary');
    await submit.hit();

    server.changeAssets();
    await server.look();
    for (const page of [brief, grill]) await until(() => page.texts('.update-banner span'), ['Update available']);
    assert.equal(await brief.value('[id="a/gate/notes"]'), 'kept');
    submit.end();
    await grill.until(() => document.querySelector('.actions .primary') === null, true);
    assert.deepEqual(await grill.texts('.update-banner span'), ['Update available']);
    save.end();
    await until(() => brief.texts('.item .saved'), ['Saved']);
  });

  test('a tab in which a file did not upload does not reload by itself, and its Submit still tells of the file', async (t) => {
    const server = await restartable(t);
    const url = await server.brief({});
    const [brief, message, blank] = await Promise.all([1, 2, 3].map(() => browser.page(t, url)));
    const grill = await browser.page(t, await server.round(questions('a')));
    const FAILED = ['Upload failed (shot.png): refused'];
    for (const [page, pick, field, line] of [
      [grill, '#q-1-a input', NOTES, '#q-1-a .saved'],
      [brief, '[id="a/gate/Yes"]', '[id="a/gate/notes"]', '.item .saved'],
      [message, '[id="a/steer/open"]', '[id="a/steer"]', '.composer .problem'],
    ] as const) {
      await page.click(pick);
      page.fault('api/attach', 502);
      await pasteFile(page, field);
      await until(() => page.texts(line), FAILED);
      await page.eval(() => (document.activeElement as HTMLElement).blur());
    }
    await blank.eval(() => { (window as any).__old = true; });
    await blank.click('[id="a/steer/open"]');
    await blank.click('.composer button', 'Send');
    await until(() => blank.texts('.composer .problem'), ['Write a message first.']);

    server.changeAssets();
    await server.look();
    await blank.until(() => !('__old' in window) && document.querySelector('.item') !== null, true);
    for (const page of [grill, brief, message]) await until(() => page.texts('.update-banner span'), ['Update available']);
    assert.deepEqual(await message.texts('.composer .problem'), FAILED);
    for (const [page, submit, bar] of [[grill, '.actions .primary', '.actions [role=status]'], [brief, '#send .primary', '#send .count']] as const) {
      await page.click(submit);
      await until(() => page.texts(bar), ['Not submitted: shot.png did not upload']);
    }
  });

  test('a Brief whose file is still uploading, or did not upload to the overall note, does not reload by itself', async (t) => {
    const server = await restartable(t);
    const url = await server.brief({});
    const [uploading, overall] = await Promise.all([1, 2].map(() => browser.page(t, url)));
    for (const page of [uploading, overall]) {
      await page.click('[id="a/gate/Yes"]');
      await until(() => page.texts('.item .saved'), ['Saved']);
    }
    const upload = uploading.fault('api/attach', 'hold');
    await pasteFile(uploading, '[id="a/gate/notes"]');
    await upload.hit();
    overall.fault('api/attach', 502);
    await pasteFile(overall, '#overall-notes');
    await overall.until(() => document.querySelector('#overall')!.textContent!.includes('Upload failed (shot.png): refused'), true);
    for (const page of [uploading, overall]) await page.eval(() => (document.activeElement as HTMLElement).blur());

    server.changeAssets();
    await server.look();
    for (const page of [uploading, overall]) await until(() => page.texts('.update-banner span'), ['Update available']);
    upload.end();
    await uploading.until(() => (document.getElementById('a/gate/notes') as HTMLTextAreaElement).value.includes('#1'), true);
  });

  test('a tab that says why it did not submit does not reload by itself', async (t) => {
    const server = await restartable(t);
    const brief = await browser.page(t, await server.brief({}));
    const grill = await browser.page(t, await server.round(questions('a')));
    for (const [page, pick, field, line, submit, bar] of [
      [grill, '#q-1-a input', NOTES, '#q-1-a .saved', '.actions .primary', '.actions [role=status]'],
      [brief, '[id="a/gate/Yes"]', '[id="a/gate/notes"]', '.item .saved', '#send .primary', '#send .count'],
    ] as const) {
      await page.click(pick);
      page.fault('api/attach', 502);
      await pasteFile(page, field);
      await until(() => page.texts(line), ['Upload failed (shot.png): refused']);
      await page.click(submit);
      await until(() => page.texts(bar), ['Not submitted: shot.png did not upload']);
      await page.eval(() => (document.activeElement as HTMLElement).blur());
    }
    server.changeAssets();
    await server.look();
    for (const [page, bar] of [[grill, '.actions [role=status]'], [brief, '#send .count']] as const) {
      await until(() => page.texts('.update-banner span'), ['Update available']);
      assert.deepEqual(await page.texts(bar), ['Not submitted: shot.png did not upload']);
    }
  });

  test('a message still tells of a file that did not upload when another one did', async (t) => {
    const server = await restartable(t);
    const page = await browser.page(t, await server.brief({}));
    await page.click('[id="a/steer/open"]');
    const second = page.fault('api/attach', 'hold');
    await pasteFile(page, '[id="a/steer"]');
    await second.hit();
    page.fault('api/attach', 502);
    await pasteFile(page, '[id="a/steer"]');
    await until(() => page.texts('.composer .problem'), ['Upload failed (shot.png): refused']);
    second.end();
    await page.until(() => (document.getElementById('a/steer') as HTMLTextAreaElement).value.includes('#1'), true);
    assert.deepEqual(await page.texts('.composer .problem'), ['Upload failed (shot.png): refused']);
  });

  test('a file that did not upload to a message holds no tab once its workstream is gone', async (t) => {
    const server = await restartable(t);
    const page = await browser.page(t, `${await server.brief({}, workstream('b', decision))}#b`);
    await page.eval(() => { (window as any).__old = true; });
    await page.click('[id="b/steer/open"]');
    page.fault('api/attach', 502);
    await pasteFile(page, '[id="b/steer"]');
    await until(() => page.texts('.composer .problem'), ['Upload failed (shot.png): refused']);
    await server.brief({});
    await page.until(() => document.querySelector('[id="b/steer"]') === null, true);
    server.changeAssets();
    await server.look();
    await page.until(() => !('__old' in window) && document.querySelector('.item') !== null, true);
  });

  test('a tab whose file picker is open does not reload by itself, and one whose picker was closed does', async (t) => {
    const server = await restartable(t);
    const url = await server.round(questions('a'));
    const [open, closed] = await Promise.all([1, 2].map(() => browser.page(t, url, {
      // The click on the file input arrives, and no picker of the system opens.
      before: () => addEventListener('click', (e) => { if ((e.target as Element).matches('input[type=file]')) e.preventDefault(); }),
    })));
    for (const page of [open, closed]) {
      await page.eval(() => { (window as any).__old = true; });
      await page.click('#q-1-a button', 'Attach');
    }
    await closed.eval(() => { document.querySelector('#q-1-a input[type=file]')!.dispatchEvent(new Event('cancel', { bubbles: true })); });
    server.changeAssets();
    await server.look();
    await closed.until(() => !('__old' in window) && document.querySelector('#q-1-a') !== null, true);
    await until(() => open.texts('.update-banner span'), ['Update available']);
  });

  test('a tab that reloads by itself, and one that the reader reloads, return him to his place', async (t) => {
    const server = await restartable(t);
    const many = questions(...'abcdefghijkl');
    const grill = await browser.page(t, await server.round(many));
    const brief = await browser.page(t, await server.brief(many));
    for (const page of [grill, brief]) {
      await page.eval(() => { (window as any).__old = true; scrollTo(0, 1500); });
      await page.until(() => scrollY, 1500);
    }
    server.changeAssets();
    await server.look();
    for (const page of [grill, brief]) {
      await page.until(() => ['__old' in window, scrollY], [false, 1500]);
      await page.eval(() => scrollTo(0, 900));
      await page.reload();
      await page.until(() => scrollY, 900);
    }
  });

  test('Back returns to the item where the user was, also when the page above it has changed, and a link does not', async (t) => {
    const pages = await startPages(t);
    const many = questions(...'abcdefghijkl');
    const push = (headline: string) => pages.brief('return', workstream('a', { ...many, headline }), workstream('b', many));
    const brief = await browser.page(t, `${await push('Short.')}#a`, { width: 390 });
    const one = new URL(await pages.round('one', many)).hash;
    const grill = await browser.page(t, await pages.round('one-more', many), { width: 390 });
    const first = await grill.eval(() => location.hash);
    const names: Record<string, string> = { '#a': 'a', '#b': 'b', [one]: 'one', [first]: 'one-more' };
    const topOf = (id: string) => Math.round(document.getElementById(id)!.getBoundingClientRect().top);
    for (const [page, card, from, to, other] of [
      [brief, 'a/h/summary', '#a', '#b', 'b/h/summary'], [grill, 'q-1-h', first, one, 'q-1-h'],
    ] as const) {
      const isShown = (hash: string) => page.until((h, name) => location.hash === h &&
        document.querySelector('.workstream h2, .session-title')?.textContent === name && document.querySelector('.item, .question') !== null, true, hash, names[hash]);
      await isShown(from);
      await page.eval((id) => { document.getElementById(id)!.scrollIntoView({ block: 'center', behavior: 'instant' }); }, card);
      const place = await page.eval(topOf, card);
      await page.eval((hash) => { const a = document.createElement('a'); a.href = hash; document.body.append(a); a.click(); a.remove(); }, to);
      await isShown(to);
      assert.notEqual(await page.eval(topOf, other), place);
      if (page === brief) {
        await push('Long. '.repeat(100));
        await sleep(300);
      }
      await page.eval(() => history.back());
      await isShown(from);
      await page.until(topOf, place, card);
      await sleep(300);
      assert.equal(await page.eval(topOf, card), place);
    }
  });

  test('Back opens a workstream at its start when the item where the user was is gone', async (t) => {
    const pages = await startPages(t);
    const b = workstream('b', questions(...'abcdefghijkl'));
    const push = (ids: string) => pages.brief('gone', workstream('a', questions(...ids)), b);
    const page = await browser.page(t, `${await push('abcdefghijkl')}#a`, { width: 390 });
    const follow = async (hash: string) => {
      await page.eval((to) => { const a = document.createElement('a'); a.href = to; document.body.append(a); a.click(); a.remove(); }, hash);
      await page.until((id) => document.getElementById(`${id}/a/summary`) !== null, true, hash.slice(1));
      await sleep(600);
    };
    await follow('#b');
    await follow('#a');
    const start = await page.eval(() => scrollY);
    await page.eval(() => document.getElementById('a/h/summary')!.scrollIntoView({ block: 'center', behavior: 'instant' }));
    assert.ok(await page.eval(() => scrollY) > start + 1000);
    await follow('#b');
    await push('abcdefgijkl');
    await until(() => page.texts('.tally .waiting'), ['23 waiting on you']);
    await page.eval(() => history.back());
    await page.until(() => document.getElementById('a/a/summary') !== null, true);
    await sleep(600);
    assert.equal(await page.eval(() => document.getElementById('a/h/summary')), null);
    assert.equal(await page.eval(() => scrollY), start);
  });

  test('a tab that reloads by itself opens at the top when its workstream is gone', async (t) => {
    const server = await restartable(t);
    const many = questions(...'abcdefghijkl');
    const page = await browser.page(t, `${await server.brief(many, workstream('b', many))}#b`);
    await page.until(() => document.querySelector('.workstream:not([hidden]) [id="b/heading"]') !== null, true);
    await page.eval(() => { (window as any).__old = true; scrollTo(0, 1500); });
    await page.until(() => scrollY, 1500);
    const view = page.fault('api/view', 'hold');
    server.changeAssets();
    await server.look();
    await view.hit();
    await server.brief(many);
    view.end();
    await page.until(() => !('__old' in window) && document.querySelector('.workstream:not([hidden]) [id="a/heading"]') !== null, true);
    assert.deepEqual(await page.eval(() => [location.hash, scrollY]), ['#a', 0]);
  });

  test('tabs that offer an update leave the reload to the user, also after he left the field', async (t) => {
    const server = await restartable(t);
    const url = await server.round(questions('a'));
    // Without Web Locks the leading tab tells the version of its page files again every 2 seconds.
    const before = () => {
      Object.defineProperty(navigator, 'locks', { value: undefined });
      const heard: { type: string; from: string }[] = (window as any).__heard = [];
      const path = location.pathname.split('/').slice(0, 2).join('/');
      (window as any).__channel = new BroadcastChannel(`agent-pages-sse:${path}/stream`);
      (window as any).__channel.addEventListener('message', ({ data }: MessageEvent) => heard.push(data));
    };
    const first = await browser.page(t, url, { before });
    const second = await browser.page(t, url, { before, context: first, waitForEventSource: false });
    for (const page of [first, second]) await page.click(NOTES);
    server.changeAssets();
    await server.look();
    for (const page of [first, second]) {
      await until(() => page.texts('.update-banner span'), ['Update available']);
      await page.eval(() => {
        (window as any).__old = true;
        (window as any).__heard.length = 0;
        (document.activeElement as HTMLElement).blur();
      });
    }
    server.changeAssets();
    await server.look();
    for (const page of [first, second]) {
      await page.until(() => {
        const heard: { type: string }[] = (window as any).__heard;
        const told = heard.findIndex(({ type }) => type === 'hello');
        return told >= 0 && heard.slice(told).filter(({ type }) => type === 'ping').length >= 2;
      }, true);
      assert.equal(await page.eval(() => (window as any).__old), true);
      // Without Web Locks both tabs can lead for a moment, until a ping settles it.
      assert.equal(await page.eval(() => new Set((window as any).__heard.slice(-2).map(({ from }: { from: string }) => from)).size), 1);
    }
  });

  /** Keeps the time of each event stream that the page opens. Runs in the page. */
  const countStreams = () => {
    (window as any).__streams = [];
    window.EventSource = class extends EventSource {
      constructor(url: string | URL) {
        super(url);
        (window as any).__streams.push(Date.now());
        (window as any).__lastStream = this;
      }
    };
  };
  /** Waits until stream `n` is the last one and the proxy has refused it. Before that, the end of the proxy would let it through. */
  const refused = (page: Page, n: number) => page.until((count) => {
    const { __streams, __lastStream } = window as any;
    return __streams?.length === count && __lastStream.readyState === EventSource.CLOSED;
  }, true, n);
  const gaps = (page: Page) => page.eval(() =>
    (window as any).__streams.slice(1).map((at: number, i: number) => at - (window as any).__streams[i]));

  test('tabs behind a proxy that answers for a server that is away connect again without a reload', async (t) => {
    const server = await restartable(t);
    const brief = await browser.page(t, await server.brief({}), { before: countStreams });
    const grill = await browser.page(t, await server.round(questions('a')), { context: brief, waitForEventSource: false });
    // A browser asks again by itself after a lost connection, and never after an answer such as this one.
    const proxy = brief.fault('stream', 502, 2);
    await server.stop();
    await proxy.hit();
    for (const page of [brief, grill]) await until(() => page.texts('.conn-banner'), ['Reconnecting to server…']);
    server.start();
    for (const page of [brief, grill]) await until(() => page.texts('.conn-banner'), []);
    await server.brief({ headline: 'After the outage.' });
    await server.round(questions('b'));
    await until(() => brief.texts('.headline'), ['After the outage.']);
    await grill.until(() => document.querySelector('#q-1-b') !== null, true);
    assert.equal((await gaps(brief)).length, 2);
  });

  test('a tab asks a server that stays away less and less often, and at once when the user comes back', async (t) => {
    const pages = await startPages(t);
    const page = await browser.page(t, await pages.brief('away', workstream('a', decision)), { before: countStreams });
    const proxy = page.fault('stream', 502, Infinity);
    await page.eval(() => { (window as any).__old = true; location.reload(); });
    await page.until(() => '__old' in window, false);
    await refused(page, 3);
    const [first, second] = await gaps(page);
    assert.ok(first >= 900 && second >= 1_900, `${first} ms, then ${second} ms`);
    proxy.end();
    await page.eval(() => { document.dispatchEvent(new Event('visibilitychange')); });
    await until(() => page.texts('.conn-banner'), []);
    const third = (await gaps(page))[2];
    assert.ok(third < 3_000, `${third} ms, where the next try was due after 4 seconds`);
  });

  test('a tab that follows another one gets the connection back at once when the user comes to it, and the next outage starts with a short wait', async (t) => {
    const server = await restartable(t);
    const leader = await browser.page(t, await server.brief({}), { before: countStreams });
    const follower = await browser.page(t, await server.round(questions('a')), { context: leader, waitForEventSource: false });
    const streams = () => leader.eval(() => (window as any).__streams.length);
    async function outage() {
      const proxy = leader.fault('stream', 502, Infinity);
      await server.stop();
      await proxy.hit();
      const refusedAt = Date.now();
      server.start();
      return { proxy, refusedAt };
    }
    const first = await outage();
    await refused(leader, 3);
    first.proxy.end();
    await follower.eval(() => { document.dispatchEvent(new Event('visibilitychange')); });
    for (const page of [leader, follower]) await until(() => page.texts('.conn-banner'), []);
    const third = (await gaps(leader))[2];
    assert.ok(third < 3_000, `${third} ms, where the next try was due after 4 seconds`);

    const { proxy, refusedAt } = await outage();
    await until(streams, 5);
    const wait = await leader.eval(() => (window as any).__streams[4]) - refusedAt;
    assert.ok(wait < 3_000, `${wait} ms, where the first wait is 1 second`);
    proxy.end();
  });

  test('a round that repeats the title of its grill shows only what is new, also when it is over', async (t) => {
    const pages = await startPages(t);
    const topic = 'Points: how customers earn them';
    for (const [i, [title, shown]] of [
      [topic, 'Round 1'],
      [`${topic} — [SHOP-131](https://tickets.example/SHOP-131)`, 'SHOP-131'],
      [`points:  how customers earn them: gift cards`, 'gift cards'],
      [`Second look — ${topic}`, 'Second look'],
      [`${topic} again`, `${topic} again`],
      ['Gift cards', 'Gift cards'],
    ].entries()) {
      const name = `repeat-${i}`;
      const page = await browser.page(t, await pages.round(name, { ...questions('a'), title }, undefined, { topic }), { width: 390 });
      assert.deepEqual(await page.texts('.session-title'), [topic]);
      assert.deepEqual(await page.texts('.round h2'), [shown]);
      if (i > 1) continue;
      if (i === 1) assert.equal(await page.eval(() => document.querySelector('.round h2 a')!.getAttribute('href')), 'https://tickets.example/SHOP-131');
      await pages.close(name);
      await until(() => page.texts('.round .fold'), [shown]);
    }
  });

  test('the ways from a grill to its brief and its session share one row on a phone', async (t) => {
    const pages = await startPages(t);
    const bin = join(pages.userHome, 'herdr-app');
    writeFileSync(bin, '#!/bin/sh\n', { mode: 0o755 });
    const agentPane = { host: 'herdr', id: 't42', label: 'Herdr t42', bin, raise: ['-b', 'dev.herdr.app'] };
    await pages.brief('desk', workstream('checkout', {
      ...decision, name: 'The checkout for guests and all that comes after it', sessions: [{ terminal: 't42', name: 'Build', agent: 'claude' }],
    }));
    pages.herdr.snapshot(terminal('t42', tmpdir(), null));
    const url = await pages.round('ways', questions('a'), undefined, { agentPane });
    for (const [width, font] of PHONES) {
      const page = await browser.page(t, url, { width, touch: true });
      await page.eval((font) => document.documentElement.style.setProperty('--sans', font), font);
      await until(() => page.texts('.session-bar .address'), ['Copy t42']);
      const seen = () => page.eval(() => {
        const [bar, link, address, go] = ['.session-bar', '.session-bar a', '.session-bar .address', '.session-bar .go'].map((s) => document.querySelector(s)!.getBoundingClientRect());
        return {
          isOneRow: [address, go].every(({ top, bottom }) => link.top < bottom && top < link.bottom) && bar.height < 60,
          isInBar: go.right <= innerWidth, isFree: link.left < address.left && address.right < go.left, isHigh: address.height >= 44,
          isLinkSeen: [-21, 0, 21].every((y) => document.elementFromPoint(link.left + 30, (link.top + link.bottom) / 2 + y)?.matches('.session-bar a')),
        };
      });
      await until(seen, { isOneRow: true, isInBar: true, isFree: true, isHigh: true, isLinkSeen: true });
      assert.deepEqual(await page.texts('.session-bar .go'), ['Go to session']);
    }
  });

  test('the button for the address of a session comes to a grill and goes again, and moves nothing', async (t) => {
    const pages = await startPages(t);
    const agentPane = (id: string) => ({ host: 'herdr', id, label: `Herdr ${id}`, bin: '/x/herdr-app', raise: ['-b', 'x'] });
    await pages.brief('desk', workstream('checkout', { ...decision, sessions: [{ terminal: 't43', name: 'Build', agent: 'claude' }] }));
    const grills = [['alone', 't42', 'Agent pane: Herdr t42 Go to session'], ['listed', 't43', 'Go to session']] as const;
    const urls = await Promise.all(grills.map(([name, id]) => pages.round(name, questions('a'), undefined, { agentPane: agentPane(id) })));
    const shown = await Promise.all(grills.flatMap(([name, id, text], i) => PHONES.map(async ([width, font]) => {
      const page = await browser.page(t, urls[i], { width, touch: true });
      await page.eval((font) => document.documentElement.style.setProperty('--sans', font), font);
      await until(() => page.texts('.session-bar .pane'), [text]);
      const boxes = () => page.eval(() => ['.session-bar', '.session-bar .related', '.session-bar a', '.session-bar .go', '.session-title'].map((s) => {
        const box = document.querySelector(s)?.getBoundingClientRect();
        return box && [s.endsWith('.go') ? box.right : box.x, box.y, box.height].map(Math.round);
      }));
      return { page, id, boxes, before: await boxes(), what: `${name} at ${width} px in ${font || 'the usual font'}` };
    })));
    pages.herdr.snapshot(terminal('t42', tmpdir(), null), terminal('t43', tmpdir(), null));
    for (const { page, id, boxes, before, what } of shown) {
      await until(() => page.texts('.address'), [`Copy ${id}`]);
      assert.deepEqual(await boxes(), before, what);
    }
    for (const id of ['t42', 't43']) pages.herdr.event('finished', id);
    for (const { page, boxes, before, what } of shown) {
      await until(() => page.texts('.address'), []);
      assert.deepEqual(await boxes(), before, what);
    }
  });

  test('"Go to session" on a grill focuses the agent pane, and says when the pane is gone', async (t) => {
    const pages = await startPages(t);
    const calls = join(pages.userHome, 'calls.log');
    const bin = join(pages.userHome, 'herdr-app');
    writeFileSync(bin, `#!/bin/sh\necho "$*" >> "${calls}"\n`, { mode: 0o755 });
    const agentPane = { host: 'herdr', id: 't42', label: 'Herdr t42', bin, raise: ['-b', 'dev.herdr.app'] };
    const page = await browser.page(t, await pages.round('go-grill', questions('a'), undefined, { agentPane }));
    const GO = '.session-bar .go';
    await page.click(GO);
    await until(() => (existsSync(calls) ? readFileSync(calls, 'utf8').trim() : ''), 'do agent.focus --terminal t42');
    writeFileSync(bin, '#!/bin/sh\nexit 1\n');
    await page.click(GO);
    await until(() => page.texts(GO), ['That pane is gone']);
  });

  test('a grill notifies of new questions only when the user does not look at it, and a click opens that grill', async (t) => {
    const pages = await startPages(t);
    const url = await pages.round('shown', questions('a'));
    await pages.round('elsewhere', questions('z'));
    const page = await browser.page(t, url, {
      before: () => {
        const sent: unknown[] = [];
        (window as any).__sent = sent;
        (window as any).Notification = class {
          static permission = 'granted';
          title: string;
          constructor(title: string) { this.title = title; sent.push(this); }
          close() {}
        };
      },
    });
    const sent = () => page.eval(() => (window as any).__sent.map((n: { title: string }) => n.title));
    await pages.round('shown', questions('b'));
    await page.until(() => document.querySelector('#q-1-b') !== null, true);
    await pages.round('elsewhere', questions('y'));
    await until(sent, ['elsewhere: your turn']);
    await page.eval(() => (window as any).__sent[0].onclick());
    await page.until(() => document.querySelector('#q-1-y') !== null, true);

    await page.eval(() => localStorage.setItem('notifications', 'off'));
    await pages.round('shown', questions('c'));
    await until(() => page.texts('#sessions li:first-child .waiting'), ['3 to answer']);
    await sleep(1_500);
    assert.deepEqual(await sent(), ['elsewhere: your turn']);
  });
});
