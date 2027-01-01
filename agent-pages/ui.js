// What the pages share to draw themselves with Preact.
import { h } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import htm from 'htm';
import { lostConnection } from './answer.mjs';
import { diffRows, inline } from './message.mjs';
import { copyText } from './pages.js';
import { notificationState } from './settings.mjs';

export const html = htm.bind(h);

// Safari on a phone shows no control as pressed on a page that does not listen for touches.
globalThis.document?.addEventListener('touchstart', () => {}, { passive: true });

/** Respects prefers-reduced-motion for programmatic scrolling. */
export const scrollBehavior = () =>
  globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth';

/** Turns the nodes of message.mjs into elements. */
export const elements = (nodes) =>
  nodes.map((node) => {
    if (typeof node === 'string') return node;
    if (node.diff) return html`<${Diff} rows=${node.diff} />`;
    const { tag, children, ...attributes } = node;
    return h(tag, tag === 'a' ? { ...attributes, target: '_blank', rel: 'noreferrer' } : attributes, elements(children));
  });

/** Turns the marks an agent may write in a text (code, bold, a link) into elements. */
export const rich = (text) => elements(inline(text));

export const ANSWER_MS = 15_000;

/**
 * The `status` of an error is the one the server sent, or 0 when no answer came. Only a plain load has a time limit:
 * a Submit that is cut off may have arrived, and a large file can take long.
 */
export async function request(href, init = { signal: AbortSignal.timeout(ANSWER_MS) }) {
  const noAnswer = () => {
    // Safari does not pass on the reason of the signal, and each browser has its own words for a lost connection.
    const { name, message } = init.signal?.aborted ? init.signal.reason : { message: 'no connection' };
    throw Object.assign(new Error(name === 'TimeoutError' ? 'the server did not answer' : message), { status: 0 });
  };
  const res = await fetch(href, init).catch(noAnswer);
  const text = await res.text().catch(noAnswer);
  if (!res.ok) {
    let data;
    if (res.headers.get('content-type')?.includes('application/json')) {
      try { data = JSON.parse(text); } catch {}
    }
    throw Object.assign(new Error(data?.error || text.trim() || `the server answered ${res.status}`), { status: res.status, ...(data && { data }) });
  }
  try {
    return JSON.parse(text);
  } catch {
    throw Object.assign(new Error('the answer of the server cannot be read'), { status: 0 });
  }
}

