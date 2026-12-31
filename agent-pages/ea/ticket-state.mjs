// When the work of a workstream and the state of its ticket disagree.
// It uses no browser API, so Node can test it.

const NOT_STARTED = ['triage', 'backlog', 'unstarted'];
const CLOSED = ['completed', 'canceled', 'duplicate'];
const FRESH_MS = 10 * 60_000;
const MAX_STATE = 20;

/**
 * The numbers of the tickets that a workstream works on or drafts an update for.
 * @param {{ tickets?: string[]; questions: { draft?: { ticket?: string; title?: string } }[] }} ws
 * @returns {string[]}
 */
export const ticketsOf = ({ tickets = [], questions }) => [...tickets, ...questions.flatMap(({ draft }) => draft?.ticket ?? [])];

/** Whether a state that was read `age` milliseconds ago still counts. The age is below zero after a clock was set back. */
export const isFresh = (age) => Math.abs(age) < FRESH_MS;

/** How the two disagree, in words. Empty when they agree, or when the state of the ticket is old or not known. */
export function difference({ status, tasks, isTicketCard = false }, ticket, age) {
  // Such a card is done once the ticket exists, and says nothing of the work.
  if (isTicketCard || !ticket || !isFresh(age)) return '';
  const { type } = ticket;
  // The line shows the whole name too, and has room for only so many words here.
  const state = ticket.state.length > MAX_STATE ? `${ticket.state.slice(0, MAX_STATE)}…` : ticket.state;
  const isNotStarted = NOT_STARTED.includes(type);
  if (status === 'done') return isNotStarted || type === 'started' ? `The work here is done, but the ticket is still ${state}.` : '';
  if (CLOSED.includes(type)) return 'The ticket is closed, but work here is open.';
  return isNotStarted && tasks.some((task) => task.state === 'doing') ? `Work has begun, but the ticket is still ${state}.` : '';
}
