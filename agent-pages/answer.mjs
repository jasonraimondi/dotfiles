// What a page holds for one item of a brief or one card of a grill, and how a view that arrives from the
// server changes it.
// It uses no browser API, so Node can test it.
import { isEdit } from './message.mjs';

const FIELDS = ['picked', 'notes', 'edit', 'unclear'];

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const withoutFiles = (entries) => entries?.map((e) => (e.image ? { picture: e.label } : e));
const wordsOf = (item) =>
  ({ ...item, panel: undefined, context: withoutFiles(item?.context), images: withoutFiles(item?.images) });

/**
 * Whether an item still asks the same, so its answer stands. The answers of other agents can come later, and a picture
 * can be taken again.
 */
export const sameWords = (a, b) => same(wordsOf(a), wordsOf(b));

/**
 * `edit` is the text in the message field and may still be the agent's own text or empty.
 * `unclear` says that the user asked the agent to explain the question.
 * `savedAt` says for each field when the server confirmed it, and is Infinity while it has not.
 * `reopened` is the time of the sent answer that the user opened again to change it.
 * `sent` is the answer the agent holds, or null.
 * `agentText` is the edited message the agent holds, or null. It stays when the user undoes a sent edit.
 */
export const emptyAnswer = () =>
  ({
    item: null, mode: 'open', picked: [], notes: '', edit: null, unclear: false, editing: false, reopened: undefined, sent: null,
    agentText: null, savedAt: {}, attachments: [],
  });

export const locked = (answer) => answer.mode !== 'open';
export const edited = ({ item, edit }) => edit !== null && isEdit(item.message, edit.text);
export const messageText = (answer) => (edited(answer) ? answer.edit.text : answer.item.message ?? '');
/** Whether the agent holds an edited message that is not the text shown here. */
export const agentHasOther = (answer) => answer.agentText !== null && answer.agentText !== messageText(answer);
/** The reason for a veto that the user took back is no answer. */
export const answered = (answer) =>
  answer.picked.length > 0 ||
  (answer.kind !== 'decision' && (answer.notes.trim() !== '' || edited(answer) || answer.unclear));
export const unsaved = (answer) => FIELDS.some((field) => answer.savedAt[field] === Infinity);

/** Whether Submit sends this answer. */
export const ready = (answer) => !locked(answer) && answered(answer);

/** Whether the user cleared a sent answer, which a submit does not tell the agent. */
export const keepsSent = (answer) =>
  !locked(answer) && !answered(answer) && answer.sent !== null &&
  (answer.sent.picked.length > 0 || answer.sent.notes.trim() !== '' || answer.sent.unclear === true);

/**
 * Whether an item still waits on the user. A note answers a question or a concern, but it does no action, and a decision
 * made without him never waits.
 */
export function waiting(answer) {
  if (answer.kind === 'decision') return false;
  const kept = keepsSent(answer);
  if (answer.kind === 'action') return (kept ? answer.sent : answer).picked.length === 0;
  return !kept && !answered(answer);
}

/** Finds the first item that waits, from the workstream at index `start` on and then round from the top. */
export const nextWaiting = (workstreams, start) =>
  [...workstreams.slice(start), ...workstreams.slice(0, start)].flat().find(waiting);

/** The status to show next to the count of what waits on the user, which already says "waiting on you". */
export const statusBesideCount = (status, count) => (status === 'waiting-on-you' && count > 0 ? null : status);

/** The workstream to show after a push: the one the user sees, or the one the address names, or the first. */
export const shownWorkstream = (ids, current, named) => [current, named].find((id) => ids.includes(id)) ?? ids[0];

/** Takes what the user entered: values for any of the fields. */
export function enter(answer, values) {
  if (locked(answer)) answer.reopened = answer.mode;
  Object.assign(answer, values, { mode: 'open' });
  for (const field of Object.keys(values)) answer.savedAt[field] = Infinity;
}

/**
 * What a save sends. It leaves out an edit or a mark the server has, so it never undoes one made on another page. The
 * server takes a mark that is left out from the sent answer, so a save always names one that was taken back.
 */
export const toSave = (answer) => ({
  picked: answer.picked,
  notes: answer.notes,
  reopened: answer.reopened,
  ...(answer.savedAt.edit === Infinity ? { edit: edited(answer) ? answer.edit : null } : {}),
  ...(answer.savedAt.unclear === Infinity || (answer.sent?.unclear && !answer.unclear) ? { unclear: answer.unclear } : {}),
});

/** Takes the server's word at time `now` that it has `sent`. What the user changed since stays unsaved. */
export function confirmSaved(answer, sent, now) {
  const current = toSave(answer);
  for (const field of FIELDS) {
    if (field in sent && same(sent[field], current[field])) answer.savedAt[field] = now;
  }
}

function mergeAttachments(saved = [], local = []) {
  const known = new Set(saved.map((a) => a.marker));
  return [...saved, ...local.filter((a) => !known.has(a.marker))];
}

/**
 * Returns what changes in `old` when a view shows this item, draft, sent answer and undone message. `asked` is the time
 * the page asked for the view: it cannot hold what the server confirmed later.
 * Whatever is not saved wins and keeps the item open. Whatever is saved follows the server.
 */
