// What a page holds for one item of a brief or one card of a grill, and how a view that arrives from the
// server changes it.
// It uses no browser API, so Node can test it.
import { isEdit } from './message.mjs';
import { finalTicket, readTicket, writeTicket } from './new-ticket.mjs';

const FIELDS = ['picked', 'notes', 'edit', 'unclear'];

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const isBlank = (value) => !value || String(value).trim() === '';

const withoutFile = (e) => {
  if (e.image) return { picture: e.label };
  if (e.audio) return { audio: e.label };
  if (e.video) return { video: e.label };
  return e.html ? { html: e.label } : e;
};
const withoutFiles = (entries) => entries?.map(withoutFile);
const wordsOf = (item) =>
  ({ ...item, panel: undefined, context: withoutFiles(item?.context), images: withoutFiles(item?.images) });

/**
 * Whether an item still asks the same, so its answer stands. The answers of other agents can come later, and a picture,
 * sound, video or HTML file can be made again.
 */
export const sameWords = (a, b) => same(wordsOf(a), wordsOf(b));

/** The one text of a draft or an approval: the comment for a ticket, or all of a new ticket. */
export const draftText = (draft) => ('title' in draft ? writeTicket(draft).trimEnd() : draft.comment);

/** The words of an item that the user can edit: the message of an action, or what a question drafts for Linear. */
export const editable = (item) => (item?.draft ? draftText(item.draft) : item?.message);

/** What Submit approves of a draft whose text he sees as `text`. */
export function approvedText({ draft }, text) {
  const ticket = 'title' in draft && readTicket(text);
  return ticket ? draftText(finalTicket(ticket)) : text.trimEnd();
}

/** Whether `text` is an edit of an item. A comment goes out as it stands but for its end, so there each other space counts. */
export const isEditOf = (item, text) =>
  (item?.draft ? text.trim() !== '' && text.trimEnd() !== editable(item) : isEdit(item?.message, text));

const targetOf = (draft) => draft && (draft.ticket ?? 'a new one');

/** Whether two items with one key are still one. A draft for another ticket is another item, which gets nothing of the old answer. */
export const isSameItem = (a, b) => a?.kind === b?.kind && targetOf(a?.item.draft) === targetOf(b?.item.draft);

/**
 * Whether Submit sends what is saved for an item. The reason for a veto that the user took back is no answer, and neither
 * is a comment that he edited and did not say whether to post.
 * @param {{ kind: string; item: any }} asked
 * @param {{ picked: string[]; notes: string; unclear?: boolean }} saved
 */
export const sends = ({ kind, item }, { picked, notes, unclear }) =>
  picked.length > 0 || (kind !== 'decision' && (!item.draft || notes.trim() !== '' || Boolean(unclear)));

const withoutLines = (item) =>
  ({ ...item, context: item?.context?.map((e) => (e.path ? { path: e.path } : e)) });

/** Whether a pick that was not sent stands. Unlike one that was sent, it stays while the lines of its evidence move. */
export const asksSame = (a, b) => sameWords(withoutLines(a), withoutLines(b));

/**
 * The words of an item, to show with a text that outlives it.
 * @param {string} kind
 * @returns {{ title: string; text: string }}
 */
export function wordsAsked(kind, item) {
  switch (kind) {
    case 'action': return { title: item.text, text: item.detail };
    case 'question': return item.header ? { title: item.header, text: item.question } : { title: item.question, text: '' };
    case 'concern': return { title: item.title, text: item.proposal };
    default: return { title: item.decision, text: item.reason };
  }
}

const fieldValue = (answer, field) => (field === 'edit' ? (edited(answer) ? answer.edit.text : null) : answer[field]);

const serverValues = (draft, sent) => {
  const current = draft ?? sent;
  return {
    picked: current?.picked ?? [],
    notes: current?.notes ?? '',
    edit: current?.edit?.text ?? null,
    unclear: Boolean(current?.unclear),
  };
};