/** Does what a link from the server allows. The server leaves out a link that is not allowed now. */
export const follow = (link, body, signal) =>
  request(link.href, {
    signal,
    method: link.method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

/** A name that no other page has, and no other request of this one. `crypto.randomUUID` is missing on plain HTTP, which a phone uses. */
export const newKey = () => [...crypto.getRandomValues(new Uint32Array(4))].map((n) => n.toString(36)).join('-');

export const beacon = (link, body) =>
  navigator.sendBeacon(link.href, new Blob([JSON.stringify(body)], { type: 'application/json' }));

/** A line about a failure. One that the page tries again by itself looks different from one that needs the user. */
export const failedLine = (text, isRetried = false) => html`<span class=${isRetried ? 'retrying' : 'refused'}>${text}</span>`;

/** The bar after a Submit without an answer, or with one of a server in trouble. `what` may have arrived. */
export const noReply = (status, what, advice = '') =>
  html`<strong class="retrying">${status === 0 ? 'No reply from the server.' : 'The server had a problem.'}</strong>${` ${what} This page checks again by itself.${advice}`}`;
/** The bar after a Submit or Abort that failed while nobody knows whether an `earlier` one without an answer arrived. */
export const mayHaveArrived = (earlier, what, why) =>
  html`<strong class="retrying">An earlier ${earlier} may have arrived.</strong>${` Not ${what} this time: ${why}`}`;
export const SUBMIT_AGAIN = ' You can also submit again: nothing is sent twice.';

const RETRY_MS = 3_000;
const RETRY_BACKOFF = [1_000, 2_000, 4_000, 5_000];
const LONGEST_UNSAVED_MS = 3_000;
let changes = 0;

/**
 * Saves a Draft after a pause, and while no pause comes every few seconds, one request at a time, so a submit can wait
 * for the last one.
 * With `retry` it tries again by itself with backoff when the connection was lost. That is safe only where the server
 * refuses a save that would replace a newer one.
 * `link` and `body` are read when a save starts, `show` gets each line that says how the save went, as text or an element,
 * `confirmed` the body the server has taken and its reply, and `failed` the error of a save.
 * While `blocked` says that the user must first choose between this input and a newer answer, a reply settles nothing.
 * Each change has a number, and a save sent again keeps it, so the server can ignore one that it took or that is too old.
 */
export function autosave({ link, body, show, confirmed = () => {}, failed = () => {}, blocked = () => false, retry = false }) {
  let timer = null;
  let longest = null;
  let dirty = false;
  let number = 0;
  // The body of the save that is on its way.
  let saving = null;
  let outdated = null;
  let lost = false;
  let retrying = false;
  let failure = null;
  let attempts = 0;
  let line = '';
  let savedQuietly = false;
  let queue = Promise.resolve();
  const say = (text) => {
    line = text;
    show(text);
  };
  const numbered = () => ({ ...body(), save: number });
  function stopTimers() {
    clearTimeout(timer);
    clearTimeout(longest);
    timer = longest = null;
  }
  function save() {
    stopTimers();
    retrying = false;
    return send();
  }
  function send() {
    queue = queue.then(async () => {
      if (!dirty) {
        if (savedQuietly) say('Saved');
        savedQuietly = false;
        return;
      }
      dirty = false;
      const sent = saving = numbered();
      // A screen reader would read the line again at each try, and every few seconds while he types.
      if (!lost && timer === null) say('Saving…');
      try {
        const reply = await follow(link(), sent, AbortSignal.timeout(ANSWER_MS));
        const isCancelled = saving === null;
        saving = null;
        lost = false;
        failure = null;
        attempts = 0;
        if (blocked() || sent === outdated) {
          dirty ||= !isCancelled;
          say('');
          return;
        }
        confirmed(sent, reply);
        // While he types, the pause that ends it says so.
        savedQuietly = timer !== null;
        say(savedQuietly || dirty ? '' : 'Saved');
      } catch (err) {
        // A draft that was cancelled on the way stays so.
        dirty ||= saving !== null;
        saving = null;
        if (!dirty) return;
        lost = retry && lostConnection(err);
        failure = lost ? 'retrying' : 'refused';
        if (lost) {
          stopTimers();
          retrying = true;
          timer = setTimeout(save, RETRY_BACKOFF[Math.min(attempts++, RETRY_BACKOFF.length - 1)]);
        }
        say(lost ? failedLine(`Not saved yet: ${err.message}. Trying again…`, true) : failedLine(`Not saved: ${err.message}`));
        failed(err);
      }
    });
    return queue;
  }
  return {
    save,
    pending: () => dirty,
    /** Whether the server may lack the input. Unlike `pending`, it stays true while a save is on its way. */
    unsaved: () => dirty || saving !== null,
    /** How the last save failed, while none has succeeded since and it was not cancelled: 'retrying', 'refused' or null. */
    failing: () => failure,
    changed(delay) {
      dirty = true;
      number = ++changes;
      retrying = false;
      attempts = 0;
      if (line === 'Saved') say('');
      clearTimeout(timer);
      timer = setTimeout(save, delay);
      longest ??= setTimeout(() => {
        longest = null;
        send();
      }, LONGEST_UNSAVED_MS);
    },
    /**
     * Call it when the user chooses between this input and a newer answer. The reply to a save that is on its way tells
     * of the time before that answer, so it must not settle his choice.
     */
    outdate() {
      outdated = saving ?? outdated;
    },
    pause() {
      lost = false;
      attempts = 0;
      if (retrying) {
        retrying = false;
        stopTimers();
      }
    },
    cancel() {
      dirty = false;
      saving = null;
      lost = false;
      retrying = false;
      failure = null;
      attempts = 0;
      savedQuietly = false;
      stopTimers();
    },
    /** Sends a save that is on its way once more, because it may not leave the browser any more. */
    beacon() {
      if (dirty || saving) beacon(link(), dirty ? numbered() : saving);
    },
  };
}

/** Copies `text`, or `types` / lazy `getTypes`, the same content for each type a paste may ask for. */
export function CopyButton({ label, text, types, getTypes, name, class: className, buttonRef }) {
  const [result, setResult] = useState(null);
  const timer = useRef(null);
  useEffect(() => () => clearTimeout(timer.current), []);
  async function copy() {
    clearTimeout(timer.current);
    try {
      const resolvedTypes = getTypes ? getTypes() : types;
      const resolvedText = getTypes ? resolvedTypes['text/plain'] : text;
      await copyText(resolvedText, resolvedTypes);
      setResult('Copied');
    } catch (err) {
      setResult('Failed: ' + err.message);
    }
    timer.current = setTimeout(() => setResult(null), 2000);
  }
  return html`
    <button ref=${buttonRef} class=${className} data-label=${label} type="button" aria-label=${name} onClick=${copy}><span>${result ?? label}</span></button>
    <span class="sr-only" role="status" aria-live="polite">${result ?? ''}</span>
  `;
}

/**
 * Copies the address of a session on a phone, where no link can lead to it in the Herdr app. Without an `address`, the
 * session does not run, and `place` keeps the room of its button, so that nothing the user is about to tap moves.
 */
export function AddressButton({ address, place }) {
  if (address) return html`<${LiveAddress} key=${address} address=${address} />`;
  return place ? html`<button class="address" data-label=${`Copy ${place}`} type="button" disabled><span>${`Copy ${place}`}</span></button>` : null;
}

function LiveAddress({ address }) {
  const button = useRef(null);
  // The end of a session must not send a user of a keyboard or a screen reader back to the top of the page.
  useLayoutEffect(() => () => {
    if (document.activeElement !== button.current) return;
    const next = button.current.closest('.pane, li').querySelector('.go') ?? button.current.closest('details')?.querySelector('summary');
    next?.focus({ preventScroll: true });
  }, []);
  return html`<${CopyButton} buttonRef=${button} class="address" label=${`Copy ${address}`} text=${address} />`;
}

/** Brings the user back to the agent's terminal pane. */
export function GoButton({ link, label, body = {} }) {
  const [result, setResult] = useState(null);
  const timer = useRef(null);
  useEffect(() => () => clearTimeout(timer.current), []);
  if (!link) return null;
  async function go() {
    clearTimeout(timer.current);
    try {
      const { result } = await follow(link, body);
      if (result === 'gone') setResult('That pane is gone');
    } catch (err) {
      setResult('Failed: ' + err.message);
    }
    timer.current = setTimeout(() => setResult(null), 4000);
  }
  return html`
    <button class="go" type="button" title=${`Go to ${label}`} onClick=${go}>${result ?? 'Go to session'}</button>
  `;
}

/** Focuses the page on click. */
function sendNotification(title, options, onClick) {
  try {
    const n = new Notification(title, options);
    n.onclick = () => { window.focus(); onClick?.(); n.close(); };
  } catch {
    // Mobile browsers can expose Notification while refusing direct construction.
  }
}

const NOTIFIED = 'notified-block:';
const NOTIFIED_MS = 7 * 24 * 60 * 60_000;
/** By then a tab on which the user sees the event has said so, also when it heard of it last. */
const SEEN_MS = 1_000;
/** By then every tab sees what another one wrote to `localStorage`, which can take a moment. */
const STORED_MS = 5_000;

/** The path of the event stream, which every tab shares, whatever tenant it shows. */
const STREAM_PATH = new URL('stream', import.meta.url).pathname.replace(/\/t\/[^/]+\//, '/');
const STREAM_LOCK = `agent-pages-sse-lock:${STREAM_PATH}`;

/** Every connected tab holds the lock of the stream or waits for it. */
async function isOnlyTab() {
  const { held, pending } = await navigator.locks.query();
  return [...held, ...pending].filter(({ name }) => name === STREAM_LOCK).length <= 1;
}

/**
 * Shows a browser notification when the user has turned them on. Each tab of the browser learns of the event, and the
 * first one to get here tells him, or none when one of them says that he sees it there. The only tab does not wait for
 * others, because the news would be lost if it left its page meanwhile.
 */
export async function notifyOnce(event, title, options, { isSeen = false, onClick } = {}) {
  if (notificationState() !== 'on') return;
  if (!isSeen && !await isOnlyTab()) await new Promise((done) => { setTimeout(done, SEEN_MS); });
  navigator.locks.request(`agent-pages-notify:${event}`, { ifAvailable: true }, (lock) => {
    if (!lock) return;
    if (localStorage.getItem(NOTIFIED + event)) return;
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(NOTIFIED) && localStorage.getItem(key) < Date.now() - NOTIFIED_MS) localStorage.removeItem(key);
    }
    localStorage.setItem(NOTIFIED + event, Date.now());
    if (!isSeen) sendNotification(title, options, onClick);
    return new Promise((done) => { setTimeout(done, STORED_MS); });
  });
}

/** The document that a finished piece of work leaves for the next agent. `origin` says in a sentence where it comes from. */
export function Handoff({ href, path, origin }) {
  const prompt = `Read the handoff at ${path} and carry out the work it describes. ${origin}

Check any state it mentions, such as branches and PRs, before acting on it. If it lists decisions for me, ask me those first, on the grill page.`;
  return html`
    <p><a href=${href} target="_blank" rel="noreferrer">Read the handoff</a>${' '}<code>${path}</code></p>
    <div class="handoff-actions">
      <${CopyButton} label="Copy file path" text=${path} />
      <${CopyButton} label="Copy prompt for next agent" text=${prompt} />
    </div>
  `;
}

/** Says that no agent has read an answer yet. `message` is what the user gives an agent, or nothing while there is nothing to say. `children` come after it. */
export function UnreadLine({ message, children }) {
  // The empty region stays on the page, because a screen reader announces only what arrives in one it knows.
  return html`
    <div class="unread">
      <span role="status">${message ? 'No agent has read this yet' : ''}</span>
      ${message ? html`<${CopyButton} label="Copy message for an agent" text=${message} />` : null}
      ${children}
    </div>
  `;
}

/**
 * Returns a function that takes the milliseconds after which to call `ask`, or nothing to stop.
 * A hidden tab does not ask until the user looks at it.
 */
export function askLater(ask) {
  let delay;
  let timer;
  let isDue = false;
  function plan(next) {
    // An older answer that comes before the page has asked knows nothing of the news, so it must not put that off.
    if (isDue) return;
    isDue = next === 0;
    delay = next;
    clearTimeout(timer);
    if (delay !== undefined) timer = setTimeout(run, delay);
  }
  function run() {
    if (document.hidden) return;
    isDue = false;
    ask().catch(() => plan(RETRY_MS));
  }
  document.addEventListener('visibilitychange', () => {
    if (delay !== undefined) run();
  });
  return plan;
}

/** Keeps what the user looks at in place while `change` alters the page above it. Most browsers do so by themselves. */
export function holdStill(change) {
  const seen = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
  const top = seen?.getBoundingClientRect().top;
  change();
  if (seen?.isConnected && !CSS.supports('overflow-anchor', 'auto')) scrollBy(0, seen.getBoundingClientRect().top - top);
}

const SIGNS = { added: '+', removed: '-', '': ' ' };

function Diff({ rows }) {
  return html`<pre class="diff">${rows.map(({ kind, text }) => {
    const sign = SIGNS[kind];
    return html`
      <span class=${`row ${kind}`} style=${{ '--indent': /^ */.exec(text)[0].length }}>
        ${sign ? html`<span class="sign" aria-hidden="true">${sign}</span>` : null}
        ${kind && sign ? html`<span class="sr-only">${`${kind} `}</span>` : null}
        ${text}
      </span>
    `;
  })}</pre>`;
}

/** The players that the drawing now in progress took off the page, by item and address. */
const taken = new Map();

function pauseHidden() {
  for (const player of document.querySelectorAll('audio, video')) {
    if (!player.paused && !player.checkVisibility()) player.pause();
  }
}
// A fold that the user or a script closes draws nothing by itself. The event does not bubble.
globalThis.document?.addEventListener('toggle', pauseHidden, true);

/**
 * A sound or video with the controls of the browser. A drawing can give an item new elements, and one player would then
 * stop and another start over. A browser stops a player only when it is still off the page after the drawing, so the new
 * elements take the old player. Two items can show the same file, so each takes back its own.
 */
function Player({ item, kind, file, label }) {
  const place = useRef(null);
  const player = useRef(null);
  useLayoutEffect(() => {
    const key = `${item} ${file.href}`;
    const own = taken.get(key) ?? Object.assign(document.createElement(kind), {
      controls: true, preload: 'metadata', playsInline: true, src: file.href, ...(file.width && { width: file.width, height: file.height }),
    });
    taken.delete(key);
    player.current = own;
    place.current.append(own);
    return () => {
      taken.set(key, own);
      queueMicrotask(() => taken.delete(key));
    };
  }, []);
  useLayoutEffect(() => {
    player.current.ariaLabel = label;
    pauseHidden();
  });
  return html`<div ref=${place}></div>`;
}

const isPlaying = () => [...document.querySelectorAll('audio, video')].some((player) => !player.paused);

const isTall = ({ picture }) => Boolean(picture) && picture.height > picture.width;

function Figure({ item, context }) {
  const { caption, picture, audio, video, html: file } = context;
  if (audio || video) {
    return html`
      <figure class="player">
        <figcaption>${caption}</figcaption>
        <${Player} key=${(audio ?? video).href} item=${item} kind=${audio ? 'audio' : 'video'} file=${audio ?? video} label=${caption} />
      </figure>
    `;
  }
  if (picture) {
    // An image that gets a new address keeps the proportions of the old picture until the new one loads, so the key
    // gives it a new element.
    return html`
      <figure class=${isTall(context) ? 'picture tall' : 'picture'}>
        <figcaption>${caption}</figcaption>
        <a href=${picture.href} target="_blank" rel="noreferrer">
          <img key=${picture.href} src=${picture.href} alt=${caption} width=${picture.width} height=${picture.height} />
        </a>
      </figure>
    `;
  }
  if (file) {
    // The file runs scripts of an agent, so it must not learn the address of this page, which holds the token.
    return html`
      <figure class="file">
        <figcaption>${caption}</figcaption>
        <a href=${file.href} target="_blank" rel="noopener noreferrer" aria-label=${`Open in a new tab: ${caption}`}>Open in a new tab</a>
      </figure>
    `;
  }
  const diff = context.diff && diffRows(context.rows.map((row) => row.text));
  if (diff) {
    const count = (kind) => diff.filter((row) => row.kind === kind).length;
    return html`
      <figure>
        <figcaption>${caption} <span class="sum">${`${count('added')} added, ${count('removed')} removed`}</span></figcaption>
        <${Diff} rows=${diff} />
      </figure>
    `;
  }
  return html`
    <figure>
      <figcaption>${caption}</figcaption>
      ${context.error
        ? html`<div class="error">${context.error}</div>`
        : html`<pre>${context.rows.map((row) =>
            html`<span class=${row.hit ? 'ln hit' : 'ln'} data-n=${row.n}>${row.text}</span>`)}</pre>`}
    </figure>
  `;
}

/** The code, pictures, sounds, videos and HTML files that go with a text. A server from before pictures sends none for most texts. `item` names what they belong to. */
export function Figures({ item, contexts }) {
  if (!contexts?.length) return null;
  const tall = contexts.filter(isTall);
  const isPair = tall.length === 2 && contexts.indexOf(tall[1]) === contexts.indexOf(tall[0]) + 1;
  return html`<div class=${isPair ? 'figures pair' : 'figures'}>${contexts.map((c) => html`<${Figure} item=${item} context=${c} />`)}</div>`;
}

/** The answers of other agents to a question. */
export function PanelAnswers({ panel }) {
  return html`
    <ul class="panel">${panel.map((p) => html`
      <li>
        <strong>${p.name}</strong>
        ${p.confidence ? html`<span class=${`conf ${p.confidence}`}>${p.confidence}</span>` : ' '}
        ${rich(p.answer)}
        ${p.reason ? html`<span class="why">${' — '}${rich(p.reason)}</span>` : null}
        ${p.evidence.map((e) => [' ', html`<code>${e}</code>`])}
      </li>
    `)}</ul>
  `;
}

/** The names of the agents whose answer is this option. */
export const peerTags = (panel, label) =>
  panel.filter((p) => p.answer === label).map((p) => html`<span class="peer">${p.name}</span>`);

/** Uploads a file through an attach link returned by the server. `uploads` holds it while it is on its way. */
export async function uploadAttachment(link, query, file, uploads = new Set()) {
  const ending = new AbortController();
  const upload = { name: file.name || 'file', cancel: () => ending.abort(new Error('you cancelled it')) };
  uploads.add(upload);
  try {
    return await request(`${link.href}?${query}`, {
      signal: ending.signal,
      method: link.method,
      headers: { 'content-type': file.type || 'application/octet-stream' },
      body: file,
    });
  } catch (err) {
    throw Object.assign(err, { cancelled: ending.signal.aborted });
  } finally {
    uploads.delete(upload);
  }
}

const names = (uploads) => [...uploads].map(({ name }) => name).join(', ');
export const uploadingLine = (uploads) => (uploads.size ? `Uploading ${names(uploads)}…` : '');

const didNotUpload = (failures) => `${names(failures)} did not upload`;

/** Notes a file that did not upload in the `failed` of its target. A Submit that `refusal` tells of may have waited for it. */
export function uploadFailed({ failed }, file, err, refusal) {
  const failure = { name: file.name || 'file' };
  if (!err.cancelled) failed.push(failure);
  // The bar does not show why while it says that Submit got no reply, so the next Submit tells of the file.
  if (!refusal || refusal.failedAt) return;
  refusal.failures = [...(refusal.failures ?? []), failure];
  refusal.why = didNotUpload(refusal.failures);
}

/**
 * Throws while a file is on its way, and once for each that failed, because Submit would leave it behind unseen. The
 * page still showed the `told` failures when the user pressed Submit.
 */
export function requireUploaded(targets, told = []) {
  for (const target of targets) target.failed = target.failed.filter((failure) => !told.includes(failure));
  const uploads = targets.flatMap((target) => [...target.uploads]);
  if (uploads.length) throw new Error(`${names(uploads)} ${uploads.length > 1 ? 'are' : 'is'} still uploading`);
  const failed = targets.flatMap((target) => target.failed.splice(0));
  if (failed.length) throw new Error(didNotUpload(failed));
}

/** The way out for an upload that hangs, for which Submit waits. It stands beside the Submit button. */
export function CancelUploads({ uploads }) {
  function cancel(e) {
    const bar = e.currentTarget.parentElement;
    bar.querySelector('.primary').focus();
    for (const upload of uploads) upload.cancel();
  }
  return html`<button type="button" class="cancel-upload" onClick=${cancel}>Cancel upload</button>`;
}

export const OUTDATED = 'an answer changed on another page. Check it, then submit again.';

/** How long Submit waits for the server before the page says so. */
export const SLOW_MS = 500;
export const WAITS_FOR_SAVE = 'Waiting for your answers to save…';
export const WAITS_FOR_SUBMIT = 'Waiting for the server to take your answers…';
/** What "Explain this" does with an answer that is not sent yet. */
export const willExplain = (notes) =>
  `The agent will explain and ask again. ${notes.trim() ? 'Your note is sent; no option is.' : 'Submit does not send an option.'}`;

/** Inserts an attachment marker at the textarea's selection and returns the updated text. */
export function insertMarker(textarea, marker) {
  const start = textarea.selectionStart ?? textarea.value.length;
  const end = textarea.selectionEnd ?? textarea.value.length;
  const before = textarea.value.slice(0, start);
  const after = textarea.value.slice(end);
  const lead = before.length > 0 && !/\s$/.test(before) ? ' ' : '';
  const trail = after.length === 0 || !/^\s/.test(after) ? ' ' : '';
  textarea.setRangeText(`${lead}${marker}${trail}`, start, end, 'end');
  return textarea.value;
}

/** Removes every occurrence of `marker` from `notes`, collapsing at most one adjacent space per removal. */
export function removeMarker(notes, marker) {
  let text = notes;
  for (let i = text.indexOf(marker); i !== -1; i = text.indexOf(marker)) {
    let start = i;
    let end = i + marker.length;
    if (text[end] === ' ') end += 1;
    else if (start > 0 && text[start - 1] === ' ') start -= 1;
    text = text.slice(0, start) + text.slice(end);
  }
  return text;
}

/** Renders chips for attachments whose markers remain in `notes`, with optional remove buttons. */
export function AttachmentChips({ attachments, notes, onRemove }) {
  const shown = (attachments ?? []).filter((a) => notes.includes(a.marker));
  if (shown.length === 0) return null;
  return html`
    <div class="chips">
      ${shown.map((a) => html`
        <span class="chip" key=${a.marker}>
          <a href=${a.href} target="_blank" rel="noreferrer">
            ${a.kind === 'image' ? html`<img alt="" src=${a.href} />` : null}
            <span>${a.marker}</span>
          </a>
          ${onRemove ? html`
            <button type="button" class="chip-remove" aria-label=${`Remove ${a.marker}`} onClick=${() => onRemove(a)}>×</button>
          ` : null}
        </span>
      `)}
    </div>
  `;
}

const SHORT_ANSWER = 120;

/** Lets the user choose between unsaved local input and a newer answer saved on another page. */
export function ConflictBanner({ name, newer, onKeepMine, onTakeTheirs, takeLabel = 'Take theirs' }) {
  const line = `Newer: ${newer}`;
  return html`
    <div class="conflict" role="group" tabindex="-1" data-name=${name} aria-label=${`${name}, not saved. Another page has a newer answer`}>
      ${newer.length > SHORT_ANSWER || newer.includes('\n') ? html`
        <details key="long" class="newer"><summary>${`${line.replace(/\s+/g, ' ').slice(0, SHORT_ANSWER)}…`}</summary>${newer}</details>
      ` : html`<div key="short" class="newer">${line}</div>`}
      <button type="button" onClick=${onKeepMine}>Keep mine</button>
      <button type="button" onClick=${onTakeTheirs}>${takeLabel}</button>
    </div>
  `;
}

const offlineLine = (hasContent, isUnsaved) =>
  isUnsaved ? 'Offline. Keep this page open to save your changes.'
    : hasContent ? 'Offline. You can go on reading and answering.'
    : 'Offline.';

/** Shows connection status when offline/reconnecting and an update prompt when assets changed while dirty. */
export function ConnectionBanner({ status, hasContent, isUnsaved, updateAvailable }) {
  const host = useRef(null);
  useEffect(() => {
    // What sticks to the top of the page has to stop below these lines.
    const observer = new ResizeObserver(() => {
      document.documentElement.style.setProperty('--banners-h', `${host.current?.offsetHeight ?? 0}px`);
    });
    observer.observe(host.current);
    return () => observer.disconnect();
  }, []);
  const conn = status === 'offline'
    ? offlineLine(hasContent, isUnsaved)
    : status === 'reconnecting'
      ? 'Reconnecting to server…'
      : null;
  return html`
    <div class="app-banners" ref=${host}>
      ${conn ? html`<div class="conn-banner" role="status">${conn}</div>` : null}
      ${updateAvailable ? html`
        <div class="update-banner" role="status">
          <span>Update available</span>
          <button type="button" onClick=${() => location.reload()}>Reload</button>
        </div>
      ` : null}
    </div>
  `;
}

const FIRST_RETRY_MS = 1_000;
const MAX_RETRY_MS = 30_000;

const LEAST_SEEN_PX = 48;

/** The items or questions on the screen or beyond it, without those in a folded round. */
const cards = () => [...document.querySelectorAll('main :is(.item, .question)')].filter((card) => card.getClientRects().length > 0);
const cardKey = (card) => card.dataset.answer ?? card.id;

/** Whether enough of a card is below the bars at the top for the user to see it. */
function isInSight(card) {
  const edge = parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) + parseFloat(getComputedStyle(card).scrollMarginTop);
  return card.getBoundingClientRect().bottom >= edge + LEAST_SEEN_PX;
}

