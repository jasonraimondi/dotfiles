// What the pages share: the header of the sidebar, which names the tenant and lists whatever pages the server has,
// the circles that move between tenants, and the drawer.
import { h, render } from 'preact';
import htm from 'htm';

const html = htm.bind(h);

const style = document.createElement('style');
style.textContent = `
  /* Each page's own styles hold the height, so that nothing moves when this script fills the header. */
  #page-header { display: grid; grid-template-columns: auto minmax(6rem, 1fr); align-items: center; reading-flow: grid-rows; }
  /* Over a drawer the circles alone name the tenant. */
  #tenant { display: none; margin: 0; padding-inline-start: 0.75rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--fs); font-weight: 600; }
  #header-icons { order: 1; display: flex; justify-content: end; }
  #header-icons > * { display: grid; place-items: center; width: var(--tap, 1.75rem); min-width: 0; height: var(--tap, 1.75rem); min-height: 0; padding: 0; color: var(--muted); background: none; border: 0; border-radius: var(--radius); }
  #header-icons :focus-visible { outline-offset: -1px; }
  #header-icons svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.4; stroke-linecap: round; stroke-linejoin: round; }
  #pages { align-self: stretch; display: flex; min-width: 0; overflow-x: auto; scrollbar-width: none; }
  #pages a { position: relative; flex: none; display: flex; align-items: center; justify-content: center; gap: 0.35rem; padding: 0 0.5rem; font-size: var(--small); font-weight: 500; color: var(--muted); text-decoration: none; white-space: nowrap; }
  #pages a:focus-visible { outline-offset: -1px; }
  #pages a[aria-current] { font-weight: 600; color: var(--text); }
  #pages a[aria-current]::after { content: ''; position: absolute; inset-inline: 0; inset-block-end: 0; border-block-end: 2px solid var(--text); }
  /* The top of the window is kept free for these, so focus on one that stands there does not move the page. */
  #page-header :is(a, button), #drawer-toggle { scroll-margin-block-start: calc(-1px - var(--bar)); }
  #pages .n { padding: 0 0.4rem; border-radius: 999px; font-size: var(--fs-pill, 11px); font-weight: 600; line-height: 1.6; color: var(--editor); background: var(--accent); }
  /* Each page's own styles hold the box of the tenants, so that its space is there before this script runs. */
  #tenants[hidden] { display: none; }
  #tenants a { position: relative; flex: none; display: grid; place-items: center; min-width: 2.75rem; height: 2.75rem; padding: 4px 0 0; color: var(--editor); background: none; text-decoration: none; anchor-name: --tenant; anchor-scope: --tenant; }
  #tenants a:first-child { box-shadow: 1px 0 var(--line); }
  #tenants a:focus-visible { outline: 0; }
  #tenants a:focus-visible .circle { outline: 2px solid var(--accent); outline-offset: 2px; }
  #tenants a[aria-current]::before { content: ''; position: absolute; inset-inline: 0.75rem; inset-block-end: 0; border-block-end: 3px solid var(--text); border-radius: 3px 3px 0 0; }
  #tenants .circle { display: grid; place-items: center; width: 2rem; height: 2rem; border-radius: 50%; font-size: 12px; font-weight: 600; line-height: 1; background: light-dark(oklch(0.46 var(--chroma-hue, 0 0)), oklch(0.8 var(--chroma-hue, 0 0))); }
  #tenants .n { position: absolute; inset-block-start: 0; inset-inline-end: 1px; padding: 0 0.3rem; border-radius: 999px; font-size: 11px; font-weight: 600; line-height: 1.4; background: var(--accent); box-shadow: 0 0 0 2px var(--chrome); }
  /* Fixed, because the column clips what leaves it. */
  #tenants .name { display: none; position: fixed; position-anchor: --tenant; position-area: block-end; z-index: 3; margin: 0.25rem; padding: 0.2rem 0.5rem; max-width: 16rem; overflow-wrap: anywhere; font-size: var(--small); font-weight: 500; color: var(--editor); background: var(--text); border-radius: 4px; pointer-events: none; }
  #tenants a:focus-visible .name { display: block; }
  /* Where a page puts its list beside the content, the header names the tenant and the circles are a column. */
  @media (width >= 48rem) and (height >= 28rem), (width >= 48rem) and (pointer: fine) {
    #page-header { grid-template: minmax(0, 1fr) minmax(0, 1fr) / minmax(0, 1fr) auto; }
    #tenant { display: block; }
    #header-icons { order: 0; padding-inline-end: 0.375rem; }
    #pages { grid-column: 1 / -1; }
    #pages a { flex: 1 1 0; min-width: max-content; max-width: 50%; }
    #tenants a:first-child { box-shadow: 0 1px var(--line); }
    #tenants a[aria-current]::before { inset-inline: 0 auto; inset-block: 0.6rem; border-block-end: 0; border-inline-start: 4px solid var(--text); border-radius: 0 4px 4px 0; }
    #tenants .name { position-area: inline-end; }
  }
  @media (hover: hover) {
    #pages a:hover { color: var(--text); }
    #header-icons > :hover { color: var(--text); background: var(--hover); }
    #tenants a:hover .name { display: block; }
  }
`;
document.head.append(style);

