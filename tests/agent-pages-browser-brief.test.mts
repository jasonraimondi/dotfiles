import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test, type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  action, type Browser, caret, chrome, claude, decision, focused, label, measureColors, type Page, pasteFile, picksOfAll, question, questions, reply, settled,
  startBrowser, startPages, terminal, threeKinds, threeTenantBriefs, until, update, vetoBox, vetoes, workstream,
} from './page-harness.mts';
import { numbered } from '../agent-pages/ea/server.mts';
import { dirId } from '../agent-pages/store.mts';
import { fakeLinear, hang, issue, SHOP, status, turnOn, WAREHOUSE } from './fake-linear.mts';
import { MP4, wav } from './media-files.mts';
import { png } from './picture-files.mts';

let browser: Browser;

describe('what a brief shows in a browser', { concurrency: 4, skip: !chrome && !process.env.CI && 'no Chrome' }, () => {
  before(async () => { browser = await startBrowser(); });
  after(() => browser?.stop());

  test('Next goes through every open item, on to the next workstreams, and round again', async (t) => {
    const pages = await startPages(t);
    const url = await pages.brief('next', workstream('a', questions('p', 'q', 'r')), workstream('b'), workstream('c', threeKinds));
    // On the high screen the last items cannot come to the top.
    for (const [width, height] of [[390, 844], [1280, 1600]]) {
      const page = await browser.page(t, `${url}#a`, { width, height });
      await until(() => page.texts('.next-open'), ['Next ↓ 8 open']);
      await page.click('[id="a/q/summary"]');
      for (const key of ['a/p', 'a/q', 'a/r', 'c/send', 'c/a', 'c/b', 'c/c', 'c/risk', 'a/p']) {
        await page.click('.next-open');
        await page.until(focused, `${key}/summary`);
        assert.deepEqual(await page.eval((id) => {
          const summary = document.getElementById(id)!;
          const { left, top, bottom } = summary.getBoundingClientRect();
          const isOnTop = [top + 2, bottom - 2].every((y) => summary.contains(document.elementFromPoint(left + 20, y)));
          return [(summary.parentElement as HTMLDetailsElement).open, isOnTop];
        }, `${key}/summary`), [true, true], `${key} at ${width}px`);
      }
      // From where the user has gone himself, and past what he has answered.
      await page.eval(() => document.getElementById('a/q/summary')!.scrollIntoView({ behavior: 'instant' }));
      await page.eval(() => document.getElementById('a/r/Yes')!.click());
      await until(() => page.texts('.next-open'), ['Next ↓ 7 open']);
      if (width === 390) {
        await page.click('.next-open');
        await page.until(focused, 'c/send/summary');
        await page.eval(() => { location.hash = 'a'; });
        await page.until(focused, 'a/heading');
      }
      await page.click('.item[data-answer="a/r"] .tools button');
      await until(() => page.texts('.next-open'), ['Next ↓ 8 open']);
    }
  });

  /** Whether "Work in parallel" is on, whether it takes a press, and what is wrong. */
  const parallel = async (page: Page) => [
    ...await page.eval(() => {
      const input = document.querySelector<HTMLInputElement>('.parallel [role=switch]');
      return [input?.checked, input?.getAttribute('aria-disabled')];
    }),
    (await page.texts('.parallel [role=status]')).join(''),
  ];
  const PARALLEL = '.parallel label';

  test('"Work in parallel" is one row for a finger, off at first, and a press counts on each device and for the next brief', async (t) => {
    const pages = await startPages(t);
    const url = await pages.brief('switch', workstream('a', decision));
    const [phone, other] = [await browser.page(t, url, { width: 320, touch: true }), await browser.page(t, url)];
    await until(() => parallel(phone), [false, 'false', '']);
    const { row, target, isAbove, width } = await phone.eval(() => {
      const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
      return { row: box('.parallel').height, target: box('.parallel label').height, isAbove: box('.parallel').bottom <= box('.item').top, width: document.documentElement.scrollWidth };
    });
    assert.deepEqual([row, target, isAbove, width], [44, 44, true, 320]);
    await phone.tap(PARALLEL, undefined, { y: 20 });
    for (const page of [phone, other]) await until(() => parallel(page), [true, 'false', '']);
    await pages.brief('switch', workstream('a', { ...decision, headline: 'Pushed.' }));
    await until(() => phone.texts('.headline'), ['Pushed.']);
    assert.deepEqual(await parallel(phone), [true, 'false', '']);
    await other.click(PARALLEL);
    for (const page of [phone, other]) await until(() => parallel(page), [false, 'false', '']);
  });

  test('a double tap on "Work in parallel" is one press, and a late reply does not hide what another device chose since', async (t) => {
    const pages = await startPages(t);
    const url = await pages.brief('twice', workstream('a', decision));
    const [page, other] = [await browser.page(t, url, { width: 390, touch: true }), await browser.page(t, url)];
    await until(() => parallel(page), [false, 'false', '']);
    const slow = page.fault('api/parallel', 'hold-reply');
    await page.tap(PARALLEL);
    await page.tap(PARALLEL);
    await slow.hit();
    await until(() => parallel(other), [true, 'false', '']);
    assert.deepEqual(await parallel(page), [true, 'true', '']);
    await other.click(PARALLEL);
    await until(() => parallel(other), [false, 'false', '']);
    slow.end();
    for (const shown of [page, other]) await until(() => parallel(shown), [false, 'false', '']);
    await page.tap(PARALLEL);
    for (const shown of [page, other]) await until(() => parallel(shown), [true, 'false', '']);
  });

  test('"Work in parallel" shows what the server holds after a lost request, a lost reply or a refusal, and says when it was not saved', async (t) => {
    const pages = await startPages(t);
    const url = await pages.brief('lost', workstream('a', decision));
    const [page, other] = [await browser.page(t, url, { width: 390, touch: true }), await browser.page(t, url)];
    const press = async (outcome: 'lost-request' | 'lost-reply' | number) => {
      const fault = page.fault('api/parallel', outcome);
      await page.tap(PARALLEL);
      await fault.hit();
    };
    await press('lost-request');
    await until(() => parallel(page), [false, 'false', 'Not saved. Try again.']);
    await press(500);
    await until(() => parallel(page), [false, 'false', 'Not saved. Try again.']);
    assert.equal(await page.eval(() => document.documentElement.scrollWidth), 390);
    await other.click(PARALLEL);
    await until(() => parallel(page), [true, 'false', '']);
    await press('lost-reply');
    await until(() => parallel(page), [false, 'false', '']);
    await until(() => parallel(other), [false, 'false', '']);

    const views = page.fault('api/view', 'lost-request', Infinity);
    await press('lost-request');
    await until(() => parallel(page), [false, 'false', 'Perhaps not saved.']);
    views.end();
    await until(() => parallel(page), [false, 'false', 'Not saved. Try again.']);
  });

  test('a failure of "Work in parallel" moves nothing on a small phone, and goes with a later push once he could read it', async (t) => {
    const pages = await startPages(t);
    const url = await pages.brief('still', workstream('a', decision));
    const page = await browser.page(t, url, { width: 320, touch: true });
    await until(() => parallel(page), [false, 'false', '']);
    const top = () => page.eval(() => document.querySelector('.item')!.getBoundingClientRect().top);
    const before = await top();
    const views = page.fault('api/view', 'lost-request', Infinity);
    page.fault('api/parallel', 'lost-request');
    await page.tap(PARALLEL);
    await until(() => parallel(page), [false, 'false', 'Perhaps not saved.']);
    assert.equal(await top(), before);
    views.end();
    await until(() => parallel(page), [false, 'false', 'Not saved. Try again.']);
    assert.equal(await top(), before);

    const push = async (headline: string) => {
      await pages.brief('still', workstream('a', { ...decision, headline }));
      await until(() => page.texts('.headline'), [headline]);
    };
    await push('At once.');
    assert.deepEqual(await parallel(page), [false, 'false', 'Not saved. Try again.']);
    await page.eval(() => {
      const now = performance.now.bind(performance);
      performance.now = () => now() + 10_000;
    });
    await push('Later.');
    assert.deepEqual(await parallel(page), [false, 'false', '']);
  });

  test('"Work in parallel" stays on when it was saved and the next look fails, and takes a press again after one without an answer', async (t) => {
    const pages = await startPages(t);
    const page = await browser.page(t, await pages.brief('slow', workstream('a', decision)));
    await until(() => parallel(page), [false, 'false', '']);
    const views = page.fault('api/view', 'lost-request', Infinity);
    await page.click(PARALLEL);
    await until(() => parallel(page), [true, 'false', '']);
    views.end();

    await page.eval(() => {
      const timeout = AbortSignal.timeout.bind(AbortSignal);
      AbortSignal.timeout = (ms) => timeout(ms === 15_000 ? 1_000 : ms);
    });
    const held = page.fault('api/parallel', 'hold');
    await page.click(PARALLEL);
    await held.hit();
    await until(() => parallel(page), [true, 'false', 'Not saved. Try again.']);
    await page.click(PARALLEL);
    await until(() => parallel(page), [false, 'false', '']);
  });

  const PAST_STAR_REST_MS = 600;
  const STAR = (id: string) => `[id="${id}/star"]`;
  /** Each card of the list in its order, a starred one with "*", and what is wrong. */
  const cards = (page: Page) => page.eval(() => [...document.querySelectorAll('#tabs > li')].map((card) => {
    const star = card.querySelector('.star');
    return [
      card.querySelector('a')!.dataset.id, star?.getAttribute('aria-pressed') === 'true' ? '*' : '',
      star?.getAttribute('aria-disabled') === 'true' ? ' saving' : '', card.querySelector('[role=status]')?.textContent && ` ${card.querySelector('[role=status]')!.textContent}`,
    ].join('');
  }));
  /** Makes the time of the page stand still until its `goOn()`, so that a slow test is no slow user. */
  const stopClock = () => {
    const [now, at] = [performance.now.bind(performance), performance.now()];
    Object.assign(window, { goOn: () => { performance.now = now; } });
    performance.now = () => at;
  };
  const three = (extra = {}) => ['a', 'b', 'c'].map((id) => workstream(id, { ...decision, ...extra }));

  test('a starred card goes to the top on every device, and the others keep the order of the agent, also in the next brief', async (t) => {
    const pages = await startPages(t);
    const url = await pages.brief('stars', ...three());
    const [page, phone] = [await browser.page(t, url), await browser.page(t, url, { width: 390, touch: true })];
    await until(() => cards(page), ['a', 'b', 'c']);
    await page.click(STAR('c'));
    for (const shown of [page, phone]) await until(() => cards(shown), ['c*', 'a', 'b']);
    await phone.tap('#drawer-toggle');
    await sleep(PAST_STAR_REST_MS);
    await phone.tap(STAR('b'));
    for (const shown of [page, phone]) await until(() => cards(shown), ['b*', 'c*', 'a']);
    assert.equal(await phone.eval(() => document.querySelector('#drawer')!.checkVisibility()), true, 'the list stays open for the next star');
    assert.deepEqual([await page.texts('.workstream h2'), await phone.texts('#drawer-toggle .current')], [['a'], ['a']], 'he stays where he is');
    await pages.brief('stars', ...three({ headline: 'Pushed.' }), workstream('d'));
    for (const shown of [page, phone]) await until(() => cards(shown), ['b*', 'c*', 'a', 'd']);
    await sleep(PAST_STAR_REST_MS);
    await page.click(STAR('b'));
    for (const shown of [page, phone]) await until(() => cards(shown), ['c*', 'a', 'b', 'd']);
    const next = await browser.page(t, url.split('#')[0]);
    assert.deepEqual(await next.texts('.workstream h2'), ['c'], 'the brief opens on it');
  });

  test('a card that moves takes neither the focus, the caret, the text, the open folds nor the place on the page', async (t) => {
    const pages = await startPages(t);
    const url = await pages.brief('stars-still', ...['a', 'b', 'c'].map((id) => workstream(id, questions(...'pqrstuv'))));
    const [page, other] = [await browser.page(t, `${url}#c`), await browser.page(t, `${url}#c`, { width: 390, touch: true })];
    await other.eval(() => { document.querySelector<HTMLDetailsElement>('.item[data-answer="c/q"]')!.open = false; });
    await other.click('[id="c/t/notes"]');
    await other.type('half');
    await other.press('ArrowLeft');
    await until(() => other.texts('.item[data-answer="c/t"] .saved'), ['Saved']);
    const place = () => other.eval(() => [
      Math.round(scrollY), Math.round(document.getElementById('c/t/notes')!.getBoundingClientRect().top),
      document.activeElement!.id, (document.activeElement as HTMLTextAreaElement).value, (document.activeElement as HTMLTextAreaElement).selectionStart,
      document.querySelector<HTMLDetailsElement>('.item[data-answer="c/q"]')!.open,
    ]);
    const before = await place();
    assert.ok(Number(before[0]) > 0);
    await page.eval((s) => document.querySelector<HTMLElement>(s)!.focus(), STAR('c'));
    await page.press(' ');
    for (const shown of [page, other]) await until(() => cards(shown), ['c*', 'a', 'b']);
    assert.deepEqual(await place(), before);
    await page.until(focused, 'c/star');

    await page.eval(() => document.getElementById('b/tab')!.focus());
    await other.eval(() => document.getElementById('b/star')!.click());
    await until(() => cards(page), ['b*', 'c*', 'a']);
    await page.until(focused, 'b/tab');
    await other.type('X');
    assert.equal(await other.value('[id="c/t/notes"]'), 'halXf');
  });

  test('a double tap stars one card, and two devices that press at the same time end with the same stars', async (t) => {
    const pages = await startPages(t);
    const url = await pages.brief('stars-twice', ...three());
    const [page, other] = [await browser.page(t, url, { width: 390, touch: true }), await browser.page(t, url)];
    await page.tap('#drawer-toggle');
    await page.eval(stopClock);
    await page.tap(STAR('a'));
    await until(() => cards(page), ['a*', 'b', 'c']);
    await page.tap(STAR('a'));
    await page.tap(STAR('b'));
    await until(() => cards(page), ['a*', 'b*', 'c']);
    await page.eval(() => (window as any).goOn());
    await sleep(PAST_STAR_REST_MS);
    await page.tap(STAR('a'));
    await until(() => cards(page), ['b*', 'a', 'c']);
    await sleep(PAST_STAR_REST_MS);
    await other.click(STAR('b'));
    await until(() => cards(page), ['a', 'b', 'c']);
    await sleep(PAST_STAR_REST_MS);

    const slow = page.fault('api/star', 'hold-reply');
    await page.tap(STAR('a'));
    await slow.hit();
    await page.tap(STAR('a'));
    await until(() => cards(other), ['a*', 'b', 'c']);
    assert.ok((await cards(page)).includes('a* saving'));
    await sleep(PAST_STAR_REST_MS);
    await Promise.all([other.click(STAR('a')), page.tap(STAR('b'))]);
    await until(() => cards(other), ['b*', 'a', 'c']);
    slow.end();
    for (const shown of [page, other]) await until(() => cards(shown), ['b*', 'a', 'c']);
  });

  test('a tap just after the list moved stars no card, whatever moved it, and a key does', async (t) => {
    const pages = await startPages(t);
    const url = await pages.brief('stars-moved', ...three());
    const [page, other] = [await browser.page(t, url, { width: 390, touch: true }), await browser.page(t, url)];
    await page.tap('#drawer-toggle');
    const top = (id: string) => page.eval((s) => document.querySelector(s)!.getBoundingClientRect().top, STAR(id));
    const spot = await top('b');
    const slow = page.fault('api/view', 'hold', Infinity);
    await page.tap(STAR('c'));
    await slow.hit();
    await sleep(PAST_STAR_REST_MS);
    await page.eval(stopClock);
    slow.end();
    await until(() => cards(page), ['c*', 'a', 'b']);
    assert.equal(await top('a'), spot);
    await page.tap(STAR('a'));
    await page.eval((s) => document.querySelector<HTMLElement>(s)!.focus(), STAR('b'));
    await page.press(' ');
    await until(() => cards(page), ['b*', 'c*', 'a']);
    await page.eval(() => (window as any).goOn());

    for (const [move, moved] of [
      [() => other.click(STAR('b')), ['c*', 'a', 'b']],
      [() => pages.brief('stars-moved', ...three().reverse()), ['c*', 'b', 'a']],
    ] as const) {
      await sleep(PAST_STAR_REST_MS);
      await page.eval(stopClock);
      await move();
      await until(() => cards(page), [...moved]);
      await page.tap(STAR('a'));
      await page.eval(() => (window as any).goOn());
    }
    await sleep(PAST_STAR_REST_MS);
    await page.tap(STAR('a'));
    await until(() => cards(page), ['c*', 'a*', 'b']);
  });

  test('a tap or a click on a star low in a long list leaves the list where it is, and with a key the list follows the focus', async (t) => {
    const pages = await startPages(t);
    const ids = Array.from({ length: 24 }, (_, i) => `w${i}`);
    for (const [press, width] of [['tap', 390], ['click', 1280], ['key', 390]] as const) {
      const page = await browser.page(t, await pages.brief(`stars-long-${press}`, ...ids.map((id) => workstream(id, decision))), { width, height: 700, touch: width === 390 });
      if (width === 390) await page.tap('#drawer-toggle');
      const place = () => page.eval(() => [document.querySelector('#drawer')!.scrollTop, document.querySelector('.sidebar')!.scrollTop, scrollY]);
      await page.eval((s) => document.querySelector(s)!.scrollIntoView({ block: 'center', behavior: 'instant' }), STAR('w20'));
      const before = await place();
      assert.ok(before[0] + before[1] > 200, `${before}`);
      if (press === 'key') {
        await page.eval((s) => document.querySelector<HTMLElement>(s)!.focus({ preventScroll: true }), STAR('w20'));
        await page.press(' ');
      } else await page[press](STAR('w20'));
      await until(async () => (await cards(page))[0], 'w20*');
      await sleep(PAST_STAR_REST_MS);
      if (press === 'key') {
        assert.ok(await page.eval((s) => document.elementFromPoint(...(({ x, y }) => [x + 5, y + 5] as const)(document.querySelector(s)!.getBoundingClientRect()))?.matches(s), STAR('w20')));
        continue;
      }
      assert.deepEqual(await place(), before, press);
      await page[press](STAR('w19'));
      await until(async () => (await cards(page)).slice(0, 2), ['w19*', 'w20*']);
      assert.deepEqual(await place(), before, `${press} again`);
    }
  });

  test('a star that is saved shows also when the next view does not come, and a card off the brief has none', async (t) => {
    const pages = await startPages(t);
    const [a, b, c] = three();
    const url = await pages.brief('stars-kept', a, b, c);
    const page = await browser.page(t, `${url}#c`);
    const views = page.fault('api/view', 'lost-request', Infinity);
    await page.click(STAR('b'));
    await until(() => cards(page), ['a', 'b*', 'c']);
    views.end();
    await until(() => cards(page), ['b*', 'a', 'c']);

    await page.click('.steer button', 'Message');
    await page.type('half');
    await pages.brief('stars-kept', a, b);
    await until(() => page.texts('.headline'), ['This workstream is no longer on the brief.']);
    assert.deepEqual(await cards(page), ['b*', 'a', 'c']);
    assert.deepEqual(await page.eval(() => [...document.querySelectorAll('.star')].map(({ id }) => id)), ['b/star', 'a/star']);
  });

  test('a star shows what the server holds after a lost request, a lost reply or a refusal, and its card says when it was not saved', async (t) => {
    const pages = await startPages(t);
    const url = await pages.brief('stars-lost', ...three());
    const [page, other] = [await browser.page(t, url, { width: 390, touch: true }), await browser.page(t, url)];
    await page.tap('#drawer-toggle');
    const press = async (outcome: 'lost-request' | 'lost-reply' | number) => {
      await sleep(PAST_STAR_REST_MS);
      const fault = page.fault('api/star', outcome);
      await page.tap(STAR('b'));
      await fault.hit();
    };
    for (const outcome of ['lost-request', 500] as const) {
      await press(outcome);
      await until(() => cards(page), ['a', 'b Not saved. Try again.', 'c']);
    }
    const views = page.fault('api/view', 'lost-request', Infinity);
    await press('lost-request');
    await until(() => cards(page), ['a', 'b Perhaps not saved.', 'c']);
    views.end();
    await until(() => cards(page), ['a', 'b Not saved. Try again.', 'c']);
    await press('lost-reply');
    for (const shown of [page, other]) await until(() => cards(shown), ['b*', 'a', 'c']);
  });

  test('a done card has no star and rests in its fold, and its star is back when the card is', async (t) => {
    const pages = await startPages(t);
    const [a, b, c] = three();
    const page = await browser.page(t, await pages.brief('stars-done', a, b, c));
    await page.click(STAR('c'));
    await until(() => cards(page), ['c*', 'a', 'b']);
    await page.until(focused, 'c/star');
    await pages.brief('stars-done', a, b, { ...c, status: 'done' });
    await until(() => cards(page), ['a', 'b']);
    await page.until(focused, 'done-name');
    await page.click('#done summary');
    assert.deepEqual(await page.texts('#done li'), ['1 c Done']);
    assert.equal(await page.eval(() => document.querySelectorAll('#done .star').length), 0);
    await pages.brief('stars-done', a, b, c);
    await until(() => cards(page), ['c*', 'a', 'b']);
    await pages.brief('stars-done', a, b);
    await until(() => cards(page), ['a', 'b']);
  });

  test('a star is a button with a name, a target for a finger and enough contrast, and fits a small phone with wide letters', async (t) => {
    const pages = await startPages(t);
    const long = workstream('long', { ...decision, name: 'Checkout: retries, refunds and the telephone notifications', status: 'in-progress' });
    const url = await pages.brief('stars-look', workstream('a', decision), long);
    for (const [width, font] of [[320, ''], [320, 'Verdana, "DejaVu Sans"'], [390, 'Verdana, "DejaVu Sans"'], [1280, 'Verdana, "DejaVu Sans"']] as const) {
      const isPhone = width < 600;
      const page = await browser.page(t, url, { width, touch: isPhone });
      await page.eval((sans) => { if (sans) document.documentElement.style.setProperty('--sans', sans); }, font);
      if (isPhone) await page.tap('#drawer-toggle');
      await page.eval(measureColors);
      const look = () => page.eval((s) => {
        const star = document.querySelector<HTMLElement>(s)!;
        const card = star.closest('li')!;
        const [box, row] = [star.getBoundingClientRect(), card.getBoundingClientRect()];
        const list = card.closest('#drawer')!;
        const words = document.createRange();
        words.selectNodeContents(card.querySelector('a')!);
        return {
          kind: [star.tagName, star.getAttribute('type'), star.getAttribute('aria-label')],
          size: [box.width, box.height].map(Math.round),
          isInside: box.left >= row.left && box.right <= row.right && box.top >= row.top && box.bottom <= row.bottom,
          isClear: [...words.getClientRects()].every((r) => r.right <= box.left + 0.5),
          isWide: document.documentElement.scrollWidth > innerWidth || list.scrollWidth > list.clientWidth,
          place: [box.x, box.y, row.height],
        };
      }, STAR('long'));
      const before = await look();
      assert.deepEqual({ ...before, place: null }, {
        kind: ['BUTTON', 'button', 'Star Checkout: retries, refunds and the telephone notifications'],
        size: isPhone ? [44, 44] : [28, 28], isInside: true, isClear: true, isWide: false, place: null,
      }, `${width} ${font}`);
      const ratios = () => page.eval((s) => ['light', 'dark'].map((scheme) => {
        document.documentElement.style.colorScheme = scheme;
        const star = document.querySelector(s)!;
        return contrast(getComputedStyle(star).color, star);
      }), STAR('long'));
      assert.ok(Math.min(...await ratios()) >= 4.5);
      await page.tap(STAR('long'));
      await until(async () => (await cards(page))[0], 'long*');
      assert.ok(Math.min(...await ratios()) >= 4.5);
      assert.equal(await page.eval((s) => getComputedStyle(document.querySelector(s)!, '::before').content, STAR('long')), 'none', 'no tick beside the star');
      assert.deepEqual([(await look()).place[0], (await look()).place[2]], [before.place[0], before.place[2]], 'the row keeps its form');
      await sleep(PAST_STAR_REST_MS);
      await page.tap(STAR('long'));
      await until(() => cards(page), ['a', 'long']);
    }
  });

  test('Next is gone when nothing is open', async (t) => {
    const pages = await startPages(t);
    const page = await browser.page(t, await pages.brief('none-open', workstream('a', decision)), { width: 390 });
    await until(() => page.texts('.next-open'), ['Next ↓ 1 open']);
    await page.click('[id="a/gate/Yes"]');
    await until(() => page.texts('.next-open'), []);
    assert.deepEqual(await page.texts('#send .primary'), ['Submit 1 answer']);
  });

  test('the bar of a phone is one row, with the usual words below the note and news in a row above', async (t) => {
    const pages = await startPages(t);
    const url = await pages.brief('one-row', workstream('a', questions(...'abcdefghijklmnopqrstuvwx')));
    const first = await browser.page(t, url);
    await first.eval(() => { for (const id of 'abcdefghijkl') document.getElementById(`a/${id}/Yes`)!.click(); });
    await until(() => first.eval(() => [...document.querySelectorAll('.item .saved')].filter((el) => el.textContent === 'Saved').length), 12);
    for (const [width, font] of [[320, ''], [320, 'Verdana, "DejaVu Sans"'], [390, '']] as const) {
      const page = await browser.page(t, url, { width, touch: true });
      await page.eval((sans) => { if (sans) document.documentElement.style.setProperty('--sans', sans); }, font);
      const bar = () => page.eval(() => {
        const box = (s: string) => document.querySelector(`#send ${s}`)!.getBoundingClientRect();
        const [next, submit, words] = [box('.next-open'), box('.primary'), box('.count')];
        return {
          height: Math.round(document.querySelector('#send')!.getBoundingClientRect().height),
          isOneRow: next.top === submit.top && next.right < submit.left, isAbove: words.height > 0 && words.bottom <= next.top,
          width: document.documentElement.scrollWidth,
        };
      });
      await until(() => page.texts('#send .primary'), ['Submit 12 answers']);
      assert.deepEqual(await bar(), { height: 56, isOneRow: true, isAbove: false, width });
      assert.deepEqual(await page.texts('.submit-hint'), ['12 answers in a ready to submit. Blank items stay open.']);
      page.fault('api/submit', 503);
      await page.click('#send .primary');
      await until(() => page.texts('#send .count'), ['Not submitted: refused']);
      const failed = await bar();
      assert.deepEqual([failed.isOneRow, failed.isAbove, failed.width], [true, true, width]);
    }
  });

  test('a press on an empty Submit hides neither what was sent, nor a file on its way, nor what became of a cleared answer', async (t) => {
    const pages = await startPages(t);
    const url = await pages.brief('told', workstream('a', questions('a', 'b')));
    const words = (page: Page) => page.eval(() => document.querySelector<HTMLElement>('#send .count')!.innerText.replace(/\s+/g, ' ').trim());
    const page = await browser.page(t, url, { width: 1280 });
    await page.click('[id="a/a/Yes"]');
    await until(() => label(page), ['Submit 1 answer']);
    await page.click('#send .primary');
    await until(async () => (await words(page)).startsWith('Sent 1 answer at '), true);
    await page.click('#send .primary');
    await until(async () => /^Sent 1 answer at .* Nothing to submit yet\. Pick an option or write a note\.$/.test(await words(page)), true);

    await page.until(() => document.querySelector<HTMLDetailsElement>('.item[data-answer="a/a"]')!.open, false);
    await page.click('.item[data-answer="a/a"] > summary');
    await page.click('.item[data-answer="a/a"] button', 'Change');
    await page.click('.item[data-answer="a/a"] button[aria-label="Clear selection"]');
    await until(async () => (await words(page)).includes('1 cleared answer stays as sent.'), true);
    await page.click('#send .primary');
    await until(async () => (await words(page)).includes('Nothing to submit yet.'), true);
    assert.match(await words(page), /1 cleared answer stays as sent\.$/);

    const other = await browser.page(t, url, { width: 390, touch: true });
    const upload = other.fault('api/attach', 'hold');
    await pasteFile(other, '#overall-notes');
    await upload.hit();
    await other.click('#send .primary');
    await until(() => words(other), 'Not submitted: shot.png is still uploading');
  });

  test('an empty Submit on a brief sends nothing and says why, until there is something to submit', async (t) => {
    const pages = await startPages(t);
    const url = await pages.brief('empty', workstream('a', questions(...'abcdefghijklmnopqrstuvwx')));
    const NOTHING = 'Nothing to submit yet. Pick an option or write a note.';
    for (const [width, font] of [[320, ''], [320, 'Verdana, "DejaVu Sans"'], [390, 'Verdana, "DejaVu Sans"'], [1280, '']] as const) {
      const page = await browser.page(t, url, { width, touch: width < 600 });
      await page.eval((sans) => { if (sans) document.documentElement.style.setProperty('--sans', sans); }, font);
      const words = () => page.texts('#send .count');
      const bar = () => page.eval(() => {
        const [next, submit, count] = ['.next-open', '.primary', '.count'].map((s) => document.querySelector(`#send ${s}`)!.getBoundingClientRect());
        return { isOneRow: next.top === submit.top && next.right < submit.left, isAbove: count.height > 0 && count.bottom <= next.top, isWide: document.documentElement.scrollWidth > innerWidth };
      });
      const isNarrow = width < 600;
      assert.deepEqual(await bar(), { isOneRow: true, isAbove: false, isWide: false });
      const looks = () => page.eval(() => {
        const { backgroundColor, borderTopWidth } = getComputedStyle(document.querySelector('#send .primary')!);
        return [backgroundColor === getComputedStyle(document.querySelector('#send .next-open')!).backgroundColor, borderTopWidth];
      });
      assert.deepEqual(await looks(), [true, '1px'], 'an outline');
      assert.equal(await page.eval(() => document.querySelector('#send .count')!.getAttribute('aria-live')), 'polite');
      await page.eval(() => document.querySelector<HTMLElement>('#send .primary')!.focus());
      assert.equal(await page.eval(focused), await page.eval(() => document.querySelector('#send .primary')!.className), 'the keyboard reaches it');
      await page.click('#send .primary');
      await until(words, [NOTHING]);
      assert.deepEqual(await bar(), { isOneRow: true, isAbove: isNarrow, isWide: false });
      await page.click('[id="a/a/Yes"]');
      await until(() => label(page), ['Submit 1 answer']);
      assert.equal((await words()).join().includes('Nothing'), false);
      assert.deepEqual((await looks())[0], false);
      await page.click('.item[data-answer="a/a"] .tools button');
      await until(() => label(page), ['Submit']);
      assert.equal((await words()).join().includes('Nothing'), false, 'it was an answer to a press that is long over');
      await page.click('#send .primary');
      await until(words, [NOTHING]);
      await page.click('#overall-notes');
      await page.type('x');
      await until(() => label(page), ['Submit your note']);
      assert.equal((await words()).join().includes('Nothing'), false);
      await page.press('Backspace');
      await until(() => page.texts('#overall .saved'), ['Saved']);
      assert.equal(await page.eval(() => performance.getEntriesByType('resource').some(({ name }) => name.includes('api/submit'))), false);
    }
  });

  test('a done workstream moves into a fold, and takes neither the caret nor the focus of the user', async (t) => {
    const pages = await startPages(t);
    const [a, b, c] = ['a', 'b', 'c'].map((id) => workstream(id, decision));
    const done = (ws: object) => ({ ...ws, status: 'done' });
    const page = await browser.page(t, await pages.brief('done', done(a), b, c));
    const links = () => page.texts('#drawer li a');
    assert.deepEqual(await page.texts('.workstream h2'), ['b']);
    assert.deepEqual(await links(), ['1 b Waiting on you', '1 c Waiting on you']);
    assert.deepEqual(await page.texts('#done summary'), ['Done 1 1']);

    await page.click('[id="b/gate/notes"]');
    await page.type('half');
    await pages.brief('done', done(a), done(b), c);
    await until(() => page.texts('#done summary'), ['Done 2 1']);
    await page.type(' typed');
    assert.equal(await page.value('[id="b/gate/notes"]'), 'half typed');
    assert.deepEqual(await page.texts('.workstream h2'), ['b']);

    await page.eval(() => document.getElementById('c/tab')!.focus());
    await pages.brief('done', done(a), done(b), done(c));
    await until(links, []);
    assert.equal(await page.eval(() => document.activeElement?.closest('#done')?.firstElementChild === document.activeElement), true);

    await page.click('#done summary');
    await pages.brief('done', done(a), done(b), done({ ...c, headline: 'Shipped.' }));
    await until(links, ['1 a Done', 'b Done 1 ready', '1 c Done']);
    assert.equal(await page.eval(() => document.querySelectorAll('.workstream').length), 1, 'only active workstream is mounted');
    await page.click('#c\\/tab');
    await until(() => page.texts('.workstream .headline'), ['Shipped.']);
  });

  test('a line says how full the memory of the EA is, what is in progress, and how long the oldest message waits', async (t) => {
    const pages = await startPages(t);
    const agentPane = { host: 'herdr', id: 't5', label: 'Herdr t5', bin: '/x/herdr-app', raise: ['-b', 'x'] };
    const task = (id: string, state: string) => ({ id, text: `Do ${id}.`, state });
    const push = (...tasks: object[]) => pages.briefWith('meter', { agentPane }, workstream('a', { tasks }), workstream('b', { tasks: [task('four', 'doing')] }));
    pages.herdr.place('t5', '/projects/shop');
    const page = await browser.page(t, await push(task('one', 'doing'), task('two', 'todo')), {
      width: 390,
      // A phone whose clock is 2 days late, and a page that a test can make older.
      before: () => {
        const [clock, age] = [Date.now, performance.now.bind(performance)];
        Date.now = () => clock() - 2 * 24 * 60 * 60_000;
        performance.now = () => age() + Number(document.documentElement?.dataset.older ?? 0);
      },
    });
    const meter = () => page.texts('.meter');
    await until(meter, ['EA memory: not known. 2 tasks in progress. No message or answer of yours is open.']);

    const session = claude(pages.userHome);
    session.is('one');
    session.log('one', reply(147_600));
    const eas = join(pages.folder('home'), 'eas');
    mkdirSync(eas);
    writeFileSync(join(eas, `${dirId(pages.folder('meter'))}.json`), JSON.stringify({ at: new Date().toISOString(), pid: process.pid, terminal: 't5' }));
    const submissions = join(pages.folder('meter'), 'submissions');
    mkdirSync(submissions);
    writeFileSync(join(submissions, '1.json'), JSON.stringify({
      brief: 1, submission: { submittedAt: new Date(Date.now() - 3.5 * 24 * 60 * 60_000).toISOString(), notes: 'Look.', workstreams: [] },
    }));
    // The page asks again when he comes back to it, as it does every 15 seconds while he looks.
    const look = async () => {
      await new Promise((resolve) => setTimeout(resolve, 2_100));
      await page.eval(() => { document.dispatchEvent(new Event('visibilitychange')); });
    };
    await push(task('one', 'done'));
    await look();
    await until(meter, ['EA memory: about 148,000 tokens, never cut down. 1 task in progress. Your oldest open message or answer has waited 3 days.']);

    const cut = (preTokens: number) => ({ type: 'system', subtype: 'compact_boundary', compactMetadata: { preTokens } });
    session.log('one', cut(367_382));
    await look();
    await until(async () => (await meter())[0].split(' 1 task')[0], 'EA memory: cut down once, new size not known yet.');
    session.log('one', reply(128_000));
    await look();
    await until(async () => (await meter())[0].split(' 1 task')[0], 'EA memory: about 128,000 tokens, cut down once, at 367,000.');
    session.log('one', cut(370_100), reply(296_000));
    await look();
    await until(async () => (await meter())[0].split(' 1 task')[0], 'EA memory: about 296,000 tokens, cut down 2 times, last at 370,000.');
    assert.equal(await page.eval(() => document.documentElement.scrollWidth), 390);

    pages.herdr.unplace('t5');
    await look();
    await until(meter, ['1 task in progress. Your oldest open message or answer has waited 3 days.']);
    // The next drawing counts on. All in one step, because a brief that loads in between starts the count again.
    assert.equal(await page.eval((day) => {
      document.documentElement.dataset.older = String(day);
      document.querySelector<HTMLElement>('.new-request')!.click();
      return document.querySelector('.meter')!.textContent;
    }, 24 * 60 * 60_000), '1 task in progress. Your oldest open message or answer has waited 4 days.');
  });

  test('a picture keeps its place before it loads, so loading one moves nothing under the caret of the user', async (t) => {
    const pages = await startPages(t);
    const folder = mkdtempSync(join(tmpdir(), 'browser-pictures-'));
    t.after(() => rmSync(folder, { recursive: true, force: true }));
    const image = join(folder, 'after.png');
    const brief = (shade: number, height: number) => {
      writeFileSync(image, png(1200, height, shade));
      const context = [{ image, label: 'After' }];
      // They give the page the height to scroll, so the browser can hold the field in place.
      const actions = ['one', 'two'].map((id) => ({ id, text: `Do ${id}.` }));
      const concerns = ['three', 'four'].map((id) => ({ id, level: 'low', title: id, proposal: 'Wait.' }));
      return pages.brief('pictures', workstream('a', { actions, questions: [{ ...decision.questions[0], context }], concerns }));
    };
    const page = await browser.page(t, await brief(1, 900), { width: 390 });
    const shown = () => page.eval(() => {
      const img = document.querySelector<HTMLImageElement>('.item img')!;
      return { loaded: img.complete && img.naturalHeight, ratio: Math.round(100 * img.clientWidth / img.clientHeight), alt: img.alt };
    });
    await until(shown, { loaded: 900, ratio: 133, alt: 'After' });
    assert.deepEqual(await page.texts('.item figcaption'), ['After']);

    await page.click('[id="a/gate/notes"]');
    await page.type('half');
    await page.eval(() => (document.activeElement as HTMLTextAreaElement).setSelectionRange(2, 2));
    const place = () => page.eval(() => {
      const field = document.activeElement as HTMLTextAreaElement;
      return [field.id, field.value, field.selectionStart, Math.round(field.getBoundingClientRect().top)];
    });
    const start = await place();
    assert.deepEqual(start.slice(0, 3), ['a/gate/notes', 'half', 2]);
    // One of the same shape, and one of another, which moves what is below it when the push comes but not when it loads.
    for (const [shade, height, ratio] of [[2, 900, 133], [3, 600, 200]]) {
      const old = await page.eval(() => document.querySelector<HTMLImageElement>('.item img')!.src);
      const held = page.fault('api/picture', 'hold');
      await brief(shade, height);
      await held.hit();
      await page.until((src) => document.querySelector<HTMLImageElement>('.item img')!.src !== src, true, old);
      const waiting = await place();
      assert.deepEqual(height === 900 ? waiting : waiting.slice(0, 3), height === 900 ? start : start.slice(0, 3));
      held.end();
      await until(shown, { loaded: height, ratio, alt: 'After' });
      await page.eval(() => new Promise(requestAnimationFrame));
      assert.deepEqual(await place(), waiting);
    }
  });

  /** Sets text in every open field, as a paste does. */
  const fillAll = (page: Page, text: string) => page.eval((text) => {
    for (const e of document.querySelectorAll<HTMLTextAreaElement>('textarea, input.veto-reason')) {
      if (!e.checkVisibility() || e.readOnly) continue;
      e.value = text;
      e.dispatchEvent(new Event('input', { bubbles: true }));
    }
  }, text);
  const clickAll = (page: Page, selector: string) =>
    page.eval((s) => { for (const e of document.querySelectorAll<HTMLElement>(s)) e.click(); }, selector);
  const unfold = (page: Page) => page.eval(() => { for (const e of document.querySelectorAll('details')) e.open = true; });
  const agentPane = (label: string) => ({ host: 'herdr', id: 't5', label, bin: '/x/herdr-app', raise: ['-b', 'x'] });

  /** A workstream with `words` in each of its fields, and a question that a grill can ask too. */
  function filled(words: string, file: string, link: string) {
    const asked = {
      id: 'q', header: words, question: words, escalated: true, context: [{ label: words, code: words }, { path: file }],
      panel: [{ name: words, answer: words, confidence: 'low', reason: words, evidence: [words] }],
      options: [{ label: words, description: words, recommended: true }, { label: 'No', description: `\`${words}\` **${words}** [${words}](${link})` }],
    };
    const decisions = ['one', 'two'].map((id) => ({ id, decision: words, reason: words }));
    const task = (id: string, state: string, extra = {}) => ({ id, text: words, state, waitsOn: words, url: link, ...extra });
    return {
      asked,
      decisions,
      ws: {
        name: words, status: 'in-progress', headline: words, nextStep: { goal: words, doneWhen: words, freeze: words },
        tasks: [task('t1', 'doing'), task('t2', 'todo', { needs: ['t1'] }), task('t3', 'done'), task('t4', 'dropped')],
        progress: { done: [words], inFlight: [words], waitingOnOthers: [{ who: words, text: words, asked: true }, { who: words, text: words }] },
        actions: [{ id: 'send', text: words, detail: words, command: words, message: `${words}\n\n- ${words}\n\n\`\`\`\n${words}\n\`\`\`` }],
        concerns: [{ id: 'risk', level: 'high', title: words, detail: words, proposal: words }],
        questions: [asked], settled: decisions,
        sessions: [{ terminal: 't7', name: words, agent: words, worktree: words, state: words, closeWhen: words }],
        sources: [{ label: words, url: link }, { label: words, path: file }],
      },
    };
  }

  /** Takes a brief and a grill with `words` everywhere through their states, and calls `check` in each. */
  async function eachState(t: TestContext, words: string, width: number, touch: boolean, check: (page: Page, where: string) => Promise<void>, font?: string) {
    const pages = await startPages(t);
    const file = join(pages.notebook, `${words.replaceAll('/', '-')}.md`);
    writeFileSync(file, `${words}\n`);
    const link = `https://example.com/${words.replaceAll(' ', '-')}`;
    const { ws, asked, decisions } = filled(words, file, link);
    const name = words.replaceAll('/', '-');
    const desk = await pages.briefWith(name, { summary: words, agentPane: agentPane(words) }, workstream('api', ws), workstream('shipped', { ...ws, tasks: [], status: 'done', handoff: file }));
    for (const kind of ['message', 'progress']) await pages.write(name, { kind, workstream: 'api', text: words });
    const round = await pages.round(`${name}-grill`, { title: words, questions: [asked], settled: decisions }, undefined, { agentPane: agentPane(words) });
    const [page, grill] = await Promise.all([desk, round].map((url) => browser.page(t, url, { width, touch })));
    const see = async (page: Page, where: string) => {
      await unfold(page);
      if (font) await page.eval((font) => document.documentElement.style.setProperty('--sans', font), font);
      await check(page, `${where} at ${width}px${font ? ` in ${font}` : ''}`);
    };
    const holdUpload = async (page: Page, field: string) => {
      const upload = page.fault('api/attach', 'hold');
      await pasteFile(page, field);
      await upload.hit();
      await until(() => page.eval(() => [...document.querySelectorAll('button')].some((e) => e.textContent === 'Cancel upload')), true);
    };
    await see(page, 'the brief');
    await clickAll(page, '[id="api/send/edit"], [id="api/settled/one/veto"], [id="new-request/open"], [id="api/steer/open"]');
    await until(async () => (await page.texts('[id="api/send/message"], #new-request, [id="api/steer"], [id="api/settled/one/notes"]')).length, 4);
    await fillAll(page, words);
    await clickAll(page, '.option input, [aria-pressed]');
    await see(page, 'the brief with typed text');
    await holdUpload(page, '[id="api/q/notes"]');
    await see(page, 'the brief during an upload');
    await clickAll(page, '#send .primary');
    await until(() => page.texts('#send .count'), ['Not submitted: shot.png is still uploading']);
    await see(page, 'the brief that waits for an upload');
    await page.click('button', 'Cancel upload');
    await clickAll(page, '#send .primary');
    await until(() => page.eval(() => document.querySelectorAll('.item:not([data-state=sent])').length), 0);
    await see(page, 'the brief after Submit');
    await page.eval(() => { location.hash = 'shipped'; });
    await page.until(() => document.querySelector('.handoff') !== null, true);
    await see(page, 'the finished workstream');

    await see(grill, 'the grill');
    await holdUpload(grill, '#q-1-q-notes');
    await see(grill, 'the grill during an upload');
    await grill.click('button', 'Cancel upload');
    await clickAll(grill, 'label.veto input, .option input, [aria-pressed]');
    await fillAll(grill, words);
    await see(grill, 'the grill with typed text');
    await clickAll(grill, '.actions .primary');
    await until(() => grill.eval(() => document.querySelectorAll('.round:not(.closed)').length), 0);
    await clickAll(grill, '.fold');
    await see(grill, 'the grill after Submit');

    await page.eval(() => { location.href = new URL('../../settings', location.href).href; });
    await page.until(() => document.querySelector('.about') !== null, true);
    await see(page, 'settings');
    await page.eval(() => { location.href = '/'; });
    await page.until(() => document.querySelector('main .title') !== null, true);
    await see(page, 'the start page');
  }

  test('text without a space makes no page wider than a phone, wherever it stands or is typed', async (t) => {
    const long = `src/components/navigation/${'TenantSwitcherReorderHandle'.repeat(3)}.tsx`;
    for (const width of [320, 390]) {
      await eachState(t, long, width, true, async (page, where) => {
        assert.deepEqual(await page.eval((width) => ({
          page: document.documentElement.scrollWidth,
          outside: [...document.querySelectorAll('body *')]
            .filter((e) => e.checkVisibility({ visibilityProperty: true }) && e.getBoundingClientRect().right > width + 0.5 && !e.closest('pre, #tenants, #pages'))
            .map((e) => `${e.tagName}.${e.className}`),
        }), width), { page: width, outside: [] }, where);
      });
    }
  });

  /** The words that a line break cuts. It runs in the page. */
  const broken = () => {
    const all = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const found: string[] = [];
    const range = document.createRange();
    while (all.nextNode()) {
      const text = all.currentNode as Text;
      const parent = text.parentElement!;
      const isClipped = parent.closest('.sr-only, script, style, code, figcaption') || [...document.querySelectorAll('.workstream > header')].some((e) => e.contains(parent) && e.clientWidth < 2);
      if (isClipped || !parent.checkVisibility({ visibilityProperty: true })) continue;
      for (const word of text.data.matchAll(/[\p{L}\d]+/gu)) {
        range.setStart(text, word.index);
        range.setEnd(text, word.index + word[0].length);
        if (new Set([...range.getClientRects()].filter((r) => r.width > 1).map((r) => Math.round(r.top))).size > 1) found.push(`${word[0]} in ${parent.tagName}.${parent.className}`);
      }
    }
    return found;
  };

  test('no short word breaks in the middle, at any width', async (t) => {
    for (const [width, touch] of [[320, true], [390, true], [800, true], [1280, false]] as const) {
      // Text is wider in the fonts of some machines than in those of a Mac.
      for (const font of [undefined, 'Verdana, "DejaVu Sans"']) {
        await eachState(t, 'Move the subscription documentation', width, touch, async (page, where) => {
          // Its titles share a line with a state that does not wrap, so a narrow phone breaks them.
          if (where.startsWith('the start page')) return;
          assert.deepEqual(await page.eval(broken), [], where);
        }, font);
      }
    }
  });

  test('a draft wraps in its box on a phone, and a file excerpt keeps its lines and scrolls', async (t) => {
    const pages = await startPages(t);
    const long = 'Search the order by its email address, then use the normal refund button. '.repeat(2);
    const file = join(pages.notebook, 'refund.ts');
    writeFileSync(file, `const first = 1;\n// ${long}\n`);
    const context = [{ label: 'Message', code: `Hello,\n  ${long}\n${'x'.repeat(90)}` }, { path: file, lines: '1-2' }];
    const asked = { ...decision.questions[0], context };
    const [grill, brief] = await Promise.all([
      pages.round('draft', { questions: [asked] }).then((url) => browser.page(t, url, { width: 390 })),
      pages.brief('draft-desk', workstream('a', { questions: [asked], ...action(`Hi\n\n\`\`\`\n${long}\n\`\`\``) }))
        .then((url) => browser.page(t, url, { width: 390 })),
    ]);
    const boxes = (selector: string) => [...document.querySelectorAll(selector)].map((e) => e.scrollWidth > e.clientWidth);
    for (const page of [grill, brief]) {
      assert.deepEqual(await page.eval(boxes, 'figure pre'), [false, true], 'a draft fits, an excerpt scrolls');
      const lines = await page.eval(() => [...document.querySelectorAll('.ln')].map((e) =>
        Math.round(e.getBoundingClientRect().height / parseFloat(getComputedStyle(e).lineHeight))));
      assert.deepEqual([lines[0], lines[1] > 1, lines[2] > 1, ...lines.slice(3)], [1, true, true, 1, 1]);
      const [indent, char] = await page.eval(() => {
        const [first, second] = [...document.querySelectorAll('.ln')].map((line) => {
          const text = document.createTreeWalker(line, NodeFilter.SHOW_TEXT).nextNode() as Text;
          const word = document.createRange();
          word.setStart(text, text.data.search(/\S/));
          word.setEnd(text, text.data.search(/\S/) + 5);
          return word.getBoundingClientRect();
        });
        return [second.left - first.left, first.width / 5];
      });
      assert.equal(Math.round(indent), Math.round(2 * char), 'the second line starts two characters in');
    }
    assert.deepEqual(await brief.eval(boxes, '.message pre'), [false], 'a code block of a message fits');
  });

  test('a diff is drawn with marks and words on both pages and in a message, and no width or font lets it leave the screen', async (t) => {
    const pages = await startPages(t);
    const hostile = '<img src=x onerror="document.title=1">';
    const long = `${' '.repeat(12)}const ${'subscription'.repeat(9)} = ${'await request(link, note); '.repeat(4)}`;
    const diff = ['@@ -1,3 +1,3 @@', ' keep();', '-old();', `+${hostile}`, `+${long}`].join('\n');
    const context = [{ label: 'save()', diff }, { label: 'Not one', diff: `keep(); ${hostile}\n${long}` }];
    const asked = { questions: [{ ...decision.questions[0], context }] };
    const urls = [
      await pages.round('diff', asked),
      await pages.brief('diff-desk', workstream('a', { ...asked, ...action(`Hi\n\n\`\`\`diff\n${diff}\n\`\`\``) })),
    ];
    await pages.write('diff-desk', { kind: 'message', workstream: 'a', text: `\`\`\`diff\n${diff}\n\`\`\`` });
    const drawn = () => [...document.querySelectorAll('.diff')].map((e) => [...e.querySelectorAll('.row')].map((row) => {
      const heard = row.cloneNode(true) as HTMLElement;
      heard.querySelectorAll('[aria-hidden]').forEach((hidden) => hidden.remove());
      return [row.querySelector('[aria-hidden]')?.textContent ?? '', heard.textContent];
    }));
    const rows = [['', '@@ -1,3 +1,3 @@'], [' ', 'keep();'], ['-', 'removed old();'], ['+', `added ${hostile}`], ['+', `added ${long}`]];
    for (const width of [320, 390]) {
      for (const font of [undefined, 'Verdana, "DejaVu Sans"']) {
        for (const [url, count] of [[urls[0], 1], [urls[1], 3]] as const) {
          const where = `${url} at ${width}px in ${font}`;
          const page = await browser.page(t, url, { width, touch: true });
          if (font) await page.eval((font) => document.documentElement.style.setProperty('--mono', font), font);
          assert.deepEqual(await page.eval(drawn), Array(count).fill(rows), where);
          assert.deepEqual(await page.texts('figcaption .sum'), ['2 added, 1 removed'], where);
          assert.deepEqual(await page.texts('.ln'), [`keep(); ${hostile}`, long.trim()], where);
          assert.deepEqual(await page.eval((width) => ({
            images: document.querySelectorAll('main img').length,
            page: document.documentElement.scrollWidth,
            wide: [...document.querySelectorAll('.diff, .diff *')].filter((e) => e.scrollWidth > e.clientWidth && getComputedStyle(e).overflowX === 'auto' || e.getBoundingClientRect().right > width).length,
          }), width), { images: 0, page: width, wide: 0 }, where);
        }
      }
    }
  });

  test('the marks and words of a diff stand out from their rows in both themes', async (t) => {
    const pages = await startPages(t);
    const diff = '@@ -1 +1 @@\n-old();\n+new();';
    const asked = { questions: [{ ...decision.questions[0], context: [{ label: 'save()', diff }] }] };
    const url = await pages.brief('contrast', workstream('a', { ...asked, ...action(`\`\`\`diff\n${diff}\n\`\`\``) }));
    const page = await browser.page(t, url);
    const contrasts = (scheme: string) => {
      document.documentElement.style.colorScheme = scheme;
      const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
      const light = (...colors: string[]) => {
        for (const color of colors) { canvas.fillStyle = color; canvas.fillRect(0, 0, 1, 1); }
        const [r, g, b] = [...canvas.getImageData(0, 0, 1, 1).data].map((c) => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4));
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const backgrounds = (e: Element | null): string[] => (e ? [...backgrounds(e.parentElement), getComputedStyle(e).backgroundColor] : []);
      return [...document.querySelectorAll('.diff .row, .diff .row [aria-hidden]')].map((e) => {
        const [dark, bright] = [light(...backgrounds(e)), light(getComputedStyle(e).color)].sort((a, b) => a - b);
        return (bright + 0.05) / (dark + 0.05);
      });
    };
    const hues = () => [...document.querySelectorAll('figure :is(.removed, .added)')].map((e) => {
      const canvas = document.createElement('canvas').getContext('2d')!;
      canvas.fillStyle = getComputedStyle(e).backgroundColor;
      canvas.fillRect(0, 0, 1, 1);
      const [r, g] = canvas.getImageData(0, 0, 1, 1).data;
      return r > g ? 'red' : 'green';
    });
    for (const scheme of ['light', 'dark']) {
      const found = await page.eval(contrasts, scheme);
      assert.equal(found.length, 10);
      assert.ok(Math.min(...found) >= 4.5, `${scheme}: ${found.map((c) => c.toFixed(1))}`);
      assert.deepEqual(await page.eval(hues), ['red', 'green'], `${scheme}: a removed and an added line`);
    }
    const tints = await page.eval(() => [...document.querySelectorAll('figure .row')].map((e) => getComputedStyle(e).backgroundColor));
    assert.equal(new Set(tints).size, 3, 'a hunk line, a removed and an added line look different');
  });

  test('the edge of each field and button stands out in both themes on every background, and the frame of a box stays faint', async (t) => {
    const pages = await startPages(t);
    const brief = await browser.page(t, await pages.brief('edges', workstream('a', { ...questions('q'), ...action('Hello.'), settled })));
    await brief.click('[id="a/q/Yes"]');
    await brief.click(vetoBox);
    await brief.click('button', 'New request');
    await brief.click('.message button', 'Edit');
    const grill = await browser.page(t, await pages.round('edges', { ...questions('a'), settled }));
    await grill.click('.settled .veto input');
    const seen = new Set<string>();
    for (const page of [brief, grill]) {
      await page.eval(measureColors);
      await page.eval(() => {
        const boxes = ['editor', 'panel', 'chrome', 'hover', 'selected'].map((name) => `<div style="background: var(--${name})">`);
        document.body.insertAdjacentHTML('beforeend', [...boxes, '<div class="conn-banner">', '<div class="update-banner">', '<div id="attention">']
          .map((box) => `${box}<button>On ${box.replace(/[<>"]/g, '')}</button><textarea></textarea></div>`).join(''));
      });
      for (const scheme of ['light', 'dark']) {
        const edges = await page.eval((theme) => {
          document.documentElement.style.colorScheme = theme;
          return [...document.querySelectorAll<HTMLElement>('button, textarea, select, input[type=text]')].filter((e) => e.getClientRects().length > 0).flatMap((e) => {
            const framed = e.matches('.message textarea') ? e.closest('.message')! : e;
            const { borderTopColor: color, borderTopWidth: width } = getComputedStyle(framed);
            const isFramed = width !== '0px' && color !== 'rgba(0, 0, 0, 0)';
            const name = e.matches('.message textarea') ? 'message' : e.localName === 'select' ? 'select' : e.className || e.textContent || e.localName;
            return isFramed ? [[name, contrast(color, framed.parentElement)] as const] : [];
          });
        }, scheme);
        for (const [name, ratio] of edges) {
          seen.add(name);
          assert.ok(ratio >= 3, `${scheme}: the edge of "${name}" has ${ratio.toFixed(2)}`);
        }
        const frames = await page.eval(() => [...document.querySelectorAll('.item, .question, .option:not(:has(:checked))')].map((e) => contrast(getComputedStyle(e).borderTopColor, e.parentElement)));
        assert.ok(frames.length > 1 && Math.max(...frames) < 2, `${scheme}: ${frames}`);
      }
    }
    for (const name of ['message', 'select', 'veto-reason', 'textarea', 'next-open']) assert.ok(seen.has(name), `${name} is not among ${[...seen]}`);
  });

  test('a picked option has an edge of two pixels that stands out and moves nothing', async (t) => {
    const pages = await startPages(t);
    const [brief, grill] = [await pages.brief('picked', workstream('a', questions('q', 'r'))), await pages.round('picked', questions('a', 'b'))];
    for (const url of [brief, grill]) {
      const page = await browser.page(t, url);
      await page.eval(measureColors);
      const look = () => page.eval(() => {
        const option = document.querySelector('.option')!;
        const text = option.querySelector('span')!.getBoundingClientRect();
        const { borderTopColor: color, borderTopWidth: width, boxShadow } = getComputedStyle(option);
        const inner = boxShadow.startsWith(color) && boxShadow.includes('inset') ? parseFloat(boxShadow.split(' ').at(-2)!) : 0;
        const { height } = option.getBoundingClientRect();
        return { edge: parseFloat(width) + inner, place: [text.x, text.y + scrollY, height], ratios: [contrast(color, option.parentElement), contrast(color, option)] };
      });
      const open = await look();
      await page.click('.option input');
      for (const scheme of ['light', 'dark']) {
        await page.eval((theme) => { document.documentElement.style.colorScheme = theme; }, scheme);
        const picked = await look();
        assert.equal(picked.edge, 2);
        assert.deepEqual(picked.place, open.place);
        assert.ok(Math.min(...picked.ratios) >= 7, `${scheme}: ${picked.ratios}`);
      }
    }
  });

  test('a pressed control gets a darker fill at once and moves nothing', async (t) => {
    const pages = await startPages(t);
    const brief = await browser.page(t, await pages.brief('press', workstream('a', questions('q'))));
    const grill = await browser.page(t, await pages.round('press', questions('a')));
    await grill.click('.option input');
    for (const [page, controls] of [
      [brief, ['.next-open', '#send .primary', '.explain', 'button.waiting', '#pages a', '#header-icons > *', '.option', '.item > summary', '#drawer a']],
      [grill, ['.actions .primary', '.explain', '.ending .danger', '.option', '.question > summary', '#drawer a']],
    ] as const) {
      await page.eval(measureColors);
      const look = (selector: string) => page.eval((s) => {
        const { x, y, width, height } = document.querySelector(s)!.getBoundingClientRect();
        return { fill: fillOf(s), place: [x, y, width, height] };
      }, selector);
      for (const scheme of ['light', 'dark']) {
        await page.eval((theme) => { document.documentElement.style.colorScheme = theme; }, scheme);
        for (const control of controls) {
          await page.eval((s) => document.querySelector(s)!.scrollIntoView({ block: 'center', behavior: 'instant' }), control);
          await page.eval(() => document.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); }, { capture: true, once: true }));
          const { release } = await page.drag(control, control, { steps: 1, hold: true });
          const pressed = await look(control);
          await page.eval((s) => document.querySelector(s)!.classList.add('was-pressed'), control);
          await release();
          await page.eval(() => document.querySelector('.was-pressed')!.classList.remove('was-pressed'));
          const hovered = await look(control);
          assert.deepEqual(pressed.place, hovered.place, control);
          assert.ok(pressed.fill < hovered.fill * 0.9, `${scheme}: ${control} goes from ${hovered.fill} to ${pressed.fill}`);
        }
      }
    }
  });

  test('on a phone a press darkens the button, and no option or heading, where a finger lands to scroll', async (t) => {
    const pages = await startPages(t);
    for (const url of [await pages.brief('finger', workstream('a', questions('a', 'b'))), await pages.round('finger', questions('a', 'b'))]) {
      const page = await browser.page(t, url, { width: 390, touch: true });
      await page.eval(measureColors);
      for (const [control, isDarker] of [['.explain', true], ['.option', false], [':is(.item, .question) > summary', false]] as const) {
        const rest = await page.eval((s) => fillOf(s), control);
        const { release } = await page.drag(control, control, { steps: 1, hold: true });
        assert.equal(await page.eval((s) => document.querySelector(s)!.matches(':active'), control), true);
        assert.equal(await page.eval((s) => fillOf(s), control) < rest * 0.9, isDarker, control);
        await release();
      }
    }
  });

  test('the option weighs more than "Recommended"', async (t) => {
    const pages = await startPages(t);
    for (const url of [await pages.brief('weight', workstream('a', questions('q'))), await pages.round('weight', questions('a'))]) {
      const page = await browser.page(t, url);
      await page.eval(measureColors);
      const [option, advice] = await page.eval(() => [document.querySelector('.recommended')!.parentElement!, document.querySelector('.recommended')!].map((e) => {
        const { fontWeight, fontSize, color } = getComputedStyle(e);
        return { weight: Number(fontWeight), size: parseFloat(fontSize), ratio: contrast(color, e) };
      }));
      assert.deepEqual([option.weight, advice.weight], [500, 500]);
      assert.ok(option.size > advice.size && option.ratio > advice.ratio * 1.2, JSON.stringify([option, advice]));
      assert.ok(advice.ratio >= 4.5);
    }
  });

  test('a picture opens in full in a new tab, and one that does not load shows its label', async (t) => {
    const pages = await startPages(t);
    const folder = mkdtempSync(join(tmpdir(), 'browser-pictures-'));
    t.after(() => rmSync(folder, { recursive: true, force: true }));
    const image = join(folder, 'after.png');
    writeFileSync(image, png(1200, 900, 1));
    const url = await pages.round('picture', questions('a'));
    const page = await browser.page(t, url);
    const broken = page.fault('api/picture', 500, Infinity);
    await pages.round('picture', { questions: [{ ...question('b'), context: [{ image, label: 'After' }] }] });
    await broken.hit();
    await page.until(() => document.querySelector<HTMLImageElement>('.picture img')!.complete, true);
    assert.deepEqual(await page.texts('.picture figcaption'), ['After']);
    const link = await page.eval(() => {
      const a = document.querySelector<HTMLAnchorElement>('.picture a')!;
      return [a.target, a.href === a.querySelector('img')!.src];
    });
    assert.deepEqual(link, ['_blank', true]);
  });

  test('a picture fits the window, takes its space before it loads and is never larger than it is', async (t) => {
    const pages = await startPages(t);
    const folder = mkdtempSync(join(tmpdir(), 'browser-pictures-'));
    t.after(() => rmSync(folder, { recursive: true, force: true }));
    const picture = (label: string, content: Buffer) => {
      const image = join(folder, `${label}.png`);
      writeFileSync(image, content);
      return { image, label };
    };
    const lying = png(1, 1, 1);
    lying.writeUInt32BE(0xffffffff, 20);
    const tall = picture('tall', png(300, 3000, 1));
    const small = picture('small', png(40, 30, 1));
    const context = [tall, small, picture('lying', lying)];
    const boxes = (page: Page) => page.eval(() =>
      [...document.querySelectorAll<HTMLImageElement>('.picture img')].map((img) => [img.alt, img.clientWidth, img.clientHeight]));
    const loaded = (page: Page) => page.until(() =>
      [...document.querySelectorAll<HTMLImageElement>('.picture img')].every((img) => img.complete), true);
    // 422 is half of the 844 pixels that the window is high.
    const [tallBox, smallBox, lyingBox] = [['tall', 300, 422], ['small', 40, 30], ['lying', 1, 422]];

    const grill = await browser.page(t, await pages.round('sizes', questions('a')));
    const held = grill.fault('api/picture', 'hold', Infinity);
    await pages.round('sizes', { questions: [{ ...question('b'), context }] });
    await until(() => boxes(grill), [tallBox, smallBox, lyingBox]);
    held.end();
    await loaded(grill);
    assert.deepEqual(await boxes(grill), [tallBox, smallBox, lyingBox]);

    const brief = await browser.page(t, await pages.brief('sizes-desk', workstream('a', {
      images: [tall],
      actions: [{ id: 'send', text: 'Send it.', images: [small] }],
      concerns: [{ id: 'risk', level: 'low', title: 'Risk', proposal: 'Wait.', images: [small] }],
    })));
    await loaded(brief);
    assert.deepEqual(await boxes(brief), [smallBox, smallBox, tallBox]);
    assert.deepEqual(await brief.texts('.workstream > .figures figcaption'), ['tall']);
    assert.deepEqual(await brief.texts('.item figcaption'), ['small', 'small']);
  });

  test('what waits comes before what explains, and no answer moves the picture of a workstream', async (t) => {
    const pages = await startPages(t);
    const folder = mkdtempSync(join(tmpdir(), 'browser-pictures-'));
    t.after(() => rmSync(folder, { recursive: true, force: true }));
    const image = join(folder, 'page.png');
    writeFileSync(image, png(390, 700, 1));
    const images = [{ image, label: 'The page' }];
    const items = { ...threeKinds, settled, images };
    const url = await pages.brief('order', workstream('a', items), workstream('b', { images, settled }));
    const order = (page: Page) => page.eval(() =>
      [...document.querySelectorAll('.top h1, .tally, .summary, .requests, .headline, .workstream > .figures, .item, .settled')]
        .map((e) => ({ name: e.classList[0] ?? e.tagName, top: e.getBoundingClientRect().top }))
        .sort((x, y) => x.top - y.top).map(({ name }) => name).join(' '));
    const waits = 'H1 tally summary requests headline item item item item item figures settled';
    for (const options of [{ width: 390, touch: true }, { width: 1280 }]) {
      const page = await browser.page(t, `${url}#a`, options);
      assert.equal(await order(page), waits);
      await page.click('#drawer-toggle, [id="b/tab"]');
      if (options.touch) await page.click('[id="b/tab"]');
      await page.until(() => document.getElementById('b/heading') !== null, true);
      assert.equal(await order(page), 'H1 tally summary requests headline figures settled', 'nothing waits there');
    }
    const page = await browser.page(t, `${url}#a`, { width: 390, touch: true });
    await page.eval(() => document.querySelector('.workstream > .figures')!.scrollIntoView({ block: 'center', behavior: 'instant' }));
    const place = () => page.eval(() => Math.round(document.querySelector('.workstream > .figures')!.getBoundingClientRect().top));
    const before = await place();
    for (const choice of picksOfAll) await page.eval((id) => document.getElementById(id)!.click(), `a/${choice}`);
    await until(() => page.texts('.tally .nothing'), ['Nothing waits on you']);
    await until(async () => (await page.texts('.item > .saved')).filter((text) => text === 'Saved').length, 5);
    assert.equal(await place(), before, 'the last item is answered');
    await page.click('.primary');
    await until(() => page.eval(() => document.querySelectorAll('.item[data-state=sent]').length), 5);
    assert.equal(await order(page), waits, 'every answer is sent');
    await page.reload();
    assert.equal(await order(page), waits, 'after a reload');
  });

  test('two tall pictures share a row, and any other takes at most half the height of the screen', async (t) => {
    const pages = await startPages(t);
    const folder = mkdtempSync(join(tmpdir(), 'browser-pictures-'));
    t.after(() => rmSync(folder, { recursive: true, force: true }));
    const picture = (label: string, width: number, height: number) => {
      const image = join(folder, `${label}.png`);
      writeFileSync(image, png(width, height, 1));
      return { image, label };
    };
    const [tall, wide] = [[390, 844], [1280, 800]].map(([w, h]) => ['one', 'two', 'three'].map((name) => picture(`${name} ${w}`, w, h)));
    const asked = { questions: [
      { ...question('pair'), context: [tall[0], { ...tall[1], label: 'A name that takes more than one line' }] }, { ...question('wide'), context: wide.slice(0, 2) },
      { ...question('mixed'), context: [tall[0], wide[0]] }, { ...question('three'), context: tall }, { ...question('alone'), context: [tall[0]] },
    ] };
    const urls = [await pages.round('pairs', asked), await pages.brief('pairs-desk', workstream('a', asked))];
    // For each question its rows, with how many pictures share each, and the height of the highest picture.
    const seen = (page: Page) => page.eval(() => [...document.querySelectorAll('.figures')].map((list) => {
      const boxes = [...list.querySelectorAll('img')].map((img) => img.getBoundingClientRect());
      const rows = Map.groupBy([...list.children], (e) => Math.round(e.getBoundingClientRect().top));
      return { rows: [...rows.values()].map((row) => row.length), tops: new Set(boxes.map((box) => Math.round(box.top))).size, height: Math.round(Math.max(...boxes.map((box) => box.height))) };
    }));
    for (const url of urls) {
      const phone = await browser.page(t, url, { width: 390, touch: true });
      const onPhone = await seen(phone);
      assert.deepEqual(onPhone.map(({ rows }) => rows), [[2], [1, 1], [1, 1], [2, 1], [1]]);
      assert.equal(onPhone[0].tops, 1, 'also when one name wraps');
      assert.ok(onPhone[0].height > 300 && onPhone[0].height < 422, `both of a pair show in full: ${onPhone[0].height}`);
      assert.ok(onPhone.slice(1).every(({ height }) => height <= 422), `half of the 844 pixels: ${JSON.stringify(onPhone)}`);
      assert.equal(await phone.eval(() => document.documentElement.scrollWidth), 390);
      const desktop = await seen(await browser.page(t, url, { width: 1280 }));
      assert.deepEqual(desktop[0], { rows: [2], tops: 1, height: 591 });
      assert.ok(desktop.slice(1).every(({ height }) => height <= 422), `half of the 844 pixels: ${JSON.stringify(desktop)}`);
    }
  });

  /** Writes a sound and a video, and gives the entries that show them. */
  function soundAndVideo(t: TestContext) {
    const folder = mkdtempSync(join(tmpdir(), 'browser-media-'));
    t.after(() => rmSync(folder, { recursive: true, force: true }));
    const [audio, video] = [join(folder, 'mix.wav'), join(folder, 'motion.mp4')];
    writeFileSync(audio, wav(30));
    writeFileSync(video, MP4);
    return { sound: { audio, label: 'The mix, in stereo' }, film: { video, label: 'The motion' }, folder };
  }

  test('a sound and a video wait for the user under their label, and keep their place while they load', async (t) => {
    const pages = await startPages(t);
    const { sound, film, folder } = soundAndVideo(t);
    const image = join(folder, 'after.png');
    writeFileSync(image, png(390, 844, 1));
    const media = [sound, film, { image, label: 'After' }];
    const urls = [
      await pages.brief('media', workstream('a', {
        images: [film],
        actions: [{ id: 'hear', text: 'Listen.', images: media }],
        concerns: [{ id: 'risk', level: 'low', title: 'Risk', proposal: 'Wait.', images: [sound] }],
        questions: [{ ...question('b'), context: media }],
      })),
      await pages.round('media', { questions: [{ ...question('b'), context: media }] }),
    ];
    const players = (page: Page) => page.eval(() => [...document.querySelectorAll<HTMLMediaElement>('audio, video')].map((e) => {
      const { width, height } = e.getBoundingClientRect();
      const label = e.closest('figure')!.querySelector('figcaption')!.textContent;
      return { kind: e.localName, label, named: e.ariaLabel === label, controls: e.controls, inline: e.hasAttribute('playsinline'), auto: e.autoplay, width, height: Math.round(height) };
    }));
    const states = (page: Page) => page.eval(() => [...document.querySelectorAll<HTMLMediaElement>('audio, video')].map((e) =>
      [e.readyState > 0, e.error, e.paused, e.currentTime]));
    for (const url of urls) {
      for (const width of [320, 1280]) {
        const shown = await browser.page(t, url, { width, touch: width === 320 });
        await until(async () => (await states(shown)).every(([hasLength, error]) => hasLength && error === null), true);
        const loaded = await players(shown);
        assert.deepEqual(loaded.map(({ kind }) => kind), url === urls[0] ? ['audio', 'video', 'audio', 'video', 'audio', 'video'] : ['audio', 'video']);
        for (const { kind, label, named, controls, inline, auto, width: wide, height } of loaded) {
          assert.deepEqual([label, named, controls, inline, auto], [kind === 'audio' ? sound.label : film.label, true, true, kind === 'video', false]);
          assert.ok(wide >= 200 && wide <= width, `${kind} is ${wide} wide`);
          if (kind === 'video') assert.equal(height, Math.round(wide * 180 / 320));
        }
        assert.equal(await shown.eval(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0);
        assert.ok((await states(shown)).every(([, , paused, time]) => paused && time === 0), 'nothing plays by itself');
        const held = shown.fault('api/picture', 'hold', Infinity);
        await shown.reload();
        await held.hit();
        await until(() => players(shown), loaded);
        assert.ok((await states(shown)).every(([hasLength]) => !hasLength), 'nothing has loaded');
        held.end();
      }
    }
  });

  test('what plays goes on through a push, other words and a new round', async (t) => {
    const pages = await startPages(t);
    const { sound, film, folder } = soundAndVideo(t);
    const image = join(folder, 'after.png');
    writeFileSync(image, png(300, 200, 1));
    const picture = { image, label: 'After' };
    const start = async (page: Page, selector: string) => {
      // Chrome plays a sound only on a page that he has touched.
      await page.click('h1');
      await page.eval(async (selector) => {
        const player = document.querySelector<HTMLMediaElement>(selector)!;
        const heard: string[] = [];
        for (const type of ['pause', 'emptied', 'seeking', 'ended']) player.addEventListener(type, () => heard.push(type));
        Object.assign(window, { __player: player, __heard: heard });
        await player.play();
      }, selector);
    };
    const goesOn = async (page: Page, what: string) => {
      const at = () => page.eval(() => {
        const { __player: player, __heard: heard } = window as any;
        return { isShown: player.isConnected && player.checkVisibility(), paused: player.paused, heard: [...heard], time: player.currentTime };
      });
      const { time } = await at();
      await until(async () => (await at()).time > time + 0.2, true);
      const { time: _, ...rest } = await at();
      assert.deepEqual(rest, { isShown: true, paused: false, heard: [] }, what);
    };

    const push = (text: string, images: object[], extra = {}) => pages.brief('playing', workstream('a', {
      images: [film], actions: [{ id: 'hear', text, images }], ...extra,
    }));
    const page = await browser.page(t, await push('Listen.', [sound]));
    const says = (text: string) => until(async () => (await page.texts('.item > summary')).some((line) => line.includes(text)), true);
    await start(page, '.item audio');
    await push('Listen.', [sound], { headline: 'More came.' });
    await until(() => page.texts('.headline'), ['More came.']);
    await goesOn(page, 'the same item in a new brief');
    await push('Listen to it.', [picture, { ...film, label: 'Another film' }, sound], { concerns: [{ id: 'risk', level: 'low', title: 'Risk', proposal: 'Wait.' }] });
    await says('Listen to it.');
    await goesOn(page, 'an item with other words and a picture before the sound');
    await push('Listen to it.', [film, sound]);
    await until(() => page.eval(() => document.querySelectorAll('.item img').length), 0);
    await goesOn(page, 'an entry before the sound goes');
    await page.eval(() => (window as any).__player.pause());

    await start(page, '.workstream > .figures video');
    await pages.brief('playing', workstream('a', { images: [film], headline: 'Nothing waits.' }));
    await until(() => page.texts('.headline'), ['Nothing waits.']);
    await goesOn(page, 'the video of a card whose last item goes');

    const ask = (id: string) => ({ questions: [{ ...question(id), context: [sound] }] });
    const grill = await browser.page(t, await pages.round('playing', ask('one')));
    await start(grill, 'audio');
    await pages.round('playing', ask('two'));
    await until(() => grill.eval(() => document.querySelectorAll('audio').length), 2);
    await goesOn(grill, 'a new round');
  });

  test('a sound that two items share stays with the item where it plays', async (t) => {
    const pages = await startPages(t);
    const { sound } = soundAndVideo(t);
    const push = (words: string, ids = ['one', 'two']) => pages.brief('shared', workstream('a', {
      actions: ids.map((id) => ({ id, text: `${words} ${id}.`, images: [sound] })),
    }));
    const page = await browser.page(t, await push('Hear'));
    await page.click('h1');
    await page.eval(async () => {
      const [first, second] = document.querySelectorAll('audio');
      first.currentTime = 5;
      second.currentTime = 20;
      await second.play();
    });
    const players = () => page.eval(() => [...document.querySelectorAll('audio')].map((e) =>
      [e.closest<HTMLElement>('.item')!.dataset.answer, e.paused, Math.floor(e.currentTime / 5) * 5]));
    const both = [['a/one', true, 5], ['a/two', false, 20]];
    await until(players, both);
    await push('Hear again');
    await until(async () => (await page.texts('.item > summary')).filter((line) => line.includes('Hear again')).length, 2);
    assert.deepEqual(await players(), both);
    await push('Hear once more', ['two']);
    await until(async () => (await page.texts('.item > summary')).map((line) => line.includes('Hear once more')), [true]);
    assert.deepEqual(await players(), both.slice(1));
  });

  test('a sound pauses at its place when its item folds, by hand or by Submit', async (t) => {
    const pages = await startPages(t);
    const { sound } = soundAndVideo(t);
    const brief = await browser.page(t, await pages.brief('folds', workstream('a', { actions: [{ id: 'hear', text: 'Listen.', images: [sound] }] })));
    const grill = await browser.page(t, await pages.round('folds', { questions: [{ ...question('one'), context: [sound] }] }));
    for (const [page, item] of [[brief, '.item'], [grill, '.question']] as const) {
      const play = async (from: number) => {
        await page.click('h1');
        await page.eval(async (from) => {
          const player = document.querySelector('audio')!;
          player.currentTime = from;
          await player.play();
        }, from);
      };
      const state = () => page.eval(() => {
        const { paused, currentTime } = document.querySelector('audio')!;
        return { paused, isShown: document.querySelector('audio')!.checkVisibility(), place: Math.floor(currentTime / 5) * 5 };
      });
      await play(10);
      assert.deepEqual(await state(), { paused: false, isShown: true, place: 10 });
      await page.click(`${item} > summary`);
      await until(state, { paused: true, isShown: false, place: 10 });
      await page.click(`${item} > summary`);
      await until(state, { paused: true, isShown: true, place: 10 });

      await play(20);
      await page.click(`${item} input`);
      await page.click('.primary');
      await until(state, { paused: true, isShown: false, place: 20 });
      if (page === grill) {
        await page.click('.fold');
        await page.click(`${item} > summary`);
        await until(state, { paused: true, isShown: true, place: 20 });
        await play(5);
        await page.click('.fold');
        await until(state, { paused: true, isShown: false, place: 5 });
      }
    }
  });

  test('a brief draws from a server that is older than pictures', async (t) => {
    const pages = await startPages(t);
    const context = [{ label: 'The rule', code: 'x' }];
    const brief = (id: string) => pages.brief('older', workstream(id, {
      questions: [{ ...decision.questions[0], context }],
      actions: [{ id: 'send', text: 'Send it.' }],
      concerns: [{ id: 'risk', level: 'low', title: 'Risk', proposal: 'Wait.' }],
    }));
    // In place before the page asks for its first view, because one that is still on its way can bring the next brief.
    const page = await browser.page(t, await brief('now'), {
      before: () => {
        const real = window.fetch;
        window.fetch = async (...args) => {
          const res = await real(...args);
          if (!String(args[0]).endsWith('api/view') || !(window as any).__isOlder) return res;
          const view = await res.json();
          return Response.json({ ...view, contexts: { 'later/gate': view.contexts['later/gate'] } });
        };
      },
    });
    await page.eval(() => { (window as any).__isOlder = true; });
    await brief('later');
    await until(() => page.texts('[aria-labelledby="later/heading"] .item h4'), ['Send it.', 'Gate?', 'Risk']);
    assert.deepEqual(await page.texts('.item figcaption'), ['The rule']);
  });

  test('the focus on the fold goes to the workstream on the page when the last done one leaves it', async (t) => {
    const pages = await startPages(t);
    const [a, b] = ['a', 'b'].map((id) => workstream(id, decision));
    const page = await browser.page(t, await pages.brief('undone', a, { ...b, status: 'done' }));
    await page.click('#done summary');
    await pages.brief('undone', a, b);
    await page.until(() => document.querySelector('#done') === null, true);
    await page.until(focused, 'a/tab');
  });

  test('a brief draws from a server that is older than vetoes, and offers no answer that the server would drop', async (t) => {
    const pages = await startPages(t);
    const brief = (id: string) => pages.brief('older-veto', workstream(id, { ...decision, settled }));
    // In place before the page asks for its first view, because one that is still on its way can bring the next brief.
    const page = await browser.page(t, await brief('now'), {
      before: () => {
        const real = window.fetch;
        window.fetch = async (...args) => {
          const res = await real(...args);
          if (!String(args[0]).endsWith('api/view') || !(window as any).__isOlder) return res;
          const { links: { explain, veto, star, later, ...links }, starred, later: putOff, ...view } = await res.json();
          return Response.json({ ...view, links });
        };
      },
    });
    assert.equal((await page.texts('[aria-pressed]')).length, 3);
    await page.eval(() => { (window as any).__isOlder = true; });
    await brief('later');
    await until(() => page.texts('.workstream h2'), ['later']);
    assert.deepEqual([await page.texts('[aria-pressed]'), await vetoes(page)], [[], []]);
    await page.click('[id="later/gate/Yes"]');
    await until(() => label(page), ['Submit 1 answer']);
  });

  const pastFold = '.workstream:not([hidden]) .past';
  const pastEntries = async (page: Page) => (await page.texts(`${pastFold} > ul > li`)).map((text) => text.replace(/^.*?[AP]M /, ''));

  test('past answers stay folded, load when the user opens them, and keep up with each push and device', async (t) => {
    const pages = await startPages(t);
    const gate = (text: string) => ({ questions: [{ ...decision.questions[0], question: text }] });
    const brief = (extra: object) => pages.brief('past', workstream('a', extra), workstream('b', { ...gate('Other?'), settled }));
    const url = await brief({ ...gate('First?'), settled });
    const [mine, other] = await Promise.all([browser.page(t, url), browser.page(t, url, { width: 390 })]);
    assert.deepEqual(await mine.texts('.past'), []);
    await mine.click('[id="a/gate/No"]');
    await mine.click(vetoBox);
    await mine.type('it fires');
    await mine.click('#send .primary');
    await until(() => other.texts('.item[data-state=sent] .state'), ['✓ Sent: No']);
    assert.deepEqual(await other.texts('.past'), [], 'the brief itself shows what was sent');

    await brief({ ...gate('Second?'), settled: [settled[1]] });
    for (const page of [mine, other]) {
      await until(() => page.texts('.past'), ['Past answers 2']);
      await page.click('.past > summary');
      await until(() => pastEntries(page), ['First? Your answer No', 'Drop the retry It never fires. Your answer Vetoed it fires']);
    }
    await mine.click('[id="a/gate/Yes"]');
    await mine.click('#send .primary');
    await until(() => other.texts('.item[data-state=sent] .state'), ['✓ Sent: Yes']);
    await mine.click('#overall-notes');
    await mine.type('half');
    await mine.eval(() => (document.activeElement as HTMLTextAreaElement).setSelectionRange(2, 2));
    await brief({});
    for (const page of [mine, other]) {
      await until(async () => (await pastEntries(page))[0], 'Second? Your answer Yes');
      assert.equal((await pastEntries(page)).length, 3);
      assert.deepEqual(await page.texts('.past > summary'), ['Past answers 3']);
    }
    assert.deepEqual([await mine.eval(focused), await mine.eval(caret), await mine.value('#overall-notes')], ['overall-notes', 2, 'half']);
    await mine.eval(() => { location.hash = 'b'; });
    await until(() => mine.texts('.workstream h2'), ['b']);
    assert.deepEqual(await mine.texts('.past'), [], 'equal ids in another workstream are not mixed in');
  });

  test('past answers that do not load say so, and load with the next push', async (t) => {
    const pages = await startPages(t);
    const brief = (extra: object) => pages.brief('past-lost', workstream('a', extra));
    const page = await browser.page(t, await brief(decision));
    await page.click('[id="a/gate/Yes"]');
    await page.click('#send .primary');
    await until(() => page.texts('.item[data-state=sent] .state'), ['✓ Sent: Yes']);
    await brief({});
    const lost = page.fault('api/past', 'lost-request', Infinity);
    await page.click('.past > summary');
    await until(() => page.texts('.past > p'), ['Not loaded: no connection']);
    lost.end();
    await brief({ headline: 'Moved on.' });
    await until(() => pastEntries(page), ['Gate? Your answer Yes']);
    assert.deepEqual(await page.texts('.past > p'), []);
  });

  test('a push that adds a past answer does not move what the user reads', async (t) => {
    const pages = await startPages(t);
    const many = Array.from({ length: 30 }, (_, i) => ({ ...decision.questions[0], id: `q${i}`, question: `Number ${i}?` }));
    const brief = (questions: object[]) => pages.brief('past-scroll', workstream('a', { questions }));
    const url = await brief(many);
    const [mine, other] = await Promise.all([browser.page(t, url), browser.page(t, url)]);
    for (const { id } of many) await mine.click(`[id="a/${id}/Yes"]`);
    await mine.click('#send .primary');
    const all30 = async (what: string, count: () => Promise<number>) => {
      try {
        await until(count, 30);
      } catch {
        const bars = await Promise.all([mine, other].map(async (page) => (await page.texts('#send')).join(' ')));
        assert.fail(`${what}: ${await count()} of 30. #send of the page that submits: "${bars[0]}", of the other: "${bars[1]}"`);
      }
    };
    await all30('the other page shows the answers as sent', async () => (await other.texts('.item[data-state=sent]')).length);
    await brief(decision.questions);
    await mine.click('.past > summary');
    await all30('the past answers load', async () => (await pastEntries(mine)).length);
    const top = () => mine.eval(() => {
      const li = [...document.querySelectorAll('.past > ul > li')].find((e) => e.textContent!.includes('Number 15?'))!;
      return Math.round(li.getBoundingClientRect().top);
    });
    await mine.eval(() => [...document.querySelectorAll('.past > ul > li')].find((e) => e.textContent!.includes('Number 15?'))!
      .scrollIntoView({ block: 'center', behavior: 'instant' }));
    const before = await top();
    await other.click('[id="a/gate/Yes"]');
    await other.click('#send .primary');
    await until(() => other.texts('.item[data-state=sent] .state'), ['✓ Sent: Yes']);
    await brief([]);
    await until(async () => (await pastEntries(mine)).length, 31);
    await until(async () => Math.abs(await top() - before) <= 1, true);
  });

  test('a brief draws from a server that is older than past answers and handoffs', async (t) => {
    const pages = await startPages(t);
    const brief = (extra: object) => pages.brief('older-past', workstream('now', { status: 'done', handoff: import.meta.filename, ...extra }));
    const page = await browser.page(t, await brief(decision));
    // Installed before the second brief so no queued load from its events can fetch brief 3 unstripped.
    await page.eval(() => {
      const real = window.fetch;
      window.fetch = async (...args) => {
        const res = await real(...args);
        if (!String(args[0]).endsWith('api/view')) return res;
        const view = await res.json();
        if (view.n < 3) return Response.json(view);
        (window as any).stripped = view.workstreams.map((ws: any) => [Boolean(ws.past), Boolean(ws.handoff)]);
        return Response.json({ ...view, workstreams: view.workstreams.map(({ past, handoff, ...ws }: any) => ws) });
      };
    });
    await page.click('[id="now/gate/Yes"]');
    await page.click('#send .primary');
    await until(() => page.texts('.item[data-state=sent] .state'), ['✓ Sent: Yes']);
    await brief({});
    await until(() => page.texts('.past'), ['Past answers 1']);
    await page.click('.past > summary');
    await until(() => pastEntries(page), ['Gate? Your answer Yes']);
    assert.equal((await page.texts('.handoff')).length, 1);
    await brief({ headline: 'Older server.' });
    await until(() => page.texts('.headline'), ['Older server.']);
    assert.deepEqual(await page.eval(() => (window as any).stripped), [[true, true]]);
    assert.deepEqual([await page.texts('.past'), await page.texts('.handoff')], [[], []]);
  });

  test('a done workstream links its handoff, and copies a prompt that names it', async (t) => {
    const pages = await startPages(t);
    const page = await browser.page(t, await pages.brief('handoff', workstream('a', { status: 'done', handoff: import.meta.filename })), { width: 390 });
    const [link] = await page.eval(() =>
      [...document.querySelectorAll<HTMLAnchorElement>('.handoff a')].map((a) => ({ href: a.href, target: a.target, rel: a.rel })),
    );
    assert.deepEqual([link.target, link.rel], ['_blank', 'noreferrer']);
    assert.match(await (await fetch(link.href)).text(), /a done workstream links its handoff/);
    await page.eval(() => {
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text: string) => { (window as any).copied = text; } } });
    });
    await page.click('.handoff button', 'Copy prompt for next agent');
    await until(() => page.texts('.handoff button'), ['Copy file path', 'Copied']);
    const prompt = await page.eval(() => (window as any).copied as string);
    assert.ok(prompt.startsWith(`Read the handoff at ${import.meta.filename} and carry out the work`), prompt);
    assert.match(prompt, /workstream “a”/);
  });

  test('"Go to session" on a brief focuses the agent pane, reports gone panes, and hides without a pane', async (t) => {
    const pages = await startPages(t);
    const bin = mkdtempSync(join(tmpdir(), 'browser-pane-'));
    t.after(() => rmSync(bin, { recursive: true, force: true }));
    const calls = join(bin, 'calls.log');
    const herdr = join(bin, 'herdr-app');
    writeFileSync(herdr, `#!/bin/sh\necho "$*" >> "${calls}"\nexit 0\n`);
    chmodSync(herdr, 0o755);
    const pane = { host: 'herdr', id: 't42', label: 'Herdr t42', bin: herdr, raise: ['-b', 'dev.herdr.app'] };

    const url = await pages.briefWith('go-brief', { agentPane: pane }, workstream('a', decision));
    const [desktop, mobile] = await Promise.all([browser.page(t, url), browser.page(t, url, { width: 390 })]);
    for (const page of [desktop, mobile]) {
      assert.deepEqual(await page.texts('.top .pane'), ['Agent pane: Herdr t42 Go to session']);
    }
    await desktop.click('.top .pane .go');
    await until(() => (existsSync(calls) ? readFileSync(calls, 'utf8').trim() : ''), 'do agent.focus --terminal t42');
    assert.deepEqual(await desktop.texts('.top .pane .go'), ['Go to session']);

    writeFileSync(herdr, '#!/bin/sh\nexit 1\n');
    await mobile.click('.top .pane .go');
    await until(() => mobile.texts('.top .pane .go'), ['That pane is gone']);

    // Pushing without a pane hides the button without disturbing typing or caret.
    await desktop.click('[id="a/gate/notes"]');
    await desktop.type('half');
    await desktop.eval(() => (document.activeElement as HTMLTextAreaElement).setSelectionRange(2, 2));
    await pages.brief('go-brief', workstream('a', { ...decision, headline: 'Headless.' }));
    await until(() => desktop.texts('.headline'), ['Headless.']);
    assert.deepEqual(await desktop.texts('.top .pane'), []);
    await until(() => mobile.texts('.top .pane'), []);
    await desktop.type('X');
    assert.deepEqual([await desktop.eval(focused), await desktop.value('[id="a/gate/notes"]'), await desktop.eval(caret)], ['a/gate/notes', 'haXlf', 3]);
  });

  test('on a phone each session that runs in Herdr has a button that copies its address, and nothing moves when its words change', async (t) => {
    const pages = await startPages(t);
    const agentPane = { host: 'herdr', id: 't5', label: 'Herdr t5', bin: '/x/herdr-app', raise: ['-b', 'x'] };
    const sessions = [['t42', 'Build'], ['t43', 'Ended'], ['F0C2-11', 'In Rex']].map(([address, name]) => ({ terminal: address, name, agent: 'claude' }));
    const url = await pages.briefWith('addresses', { agentPane }, workstream('a', { ...decision, sessions }));
    pages.herdr.snapshot(terminal('t42', tmpdir(), null), terminal('t5', tmpdir(), null), { ...terminal('t43', tmpdir(), null), state: 'finished' });
    const open = (touch: boolean, width = 390) => browser.page(t, url, {
      width, touch,
      before: () => {
        // Over plain HTTP a page gets no clipboard, and the copy goes through a selected field.
        Object.defineProperty(window, 'isSecureContext', { value: false });
        document.execCommand = () => {
          (window as any).copied = document.querySelector<HTMLTextAreaElement>('body > textarea')!.value;
          return !(window as any).isRefused;
        };
      },
    });
    const [phone, desktop, narrow] = await Promise.all([open(true), open(false), open(true, 320)]);
    for (const page of [phone, desktop]) await page.click('.reference summary', 'Sessions (3)');
    await until(() => phone.texts('.address'), ['Copy t5', 'Copy t42']);
    assert.deepEqual(await phone.texts('.reference li'), ['Build Copy t42 · claude', 'Ended t43 · claude', 'In Rex F0C2-11 · claude']);

    const boxes = () => phone.eval(() => [...document.querySelectorAll('.top .pane, .address, .reference li')].map((el) => {
      const { x, y, width, height } = el.getBoundingClientRect();
      return [x, y + scrollY, width, height];
    }));
    const before = await boxes();
    assert.deepEqual(await phone.eval(() => [...document.querySelectorAll('.address')].map((el) => {
      const { width, height } = el.getBoundingClientRect();
      return width >= 44 && height >= 44;
    })), [true, true]);
    for (const [i, address] of ['t5', 't42'].entries()) {
      await phone.click('.address', `Copy ${address}`);
      await until(async () => (await phone.texts('.address'))[i], 'Copied');
      assert.equal(await phone.eval(() => (window as any).copied), address);
      assert.deepEqual(await boxes(), before);
    }
    await until(() => phone.texts('.address'), ['Copy t5', 'Copy t42']);
    await phone.eval(() => { (window as any).isRefused = true; });
    await phone.click('.address', 'Copy t42');
    await until(async () => (await phone.texts('.address'))[1], 'Failed: the browser did not allow the copy');
    assert.deepEqual(await boxes(), before);

    assert.deepEqual(await desktop.texts('.address'), []);
    assert.deepEqual(await desktop.texts('.reference li'), ['Build t42 · claude', 'Ended t43 · claude', 'In Rex F0C2-11 · claude']);
    pages.herdr.event('finished', 't42');
    await until(() => phone.texts('.address'), ['Copy t5']);
    await until(() => narrow.texts('.address'), ['Copy t5']);
    const top = (page: Page) => page.eval(() => [...document.querySelectorAll('.top :is(h1, .pane, .go, .waiting, .summary, .requests)')].map((el) => {
      const { x, y, width, height } = el.getBoundingClientRect();
      return [x, y + scrollY, width, height];
    }));
    const shown = await Promise.all([phone, narrow].map(top));
    await phone.eval(() => document.querySelector<HTMLElement>('.top .address')!.focus());
    pages.herdr.event('finished', 't5');
    for (const page of [phone, narrow]) await until(() => page.texts('.address'), []);
    assert.deepEqual(await phone.texts('.top .pane'), ['Agent pane: Herdr t5 Go to session']);
    assert.deepEqual(await Promise.all([phone, narrow].map(top)), shown);
    assert.equal(await phone.eval(focused), 'go');
    pages.herdr.event('restarted', 't5');
    for (const page of [phone, narrow]) await until(() => page.texts('.address'), ['Copy t5']);
    assert.deepEqual(await Promise.all([phone, narrow].map(top)), shown);

    await phone.click('.top .address');
    await until(() => phone.texts('.top .address'), ['Failed: the browser did not allow the copy']);
    pages.herdr.event('created', 't6');
    await pages.briefWith('addresses', { agentPane: { ...agentPane, id: 't6', label: 'Herdr t6' } }, workstream('a', { ...decision, sessions }));
    await phone.until(() => document.querySelector('.top .pane')!.textContent!.includes('Herdr t6'), true);
    await until(async () => (await phone.texts('.top .address')).length, 1);
    assert.deepEqual(await phone.texts('.top .address'), ['Copy t6']);
  });

  test('sessions that end together load only the pages that show one of them, and once or twice', async (t) => {
    const pages = await startPages(t);
    const pane = (id: string) => ({ agentPane: { host: 'herdr', id, label: `Herdr ${id}`, bin: '/x/herdr-app', raise: ['-b', 'x'] } });
    const listed = Array.from({ length: 15 }, (_, i) => ({ terminal: `t${i + 1}`, name: `Build ${i + 1}`, agent: 'claude' }));
    const urls = [
      await pages.briefWith('crowd', {}, workstream('a', { ...decision, sessions: listed })),
      await pages.round('one', questions('a'), undefined, pane('t1')),
      await pages.briefWith('others', pane('t30'), workstream('a', { ...decision, sessions: [{ terminal: 't31', name: 'Build', agent: 'claude' }] })),
      await pages.round('other', questions('a'), undefined, pane('t32')),
    ];
    pages.herdr.snapshot(...[...listed.map((s) => s.terminal), 't30', 't31', 't32'].map((address) => terminal(address, tmpdir(), null)));
    const open = await Promise.all(urls.map((url) => browser.page(t, url, { width: 390, touch: true })));
    const [crowd, one, others, other] = open;
    for (const page of [crowd, others]) await page.click('.reference summary');
    await until(async () => (await crowd.texts('.reference .address')).length, 15);
    for (const [page, address] of [[one, 't1'], [other, 't32']] as const) await until(() => page.texts('.session-bar .address'), [`Copy ${address}`]);
    await until(() => others.texts('.address'), ['Copy t30', 'Copy t31']);
    // What the first list and the opening of the pages told has to be over.
    await sleep(3_500);
    for (const page of open) await page.eval(() => performance.clearResourceTimings());
    const asked = () => Promise.all(open.map((page) => page.eval(() => performance.getEntriesByType('resource').length)));

    for (const { terminal: address } of listed) pages.herdr.event('finished', address);
    await until(() => crowd.texts('.address'), []);
    await until(() => one.texts('.address'), []);
    await sleep(3_500);
    const [ofCrowd, ...rest] = await asked();
    assert.ok(ofCrowd >= 1 && ofCrowd <= 2, `${ofCrowd} requests`);
    assert.deepEqual(rest, [1, 0, 0]);
  });

  test('a brief without an agent pane loads cleanly with no "Go to session" button', async (t) => {
    const pages = await startPages(t);
    const page = await browser.page(t, await pages.brief('no-pane', workstream('a', decision)));
    assert.deepEqual(await page.texts('.top .pane'), []);
    assert.deepEqual(await page.texts('.go'), []);
  });

  test('brief notifications respect settings, skip load/self-save/routine pushes, and focus on click', async (t) => {
    const pages = await startPages(t);
    const a = (extra = {}) => workstream('a', { ...decision, ...extra });
    const b = (extra = {}) => workstream('b', { status: 'on-track', ...extra });
    const url = await pages.brief('notify-brief', a(), b());
    const page = await browser.page(t, url);

    const installSpy = (permission: string) => page.eval((perm) => {
      const sent: { title: string; body: string; tag: string; closed: boolean; click(): void }[] = [];
      (window as any).__notifs = sent;
      (window as any).__focused = 0;
      window.focus = () => { (window as any).__focused += 1; };
      let hidden = false;
      (window as any).__setHidden = (v: boolean) => { hidden = v; };
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
      class FakeNotification {
        static permission = perm;
        onclick: (() => void) | null = null;
        #entry: typeof sent[number];
        constructor(title: string, options: { body?: string; tag?: string } = {}) {
          const entry = {
            title,
            body: options.body ?? '',
            tag: options.tag ?? '',
            closed: false,
            click: () => { this.onclick?.(); },
          };
          this.#entry = entry;
          sent.push(entry);
        }
        close() { this.#entry.closed = true; }
      }
      Object.defineProperty(window, 'Notification', { configurable: true, writable: true, value: FakeNotification });
    }, permission);

    const notifs = () => page.eval(() => (window as any).__notifs.map(({ title, body, tag, closed }: any) => ({ title, body, tag, closed })));

    await installSpy('granted');
    assert.deepEqual(await notifs(), [], 'no notification on initial load');

    // User draft save and submit never notify, even if hidden.
    await page.click('[id="a/gate/Yes"]');
    await until(() => page.texts('.item .saved'), ['Saved']);
    await page.click('#send .primary');
    await until(() => page.texts('.item[data-state=sent] .state'), ['✓ Sent: Yes']);
    assert.deepEqual(await notifs(), []);

    // Routine push (headline + settled + panel, no new/updated waiting items) never notifies even when hidden.
    await page.eval(() => (window as any).__setHidden(true));
    await pages.brief('notify-brief', a({
      headline: 'Routine update.',
      settled: [{ id: 's1', decision: 'Keep it simple' }],
      questions: [{ ...decision.questions[0], panel: [{ name: 'peer', answer: 'Yes' }] }],
    }), b());
    await until(() => page.texts('.headline'), ['Routine update.']);
    assert.deepEqual(await notifs(), []);

    // Visible tab on the same workstream does not notify on a new item in that workstream.
    await page.eval(() => (window as any).__setHidden(false));
    await pages.brief('notify-brief', a({ actions: [{ id: 'act1', text: 'Do act1.' }] }), b());
    await until(() => page.texts('.item h4'), ['Do act1.', 'Gate?']);
    assert.deepEqual(await notifs(), []);

    // Settings switched off suppresses notification even when hidden.
    await page.eval(() => {
      localStorage.setItem('notifications', 'off');
      (window as any).__setHidden(true);
    });
    await pages.brief('notify-brief', a({ actions: [{ id: 'act1', text: 'Do act1.' }, { id: 'act2', text: 'Do act2.' }] }), b());
    await until(() => page.texts('.item h4'), ['Do act1.', 'Do act2.', 'Gate?']);
    assert.deepEqual(await notifs(), []);

    // Turning notifications back on notifies when hidden on a new waiting item, and click focuses + navigates.
    await page.eval(() => localStorage.setItem('notifications', 'on'));
    await pages.brief('notify-brief', a({ actions: [{ id: 'act1', text: 'Do act1.' }, { id: 'act2', text: 'Do act2.' }] }), b({
      status: 'waiting-on-you',
      actions: [{ id: 'ship', text: 'Ship docs.' }],
    }));
    await until(async () => (await notifs()).length, 1);
    const [first] = await notifs();
    assert.equal(first.title, 'notify-brief: waiting on you');
    assert.equal(first.body, '1 item in b.');
    assert.equal(first.tag, `brief:${new URL(url).pathname.split('/').at(-2)}`);
    assert.equal(first.closed, false);

    // Clicking the notification focuses the window, switches to #b, and closes it.
    await page.eval(() => (window as any).__notifs[0].click());
    await until(() => page.texts('.workstream h2'), ['b']);
    assert.equal(await page.eval(() => (window as any).__focused), 1);
    assert.equal((await notifs())[0].closed, true);

    // Rewording a previously sent item on a hidden tab notifies too.
    await pages.brief('notify-brief', a({
      questions: [{ ...decision.questions[0], question: 'Reworded gate?' }],
      actions: [{ id: 'act1', text: 'Do act1.' }, { id: 'act2', text: 'Do act2.' }],
    }), b({ status: 'waiting-on-you', actions: [{ id: 'ship', text: 'Ship docs.' }] }));
    await until(async () => (await notifs()).length, 2);
    assert.equal((await notifs())[1].body, '1 item in a.');

    // Visible tab on workstream b notifies when a new waiting item arrives in hidden workstream a.
    await page.eval(() => (window as any).__setHidden(false));
    await pages.brief('notify-brief', a({
      questions: [{ ...decision.questions[0], question: 'Reworded gate?' }],
      actions: [{ id: 'act1', text: 'Do act1.' }, { id: 'act2', text: 'Do act2.' }, { id: 'act3', text: 'Do act3.' }],
    }), b({ status: 'waiting-on-you', actions: [{ id: 'ship', text: 'Ship docs.' }] }));
    await until(async () => (await notifs()).length, 3);
    assert.equal((await notifs())[2].body, '1 item in a.');
    await page.eval(() => (window as any).__notifs[2].click());
    await until(() => page.texts('.workstream h2'), ['a']);

    // Graceful when Notification is denied or absent.
    await page.eval(() => { (window as any).__setHidden(true); (window as any).Notification.permission = 'denied'; });
    await pages.brief('notify-brief', a({ headline: 'Denied.' }), b({ actions: [{ id: 'ship2', text: 'Ship again.' }] }));
    await until(() => page.texts('.headline'), ['Denied.']);
    await sleep(1_500);
    assert.equal((await notifs()).length, 3);

    await page.eval(() => { delete (window as any).Notification; });
    await pages.brief('notify-brief', a({ headline: 'Absent.' }), b({ actions: [{ id: 'ship3', text: 'Ship third.' }] }));
    await until(() => page.texts('.headline'), ['Absent.']);
  });

  test('a new item notifies once when a push without news comes before the page has loaded it', async (t) => {
    const pages = await startPages(t);
    const push = (headline: string, ...ids: string[]) =>
      pages.brief('twice', workstream('a', { headline, actions: ids.map((id) => ({ id, text: `Do ${id}.` })) }));
    const page = await browser.page(t, await push('One.'), { before: () => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      (window as any).__sent = [];
      (window as any).Notification = class {
        static permission = 'granted';
        constructor(_title: string, { body }: { body: string }) { (window as any).__sent.push(body); }
        close() {}
      };
    } });
    await page.idle();
    const view = page.fault('api/view', 'hold');
    await push('Two.', 'new');
    await view.hit();
    await push('Three.', 'new');
    view.end();
    await until(() => page.texts('.headline'), ['Three.']);
    await sleep(1_500);
    assert.deepEqual(await page.eval(() => (window as any).__sent), ['1 item in a.']);
  });

  test('a push that comes between a move to another workstream and its hashchange does not undo the move', async (t) => {
    const pages = await startPages(t);
    const push = (headline: string) => pages.brief('moves', workstream('a', { headline }), workstream('b', { ...decision, headline }));
    const url = await push('One.');
    const moves: [string, (page: Page) => Promise<unknown>][] = [
      ['a notification', async (page) => {
        await page.eval(() => {
          Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
          (window as any).Notification = class { static permission = 'granted'; constructor() { (window as any).__sent = this; } close() {} };
        });
        await pages.brief('moves', workstream('a'), workstream('b', { ...decision, actions: [{ id: 'new', text: 'New.' }] }));
        await until(() => page.eval(() => '__sent' in window), true);
        await page.eval(() => (window as any).__sent.onclick());
      }],
      ['the count of what waits', (page) => page.click('.tally .waiting')],
      ['the list', (page) => page.click('#drawer a[href="#b"]')],
    ];
    for (const [name, move] of moves) {
      await push('One.');
      const page = await browser.page(t, `${url}#a`, {
        before: () => addEventListener('hashchange', (e) => {
          if (!e.isTrusted) return;
          e.stopImmediatePropagation();
          (window as any).__held = true;
        }),
      });
      await until(() => page.texts('.workstream h2'), ['a']);
      await move(page);
      await until(() => page.eval(() => (window as any).__held), true);
      await push('Two.');
      await until(() => page.texts('.headline'), ['Two.']);
      await page.eval(() => dispatchEvent(new HashChangeEvent('hashchange')));
      assert.deepEqual([await page.texts('.workstream h2'), await page.eval(() => location.hash)], [['b'], '#b'], name);
      await page.close();
    }
  });

  test('a brief draws cleanly from a server that has no attach link', async (t) => {
    const pages = await startPages(t);
    const brief = (id: string) => pages.brief('older-attach', workstream(id, decision));
    // In place before the page asks for its first view, because one that is still on its way can bring the next brief.
    const page = await browser.page(t, await brief('now'), {
      before: () => {
        const real = window.fetch;
        window.fetch = async (...args) => {
          const res = await real(...args);
          if (!String(args[0]).endsWith('api/view') || !(window as any).__isOlder) return res;
          const { links: { attach, ...links }, ...view } = await res.json();
          return Response.json({ ...view, links });
        };
      },
    });
    assert.equal((await page.texts('button.attach')).length, 2);

    await page.eval(() => { (window as any).__isOlder = true; });
    await brief('later');
    await until(() => page.texts('.workstream h2'), ['later']);
    assert.deepEqual(await page.texts('button.attach'), []);
    assert.deepEqual(await page.texts('.drop-hint'), []);

    // Pasting a file without attach link does nothing and throws no error.
    await page.click('[id="later/gate/notes"]');
    await page.eval(() => {
      const ta = document.getElementById('later/gate/notes')!;
      const dt = new DataTransfer();
      dt.items.add(new File(['x'], 'a.txt', { type: 'text/plain' }));
      ta.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    });
    assert.equal(await page.value('[id="later/gate/notes"]'), '');
  });

  test('mobile shows active tenant name visibly, allows native touch-action auto on tenant rail, and preserves Brief details state with active-only DOM + conflict border + overall held protection', async (t) => {
    const pages = await startPages(t);
    const { shop } = await threeTenantBriefs(pages);
    await pages.briefIn(
      '/projects/shop',
      'shop-desk',
      workstream('a', {
        ...decision,
        progress: { inFlight: ['Building feature'], done: [], waitingOnOthers: [] },
      }),
      workstream('b', decision),
    );
    const [phone, desktop] = await Promise.all([
      browser.page(t, shop, { width: 390 }),
      browser.page(t, shop),
    ]);

    // Mobile shows the active tenant name visibly, keeps tenant rail styles intact (not beaten by drawer rules), and keeps touch-action: auto.
    await until(() => phone.texts('#tenant'), ['shop']);
    assert.equal(await phone.eval(() => document.querySelector('#tenant')!.checkVisibility()), true);
    const tenantRailStyle = await desktop.eval(() => {
      const a = document.querySelector('#tenants a[data-tenant]')!;
      const probe = document.createElement('span');
      probe.style.color = 'var(--editor)';
      document.body.append(probe);
      const editorColor = getComputedStyle(probe).color;
      probe.remove();
      const cs = getComputedStyle(a);
      return { display: cs.display, color: cs.color, editorColor, touchAction: cs.touchAction };
    });
    assert.equal(tenantRailStyle.display, 'grid');
    assert.equal(tenantRailStyle.color, tenantRailStyle.editorColor);
    assert.equal(tenantRailStyle.touchAction, 'auto');
    assert.equal(
      await phone.eval(() => getComputedStyle(document.querySelector('#tenants a[data-tenant]')!).touchAction),
      'auto',
    );
    assert.equal(
      await phone.eval(() => document.querySelector('#tenants a[data-tenant^="shop-"]')!.getAttribute('title')),
      'shop',
    );

    // Only the active workstream is mounted, and per-workstream <details> state survives workstream switching.
    assert.equal(await desktop.eval(() => document.querySelectorAll('.workstream').length), 1);
    await desktop.click('[data-block="In flight"] summary');
    await desktop.click('[id="a/gate/summary"]');
    assert.equal(await desktop.eval(() => (document.querySelector('[data-block="In flight"]') as HTMLDetailsElement).open), true);
    assert.equal(await desktop.eval(() => (document.querySelector('.item') as HTMLDetailsElement).open), false);

    await desktop.click('#b\\/tab');
    await until(() => desktop.texts('.workstream h2'), ['b']);
    assert.equal(await desktop.eval(() => document.querySelectorAll('.workstream').length), 1);

    await desktop.click('#a\\/tab');
    await until(() => desktop.texts('.workstream h2'), ['a']);
    assert.equal(await desktop.eval(() => (document.querySelector('[data-block="In flight"]') as HTMLDetailsElement).open), true);
    assert.equal(await desktop.eval(() => (document.querySelector('.item') as HTMLDetailsElement).open), false);
    await desktop.click('[id="a/gate/summary"]');

    // Focused #overall-notes holds remote changes until blur.
    await desktop.click('#overall-notes');
    await phone.click('#overall-notes');
    await phone.type('from phone');
    await until(() => desktop.texts('#overall .saved'), ['Changed on another page. Leave this field to see the change.']);
    assert.equal(await desktop.value('#overall-notes'), '');
    await desktop.eval(() => (document.activeElement as HTMLElement).blur());
    await until(() => desktop.value('#overall-notes'), 'from phone');

    // Conflict item uses error border color (distinct from open accent border).
    const openBorder = await desktop.eval(() => getComputedStyle(document.querySelector('.item')!).borderInlineStartColor);
    const offline = desktop.fault('api/draft', 'lost-request', Infinity);
    await desktop.click('[id="a/gate/notes"]');
    await desktop.type('desk');
    await offline.hit();
    await phone.click('[id="a/gate/notes"]');
    await phone.type('mob');
    await until(() => phone.texts('.item .saved'), ['Saved']);
    offline.end();
    await until(() => desktop.texts('.conflict button'), ['Keep mine', 'Take theirs']);
    const conflictBorder = await desktop.eval(() => getComputedStyle(document.querySelector('.item')!).borderInlineStartColor);
    assert.notEqual(conflictBorder, openBorder, 'conflict item border must stand out from open accent border');
  });

  test('the list bar on a phone is a flat bar over the full width, on both pages', async (t) => {
    const pages = await startPages(t);
    for (const url of [await pages.brief('bar', workstream('a', decision)), await pages.round('bar-grill', { questions: decision.questions })]) {
      const page = await browser.page(t, url, { width: 390, touch: true });
      assert.deepEqual(await page.eval(() => {
        const bar = document.querySelector('#drawer-toggle')!;
        const { borderTopWidth, borderRadius, fontSize, fontWeight } = getComputedStyle(bar);
        const { left, width, height } = bar.getBoundingClientRect();
        return { borderTopWidth, borderRadius, fontSize, fontWeight, left, width, height };
      }), { borderTopWidth: '0px', borderRadius: '0px', fontSize: '16px', fontWeight: '600', left: 0, width: 390, height: 44 });
    }
  });

  test('the workstream drawer on a phone opens over the page, stays open through a push, and closes on each way out', async (t) => {
    const pages = await startPages(t);
    const brief = (headline: string) => pages.brief('drawer', workstream('a', { ...decision, headline }), workstream('b', { headline }));
    const page = await browser.page(t, await brief('One.'), { width: 390 });
    const TOGGLE = '#drawer-toggle';
    const drawer = () => page.eval(() => [
      document.querySelector('#drawer')!.checkVisibility(),
      document.querySelector('#drawer-toggle')!.getAttribute('aria-expanded'),
    ]);
    const [open, closed] = [[true, 'true'], [false, 'false']];
    assert.deepEqual(await drawer(), closed);
    await page.click(TOGGLE);
    assert.deepEqual(await drawer(), open);
    await brief('Two.');
    await until(() => page.texts('.headline'), ['Two.']);
    assert.deepEqual(await drawer(), open);

    await page.press('Escape');
    assert.deepEqual(await drawer(), closed);
    assert.equal(await page.eval(focused), 'drawer-toggle');
    await page.click(TOGGLE);
    await page.click('#tenant');
    assert.deepEqual(await drawer(), closed);
    await page.click(TOGGLE);
    await page.eval(() => document.getElementById('overall-notes')!.focus());
    assert.deepEqual(await drawer(), closed);

    await page.click(TOGGLE);
    await page.click('#drawer a[href="#b"]');
    await until(() => page.texts(`${TOGGLE} .current`), ['b']);
    assert.deepEqual(await drawer(), closed);
    await page.until(focused, 'b/heading');
  });

  async function withLinear(t: TestContext) {
    const folder = mkdtempSync(join(tmpdir(), 'brief-linear-'));
    t.after(() => rmSync(folder, { recursive: true, force: true }));
    const linear = await fakeLinear(t, folder);
    const pages = await startPages(t, linear.env);
    const url = await pages.brief('shop-desk', workstream('checkout', decision));
    return { linear, pages, url, root: new URL('../..', url).href };
  }
  /** Tells the open pages to ask for their tickets. */
  const news = (root: string) => fetch(`${root}api/linear/check`, { method: 'POST' });
  const summary = (page: Page) => page.texts('.tickets > summary');
  const about = async (page: Page) => (await page.texts('.tickets .about p'))[0];
  const rows = (page: Page) => page.texts('.tickets li .what');

  const BUTTON = '#open-tickets';
  const ROW = '#drawer .tickets-row';
  const pot = (n: number) => issue(`SHOP-${n}`, `Pot ${n}`);
  /** Whether the list is open with the focus on its heading, and the heading stands right below what sticks to the top. */
  const atList = (page: Page) => page.eval(() => {
    const heading = document.querySelector('.tickets[open] > summary');
    if (!heading) return 'closed';
    const { top } = heading.getBoundingClientRect();
    const bars = ['#drawer-toggle', '#attention', '.app-banners'].map((s) => document.querySelector(s)!.getBoundingClientRect().bottom);
    const gap = Math.round(top - Math.max(0, ...bars));
    return [document.activeElement === heading ? 'focused' : 'not focused', gap >= 0 && gap <= 12 ? 'in view' : `${gap} px below the bars`];
  });

  test('a button beside "New request" and a row in the menu lead to the tickets on a phone', async (t) => {
    const { linear, url, root } = await withLinear(t);
    linear.issues = Array.from({ length: 30 }, (_, i) => pot(i + 1));
    linear.hasMore = true;
    const page = await browser.page(t, url, { width: 390, touch: true });
    const both = async () => {
      await page.click('#drawer-toggle');
      const shown = [await page.texts(BUTTON), await page.texts(ROW)];
      await page.press('Escape');
      return shown;
    };
    assert.deepEqual(await both(), [[], []], 'neither is there while Linear is off');
    await turnOn(root, SHOP);
    await until(() => page.texts(BUTTON), ['Your tickets 30+']);
    assert.deepEqual(await both(), [['Your tickets 30+'], ['Your tickets 30+']]);
    assert.deepEqual(await page.texts('.tickets'), [], 'the closed list is not a third way');
    assert.equal(await page.eval(() => {
      const [a, b] = ['.new-request', '#open-tickets'].map((s) => document.querySelector(s)!.getBoundingClientRect());
      return a.top === b.top && a.right < b.left;
    }), true, 'the two stand side by side');

    await page.click(BUTTON);
    assert.deepEqual(await atList(page), ['focused', 'in view']);
    assert.deepEqual(await page.texts('.tickets > summary'), ['Your tickets (30+)']);
    await page.type(' ');
    await page.until(focused, 'open-tickets');
    assert.deepEqual(await page.texts('.tickets'), []);

    await page.eval(() => scrollTo({ top: 0, behavior: 'instant' }));
    await page.click('#drawer-toggle');
    await page.click(ROW);
    assert.equal(await page.eval(() => document.querySelector('#drawer')!.checkVisibility()), false);
    assert.deepEqual(await atList(page), ['focused', 'in view']);

    await fetch(`${root}api/linear`, { method: 'POST', body: JSON.stringify({ on: false }) });
    await until(both, [[], []]);
  });

  test('the row in the sidebar leads to the tickets on a wide window, also from far down and when they are open', async (t) => {
    const { linear, pages, url, root } = await withLinear(t);
    linear.issues = Array.from({ length: 30 }, (_, i) => pot(i + 1));
    await pages.brief('shop-desk', workstream('checkout', questions('a', 'b', 'c', 'd', 'e')), workstream('old', { status: 'done' }));
    await turnOn(root, SHOP);
    const page = await browser.page(t, url, { width: 1280 });
    await until(() => page.texts(ROW), ['Your tickets 30']);
    assert.deepEqual(await page.texts(`${ROW} .waiting`), []);
    for (const state of ['closed', 'open']) {
      await page.eval(() => scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }));
      await page.click(ROW);
      assert.deepEqual(await atList(page), ['focused', 'in view'], state);
    }
  });

  test('the ways to the tickets say what the list says of zero tickets and of a fault', async (t) => {
    const { linear, url, root } = await withLinear(t);
    const page = await browser.page(t, url);
    const both = async () => [...await page.texts(BUTTON), ...await page.texts(ROW)];
    await turnOn(root);
    await until(both, ['Your tickets', 'Your tickets']);
    linear.fail(status(502));
    await fetch(`${root}api/linear`, { method: 'POST', body: JSON.stringify({ team: SHOP.id, isPicked: true }) });
    await until(both, ['Your tickets Not loaded', 'Your tickets Not loaded']);
    linear.fail(null);
    linear.ahead(60_000);
    await news(root);
    await until(both, ['Your tickets 3', 'Your tickets 3']);
    linear.fail(status(502));
    linear.ahead(600_000);
    await news(root);
    await until(both, ['Your tickets 3 Not up to date', 'Your tickets 3 Not up to date']);
    for (const width of [390, 1280]) {
      const wide = await browser.page(t, url, { width, touch: width === 390 });
      await wide.eval(() => document.documentElement.style.setProperty('--sans', 'Verdana, "DejaVu Sans"'));
      await until(() => wide.texts(BUTTON), ['Your tickets 3 Not up to date']);
      if (width === 390) await wide.click('#drawer-toggle');
      assert.deepEqual(await wide.texts(ROW), ['Your tickets 3 Not up to date']);
      assert.deepEqual([await wide.eval(() => document.documentElement.scrollWidth <= innerWidth), await wide.eval(broken)], [true, []]);
    }
    linear.fail(null);
    linear.issues = [];
    linear.ahead(1_200_000);
    await news(root);
    await until(both, ['Your tickets 0', 'Your tickets 0']);
  });

  test('the ways to the tickets come and change without taking the focus or typed text', async (t) => {
    const { linear, pages, url, root } = await withLinear(t);
    const page = await browser.page(t, url, { width: 390, touch: true });
    await page.click('button', 'New request');
    await page.type('Half a sent');
    await page.press('ArrowLeft');
    const typing = () => page.eval(() => {
      const field = document.activeElement as HTMLTextAreaElement;
      return [field.id, field.value, field.selectionStart];
    });
    const top = () => page.eval(() => document.activeElement!.getBoundingClientRect().top);
    const was = await top();
    await turnOn(root, SHOP);
    await until(() => page.texts(BUTTON), ['Your tickets 3']);
    assert.deepEqual(await typing(), ['new-request', 'Half a sent', 10]);
    assert.ok(Math.abs(await top() - was) <= 1, `the field moved from ${was} to ${await top()}`);

    await page.click(BUTTON);
    linear.issues = linear.issues.slice(1);
    linear.ahead(60_000);
    await news(root);
    await pages.brief('shop-desk', workstream('checkout', { ...decision, headline: 'Two.' }));
    await until(() => page.texts('.headline'), ['Two.']);
    await until(() => page.texts('.tickets > summary'), ['Your tickets (2)']);
    assert.equal(await page.eval(() => document.activeElement!.matches('.tickets[open] > summary')), true);
    assert.equal(await page.value('#new-request'), 'Half a sent');
  });

  test('the tickets are folded, open with their state, and come and go with the choice of another device', async (t) => {
    const { linear, url, root } = await withLinear(t);
    linear.issues.push(issue('SHOP-9', '<img src=x onerror="document.title=1"> **bold**', { updatedAt: '2025-01-01T00:00:00.000Z' }));
    const page = await browser.page(t, url);
    assert.deepEqual(await summary(page), [], 'nothing shows while it is off');
    await turnOn(root);
    await page.click('#open-tickets');
    assert.deepEqual(await summary(page), ['Your tickets']);
    await until(() => page.texts('.tickets .about'), ['No team is picked yet. Open Settings']);
    await turnOn(root, SHOP, WAREHOUSE);
    await until(() => summary(page), ['Your tickets (5)']);
    assert.deepEqual(await rows(page), [
      'SHOP-88 Let shoppers pay without an account In Progress High',
      'SHOP-131 Loyalty points: show the balance in the checkout Todo High Due Jan 9, 2099',
      'SHOP-140 Sold-out plants still show “Add to cart” Triage Urgent',
      'WARE-17 Packing list prints the wrong pot size Backlog',
      'SHOP-9 <img src=x onerror="document.title=1"> **bold** Todo',
    ]);
    assert.equal(await page.eval(() => document.querySelectorAll('.tickets img').length), 0);
    assert.equal(await about(page), 'Assigned to you and not done, in Shop and Warehouse. Updated less than a minute ago.');
    assert.deepEqual(await page.eval(() => {
      const { href, target, rel } = document.querySelector<HTMLAnchorElement>('.tickets li a')!;
      return [href, target, rel];
    }), ['https://linear.app/plants/issue/SHOP-88', '_blank', 'noreferrer']);

    linear.issues = [issue('SHOP-200', 'New pots')];
    linear.ahead(10_000);
    await page.click('.tickets button', 'Refresh');
    await until(() => rows(page), ['SHOP-200 New pots Todo']);
    assert.deepEqual(await page.texts('.tickets .about button'), ['Refresh']);

    await fetch(`${root}api/linear`, { method: 'POST', body: JSON.stringify({ on: false }) });
    await until(() => summary(page), []);
  });

  test('the list says what is wrong with Linear, how old it is, and what the user can do', async (t) => {
    const { linear, url, root } = await withLinear(t);
    await turnOn(root, SHOP);
    linear.fail(hang);
    const page = await browser.page(t, url);
    await page.click('#open-tickets');
    await until(() => page.texts('.tickets .about'), ['Loading your tickets from Linear…']);
    const open = async (minutes: number, next: Parameters<typeof linear.fail>[0]) => {
      linear.fail(next);
      linear.ahead(minutes * 60_000);
      const page = await browser.page(t, url);
      await page.click('#open-tickets');
      return page;
    };
    // The answer that hangs ends after 10 seconds, and the user need not wait for the next try.
    await until(() => summary(page), ['Your tickets Not loaded']);
    assert.equal(await about(page), 'Linear does not answer. The page tries again by itself.');
    linear.fail(null);
    linear.ahead(60_000);
    await page.click('.tickets button', 'Try again');
    await until(() => summary(page), ['Your tickets (3)']);

    const stale = await open(39, status(502));
    await until(() => summary(stale), ['Your tickets (3) Not up to date']);
    assert.match(await about(stale), /^Linear does not answer\. This is from (\w+ \d+, )?\d+:\d\d [AP]M, 38 min ago\. The page tries again by itself\.$/);
    assert.equal((await rows(stale)).length, 3);
    assert.deepEqual(await page.texts('.tickets .about button'), ['Try again'], 'the other page heard of it');

    const paused = await open(60, status(429, '', { 'retry-after': '1200' }));
    await until(async () => /^Linear asked for a pause until (\w+ \d+, )?\d+:\d\d [AP]M\. This is from /.test(await about(paused)), true);
    assert.deepEqual(await paused.texts('.tickets .about button'), []);

    const refused = await open(90, status(401));
    await until(async () => (await about(refused)).startsWith('Linear refuses the key. This is from '), true);
    assert.deepEqual(await refused.texts('.tickets .about :is(button, a)'), ['Open Settings']);

    linear.setKey(null);
    await fetch(`${root}api/linear/check`, { method: 'POST' });
    await until(async () => (await about(refused)).startsWith('The server cannot read the key. This is from '), true);
    await refused.click('.tickets .about a');
    await refused.until(() => document.querySelector('#linear-on') !== null, true);
  });

  test('a "Refresh" that does not reach the server says so and can be pressed again', async (t) => {
    const { linear, url, root } = await withLinear(t);
    await turnOn(root, SHOP);
    const page = await browser.page(t, url);
    await page.click('#open-tickets');
    await until(() => summary(page), ['Your tickets (3)']);
    const lost = page.fault('api/tickets/refresh', 500);
    await page.click('.tickets button', 'Refresh');
    await lost.hit();
    await until(() => about(page), 'Not refreshed: refused.');
    linear.issues = linear.issues.slice(1);
    linear.ahead(60_000);
    await news(root);
    await until(() => summary(page), ['Your tickets (2)']);
    assert.match(await about(page), /^Assigned to you/, 'a newer answer ends the message');
    linear.ahead(70_000);
    linear.issues = [];
    await page.click('.tickets button', 'Refresh');
    await until(() => summary(page), ['Your tickets (0)']);
    assert.match(await about(page), /^Assigned to you/);
  });

  test('"Try again" right after a failure waits for its turn and then asks', async (t) => {
    const { linear, url, root } = await withLinear(t);
    await turnOn(root, SHOP);
    linear.fail(status(502));
    const page = await browser.page(t, url);
    await page.click('#open-tickets');
    await until(() => summary(page), ['Your tickets Not loaded']);
    linear.fail(null);
    await page.click('.tickets button', 'Try again');
    await page.until(() => performance.getEntriesByType('resource').some(({ name }) => name.endsWith('tickets/refresh')), true);
    assert.deepEqual(await page.texts('.tickets .about button'), ['Asking Linear…']);
    await until(() => summary(page), ['Your tickets (3)']);
    assert.deepEqual(await page.texts('.tickets .about button'), ['Refresh']);
  });

  test('"Try again" ends when the last team is removed before its turn', async (t) => {
    const { linear, url, root } = await withLinear(t);
    await turnOn(root, SHOP);
    linear.fail(status(502));
    const page = await browser.page(t, url);
    await page.click('#open-tickets');
    await until(() => summary(page), ['Your tickets Not loaded']);
    await page.click('.tickets button', 'Try again');
    await page.until(() => performance.getEntriesByType('resource').some(({ name }) => name.endsWith('tickets/refresh')), true);
    assert.deepEqual(await page.texts('.tickets .about button'), ['Asking Linear…']);
    await fetch(`${root}api/linear`, { method: 'POST', body: JSON.stringify({ team: SHOP.id, isPicked: false }) });
    await until(() => page.texts('.tickets .about'), ['No team is picked yet. Open Settings']);
  });

  test('a "Refresh" that gets no answer says so after a while and can be pressed again', async (t) => {
    const { linear, url, root } = await withLinear(t);
    await turnOn(root, SHOP);
    const page = await browser.page(t, url);
    await page.click('#open-tickets');
    await until(() => summary(page), ['Your tickets (3)']);
    await page.eval(() => {
      const timeout = AbortSignal.timeout.bind(AbortSignal);
      AbortSignal.timeout = (ms) => timeout(ms === 15_000 ? 1_000 : ms);
    });
    const held = page.fault('api/tickets/refresh', 'hold');
    await page.click('.tickets button', 'Refresh');
    await held.hit();
    assert.deepEqual(await page.texts('.tickets .about button'), ['Asking Linear…']);
    await until(() => about(page), 'Not refreshed: the server did not answer.');
    linear.issues = [];
    linear.ahead(10_000);
    await page.click('.tickets button', 'Refresh');
    await until(() => summary(page), ['Your tickets (0)']);
  });

  test('an answer to an older request leaves the message of a "Refresh" that failed after it', async (t) => {
    const { linear, url, root } = await withLinear(t);
    await turnOn(root, SHOP);
    const page = await browser.page(t, url);
    await page.click('#open-tickets');
    await until(() => summary(page), ['Your tickets (3)']);
    // One look finds the read on its way, and one finds what it brought.
    const looks = [page.fault('api/tickets', 'hold-reply'), page.fault('api/tickets', 'hold-reply')];
    linear.issues = linear.issues.slice(1);
    linear.ahead(60_000);
    await news(root);
    for (const look of looks) await look.hit();
    page.fault('api/tickets/refresh', 500);
    await page.click('.tickets button', 'Refresh');
    await until(() => about(page), 'Not refreshed: refused.');
    for (const look of looks) look.end();
    await until(() => summary(page), ['Your tickets (2)']);
    assert.equal(await about(page), 'Not refreshed: refused.');
  });

  test('an answer that comes after a newer one changes nothing', async (t) => {
    const { linear, url, root } = await withLinear(t);
    await turnOn(root, SHOP);
    const page = await browser.page(t, url);
    await page.click('#open-tickets');
    await until(() => summary(page), ['Your tickets (3)']);
    const old = page.fault('api/tickets', 'hold-reply');
    await news(root);
    await old.hit();
    linear.issues = [];
    linear.ahead(60_000);
    await news(root);
    await until(() => summary(page), ['Your tickets (0)']);
    const answers = () => page.eval(() => performance.getEntriesByType('resource').filter(({ name }) => name.endsWith('api/tickets')).length);
    const before = await answers();
    old.end();
    await until(async () => await answers() > before, true);
    await page.eval(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    assert.deepEqual(await summary(page), ['Your tickets (0)']);
  });

  test('news that comes in the same moment as an older answer is not lost', async (t) => {
    const { linear, url, root } = await withLinear(t);
    await turnOn(root, SHOP);
    const page = await browser.page(t, url, { before: () => {
      const w = window as any;
      w.__news = [];
      const add = EventSource.prototype.addEventListener as any;
      EventSource.prototype.addEventListener = function (this: EventSource, type: string, take: (e: Event) => void) {
        add.call(this, type, (e: Event) => (type === 'update' && w.__isHeld ? w.__news.push(() => take(e)) : take(e)));
      } as any;
      const real = window.fetch;
      window.fetch = async (...args) => {
        const res = await real(...args);
        if (!w.__isNext || !String(args[0]).endsWith('api/tickets')) return res;
        w.__isNext = false;
        w.__isHeld = true;
        const text = await res.text();
        await new Promise<void>((resolve) => { w.__answer = resolve; });
        return { ok: true, text: async () => text } as Response;
      };
    } });
    await page.click('#open-tickets');
    await until(() => summary(page), ['Your tickets (3)']);
    await page.eval(() => { (window as any).__isNext = true; });
    await news(root);
    await page.until(() => (window as any).__answer !== undefined, true);
    linear.issues = [];
    linear.ahead(60_000);
    await news(root);
    await page.until(() => (window as any).__news.length > 0, true);
    await page.eval(() => {
      const w = window as any;
      w.__isHeld = false;
      for (const take of w.__news) take();
      w.__answer();
    });
    await until(() => summary(page), ['Your tickets (0)']);
  });

  test('tickets that arrive late move neither the field that the user types in nor its caret', async (t) => {
    const { linear, pages, url, root } = await withLinear(t);
    await pages.brief('shop-desk', workstream('checkout', questions('a', 'b', 'c')));
    await turnOn(root, SHOP);
    for (const field of ['checkout/b/notes', 'new-request']) {
      let answer = () => {};
      linear.fail((res, asked) => { answer = () => { linear.fail(null); status(200, { data: { viewer: { assignedIssues: { nodes: linear.issues.slice(0, 3), pageInfo: { hasNextPage: false } } } } })(res, asked); }; });
      const before = linear.askedFor('Tickets').length;
      linear.ahead(before * 60_000);
      if (before) linear.issues = linear.issues.slice(1);
      // Like a browser that does not keep the place by itself.
      const page = await browser.page(t, url, {
        width: 390, touch: true,
        before: () => {
          const supports = CSS.supports.bind(CSS) as (...args: string[]) => boolean;
          CSS.supports = (...args: string[]) => args[0] !== 'overflow-anchor' && supports(...args);
        },
      });
      await page.eval(() => { document.documentElement.style.overflowAnchor = 'none'; });
      await page.click('#open-tickets');
      await until(() => linear.askedFor('Tickets').length, before + 1);
      if (field === 'new-request') await page.click('button', 'New request');
      else await page.eval((id) => { const e = document.getElementById(id)!; e.scrollIntoView({ block: 'center', behavior: 'instant' }); e.focus({ preventScroll: true }); }, field);
      await page.type('Half a sent');
      await page.press('ArrowLeft');
      const top = () => page.eval(() => document.activeElement!.getBoundingClientRect().top);
      const [was, count] = [await top(), (await rows(page)).length];
      assert.deepEqual([await page.eval(() => document.activeElement!.id), await page.eval(caret)], [field, 10]);
      answer();
      await until(async () => (await rows(page)).length !== count, true);
      assert.deepEqual([await page.eval(() => document.activeElement!.id), await page.eval(caret)], [field, 10]);
      // A scroll place is a whole number of pixels.
      assert.ok(Math.abs(await top() - was) <= 1, `${field} moved from ${was} to ${await top()}`);
    }
  });

  const states = (page: Page) => page.texts('.ticket-states li');
  const differing = (page: Page) => page.texts('.ticket-states .differs');

  test('a workstream shows the state of each ticket that it names, and says how work and ticket disagree', async (t) => {
    const { linear, pages, url, root } = await withLinear(t);
    linear.issues.push(issue('SHOP-7', 'Old news', { state: ['Shipped', 'completed'] }));
    linear.others = [issue('SHOP-9', 'Of somebody else', { state: ['<b>Odd</b>', 'started'] })];
    const tickets = ['SHOP-88', 'SHOP-7', 'SHOP-9', 'SHOP-404'];
    await pages.brief('shop-desk', workstream('checkout', { ...decision, tickets }));
    const page = await browser.page(t, url);
    await page.until(() => document.querySelector('.workstream') !== null, true);
    assert.deepEqual([await states(page), linear.asked.length], [[], 0], 'Linear is off');
    assert.equal(await page.eval(() => performance.getEntriesByType('resource').some(({ name }) => name.includes('api/tickets'))), false);
    await turnOn(root);
    await until(() => states(page), tickets.map((number) => `${number} No team is picked yet`));
    await fetch(`${root}api/linear`, { method: 'POST', body: JSON.stringify({ team: SHOP.id, isPicked: true }) });
    const closed = 'SHOP-7 Shipped Draft an update The ticket is closed, but work here is open. just now';
    await until(() => states(page), ['SHOP-88 In Progress just now', closed, 'SHOP-9 <b>Odd</b> just now', 'SHOP-404 State not known']);
    assert.deepEqual(await differing(page), [closed]);
    assert.deepEqual(await page.eval(() => [...document.querySelectorAll<HTMLElement>('.ticket-states .status')].map((e) => e.dataset.status ?? '')),
      ['in-progress', 'done', 'in-progress', '']);
    assert.deepEqual(await page.eval(() => {
      const { href, target, rel } = document.querySelector<HTMLAnchorElement>('.ticket-states a')!;
      return [href, target, rel];
    }), ['https://linear.app/plants/issue/SHOP-88', '_blank', 'noreferrer']);
    assert.deepEqual([await page.texts('.tally .waiting'), await page.eval(() => document.title)], [['1 waiting on you'], '(1) shop-desk'], 'it is not one that waits');

    const asked = linear.askedFor('Tickets').length;
    await pages.brief('shop-desk', workstream('checkout', { status: 'done', tickets }));
    const isDone = 'SHOP-88 In Progress Draft an update The work here is done, but the ticket is still In Progress. just now';
    await until(() => differing(page), [isDone, 'SHOP-9 <b>Odd</b> Draft an update The work here is done, but the ticket is still <b>Odd</b>. just now']);
    assert.equal(linear.askedFor('Tickets').length, asked, 'a brief with the same tickets asks for nothing');
    linear.ahead(10_000);
    const doing = { status: 'in-progress', tasks: [{ id: 'show', text: 'Show the balance', state: 'doing' }], tickets: ['SHOP-131'] };
    await pages.brief('shop-desk', workstream('checkout', doing));
    await until(() => differing(page), ['SHOP-131 Todo Draft an update Work has begun, but the ticket is still Todo. just now']);
    await fetch(`${root}api/linear`, { method: 'POST', body: JSON.stringify({ on: false }) });
    await until(() => states(page), []);
  });

  test('"Draft an update" asks the EA once, from two devices too, and again only once it acted without a draft', async (t) => {
    const { pages, url, root } = await withLinear(t);
    const done = (extra = {}) => workstream('checkout', { status: 'done', tickets: ['SHOP-88'], ...extra });
    await pages.brief('shop-desk', workstream('checkout', { ...decision, tickets: ['SHOP-88'] }));
    await turnOn(root, SHOP);
    const [page, phone] = await Promise.all([browser.page(t, url), browser.page(t, url, { width: 390, touch: true })]);
    const buttons = (on: Page) => on.texts('.ticket-states button');
    await until(async () => (await states(page))[0], 'SHOP-88 In Progress just now');
    assert.deepEqual(await buttons(page), [], 'nothing disagrees');
    await pages.brief('shop-desk', done());
    for (const on of [page, phone]) await until(() => buttons(on), ['Draft an update']);
    const held = page.fault('api/message', 'hold');
    await page.click('.ticket-states button');
    await held.hit();
    await until(() => buttons(page), ['Draft asked for']);
    await phone.tap('.ticket-states button');
    await until(() => buttons(phone), ['Draft asked for']);
    held.end();
    const TEXT = 'Draft an update for SHOP-88 and show it to me here. Post nothing yet.';
    for (const on of [page, phone]) await until(() => on.texts('.lines .mine:not(.pending) .formatted'), [TEXT]);
    const sent = () => numbered(join(pages.folder('shop-desk'), 'submissions')).map((n) => pages.submission('shop-desk', n).submission.message);
    assert.deepEqual(sent(), [{ workstream: 'checkout', isNew: false, mode: 'auto', text: TEXT }]);

    await pages.write('shop-desk', { kind: 'message', workstream: 'checkout', text: 'Not yet.', handled: [1] });
    await until(() => buttons(page), ['Draft an update']);
    await page.click('.ticket-states button');
    await until(() => sent().length, 2);
    await pages.briefWith('shop-desk', { handled: [2] }, done(update('Guests can pay.')));
    for (const on of [page, phone]) await until(() => buttons(on), []);
  });

  test('a draft shows the title of its ticket and says when the state is another one, in a row of one height', async (t) => {
    const { linear, pages, url, root } = await withLinear(t);
    linear.issues = [issue('SHOP-88', `<b>Pay</b> ${'without an account '.repeat(20)}`, { state: ['Todo', 'unstarted'] })];
    const page = await browser.page(t, url, { width: 390 });
    const late = page.fault('api/tickets', 'hold', Infinity);
    await turnOn(root, SHOP);
    await pages.brief('shop-desk', workstream('checkout', update('Guests can pay.')));
    await until(() => page.texts('.message .ticket'), ['SHOP-88']);
    const height = () => page.eval(() => document.querySelector('.message')!.getBoundingClientRect().height);
    const before = await height();
    late.end();
    await until(() => page.texts('.message .ticket .now'), ['Now Todo in Linear']);
    assert.match((await page.texts('.message .ticket .title'))[0], /^<b>Pay<\/b> without an account/);
    assert.equal(await height(), before);
    linear.issues = [issue('SHOP-88', 'Pay', { state: ['In Progress', 'started'] })];
    linear.ahead(9 * 60_000);
    await news(root);
    await until(() => page.texts('.message .ticket'), ['SHOP-88 Pay']);
  });

  test('a state of 10 minutes ago is shown as old and says nothing of the work', async (t) => {
    const { linear, pages, url, root } = await withLinear(t);
    await pages.brief('shop-desk', workstream('checkout', { status: 'done', tickets: ['SHOP-88'] }));
    await turnOn(root, SHOP);
    const page = await browser.page(t, url);
    await until(async () => (await differing(page)).length, 1);
    const asked = linear.askedFor('Tickets').length;
    /** Waits until the server knows that Linear failed `times` reads, because a failure that comes later puts off the next read. */
    const failed = async (times: number) => {
      await until(() => linear.askedFor('Tickets').length, asked + times);
      await until(async () => (await (await fetch(`${url}api/tickets`)).json()).isReading, false);
    };
    linear.fail(status(502));
    linear.ahead(9 * 60_000);
    await news(root);
    const old = 'The work here is done, but the ticket is still In Progress.';
    await until(() => states(page), [`SHOP-88 In Progress Draft an update ${old} 9 min ago`]);
    await failed(1);
    linear.ahead(10 * 60_000);
    await news(root);
    await until(async () => /^SHOP-88 was In Progress at (\w+ \d+, )?\d+:\d\d [AP]M$/.test((await states(page))[0]), true);
    assert.deepEqual(await differing(page), []);
    await failed(2);

    linear.fail(null);
    linear.ahead(30 * 60_000);
    await news(root);
    await until(async () => (await differing(page)).length, 1);
    // A computer that slept, on which only the clock went on, and a server that does not answer.
    page.fault('api/', 'lost-request', 1_000);
    await page.idle();
    const setClock = (minutes: number) => page.eval((minutes) => {
      const w = window as any;
      w.__now ??= Date.now;
      Date.now = () => w.__now() + minutes * 60_000;
    }, minutes);
    await setClock(10);
    await page.click('button', 'New request');
    await until(async () => (await differing(page)).length, 0);
    await setClock(0);
    await page.type('a');
    await until(async () => (await differing(page)).length, 1);
    await setClock(-60);
    await page.type('b');
    await until(async () => (await differing(page)).length, 0);
  });

  test('a state that arrives late moves nothing on the page and leaves the text that the user types', async (t) => {
    const { linear, pages, url, root } = await withLinear(t);
    linear.others = [issue('SHOP-9', 'x', { state: ['Waiting for the supplier of the new pots and for their price', 'started'] })];
    await pages.brief('shop-desk', workstream('checkout', {
      ...questions('a', 'b'), status: 'done', tickets: ['SHOP-88', 'SHOP-9'], sources: [{ label: 'PR 214', url: 'https://example.com/214' }],
    }));
    await turnOn(root, SHOP);
    for (const [width, touch] of [[320, true], [360, true], [390, true], [1280, false]] as const) {
      const page = await browser.page(t, url, {
        width, touch, before: () => {
          document.addEventListener('DOMContentLoaded', () => document.documentElement.style.setProperty('--sans', 'Verdana, "DejaVu Sans"'));
        },
      });
      await until(async () => (await differing(page)).length, 2);
      const late = page.fault('api/tickets', 'hold-reply');
      await page.reload();
      await late.hit();
      await until(() => states(page), ['SHOP-88 Asking Linear…', 'SHOP-9 Asking Linear…']);
      const places = () => page.eval(() => [scrollY, ...[...document.querySelectorAll('main button, main .links a, main summary, main textarea, main .option')]
        .filter((e) => e.checkVisibility()).map((e) => [e.textContent, e.getBoundingClientRect().top])]);
      await page.click('.steer button');
      await page.type('Half a sent');
      await page.press('ArrowLeft');
      await page.eval(() => scrollTo({ top: 0, behavior: 'instant' }));
      const before = await places();
      late.end();
      await until(async () => (await differing(page)).length, 2);
      const after = await places();
      // The count of the tickets comes too, in its button, and so does the button of a ticket that disagrees.
      const same = (list: any[]) => list.filter((place) => !/^(Your tickets|Draft an update)/.test(String(place[0])));
      assert.deepEqual(same(after), same(before), `at ${width}px`);
      assert.deepEqual([await page.eval(() => (document.activeElement as HTMLTextAreaElement).value), await page.eval(caret)], ['Half a sent', 10]);
    }
  });

  test('the tickets and their settings fit a narrow phone, also in a wide font', async (t) => {
    const { linear, pages, url, root } = await withLinear(t);
    linear.issues.push(issue('WAREHOUSE-10131', 'Documentation of the subscriptions', { state: ['Ready for review', 'started'], priorityLabel: 'Medium', priority: 3, dueDate: '2027-11-29' }));
    linear.teams.push({ id: 'long', name: 'Greenhouse and nursery operations' });
    linear.issues.push(issue('WAREHOUSE-10132', 'x', { state: ['Waiting for the supplier of the new pots and for their price', 'started'], team: { id: 'other' } }));
    await pages.brief('shop-desk', workstream('checkout', { status: 'done', tickets: ['WAREHOUSE-10132'] }));
    await turnOn(root, SHOP, WAREHOUSE, { id: 'long' });
    const page = await browser.page(t, url, { width: 320, touch: true });
    const look = async (where: string) => {
      await page.eval(() => document.documentElement.style.setProperty('--sans', 'Verdana, "DejaVu Sans"'));
      assert.deepEqual([await page.eval(() => document.documentElement.scrollWidth), await page.eval(broken)], [320, []], where);
    };
    await until(() => page.texts(BUTTON), ['Your tickets 5']);
    await until(async () => (await differing(page)).length, 1);
    await look('the button');
    await page.click('#drawer-toggle');
    await look('the menu');
    await page.click(ROW);
    await until(() => summary(page), ['Your tickets (5)']);
    await look('the list');
    await page.click('[id="ticket/WAREHOUSE-10131/steer/open"]');
    await page.type('Only the first page');
    await look('the form');
    await page.click('.tickets .composer .primary');
    await until(() => page.texts('.tickets .facts a'), ['WAREHOUSE-10131: Only the first page']);
    await look('a ticket in work');
    linear.fail(status(500));
    linear.ahead(600_000);
    await page.click('.tickets button', 'Refresh');
    await until(() => summary(page), ['Your tickets (5) Not up to date']);
    await look('the old list');
    await page.click('#drawer-toggle');
    await look('the menu with an old list');
    await page.press('Escape');
    await page.click('#header-icons a[aria-label=Settings]');
    await page.until(() => document.querySelectorAll('#linear li').length, 4);
    await look('the settings');
    linear.setKey(null);
    await page.click('#linear .problem button', 'Check again');
    await until(async () => (await page.texts('#linear .problem p'))[0], 'The server cannot read a key for Linear. Store a read-only one in 1Password as LINEAR_READ_KEY.');
    await look('the settings without a key');
  });
});
