import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Browser } from 'playwright';
import { fakeLinear, issue, SHOP, turnOn } from './fake-linear.mts';
import { MP4, wav } from './media-files.mts';
import {
  action, caret, decision, focused, linkOnOtherSite, NOTES, picksOfAll, questions, spots, startPages, terminal, threeKinds, until, workstream,
} from './page-harness.mts';
import { learnsAndSendsNothing, opensAndRuns } from './shown-files.mts';
import { button, fault, openPage, skip, startWebKit, texts } from './webkit-harness.mts';

let browser: Browser;

/** What the server holds for one item of the brief at `url`. */
const draft = async (url: string, key: string) => (await (await fetch(`${url}api/view`)).json()).drafts[key];

describe('the pages in WebKit', { concurrency: 3, skip }, () => {
  before(async () => { browser = await startWebKit(); });
  after(() => browser?.close());

  test('an old link on another website leads to the page at the bare address', async (t) => {
    const pages = await startPages(t);
    const url = await pages.brief('home', workstream('api', decision));
    const page = await browser.newPage();
    t.after(() => page.close());
    await page.goto(await linkOnOtherSite(t, new URL('../../../../', url).href));
    await page.click('a');
    await until(() => page.evaluate(() => [location.pathname, document.querySelector('h1')?.textContent]).catch(() => null), ['/', 'Open briefs and grills']);
  });

  test('text typed on a phone after a save whose reply was lost is no conflict, however often the user pauses', async (t) => {
    const pages = await startPages(t);
    const url = await pages.round('lost', questions('a'));
    const [mine, other] = await Promise.all([openPage(t, browser, url, 'phone'), openPage(t, browser, url, 'desktop')]);
    const lost = await fault(mine, 'api/draft', 'lost-reply');
    await mine.tap(NOTES);
    await mine.keyboard.type('0');
    await lost.hit();
    await until(() => other.inputValue(NOTES), '0');
    for (const pause of [1, 2, 3, 4, 5]) {
      const offline = await fault(mine, 'api/draft', 'lost-request');
      await mine.keyboard.type(String(pause));
      await offline.hit();
    }
    await mine.keyboard.type('6');
    await until(() => pages.draft('lost', 'a').notes, '0123456');
    await until(() => other.inputValue(NOTES), '0123456');
    await until(() => texts(mine, '#q-1-a .saved'), ['Saved']);
    assert.deepEqual(await texts(mine, '.conflict .newer'), []);
    assert.equal(await mine.evaluate(caret), 7);
  });

  test('Submit on a phone refuses to send a message that another device changed since', async (t) => {
    const pages = await startPages(t);
    const url = await pages.brief('stale', workstream('api', action('One')));
    const mine = await openPage(t, browser, url, 'phone');
    await mine.tap('[id="api/send/Done"]');
    await button(mine, 'Edit').tap();
    await mine.keyboard.type(' mine');
    await button(mine, 'Finish editing').tap();
    await until(async () => (await draft(url, 'api/send'))?.edit?.text, 'One mine');
    const other = await openPage(t, browser, url, 'desktop');
    await until(() => texts(other, '.message .formatted'), ['One mine']);
    const behind = await fault(mine, 'api/view', 'hold', Infinity);
    await button(other, 'Edit').click();
    await other.keyboard.type(' and theirs');
    await button(other, 'Finish editing').click();
    await until(async () => (await draft(url, 'api/send')).edit.text, 'One mine and theirs');
    await behind.hit();
    assert.deepEqual(await texts(mine, '.message .formatted'), ['One mine']);
    await mine.locator('#send .primary').tap();
    await behind.end();
    await until(async () => (await texts(mine, '#send .count'))[0]?.startsWith('Not submitted: '), true);
    await until(() => texts(mine, '.message .formatted'), ['One mine and theirs']);
  });

  test('a hung upload can be cancelled on a phone, and the page says so', async (t) => {
    const pages = await startPages(t);
    const mine = await openPage(t, browser, await pages.brief('files', workstream('api', decision)), 'phone');
    await mine.locator('.option input').first().tap();
    const hung = await fault(mine, 'api/attach', 'hold');
    await mine.locator('.item input[type=file]').setInputFiles({ name: 'shot.png', mimeType: 'image/png', buffer: Buffer.from('bytes') });
    await hung.hit();
    await mine.locator('#send .primary').tap();
    await until(() => texts(mine, '#send .count'), ['Not submitted: shot.png is still uploading']);
    await button(mine, 'Cancel upload').tap();
    await until(() => texts(mine, '#send .count'), ['Not submitted: shot.png did not upload']);
    assert.deepEqual(await texts(mine, '.item .saved'), ['Upload failed (shot.png): you cancelled it']);
  });

  test('a push that arrives while the user types a note on a phone takes neither the focus, the caret nor the text', async (t) => {
    const pages = await startPages(t);
    const url = await pages.brief('typing', workstream('api', decision));
    const mine = await openPage(t, browser, url, 'phone');
    const note = '[id="api/gate/notes"]';
    await mine.tap(note);
    await mine.keyboard.type('[]');
    await mine.keyboard.press('ArrowLeft');
    let typed = '';
    const type = async () => {
      const letter = String.fromCharCode(97 + (typed.length % 26));
      await mine.keyboard.type(letter);
      typed += letter;
    };
    await type();
    const push = pages.brief('typing', workstream('api', { ...decision, headline: 'Pushed.' }));
    await until(async () => {
      await type();
      return texts(mine, '.headline');
    }, ['Pushed.']);
    await push;
    await type();
    assert.equal(await mine.inputValue(note), `[${typed}]`);
    assert.deepEqual([await mine.evaluate(focused), await mine.evaluate(caret)], ['api/gate/notes', typed.length + 1]);
    await until(async () => (await draft(url, 'api/gate'))?.notes, `[${typed}]`);
  });

  test('no pick on a brief and no first letter of a note moves anything on the screen of a phone, wherever it is scrolled', async (t) => {
    const pages = await startPages(t);
    for (const place of ['top', 'middle']) {
      const page = await openPage(t, browser, await pages.brief(place, workstream('w', threeKinds)), 'phone');
      if (place === 'middle') await page.evaluate(() => document.getElementById('w/b/summary')!.scrollIntoView({ block: 'center', behavior: 'instant' }));
      const before = await page.evaluate(spots);
      for (const [i, choice] of picksOfAll.entries()) {
        await page.evaluate((id) => document.getElementById(id)!.click(), `w/${choice}`);
        await until(async () => (await texts(page, '.item > .saved')).filter((text) => text === 'Saved').length, i + 1);
        assert.deepEqual(await page.evaluate(spots), before, `${choice}, ${place}`);
      }
    }
    const page = await openPage(t, browser, await pages.brief('letter', workstream('w', threeKinds)), 'phone');
    await page.evaluate(() => document.getElementById('w/b/notes')!.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await page.tap('[id="w/b/notes"]');
    const before = await page.evaluate(spots);
    await page.keyboard.type('x');
    await until(() => texts(page, '[data-state=ready] > .saved'), ['Saved']);
    assert.deepEqual(await page.evaluate(spots), before);
  });

  test('a diff on a phone says what was added and removed, fits, and is copied by hand as it was sent', async (t) => {
    const pages = await startPages(t);
    const long = `new(${'subscription'.repeat(9)});`;
    const context = [{ label: 'save()', diff: ` keep();\n-  old();\n+  ${long}` }];
    const asked = { questions: [{ ...decision.questions[0], context }] };
    const page = await openPage(t, browser, await pages.round('diff', asked), 'phone');
    const diff = page.locator('.diff');
    assert.match((await diff.ariaSnapshot()).replace(/\s+/g, ' '), /keep\(\);.*removed old\(\);.*added new\(/);
    const [selected, isWide] = await diff.evaluate((e) => {
      getSelection()!.selectAllChildren(e);
      return [String(getSelection()), e.scrollWidth > e.clientWidth || document.documentElement.scrollWidth > innerWidth];
    });
    assert.equal(selected.trimEnd(), ` keep();\n-  old();\n+  ${long}`);
    assert.equal(isWide, false);
  });

  // Safari gives a tapped button no focus, so nothing but the tap itself can close the menu.
  test('the row in the menu on a phone closes the menu and shows the tickets', async (t) => {
    const folder = mkdtempSync(join(tmpdir(), 'webkit-linear-'));
    t.after(() => rmSync(folder, { recursive: true, force: true }));
    const linear = await fakeLinear(t, folder);
    linear.issues = Array.from({ length: 30 }, (_, i) => issue(`SHOP-${i + 1}`, `Pot ${i + 1}`));
    const pages = await startPages(t, linear.env);
    const url = await pages.brief('shop-desk', workstream('checkout', decision));
    await turnOn(new URL('../..', url).href, SHOP);
    const page = await openPage(t, browser, url, 'phone');
    await page.tap('#drawer-toggle');
    await until(() => texts(page, '#drawer .tickets-row'), ['Your tickets 30']);
    await page.tap('#drawer .tickets-row');
    assert.equal(await page.locator('#drawer').isVisible(), false);
    assert.deepEqual(await page.evaluate(() => {
      const heading = document.querySelector('.tickets[open] > summary')!;
      const gap = heading.getBoundingClientRect().top - document.querySelector('#drawer-toggle')!.getBoundingClientRect().bottom;
      return [document.activeElement === heading, gap >= 0 && gap <= 12 ? 'in view' : gap];
    }), [true, 'in view']);
    await page.tap('.tickets > summary');
    await until(() => texts(page, '.tickets'), []);
    await page.waitForFunction(() => document.activeElement?.id === 'open-tickets');
  });

  test('a tap on the address of a session copies it on a phone, and the button keeps its size', async (t) => {
    const pages = await startPages(t);
    pages.herdr.snapshot(terminal('t42', '/', null));
    const ws = workstream('a', { ...decision, sessions: [{ terminal: 't42', name: 'Build' }] });
    const page = await openPage(t, browser, await pages.brief('address', ws), 'phone');
    await page.tap('.reference summary');
    await until(() => texts(page, '.address'), ['Copy t42']);
    const box = () => page.evaluate(() => {
      const { width, height } = document.querySelector('.address')!.getBoundingClientRect();
      return [width, height];
    });
    const before = await box();
    assert.ok(before.every((side) => side >= 44), String(before));
    await page.evaluate(() => {
      document.execCommand = () => {
        document.title = document.querySelector<HTMLTextAreaElement>('body > textarea')!.value;
        return document.title === 't42';
      };
      Object.defineProperty(window, 'isSecureContext', { value: false });
    });
    await page.tap('.address');
    await until(() => texts(page, '.address'), ['Copied']);
    assert.equal(await page.title(), 't42');
    assert.deepEqual(await box(), before);
    await until(() => texts(page, '.address'), ['Copy t42']);
    await page.evaluate(() => { document.execCommand = () => false; });
    await page.tap('.address');
    await until(() => texts(page, '.address'), ['Failed: the browser did not allow the copy']);
    assert.deepEqual(await box(), before);
  });

  test('a tap on the star of a card on a phone moves it to the top of the list, which stays open, and the focus goes with a card', async (t) => {
    const pages = await startPages(t);
    const page = await openPage(t, browser, await pages.brief('stars', ...['a', 'b', 'c'].map((id) => workstream(id, decision))), 'phone');
    const cards = () => page.locator('#tabs a').evaluateAll((links) => links.map((link) => (link as HTMLElement).dataset.id));
    await page.tap('#drawer-toggle');
    await page.tap('[id="c/star"]');
    await until(cards, ['c', 'a', 'b']);
    assert.equal(await page.locator('[id="c/star"]').getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('#drawer').isVisible(), true);
    await page.focus('[id="b/star"]');
    await page.keyboard.press(' ');
    await until(cards, ['b', 'c', 'a']);
    await until(() => page.evaluate(focused), 'b/star');
    await page.reload();
    await until(cards, ['b', 'c', 'a']);
  });

  test('a tap on "Work in parallel" on a phone turns it on, and off again after a reload', async (t) => {
    const pages = await startPages(t);
    const page = await openPage(t, browser, await pages.brief('switch', workstream('a', decision)), 'phone');
    const isOn = () => page.locator('.parallel [role=switch][aria-disabled=false]').isChecked();
    assert.equal(await isOn(), false);
    await page.tap('.parallel label');
    await until(isOn, true);
    await page.reload();
    await until(isOn, true);
    await page.tap('.parallel label');
    await until(isOn, false);
    await page.reload();
    assert.equal(await isOn(), false);
  });

  test('a sound and a video play on a phone, also from a later place and through a push, and pause in a fold', async (t) => {
    const pages = await startPages(t);
    const folder = mkdtempSync(join(tmpdir(), 'webkit-media-'));
    t.after(() => rmSync(folder, { recursive: true, force: true }));
    const [audio, video] = [join(folder, 'mix.wav'), join(folder, 'motion.mp4')];
    writeFileSync(audio, wav(30));
    writeFileSync(video, MP4);
    const push = (headline: string, text: string) => pages.brief('media', workstream('api', {
      headline, actions: [{ id: 'hear', text, images: [{ audio, label: 'The mix' }, { video, label: 'The motion' }] }],
    }));
    const page = await openPage(t, browser, await push('One', 'Listen.'), 'phone');
    const state = (kind: string) => page.evaluate((kind) => {
      const { paused, currentTime, error, duration } = document.querySelector<HTMLMediaElement>(kind)!;
      return { paused, currentTime, error: error?.code, duration: Math.round(duration) };
    }, kind);
    let words = 0;
    for (const kind of ['audio', 'video']) {
      await until(async () => (await state(kind)).duration, 30);
      assert.deepEqual(await state(kind), { paused: true, currentTime: 0, error: undefined, duration: 30 });
      await page.tap('h1');
      await page.evaluate((kind) => document.querySelector<HTMLMediaElement>(kind)!.play(), kind);
      await until(async () => (await state(kind)).currentTime > 0.2, true);
      await page.evaluate((kind) => { document.querySelector<HTMLMediaElement>(kind)!.currentTime = 20; }, kind);
      await until(async () => (await state(kind)).currentTime > 20.2, true);
      words++;
      await push(`More ${words}`, `Listen, ${words}.`);
      await until(() => texts(page, '.headline'), [`More ${words}`]);
      const { currentTime } = await state(kind);
      assert.ok(currentTime > 20.2, `the ${kind} started over`);
      await until(async () => (await state(kind)).currentTime > currentTime + 0.2, true);
      assert.equal((await state(kind)).paused, false);
      await page.tap('.item > summary');
      await until(async () => (await state(kind)).paused, true);
      // WebKit goes back to the place of a jump when a pause follows it within about a second.
      const { currentTime: place } = await state(kind);
      assert.ok(place >= 20 && place < 29, `the ${kind} is at ${place} in the fold`);
      await page.tap('.item > summary');
    }
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  });

  test('a tap on a phone opens an HTML file of an agent in a tab of its own, and its script runs', (t) => opensAndRuns(t, browser));
  test('an HTML file of an agent learns no token, cannot answer or read a page, and its requests reach nothing', (t) => learnsAndSendsNothing(t, browser));

  test('Submit, Back and a reload keep the item of a brief where it is', async (t) => {
    const pages = await startPages(t);
    const many = questions(...'abcdefgh');
    const url = await pages.brief('place', workstream('a', many), workstream('b', many));
    const page = await openPage(t, browser, `${url}#a`, 'phone');
    const top = () => page.evaluate(() => Math.round(document.getElementById('a/d/summary')?.getBoundingClientRect().top ?? -1));
    await page.tap('[id="a/c/Yes"]');
    await page.evaluate(() => scrollBy({ top: document.getElementById('a/d/summary')!.getBoundingClientRect().top - innerHeight / 2 + 60, behavior: 'instant' }));
    const place = await top();
    // The page scrolls by whole pixels, and the item can stand between two.
    const isInPlace = async () => Math.abs(await top() - place) <= 1;
    // Playwright scrolls to a sticky button before it taps it.
    await page.evaluate(() => document.querySelector<HTMLElement>('#send .primary')!.click());
    await until(() => texts(page, '.item[data-state=sent] .state'), ['✓ Sent: Yes']);
    await until(isInPlace, true);
    await sleep(400);
    await page.evaluate(() => { location.hash = 'b'; });
    await until(() => texts(page, '.workstream h2'), ['b']);
    await page.evaluate(() => history.back());
    await until(isInPlace, true);
    await sleep(400);
    await page.reload();
    await until(isInPlace, true);
  });
});
