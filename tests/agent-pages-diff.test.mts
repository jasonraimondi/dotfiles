import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseContext, show } from '../agent-pages/excerpt.mts';
import { diffRows } from '../agent-pages/message.mjs';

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

test('a text without an added or removed line is no diff', () => {
  assert.equal(read('const a = 1;', '', '  b - c + d'), undefined);
  assert.equal(read('diff --git a/a b/b', 'rename from a', 'rename to b'), undefined);
  assert.equal(read(''), undefined);
});

test('a diff beside a question goes to the page as lines, whatever ends them', () => {
  const context = parseContext({ label: 'save()', diff: '-a\r\n+b\n\n' }, 'context[0]');
  assert.deepEqual(show(context, String), {
    caption: 'save()',
    rows: ['-a', '+b', ''].map((text) => ({ n: null, text, hit: false })),
    diff: true,
  });
});

test('a diff of over 400 lines is refused with its field, and so is one without a label', () => {
  const diff = (lines: number) => ({ label: 'x', diff: '+a\n'.repeat(lines) });
  assert.doesNotThrow(() => parseContext(diff(400), 'context[0]'));
  assert.throws(() => parseContext(diff(401), 'context[0]'), {
    status: 400, message: 'context[0].diff has 401 lines, over the limit of 400: send only the lines that decide the answer',
  });
  for (const entry of [{ diff: '+a' }, { label: 'x', diff: ['+a'] }]) {
    assert.throws(() => parseContext(entry, 'context[0]'), { status: 400, message: /both "label" and "diff"/ });
  }
});
