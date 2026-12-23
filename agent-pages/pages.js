// What the pages share: the bar that moves between them, which shows whatever pages the server lists,
// the drawer and the dark-mode button.
const style = document.createElement('style');
style.textContent = `
  #pages { display: flex; align-self: stretch; min-width: 0; margin-inline-start: -0.75rem; overflow-x: auto; scrollbar-width: none; }
  #pages a { flex: none; display: flex; align-items: center; gap: 0.35rem; padding: 0 0.75rem; font-size: var(--small); font-weight: 500; color: var(--muted); text-decoration: none; white-space: nowrap; border-block-end: 2px solid transparent; }
  #pages a:focus-visible { outline-offset: -1px; }
  #pages a[aria-current] { color: var(--text); background: none; border-color: var(--accent); }
  #pages .external { flex: none; display: flex; }
  #pages .external a { font-weight: 400; }
  #pages .external a::after { content: '↗' / ''; }
  #pages .n { padding: 0 0.4rem; border-radius: 999px; font-size: var(--fs-pill, 11px); font-weight: 600; line-height: 1.6; color: var(--editor); background: var(--accent); }
  #pages select { flex: none; align-self: center; max-width: 11rem; margin-inline: 0.75rem 0.25rem; padding: 0.15rem 0.25rem; font: inherit; font-size: var(--small); font-weight: 500; color: var(--text); background: transparent; border: 1px solid var(--line); border-radius: 4px; text-overflow: ellipsis; }
  /* A bar too narrow for the menu beside the links, in a sidebar or on a phone, gives the menu a row of its own. */
  :has(> #pages) { container-type: inline-size; }
  header:has(> #pages select) { height: auto; min-height: var(--bar); }
  @container (width < 30rem) {
    #pages { flex-wrap: wrap; }
    #pages select { flex: 1 0 calc(100% - 1.5rem); max-width: none; margin-block: 0.4rem 0.1rem; margin-inline-end: 0.5rem; }
    #pages a { min-height: calc(var(--bar) - 1px); }
  }
  @media (hover: hover) {
    #pages a:hover { background: var(--hover); }
    #pages a[aria-current]:hover { background: none; }
  }
  @media (pointer: coarse) {
    #pages { margin-inline-start: -0.5rem; }
    #pages a { padding-inline: 0.5rem; }
    /* A phone zooms the page when a control with smaller text takes focus. */
    #pages select { min-height: 2.5rem; margin-inline-start: 0.5rem; font-size: 16px; }
  }
`;
document.head.append(style);

/** The menu that moves between tenants. An entry opens the first page of its tenant. */
function tenantMenu(tenants) {
  const select = document.createElement('select');
  select.setAttribute('aria-label', 'Tenant');
  select.append(...tenants.map((t) =>
    new Option(t.waiting ? `${t.name} (${t.waiting})` : t.name, t.href, t.current, t.current)
  ));
  select.addEventListener('change', () => { location.href = select.value; });
  return select;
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
  const bar = document.querySelector('#pages');
  // A menu the user is in stays in the page untouched: taking it out, even to put it back, closes it.
  const inUse = bar.querySelector('select:focus');
  for (const child of [...bar.children]) if (child !== inUse) child.remove();
  const menu = !inUse && tenants.length > 1 ? [tenantMenu(tenants)] : [];
  const links = tenants.find((t) => t.current)?.links;
  bar.append(...menu, ...pages.map((p) => {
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
 * So does a copy with `markup`, on every origin: its `copy` event takes both types as they are.
 */
export async function copyText(text, markup) {
  if (navigator.clipboard && !markup) return navigator.clipboard.writeText(text);
  const focused = document.activeElement;
  const area = document.createElement('textarea');
  area.value = text;
  // Read-only keeps a phone's keyboard closed, and a fixed box keeps the page from scrolling to it.
  area.readOnly = true;
  area.style.cssText = 'position: fixed; inset-block-start: 0; opacity: 0;';
  if (markup) {
    area.addEventListener('copy', (e) => {
      e.preventDefault();
      e.clipboardData.setData('text/html', markup);
      e.clipboardData.setData('text/plain', text);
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
