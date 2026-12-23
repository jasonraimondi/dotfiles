// What the pages share to draw themselves with Preact.
import { h } from 'preact';
import { useState } from 'preact/hooks';
import htm from 'htm';
import { copyText } from './pages.js';

export const html = htm.bind(h);

/** Turns the marks an agent may write in a text (code, bold, a link) into elements. */
export function rich(text) {
  return text.split(/(`[^`]+`|\*\*[^*]+\*\*|\[[^\]\n]+\]\(https?:\/\/[^\s)]+\))/i).map((part, i) => {
    if (i % 2 === 0) return part;
    if (part.startsWith('`')) return html`<code>${part.slice(1, -1)}</code>`;
    if (part.startsWith('**')) return html`<strong>${part.slice(2, -2)}</strong>`;
    const end = part.indexOf('](');
    return html`<a href=${part.slice(end + 2, -1)} target="_blank" rel="noreferrer">${part.slice(1, end)}</a>`;
  });
}

export async function request(href, init) {
  const res = await fetch(href, init);
  if (!res.ok) throw new Error(await res.text());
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

/**
 * Saves a Draft after a pause, one request at a time, so a submit can wait for the last one.
 * `link` and `body` are read when a save starts, and `show` gets each line that says how the save went.
 */
export function autosave({ link, body, show }) {
  let timer = null;
  let dirty = false;
  let queue = Promise.resolve();
  function save() {
    clearTimeout(timer);
    queue = queue.then(async () => {
      if (!dirty) return;
      dirty = false;
      show('Saving…');
      try {
        await follow(link(), body());
        show('Saved');
      } catch (err) {
        dirty = true;
        show('Not saved: ' + err.message);
      }
    });
    return queue;
  }
  return {
    save,
    pending: () => dirty,
    changed(delay) {
      dirty = true;
      clearTimeout(timer);
      timer = setTimeout(save, delay);
    },
    cancel() {
      dirty = false;
      clearTimeout(timer);
    },
    beacon() {
      if (dirty) beacon(link(), body());
    },
  };
}

export function CopyButton({ label, text, name }) {
  const [result, setResult] = useState(null);
  async function copy() {
    try {
      await copyText(text);
      setResult('Copied');
    } catch (err) {
      setResult('Failed: ' + err.message);
    }
    setTimeout(() => setResult(null), 2000);
  }
  return html`<button type="button" aria-label=${name} onClick=${copy}>${result ?? label}</button>`;
}

export function ContextFigure({ context }) {
  return html`
    <figure>
      <figcaption>${context.caption}</figcaption>
      ${context.error
        ? html`<div class="error">${context.error}</div>`
        : html`<pre>${context.rows.map((row) =>
            html`<span class=${row.hit ? 'ln hit' : 'ln'} data-n=${row.n}>${row.text}</span>`)}</pre>`}
    </figure>
  `;
}
