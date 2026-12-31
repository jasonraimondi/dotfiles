import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { OpenItem, Page } from './server.mts';
import { compareTenantOrder, readTenantOrder } from './tenant-order.mts';
import { tenantKey, tenantName } from './tenant.mts';

const COOKIE_SECONDS = 90 * 24 * 60 * 60;

/** A browser sends a cookie to every port of a host, so the port keeps two servers of these pages apart. */
const cookieName = (req: IncomingMessage) => `agent-pages-start-${req.socket.localPort}`;

/** Made from the token, so a new token ends every old cookie, and the cookie does not give the token away. */
const cookieValue = (token: string) => createHmac('sha256', token).update('agent-pages start page').digest('hex');

/** Lets a browser that opened a page with the token in its path open the start page later. */
export function rememberDevice(req: IncomingMessage, res: ServerResponse, token: string): void {
  // `Sec-Fetch-Dest` would say it better, but browsers leave it out over plain HTTP on a LAN.
  if (req.method !== 'GET' || !req.headers.accept?.includes('text/html')) return;
  // Any client can forge this header, but only for the cookie in its own response.
  const tls = req.headers['x-forwarded-proto'] === 'https';
  res.setHeader('set-cookie', [
    `${cookieName(req)}=${cookieValue(token)}`,
    'Path=/',
    `Max-Age=${COOKIE_SECONDS}`,
    'HttpOnly',
    'SameSite=Strict',
    ...(tls ? ['Secure'] : []),
  ].join('; '));
}

