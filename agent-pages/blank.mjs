// What Submit does with a question of a round that the user leaves blank.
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