/**
 * `edit` is the text in the message field and may still be the agent's own text or empty.
 * `unclear` says that the user asked the agent to explain the question.
 * `savedAt` says for each field when the server last confirmed a save of it.
 * `takenAt` says when the server last took the draft with a Submit of this page.
 * `known` holds what the server last had for each field; `base` holds the values unsaved local input may replace.
 * `reopened` is the time of the sent answer that the user opened again to change it.
 * `triedBlank` says that a save on its way or without a reply was blank, so the server may have no draft any more.
 * `sent` is the answer the agent holds, or null.
 * `later` says that the user put the item off.
 * `agentText` is the edited message the agent holds, or null. It stays when the user undoes a sent edit.
 * @returns {{
 *   item: any;
 *   kind?: string;
 *   mode: string;
 *   picked: string[];
 *   notes: string;
 *   edit: { text: string; newer: boolean } | null;
 *   unclear: boolean;
 *   editing: boolean;
 *   reopened: string | undefined;
 *   sent: any;
 *   agentText: string | null;
 *   savedAt: Record<string, number>;
 *   takenAt: number;
 *   attachments: Array<{ marker: string; kind: string; name: string; path: string; href: string }>;
 *   known: { picked: string[]; notes: string; edit: string | null; unclear: boolean };
 *   base: Record<string, unknown[]>;
 *   held: Record<string, any>;
 *   hasServerDraft: boolean;
 *   triedBlank: boolean;
 *   serverEditNewer: boolean;
 *   unsure: boolean;
 *   later?: boolean;
 * }}
 */
export const emptyAnswer = () =>
  ({
    item: null, mode: 'open', picked: [], notes: '', edit: null, unclear: false, editing: false, reopened: undefined, sent: null,
    agentText: null, savedAt: {}, takenAt: 0, attachments: [],
    known: { picked: [], notes: '', edit: null, unclear: false }, base: {}, held: {}, hasServerDraft: false, triedBlank: false, serverEditNewer: false, unsure: false,
  });

export const locked = (answer) => answer.mode !== 'open';
export const edited = ({ item, edit }) => edit !== null && isEditOf(item, edit.text);
export const messageText = (answer) => (edited(answer) ? answer.edit.text : editable(answer.item) ?? '');
/** Whether the agent holds an edited message that is not the text shown here. */
export const agentHasOther = (answer) => answer.agentText !== null && answer.agentText !== messageText(answer);
/** Whether there is something to submit. See `sends` for what is none. */
export const answered = (answer) =>
  answer.picked.length > 0 ||
  (answer.kind !== 'decision' && (answer.notes.trim() !== '' || (edited(answer) && !answer.item.draft) || answer.unclear));
export const unsaved = (answer) => FIELDS.some((field) => field in answer.base);

const isCleared = (answer) => FIELDS.every((field) => isBlank(fieldValue(answer, field)));

/** Whether an answer that is open shows only what the agent holds already. */
export const showsSent = (answer) => {
  if (locked(answer) || answer.hasServerDraft || !answer.sent || unsaved(answer)) return false;
  const sent = serverValues(null, answer.sent);
  return FIELDS.every((field) => same(fieldValue(answer, field), sent[field]));
};

/** Whether Submit sends this answer. */
export const ready = (answer) =>
  !locked(answer) && answered(answer) && (answer.hasServerDraft || unsaved(answer)) && conflicts(answer).length === 0;

/** Whether clearing a sent answer takes it back at once. For any other item the agent goes on with what it holds. */
const isTakenBack = ({ item, sent }) => Boolean(item?.draft && sent);

/** Whether the user cleared a sent answer, which a submit does not tell the agent. */
export const keepsSent = (answer) =>
  !locked(answer) && !isTakenBack(answer) && !answered(answer) && answer.sent !== null &&
  (answer.sent.picked.length > 0 || answer.sent.notes.trim() !== '' || answer.sent.unclear === true);

/**
 * Whether the user still has to answer an item, now or later. A note answers a question or a concern, but it does no
 * action, and a decision made without him needs no answer.
 */