/**
 * Where the user is: at the card in the middle of the screen, or below the last one before it. The top of the first
 * stays in place, and the bottom of the second, because it can fold above what the user reads.
 */
function placeNow() {
  const middle = innerHeight / 2;
  const card = cards().findLast((c) => c.getBoundingClientRect().top <= middle);
  if (!card) return { hash: location.hash, scrollY };
  const box = card.getBoundingClientRect();
  const edge = box.bottom < middle ? 'bottom' : 'top';
  return { hash: location.hash, scrollY, key: cardKey(card), edge, y: box[edge], wasInSight: isInSight(card) };
}

function goToPlace(place) {
  const card = cards().find((c) => cardKey(c) === place.key);
  if (!card) return scrollTo({ top: place.scrollY, behavior: 'instant' });
  scrollBy({ top: card.getBoundingClientRect()[place.edge] - place.y, behavior: 'instant' });
  // One that folded since can now end above the screen.
  if (place.edge === 'top' && place.wasInSight && !isInSight(card)) card.scrollIntoView({ behavior: 'instant' });
}

/** Keeps the card in the middle of the screen in place while `change` folds cards, which the browser does not do by itself. */
export function holdCard(change) {
  const place = placeNow();
  change();
  if (place.key) goToPlace(place);
}

const SCROLL_REST_MS = 150;

