// The banner that says which agents cannot go on without the user, and the notification for each of them.
import { render } from 'preact';
import { announce } from './pages.js';
import { notificationState } from './settings.mjs';
import { AddressButton, GoButton, html, sendNotification } from './ui.js';

const TICK_MS = 30_000;
const NOTIFIED = 'notified-block:';
const NOTIFIED_MS = 7 * 24 * 60 * 60_000;
/** By then every tab sees what another one wrote to `localStorage`, which can take a moment. */
const STORED_MS = 5_000;

const WAITS_ON = { permission: 'Blocked on permission', question: 'Waiting on an answer', auth: 'Blocked on sign-in' };
const headline = ({ kind }) => WAITS_ON[kind] ?? 'Blocked';
const nameOf = ({ terminal, agent }) => [terminal, agent].filter(Boolean).join(' ') || 'An agent';

const host = document.querySelector('#attention');
let alerts = [];
let announced = new Set();
let asked = 0;
let drawn = false;

function waited(since) {
  const minutes = Math.floor((Date.now() - since) / 60_000);
  if (minutes < 1) return 'waiting <1m';
  return minutes < 60 ? `waiting ${minutes}m` : `waiting ${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

const Row = ({ alert }) => html`
  <li data-kind=${alert.kind}>
    <strong>${headline(alert)}</strong>
    <span class="who">
      ${alert.terminal && html`<b>${alert.terminal}</b><${AddressButton} address=${alert.address} />`} ${alert.agent} ${alert.tenantName && html`<span class="where">
        in ${alert.tenantHref ? html`<a href=${alert.tenantHref}>${alert.tenantName}</a>` : alert.tenantName}
      </span>`}
    </span>
    <span class="waited">${waited(alert.since)}</span>
    ${alert.summary && html`<code>${alert.summary}</code>`}
    <${GoButton} link=${alert.links.focus} label=${nameOf(alert)} body=${{ id: alert.id }} />
  </li>
`;

function draw() {
  host.hidden = alerts.length === 0;
  render(html`<ul role="list">${alerts.map((a) => html`<${Row} key=${a.id} alert=${a} />`)}</ul>`, host);
}

/**
 * Keeps the field the user types in, or else the text he reads, where it is while `change` alters the page above it.
 * A browser with scroll anchoring does the same, but not for a page at its very top. There the first draw may push the
 * page down, because the user has not begun to read and the banner would cover the title.
 */
function holdPlace(change) {
  const field = document.activeElement?.closest('textarea, input');
  const seen = field ?? (scrollY > 0 || drawn ? document.elementFromPoint(innerWidth / 2, innerHeight / 2) : null);
  const top = seen?.getBoundingClientRect().top;
  const anchored = scrollY > 0 && CSS.supports('overflow-anchor', 'auto');
  change();
  if (seen?.isConnected && !anchored) scrollBy({ top: seen.getBoundingClientRect().top - top, behavior: 'instant' });
}

/** Each tab of the browser learns of the alert, and the first one to get here tells the user. */
function notifyOnce(alert) {
  if (notificationState() !== 'on') return;
  navigator.locks.request(`agent-pages-notify:${alert.id}`, { ifAvailable: true }, (lock) => {
    if (!lock) return;
    if (localStorage.getItem(NOTIFIED + alert.id)) return;
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(NOTIFIED) && localStorage.getItem(key) < Date.now() - NOTIFIED_MS) localStorage.removeItem(key);
    }
    localStorage.setItem(NOTIFIED + alert.id, Date.now());
    // It leaves out the command, which can hold a secret, because the system keeps and shows notifications elsewhere.
    sendNotification(headline(alert), {
      body: alert.tenantName ? `${nameOf(alert)} in ${alert.tenantName}` : nameOf(alert),
      tag: alert.id,
    });
    return new Promise((done) => { setTimeout(done, STORED_MS); });
  });
}

export async function refreshAttention() {
  const mine = ++asked;
  let next;
  try {
    const res = await fetch(new URL('api/attention', import.meta.url));
    if (!res.ok) return;
    next = await res.json();
  } catch {
    return;
  }
  if (mine !== asked) return;
  const nothing = !next.length && !alerts.length;
  alerts = next;
  if (!nothing) holdPlace(draw);
  drawn = true;
  if (nothing) return;
  const fresh = alerts.filter((a) => !announced.has(a.id));
  announced = new Set(alerts.map((a) => a.id));
  if (fresh.length) announce(fresh.map((a) => `${headline(a)}: ${nameOf(a)}`).join('. '));
  fresh.forEach(notifyOnce);
}

// What sticks to the top of the page has to stop below the banner.
new ResizeObserver(() => {
  const height = getComputedStyle(host).position === 'sticky' ? host.offsetHeight : 0;
  document.documentElement.style.setProperty('--attention-h', `${height}px`);
}).observe(host);

setInterval(() => { if (!document.hidden && alerts.length) draw(); }, TICK_MS);
