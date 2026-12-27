import { formatWaiter, type LiveWaiter } from '../waiter.mts';
import type { Task } from './brief.mts';

type Submission = { n: number; path: string };
export type DeskFacts = {
  /** Submissions no `wait` has claimed. */
  unread: Submission[];
  /** Claimed submissions that no brief has marked handled. */
  unhandled: Submission[];
  open: number;
  /** Decisions made without the user that he has not vetoed. */
  vetoable: number;
  drafts: number;
  /** Path to the latest brief JSON file when a brief exists on the desk. */
  latestBrief?: string;
  /** In the order of the brief, with the texts of the unfinished tasks each one comes after. */
  tasks: (Task & { after: string[] })[];
};

type DeskTask = DeskFacts['tasks'][number];

const blocked = (task: DeskTask) => task.after.length > 0 || task.waitsOn !== '';

function reason({ after, waitsOn }: DeskTask): string {
  const parts = [
    after.length ? `after ${after.map((text) => `"${text}"`).join(', ')}` : '',
    waitsOn ? `waits on ${waitsOn}` : '',
  ].filter(Boolean);
  return parts.length ? ` (${parts.join('; ')})` : '';
}

/**
 * What a session that picks the desk up has to know, most urgent first. The pids in `waiters` come
 * before the work, because another session may already be doing it.
 */
export function nextLines(
  { unread, unhandled, open, vetoable, drafts, latestBrief, tasks }: DeskFacts,
  waiters: LiveWaiter[],
): string[] {
  const todo = tasks.filter((t) => t.state === 'todo');
  const doing = tasks.filter((t) => t.state === 'doing');
  const lines = [
    ...waiters.map((waiter) => `note a wait already runs on this desk: ${formatWaiter(waiter)}`),
    ...unread.map(({ n, path }) =>
      `do read submission ${n}, which no wait has claimed (ea-page wait claims it): ${path}`
    ),
    ...unhandled.map(({ n, path }) =>
      `do act on submission ${n}, claimed but not marked handled: ${path}`
    ),
    ...todo.filter((t) => !blocked(t)).map((t) => `do start task ${t.id}: ${t.text}`),
  ];
  // He may still send a draft when nothing is open, such as a veto of a decision.
  const expected = open ? 'items are open' : drafts ? 'a draft is not sent' : '';
  if (expected && !waiters.length) lines.push(`do start a wait: ${expected} and no wait is running`);
  if (open) lines.push(`wait ${open} open for the user`);
  lines.push(
    ...todo.filter(blocked).map((t) => `wait task ${t.id}: ${t.text}${reason(t)}`),
    ...doing.map((t) => `note task ${t.id} is in work: ${t.text}${reason(t)}`),
  );
  if (lines.length === 0 && !drafts) lines.push('note nothing to do');
  if (vetoable) lines.push(`note ${vetoable} ${vetoable === 1 ? 'decision' : 'decisions'} the user can still veto`);
  if (drafts) lines.push(`note ${drafts} ${drafts === 1 ? 'draft' : 'drafts'} not sent`);
  if (latestBrief) lines.push(`note latest brief: ${latestBrief}`);
  return lines;
}
