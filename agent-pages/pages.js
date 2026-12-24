// What the pages share: the bar that moves between them, which shows whatever pages the server lists,
// the circles that move between tenants, the drawer and the dark-mode button.
import { h, render } from 'preact';
import htm from 'htm';

const html = htm.bind(h);

const style = document.createElement('style');
style.textContent = `
  #pages { display: flex; align-self: stretch; min-width: 0; margin-inline-start: -0.75rem; overflow-x: auto; scrollbar-width: none; }
  #pages a { flex: none; display: flex; align-items: center; gap: 0.35rem; padding: 0 0.75rem; font-size: var(--small); font-weight: 500; color: var(--muted); text-decoration: none; white-space: nowrap; border-block-end: 2px solid transparent; }
  #pages a:focus-visible { outline-offset: -1px; }
  #pages a[aria-current] { color: var(--text); background: none; border-color: var(--text); }
  #pages .external { flex: none; display: flex; }
  #pages .external a { font-weight: 400; }
  #pages .external a::after { content: '↗' / ''; }
  #pages .n { padding: 0 0.4rem; border-radius: 999px; font-size: var(--fs-pill, 11px); font-weight: 600; line-height: 1.6; color: var(--editor); background: var(--accent); }
  :has(> #pages) { container-type: inline-size; }
  /* The bar of the sidebar is too narrow for every link, so there they wrap. On a phone the links scroll sideways. */
  header:has(> #pages) { height: auto; min-height: var(--bar); }
  @container (width < 17rem) {
    #pages { flex-wrap: wrap; }
    #pages a { min-height: calc(var(--bar) - 1px); }
  }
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
  /* Where a page puts its list beside the content, the circles are a column. */
  @media (width >= 48rem) and (height >= 28rem), (width >= 48rem) and (pointer: fine) {
    #tenants a:first-child { box-shadow: 0 1px var(--line); }
    #tenants a[aria-current]::before { inset-inline: 0 auto; inset-block: 0.6rem; border-block-end: 0; border-inline-start: 4px solid var(--text); border-radius: 0 4px 4px 0; }
    #tenants .name { position-area: inline-end; }
  }
  @media (hover: hover) {
    #pages a:hover { background: var(--hover); }
    #pages a[aria-current]:hover { background: none; }
    #tenants a:hover .name { display: block; }
  }
  /* Forced colors paint a transparent border, which would mark every page as the current one. */
  @media (forced-colors: active) {
    #pages a:not([aria-current]) { border-color: Canvas; }
  }
  @media (pointer: coarse) {
    #pages { margin-inline-start: -0.5rem; }
    #pages a { padding-inline: 0.5rem; }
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

const EXTERNAL = { repository: 'Repository', pulls: 'Pull requests' };

/** The links that leave the pages, for what the server found of the tenant's repository. */
function externalLinks(links) {
  const group = document.createElement('span');
  group.className = 'external';
  group.append(...Object.entries(EXTERNAL).filter(([rel]) => links[rel]).map(([rel, label]) => {
    const a = document.createElement('a');
    a.href = links[rel].href;
    a.target = '_blank';
    a.rel = 'noreferrer';
    a.textContent = label;
    return a;
  }));
  return group;
}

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
  const links = tenants.find((t) => t.current)?.links;
  showTenants(tenants);
  document.querySelector('#pages').replaceChildren(...pages.map((p) => {
    const a = document.createElement('a');
    a.href = p.href;
    a.textContent = p.name;
    if (p === current) a.setAttribute('aria-current', 'true');
    if (p.waiting) {
      const n = document.createElement('span');
      n.className = 'n';
      n.textContent = p.waiting;
      n.title = `${p.waiting} waiting on you`;
      a.append(n);
    }
    return a;
  }), ...(links ? [externalLinks(links)] : []));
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
 * Makes the button switch between light and dark, and keeps its `.sun` or `.moon` icon and its
 * label in step. The choice lives under the `scheme` key, which each page reads before first paint.
 */
export function darkToggle(button) {
  const systemDark = matchMedia('(prefers-color-scheme: dark)');
  const isDark = () => (localStorage.getItem('scheme') ?? (systemDark.matches ? 'dark' : 'light')) === 'dark';
  const show = () => {
    const label = isDark() ? 'Switch to light mode' : 'Switch to dark mode';
    button.title = label;
    button.setAttribute('aria-label', label);
    button.querySelector('.sun').style.display = isDark() ? '' : 'none';
    button.querySelector('.moon').style.display = isDark() ? 'none' : '';
  };
  button.addEventListener('click', () => {
    const dark = !isDark();
    // Choosing what the system already uses goes back to following it.
    if (dark === systemDark.matches) localStorage.removeItem('scheme');
    else localStorage.setItem('scheme', dark ? 'dark' : 'light');
    document.documentElement.style.colorScheme = localStorage.getItem('scheme') ?? '';
    show();
  });
  systemDark.addEventListener('change', show);
  show();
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
