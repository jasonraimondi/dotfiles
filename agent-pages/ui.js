// What the pages share to draw themselves with Preact.
import { h } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import htm from 'htm';
import { lostConnection } from './answer.mjs';
import { inline } from './message.mjs';
import { copyText } from './pages.js';
import { notificationState } from './settings.mjs';

export const html = htm.bind(h);

/** Respects prefers-reduced-motion for programmatic scrolling. */
export const scrollBehavior = () =>
  globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth';

/** Turns the nodes of message.mjs into elements. */
export const elements = (nodes) =>
  nodes.map((node) => {
    if (typeof node === 'string') return node;
    const { tag, children, ...attributes } = node;
    return h(tag, tag === 'a' ? { ...attributes, target: '_blank', rel: 'noreferrer' } : attributes, elements(children));
  });

/** Turns the marks an agent may write in a text (code, bold, a link) into elements. */
export const rich = (text) => elements(inline(text));

/** The `status` of an error is the one the server sent, or 0 when no answer came. */
export async function request(href, init) {
  const res = await fetch(href, init).catch((err) => {
    throw Object.assign(err, { status: 0 });
  });
  if (!res.ok) {
    const text = await res.text();
    let data;
    if (res.headers.get('content-type')?.includes('application/json')) {
      try { data = JSON.parse(text); } catch {}
    }
    throw Object.assign(new Error(data?.error ?? text), { status: res.status, ...(data && { data }) });
  }
  return res.json();
}

