// Reads the Markdown an agent may write into nodes, `{ tag, children, ...attributes }` or a string, and
// writes them as the two kinds of text a clipboard holds. It uses no browser API, so Node can test it.

const URL_CHARACTER = '[^\\s<>"“”‘’`()[\\]]';
const WEB_URL = String.raw`https?://(?:${URL_CHARACTER}|\(${URL_CHARACTER}*\)|\[${URL_CHARACTER}*\])+`;
const CODE = '```[^`]+```|`[^`]+`';
// Close to CommonMark, but in doubt the marks stay: `src/**/a`, `f(**args)` and `2**3` are not bold.
const IN_BOLD = String.raw`(?:${CODE}|(?!${CODE}|\*\*)[^])`;
const BOLD_OPENS = String.raw`(?<![\p{L}\p{N}_/.*\\)\]])\*\*(?![\s*]|/${IN_BOLD}*/\*\*)`;
const BOLD_CLOSES = String.raw`(?<!\s)\*\*(?![*\p{N}]|(?<=[\p{P}\p{S}]\*\*)[\p{L}_/])`;
const MARKS = String.raw`${CODE}|${BOLD_OPENS}${IN_BOLD}+${BOLD_CLOSES}|\[[^\]\n]+\]\(${WEB_URL}\)`;
const PROSE = new RegExp(`(${MARKS})`, 'iu');
const PROSE_AND_URLS = new RegExp(`(${MARKS}|${WEB_URL}(?<![.,;:!?'*]))`, 'iu');

/** Reads code, bold and links, and bare URLs too when `urls` is set. */
export function inline(text, urls = false) {
  return text.split(urls ? PROSE_AND_URLS : PROSE).flatMap((part, i) => {
    if (i % 2 === 0) return part || [];
    if (part.startsWith('`')) return { tag: 'code', children: [part.replace(/^`+|`+$/g, '')] };
    if (part.startsWith('**')) return { tag: 'strong', children: inline(part.slice(2, -2), urls) };
    if (!part.startsWith('[')) return { tag: 'a', href: part, children: [part] };
    const end = part.indexOf('](');
    return { tag: 'a', href: part.slice(end + 2, -1), children: inline(part.slice(1, end)) };
  });
}