/** A tenant as a circle, which opens the first page of the tenant. The first entry is all of them. */
function tenantCircle({ name, href, waiting, current }, index) {
  // The key ends in a hash of the tenant's folder, so its colour stays, and two names with the same letters differ.
  const key = href.match(/\/t\/([^/]+)\//)?.[1];
  const hue = key && (parseInt(key.slice(-6), 16) % 360 || 0);
  return html`<a key=${key ?? ''} href=${href} aria-current=${current ? 'true' : null}
    aria-label=${waiting ? `${name}, ${waiting} waiting on you` : name}>
    <span class="circle" style=${key && { '--chroma-hue': `0.12 ${hue}` }}>${index ? [...name].slice(0, 2).join('').toUpperCase() : 'All'}</span>
    ${waiting > 0 && html`<span class="n">${waiting}</span>`}
    <span class="name">${name}</span>
  </a>`;
}

function showTenants(tenants) {
  const nav = document.querySelector('#tenants');
  const first = !nav.hasChildNodes();
  nav.hidden = tenants.length < 2;
  render(tenants.map(tenantCircle), nav);
  const current = nav.querySelector('[aria-current]');
  if (first) nav.scrollTo(current.offsetLeft - nav.clientWidth / 2, current.offsetTop - nav.clientHeight / 2);
}

const EXTERNAL = {
  repository: { name: 'Repository', icon: 'M4.5 1.8h8v12.4h-8A1.5 1.5 0 0 1 3 12.7V3.3a1.5 1.5 0 0 1 1.5-1.5ZM3 12.7a1.5 1.5 0 0 1 1.5-1.5h8M6 4.6h3.5' },
  pulls: { name: 'Pull requests', icon: 'M4 5v6M12 11V6a2 2 0 0 0-2-2H7.5M9.3 2.2 7.5 4l1.8 1.8M2.5 3.5a1.5 1.5 0 1 0 3 0 1.5 1.5 0 1 0-3 0ZM2.5 12.5a1.5 1.5 0 1 0 3 0 1.5 1.5 0 1 0-3 0ZM10.5 12.5a1.5 1.5 0 1 0 3 0 1.5 1.5 0 1 0-3 0Z' },
};

const Icon = ({ d }) => html`<svg viewBox="0 0 16 16" aria-hidden="true"><path d=${d} /></svg>`;

/** The links that leave the pages, for what the server found of the tenant's repository. */
const externalLinks = (links) =>
  Object.entries(EXTERNAL).filter(([rel]) => links[rel]).map(([rel, { name, icon }]) => {
    const label = `${name}, opens a new tab`;
    return html`<a key=${rel} href=${links[rel].href} target="_blank" rel="noreferrer" aria-label=${label} title=${label}><${Icon} d=${icon} /></a>`;
  });

const SUN = 'M5 8a3 3 0 1 0 6 0 3 3 0 1 0-6 0ZM8 1v1.5M8 13.5V15M1 8h1.5M13.5 8H15M3 3l1.1 1.1M11.9 11.9 13 13M13 3l-1.1 1.1M4.1 11.9 3 13';
const MOON = 'M13.5 9.8A6 6 0 0 1 6.2 2.5a6 6 0 1 0 7.3 7.3Z';
const systemDark = matchMedia('(prefers-color-scheme: dark)');
// Each page reads the choice before its first paint.
const isDark = () => (localStorage.getItem('scheme') ?? (systemDark.matches ? 'dark' : 'light')) === 'dark';

function switchScheme() {
  const dark = !isDark();
  // Choosing what the system already uses goes back to following it.
  if (dark === systemDark.matches) localStorage.removeItem('scheme');
  else localStorage.setItem('scheme', dark ? 'dark' : 'light');
  document.documentElement.style.colorScheme = localStorage.getItem('scheme') ?? '';
  drawHeader();
}

function ThemeButton() {
  const label = isDark() ? 'Switch to light mode' : 'Switch to dark mode';
  return html`<button id="dark" type="button" aria-label=${label} title=${label} onClick=${switchScheme}><${Icon} d=${isDark() ? SUN : MOON} /></button>`;
}

const pageTab = ({ name, href, waiting }, current) => html`
  <a key=${href} href=${href} aria-current=${current ? 'true' : null}>
    ${name} ${waiting ? html`<span class="n" title=${`${waiting} waiting on you`}>${waiting}</span>` : null}
  </a>
`;

// What the header shows: the tenant and the pages that the server listed last.
let shown = { tenant: { name: '' }, pages: [] };

/** Draws the header of the sidebar, on every page the same. */
export function drawHeader() {
  const { tenant, pages, current } = shown;
  render(html`
    <p id="tenant" title=${tenant.name}>${tenant.name}</p>
    <div id="header-icons">${externalLinks(tenant.links ?? {})}<${ThemeButton} key="theme" /></div>
    <div id="pages">${pages.map((p) => pageTab(p, p === current))}</div>
  `, document.querySelector('#page-header'));
}

systemDark.addEventListener('change', drawHeader);

export async function refreshPages() {
  const [pages, tenants] = await Promise.all(['api/pages', 'api/tenants'].map(async (path) => {
    const res = await fetch(new URL(path, import.meta.url));
    return res.ok ? res.json() : null;
  }));
  if (!pages || !tenants) return;
  // The grill page is at the root, so the longest match is the page we are on.
  const current = pages
    .filter((p) => location.pathname.startsWith(p.href))
    .sort((a, b) => b.href.length - a.href.length)[0];
  showTenants(tenants);
  shown = { tenant: tenants.find((t) => t.current), pages, current };
  drawHeader();
}

/**
 * Opens and closes the list that a narrow screen keeps under the page bar. The open state is
 * `data-open` on the parent that the toggle and the panel share. The page's own styles decide
 * whether it shows: a wide screen ignores it.
 */
export function drawer(toggle, panel) {
  const host = toggle.parentElement;
  const isOpen = () => host.hasAttribute('data-open');
  const set = (open) => {
    host.toggleAttribute('data-open', open);
    toggle.setAttribute('aria-expanded', String(open));
  };
  toggle.addEventListener('click', () => set(!isOpen()));
  panel.addEventListener('click', (e) => {
    if (!isOpen() || !e.target.closest('a')) return;
    set(false);
    toggle.focus();
  });
  document.addEventListener('click', (e) => {
    // The path, not contains(): a row that its own click re-rendered has already left the panel.
    const path = e.composedPath();
    if (!path.includes(panel) && !path.includes(toggle)) set(false);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !isOpen()) return;
    set(false);
    toggle.focus();
  });
  // Focus that tabs out of the list would otherwise land on the page behind it.
  host.addEventListener('focusout', (e) => {
    if (isOpen() && e.relatedTarget && !host.contains(e.relatedTarget)) set(false);
  });
  addEventListener('hashchange', () => set(false));
}

/**
 * Puts text on the clipboard. `navigator.clipboard` exists only on a secure origin, and another
 * device reaches these pages over plain HTTP, so there the copy goes through a selection instead.
 * So does a copy with `types`, on every origin: its `copy` event takes each type as it is.
 */
export async function copyText(text, types) {
  if (navigator.clipboard && !types) return navigator.clipboard.writeText(text);
  const focused = document.activeElement;
  const area = document.createElement('textarea');
  area.value = text;
  // Read-only keeps a phone's keyboard closed, and a fixed box keeps the page from scrolling to it.
  area.readOnly = true;
  area.style.cssText = 'position: fixed; inset-block-start: 0; opacity: 0;';
  if (types) {
    area.addEventListener('copy', (e) => {
      e.preventDefault();
      for (const [type, data] of Object.entries(types)) e.clipboardData.setData(type, data);
    });
  }
  document.body.append(area);
  area.select();
  area.setSelectionRange(0, text.length);
  const copied = document.execCommand('copy');
  area.remove();
  focused?.focus();
  if (!copied) throw new Error('the browser did not allow the copy');
}