/**
 * Notes in each entry of the history where the user is, so that Back and a reload return him there. A link makes a new
 * entry, which has no place. Returns a function that a page calls once what the address names is drawn, and that tells
 * whether it went to a place.
 */
export function rememberPlace() {
  history.scrollRestoration = 'manual';
  let place = history.state?.place;
  let isDrawn = false;
  let timer;
  function note() {
    clearTimeout(timer);
    if (!isDrawn) return;
    try {
      history.replaceState({ ...history.state, place: placeNow() }, '');
    } catch {
      // Safari refuses too many of these in a short time.
    }
  }
  addEventListener('scroll', () => {
    const { hash } = location;
    clearTimeout(timer);
    timer = setTimeout(() => { if (location.hash === hash) note(); }, SCROLL_REST_MS);
  }, { passive: true });
  addEventListener('click', note, { capture: true });
  // On `pagehide` it is too late: Chrome drops what a page writes there while it reloads.
  addEventListener('beforeunload', note);
  addEventListener('hashchange', () => {
    clearTimeout(timer);
    place = history.state?.place;
    isDrawn = false;
  });
  return () => {
    isDrawn = true;
    // What the address named can be gone since, and then the page shows something else.
    if (place?.hash !== location.hash) return false;
    if (place.key && !cards().some((card) => cardKey(card) === place.key)) return false;
    goToPlace(place);
    return true;
  };
}

