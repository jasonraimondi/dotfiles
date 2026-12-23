type Submission = { n: number; path: string };
export type DeskFacts = {
  /** Submissions no `wait` has claimed. */
  unread: Submission[];
  /** Claimed submissions that no brief has marked handled. */
  unhandled: Submission[];
  open: number;
  drafts: number;
};

/** What a session that picks the desk up has to know, most urgent first. */
export function nextLines({ unread, unhandled, open, drafts }: DeskFacts, waiting: boolean): string[] {
  const lines = [
    ...unread.map(({ n, path }) =>
      `do read submission ${n}, which no wait has claimed (ea-page wait claims it): ${path}`
    ),
    ...unhandled.map(({ n, path }) =>
      `do act on submission ${n}, claimed but not marked handled: ${path}`
    ),
  ];
  if (open && !waiting) lines.push('do start a wait: items are open and no wait is running');
  if (open) lines.push(`wait ${open} open for the user`);
  if (drafts) lines.push(`note ${drafts} ${drafts === 1 ? 'draft' : 'drafts'} not sent`);
  return lines.length ? lines : ['note nothing to do'];
}