/** Does what a link from the server allows. The server leaves out a link that is not allowed now. */
export const follow = (link, body) =>
  request(link.href, {
    method: link.method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

export const beacon = (link, body) =>
  navigator.sendBeacon(link.href, new Blob([JSON.stringify(body)], { type: 'application/json' }));

const RETRY_MS = 3_000;
const RETRY_BACKOFF = [1_000, 2_000, 4_000, 5_000];

/**
 * Saves a Draft after a pause, one request at a time, so a submit can wait for the last one.
 * With `retry` it tries again by itself with backoff when the connection was lost. That is safe only where the server
 * refuses a save that would replace a newer one.
 * `link` and `body` are read when a save starts, `show` gets each line that says how the save went,
 * `confirmed` the body the server has taken, and `failed` the error of a save.
 */
export function autosave({ link, body, show, confirmed = () => {}, failed = () => {}, retry = false }) {
  let timer = null;
  let dirty = false;
  let saving = false;
  let lost = false;
  let retrying = false;
  let failedState = false;
  let attempts = 0;
  let queue = Promise.resolve();
  function save() {
    clearTimeout(timer);
    retrying = false;
    queue = queue.then(async () => {
      if (!dirty) return;
      dirty = false;
      saving = true;
      // A screen reader would read the line again at each try.
      if (!lost) show('Saving…');
      try {
        const sent = body();
        await follow(link(), sent);
        confirmed(sent);
        saving = false;
        lost = false;
        failedState = false;
        attempts = 0;
        show('Saved');
      } catch (err) {
        // A draft that was cancelled on the way stays so.
        dirty ||= saving;
        saving = false;
        if (!dirty) return;
        failedState = true;
        lost = retry && lostConnection(err);
        if (lost) {
          clearTimeout(timer);
          retrying = true;
          timer = setTimeout(save, RETRY_BACKOFF[Math.min(attempts++, RETRY_BACKOFF.length - 1)]);
        }
        show('Not saved: ' + err.message);
        failed(err);
      }
    });
    return queue;
  }
  return {
    save,
    pending: () => dirty,
    /** Whether the server may lack the input. Unlike `pending`, it stays true while a save is on its way. */
    unsaved: () => dirty || saving,
    /** Whether the last save failed and has not yet succeeded or been cancelled. */
    failing: () => failedState,
    changed(delay) {
      dirty = true;
      retrying = false;
      attempts = 0;
      clearTimeout(timer);
      timer = setTimeout(save, delay);
    },
    pause() {
      lost = false;
      attempts = 0;
      if (retrying) {
        retrying = false;
        clearTimeout(timer);
      }
    },
    cancel() {
      dirty = false;
      saving = false;
      lost = false;
      retrying = false;
      failedState = false;
      attempts = 0;
      clearTimeout(timer);
    },
    beacon() {
      if (dirty) beacon(link(), body());
    },
  };
}

/** Copies `text`, or `types` / lazy `getTypes`, the same content for each type a paste may ask for. */
export function CopyButton({ label, text, types, getTypes, name }) {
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
    <button type="button" aria-label=${name} onClick=${copy}>${result ?? label}</button>
    <span class="sr-only" role="status" aria-live="polite">${result ?? ''}</span>
  `;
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

/** Shows a browser notification when the user has turned them on, and focuses the page on click. */
export function sendNotification(title, options, onClick) {
  if (notificationState() !== 'on') return;
  try {
    const n = new Notification(title, options);
    n.onclick = () => { window.focus(); onClick?.(); n.close(); };
  } catch {
    // Mobile browsers can expose Notification while refusing direct construction.
  }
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
  function plan(next) {
    delay = next;
    clearTimeout(timer);
    if (delay !== undefined) timer = setTimeout(run, delay);
  }
  function run() {
    if (!document.hidden) ask().catch(() => plan(RETRY_MS));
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

function Figure({ context }) {
  const { caption, picture } = context;
  if (picture) {
    // An image that gets a new address keeps the proportions of the old picture until the new one loads, so the key
    // gives it a new element.
    return html`
      <figure class="picture">
        <figcaption>${caption}</figcaption>
        <a href=${picture.href} target="_blank" rel="noreferrer">
          <img key=${picture.href} src=${picture.href} alt=${caption} width=${picture.width} height=${picture.height} />
        </a>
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

/** The code and pictures that go with a text. A server from before pictures sends none for most texts. */
export const Figures = ({ contexts }) =>
  contexts?.length ? html`<div class="figures">${contexts.map((c) => html`<${Figure} context=${c} />`)}</div>` : null;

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

/** Uploads a file through an attach link returned by the server. */
export const uploadAttachment = (link, query, file) =>
  request(`${link.href}?${query}`, {
    method: link.method,
    headers: { 'content-type': file.type || 'application/octet-stream' },
    body: file,
  });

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

/** Shows connection status when offline/reconnecting and an update prompt when assets changed while dirty. */
export function ConnectionBanner({ status, updateAvailable }) {
  const conn = status === 'offline'
    ? 'Offline. Changes stay in this tab until reconnected.'
    : status === 'reconnecting'
      ? 'Reconnecting to server…'
      : null;
  return html`
    <div class="app-banners">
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

/**
 * Shares one SSE connection per browser origin/token via BroadcastChannel + Web Locks (with a heartbeat fallback
 * over plain HTTP), tracks asset version for clean auto-reload vs sticky update banner, exposes live/reconnecting/offline
 * status, and triggers wake refreshes on visibilitychange, pageshow (bfcache), and online.
 */
export function connectEvents({ channel, onOpen, onLinks, onMessage, onStatus, onUpdate, onWake, isDirty }) {
  const root = new URL('stream', import.meta.url);
  root.pathname = root.pathname.replace(/\/t\/[^/]+\//, '/');
  const streamUrl = root.href;
  const bcName = `agent-pages-sse:${root.pathname}`;
  const lockName = `agent-pages-sse-lock:${root.pathname}`;
  const tabId = Math.random().toString(36).slice(2);

  let status = navigator.onLine ? 'connecting' : 'offline';
  let initialAssets = null;
  let latestAssets = null;
  let updateShown = false;
  let openedOnce = false;
  let isLeader = false;
  let unloading = false;
  let es = null;
  let releaseLock = null;
  let lockRequested = false;
  let heartbeat = null;
  let leaderSeenAt = 0;
  let electionTimer = null;
  let syncFallback = null;
  let staleCheck = null;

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

  function handleHello(assets) {
    if (!assets) return;
    latestAssets = assets;
    if (initialAssets === null) {
      initialAssets = assets;
      return;
    }
    if (assets !== initialAssets) {
      if (!isDirty?.()) {
        location.reload();
      } else if (!updateShown) {
        updateShown = true;
        onUpdate?.(true);
      }
    }
  }

  function openSource() {
    if (es || unloading) return;
    clearTimeout(syncFallback);
    const source = new EventSource(streamUrl);
    es = source;
    source.addEventListener('open', () => {
      if (es !== source || unloading) return;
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
        if (ch === channel) onMessage?.(message);
      } catch {}
    });
    source.addEventListener('error', () => {
      if (es !== source || unloading) return;
      const next = navigator.onLine ? 'reconnecting' : 'offline';
      setStatus(next);
      bc?.postMessage({ type: 'status', from: tabId, status: next });
    });
  }

  function stepDown() {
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
    if (!bc) {
      isLeader = true;
      openSource();
      return;
    }
    if (navigator.locks?.request) {
      if (!lockRequested) {
        lockRequested = true;
        navigator.locks.request(lockName, () => new Promise((resolve) => {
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
      syncFallback = setTimeout(() => { if (!isLeader && !openedOnce && !unloading) emitOpen(); }, 150);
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
        if (data.channel === channel) onMessage?.(data.message);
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

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && !unloading) onWake?.({ online: false });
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
    if (isLeader && es?.readyState === EventSource.CLOSED) {
      es = null;
      openSource();
    }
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