export function merge(old, { item, draft, sent, undone }, asked) {
  const agentText = undone ?? sent?.edit?.text ?? null;
  const isUnsaved = (field) => (old.savedAt[field] ?? 0) > asked;
  if (!draft && sent && !FIELDS.some(isUnsaved)) {
    return {
      item, mode: sent.at, picked: sent.picked, notes: sent.notes, edit: sent.edit ?? null, unclear: sent.unclear ?? false,
      editing: false, sent, agentText, attachments: sent.attachments ?? [],
    };
  }
  // A sent answer without a draft is not what this open item holds, so it changes no pick and no note.
  const own = (field) => isUnsaved(field) || (!draft && sent);
  const reworded = !sameWords(old.item, item);
  return {
    item,
    mode: 'open',
    // A pick answers the exact words it was made on, and "Explain this" is about them.
    picked: !own('picked') ? draft?.picked ?? [] : reworded ? [] : old.picked,
    unclear: !own('unclear') ? draft?.unclear ?? false : !reworded && old.unclear,
    notes: own('notes') ? old.notes : draft?.notes ?? '',
    edit: mergeEdit(old, item.message, (draft ?? sent)?.edit ?? null, isUnsaved('edit')),
    editing: old.editing,
    reopened: draft && sent ? sent.at : old.reopened,
    sent: sent ?? null,
    agentText,
    attachments: mergeAttachments(
      (draft ?? (own('notes') ? sent : null))?.attachments,
      own('notes') || draft ? old.attachments : [],
    ),
  };
}

function mergeEdit(old, message, saved, isUnsaved) {
  const own = old.edit && { text: old.edit.text, newer: old.edit.newer || old.item.message !== message };
  const next = isUnsaved ? (edited(old) ? own : null) : saved;
  // Space at a line end, or an emptied field, is no edit, but the user may be in the middle of typing it.
  const harmless = old.editing && own && !isEdit(message, own.text);
  return next ?? (harmless ? own : null);
}

/**
 * What a page holds for one card of a grill: a question, a settled decision or a round note.
 * `known` is what the server had when the page last heard, and `confirmedAt` when it confirmed a save of the field.
 * `base` holds the fields with input that is not saved. For each it lists the values that this input may replace:
 * what the user could see when he changed it, and each value the page tried to save since.
 * `held` has what another page saved while the user is in the text field here.
 */
export const inputCard = (input) => ({ input, known: { ...input }, confirmedAt: {}, base: {}, held: {} });

/** What the server has, as far as this page knows, with what the user changed here on top. */
export const actualInput = (card) => ({ ...card.input, ...card.held });

export const changedInput = (card) => Object.keys(card.base);

export function enterInput(card, values) {
  Object.assign(card.input, values);
  for (const field of Object.keys(values)) {
    card.base[field] ??= [card.known[field]];
    delete card.held[field];
  }
}

/** Whether input made on the values in `base` may replace what the server has now. */
export const mayReplace = (base, saved) => base.some((value) => same(value, saved));

/** The fields where another page saved an answer that the unsaved input here would replace unseen. */
export const conflicts = (card) => changedInput(card).filter((field) => !mayReplace(card.base[field], card.known[field]));

const FIELD_TEXT = {
  selected: (labels) => labels.join(', ') || 'no pick',
  unclear: (on) => (on ? 'Explain this' : 'no “Explain this”'),
  vetoed: (on) => (on ? 'Veto' : 'no veto'),
};

/** What the other page saved in the fields that conflict, as a line for the user. */
export const newerAnswer = (card) =>
  conflicts(card).map((field) => FIELD_TEXT[field]?.(card.known[field]) ?? (card.known[field].trim() || 'no text')).join(' · ');

/** What a save sends. The server can take it without the page hearing so, and that is no answer of another page. */
export function inputToSave(card) {
  for (const [field, base] of Object.entries(card.base)) {
    if (!mayReplace(base, card.input[field])) base.push(card.input[field]);
  }
  return { ...card.input, changed: changedInput(card), base: structuredClone(card.base) };
}

/** Takes the server's word at time `now` that it has the `changed` fields of `sent`. */
export function confirmInput(card, sent, now) {
  for (const field of sent.changed) {
    card.known[field] = sent[field];
    card.confirmedAt[field] = now;
    if (same(sent[field], card.input[field])) delete card.base[field];
    else card.base[field] = [sent[field]];
  }
}

/**
 * Takes what the server holds from a view asked for at time `asked`, and leaves the `busy` fields as they are
 * for the user who is in them. Returns whether the view differs from a save that it may be too old to know.
 */
export function followInput(card, saved, asked, busy = []) {
  let unsure = false;
  for (const field of Object.keys(card.input)) {
    if ((card.confirmedAt[field] ?? 0) > asked) {
      unsure ||= !same(saved[field], card.known[field]);
      continue;
    }
    card.known[field] = saved[field];
    if (field in card.base) continue;
    delete card.held[field];
    if (same(saved[field], card.input[field])) continue;
    if (busy.includes(field)) card.held[field] = saved[field];
    else card.input[field] = saved[field];
  }
  return unsure;
}

/** Shows what another page saved, once the user has left the field. */
export function releaseInput(card) {
  Object.assign(card.input, card.held);
  card.held = {};
}

/** Lets the input here replace the newer answers. */
export function keepMine(card) {
  for (const field of conflicts(card)) card.base[field] = [card.known[field]];
}

/** Drops the input here for the newer answers. */
export function takeNewer(card) {
  for (const field of conflicts(card)) {
    card.input[field] = card.known[field];
    delete card.base[field];
  }
}

/**
 * Whether a request can work later as it is: no answer came, or the server or a proxy before it is in trouble.
 * `request` in ui.js gives its errors a `status`.
 */
export const lostConnection = (err) => err.status === 0 || err.status >= 500;
