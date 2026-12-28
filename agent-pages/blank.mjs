// What counts as an answer to a round, and what became of a question that the user left blank.
// It uses no browser API, so the server and the page share it, and Node can test it.

/** A note alone answers a question, and so does the "Explain this" mark. */
export const isBlank = ({ selected, notes, unclear }) =>
  selected.length === 0 && notes.trim() === '' && !unclear;

/**
 * The option that a question left blank settled on, or null when it stayed undecided. Only a round submitted before
 * blank questions stayed open has one, and it keeps its history.
 */
export const acceptedBlank = ({ status, blanksStayOpen = false }, { escalated, options }) =>
  status === 'submitted' && !blanksStayOpen && !escalated
    ? options.find((o) => o.recommended)?.label ?? null
    : null;

export function submitLabel(answered, total) {
  if (answered < total) return `Submit ${answered} of ${total} answers`;
  return total === 1 ? 'Submit 1 answer' : `Submit ${total} answers`;
}

/**
 * How many questions of a round that is over the user answered. One he marked "Explain this" is still
 * undecided, and an aborted round sends the agent nothing.
 */
export function pastTally({ status, questions }) {
  const drafts = questions.map((q) => q.draft);
  const unclear = drafts.filter((d) => d.unclear).length;
  const answered = drafts.filter((d) => !isBlank(d)).length - unclear;
  if (drafts.length === 0) return '';
  if (status === 'closed' && answered + unclear === 0) return drafts.length === 1 ? '1 question' : `${drafts.length} questions`;
  return [
    `${answered} of ${drafts.length} answered${status === 'closed' ? ' here' : ''}`,
    unclear ? `${unclear} to explain` : '',
    status === 'aborted' && answered + unclear > 0 ? 'not sent' : '',
  ].filter(Boolean).join(', ');
}
