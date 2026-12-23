// Reads the Markdown an agent may write into nodes, `{ tag, children, ...attributes }` or a string, and
// writes them as the two kinds of text a clipboard holds. It uses no browser API, so Node can test it.

const WEB_URL = 'https?://(?:[^\\s<>"`()]|\\([^\\s<>"`()]*\\))+';
const MARKS = '`[^`]+`|\\*\\*[^*]+\\*\\*|\\[[^\\]\\n]+\\]\\(' + WEB_URL + '\\)';
const PROSE = new RegExp(`(${MARKS})`, 'i');
const PROSE_AND_URLS = new RegExp(`(${MARKS}|${WEB_URL}(?<![.,;:!?'*\\]]))`, 'i');

/** Reads code, bold and links, and bare URLs too when `urls` is set. */
export function inline(text, urls = false) {
  return text.split(urls ? PROSE_AND_URLS : PROSE).flatMap((part, i) => {
    if (i % 2 === 0) return part || [];
    if (part.startsWith('`')) return { tag: 'code', children: [part.slice(1, -1)] };
    if (part.startsWith('**')) return { tag: 'strong', children: inline(part.slice(2, -2), urls) };
    if (!part.startsWith('[')) return { tag: 'a', href: part, children: [part] };
    const end = part.indexOf('](');
    return { tag: 'a', href: part.slice(end + 2, -1), children: inline(part.slice(1, end)) };
  });
}

const FENCE = /^\s*```[^`]*$/;
const ITEM = /^(\s*)(?:[-*+•]|(\d+)[.)])\s+(.*)$/;
const indentOf = (line) => line.search(/\S/);

function dedent(lines) {
  const least = Math.min(...lines.filter((l) => l.trim()).map(indentOf));
  return lines.map((l) => l.slice(least));
}

/** Reads a whole message: paragraphs, nested lists and code blocks. */
export const blocks = (text) => blocksOf(text.replace(/\r\n?/g, '\n').replace(/\t/g, '    ').split('\n'));

function blocksOf(lines) {
  const found = [];
  let i = 0;
  const take = (belongs) => {
    const start = i;
    while (i < lines.length && belongs(lines[i])) i++;
    return lines.slice(start, i);
  };
  while (i < lines.length) {
    const item = ITEM.exec(lines[i]);
    if (!lines[i].trim()) {
      i++;
    } else if (FENCE.test(lines[i])) {
      i++;
      const code = take((l) => !FENCE.test(l));
      i++;
      found.push({ tag: 'pre', children: [{ tag: 'code', children: [dedent(code).join('\n')] }] });
    } else if (item) {
      const [, indent, number, first] = item;
      i++;
      const rest = take((l) => !l.trim() || indentOf(l) > indent.length);
      const [lead, ...others] = blocksOf([first, ...dedent(rest)]);
      const li = { tag: 'li', children: lead?.tag === 'p' ? [...lead.children, ...others] : lead ? [lead, ...others] : [] };
      const tag = number ? 'ol' : 'ul';
      const list = found.at(-1);
      if (list?.tag === tag) list.children.push(li);
      else found.push({ tag, ...(number && number !== '1' ? { start: Number(number) } : {}), children: [li] });
    } else {
      const paragraph = take((l) => l.trim() && !FENCE.test(l) && !ITEM.test(l));
      found.push({ tag: 'p', children: inline(paragraph.map((l) => l.trim()).join('\n'), true) });
    }
  }
  return found;
}

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
const escape = (text) => String(text).replace(/[&<>"]/g, (c) => ESCAPES[c]);

export function toHtml(nodes, breaks = true) {
  return nodes.map((node) => {
    if (typeof node === 'string') return breaks ? escape(node).replaceAll('\n', '<br>') : escape(node);
    const { tag, children, ...attributes } = node;
    const written = Object.entries(attributes).map(([name, value]) => ` ${name}="${escape(value)}"`).join('');
    return `<${tag}${written}>${toHtml(children, breaks && tag !== 'pre')}</${tag}>`;
  }).join('');
}

const BLOCKS = ['p', 'pre', 'ul', 'ol'];

/** Writes nodes without marks. `gap` goes between blocks: a blank line, except inside a list. */
export function toPlain(nodes, gap = '\n\n') {
  return nodes.map((node, i) => {
    const before = i > 0 && BLOCKS.includes(node.tag) ? gap : '';
    return before + plain(node);
  }).join('');
}

function plain(node) {
  if (typeof node === 'string') return node;
  const { tag, children, href, start = 1 } = node;
  if (tag === 'ul' || tag === 'ol') {
    return children.map((li, i) => {
      const marker = tag === 'ul' ? '• ' : `${start + i}. `;
      return marker + toPlain(li.children, '\n').replaceAll('\n', '\n' + ' '.repeat(marker.length));
    }).join('\n');
  }
  const text = toPlain(children);
  return tag === 'a' && text !== href ? `${text} (${href})` : text;
}