export function unanswered(answer) {
  if (answer.kind === 'decision') return false;
  const kept = keepsSent(answer);
  if (answer.kind === 'action') return (kept ? answer.sent : answer).picked.length === 0;
  return !kept && !answered(answer);
}

/** Whether an item waits on the user now. One that he put off waits on nobody. */
export const waiting = (answer) => !answer.later && unanswered(answer);

/** Finds the first item that waits, from the workstream at index `start` on and then round from the top. */
export const nextWaiting = (workstreams, start) =>
  [...workstreams.slice(start), ...workstreams.slice(0, start)].flat().find(waiting);

/** The status to show for a workstream with these answers. The agent does not know yet that he put off all that it waits for. */
export const statusShown = (status, own) =>
  (status === 'waiting-on-you' && !own.some(waiting) && own.some((answer) => answer.later) ? 'later' : status);

/** The status to show next to the count of what waits on the user, which already says "waiting on you". */
export const statusBesideCount = (status, count) => (status === 'waiting-on-you' && count > 0 ? null : status);

/** The workstream to show after a push: the one the user sees, or the one the address names, or the first. */
export const shownWorkstream = (ids, current, named) => [current, named].find((id) => ids.includes(id)) ?? ids[0];

/** Takes what the user entered: values for any of the fields. */
export function enter(answer, values) {
  if (locked(answer)) answer.reopened = answer.mode;
  for (const field of Object.keys(values)) {
    const seen = answer.held && field in answer.held ? fieldValue(answer, field) : answer.known[field];
    answer.base[field] ??= [seen];
    if (answer.held) delete answer.held[field];
  }
  Object.assign(answer, values, { mode: 'open' });
}

/**
 * What a save sends. It leaves out an edit or a mark the server has, so it never undoes one made on another page. The
 * server takes a mark that is left out from the sent answer, so a save always names one that was taken back.
 */
export function toSave(answer) {
  answer.triedBlank ||= isCleared(answer);
  const changed = Object.keys(answer.base);
  /** @type {Record<string, unknown[]>} */
  const base = {};
  for (const field of changed) {
    const value = fieldValue(answer, field);
    if (!mayReplace(answer.base[field], value)) answer.base[field].push(value);
    base[field] = structuredClone(answer.base[field]);
  }
  // When no draft exists on the server, saving any field makes the server inherit omitted fields from `sent`.
  // Only synthesize fallback bases for the sent answer this page actually reopened, never for a newer submission.
  if (!answer.hasServerDraft && answer.sent && answer.reopened === answer.sent.at) {
    const fallback = serverValues(null, answer.sent);
    for (const field of FIELDS) {
      const value = fieldValue(answer, field);
      if (!changed.includes(field) && !same(value, fallback[field])) {
        changed.push(field);
        base[field] = [fallback[field], value];
        // This save replaces what another page left there, so leaving the field must not show that instead.
        if (answer.held) delete answer.held[field];
      }
    }
  }
  return {
    picked: answer.picked,
    notes: answer.notes,
    reopened: answer.reopened,
    ...('edit' in base ? { edit: edited(answer) ? answer.edit : null } : {}),
    ...('unclear' in base ? { unclear: answer.unclear } : {}),
    changed,
    base,
  };
}

