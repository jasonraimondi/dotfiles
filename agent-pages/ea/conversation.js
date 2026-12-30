// The conversations of a brief: what the user types, the messages on their way to the server, and how both show.
import { useRef, useState } from 'preact/hooks';
import { lostConnection } from '../answer.mjs';
import { blocks } from '../message.mjs';
import { AttachmentChips, elements, follow, html, insertMarker, newKey, removeMarker, rich, uploadAttachment } from '../ui.js';

const MODES = {
  auto: { label: 'Auto', hint: 'Your EA does what your words ask, and no more.' },
  brainstorm: { label: 'Brainstorm', hint: 'Talk the idea through. Nothing gets built.' },
  research: { label: 'Research', hint: 'Look into it and report. Nothing gets built.' },
  build: { label: 'Build', hint: 'Starts the work, up to a draft PR. It asks before a merge.' },
  later: { label: 'Save for later', hint: 'Your EA puts it in the backlog. Start it when you want.' },
};
const LONG_MS = 3 * 60_000;
const RETRY_MS = [1_000, 2_000, 4_000, 5_000];
/** The key of the composer for a new request, which has no workstream yet. */
export const NEW = '';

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
 * the first try. It returns whether the user is on his way to it.
 */
export function conversations({ desk, getView, draw, load, sent }) {
  const composers = new Map();
  let outbox = [];
  // Requests that arrived while the user was somewhere else on the page.
  let landed = [];
  // The workstream whose earlier lines the user asked for.
  let expanded = null;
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
  const blank = () => ({ text: '', mode: 'auto', attachments: [], open: false, error: '', lacksFile: false, uploading: 0, name: '' });
  for (const [id, typed] of saved('typed')) composers.set(id, { ...blank(), ...typed, open: true });
  outbox = saved('outbox').map(([, message]) => ({ ...message, failed: undefined, old: true })).sort((a, b) => a.at - b.at);

  function composer(id) {
    if (!composers.has(id)) composers.set(id, blank());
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

  async function flush() {
    clearTimeout(retry);
    if (sending) return;
    sending = true;
    try {
      for (;;) {
        const message = outbox.find((m) => !m.refused && !m.taken);
        if (!message || !linkOf()) return;
        const { key, workstream, mode, text, attachments } = message;
        let reply;
        try {
          reply = await follow(linkOf(), { key, workstream, mode, text, attachments });
        } catch (err) {
          if (err.status >= 400 && err.status < 500) {
            message.refused = err.message;
            save(store('outbox', key), message);
            draw();
            continue;
          }
          message.failed = lostConnection(err) ? 'no connection' : err.message;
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
        if ((workstream === null || key.startsWith('start-')) && !sent(reply.workstream, first && workstream === null)) {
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
  function post({ workstream, mode, text, attachments, key = newKey() }) {
    outbox = outbox.filter((m) => m.key !== key || !m.refused);
    if (outbox.some((m) => m.key === key)) return;
    const message = { key, workstream, mode, text, attachments, at: Date.now() };
    outbox.push(message);
    save(store('outbox', key), message);
    draw();
    flush();
  }

  function send(id) {
    const { text, mode, attachments, uploading } = composer(id);
    const max = getView().maxMessage;
    if (uploading) return change(id, { error: 'A file is still uploading.' });
    if (!text.trim()) return change(id, { error: 'Write a message first.' });
    if (text.length > max) return change(id, { error: `This is ${(text.length - max).toLocaleString()} characters too long.` });
    // A mode counts for one message, so that no later one starts a build by accident.
    change(id, { text: '', mode: 'auto', attachments: [], open: id !== NEW });
    if (id === NEW) close(id);
    post({ workstream: id === NEW ? null : id, mode, text, attachments: attachments.filter((a) => text.includes(a.marker)) });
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

  function Composer({ id, label, closable = false }) {
    const own = composer(id);
    const field = fieldId(id);
    const picker = useRef(null);
    const [dropping, setDropping] = useState(false);
    const canAttach = Boolean(getView().links.attach);
    const take = (files) => [...(files ?? [])].forEach((file) => upload(id, file));
    function takeFrom(e, files) {
      if (!canAttach || !files?.length) return;
      e.preventDefault();
      take(files);
    }
    return html`
      <form class="composer" onSubmit=${(e) => { e.preventDefault(); send(id); }}>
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
          <label class="mode"><span class="sr-only">Mode</span>
            <select aria-describedby=${`${field}/hint`} value=${own.mode} onChange=${(e) => change(id, { mode: e.currentTarget.value })}>
              ${Object.entries(MODES).filter(([mode]) => id === NEW || mode !== 'later').map(([mode, { label: name }]) =>
                html`<option value=${mode} selected=${mode === own.mode}>${name}</option>`)}
            </select>
          </label>
          ${canAttach ? html`
            <button type="button" onClick=${() => picker.current.click()}>Attach</button>
            <input type="file" multiple hidden ref=${picker} onChange=${() => { take(picker.current.files); picker.current.value = ''; }} />
          ` : null}
          ${closable && !own.text ? html`<button type="button" onClick=${() => close(id)}>Close</button>` : null}
          <button type="submit" class="primary">Send</button>
        </div>
        <p id=${`${field}/hint`} class="notes">${MODES[own.mode].hint}</p>
        <p id=${`${field}/error`} class="problem" role="status">${own.error || (own.uploading ? 'Uploading…' : '')}</p>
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
    const { key, text, mode, attachments, refused, failed, workstream } = message;
    function edit() {
      const id = workstream ?? NEW;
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
        <div class="by"><strong>You</strong>${mode !== 'auto' ? html`<span class="tag">${MODES[mode].label}</span>` : null}</div>
        <${Text} text=${text} />
        <div class=${refused || failed ? 'delivery late' : 'delivery'} role="status">
          ${refused ? `Not sent: ${refused}` : failed ? `Not sent yet: ${failed}. Trying again.` : 'Sending…'}
        </div>
        ${refused ? html`
          <div class="composer-tools"><button type="button" onClick=${edit}>Edit</button><button type="button" onClick=${again}>Try again</button></div>
        ` : null}
      </li>
    `;
  }
  const pendingOf = (workstream) => outbox.filter((m) => m.workstream === workstream)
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

  function NewRequest({ current }) {
    landed = landed.filter((id) => id !== current);
    if (!linkOf()) return null;
    const pending = pendingOf(null);
    const elsewhere = getView().workstreams.filter((ws) => landed.includes(ws.id));
    return html`
      ${composer(NEW).open ? html`
        <${Composer} id=${NEW} label="What do you want to work on?" closable />
      ` : html`<button type="button" class="new-request" id=${`${fieldId(NEW)}/open`} onClick=${() => open(NEW)}>New request</button>`}
      ${pending.length ? html`<ol class="lines">${pending}</ol>` : null}
      <div class="landed" role="status">${elsewhere.map((ws) => html`
        <p key=${ws.id}>Sent: <a href=${`#${encodeURIComponent(ws.id)}`}>open ${ws.name}</a></p>
      `)}</div>
    `;
  }

  /** The ideas that he saved, from the stored messages, so they show without an EA. */
  function Saved({ open: isOpen, onToggle }) {
    const ideas = getView()?.saved ?? [];
    if (!ideas.length || !linkOf()) return null;
    return html`
      <details class="saved-ideas" open=${isOpen} onToggle=${onToggle}>
        <summary>${`Saved for later (${ideas.length})`}</summary>
        <ul>${ideas.map((idea) => {
          const own = outbox.find((m) => m.key === `start-${idea.workstream}`);
          const starting = own && !own.refused;
          return html`
            <li key=${idea.id}>
              <${Text} text=${idea.text} />
              <${AttachmentChips} attachments=${idea.attachments} notes=${idea.text} />
              ${idea.answer ? html`<p class="notes">${rich(idea.answer)}</p>` : null}
              ${own?.refused || own?.failed ? html`<p class="delivery late" role="status">${`Not started: ${own.refused ?? own.failed}`}</p>` : null}
              <div class="composer-tools">
                <span class=${idea.state !== 'sent' && isLate(idea) ? 'delivery late' : 'delivery'}>${`${clockTime(idea.at)} · ${idea.state === 'sent' ? 'Saved' : stateText(idea)}`}</span>
                <button type="button" aria-disabled=${Boolean(starting)} onClick=${() => post({
                  // Two devices that start the same idea make one message.
                  key: `start-${idea.workstream}`, workstream: idea.workstream, mode: 'auto', text: idea.text, attachments: idea.attachments ?? [],
                })}>${starting ? 'Starting…' : 'Start'}</button>
              </div>
            </li>
          `;
        })}</ul>
      </details>
    `;
  }

  return {
    Conversation, Steer, NewRequest, Saved, fieldId,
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
      for (const { key, taken } of outbox) if (taken || arrived.has(key)) drop(key);
    },
    /** Workstreams that are gone from the view while a message to them is typed or on its way. */
    orphans(ids) {
      const wanted = new Map([
        ...[...composers].filter(([id, own]) => id !== NEW && own.text.trim()).map(([id, own]) => [id, own.name]),
        ...outbox.filter((m) => m.workstream !== null && !m.key.startsWith('start-')).map((m) => [m.workstream, composers.get(m.workstream)?.name]),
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
    typed: () => [...composers].filter(([, own]) => own.text.trim()).map(([id]) => id),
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
