import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import type { TestContext } from 'node:test';
import type { Browser, Page, Route } from 'playwright';
import { assertOutcome, cleanUp, type Outcome, within } from './page-harness.mts';

const playwright = await import('playwright').catch((err) => {
  if (process.env.CI || err.code !== 'ERR_MODULE_NOT_FOUND') throw err;
});

/** Why the tests cannot run here, or false. In CI they always run, so a browser that is missing fails them. */
export const skip = !process.env.CI && !existsSync(playwright?.webkit.executablePath() ?? '')
  && 'no WebKit: run npm ci && npx playwright install webkit';

export const startWebKit = (): Promise<Browser> => playwright!.webkit.launch();

/** Opens a page in a context of its own, as an iPhone with touch or as a desktop, and closes it after the test. */
export async function openPage(t: TestContext, browser: Browser, url: string, device: 'phone' | 'desktop'): Promise<Page> {
  const context = await browser.newContext({
    ...playwright!.devices[device === 'phone' ? 'iPhone 15' : 'Desktop Safari'],
    reducedMotion: 'reduce',
  });
  const errors: string[] = [];
  cleanUp(t, async () => {
    await context.close();
    assert.deepEqual(errors, [], 'the page threw');
  });
  const page = await context.newPage();
  page.on('pageerror', (err) => errors.push(err.stack ?? err.message));
  const stream = page.waitForResponse((res) => res.request().resourceType() === 'eventsource');
  await Promise.all([stream, page.goto(url)]);
  await page.locator('main .round, main .workstream').first().waitFor();
  return page;
}

/** The text of each visible element that matches. */
export const texts = async (page: Page, selector: string) =>
  (await page.locator(selector).filter({ visible: true }).allInnerTexts()).map((text) => text.replace(/\s+/g, ' ').trim());

/** The first visible button with exactly this text. */
export const button = (page: Page, text: string) =>
  page.locator('button').filter({ hasText: new RegExp(`^\\s*${text}\\s*$`), visible: true }).first();

/** The `fault` of `page-harness.mts` for a page of Playwright. */
export async function fault(page: Page, path: string, outcome: Outcome, times = 1) {
  assertOutcome(outcome);
  const { promise, resolve } = Promise.withResolvers<void>();
  const held: Route[] = [];
  let ended = false;
  const matches = (url: URL) => url.href.slice(url.href.indexOf('/api/') + 1).startsWith(path);
  const handler = async (route: Route) => {
    if (ended) return route.continue();
    if (outcome === 'hold') held.push(route);
    else if (typeof outcome === 'number') await route.fulfill({ status: outcome, body: 'refused' });
    else {
      if (outcome === 'lost-reply') await route.fetch();
      await route.abort('connectionreset');
    }
    resolve();
  };
  await page.route(matches, handler, { times });
  return {
    hit: () => within(promise, `a request for ${path}`),
    async end() {
      ended = true;
      // Playwright counts a held request as handled once its route is gone, so it goes on first.
      await Promise.all(held.map((route) => route.continue()));
      await page.unroute(matches, handler);
    },
  };
}
