// What the pages share: the bar that moves between them, which shows whatever pages the server lists,
// the drawer and the dark-mode button.
const style = document.createElement('style');
style.textContent = `
  #pages { display: flex; align-self: stretch; min-width: 0; margin-inline-start: -0.75rem; overflow-x: auto; scrollbar-width: none; }
  #pages a { flex: none; display: flex; align-items: center; gap: 0.35rem; padding: 0 0.75rem; font-size: var(--small); font-weight: 500; color: var(--muted); text-decoration: none; white-space: nowrap; border-block-end: 2px solid transparent; }
  #pages a:focus-visible { outline-offset: -1px; }
  #pages a[aria-current] { color: var(--text); background: none; border-color: var(--accent); }
  #pages .n { padding: 0 0.4rem; border-radius: 999px; font-size: var(--fs-pill, 11px); font-weight: 600; line-height: 1.6; color: var(--editor); background: var(--accent); }
  @media (hover: hover) {
    #pages a:hover { background: var(--hover); }
    #pages a[aria-current]:hover { background: none; }
  }
  @media (pointer: coarse) {
    #pages { margin-inline-start: -0.5rem; }
    #pages a { padding-inline: 0.5rem; }
  }
`;
document.head.append(style);

export async function refreshPages() {
  const res = await fetch(new URL('api/pages', import.meta.url));
  if (!res.ok) return;
  const pages = await res.json();
  // The grill page is at the root, so the longest match is the page we are on.
  const current = pages
    .filter((p) => location.pathname.startsWith(p.href))
    .sort((a, b) => b.href.length - a.href.length)[0];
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
  }));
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
 */
export async function copyText(text) {
  if (navigator.clipboard) return navigator.clipboard.writeText(text);
  const focused = document.activeElement;
  const area = document.createElement('textarea');
  area.value = text;
  // Read-only keeps a phone's keyboard closed, and a fixed box keeps the page from scrolling to it.
  area.readOnly = true;
  area.style.cssText = 'position: fixed; inset-block-start: 0; opacity: 0;';
  document.body.append(area);
  area.select();
  area.setSelectionRange(0, text.length);
  const copied = document.execCommand('copy');
  area.remove();
  focused?.focus();
  if (!copied) throw new Error('the browser did not allow the copy');
}
