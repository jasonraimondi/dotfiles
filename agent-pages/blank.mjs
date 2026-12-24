// What counts as an answer to a round, and what Submit does with a question that the user leaves blank.
// It uses no browser API, so the server and the page share it, and Node can test it.

/** A note alone answers a question, and so does the "Explain this" mark. */
export const isBlank = ({ selected, notes, unclear }) =>
  selected.length === 0 && notes.trim() === '' && !unclear;

export const blankEffect = (question) =>
  question.escalated ? 'asked again next round' : question.options.find((o) => o.recommended).label;

/** Names what Submit does with the `blank` questions of a round. */
export function submitLabel(blank) {
  const accepted = blank.filter((q) => !q.escalated).length;
  if (accepted === 0) return 'Submit';
  return `Submit, accept ${accepted} ${accepted === 1 ? 'recommendation' : 'recommendations'}`;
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