export function isKnownDevice(req: IncomingMessage, token: string): boolean {
  const expected = Buffer.from(cookieValue(token));
  const name = `${cookieName(req)}=`;
  // Another service on the host can set a cookie of this name too, so any one that matches is enough.
  return (req.headers.cookie ?? '').split(/; */).some((pair) => {
    if (!pair.startsWith(name)) return false;
    const given = Buffer.from(pair.slice(name.length));
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escape = (text: string) => text.replace(/[&<>"']/g, (c) => ESCAPES[c]);

const waitingFirst = (a: { waiting: number }, b: { waiting: number }) =>
  Number(b.waiting > 0) - Number(a.waiting > 0);

/** The ids of the agents that are blocked in the tenant with this key, or anywhere. */
type BlockedIn = (key: string | null) => string[];

function groups(items: OpenItem[], blockedIn: BlockedIn) {
  const order = readTenantOrder();
  return [...Map.groupBy(items, (item) => item.tenant)]
    .map(([tenant, owned]) => ({
      key: tenantKey(tenant),
      blocked: blockedIn(tenantKey(tenant)),
      name: tenant === undefined ? 'No tenant' : tenantName(tenant),
      waiting: owned.reduce((sum, item) => sum + item.waiting, 0),
      items: owned.toSorted(waitingFirst),
    }))
    .sort((a, b) => waitingFirst(a, b) || compareTenantOrder(a.key, b.key, order) || a.name.localeCompare(b.name));
}

const row = ({ kind, title, href, waiting }: OpenItem) => `
      <li><a href="${escape(href)}">
        <span class="title">${escape(title)}</span>
        <span class="kind">${kind}</span>
        ${waiting ? `<span class="waiting">${waiting} waiting on you</span>` : ''}
      </a></li>`;

/** Only a count: what an agent asks for stays behind the token. */
const blockedBadge = (count: number, href: string) =>
  count ? ` <a class="blocked" href="${escape(href)}">${count} blocked</a>` : '';

const section = ({ name, items, blocked }: ReturnType<typeof groups>[number], index: number) => `
  <section aria-labelledby="tenant-${index}">
    <div class="heading"><h2 id="tenant-${index}">${escape(name)}</h2>${blockedBadge(blocked.length, items[0].href)}</div>
    <ul role="list">${items.map(row).join('')}
    </ul>
  </section>`;

const STYLE = `
  :root {
    color-scheme: light dark;
    --text: light-dark(#242529, #dce0e5);
    --muted: light-dark(#58585a, #b8becb);
    --editor: light-dark(#fafafa, #282c33);
    --line: light-dark(#c9c9ca, #464b57);
    --line-soft: light-dark(#dfdfe0, #363c46);
    --hover: light-dark(#dfdfe0, #363c46);
    --accent: light-dark(#3c57c6, #74ade8);
    --error: light-dark(#b8412f, #de8388);
    --sans: "Zed Sans", "Zed Plex Sans", "IBM Plex Sans", system-ui, sans-serif;
    --fs: 14px;
    --small: 12px;
    --fs-pill: 11px;
    --fs-title: 20px;
    --gutter: 1rem;
    --row: 2.25rem;
    -webkit-text-size-adjust: 100%;
    text-size-adjust: 100%;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding-inline: env(safe-area-inset-left) env(safe-area-inset-right);
    font: var(--fs)/1.5 var(--sans);
    color: var(--text);
    background: var(--editor);
    overflow-wrap: anywhere;
  }
  :focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  h1, h2, p, ul { margin: 0; }
  main { max-width: 42rem; margin-inline: auto; padding: 1.25rem var(--gutter) calc(2rem + env(safe-area-inset-bottom)); }
  h1 { font-size: var(--fs-title); font-weight: 600; line-height: 1.3; }
  h2 { font-size: var(--fs); font-weight: 600; }
  section { margin-block-start: 1.25rem; }
  ul { margin-block-start: 0.35rem; padding: 0; list-style: none; border: 1px solid var(--line); border-radius: 6px; overflow: hidden; }
  li + li { border-block-start: 1px solid var(--line-soft); }
  a { display: flex; align-items: center; gap: 0.75rem; min-height: var(--row); padding: 0.4rem 0.75rem; color: inherit; text-decoration: none; }
  li:first-child a { border-radius: 5px 5px 0 0; }
  li:last-child a { border-end-start-radius: 5px; border-end-end-radius: 5px; }
  .title { flex: 1; min-width: 0; font-weight: 500; }
  .kind { flex: none; font-size: var(--small); color: var(--muted); }
  .waiting { flex: none; padding: 0 0.45rem; border-radius: 999px; font-size: var(--fs-pill); font-weight: 600; font-variant-numeric: tabular-nums; line-height: 1.6; color: var(--editor); background: var(--accent); white-space: nowrap; }
  .heading { display: flex; flex-wrap: wrap; align-items: center; gap: 0.25rem 0.6rem; }
  .blocked { min-height: 0; padding: 0 0.5rem; border-radius: 999px; font-size: var(--fs-pill); font-weight: 600; font-variant-numeric: tabular-nums; line-height: 1.8; color: var(--editor); background: var(--error); white-space: nowrap; }
  a.blocked:focus-visible { outline-offset: 2px; }
  .empty { margin-block-start: 0.5rem; color: var(--muted); }
  @media (hover: hover) {
    li a:hover { background: var(--hover); }
    a.blocked:hover { text-decoration: underline; }
  }
  @media (pointer: coarse) {
    * { touch-action: manipulation; }
    :root { --fs: 16px; --small: 14px; --fs-pill: 13px; --fs-title: 23px; --row: 2.75rem; }
    a.blocked { min-height: 2.75rem; padding-inline: 0.9rem; }
  }
  @media (forced-colors: active) {
    .waiting, .blocked { border: 1px solid; }
  }
`;

const SCHEME = `document.documentElement.style.colorScheme = localStorage.getItem('scheme') ?? '';`;

/** Brings the list up to date when the user comes back to it, and keeps the focus on the link it was on. */
const REFRESH = `
  async function refresh() {
    const res = await fetch('/').catch(() => null);
    if (res?.status === 404) return location.reload();
    if (!res?.ok) return;
    const fresh = new DOMParser().parseFromString(await res.text(), 'text/html').querySelector('main');
    const shown = document.querySelector('main');
    if (fresh.innerHTML === shown.innerHTML) return;
    const focused = document.activeElement;
    shown.replaceWith(fresh);
    [...fresh.querySelectorAll('a')].find((a) =>
      a.className === focused?.className && a.getAttribute('href') === focused.getAttribute('href'))?.focus();
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
  addEventListener('focus', refresh);
  addEventListener('pageshow', (e) => { if (e.persisted) refresh(); });
`;

const sourceHash = (source: string) => `'sha256-${createHash('sha256').update(source).digest('base64')}'`;

/** The links hold the token, so the page must not reach a cache, a frame or another origin. */
const HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'cross-origin-resource-policy': 'same-origin',
  'content-security-policy': [
    "default-src 'none'",
    `script-src ${sourceHash(SCHEME)} ${sourceHash(REFRESH)}`,
    `style-src ${sourceHash(STYLE)}`,
    "connect-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; '),
};

/**
 * Sends a browser on to `/` from a page of this server. After a click on another website, a redirect would still count as
 * a request of that website, and the browser would leave out the cookie, which is `SameSite=Strict`.
 */
export function sendToStartPage(res: ServerResponse): void {
  res.writeHead(200, HEADERS);
  res.end('<!doctype html><html lang="en"><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=/"><title>Open briefs and grills</title><a href="/">Open briefs and grills</a></html>');
}

/** The page at `/`: a link to each open brief and grill of every tenant, and nothing to answer. */
export function sendStartPage(res: ServerResponse, pages: Page[], root: string, blockedIn: BlockedIn): void {
  const tenants = groups(pages.flatMap((page) => page.openItems(root)), blockedIn);
  const listed = new Set(tenants.flatMap(({ blocked }) => blocked));
  const elsewhere = blockedIn(null).filter((id) => !listed.has(id)).length;
  res.writeHead(200, HEADERS);
  res.end(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>Open briefs and grills</title>
<script>${SCHEME}</script>
<style>${STYLE}</style>
</head>
<body>
<main>
  <div class="heading"><h1>Open briefs and grills</h1>${elsewhere ? ` <span class="blocked">${elsewhere} blocked outside this list</span>` : ''}</div>${tenants.map(section).join('') || `
  <p class="empty">Nothing is open. A brief or grill shows here when an agent pushes one.</p>`}
</main>
<script>${REFRESH}</script>
</body>
</html>
`);
}
