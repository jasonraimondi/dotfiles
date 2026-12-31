// Text of other people, and the line of the model about it, as the page may show them.
const MAX_LINE = 140;
/** A line with this many words in a row from a message counts as a quote of it. */
const QUOTE_WORDS = 8;

export const cut = (text: string, max: number) => {
  const letters = [...text];
  return letters.length > max ? `${letters.slice(0, max - 1).join('').trimEnd()}…` : text;
};
export const tidy = (text: string) => text.replace(/\p{Cf}/gu, '').replace(/[\p{Cc}\s]+/gu, ' ').trim();

const wordsOf = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/** Each run of words in a text that is long enough to count as a quote. */
export function runsOf(text: string): Set<string> {
  const words = wordsOf(text);
  return new Set(words.slice(QUOTE_WORDS - 1).map((_, i) => words.slice(i, i + QUOTE_WORDS).join(' ')));
}

/** Also finds a name like `notes.pdf`, because no list of domains is complete. */
const ADDRESS = /:\/\/|\bwww\.|[\p{L}\p{N}]\.\p{L}{2}|\d(?:\.\d+){3}/iu;

/** The line of the model as the page may show it, or null for one that is empty, has an address or quotes a message. */
export function lineOf(value: unknown, raw: Set<string>): string | null {
  const line = typeof value === 'string' ? tidy(value) : '';
  if (!line || ADDRESS.test(line) || !runsOf(line).isDisjointFrom(raw)) return null;
  return cut(line, MAX_LINE);
}
