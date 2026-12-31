import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test, type TestContext } from 'node:test';
import { numbered } from '../agent-pages/ea/server.mts';
import { hasHidden, mentionsIn, withoutHidden } from '../agent-pages/message.mjs';
import { runFromSkill, startPages, until, workstream } from './page-harness.mts';
import { fakeLinear, SHOP, turnOn } from './fake-linear.mts';

const KEY = 'checkout/update';
const COMMENT = 'Guests can pay with an email address.\n\n- Released **today**\n- “Café” 🌱 costs 5 €';
const draft = { ticket: 'SHOP-88', comment: COMMENT, from: 'In Progress', to: 'Done' };
const [SET, POST, NOT] = ['Post and set to Done', 'Post only', "Don't post"];
const asking = (changes: object = {}, extra: object = {}) =>
  workstream('checkout', { questions: [{ id: 'update', header: 'Update SHOP-88', question: 'Post it?', draft: { ...draft, ...changes }, ...extra }] });

async function setUp(t: TestContext, { env }: { env?: Record<string, string> } = {}) {
  const pages = await startPages(t, env);
  const url = await pages.brief('desk', asking());
  const dir = pages.folder('desk');
  const send = async (path: string, body: object) => {
    const res = await fetch(`${url}api/${path}`, { method: 'POST', body: JSON.stringify(body) });
    return [res.status, await res.text()] as [number, string];
  };
  const brief = () => numbered(join(dir, 'briefs')).at(-1);
  const save = async (values: object) => (await send('draft', { brief: brief(), key: KEY, picked: [], notes: '', ...values }))[0];
  const submit = (text: string | null, extra: object = {}) =>
    send('submit', { brief: brief(), ...(text !== null && { approves: { [KEY]: text } }), ...extra });
  const out = join(dir, '..', 'out');
  mkdirSync(out);
  const approved = (n: number | string = 1, key = KEY) => new Promise<{ code: number; stderr: string; found: any }>((resolve) => {
    execFile(process.execPath, [join(import.meta.dirname, '..', 'agent-pages', 'ea', 'cli.mts'), 'approved', dir, String(n), key, out],
      { env: { ...process.env, AGENT_PAGES_HOME: join(dir, '..', 'home'), EA_HANDOVER: '' } },
      (err, stdout, stderr) => resolve({ code: err ? 1 : 0, stderr, found: stdout && JSON.parse(stdout) }));
  });
  /** Fails unless the command refuses for this reason and leaves no file, also not that of an earlier run. */
  const refuses = async (why: RegExp, n = 1) => {
    for (const end of ['md', 'args.sh']) writeFileSync(join(out, `${n}+checkout+update.${end}`), 'An earlier run');
    const { code, stderr } = await approved(n);
    assert.deepEqual([code, readdirSync(out)], [1, []], stderr);
    assert.match(stderr, why);
    assert.match(stderr, /Post nothing/);
  };
  const view = async () => (await fetch(`${url}api/view`)).json();
  const answer = (n = 1) => pages.submission('desk', n).submission.workstreams[0].answers[0];
  return { pages, url, dir, out, save, submit, approved, refuses, view, answer, send };
}

test('characters that do not show are found and taken out, and whole emoji stay', () => {
  const fine = 'Café “ok” 👩‍💻 ✔️ 1️⃣ 👍🏽 🇳🇱\n\ttab';
  assert.deepEqual([hasHidden(fine), withoutHidden(fine)], [false, fine]);
  const pasted = 'a\u200bb\u202ec\u00a0d\u{e0101}\u3164\u2800\u2028e\u200d\ufffcf👩‍💻\ufe0f';
  assert.deepEqual([hasHidden(pasted), withoutHidden(pasted)], [true, 'abc def👩‍💻']);
});

