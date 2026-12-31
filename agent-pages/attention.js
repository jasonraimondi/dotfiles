// The banner that says which agents of the tenant cannot go on without the user, and a notification for each one of any tenant.
import { render } from 'preact';
import { announce } from './pages.js';
import { AddressButton, GoButton, html, notifyOnce } from './ui.js';

const TICK_MS = 30_000;

const WAITS_ON = { permission: 'Blocked on permission', question: 'Waiting on an answer', auth: 'Blocked on sign-in' };
const headline = ({ kind }) => WAITS_ON[kind] ?? 'Blocked';
const nameOf = ({ terminal, agent }) => [terminal, agent].filter(Boolean).join(' ') || 'An agent';

const host = document.querySelector('#attention');
let alerts = [];
let known = new Set();
let told = new Set();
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

/** It leaves out the command, which can hold a secret, because the system keeps and shows notifications elsewhere. */
const notify = (alert) => notifyOnce(alert.id, headline(alert), {
  body: alert.tenantName ? `${nameOf(alert)} in ${alert.tenantName}` : nameOf(alert),
  tag: alert.id,
});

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
  const shown = next.filter((a) => a.isHere);
  const nothing = !shown.length && !alerts.length;
  alerts = shown;
  if (!nothing) holdPlace(draw);
  drawn = true;
  const news = shown.filter((a) => !known.has(a.id));
  known = new Set(shown.map((a) => a.id));
  if (news.length) announce(news.map((a) => `${headline(a)}: ${nameOf(a)}`).join('. '));
  // A notification cannot get the name of the repository later, as the banner does.
  const ready = next.filter((a) => !a.isLocating);
  ready.filter((a) => !told.has(a.id)).forEach(notify);
  told = new Set(ready.map((a) => a.id));
}

// What sticks to the top of the page has to stop below the banner.
new ResizeObserver(() => {
  const height = getComputedStyle(host).position === 'sticky' ? host.offsetHeight : 0;
  document.documentElement.style.setProperty('--attention-h', `${height}px`);
}).observe(host);

setInterval(() => { if (!document.hidden && alerts.length) draw(); }, TICK_MS);
