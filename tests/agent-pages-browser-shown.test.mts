import { after, before, describe, test } from 'node:test';
import type { Browser } from 'playwright';
import { chrome } from './page-harness.mts';
import { learnsAndSendsNothing, opensAndRuns } from './shown-files.mts';

let browser: Browser;

describe('an HTML file of an agent in Chrome', { concurrency: 2, skip: !chrome && !process.env.CI && 'no Chrome' }, () => {
  before(async () => {
    const { chromium } = await import('playwright');
    browser = await chromium.launch({ executablePath: chrome });
  });
  after(() => browser?.close());

  test('a tap on a phone opens it in a tab of its own, from a brief and from a grill, and its script runs', (t) => opensAndRuns(t, browser));
  test('it learns no token, cannot answer or read a page, and its requests reach nothing', (t) => learnsAndSendsNothing(t, browser));
});
