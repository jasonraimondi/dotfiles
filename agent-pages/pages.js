// The bar that moves between the pages. It shows whatever pages the server lists.
const style = document.createElement('style');
style.textContent = `
  #pages { display: flex; align-self: stretch; margin-inline-start: -0.75rem; }
  #pages a { display: flex; align-items: center; gap: 0.35rem; padding: 0 0.75rem; font-size: var(--small); font-weight: 500; color: var(--muted); text-decoration: none; border-block-end: 2px solid transparent; }
  #pages a:hover { background: var(--hover); }
  #pages a[aria-current] { color: var(--text); background: none; border-color: var(--accent); }
  #pages .n { padding: 0 0.4rem; border-radius: 999px; font-size: 11px; font-weight: 600; line-height: 1.6; color: var(--editor); background: var(--accent); }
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
