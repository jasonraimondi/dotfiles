// Starts work on a thread of the list, or links it to a card that there is. No text of the thread goes along.
import { MODES } from '../ea/conversation.js';
import { ANSWER_MS, failedLine, follow, html, newKey } from '../ui.js';

const HINTS = {
  auto: 'Your EA reads the thread and does what your words ask, and no more.',
  plan: 'Your EA reads the thread and shows you a plan on the brief. Nothing gets built.',
};
const NEW_MODES = ['plan', 'build', 'brainstorm', 'research'];
const CARD_MODES = ['auto', 'plan', 'build', 'brainstorm', 'research'];
const modesFor = (card) => (card ? CARD_MODES : NEW_MODES);
const RETRY_MS = 3_000;
const STORE = 'slack-start:';

/** `getView` gives the last view, `draw` draws the page, and `load` asks for a new view. */
export function starts({ getView, draw, load }) {
  // One for each open form, by the id of its thread. `sent` is what the server may have, until it answers.
  const drafts = new Map();
  try {
    for (const name of Object.keys(localStorage).filter((name) => name.startsWith(STORE))) drafts.set(name.slice(STORE.length), JSON.parse(localStorage.getItem(name)));
  } catch {}

  // What was typed or not yet sent outlives the tab. A browser that stores nothing still has it until then.
  function keep(id) {
    const { repository, card, cardName, mode, text, sent } = drafts.get(id) ?? {};
    try {
      if (text?.trim() || sent) localStorage.setItem(STORE + id, JSON.stringify({ repository, card, cardName, mode, text, sent }));
      else localStorage.removeItem(STORE + id);
    } catch {}
  }
  function change(id, values) {
    Object.assign(drafts.get(id), { error: '' }, values);
    keep(id);
    draw();
  }
  const fieldId = (id, name) => `start/${id}/${name}`;
  function open(id) {
    drafts.set(id, { repository: getView().repositories.find(({ isHere }) => isHere)?.key ?? '', card: '', mode: NEW_MODES[0], text: '' });
    draw();
    document.getElementById(fieldId(id, 'repository')).focus();
  }
  function close(id) {
    clearTimeout(drafts.get(id)?.retry);
    drafts.delete(id);
    keep(id);
    draw();
    document.getElementById(fieldId(id, 'open'))?.focus({ preventScroll: true });
  }

  /** Sends until the server answers. The key keeps a second try from being a second message. */
  async function flush(id, isFirst = false) {
    const draft = drafts.get(id);
    if (!draft?.sent || draft.isSending) return;
    draft.isSending = true;
    draw();
    try {
      const { start } = getView().links;
      if (!start) throw new Error('this page cannot send it now');
      const { href } = await follow(start, draft.sent, AbortSignal.timeout(ANSWER_MS));
      drafts.delete(id);
      keep(id);
      if (isFirst && !document.hidden) return location.assign(href);
    } catch (err) {
      if (err.status >= 400 && err.status < 500) Object.assign(draft, { sent: undefined, late: '', error: `Not sent: ${err.message}.` });
      else {
        draft.late = `Not sent yet: ${err.message}. Trying again…`;
        draft.retry = setTimeout(flush, RETRY_MS, id);
      }
      keep(id);
    } finally {
      draft.isSending = false;
      draw();
    }
    load();
  }

  function send(id) {
    const { repository, card, mode, text, sent } = drafts.get(id);
    const { ref, links = {} } = getView().work?.[id] ?? {};
    if (sent || !links.start || problemOf(drafts.get(id))) return;
    const words = text.trim() ? text : card ? 'This Slack thread belongs to this work. Read it and tell me what it changes.' : 'Work on this Slack thread';
    change(id, { sent: { key: newKey(), thread: ref, repository, card: card || undefined, mode, text: words } });
    flush(id, true);
  }

  /** Why the choice cannot be sent, for example since the card is done now. */
  function problemOf({ repository, card, cardName }) {
    const cards = getView().repositories.find(({ key }) => key === repository)?.cards;
    if (!cards) return 'Pick a repository.';
    return card && !cards.some(({ id }) => id === card) ? `${cardName} is done or gone. Pick another card, or new work.` : '';
  }

  function Form({ id, isFree, isInWork }) {
    const { repository, card, cardName, mode, text, sent, error, late } = drafts.get(id);
    const { repositories } = getView();
    const cards = repositories.find(({ key }) => key === repository)?.cards ?? [];
    const taken = isFree || sent ? '' : isInWork ? 'This thread is in work now. Your words are still here.' : 'This thread cannot start here.';
    const cannot = taken || (sent ? '' : problemOf(drafts.get(id)));
    const field = (name) => fieldId(id, name);
    const pick = (next) => {
      const cardName = cards.find((c) => c.id === next)?.name;
      change(id, { card: next, cardName, ...(Boolean(next) !== Boolean(card) && { mode: modesFor(next)[0] }) });
    };
    return html`
      <form class="composer" onSubmit=${(e) => { e.preventDefault(); send(id); }}>
        <div class="choices">
          <label class="notes" for=${field('repository')}>Repository</label>
          <select id=${field('repository')} value=${repository} disabled=${Boolean(sent)}
            onChange=${(e) => change(id, { repository: e.currentTarget.value, card: '', cardName: '', mode: card ? NEW_MODES[0] : mode })}>
            ${repositories.some(({ key }) => key === repository) ? null : html`<option value=${repository} selected>Pick one</option>`}
            ${repositories.map(({ key, name }) => html`<option key=${key} value=${key} selected=${key === repository}>${name}</option>`)}
          </select>
          <label class="notes" for=${field('card')}>Work</label>
          <select id=${field('card')} value=${card} disabled=${Boolean(sent)} onChange=${(e) => pick(e.currentTarget.value)}>
            <option value="" selected=${!card}>New work</option>
            ${card && !cards.some((c) => c.id === card) ? html`<option value=${card} selected>${cardName}</option>` : null}
            ${cards.length ? html`<optgroup label="A card that you have">
              ${cards.map((c) => html`<option key=${c.id} value=${c.id} selected=${c.id === card}>${c.name}</option>`)}
            </optgroup>` : null}
          </select>
        </div>
        <label class="notes" for=${field('text')}>Anything to add for your EA? You can leave this empty.</label>
        <textarea id=${field('text')} rows="2" value=${text} readOnly=${Boolean(sent)} aria-describedby=${field('error')}
          onInput=${(e) => change(id, { text: e.currentTarget.value })}></textarea>
        <div class="composer-tools">
          <label><span class="sr-only">Mode</span>
            <select id=${field('mode')} aria-describedby=${field('hint')} value=${mode} disabled=${Boolean(sent)} onChange=${(e) => change(id, { mode: e.currentTarget.value })}>
              ${modesFor(card).map((m) => html`<option key=${m} value=${m} selected=${m === mode}>${MODES[m].label}</option>`)}
            </select>
          </label>
          ${sent ? null : text.trim() ? (taken ? html`<button type="button" onClick=${() => close(id)}>Discard</button>` : null)
            : html`<button type="button" onClick=${() => close(id)}>Close</button>`}
          <button type="submit" class="primary" aria-disabled=${sent || cannot ? 'true' : undefined}>${sent ? 'Sending…' : card ? 'Link to card' : 'Start work'}</button>
        </div>
        <p id=${field('hint')} class="notes">${HINTS[mode] ?? MODES[mode].hint}</p>
        <p id=${field('error')} class="notes" role="status">${late && sent ? failedLine(late, true) : error || cannot ? failedLine(error || cannot) : null}</p>
      </form>
    `;
  }

  /** The card that works on a thread, the way to start or link it, and the form. `children` stand beside the button. */
  function ThreadWork({ id, from, children }) {
    const { card, links = {} } = getView().work?.[id] ?? {};
    const isFree = Boolean(links.start);
    const label = !card ? '' : !card.isOpen ? 'Earlier work' : card.isOld ? 'In an older brief' : isFree ? 'An earlier message is in work' : 'In work';
    return html`
      ${card ? html`<p class="work">${label}: <a href=${card.href}>${card.name}</a>${card.repository ? html` <span class="notes">${card.repository}</span>` : null}</p>` : null}
      <div class="thread-tools">
        ${children}
        ${isFree && !drafts.has(id) ? html`<button type="button" id=${fieldId(id, 'open')} aria-label=${`Start or link the thread of ${from}`} onClick=${() => open(id)}>Start or link</button>` : null}
      </div>
      ${drafts.has(id) ? html`<${Form} id=${id} isFree=${isFree} isInWork=${card?.isOpen} />` : null}
    `;
  }

  /** What he typed for threads that the list does not have now. */
  function Left() {
    const known = new Set(getView().seen?.threads.map(({ id }) => id));
    const left = [...drafts].filter(([id, { text, sent }]) => !known.has(id) && (text.trim() || sent));
    if (!left.length) return null;
    return html`
      <h2>Typed for threads that are not in the list now</h2>
      <ul>${left.map(([id, { text, sent, late, error }]) => html`
        <li key=${id}>
          <p class="typed">${text || 'No words'}</p>
          <p class="notes" role="status">${sent ? (late ? failedLine(late, true) : 'Sending…') : error ? failedLine(error) : null}</p>
          ${sent ? null : html`<div class="thread-tools"><button type="button" onClick=${() => close(id)}>Discard</button></div>`}
        </li>
      `)}</ul>
    `;
  }

  return {
    ThreadWork, Left,
    /** Goes on with what an earlier visit sent without an answer. */
    resume() { for (const [id, { sent, late }] of drafts) if (sent && !late) flush(id); },
    has: (id) => drafts.has(id),
    isBusy: () => [...drafts.values()].some(({ sent }) => sent),
  };
}
