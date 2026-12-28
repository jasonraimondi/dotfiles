import { statSync } from 'node:fs';

/** An agent that waits reads an answer well within this time, so the page says nothing before it. */
const GRACE_MS = 5_000;
/** A `wait` reads from disk and tells the server nothing, so the page has to ask. */
const ASK_AGAIN_MS = 3_000;

/** What a page needs to show the answers no agent has read. */
export type Unread = {
  /** The rounds or submissions that have been unread for longer than an agent that waits needs. */
  late: number[];
  /** The milliseconds after which the page asks again, so it needs no clock that agrees with the server. */
  askAgainIn: number;
  /** What the user gives an agent. It holds no answer. */
  message: string;
};

export const shellQuote = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;

/** `files` were last written when the user pressed Submit. */
export function unreadAnswers(
  files: { n: number; path: string }[],
  { where, command, dir }: { where: string; command: string; dir: string },
): Unread | null {
  if (files.length === 0) return null;
  const now = Date.now();
  const answers = files.map(({ n, path }) => ({ n, age: now - Math.floor(statSync(path).mtimeMs) }));
  const late = answers.filter(({ age }) => age >= GRACE_MS).map(({ n }) => n);
  const run = files.length === 1
    ? 'Run this command to read them:'
    : `Run this command ${files.length} times to read them, because each run reads only one of my ${files.length} submissions:`;
  return {
    late,
    askAgainIn: Math.min(...answers.map(({ age }) => age >= GRACE_MS ? ASK_AGAIN_MS : GRACE_MS - age)),
    message: `I submitted answers on ${where}, and no agent has read them yet. ${run}

${command} ${shellQuote(dir)}

Then continue the work. If you do not know this work, read the files in that folder first.`,
  };
}
