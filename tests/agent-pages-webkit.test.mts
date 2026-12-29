import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import type { Browser } from 'playwright';
import { action, caret, decision, focused, NOTES, questions, startPages, until, workstream } from './page-harness.mts';
import { button, fault, openPage, skip, startWebKit, texts } from './webkit-harness.mts';

let browser: Browser;

/** What the server holds for one item of the brief at `url`. */
const draft = async (url: string, key: string) => (await (await fetch(`${url}api/view`)).json()).drafts[key];

describe('the pages in WebKit', { concurrency: 3, skip }, () => {
  before(async () => { browser = await startWebKit(); });
  after(() => browser?.close());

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
    await until(async () => (await texts(mine, '#send .count'))[0].startsWith('Not submitted: '), true);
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
});
