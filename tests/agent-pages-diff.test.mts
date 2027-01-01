import assert from 'node:assert/strict';
import { test } from 'node:test';
import { context, show } from '../agent-pages/excerpt.mts';
import { blocks, diffRows } from '../agent-pages/message.mjs';
import { list, object, parse } from '../agent-pages/schema.mts';

const parseContext = (value: unknown) => parse(object({ context: list(context) }), { context: [value] }).context[0];
const read = (...lines: string[]) => diffRows(lines)?.map(({ kind, text }) => `${kind}|${text}`);

test('added and removed lines lose their mark, and the lines between them the space before them', () => {
  assert.deepEqual(read(' keep', '-  old', '+  new', '+', '', '   deeper'), [
    '|keep', 'removed|  old', 'added|  new', 'added|', '|', '|  deeper',
  ]);
});

test('lines that an agent wrote without the space of a diff keep their indent', () => {
  assert.deepEqual(read('save() {', '-  old', '+  new', '  keep', '}'), [
    '|save() {', 'removed|  old', 'added|  new', '|  keep', '|}',
  ]);
});

test('the names of files and the places of hunks are neither added nor removed', () => {
  assert.deepEqual(
    read(
      'diff --git a/a.sql b/a.sql', 'new file mode 100644', 'index 1..2', '--- /dev/null', '+++ b/a.sql', '@@ -1 +1,2 @@ top',
      ' keep', '--- an old comment', '+++ i', '\\ No newline at end of file',
      '--- a/b.sql', '+++ b/b.sql', '@@ -1 +1 @@', '-x',
    ),
    [
      'head|diff --git a/a.sql b/a.sql', 'head|new file mode 100644', 'head|index 1..2', 'head|--- /dev/null', 'head|+++ b/a.sql',
      'head|@@ -1 +1,2 @@ top', '|keep', 'removed|-- an old comment', 'added|++ i', 'head|\\ No newline at end of file',
      'head|--- a/b.sql', 'head|+++ b/b.sql', 'head|@@ -1 +1 @@', 'removed|x',
    ],
  );
  assert.deepEqual(read('--- a/a.ts', '+++ b/a.ts', '-x'), ['head|--- a/a.ts', 'head|+++ b/a.ts', 'removed|x']);
});

test('a second file is named by its two lines, also without the place of a hunk', () => {
  assert.deepEqual(read('--- a/x', '+++ b/x', '-old', '--- a/y', '+++ /dev/null', '-gone', '--- /dev/null', '+++ b/z', '+new'), [
    'head|--- a/x', 'head|+++ b/x', 'removed|old', 'head|--- a/y', 'head|+++ /dev/null', 'removed|gone',
    'head|--- /dev/null', 'head|+++ b/z', 'added|new',
  ]);
});

test('changes after a header without the names of the files are still added and removed', () => {
  assert.deepEqual(
    read(
      'diff --git a/x b/x', 'index 1..2', '@@ -1 +1 @@', '-old', '+new',
      'diff --git a/y b/y', ' -- keep', '-gone',
      'diff --git a/z b/z', '+first',
    ),
    [
      'head|diff --git a/x b/x', 'head|index 1..2', 'head|@@ -1 +1 @@', 'removed|old', 'added|new',
      'head|diff --git a/y b/y', '|-- keep', 'removed|gone',
      'head|diff --git a/z b/z', 'added|first',
    ],
  );
});

test('changed lines that look like the names of files stay changes inside a hunk', () => {
  assert.deepEqual(read('--- a/q.sql', '+++ b/q.sql', '@@ -1,3 +1,3 @@', ' select 1;', '--- a/path', '+++ b/path', ' select 3;'), [
    'head|--- a/q.sql', 'head|+++ b/q.sql', 'head|@@ -1,3 +1,3 @@', '|select 1;', 'removed|-- a/path', 'added|++ b/path', '|select 3;',
  ]);
});

test('a changed comment after a header without the names of the files is a change', () => {
  assert.deepEqual(read('diff --git a/x b/x', '+-- new comment', '+select 1;'), ['head|diff --git a/x b/x', 'added|-- new comment', 'added|select 1;']);
  assert.deepEqual(read('diff --git a/x b/x', '@@ -1 +0,0 @@', '--- old comment'), [
    'head|diff --git a/x b/x', 'head|@@ -1 +0,0 @@', 'removed|-- old comment',
  ]);
});

test('the diff of a merge, with a mark for each parent, is not read as a diff', () => {
  const merged = ['  a', ' +from main', '+ from branch', '++resolved'];
  assert.equal(read('@@@ -1,3 -1,3 +1,4 @@@', ...merged), undefined);
  assert.equal(read('diff --cc a.txt', ...merged), undefined);
  assert.equal(read('diff --combined a.txt', ...merged), undefined);
});

test('only a code block that is called a diff is read as one', () => {
  const kinds = (language: string) =>
    blocks(`\`\`\`${language}\n- one\n+ two\n\`\`\``).map(({ diff }: { diff?: { kind: string }[] }) => diff?.map(({ kind }) => kind));
  assert.deepEqual(kinds('diff'), [['removed', 'added']]);
  assert.deepEqual(kinds(''), [undefined]);
  assert.deepEqual(kinds('yaml'), [undefined]);
});

test('a text without an added or removed line is no diff', () => {
  assert.equal(read('const a = 1;', '', '  b - c + d'), undefined);
  assert.equal(read('diff --git a/a b/b', 'rename from a', 'rename to b'), undefined);
  assert.equal(read(''), undefined);
});

test('a diff beside a question goes to the page as lines, whatever ends them', () => {
  const diff = parseContext({ label: 'save()', diff: '-a\r\n+b\n\n' });
  assert.deepEqual(show(diff, String, String), {
    caption: 'save()',
    rows: ['-a', '+b', ''].map((text) => ({ n: null, text, hit: false })),
    diff: true,
  });
});

test('a diff of over 400 lines is refused with its field, and so is one without a label', () => {
  const diff = (lines: number) => ({ label: 'x', diff: '+a\n'.repeat(lines) });
  assert.doesNotThrow(() => parseContext(diff(400)));
  assert.throws(() => parseContext(diff(401)), {
    status: 400, message: 'context[0].diff has 401 lines, over the limit of 400: send only the lines that decide the answer',
  });
  for (const entry of [{ diff: '+a' }, { label: 'x', diff: ['+a'] }]) {
    assert.throws(() => parseContext(entry), { status: 400, message: /both "label" and "diff"/ });
  }
});