/** Takes the server's word at time `now` that it has `sent`. What the user changed since stays unsaved. */
export function confirmSaved(answer, sent, now) {
  const fields = Array.isArray(sent.changed) ? sent.changed : FIELDS.filter((f) => f in sent);
  const nextKnown = { ...answer.known };
  for (const field of fields) {
    nextKnown[field] = field === 'edit' ? (sent.edit?.text ?? null) : sent[field];
  }
  // A push that came before this reply may have put the sent answer in `known`.
  const savedBlank = answer.triedBlank && [sent.picked, sent.notes, sent.edit, sent.unclear].every(isBlank);
  const isBlankNow = (!answer.hasServerDraft && savedBlank) || FIELDS.every((field) => isBlank(nextKnown[field]));
  let remainingSent = answer.sent;
  if (fields.includes('edit') && sent.edit === null && remainingSent?.edit && remainingSent.at === sent.reopened) {
    remainingSent = remainingSent.picked.length === 0 && remainingSent.notes.trim() === ''
      ? null
      : { ...remainingSent, edit: undefined };
    answer.sent = remainingSent;
  }
  const emptyDraft = isBlankNow && !isTakenBack(answer);
  // Saving an all-blank draft deletes desk.drafts[key] on the server, so server state falls back to desk.sent[key].
  const fellBack = emptyDraft && remainingSent !== null;
  const server = fellBack ? serverValues(null, remainingSent) : nextKnown;
  for (const field of fields) {
    const sentVal = nextKnown[field];
    answer.known[field] = server[field];
    answer.savedAt[field] = now;
    if (same(sentVal, fieldValue(answer, field))) delete answer.base[field];
    else if (field in answer.base) {
      answer.base[field] = same(sentVal, server[field]) ? [sentVal] : [sentVal, server[field]];
    }
  }
  if (fellBack) {
    for (const field of FIELDS) {
      if (fields.includes(field)) continue;
      const oldKnown = answer.known[field];
      answer.known[field] = server[field];
      answer.savedAt[field] = now;
      if (field in answer.base && mayReplace(answer.base[field], oldKnown) && !mayReplace(answer.base[field], server[field])) {
        answer.base[field].push(server[field]);
      }
    }
  }
  answer.hasServerDraft = !emptyDraft;
  answer.triedBlank = false;
}

/** Takes the server's word at time `now` that a Submit took the draft of this answer. A view that shows it as sent comes later. */
export function confirmSubmitted(answer, now) {
  answer.hasServerDraft = false;
  answer.takenAt = now;
}

function mergeAttachments(saved = [], local = []) {
  const known = new Set(saved.map((a) => a.marker));
  return [...saved, ...local.filter((a) => !known.has(a.marker))];
}

/**
 * Returns what changes in `old` when a view shows this item, draft, sent answer and undone message. `asked` is the time
 * the page asked for the view: it cannot hold what the server confirmed later.
 * Whatever is not saved wins and keeps the item open. Whatever is saved follows the server, except fields in `busy`
 * whose incoming change is held until the user leaves the field. An answer that the user opened again stays open while
 * he `isIn` it, so that what he types next has a place to go.
 * @param {ReturnType<typeof emptyAnswer>} old
 * @param {{ item: any; draft?: any; sent?: any; undone?: string }} view
 * @param {number} asked
 * @param {string[]} [busy]
 * @param {boolean} [isIn]
 */
