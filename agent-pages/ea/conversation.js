// The conversations of a brief: what the user types, the messages on their way to the server, and how both show.
import { useRef, useState } from 'preact/hooks';
import { blocks } from '../message.mjs';
import { AttachmentChips, elements, failedLine, follow, html, insertMarker, newKey, removeMarker, rich, uploadAttachment } from '../ui.js';

export const MODES = {
  auto: { label: 'Auto', hint: 'Your EA does what your words ask, and no more.' },
  brainstorm: { label: 'Brainstorm', hint: 'Talk the idea through. Nothing gets built.' },
  research: { label: 'Research', hint: 'Look into it and report. Nothing gets built.' },
  build: { label: 'Build', hint: 'Starts the work, up to a draft PR. It asks before a merge.' },
  later: { label: 'Save for later', hint: 'Your EA puts it in the backlog. Start it when you want.' },
  ticket: { label: 'Make a ticket' },
  plan: { label: 'Plan first', hint: 'Your EA reads the ticket and shows you a plan here. Nothing gets built and Linear does not change.', localHint: 'Your EA reads the ticket and shows you a plan here. Nothing gets built.' },
};
// The tickets that he can ask for in each place, the usual one first.
const WISHES = {
  linear: [{ size: 'complete', label: 'Linear, complete text' }, { size: 'short', label: 'Linear, my words' }],
  local: [{ size: 'short', label: 'This Mac, my words' }, { size: 'complete', label: 'This Mac, complete text' }],
};
const TICKET_MODES = ['plan', 'build', 'brainstorm'];
const WORK_MODES = ['auto', 'brainstorm', 'research', 'build'];
const LONG_MS = 3 * 60_000;
const RETRY_MS = [1_000, 2_000, 4_000, 5_000];
/** The key of the composer for a new request, which has no workstream yet. */
export const NEW = '';

// The composer that starts a ticket. No id of a workstream holds a "/".
const TICKET = 'ticket/';
const ticketIn = (id) => (id.startsWith(TICKET) ? id.slice(TICKET.length) : undefined);
const modesFor = (id) => (ticketIn(id) ? TICKET_MODES : id === NEW ? [...WORK_MODES, 'later'] : WORK_MODES);

const fieldId = (id) => (id === NEW ? 'new-request' : `${id}/steer`);

export function duration(ms) {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return 'less than a minute';
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? `${hours} h ${minutes % 60} min` : `${Math.floor(hours / 24)} days`;
}

export function clockTime(at) {
  const date = new Date(at);
  const today = date.toDateString() === new Date().toDateString();
  return date.toLocaleString(undefined, { ...(today ? {} : { month: 'short', day: 'numeric' }), hour: 'numeric', minute: '2-digit' });
}

/**
 * `desk` names the desk in the storage of the browser. `getView` gives the last view, `draw` draws the page, `load` asks
 * for a new view, and `sent` runs with the workstream of a new request that the server took, and whether it took it at
 * the first try. It returns whether the user is on his way to it. `showTickets` opens the list of the tickets, and
 * `goTo` leads to the message field of a workstream.
 */