const FENCE = /^\s*```\s*([^\s`]*)\s*$/;
const FENCE_END = /^\s*```\s*$/;
const ITEM = /^(\s*)(?:[-*+•]|(0|[1-9]\d{0,8})[.)])\s+(.*)$/;
const TAB = 4;
const indentOf = (line) => /^\s*/.exec(line)[0].replaceAll('\t', ' '.repeat(TAB)).length;

/** Takes up to `width` columns of white space off the start of a line. */
function dedent(line, width) {
  let i = 0;
  for (let column = 0; column < width && /\s/.test(line.charAt(i)); i++) column += line[i] === '\t' ? TAB : 1;
  return line.slice(i);
}

const MERGE_DIFF = /^(?:@@@|diff --(?:cc|combined) )/;
const HUNK_LINE = /^(?:@@| |-(?!-- )|\+(?!\+\+ ))/;
const KINDS = { '+': 'added', '-': 'removed' };

/**
 * Reads the lines of a diff. Gives nothing when no line is added or removed, and for the diff of a merge, whose lines
 * have a mark for each parent.
 * @param {string[]} lines
 */
export function diffRows(lines) {
  if (lines.some((line) => MERGE_DIFF.test(line))) return;
  const hasHunks = lines.some((line) => /^@@/.test(line));
  let isHead = false;
  const rows = lines.map((line, i) => {
    // A removed SQL comment also starts with `--- `, so only the place of the two lines tells that they name
    // files. Without hunks to give the place, the names that git writes tell it.
    const isGitNames = !hasHunks && /^--- (?:a\/|\/dev\/null)/.test(line) && /^\+\+\+ (?:b\/|\/dev\/null)/.test(lines[i + 1]);
    const isNames = isGitNames || (/^--- /.test(line) && /^\+\+\+ /.test(lines[i + 1]) && (i === 0 || /^@@/.test(lines[i + 2])));
    if (HUNK_LINE.test(line)) isHead = false;
    if (isNames || /^diff --git /.test(line)) isHead = true;
    const kind = isHead || /^(?:@@|\\ )/.test(line) ? 'head' : KINDS[line[0]] ?? '';
    if (/^\+\+\+ /.test(line)) isHead = false;
    return { kind, text: kind && kind !== 'head' ? line.slice(1) : line };
  });
  if (!rows.some(({ kind }) => kind && kind !== 'head')) return;
  // Agents also write diffs without the space that starts an unchanged line.
  if (!rows.every(({ kind, text }) => kind || !text || text.startsWith(' '))) return rows;
  return rows.map((row) => (row.kind ? row : { ...row, text: row.text.slice(1) }));
}

/** Reads a whole message: paragraphs, nested lists and code blocks. A block that is a diff has its rows in `diff`. */
export const blocks = (text) => blocksOf(text.split(/\r\n?|\n/));

function blocksOf(lines) {
  const found = [];
  let i = 0;
  let number = 0;
  const take = (belongs) => {
    const start = i;
    while (i < lines.length && belongs(lines[i])) i++;
    return lines.slice(start, i);
  };
  /** The line that closes a code block opened on line `at`. Marks that nothing closes are text. */
  const fenceEnd = (at) => (FENCE.test(lines[at]) ? lines.findIndex((l, n) => n > at && FENCE_END.test(l)) : -1);
  while (i < lines.length) {
    const item = ITEM.exec(lines[i]);
    const end = fenceEnd(i);
    if (!lines[i].trim()) {
      i++;
    } else if (end !== -1) {
      const code = lines.slice(i + 1, end).map((l) => dedent(l, indentOf(lines[i])));
      const diff = FENCE.exec(lines[i])[1] === 'diff' && diffRows(code);
      i = end + 1;
      found.push({ tag: 'pre', ...(diff && { diff }), children: [{ tag: 'code', children: [code.join('\n')] }] });
    } else if (item) {
      const [, indent, typed, first] = item;
      i++;
      const rest = take((l) => !l.trim() || indentOf(l) > indentOf(indent));
      const width = Math.min(...rest.filter((l) => l.trim()).map(indentOf));
      const [lead, ...others] = blocksOf([first, ...rest.map((l) => dedent(l, width))]);
      const children = lead?.tag === 'p' ? [...lead.children, ...others] : lead ? [lead, ...others] : [];
      const tag = typed ? 'ol' : 'ul';
      const list = found.at(-1)?.tag === tag ? found.at(-1) : null;
      // The page and a paste count by themselves, so a number is written only where the count breaks.
      const expected = list ? number + 1 : 1;
      number = Number(typed);
      const counted = !typed || number === expected;
      const li = { tag: 'li', ...(list && !counted ? { value: number } : {}), children };
      if (list) list.children.push(li);
      else found.push({ tag, ...(counted ? {} : { start: number }), children: [li] });
    } else {
      const start = i;
      const paragraph = take((l) => i === start || (l.trim() && !ITEM.test(l) && fenceEnd(i) === -1));
      found.push({ tag: 'p', children: inline(paragraph.map((l) => l.trim()).join('\n'), true) });
    }
  }
  return found;
}

// An emoji needs some of these characters, so whole emoji are matched first.
const EMOJI_OR_HIDDEN = /(\p{RGI_Emoji})|(\p{Zs})|[[\p{C}\p{Default_Ignorable_Code_Point}\p{Z}\u2800\ufffc\u{1d159}]--[\n\t]]/gv;

/** The text without what nobody can see in it. A space of another kind becomes an ordinary one. */
export const withoutHidden = (text) => text.replace(EMOJI_OR_HIDDEN, (_, emoji, space) => emoji ?? (space ? ' ' : ''));

/** Whether a text holds characters that do not show, or that look like an ordinary space. */
export const hasHidden = (text) => withoutHidden(text) !== text;

/** The people that a comment can notify: Linear turns the plain address of a profile into a mention. */
export const mentionsIn = (text) =>
  [...new Set([...text.matchAll(/linear\.app(?::\d+)?\/+[^\s\/]+\/+profiles\/+([^\s\/?#()[\]<>"'`]+)/gi)].map(([, name]) => name.replace(/[.,;:!*_]+$/, '')))];

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
const escape = (text) => String(text).replace(/[&<>"]/g, (c) => ESCAPES[c]);

function toHtml(nodes, breaks = true) {
  return nodes.map((node) => {
    if (typeof node === 'string') return breaks ? escape(node).replaceAll('\n', '<br>') : escape(node);
    const { tag, children, diff, ...attributes } = node;
    const written = Object.entries(attributes).map(([name, value]) => ` ${name}="${escape(value)}"`).join('');
    return `<${tag}${written}>${toHtml(children, breaks && tag !== 'pre')}</${tag}>`;
  }).join('');
}

const BLOCKS = ['p', 'pre', 'ul', 'ol'];

/** Writes nodes without marks. `gap` goes between blocks: a blank line, except inside a list. */
function toPlain(nodes, gap = '\n\n') {
  return nodes.map((node, i) => {
    const before = i > 0 && BLOCKS.includes(node.tag) ? gap : '';
    return before + plain(node);
  }).join('');
}

function plain(node) {
  if (typeof node === 'string') return node;
  const { tag, children, href, start = 1 } = node;
  if (tag === 'ul' || tag === 'ol') {
    let number = start - 1;
    return children.map((li) => {
      number = li.value ?? number + 1;
      const marker = tag === 'ul' ? '• ' : `${number}. `;
      return marker + toPlain(li.children, '\n').replaceAll('\n', '\n' + ' '.repeat(marker.length));
    }).join('\n');
  }
  const text = toPlain(children);
  return tag === 'a' && text !== href ? `${text} (${href})` : text;
}

const withoutLineEnds = (text) => text.split(/\r\n?|\n/).map((line) => line.trimEnd()).join('\n').trimEnd();

/** Whether `text` is an edit of `message`: not empty, and different in more than the space at line ends. */
export const isEdit = (message, text) =>
  text.trim() !== '' && withoutLineEnds(text) !== withoutLineEnds(message ?? '');

/** The text of a message for each type a clipboard holds. */
export function clipboardTypes(text) {
  const nodes = blocks(text);
  return { 'text/html': toHtml(nodes), 'text/plain': toPlain(nodes) };
}
