import { formatWaiter, type LiveWaiter } from '../waiter.mts';
import type { Place } from '../linear.mts';
import type { Task } from './brief.mts';
import { MOST_AT_ONCE } from './parallel.mts';

type Submission = { n: number; path: string; message?: { workstream: string; mode: string; size?: string } };
export type DeskFacts = {
  /** Submissions no `wait` has claimed. */
  unread: Submission[];
  /** Claimed submissions that no brief has marked handled. */
  unhandled: Submission[];
  open: number;
  /** The keys of the items that the user put off, which `open` leaves out. */
  putOff: string[];
  /** Decisions made without the user that he has not vetoed. */
  vetoable: number;
  drafts: number;
  /** The ids of new requests that no brief has taken up. */
  requests: string[];
  /** How many ideas the user saved for later and has not started. */
  saved: number;
  /** Whether "Work in parallel" is on. */
  parallel: boolean;
  /** The ids of the workstreams and new requests that he starred. A star rests while its workstream is done. */
  starred: string[];
  /** Where the settings put a new ticket, or nothing for None. */
  ticketPlace?: Place;
  /** The numbers of the open tickets on this Mac. */
  tickets?: string[];
  /** Path to the latest brief JSON file when a brief exists on the desk. */
  latestBrief?: string;
  /** In the order of the brief, each with its workstream and the texts of the unfinished tasks it comes after. */
  tasks: (Task & { workstream: string; after: string[] })[];
};

type DeskTask = DeskFacts['tasks'][number];

const blocked = (task: DeskTask) => task.after.length > 0 || task.waitsOn !== '';

function reason({ after, waitsOn }: DeskTask, star: string): string {
  const parts = [
    star,
    after.length ? `after ${after.map((text) => `"${text}"`).join(', ')}` : '',
    waitsOn ? `waits on ${waitsOn}` : '',
  ].filter(Boolean);
  return parts.length ? ` (${parts.join('; ')})` : '';
}

const what = ({ n, message }: Submission) =>
  message ? `submission ${n}, a message on ${message.workstream} (mode ${[message.mode, message.size].filter(Boolean).join(', ')}),` : `submission ${n},`;

/**
 * What a session that picks the desk up has to know, most urgent first. The pids in `waiters` come
 * before the work, because another session may already be doing it.
 */
export function nextLines(
  { unread, unhandled, open, putOff, vetoable, drafts, requests, saved, ticketPlace, tickets, parallel, starred, latestBrief, tasks }: DeskFacts,
  waiters: LiveWaiter[],
  handover: { alone: boolean; lines: string[] } = { alone: false, lines: [] },
): string[] {
  if (handover.alone) return handover.lines;
  const isStarred = (id: string) => starred.includes(id);
  const unfinished = tasks.filter((t) => t.state === 'todo' || t.state === 'doing');
  const needed = new Set(unfinished.filter((t) => isStarred(t.workstream)).flatMap((t) => t.needs));
  // The loop also reaches what it adds.
  for (const id of needed) unfinished.find((t) => t.id === id)?.needs.forEach((need) => needed.add(need));
  const rank = (t: DeskTask) => (isStarred(t.workstream) ? 0 : needed.has(t.id) ? 1 : 2);
  const about = (t: DeskTask) => `${t.text}${reason(t, ['starred', 'a starred card needs it', ''][rank(t)])}`;
  const todo = tasks.filter((t) => t.state === 'todo').sort((a, b) => rank(a) - rank(b));
  const doing = tasks.filter((t) => t.state === 'doing');
  const ready = todo.filter((t) => !blocked(t));
  // A task that waits for somebody has no helper.
  const working = doing.filter(({ waitsOn }) => waitsOn === '').length;
  const room = parallel ? Math.max(0, MOST_AT_ONCE - working) : Infinity;
  const lines = [
    ...handover.lines,
    ...waiters.map((waiter) => `note a wait already runs on this desk: ${formatWaiter(waiter)}`),
    ...unread.map((s) =>
      `do read ${what(s)} which no wait has claimed (ea-page wait claims it): ${s.path}`
    ),
    ...unhandled.map((s) =>
      `do act on ${what(s)} claimed but not marked handled: ${s.path}`
    ),
    ...[...requests.filter(isStarred), ...requests.filter((id) => !isStarred(id))].map((id) =>
      `do put request ${id} on the brief as a workstream with that id, or continue it in another one with ea-page fold`
    ),
    ...(parallel && room && ready.length
      ? [`do start up to ${Math.min(room, ready.length)} of the tasks below now, ${ready.some((t) => rank(t) < 2) ? 'in this order, ' : ''}side by side, each in its own checkout, and only what he approved: nobody works on them`]
      : []),
    ...(room ? ready.map((t) => `do start task ${t.id}: ${about(t)}`) : []),
  ];
  // He may still send a draft when nothing is open, such as a veto of a decision.
  const expected = open || putOff.length ? 'items are open' : drafts ? 'a draft is not sent' : '';
  if (expected && !waiters.length) lines.push(`do start a wait: ${expected} and no wait is running`);
  if (open) lines.push(`wait ${open} open for the user`);
  lines.push(
    ...(room ? [] : ready.map((t) => `wait task ${t.id}: ${about(t)} (${working} tasks are in work, the most at once)`)),
    ...todo.filter(blocked).map((t) => `wait task ${t.id}: ${about(t)}`),
    ...doing.map((t) => `note task ${t.id} is in work: ${about(t)}`),
  );
  if (putOff.length) lines.push(`note he put off ${putOff.join(', ')}: unanswered, so it approves nothing. Keep it on the brief word for word, and do not ask again or remind him`);
  if (saved) lines.push(`note ${saved} ${saved === 1 ? 'idea' : 'ideas'} the user saved for later on this desk`);
  if (lines.length === 0 && !drafts) lines.push('note nothing to do');
  if (ticketPlace) lines.push(`note Tickets is set to ${ticketPlace === 'local' ? 'On this Mac' : 'Linear'} for this repository`);
  if (tickets?.length) lines.push(`note ${tickets.length} open ${tickets.length === 1 ? 'ticket' : 'tickets'} on this Mac, ${tickets.join(', ')}: ea-page tickets <desk> prints ${tickets.length === 1 ? 'it' : 'them'}`);
  if (parallel) lines.push(`note "Work in parallel" is on: at most ${MOST_AT_ONCE} tasks in work at once. It approves no task, merge, install or message`);
  if (starred.length) lines.push(`note he starred ${starred.join(', ')}: start the tasks there first. A star approves nothing and stops nothing that runs`);
  if (vetoable) lines.push(`note ${vetoable} ${vetoable === 1 ? 'decision' : 'decisions'} the user can still veto`);
  if (drafts) lines.push(`note ${drafts} ${drafts === 1 ? 'draft' : 'drafts'} not sent`);
  if (latestBrief) lines.push(`note latest brief: ${latestBrief}`);
  return lines;
}