export function merge(old, { item, draft = null, sent = null, undone = undefined }, asked, busy = [], isIn = false) {
  const agentText = undone ?? sent?.edit?.text ?? null;
  const server = serverValues(draft, sent);
  const known = { ...old.known };
  const base = { ...old.base };
  const held = {};
  const reworded = old.item !== null && !sameWords(old.item, item);
  const asksOther = reworded && !asksSame(old.item, item);
  let unsure = false;

  if (reworded && 'edit' in base && editable(item) !== undefined && mayReplace(base.edit, editable(item)) && !mayReplace(base.edit, null)) {
    base.edit = [...base.edit, null];
  }
  if (reworded && !draft && !sent && old.sent) {
    if ('notes' in base && mayReplace(base.notes, old.sent.notes) && !mayReplace(base.notes, '')) {
      base.notes = [...base.notes, ''];
    }
    if ('edit' in base && mayReplace(base.edit, old.sent.edit?.text ?? null) && !mayReplace(base.edit, null)) {
      base.edit = [...base.edit, null];
    }
    if ('picked' in base && mayReplace(base.picked, old.sent.picked)) base.picked = [...base.picked, []];
    if ('unclear' in base && mayReplace(base.unclear, Boolean(old.sent.unclear))) base.unclear = [...base.unclear, false];
  }
  if (asksOther) {
    delete base.picked;
    delete base.unclear;
  }

  // A blank save deletes the draft, so the server shows the sent answer again, maybe before the page has the reply.
  if (!draft && sent && old.reopened === sent.at && old.triedBlank) {
    for (const field of Object.keys(base)) base[field] = [...base[field], server[field]];
  }

  for (const field of FIELDS) {
    if ((old.savedAt[field] ?? 0) > asked) {
      unsure ||= !same(server[field], known[field]);
      continue;
    }
    known[field] = server[field];
  }

  // A newer answer has replaced the blank one, so a draft that goes missing later is the work of another page.
  const triedBlank = old.triedBlank && sent?.at === old.sent?.at && conflicts({ base, known }).length === 0;

  const isUnsaved = (field) => field in base || (old.savedAt[field] ?? 0) > asked;
  // A view asked for before the last save or Submit cannot tell whether that left a draft.
  const isLate = old.takenAt > asked || FIELDS.some((field) => (old.savedAt[field] ?? 0) > asked);
  const hasServerDraft = isLate ? old.hasServerDraft : Boolean(draft);
  unsure ||= hasServerDraft !== Boolean(draft);
  const serverEditNewer = Boolean((draft ?? sent)?.edit?.newer);
  const sameReopened = Boolean(!draft && sent && old.reopened !== undefined && sent.at === old.reopened);
  const allSaved = !FIELDS.some(isUnsaved);
  // A saved text whose draft is gone was cleared on another page, so it is no longer the user's own once he leaves it.
  // Until then the whole answer stays, because what he types next is saved with the pick that he sees beside it.
  const holdsAll = sameReopened && allSaved && !locked(old) && !isCleared(old) && busy.length > 0 &&
    FIELDS.some((field) => !same(fieldValue(old, field), server[field]));
  const own = (field) => isUnsaved(field) || (sameReopened && (!allSaved || isCleared(old)));
  const keeps = (field) => own(field) || holdsAll;
  const remote = draft ?? sent;

  let notes = keeps('notes') ? old.notes : remote?.notes ?? '';
  if (!own('notes') && !locked(old) && busy.includes('notes') && old.item !== null && (holdsAll || !same(notes, old.notes))) {
    held.notes = remote?.notes ?? '';
    notes = old.notes;
  }

  let edit = mergeEdit(old, item, remote?.edit ?? null, isUnsaved('edit') || (holdsAll && !busy.includes('edit')));
  if (!isUnsaved('edit') && !locked(old) && busy.includes('edit') && old.item !== null) {
    const oldText = edited(old) ? old.edit.text : null;
    const nextText = edit && isEditOf(item, edit.text) ? edit.text : null;
    if (holdsAll || !same(nextText, oldText)) {
      held.edit = edit;
      edit = old.edit;
    }
  }

  const hasHeld = Object.keys(held).length > 0;
  const onlySent = !draft && sent && allSaved && !hasHeld;
  if (onlySent && !(isIn && !locked(old) && old.reopened !== undefined)) {
    return {
      item, mode: sent.at, picked: sent.picked, notes: sent.notes, edit: sent.edit ?? null, unclear: sent.unclear ?? false,
      editing: false, reopened: undefined, sent, agentText, attachments: sent.attachments ?? [],
      known, base, held, hasServerDraft, triedBlank, serverEditNewer, unsure,
    };
  }
  return {
    item,
    mode: 'open',
    // A pick answers the exact words it was made on, and "Explain this" is about them.
    picked: !keeps('picked') ? remote?.picked ?? [] : asksOther ? [] : old.picked,
    unclear: !keeps('unclear') ? remote?.unclear ?? false : !asksOther && old.unclear,
    notes,
    edit,
    editing: old.editing,
    reopened: (draft && sent) || onlySent ? sent.at : old.reopened,
    sent: sent ?? null,
    agentText,
    attachments: mergeAttachments(
      remote?.attachments,
      keeps('notes') || draft || 'notes' in held ? old.attachments : [],
    ),
    known,
    base,
    held,
    hasServerDraft,
    triedBlank,
    serverEditNewer,
    unsure,
  };
}