export function conversations({ desk, getView, draw, load, sent, showTickets, goTo }) {
  const composers = new Map();
  let outbox = [];
  // Requests that arrived while the user was somewhere else on the page.
  let landed = [];
  // The workstream whose earlier lines the user asked for.
  let expanded = null;
  // Where the ticket of each saved idea goes and what it says, where he changed that.
  const picks = new Map();
  let uploads = 0;
  let sending = false;
  let retry = null;
  let tries = 0;
  // How far the clock of this device is ahead of the server's.
  let skew = 0;

  const store = (kind, key) => `ea-${kind}:${desk}:${key}`;
  // What was typed or not yet sent outlives the tab. A browser that stores nothing still has it until then.
  function save(name, value) {
    try {
      if (value === null) localStorage.removeItem(name);
      else localStorage.setItem(name, JSON.stringify(value));
    } catch {}
  }
  function saved(kind) {
    try {
      return Object.keys(localStorage).filter((name) => name.startsWith(store(kind, '')))
        .map((name) => [name.slice(store(kind, '').length), JSON.parse(localStorage.getItem(name))]);
    } catch {
      return [];
    }
  }
  const blank = (id) => ({ text: '', mode: modesFor(id)[0], attachments: [], open: false, error: '', lacksFile: false, uploading: 0, name: '' });
  for (const [id, typed] of saved('typed')) composers.set(id, { ...blank(id), ...typed, open: true });
  outbox = saved('outbox').map(([, message]) => ({ ...message, failed: undefined, old: true })).sort((a, b) => a.at - b.at);

  function composer(id) {
    if (!composers.has(id)) composers.set(id, blank(id));
    return composers.get(id);
  }
  function keep(id) {
    const own = composer(id);
    own.name = getView()?.workstreams.find((ws) => ws.id === id)?.name ?? own.name;
    const { text, mode, attachments, name } = own;
    save(store('typed', id), text.trim() ? { text, mode, attachments, name } : null);
  }
  function change(id, values) {
    Object.assign(composer(id), { error: '', lacksFile: false }, values);
    keep(id);
    draw();
  }

  const now = () => Date.now() - skew;
  const linkOf = () => getView()?.links.message;
  const ticketWishes = () => (getView().ticketPlaces ?? []).flatMap((place) => WISHES[place].map((wish) => ({ ...wish, place, value: `${place}/${wish.size}` })));

  async function flush() {
    clearTimeout(retry);
    if (sending) return;
    sending = true;
    try {
      for (;;) {
        const message = outbox.find((m) => !m.refused && !m.taken);
        if (!message || !linkOf()) return;
        const { key, workstream, mode, text, attachments, ticket, size, place } = message;
        let reply;
        try {
          reply = await follow(linkOf(), { key, workstream, mode, text, attachments, ticket, size, place });
        } catch (err) {
          if (err.status >= 400 && err.status < 500) {
            message.refused = err.message;
            save(store('outbox', key), message);
            draw();
            continue;
          }
          message.failed = err.message;
          retry = setTimeout(flush, RETRY_MS[Math.min(tries++, RETRY_MS.length - 1)]);
          draw();
          return;
        }
        const first = !message.failed && !message.old;
        tries = 0;
        // It stays on the page until a view holds it.
        message.taken = true;
        save(store('outbox', key), null);
        await load();
        if ((workstream === null || key.startsWith('start-')) && !sent(reply.workstream, first && workstream === null && !ticket)) {
          landed = [...new Set([...landed, reply.workstream])];
          draw();
          if (document.activeElement === document.body) document.querySelector('.landed a')?.focus({ preventScroll: true });
        }
      }
    } finally {
      sending = false;
    }
  }
  function drop(key) {
    outbox = outbox.filter((m) => m.key !== key);
    save(store('outbox', key), null);
  }
  function post({ workstream, mode, text, attachments, ticket, size, place, key = newKey() }) {
    outbox = outbox.filter((m) => m.key !== key || !m.refused);
    if (outbox.some((m) => m.key === key)) return;
    const message = { key, workstream, mode, text, attachments, ticket, size, place, at: Date.now() };
    outbox.push(message);
    save(store('outbox', key), message);
    draw();
    flush();
  }

  function send(id) {
    const { text: typed, mode, attachments, uploading } = composer(id);
    const ticket = ticketIn(id);
    const text = ticket && !typed.trim() ? `Work on ${ticket}` : typed;
    const max = getView().maxMessage;
    if (uploading) return change(id, { error: 'A file is still uploading.' });
    if (!text.trim()) return change(id, { error: 'Write a message first.' });
    if (text.length > max) return change(id, { error: `This is ${(text.length - max).toLocaleString()} characters too long.` });
    // A mode counts for one message, so that no later one starts a build by accident.
    const isNew = id === NEW || Boolean(ticket);
    change(id, { text: '', mode: blank(id).mode, attachments: [], open: !isNew });
    if (isNew) close(id);
    post({ workstream: isNew ? null : id, ticket, mode, text, attachments: attachments.filter((a) => text.includes(a.marker)) });
  }

  async function upload(id, file) {
    const own = composer(id);
    own.uploading += 1;
    uploads += 1;
    Object.assign(own, { error: '', lacksFile: false });
    draw();
    try {
      const query = new URLSearchParams({ message: '1', name: file.name || 'pasted' });
      const attachment = await uploadAttachment(getView().links.attach, query, file);
      const field = document.getElementById(fieldId(id));
      const text = field ? insertMarker(field, attachment.marker) : `${own.text} ${attachment.marker} `.trimStart();
      own.uploading -= 1;
      change(id, { text, attachments: [...own.attachments, attachment], error: own.error, lacksFile: own.lacksFile });
    } catch (err) {
      own.uploading -= 1;
      Object.assign(own, { error: `Upload failed (${file.name || 'file'}): ${err.message}`, lacksFile: true });
      draw();
    } finally {
      uploads -= 1;
    }
  }

  /** Closes a composer and puts the focus on the button that opens it. */
  function close(id) {
    change(id, { open: false });
    document.getElementById(`${fieldId(id)}/open`)?.focus({ preventScroll: true });
  }

  /** Takes what was typed for a ticket along to the workstream that it is in already. */
  function goOn(id, ws) {
    const { text } = composer(id);
    const { text: there } = composer(ws.id);
    change(id, blank(id));
    change(ws.id, { text: [there, text].filter((t) => t.trim()).join('\n\n'), open: true });
    goTo(ws.id);
  }

  /** `ws` is the workstream that the ticket of this composer is in already, `cannot` says why it cannot start, and `isLocal` that it is on this Mac. */
  function Composer({ id, label, closable = false, ws, cannot = '', isLocal = false }) {
    const own = composer(id);
    const field = fieldId(id);
    const picker = useRef(null);
    const [dropping, setDropping] = useState(false);
    const ticket = ticketIn(id);
    const canAttach = !ticket && Boolean(getView().links.attach);
    const take = (files) => [...(files ?? [])].forEach((file) => upload(id, file));
    function takeFrom(e, files) {
      if (!canAttach || !files?.length) return;
      e.preventDefault();
      take(files);
    }
    return html`
      <form class="composer" onSubmit=${(e) => { e.preventDefault(); if (ws) goOn(id, ws); else if (!cannot) send(id); }}>
        <label class="notes" for=${field}>${label}</label>
        <textarea id=${field} rows="2" class=${dropping ? 'dropping' : undefined} value=${own.text} aria-describedby=${`${field}/error`}
          onInput=${(e) => change(id, { text: e.currentTarget.value })}
          onPaste=${(e) => takeFrom(e, e.clipboardData?.files)}
          onDragOver=${(e) => { if (canAttach) { e.preventDefault(); setDropping(true); } }}
          onDragLeave=${() => setDropping(false)}
          onDrop=${(e) => { setDropping(false); takeFrom(e, e.dataTransfer?.files); }}></textarea>
        <${AttachmentChips} attachments=${own.attachments} notes=${own.text}
          onRemove=${(a) => { change(id, { text: removeMarker(own.text, a.marker) }); document.getElementById(field)?.focus(); }} />
        <div class="composer-tools">
          ${ws ? null : html`
            <label class="mode"><span class="sr-only">Mode</span>
              <select aria-describedby=${`${field}/hint`} value=${own.mode} onChange=${(e) => change(id, { mode: e.currentTarget.value })}>
                ${modesFor(id).map((mode) => html`<option value=${mode} selected=${mode === own.mode}>${MODES[mode].label}</option>`)}
              </select>
            </label>
          `}
          ${canAttach ? html`
            <button type="button" onClick=${() => picker.current.click()}>Attach</button>
            <input type="file" multiple hidden ref=${picker} onChange=${() => { take(picker.current.files); picker.current.value = ''; }} />
          ` : null}
          ${closable && !own.text ? html`<button type="button" onClick=${() => close(id)}>Close</button>` : null}
          <button type="submit" class="primary" aria-disabled=${cannot && !ws ? 'true' : undefined}>${ws ? 'Go on there' : ticket ? `Start ${ticket}` : 'Send'}</button>
        </div>
        <p id=${`${field}/hint`} class="notes">${ws ? null : (isLocal && MODES[own.mode].localHint) || MODES[own.mode].hint}</p>
        <p id=${`${field}/error`} class="problem" role="status">${own.error || (own.uploading ? 'Uploading…' : cannot)}</p>
      </form>
    `;
  }

  function stateText({ state, since }) {
    if (state === 'acted') return 'Acted on';
    const waited = now() - since;
    if (waited < LONG_MS) return state === 'sent' ? 'Sent' : 'Received';
    return state === 'sent' ? `Sent, not received for ${duration(waited)}` : `Received ${duration(waited)} ago, no action yet`;
  }
  const isLate = ({ state, since }) => (state === 'sent' || state === 'received') && now() - since >= LONG_MS;

  const Text = ({ text }) => html`<div class="formatted">${elements(blocks(text))}</div>`;

  function Line({ line }) {
    const time = html`<time datetime=${line.at}>${clockTime(line.at)}</time>`;
    if (line.kind === 'progress') return html`<li class="update">${time}<span>${rich(line.text)}</span></li>`;
    return html`
      <li class=${line.from === 'user' ? 'mine' : 'theirs'}>
        <div class="by">
          <strong>${line.from === 'user' ? 'You' : 'Your EA'}</strong>
          ${line.ticket?.url ? html`<a class="tag" href=${line.ticket.url} target="_blank" rel="noreferrer">${line.ticket.id}</a>` : line.ticket ? html`<span class="tag">${line.ticket.id}</span>` : null}
          ${line.thread ? html`<a class="tag" href=${line.thread.url} target="_blank" rel="noreferrer">Slack thread</a>` : null}
          ${line.isPlan ? html`<span class="tag">${MODES.plan.label}</span>` : null}
          ${line.size ? html`<span class="tag">${MODES.ticket.label}</span>` : null}
          ${line.mode && line.mode !== 'auto' ? html`<span class="tag">${MODES[line.mode].label}</span>` : null}
          ${time}
        </div>
        <${Text} text=${line.text} />
        <${AttachmentChips} attachments=${line.attachments} notes=${line.text} />
        ${line.state ? html`<div class=${isLate(line) ? 'delivery late' : 'delivery'}>${stateText(line)}</div>` : null}
      </li>
    `;
  }

  function Pending({ message }) {
    const { key, text, mode, attachments, refused, failed, workstream, ticket } = message;
    function edit() {
      const id = ticket ? TICKET + ticket : workstream ?? NEW;
      if (ticket) showTickets();
      const own = composer(id);
      drop(key);
      change(id, { text: own.text.trim() ? `${text}\n\n${own.text}` : text, mode, attachments: [...attachments, ...own.attachments], open: true });
      document.getElementById(fieldId(id))?.focus();
    }
    function again() {
      message.refused = undefined;
      flush();
      draw();
    }
    return html`
      <li class="mine pending">
        <div class="by"><strong>You</strong>${ticket ? html`<span class="tag">${ticket}</span>` : null}${mode !== 'auto' ? html`<span class="tag">${MODES[mode].label}</span>` : null}</div>
        <${Text} text=${text} />
        <div class="delivery" role="status">
          ${refused ? failedLine(`Not sent: ${refused}`) : failed ? failedLine(`Not sent yet: ${failed}. Trying again…`, true) : 'Sending…'}
        </div>
        ${refused ? html`
          <div class="composer-tools"><button type="button" onClick=${edit}>Edit</button><button type="button" onClick=${again}>Try again</button></div>
        ` : null}
      </li>
    `;
  }
  const pendingOf = (workstream) => outbox.filter((m) => m.workstream === workstream && !m.size)
    .map((message) => html`<${Pending} key=${message.key} message=${message} />`);

  function focusField(id) {
    const field = document.getElementById(fieldId(id));
    field?.scrollIntoView({ block: 'center', behavior: 'instant' });
    field?.focus({ preventScroll: true });
  }
  function open(id) {
    composer(id).open = true;
    draw();
    focusField(id);
  }

  /** The conversation of a workstream, or nothing until there is one or the user opens it. */
  function Conversation({ ws }) {
    const { lines, earlier } = ws.conversation ?? { lines: [], earlier: 0 };
    const pending = pendingOf(ws.id);
    if (!linkOf() || !(lines.length || pending.length || composer(ws.id).open)) return null;
    return html`
      <h3 id=${`${ws.id}/conversation`}>Conversation</h3>
      ${earlier ? html`<button type="button" onClick=${() => { expanded = ws.id; load(); }}>${`Show ${earlier} earlier`}</button>` : null}
      ${getView().lostLines ? html`<p class="notes">Some replies on this desk cannot be read, so one can be missing here.</p>` : null}
      <ol key="lines" class="lines">${lines.map((line) => html`<${Line} key=${line.id} line=${line} />`)}${pending}</ol>
      <${Composer} key="composer" id=${ws.id} label="Message your EA about this" closable=${!lines.length && !pending.length} />
    `;
  }

  /** The newest thing the EA wrote in a workstream, and the way into the conversation. */
  function Steer({ ws }) {
    if (!linkOf()) return null;
    const last = ws.conversation?.lines.findLast((line) => line.from === 'ea');
    return html`
      <div class="steer">
        ${last ? html`<p><time datetime=${last.at}>${clockTime(last.at)}</time> ${last.kind === 'progress' ? rich(last.text) : 'Your EA replied.'}</p>` : null}
        <button type="button" id=${`${fieldId(ws.id)}/open`} onClick=${() => open(ws.id)}>Message</button>
      </div>
    `;
  }

  /** `children` stand beside the button. */
  function NewRequest({ current, children }) {
    landed = landed.filter((id) => id !== current);
    if (!linkOf()) return html`<div class="ways">${children}</div>`;
    const pending = pendingOf(null);
    const elsewhere = getView().workstreams.filter((ws) => landed.includes(ws.id));
    return html`
      <div class="ways">
        ${composer(NEW).open ? null : html`<button type="button" class="new-request" id=${`${fieldId(NEW)}/open`} onClick=${() => open(NEW)}>New request</button>`}
        ${children}
      </div>
      ${composer(NEW).open ? html`<${Composer} id=${NEW} label="What do you want to work on?" closable />` : null}
      ${pending.length ? html`<ol class="lines">${pending}</ol>` : null}
      <div class="landed" role="status">${elsewhere.map((ws) => html`
        <p key=${ws.id}>Sent: <a href=${`#${encodeURIComponent(ws.id)}`}>open ${ws.name}</a></p>
      `)}</div>
    `;
  }

  /** The way to start a ticket, or on to `ws` with what he typed for one that is in work already. */
  function TicketStart({ number, canStart, ws, isLocal }) {
    if (!linkOf()) return null;
    const id = TICKET + number;
    if (composer(id).open) {
      const cannot = ws ? `${number} is already in work. You can go on with your text there, and pick the mode again.`
        : canStart ? '' : `${number} is not in your list now, so it cannot start.`;
      return html`<${Composer} id=${id} label="Anything to add for your EA? You can leave this empty." closable ws=${ws} cannot=${cannot} isLocal=${isLocal} />`;
    }
    if (ws || !canStart) return null;
    const isStarting = outbox.some((m) => m.ticket === number && !m.refused);
    return html`
      <button type="button" id=${`${fieldId(id)}/open`} aria-label=${isStarting ? undefined : `Start ${number}`} aria-disabled=${isStarting}
        onClick=${() => { if (!isStarting) open(id); }}>${isStarting ? 'Starting…' : 'Start'}</button>
    `;
  }

  /**
   * Asks the EA for the draft of an update to a ticket, unless the brief has one. The number is all that the message
   * says of the ticket, because its other words come from other people.
   */
  function DraftUpdate({ ws, number }) {
    if (!linkOf() || ws.questions.some(({ draft }) => draft?.ticket === number)) return null;
    const text = `Draft an update for ${number} and show it to me here. Post nothing yet.`;
    const lines = ws.conversation?.lines ?? [];
    const isAsked = [...lines, ...outbox.filter((m) => m.workstream === ws.id)]
      .some((line) => line.text === text && line.state !== 'acted' && !line.refused);
    // Two devices that see the same conversation make one message.
    const key = `draft-${number}-${lines.at(-1)?.id ?? 'first'}`;
    return html`
      <button type="button" aria-label=${isAsked ? undefined : `Draft an update for ${number}`} aria-disabled=${isAsked}
        onClick=${() => { if (!isAsked) post({ key, workstream: ws.id, mode: 'auto', text, attachments: [] }); }}>${isAsked ? 'Draft asked for' : 'Draft an update'}</button>
    `;
  }

  /** Asks the EA for a ticket from an idea. One button stays through all of it, so that it keeps the focus. */
  function MakeTicket({ idea }) {
    const choices = ticketWishes();
    if (!choices.length) return null;
    const { workstream, asks, wish } = idea;
    // Two devices that see the same idea make one request, also when he picked something else on each.
    const key = `ticket-${workstream}-${asks}`;
    const own = outbox.find((m) => m.key === key);
    const isAsking = own && !own.refused;
    const wanted = choices.find(({ value }) => value === picks.get(workstream)) ?? choices[0];
    function press() {
      if (wish === 'card') location.hash = encodeURIComponent(workstream);
      else if (!wish && !isAsking) post({ key, workstream, mode: 'ticket', size: wanted.size, place: wanted.place, text: idea.text, attachments: idea.attachments ?? [] });
    }
    return html`
      ${wish || isAsking ? null : html`
        <label class="mode"><span class="sr-only">Place and text of the ticket</span>
          <select value=${wanted.value} onChange=${(e) => { picks.set(workstream, e.currentTarget.value); draw(); }}>
            ${choices.map(({ value, label }) => html`<option value=${value} selected=${value === wanted.value}>${label}</option>`)}
          </select>
        </label>
      `}
      <button key="make" type="button" aria-disabled=${Boolean(isAsking || wish === 'asked')} onClick=${press}>${
        wish === 'card' ? 'Open its card' : wish ? 'Ticket asked for' : isAsking ? 'Asking…' : 'Make a ticket'}</button>
    `;
  }

  /** What a new ticket starts with, for each place that this repository can have one made in. */
  const howMade = () => (getView().ticketPlaces ?? []).map((place, _, { length }) => ({
    linear: `A ticket ${length > 1 ? 'for Linear ' : ''}starts as a draft on this page. Nothing reaches Linear before you approve it.`,
    local: 'Your EA makes a ticket on this Mac by itself, and you can change it later.',
  }[place])).join(' ');

  /** The ideas that he saved, from the stored messages, so they show without an EA. */
  function Saved({ open: isOpen, onToggle }) {
    const ideas = getView()?.saved ?? [];
    if (!ideas.length || !linkOf()) return null;
    return html`
      <details class="saved-ideas" open=${isOpen} onToggle=${onToggle}>
        <summary>${`Saved for later (${ideas.length})`}</summary>
        <ul>${ideas.map((idea) => {
          const start = outbox.find((m) => m.key === `start-${idea.workstream}`);
          const starting = start && !start.refused;
          const own = start ?? outbox.find((m) => m.workstream === idea.workstream && m.size);
          const what = start ? 'started' : 'asked for';
          return html`
            <li key=${idea.id}>
              <${Text} text=${idea.text} />
              <${AttachmentChips} attachments=${idea.attachments} notes=${idea.text} />
              ${idea.words?.length ? html`<ol class="lines">${idea.words.map((line) => html`<${Line} key=${line.id} line=${line} />`)}</ol>` : null}
              ${idea.answer ? html`<p class="notes">${rich(idea.answer)}</p>` : null}
              ${own?.refused || own?.failed ? html`<p class="delivery" role="status">${
                own.refused ? failedLine(`Not ${what}: ${own.refused}`) : failedLine(`Not ${what} yet: ${own.failed}. Trying again…`, true)}</p>` : null}
              <div class="composer-tools">
                <span class=${idea.state !== 'sent' && isLate(idea) ? 'delivery late' : 'delivery'}>${`${clockTime(idea.at)} · ${idea.state === 'sent' ? 'Saved' : stateText(idea)}`}</span>
                <${MakeTicket} idea=${idea} />
                <button key="start" type="button" aria-disabled=${Boolean(starting)} onClick=${() => post({
                  // Two devices that start the same idea make one message.
                  key: `start-${idea.workstream}`, workstream: idea.workstream, mode: 'auto', text: idea.text, attachments: idea.attachments ?? [],
                })}>${starting ? 'Starting…' : 'Start'}</button>
              </div>
            </li>
          `;
        })}</ul>
        ${getView().ticketPlaces?.length ? html`<p class="notes">${howMade()}</p>` : null}
      </details>
    `;
  }

  return {
    Conversation, Steer, NewRequest, Saved, TicketStart, DraftUpdate, fieldId,
    /** The numbers of the tickets whose form is open. */
    openTickets: () => [...composers].flatMap(([id, own]) => (own.open && ticketIn(id)) || []),
    /** What the page asks the server for: the whole of the conversation that the user opened, and the end of the others. */
    query: () => (expanded ? `?${new URLSearchParams({ all: expanded })}` : ''),
    /** Follows a new view. What the user typed moves with a conversation that goes on in another workstream. */
    follow(view) {
      skew = Date.now() - (view.now ?? Date.now());
      for (const [from, to] of Object.entries(view.folded ?? {})) {
        const typed = composers.get(from);
        composers.delete(from);
        save(store('typed', from), null);
        if (!typed?.text.trim()) continue;
        const own = composer(to);
        // The text he may be typing now comes first, so its caret stays right.
        own.text = own.text.trim() ? `${typed.text}\n\n${own.text}` : typed.text;
        own.attachments = [...own.attachments, ...typed.attachments];
        own.mode = typed.mode;
        own.open = true;
        keep(to);
      }
      for (const message of outbox) message.workstream = view.folded?.[message.workstream] ?? message.workstream;
      const arrived = new Set([
        ...[...view.workstreams, ...(view.offBrief ?? [])].flatMap((ws) => ws.conversation?.lines ?? []), ...(view.saved ?? []),
      ].map((line) => line.key).filter(Boolean));
      const ideas = new Set((view.saved ?? []).map((idea) => idea.workstream));
      // A refused request for a ticket shows on its idea alone.
      for (const { key, taken, size, refused, workstream } of outbox) {
        if (taken || arrived.has(key) || (size && refused && !ideas.has(workstream))) drop(key);
      }
    },
    /** Workstreams that are gone from the view while a message to them is typed or on its way. */
    orphans(ids) {
      const wanted = new Map([
        ...[...composers].filter(([id, own]) => id !== NEW && !ticketIn(id) && own.text.trim()).map(([id, own]) => [id, own.name]),
        ...outbox.filter((m) => m.workstream !== null && !m.size && !m.key.startsWith('start-')).map((m) => [m.workstream, composers.get(m.workstream)?.name]),
      ]);
      return [...wanted].filter(([id]) => !ids.has(id)).map(([id, name]) => ({ id, name: name || id }));
    },
    /** Takes what was typed and not yet sent along to the desk that the first message made. */
    moveTo(id) {
      for (const kind of ['typed', 'outbox']) {
        for (const [key, value] of saved(kind)) {
          save(store(kind, key), null);
          save(`ea-${kind}:${id}:${key}`, value);
        }
      }
      outbox = [];
    },
    /** The composers that hold a text which was not sent, by the id of their workstream. */
    typed: () => [...composers].filter(([id, own]) => !ticketIn(id) && own.text.trim()).map(([id]) => id),
    goTo: open,
    late: (ws) => ws.conversation?.lines.find(isLate),
    stateText,
    flush,
    /** Whether a reload would lose something, or take the caret out of a message. */
    busy: () => outbox.length > 0 || uploads > 0 ||
      [...composers].some(([id, own]) => {
        const field = document.getElementById(fieldId(id));
        return field && (own.lacksFile || (own.text.trim() && document.activeElement === field));
      }),
    unsent: () => outbox.length > 0,
  };
}