test('each profile in a comment is named once, wherever it stands', () => {
  const at = (name: string) => `https://linear.app/acme/profiles/${name}`;
  assert.deepEqual(mentionsIn(`${at('jane')} [x](${at('sam')}) \`${at('kim.b')}\` ${at('jane')}, ${at('lee')}?a HTTPS://LINEAR.APP/acme/profiles/max https://linear.app/acme/issue/SHOP-1 @joe`),
    ['jane', 'sam', 'kim.b', 'lee', 'max']);
});

describe('an update of a ticket', { concurrency: 4 }, () => {
  test('the server writes the options, and the draft of an agent cannot word them', async (t) => {
    const { view, pages } = await setUp(t);
    const [question] = (await view()).workstreams[0].questions;
    assert.deepEqual(question.options.map(({ label, recommended }: any) => [label, recommended]), [[SET, true], [POST, false], [NOT, false]]);
    assert.deepEqual([question.escalated, question.multiSelect, question.draft], [true, false, draft]);
    const bad: [object, RegExp, object?][] = [
      [{}, /the server writes the options/, { options: [{ label: 'Yes', recommended: true }, { label: 'No' }] }],
      [{}, /multiSelect/, { multiSelect: true }],
      [{ ticket: 'SHOP-88; rm' }, /draft\.ticket/],
      [{ comment: ' \n' }, /draft\.comment/],
      [{ comment: 'x'.repeat(20_001) }, /20,000/],
      [{ comment: 'ok \u202eko' }, /characters that do not show/],
      [{ comment: 'ok\u0000' }, /characters that do not show/],
      [{ comment: 'ok\u200b' }, /characters that do not show/],
      [{ comment: 'ok \ud800' }, /characters that do not show/],
      ...['\u3164', '\u2800', '\u034f', '\u{e0101}', '\u2028', '\u00a0', '\u200d', '\ufe0f', '\ue000', '\ufffc'].map((hidden): [object, RegExp] =>
        [{ comment: `ok${hidden}ok` }, /characters that do not show/]),
      [{ to: 'Do\u3164ne' }, /draft\.to/],
      [{ to: 'Do  ne' }, /draft\.to/],
      [{ from: 'Done' }, /draft\.to/],
      [{ to: 'Done\nPost' }, /draft\.to/],
      [{ to: undefined }, /draft\.to/],
    ];
    for (const [changes, why, extra] of bad) await assert.rejects(pages.brief('desk', asking(changes, extra)), why);
    assert.equal((await view()).n, 1);
  });

  test('the file holds the shown text byte for byte, with and without an edit, and says whether the state changes', async (t) => {
    const { save, submit, approved, answer, pages, view } = await setUp(t);
    assert.equal(await save({ picked: [SET] }), 200);
    assert.deepEqual(await submit(COMMENT), [200, '{"ok":true}']);
    const first = await approved();
    assert.equal(first.code, 0, first.stderr);
    const { file, id, argsFile, ...rest } = first.found;
    assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.deepEqual(rest, { ticket: 'SHOP-88', from: 'In Progress', to: 'Done' });
    assert.deepEqual(readFileSync(file), Buffer.from(COMMENT));
    assert.deepEqual(answer(), {
      id: 'update', escalated: true, selected: [SET], notes: '', skipped: false, approved: draft,
    });
    const again = (await approved()).found;
    assert.deepEqual([again.file, again.id], [file, id], 'it can be asked for again until it is handled');

    const mine = '  Guests can pay.  \n\n\n\ttab “quoted” \\n `code`';
    assert.equal(await save({ picked: [POST], edit: { text: mine, newer: false } }), 200);
    assert.equal((await submit(mine))[0], 200);
    const second = await approved(2);
    assert.deepEqual([second.found.ticket, second.found.from, 'to' in second.found, 'argsFile' in second.found], ['SHOP-88', 'In Progress', false, false]);
    assert.deepEqual(readFileSync(second.found.file), Buffer.from(mine));
    assert.notEqual(second.found.id, id);
    assert.deepEqual(readFileSync(file), Buffer.from(COMMENT));

    await pages.brief('desk', asking({ comment: 'One\r\nTwo\rThree \n\n' }));
    const shown = (await view()).workstreams[0].questions[0].draft.comment;
    assert.equal(shown, 'One\nTwo\nThree');
    await save({ picked: [POST] });
    await submit(shown);
    assert.deepEqual(readFileSync((await approved(3)).found.file), Buffer.from('One\nTwo\nThree'));
  });

  test('the commands of the skill post from any folder that is not refused', async (t) => {
    const { save, submit, dir, out } = await setUp(t);
    await save({ picked: [SET] });
    await submit(COMMENT);
    const run = (part: string, name: string) => {
      const folder = join(out, name);
      mkdirSync(folder, { recursive: true });
      return { file: join(folder, '1+checkout+update.md'), ...runFromSkill(part, { dir, submission: 1, key: KEY, folder }) };
    };
    for (const part of ['linear issue comment add', 'linear issue update']) {
      const { args, stderr } = run(part, "O'Lee");
      assert.deepEqual(args, []);
      assert.match(stderr, /another folder/);
    }
    const { args: [, , , , , id, ...rest], file } = run('linear issue comment add', 'a $(id) `id` b');
    assert.match(id, /^[0-9a-f-]{36}$/);
    assert.deepEqual(rest, ['--body-file', file]);
    assert.deepEqual(run('linear issue update', 'a $(id) `id` b').args, ['issue', 'update', 'SHOP-88', '--state=Done']);
  });

  test('the new state reaches the command whole, and the shell runs no part of it', async (t) => {
    const { save, submit, approved, pages } = await setUp(t);
    const to = "Won't do $(id) `id`";
    await pages.brief('desk', asking({ to }));
    await save({ picked: [`Post and set to ${to}`] });
    await submit(COMMENT);
    const { found } = await approved();
    const args = execFileSync('bash', ['-c', `. "$1" && printf '%s\\0' "\${args[@]}"`, 'sh', found.argsFile], { encoding: 'utf8' });
    assert.equal(args, `--state=${to}\0`);
  });

  test('an edit that changes only spaces is an edit of a comment, except at its end, which is cut', async (t) => {
    const { save, submit, approved, view } = await setUp(t);
    await save({ picked: [POST], edit: { text: `${COMMENT} \n`, newer: false } });
    assert.equal((await view()).drafts[KEY].edit, undefined);
    const mine = COMMENT.replace(' email', '  email');
    await save({ picked: [POST], edit: { text: `${mine} \n`, newer: false } });
    assert.equal((await submit(COMMENT))[0], 409);
    assert.equal((await submit(mine))[0], 200);
    assert.deepEqual(readFileSync((await approved()).found.file), Buffer.from(mine));
  });

  for (const [name, values] of Object.entries({
    '"Don\'t post"': { picked: [NOT] },
    '"Don\'t post" with an edit': { picked: [NOT], edit: { text: 'Mine', newer: false } },
    'a cleared pick with a note': { picked: [], notes: 'shorter' },
    '"Explain this" with a pick': { picked: [SET], unclear: true },
  })) {
    test(`${name} approves nothing`, async (t) => {
      const { save, submit, refuses, answer } = await setUp(t);
      await save({ picked: [SET] });
      assert.equal(await save(values), 200);
      assert.equal((await submit(null))[0], 200);
      assert.equal('approved' in answer(), false);
      assert.equal(answer().message, 'edit' in values ? 'Mine' : undefined);
      await refuses(/does not approve/);
    });
  }

  test('an edit alone is no answer, so Submit leaves it on the page', async (t) => {
    const { save, submit, view, pages, url } = await setUp(t);
    await save({ edit: { text: 'Mine', newer: false } });
    assert.equal((await submit(null))[0], 400);
    await fetch(`${url}api/note`, { method: 'POST', body: JSON.stringify({ notes: 'hello' }) });
    assert.equal((await submit(null))[0], 200);
    assert.deepEqual(pages.submission('desk').submission.workstreams, []);
    assert.deepEqual((await view()).drafts[KEY], { picked: [], notes: '', edit: { text: 'Mine', newer: false } });
  });

  test('an approval ends when he opens it again, clears it, answers anew or it is handled', async (t) => {
    const { save, submit, refuses, approved, send, view, out, pages } = await setUp(t);
    const reopened = async () => (await view()).sent[KEY].at;
    await save({ picked: [SET] });
    await submit(COMMENT);
    await save({ picked: [SET], reopened: await reopened() });
    await refuses(/not submitted/);
    await save({ picked: [] });
    await refuses(/not submitted/);
    assert.deepEqual((await view()).drafts[KEY], { picked: [], notes: '' }, 'a reload shows that he took it back');
    assert.equal((await submit(null))[0], 400);
    await save({ picked: [NOT] });
    assert.equal((await submit(null))[0], 200);
    await refuses(/later answer/, 1);
    await refuses(/does not approve/, 2);
    await save({ picked: [POST] });
    await submit(COMMENT);
    await refuses(/later answer/, 1);
    assert.equal((await approved(3)).code, 0);
    assert.deepEqual(readdirSync(out), ['3+checkout+update.md']);
    await pages.write('desk', { kind: 'progress', workstream: 'checkout', text: 'Posted.', handled: [3] });
    assert.match((await approved(3)).stderr, /submission 3 is handled\. Whether its comment on SHOP-88 was posted is not known here/);
    assert.deepEqual(readdirSync(out), []);
    assert.equal((await send('submit', { brief: 1 }))[0], 400);
  });

  test('an undone edit of a sent comment ends the approval of the edited text', async (t) => {
    const { save, submit, refuses, view } = await setUp(t);
    await save({ picked: [SET], edit: { text: 'Mine', newer: false } });
    await submit('Mine');
    const { at } = (await view()).sent[KEY];
    await save({ picked: [SET], edit: null, reopened: at });
    await save({ picked: [], edit: null, reopened: at });
    await refuses(/Post nothing/);
  });

  test('a changed or dropped draft ends an approval, also when the submission answered it', async (t) => {
    const changes: [string, object[]][] = [
      ['comment', [asking({ comment: 'Another text' })]],
      ['state', [asking({ to: 'Canceled' })]],
      ['ticket', [asking({ ticket: 'SHOP-89' })]],
      ['dropped', [workstream('checkout')]],
    ];
    for (const [name, next] of changes) {
      await t.test(name, async (t) => {
        const { save, submit, refuses, pages } = await setUp(t);
        await save({ picked: [SET] });
        await submit(COMMENT);
        await pages.brief('desk', ...next);
        await refuses(/replaced/);
        await pages.brief('desk', asking());
        await refuses(/replaced/);
      });
    }
  });

  test('a changed draft clears the pick and keeps his edit, and another ticket gets neither', async (t) => {
    const { save, submit, pages, view } = await setUp(t);
    await save({ picked: [SET], notes: 'softer', edit: { text: 'Mine', newer: false } });
    await pages.brief('desk', asking({ to: 'Canceled' }));
    assert.deepEqual((await view()).drafts[KEY], { picked: [], notes: 'softer', edit: { text: 'Mine', newer: false } });
    await save({ picked: ['Post and set to Canceled'], notes: 'softer' });
    await pages.brief('desk', asking({ comment: 'New' }));
    assert.deepEqual((await view()).drafts[KEY], { picked: [], notes: 'softer', edit: { text: 'Mine', newer: true } });
    assert.equal(await save({ picked: ['Post and set to Canceled'] }), 400);
    assert.equal((await submit('Mine', { brief: 2 }))[0], 409);

    await pages.brief('desk', asking({ comment: 'New', ticket: 'SHOP-89' }));
    const { drafts, kept } = await view();
    assert.deepEqual([drafts, kept.map(({ key, notes, message }: any) => [key, notes, message])], [{}, [[KEY, 'softer', 'Mine']]]);
  });

  test('Submit is refused unless the page shows the text that it approves', async (t) => {
    const { save, submit, refuses } = await setUp(t);
    await save({ picked: [SET], edit: { text: 'Mine', newer: false } });
    for (const shown of [null, COMMENT, 'Mine ', '']) {
      const [code, why] = await submit(shown);
      assert.deepEqual([code, why], [409, 'the comment for SHOP-88 is not the one that this page shows. Check it, then submit again. If it goes on, reload the page.']);
    }
    await assert.rejects(refuses(/x/), /no submission 1/);
    assert.equal((await submit('Mine'))[0], 200);
  });

  test('an edit on a second device is refused as a conflict', async (t) => {
    const { save, submit, view } = await setUp(t);
    const edit = (text: string, known: (string | null)[]) => save({ edit: { text, newer: false }, changed: ['edit'], base: { edit: known } });
    assert.equal(await edit('From the phone', [null]), 200);
    assert.equal(await edit('From the Mac', [null]), 409);
    assert.equal((await view()).drafts[KEY].edit.text, 'From the phone');
    assert.equal(await save({ picked: [POST], changed: ['picked'], base: { picked: [[]] } }), 200);
    assert.equal((await submit('From the Mac'))[0], 409);
  });

  test('an edit with characters that do not show is kept, and Submit refuses it', async (t) => {
    const { save, submit, view, dir } = await setUp(t);
    const pasted = 'Mine\u200b\u{e0101}';
    assert.equal(await save({ picked: [POST], edit: { text: pasted, newer: false } }), 200);
    const [code, why] = await submit(pasted);
    assert.deepEqual([code, /characters that do not show/.test(why)], [409, true]);
    assert.equal((await view()).drafts[KEY].edit.text, pasted);
    assert.equal(existsSync(join(dir, 'submissions', '1.json')), false);
    await save({ picked: [NOT], edit: { text: pasted, newer: false } });
    assert.equal((await submit(null))[0], 200, 'what is not posted needs no check');
  });

  test('his notes come with the approved text', async (t) => {
    const { save, submit, approved, url } = await setUp(t);
    await save({ picked: [SET], notes: 'Not before Friday' });
    await fetch(`${url}api/note`, { method: 'POST', body: JSON.stringify({ notes: 'Leave out the price' }) });
    assert.equal((await submit(COMMENT))[0], 200);
    const { note, submissionNote } = (await approved()).found;
    assert.deepEqual([note, submissionNote], ['Not before Friday', 'Leave out the price']);
  });

  test('the file replaces a link and leaves its target alone', async (t) => {
    const { save, submit, approved, dir, out } = await setUp(t);
    await save({ picked: [SET] });
    await submit(COMMENT);
    const other = join(dir, '..', 'other');
    writeFileSync(other, 'Other');
    symlinkSync(other, join(out, '1+checkout+update.md'));
    const { file } = (await approved()).found;
    assert.deepEqual([readFileSync(file, 'utf8'), readFileSync(other, 'utf8')], [COMMENT, 'Other']);
  });

  test('the late save of a draft for a ticket that the brief no longer asks about is kept as not sent', async (t) => {
    const { send, pages, view } = await setUp(t);
    await pages.brief('desk', asking({ ticket: 'SHOP-89' }));
    await send('draft', { brief: 1, key: KEY, picked: [SET], notes: '', edit: { text: 'Mine', newer: false } });
    const { drafts, kept } = await view();
    assert.deepEqual([drafts, kept.map(({ message }: any) => message)], [{}, ['Mine']]);
  });

  test('an edit that is too long or cannot be stored as it is gets refused, and the last one stays', async (t) => {
    const { save, view } = await setUp(t);
    assert.equal(await save({ edit: { text: 'x'.repeat(20_000), newer: false } }), 200);
    assert.equal(await save({ edit: { text: 'x'.repeat(20_001), newer: false } }), 400);
    assert.equal(await save({ edit: { text: 'x\ud800', newer: false } }), 400);
    assert.equal((await view()).drafts[KEY].edit.text.length, 20_000);
  });

  test('the command takes only an item and a submission of this desk, and not while another EA has it', async (t) => {
    const { save, submit, approved, dir, out } = await setUp(t);
    await save({ picked: [SET] });
    await submit(COMMENT);
    for (const [n, key] of [[2, KEY], ['1x', KEY], [1, 'checkout'], [1, `${KEY}/../../x`], [1, 'checkout/other'], [1, 'other/update']] as const) {
      assert.equal((await approved(n, key)).code, 1, `${n} ${key}`);
    }
    assert.deepEqual(readdirSync(out), []);
    assert.equal((await approved()).code, 0);
    writeFileSync(join(dir, 'handover.json'), '{');
    assert.equal((await approved()).code, 1);
    assert.deepEqual(readdirSync(out), []);
  });

  test('a submission whose text is not the one that the page shows as sent gives no file', async (t) => {
    const { save, submit, refuses, pages, dir } = await setUp(t);
    await save({ picked: [SET] });
    await submit(COMMENT);
    const stored = pages.submission('desk');
    stored.submission.workstreams[0].answers[0].approved.comment += '!';
    writeFileSync(join(dir, 'submissions', '1.json'), JSON.stringify(stored));
    await refuses(/shows another text/);
  });

  test('the log and the past answers hold the approved comment', async (t) => {
    const { save, submit, pages, view, url, dir } = await setUp(t);
    await save({ picked: [POST], edit: { text: 'Mine', newer: false } });
    await submit('Mine');
    await pages.brief('desk', workstream('checkout'));
    const [{ past }] = (await view()).workstreams;
    const { answers: [answer] } = await (await fetch(new URL(past.href, url))).json();
    assert.deepEqual([answer.answer, answer.comment], [[POST], { ticket: 'SHOP-88', text: 'Mine', isApproved: true }]);
    const log = await new Promise<string>((resolve) => execFile(process.execPath,
      [join(import.meta.dirname, '..', 'agent-pages', 'ea', 'cli.mts'), 'log', dir], (_err, stdout) => resolve(stdout)));
    assert.match(log, /- Choice: Post only\n- Comment for SHOP-88, approved: Mine/);
  });

  test('a posted update makes the server read the ticket again', async (t) => {
    const folder = mkdtempSync(join(tmpdir(), 'approved-linear-'));
    t.after(() => rmSync(folder, { recursive: true, force: true }));
    const linear = await fakeLinear(t, folder);
    const { save, submit, pages, url } = await setUp(t, { env: linear.env });
    await turnOn(new URL('../..', url).href, SHOP);
    await fetch(`${url}api/tickets`);
    const asked = () => linear.askedFor('Tickets').length;
    await until(asked, 1);
    assert.deepEqual(linear.askedFor('Tickets')[0].linked, ['SHOP-88']);
    linear.ahead(10_000);
    await save({ picked: [NOT] });
    await submit(null);
    await pages.write('desk', { kind: 'progress', workstream: 'checkout', text: 'Not posted.', handled: [1] });
    await save({ picked: [SET] });
    await submit(COMMENT);
    await pages.write('desk', { kind: 'progress', workstream: 'checkout', text: 'On it.' });
    assert.equal(asked(), 1);
    await pages.write('desk', { kind: 'progress', workstream: 'checkout', text: 'Posted.', handled: [2] });
    await until(asked, 2);
    assert.deepEqual(linear.asked.filter(({ query }) => /mutation/i.test(query)), []);
  });
});