/** Shows what another page saved on a brief answer, once the user leaves the focused field. */
export function releaseAnswer(answer) {
  if (!answer.held || Object.keys(answer.held).length === 0) return;
  if ('notes' in answer.held) answer.notes = answer.held.notes;
  if ('edit' in answer.held) answer.edit = answer.held.edit;
  answer.held = {};
  if (!answer.hasServerDraft && answer.sent && changedInput(answer).length === 0) {
    answer.mode = answer.sent.at;
    answer.reopened = undefined;
    answer.picked = answer.sent.picked;
    answer.notes = answer.sent.notes;
    answer.edit = answer.sent.edit ?? null;
    answer.unclear = answer.sent.unclear ?? false;
    answer.editing = false;
    answer.attachments = answer.sent.attachments ?? [];
  }
}

function mergeEdit(old, item, saved, isUnsaved) {
  const own = old.edit && { text: old.edit.text, newer: old.edit.newer || editable(old.item) !== editable(item) };
  const next = isUnsaved ? (edited(old) ? own : null) : saved;
  // Space at a line end, or an emptied field, is no edit, but the user may be in the middle of typing it.
  const harmless = old.editing && own && !isEditOf(item, own.text);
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
  for (const field of Object.keys(values)) {
    const seen = field in card.held ? card.input[field] : card.known[field];
    card.base[field] ??= [seen];
    delete card.held[field];
  }
  Object.assign(card.input, values);
}

/** Whether input made on the values in `base` may replace what the server has now. */
export const mayReplace = (base, saved) => base.some((value) => same(value, saved));

/** The fields where another page saved an answer that the unsaved input here would replace unseen. */
export const conflicts = (card) => changedInput(card).filter((field) => !mayReplace(card.base[field], card.known[field]));

const FIELD_TEXT = {
  selected: (labels) => labels.join(', ') || 'no pick',
  picked: (labels, item) => labels.join(', ') || (item?.kind === 'decision' ? 'no veto' : 'no pick'),
  unclear: (on) => (on ? 'Explain this' : 'no “Explain this”'),
  vetoed: (on) => (on ? 'Veto' : 'no veto'),
  edit: (text) => (text === null ? 'original message' : text.trim() || 'no message'),
};

/** What the other page saved in the fields that conflict, as a line for the user. */
export const newerAnswer = (card) =>
  conflicts(card).map((field) => FIELD_TEXT[field]?.(card.known[field], card) ?? (card.known[field].trim() || 'no text')).join(' · ');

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

/** Drops conflicting local input on a brief answer for what the server holds, re-locking if only a sent answer remains. */
export function takeTheirs(answer) {
  for (const field of conflicts(answer)) {
    if (field === 'edit') {
      answer.edit = answer.known.edit === null ? null : { text: answer.known.edit, newer: answer.serverEditNewer };
    } else {
      answer[field] = answer.known[field];
    }
    delete answer.base[field];
  }
  if (answer.held) answer.held = {};
  for (const field of changedInput(answer)) {
    if (same(fieldValue(answer, field), answer.known[field])) delete answer.base[field];
  }
  if (!answer.hasServerDraft && answer.sent && changedInput(answer).length === 0) {
    answer.mode = answer.sent.at;
    answer.reopened = undefined;
    answer.picked = answer.sent.picked;
    answer.notes = answer.sent.notes;
    answer.edit = answer.sent.edit ?? null;
    answer.unclear = answer.sent.unclear ?? false;
    answer.editing = false;
    answer.attachments = answer.sent.attachments ?? [];
  }
}

/**
 * Whether a request can work later as it is: no answer came, or the server or a proxy before it is in trouble.
 * `request` in ui.js gives its errors a `status`.
 */
export const lostConnection = (err) => err.status === 0 || err.status >= 500;
