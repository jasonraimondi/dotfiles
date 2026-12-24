// What a page holds for one item of a brief, and how a view that arrives from the server changes it.
// It uses no browser API, so Node can test it.
import { isEdit } from './message.mjs';

const FIELDS = ['picked', 'notes', 'edit'];

/**
 * `edit` is the text in the message field and may still be the agent's own text or empty.
 * `savedAt` says for each field when the server confirmed it, and is Infinity while it has not.
 * `reopened` is the time of the sent answer that the user opened again to change it.
 * `sent` is the answer the agent holds, or null.
 */
export const emptyAnswer = () =>
  ({ item: null, mode: 'open', picked: [], notes: '', edit: null, editing: false, reopened: undefined, sent: null, savedAt: {} });

export const locked = (answer) => answer.mode !== 'open';
export const edited = ({ item, edit }) => edit !== null && isEdit(item.message, edit.text);
export const messageText = (answer) => (edited(answer) ? answer.edit.text : answer.item.message ?? '');
export const answered = (answer) =>
  answer.picked.length > 0 || answer.notes.trim() !== '' || edited(answer);
export const unsaved = (answer) => FIELDS.some((field) => answer.savedAt[field] === Infinity);

/** Whether Submit sends this answer. */
export const ready = (answer) => !locked(answer) && answered(answer);

/** Whether the user cleared a sent answer, which a submit does not tell the agent. */
export const keepsSent = (answer) =>
  !locked(answer) && !answered(answer) && answer.sent !== null &&
  (answer.sent.picked.length > 0 || answer.sent.notes.trim() !== '');

/** Whether an item still waits on the user. A note answers a question or a concern, but it does no action. */
export function waiting(answer) {
  const kept = keepsSent(answer);
  if (answer.kind === 'action') return (kept ? answer.sent : answer).picked.length === 0;
  return !kept && !answered(answer);
}

/** Finds the first item that waits, from the workstream at index `start` on and then round from the top. */
export const nextWaiting = (workstreams, start) =>
  [...workstreams.slice(start), ...workstreams.slice(0, start)].flat().find(waiting);

/** Takes what the user entered: values for any of the fields. */
export function enter(answer, values) {
  if (locked(answer)) answer.reopened = answer.mode;
  Object.assign(answer, values, { mode: 'open' });
  for (const field of Object.keys(values)) answer.savedAt[field] = Infinity;
}

/** What a save sends. It leaves out an edit the server has, so it never undoes one made on another page. */
export const toSave = (answer) => ({
  picked: answer.picked,
  notes: answer.notes,
  reopened: answer.reopened,
  ...(answer.savedAt.edit === Infinity ? { edit: edited(answer) ? answer.edit : null } : {}),
});

/** Takes the server's word at time `now` that it has `sent`. What the user changed since stays unsaved. */
export function confirmSaved(answer, sent, now) {
  const current = toSave(answer);
  for (const field of FIELDS) {
    if (field in sent && JSON.stringify(sent[field]) === JSON.stringify(current[field])) answer.savedAt[field] = now;
  }
}

/**
 * Returns what changes in `old` when a view shows this item, draft and sent answer. `asked` is the time
 * the page asked for the view: it cannot hold what the server confirmed later.
 * Whatever is not saved wins and keeps the item open. Whatever is saved follows the server.
 */
export function merge(old, { item, draft, sent }, asked) {
  const isUnsaved = (field) => (old.savedAt[field] ?? 0) > asked;
  if (!draft && sent && !FIELDS.some(isUnsaved)) {
    return { item, mode: sent.at, picked: sent.picked, notes: sent.notes, edit: sent.edit ?? null, editing: false, sent };
  }
  // A sent answer without a draft is not what this open item holds, so it changes no pick and no note.
  const own = (field) => isUnsaved(field) || (!draft && sent);
  const reworded = JSON.stringify(old.item) !== JSON.stringify(item);
  return {
    item,
    mode: 'open',
    // A pick answers the exact words it was made on.
    picked: !own('picked') ? draft?.picked ?? [] : reworded ? [] : old.picked,
    notes: own('notes') ? old.notes : draft?.notes ?? '',
    edit: mergeEdit(old, item.message, (draft ?? sent)?.edit ?? null, isUnsaved('edit')),
    editing: old.editing,
    reopened: draft && sent ? sent.at : old.reopened,
    sent: sent ?? null,
  };
}

function mergeEdit(old, message, saved, isUnsaved) {
  const own = old.edit && { text: old.edit.text, newer: old.edit.newer || old.item.message !== message };
  const next = isUnsaved ? (edited(old) ? own : null) : saved;
  // Space at a line end, or an emptied field, is no edit, but the user may be in the middle of typing it.
  const harmless = old.editing && own && !isEdit(message, own.text);
  return next ?? (harmless ? own : null);
}