const isTyping = () => document.activeElement?.matches('textarea:not(:read-only), input[type=text]:not(:read-only)') ?? false;

/**
 * Shares one SSE connection per browser origin/token via BroadcastChannel + Web Locks (with a heartbeat fallback
 * over plain HTTP), opens a new one when the browser gave it up, tracks asset version for clean auto-reload vs sticky
 * update banner, exposes live/reconnecting/offline status, and triggers wake refreshes on visibilitychange, pageshow
 * (bfcache), and online. It notifies of the news of every tenant, and `current` gives the part of the page that the
 * user sees, as the hash names it.
 */
export function connectEvents({ channel, current, onOpen, onLinks, onMessage, onStatus, onUpdate, onWake, isDirty }) {
  const streamUrl = new URL(STREAM_PATH, import.meta.url).href;
  const bcName = `agent-pages-sse:${STREAM_PATH}`;
  const tabId = Math.random().toString(36).slice(2);

  let status = navigator.onLine ? 'connecting' : 'offline';
  let initialAssets = null;
  let latestAssets = null;
  let updateShown = false;
  let openedOnce = false;
  let isLeader = false;
  let unloading = false;
  let es = null;
  let retry = null;
  let retryMs = FIRST_RETRY_MS;
  let releaseLock = null;
  let lockRequested = false;
  let heartbeat = null;
  let leaderSeenAt = 0;
  let electionTimer = null;
  let syncFallback = null;
  let staleCheck = null;
  let isPicking = false;

  const bc = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(bcName) : null;

  function setStatus(next) {
    if (status === next) return;
    status = next;
    onStatus?.(status);
  }

  function emitOpen() {
    openedOnce = true;
    clearTimeout(syncFallback);
    onOpen?.();
  }

  function receive(to, message) {
    if (to === channel) onMessage?.(message);
    if (to !== 'notice') return;
    const { id, title, body, tag, path, parts } = message;
    const page = new URL(path, streamUrl);
    notifyOnce(id, title, { body, tag }, {
      isSeen: !document.hidden && page.pathname === location.pathname && parts.includes(current?.()),
      onClick: () => {
        const hash = `#${encodeURIComponent(parts[0])}`;
        // The address of this page can have a query, and without it the browser would load the page again.
        if (page.pathname === location.pathname) location.hash = hash;
        else location.href = page.href + hash;
      },
    });
  }

  function handleHello(assets) {
    if (!assets) return;
    latestAssets = assets;
    if (initialAssets === null) {
      initialAssets = assets;
      return;
    }
    // Once the page offers the update, the reload is the user's: it would come while he reads, or while the server is away.
    if (assets === initialAssets || updateShown) return;
    if (!isDirty?.() && !isTyping() && !isPicking && !isPlaying()) {
      location.reload();
    } else {
      updateShown = true;
      onUpdate?.(true);
    }
  }

  function openSource() {
    if (es || unloading) return;
    const source = new EventSource(streamUrl);
    es = source;
    source.addEventListener('open', () => {
      if (es !== source || unloading) return;
      retryMs = FIRST_RETRY_MS;
      setStatus('live');
      bc?.postMessage({ type: 'open', from: tabId, assets: latestAssets });
      emitOpen();
    });
    source.addEventListener('hello', (e) => {
      if (es !== source || unloading) return;
      try {
        const { assets } = JSON.parse(e.data);
        bc?.postMessage({ type: 'hello', from: tabId, assets });
        handleHello(assets);
      } catch {}
    });
    source.addEventListener('links', () => {
      if (es !== source || unloading) return;
      bc?.postMessage({ type: 'links', from: tabId });
      onLinks?.();
    });
    source.addEventListener('update', (e) => {
      if (es !== source || unloading) return;
      try {
        const { channel: ch, message } = JSON.parse(e.data);
        bc?.postMessage({ type: 'update', from: tabId, channel: ch, message });
        receive(ch, message);
      } catch {}
    });
    source.addEventListener('error', () => {
      if (es !== source || unloading) return;
      const next = navigator.onLine ? 'reconnecting' : 'offline';
      setStatus(next);
      bc?.postMessage({ type: 'status', from: tabId, status: next });
      // A browser asks again after a lost connection, but not after an answer that is no stream, as a proxy gives.
      if (source.readyState !== EventSource.CLOSED) return;
      clearTimeout(retry);
      retry = setTimeout(reopenSource, retryMs);
      retryMs = Math.min(2 * retryMs, MAX_RETRY_MS);
    });
  }

  function reopenSource() {
    if (!isLeader || es?.readyState !== EventSource.CLOSED) return;
    clearTimeout(retry);
    es = null;
    openSource();
  }

  function stepDown() {
    clearTimeout(retry);
    if (es) {
      es.close();
      es = null;
    }
    clearInterval(heartbeat);
    heartbeat = null;
    isLeader = false;
  }

  function closeSource() {
    const wasLeader = isLeader;
    stepDown();
    if (wasLeader) bc?.postMessage({ type: 'bye', from: tabId });
    if (releaseLock) {
      const done = releaseLock;
      releaseLock = null;
      done();
    }
  }

  function startStaleCheck() {
    if (!bc || navigator.locks?.request || staleCheck) return;
    staleCheck = setInterval(() => {
      if (!unloading && !isLeader && Date.now() - leaderSeenAt > 6_000) startElection();
    }, 3_000);
  }

  function startElection() {
    if (unloading) return;
    // A stream can take many seconds to open. It calls onOpen again then, which gets what changed in between.
    syncFallback = setTimeout(() => { if (!openedOnce && !unloading) emitOpen(); }, 150);
    if (!bc) {
      isLeader = true;
      openSource();
      return;
    }
    if (navigator.locks?.request) {
      if (!lockRequested) {
        lockRequested = true;
        navigator.locks.request(STREAM_LOCK, () => new Promise((resolve) => {
          if (unloading) return resolve();
          releaseLock = resolve;
          isLeader = true;
          openSource();
        })).catch(() => {
          if (!unloading && !es) {
            isLeader = true;
            openSource();
          }
        }).finally(() => {
          lockRequested = false;
        });
      }
      bc.postMessage({ type: 'sync', from: tabId });
      return;
    }
    // Plain HTTP fallback without Web Locks: probe with jitter, then claim leadership if no leader responds.
    bc.postMessage({ type: 'sync', from: tabId });
    clearTimeout(electionTimer);
    const delay = 160 + Math.floor(Math.random() * 200);
    electionTimer = setTimeout(() => {
      if (unloading || isLeader) return;
      if (Date.now() - leaderSeenAt > delay - 10) {
        isLeader = true;
        openSource();
        heartbeat = setInterval(() => {
          if (isLeader) bc.postMessage({ type: 'ping', from: tabId, status, assets: latestAssets });
        }, 2_000);
      }
    }, delay);
  }

  if (bc) {
    bc.addEventListener('message', ({ data }) => {
      if (!data || data.from === tabId || unloading) return;
      if (data.type === 'wake') return reopenSource();
      if (data.type === 'sync') {
        if (isLeader) bc.postMessage({ type: 'sync-reply', from: tabId, status, assets: latestAssets });
        return;
      }
      // Deterministic tie-breaker for plain-HTTP split-brain: higher tabId yields to lower tabId without broadcasting bye.
      if (
        !navigator.locks?.request &&
        isLeader &&
        (data.type === 'ping' || data.type === 'sync-reply' || data.type === 'open') &&
        data.from < tabId
      ) {
        stepDown();
      }
      if (data.type === 'sync-reply' || data.type === 'ping') {
        leaderSeenAt = Date.now();
        if (data.assets) handleHello(data.assets);
        if (data.status && data.status !== 'connecting') setStatus(data.status);
        if (data.type === 'sync-reply' && !openedOnce) emitOpen();
        return;
      }
      if (data.type === 'open') {
        leaderSeenAt = Date.now();
        if (data.assets) handleHello(data.assets);
        setStatus('live');
        emitOpen();
        return;
      }
      if (data.type === 'hello') {
        leaderSeenAt = Date.now();
        handleHello(data.assets);
        return;
      }
      if (data.type === 'links') {
        leaderSeenAt = Date.now();
        onLinks?.();
        return;
      }
      if (data.type === 'update') {
        leaderSeenAt = Date.now();
        receive(data.channel, data.message);
        return;
      }
      if (data.type === 'status') {
        leaderSeenAt = Date.now();
        setStatus(data.status);
        return;
      }
      if (data.type === 'bye' && !navigator.locks?.request) {
        leaderSeenAt = 0;
        startElection();
      }
    });
  }

  // Fallback takeover if a plain-HTTP leader crashes without firing pagehide.
  startStaleCheck();

  for (const [type, isOpen] of [['click', true], ['change', false], ['cancel', false]]) {
    document.addEventListener(type, (e) => { if (e.target.matches?.('input[type=file]')) isPicking = isOpen; }, true);
  }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden || unloading) return;
    reopenSource();
    bc?.postMessage({ type: 'wake', from: tabId });
    onWake?.({ online: false });
  });
  addEventListener('pageshow', (e) => {
    if (e.persisted) {
      unloading = false;
      startStaleCheck();
      startElection();
      onWake?.({ online: false });
    }
  });
  addEventListener('online', () => {
    if (unloading) return;
    if (status === 'offline') setStatus('reconnecting');
    reopenSource();
    onWake?.({ online: true });
  });
  addEventListener('offline', () => {
    if (unloading) return;
    setStatus('offline');
    if (isLeader) bc?.postMessage({ type: 'status', from: tabId, status: 'offline' });
  });
  addEventListener('pagehide', () => {
    unloading = true;
    clearTimeout(electionTimer);
    clearTimeout(syncFallback);
    clearInterval(staleCheck);
    staleCheck = null;
    closeSource();
  });

  if (!navigator.onLine) onStatus?.('offline');
  startElection();

  return {
    status: () => status,
    close() {
      unloading = true;
      clearTimeout(electionTimer);
      clearTimeout(syncFallback);
      clearInterval(staleCheck);
      staleCheck = null;
      closeSource();
      bc?.close();
    },
  };
}
