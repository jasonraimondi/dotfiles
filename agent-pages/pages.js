// What the pages share: the header of the sidebar, which names the tenant and lists whatever pages the server has,
// the circles that move between tenants, the drawer, and the look of the groups in its list.
import { h, render } from 'preact';
import htm from 'htm';
import { followScheme } from './settings.mjs';

const html = htm.bind(h);

const style = document.createElement('style');
style.textContent = `
  /* Each page's own styles hold the height, so that nothing moves when this script fills the header. */
  #page-header { display: grid; grid-template-columns: auto minmax(6rem, 1fr); align-items: center; reading-flow: grid-rows; }
  /* Over a drawer the circles alone name the tenant. */
  #tenant { display: none; margin: 0; padding-inline-start: 0.75rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--fs); font-weight: 600; }
  #header-icons { order: 1; display: flex; justify-content: end; }
  #header-icons > * { display: grid; place-items: center; width: var(--tap, 1.75rem); min-width: 0; height: var(--tap, 1.75rem); padding: 0; color: var(--muted); border-radius: var(--radius); }
  #header-icons :focus-visible { outline-offset: -1px; }
  #header-icons svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.4; stroke-linecap: round; stroke-linejoin: round; }
  #pages { align-self: stretch; display: flex; min-width: 0; overflow-x: auto; scrollbar-width: none; }
  #pages a { position: relative; flex: none; display: flex; align-items: center; justify-content: center; gap: 0.35rem; padding: 0 0.5rem; font-size: var(--small); font-weight: 500; color: var(--muted); text-decoration: none; white-space: nowrap; }
  #pages a:focus-visible { outline-offset: -1px; }
  #pages a[aria-current] { font-weight: 600; color: var(--text); }
  #pages a[aria-current]::after { content: ''; position: absolute; inset-inline: 0; inset-block-end: 0; border-block-end: 2px solid var(--text); }
  /* The top of the window is kept free for these, so focus on one that stands there does not move the page. */
  #page-header a, #drawer-toggle { scroll-margin-block-start: calc(-1px - var(--bar)); }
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
  #tenants[data-reorder] a[data-tenant] { cursor: grab; touch-action: pan-y; user-select: none; -webkit-user-select: none; }
  #tenants[data-dragging], #tenants[data-dragging] a, html.tenant-dragging, html.tenant-dragging * { cursor: grabbing !important; }
  #tenants[data-dragging] .name { display: none !important; }
  #tenants a.drag-slot { opacity: 0.35; }
  #tenants a.drag-slot .circle { outline: 1.5px dashed var(--muted); outline-offset: 2px; }
  #tenants a.drag-slot[aria-current]::before { opacity: 0.4; }
  #tenant-drag-ghost { position: fixed; z-index: 10; display: grid; place-items: center; width: 2.75rem; height: 2.75rem; padding: 4px 0 0; color: var(--editor); pointer-events: none; transform: translate(-50%, -50%) scale(1.08); }
  #tenant-drag-ghost .circle { display: grid; place-items: center; width: 2rem; height: 2rem; border-radius: 50%; font-size: 12px; font-weight: 600; line-height: 1; background: light-dark(oklch(0.46 var(--chroma-hue, 0 0)), oklch(0.8 var(--chroma-hue, 0 0))); box-shadow: 0 6px 16px #0006, 0 0 0 2px color-mix(in srgb, var(--text) 30%, transparent); }
  #tenant-drag-ghost .n { position: absolute; inset-block-start: 0; inset-inline-end: 1px; padding: 0 0.3rem; border-radius: 999px; font-size: 11px; font-weight: 600; line-height: 1.4; background: var(--accent); box-shadow: 0 0 0 2px var(--chrome); }
  #tenants-live { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; border: 0; }
  /* The name of a group in the list of a page, and the fold that holds what is done. */
  .group-name { flex: none; display: flex; align-items: center; gap: 0.5rem; height: var(--bar); margin: 0; padding-inline: 0.75rem; font-size: var(--small); font-weight: 600; color: var(--muted); }
  .group-name .count { font-weight: 400; font-variant-numeric: tabular-nums; }
  .shelf { border-block-start: 1px solid var(--line); }
  .shelf summary { cursor: pointer; }
  .shelf summary::-webkit-details-marker { display: none; }
  .shelf summary.group-name::before { content: none; }
  .shelf summary::after { content: '▸' / ''; margin-inline-start: auto; font-size: var(--fs); }
  .shelf[open] summary::after { content: '▾' / ''; }
  .shelf summary:focus-visible { outline-offset: -1px; }
  .shelf:not([open]):has([aria-current="page"]) summary { position: relative; color: inherit; background: var(--selected); }
  .shelf:not([open]):has([aria-current="page"]) summary::before { content: ''; position: absolute; inset-block: 0; inset-inline-start: 0; border-inline-start: 3px solid var(--text); }
  .shelf ul { border-block-start: 1px solid var(--line-soft); }
  .shelf li:last-child { border-block-end: 0; }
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
    #tenants[data-reorder] a[data-tenant] { touch-action: pan-x; }
  }
  @media (height < 28rem) and (pointer: coarse) {
    #page-header a, #drawer-toggle { scroll-margin-block-start: 0; }
  }
  @media (hover: hover) {
    #pages a:hover { color: var(--text); }
    #header-icons > :hover { color: var(--text); background: var(--hover); }
    #tenants a:hover .name { display: block; }
    .shelf summary:hover { color: var(--text); background: var(--hover); }
  }
`;
document.head.append(style);
followScheme();

const DRAG_THRESHOLD = 6;
const tenantKeyOf = (tenant) => tenant.href.match(/\/t\/([^/]+)\//)?.[1];
const reorderLinkFrom = (res) => {
  const href = res.headers.get('link')?.match(/<([^>]+)>;\s*rel="reorder"/)?.[1];
  return href ? { href, method: 'POST' } : null;
};

let latestTenants = [];
let reorderLink = null;
let pendingTenants = null;
let pendingReorderLink = null;
let optimisticKeys = null;
let orderGen = 0;
let refreshSeq = 0;
let sawRefreshWhileSaving = false;
let queuedOrder = null;
let inFlightOrder = null;
let inFlight = false;
let drag = null;
let suppressClick = false;
let suppressTimer = null;
let wiredNav = null;

const isSaving = () => inFlight || queuedOrder !== null;
const currentKeys = () => optimisticKeys ?? latestTenants.slice(1).map(tenantKeyOf).filter(Boolean);

function moveItem(list, from, to) {
  if (from === to) return list;
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

function applyLocalOrder(tenants, keys) {
  if (!keys || tenants.length < 3) return tenants;
  const [all, ...rest] = tenants;
  const rank = new Map(keys.map((k, i) => [k, i]));
  const ordered = [...rest].sort((a, b) => {
    const ra = rank.get(tenantKeyOf(a));
    const rb = rank.get(tenantKeyOf(b));
    if (ra !== undefined && rb !== undefined) return ra - rb;
    if (ra !== undefined) return -1;
    if (rb !== undefined) return 1;
    return 0;
  });
  return [all, ...ordered];
}

function announce(text) {
  let live = document.querySelector('#tenants-live');
  if (!live) {
    live = document.createElement('span');
    live.id = 'tenants-live';
    live.setAttribute('role', 'status');
    live.setAttribute('aria-live', 'polite');
    document.body.append(live);
  }
  live.textContent = '';
  queueMicrotask(() => { live.textContent = text; });
}

function createGhost(tenant, x, y) {
  const ghost = document.createElement('div');
  ghost.id = 'tenant-drag-ghost';
  ghost.setAttribute('aria-hidden', 'true');
  ghost.style.left = `${x}px`;
  ghost.style.top = `${y}px`;
  const key = tenantKeyOf(tenant);
  const hue = key && (parseInt(key.slice(-6), 16) % 360 || 0);
  const circle = document.createElement('span');
  circle.className = 'circle';
  if (key) circle.style.setProperty('--chroma-hue', `0.12 ${hue}`);
  circle.textContent = [...tenant.name].slice(0, 2).join('').toUpperCase();
  ghost.append(circle);
  if (tenant.waiting > 0) {
    const badge = document.createElement('span');
    badge.className = 'n';
    badge.textContent = String(tenant.waiting);
    ghost.append(badge);
  }
  document.body.append(ghost);
  return ghost;
}

/** A tenant as a circle, which opens the first page of the tenant. The first entry is all of them. */
function tenantCircle(tenant, index, { canReorder, draggedKey }) {
  const { name, href, waiting, current } = tenant;
  // The key ends in a hash of the tenant's folder, so its colour stays, and two names with the same letters differ.
  const key = tenantKeyOf(tenant);
  const hue = key && (parseInt(key.slice(-6), 16) % 360 || 0);
  const draggable = Boolean(canReorder && key);
  return html`<a
    key=${key ?? ''}
    href=${href}
    data-tenant=${key ?? null}
    draggable=${draggable ? 'false' : null}
    class=${draggedKey && draggedKey === key ? 'drag-slot' : null}
    aria-current=${current ? 'true' : null}
    aria-label=${waiting ? `${name}, ${waiting} waiting on you` : name}
    aria-keyshortcuts=${draggable ? 'Alt+ArrowUp Alt+ArrowDown Alt+ArrowLeft Alt+ArrowRight' : null}
  >
    <span class="circle" style=${key && { '--chroma-hue': `0.12 ${hue}` }}>${index ? [...name].slice(0, 2).join('').toUpperCase() : 'All'}</span>
    ${waiting > 0 && html`<span class="n">${waiting}</span>`}
    <span class="name">${name}</span>
  </a>`;
}

function drawTenants(tenants) {
  const nav = document.querySelector('#tenants');
  wireTenants(nav);
  const first = !nav.hasChildNodes();
  const canReorder = Boolean(reorderLink && tenants.length > 2);
  const shownList = drag?.active ? moveItem(tenants, drag.fromIndex, drag.toIndex) : tenants;
  nav.hidden = tenants.length < 2;
  nav.toggleAttribute('data-reorder', canReorder);
  nav.toggleAttribute('data-dragging', Boolean(drag?.active));
  render(
    shownList.map((t, i) => tenantCircle(t, i, { canReorder, draggedKey: drag?.active ? drag.key : null })),
    nav,
  );
  const current = nav.querySelector('[aria-current]');
  if (first && current) nav.scrollTo(current.offsetLeft - nav.clientWidth / 2, current.offsetTop - nav.clientHeight / 2);
}

async function flushOrder() {
  inFlight = true;
  let ok = true;
  try {
    while (queuedOrder) {
      const link = reorderLink;
      const next = queuedOrder;
      queuedOrder = null;
      if (!link) break;
      inFlightOrder = next;
      try {
        const res = await fetch(link.href, {
          method: link.method,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ order: next }),
          keepalive: true,
        });
        ok = res.ok;
      } catch {
        ok = false;
      } finally {
        inFlightOrder = null;
      }
    }
  } finally {
    inFlight = false;
  }
  const resync = !ok || sawRefreshWhileSaving;
  sawRefreshWhileSaving = false;
  optimisticKeys = null;
  if (resync) {
    await refreshPages();
  } else if (pendingTenants && !drag) {
    const next = pendingTenants;
    reorderLink = pendingReorderLink;
    pendingTenants = null;
    pendingReorderLink = null;
    latestTenants = next;
    drawTenants(latestTenants);
  }
}

function commitReorder(from, to, { refocusKey } = {}) {
  const link = reorderLink;
  if (!link) return;
  const moved = latestTenants[from];
  const reordered = moveItem(latestTenants, from, to);
  const order = reordered.slice(1).map(tenantKeyOf).filter(Boolean);
  orderGen += 1;
  optimisticKeys = order;
  latestTenants = reordered;
  pendingTenants = null;
  pendingReorderLink = null;
  drawTenants(latestTenants);
  if (refocusKey && wiredNav) {
    const el = wiredNav.querySelector(`a[data-tenant="${CSS.escape(refocusKey)}"]`);
    if (el && document.activeElement !== el) el.focus();
  }
  announce(`Moved ${moved.name} to position ${to} of ${reordered.length - 1}`);

  queuedOrder = order;
  if (!inFlight) flushOrder();
}

function startSuppressTimer() {
  clearTimeout(suppressTimer);
  suppressTimer = setTimeout(() => { suppressClick = false; }, 400);
}

function endDrag(cancel, { waitForRelease = false } = {}) {
  if (!drag) return;
  const finished = drag;
  drag = null;
  window.removeEventListener('pointermove', onPointerMove);
  window.removeEventListener('pointerup', onPointerUp);
  window.removeEventListener('pointercancel', onPointerCancel);
  window.removeEventListener('keydown', onDragKeyDown);
  finished.ghost?.remove();
  document.documentElement.classList.remove('tenant-dragging');
  if (wiredNav) {
    try { wiredNav.releasePointerCapture(finished.pointerId); } catch {}
  }
  if (!finished.active) {
    if (pendingTenants) {
      const next = pendingTenants;
      reorderLink = pendingReorderLink;
      pendingTenants = null;
      pendingReorderLink = null;
      latestTenants = applyLocalOrder(next, optimisticKeys);
      drawTenants(latestTenants);
    }
    return;
  }

  suppressClick = true;
  clearTimeout(suppressTimer);
  if (waitForRelease) {
    const onRelease = (e) => {
      if (e.pointerId !== finished.pointerId) return;
      window.removeEventListener('pointerup', onRelease, true);
      window.removeEventListener('pointercancel', onRelease, true);
      startSuppressTimer();
    };
    window.addEventListener('pointerup', onRelease, true);
    window.addEventListener('pointercancel', onRelease, true);
  } else {
    startSuppressTimer();
  }

  if (!cancel && finished.toIndex !== finished.fromIndex) {
    commitReorder(finished.fromIndex, finished.toIndex);
  } else {
    const next = pendingTenants ?? latestTenants;
    if (pendingTenants) reorderLink = pendingReorderLink;
    pendingTenants = null;
    pendingReorderLink = null;
    latestTenants = applyLocalOrder(next, optimisticKeys);
    drawTenants(latestTenants);
  }
}

function onPointerMove(e) {
  if (!drag || e.pointerId !== drag.pointerId) return;
  const dx = e.clientX - drag.startX;
  const dy = e.clientY - drag.startY;
  if (!drag.active) {
    if (drag.pointerType === 'touch') {
      const main = drag.vertical ? Math.abs(dy) : Math.abs(dx);
      const cross = drag.vertical ? Math.abs(dx) : Math.abs(dy);
      if (cross > main && cross >= DRAG_THRESHOLD) return endDrag(true);
      if (main < DRAG_THRESHOLD) return;
    } else if (Math.hypot(dx, dy) < DRAG_THRESHOLD) {
      return;
    }
    drag.active = true;
    document.documentElement.classList.add('tenant-dragging');
    try { wiredNav?.setPointerCapture(drag.pointerId); } catch {}
    drag.ghost = createGhost(drag.tenant, e.clientX, e.clientY);
    drawTenants(latestTenants);
  }
  if (e.cancelable) e.preventDefault();
  if (drag.ghost) {
    drag.ghost.style.left = `${e.clientX}px`;
    drag.ghost.style.top = `${e.clientY}px`;
  }
  if (wiredNav) {
    const box = wiredNav.getBoundingClientRect();
    const edge = 24;
    if (drag.vertical && wiredNav.scrollHeight > wiredNav.clientHeight) {
      if (e.clientY < box.top + edge) wiredNav.scrollTop -= 8;
      else if (e.clientY > box.bottom - edge) wiredNav.scrollTop += 8;
    } else if (!drag.vertical && wiredNav.scrollWidth > wiredNav.clientWidth) {
      if (e.clientX < box.left + edge) wiredNav.scrollLeft -= 8;
      else if (e.clientX > box.right - edge) wiredNav.scrollLeft += 8;
    }
  }
  const scrollNow = wiredNav ? (drag.vertical ? wiredNav.scrollTop : wiredNav.scrollLeft) : drag.startScroll;
  const pos = (drag.vertical ? e.clientY : e.clientX) + (scrollNow - drag.startScroll);
  let best = 1;
  let bestDist = Infinity;
  for (let i = 0; i < drag.slotCenters.length; i += 1) {
    const dist = Math.abs(pos - drag.slotCenters[i]);
    if (dist < bestDist) {
      bestDist = dist;
      best = i + 1;
    }
  }
  if (best !== drag.toIndex) {
    drag.toIndex = best;
    drawTenants(latestTenants);
  }
}

function onPointerUp(e) {
  if (!drag || e.pointerId !== drag.pointerId) return;
  endDrag(false);
}

function onPointerCancel(e) {
  if (!drag || e.pointerId !== drag.pointerId) return;
  endDrag(true);
}

function onDragKeyDown(e) {
  if (e.key === 'Escape' && drag?.active) {
    e.preventDefault();
    endDrag(true, { waitForRelease: true });
  }
}

function wireTenants(nav) {
  if (wiredNav === nav) return;
  wiredNav = nav;

  addEventListener('pagehide', () => {
    const pending = queuedOrder ?? inFlightOrder;
    if (pending && reorderLink) {
      navigator.sendBeacon(
        reorderLink.href,
        new Blob([JSON.stringify({ order: pending })], { type: 'application/json' }),
      );
      queuedOrder = null;
      inFlightOrder = null;
    }
  });

  nav.addEventListener('click', (e) => {
    if (!suppressClick) return;
    e.preventDefault();
    e.stopPropagation();
    suppressClick = false;
    clearTimeout(suppressTimer);
  }, true);

  nav.addEventListener('dragstart', (e) => {
    if (nav.hasAttribute('data-reorder') && e.target.closest('a[data-tenant]')) e.preventDefault();
  });

  nav.addEventListener('pointerdown', (e) => {
    suppressClick = false;
    clearTimeout(suppressTimer);
    if (drag) return;
    if (!e.isPrimary || (e.pointerType !== 'touch' && e.button !== 0)) return;
    if (!reorderLink || latestTenants.length < 3) return;
    const anchor = e.target.closest('a[data-tenant]');
    if (!anchor || !nav.contains(anchor)) return;
    const key = anchor.dataset.tenant;
    const fromIndex = latestTenants.findIndex((t) => tenantKeyOf(t) === key);
    if (fromIndex < 1) return;

    const vertical = getComputedStyle(nav).flexDirection === 'column';
    const anchors = [...nav.querySelectorAll('a[data-tenant]')];
    const slotCenters = anchors.map((a) => {
      const r = a.getBoundingClientRect();
      return vertical ? r.top + r.height / 2 : r.left + r.width / 2;
    });
    drag = {
      key,
      tenant: latestTenants[fromIndex],
      fromIndex,
      toIndex: fromIndex,
      pointerId: e.pointerId,
      pointerType: e.pointerType,
      startX: e.clientX,
      startY: e.clientY,
      vertical,
      slotCenters,
      startScroll: vertical ? nav.scrollTop : nav.scrollLeft,
      active: false,
      ghost: null,
    };
    window.addEventListener('pointermove', onPointerMove, { passive: false });
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerCancel);
    window.addEventListener('keydown', onDragKeyDown);
  });

  nav.addEventListener('keydown', (e) => {
    if (drag) return;
    if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const delta = (e.key === 'ArrowUp' || e.key === 'ArrowLeft') ? -1
      : (e.key === 'ArrowDown' || e.key === 'ArrowRight') ? 1 : 0;
    if (!delta) return;
    const anchor = e.target.closest('a[data-tenant]');
    if (!anchor || !nav.contains(anchor)) return;
    if (!reorderLink || latestTenants.length < 3) return;
    e.preventDefault();
    const key = anchor.dataset.tenant;
    const from = latestTenants.findIndex((t) => tenantKeyOf(t) === key);
    if (from < 1) return;
    const to = Math.max(1, Math.min(latestTenants.length - 1, from + delta));
    if (to === from) return;
    commitReorder(from, to, { refocusKey: key });
  });
}

function showTenants(tenants, nextReorderLink, keepOrder = false) {
  const next = keepOrder ? applyLocalOrder(tenants, currentKeys()) : tenants;
  if (drag) {
    pendingTenants = next;
    pendingReorderLink = nextReorderLink;
    return;
  }
  reorderLink = nextReorderLink;
  latestTenants = next;
  drawTenants(latestTenants);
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

const GEAR = 'M6.8 3.2L6.9 1.4L9.1 1.4L9.2 3.2L10.6 3.7L11.9 2.6L13.4 4.1L12.3 5.4L12.8 6.8L14.6 6.9L14.6 9.1L12.8 9.2L12.3 10.6L13.4 11.9L11.9 13.4L10.6 12.3L9.2 12.8L9.1 14.6L6.9 14.6L6.8 12.8L5.4 12.3L4.1 13.4L2.6 11.9L3.7 10.6L3.2 9.2L1.4 9.1L1.4 6.9L3.2 6.8L3.7 5.4L2.6 4.1L4.1 2.6L5.4 3.7ZM5.9 8a2.1 2.1 0 1 0 4.2 0 2.1 2.1 0 1 0-4.2 0Z';
const settingsLink = html`<a key="settings" href=${new URL('settings', import.meta.url).href} aria-label="Settings" title="Settings"><${Icon} d=${GEAR} /></a>`;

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
    <div id="header-icons">${externalLinks(tenant.links ?? {})}${settingsLink}</div>
    <div id="pages">${pages.map((p) => pageTab(p, p === current))}</div>
  `, document.querySelector('#page-header'));
}

export async function refreshPages() {
  const seq = ++refreshSeq;
  const genAtStart = orderGen;
  const savingAtStart = isSaving();
  if (savingAtStart) sawRefreshWhileSaving = true;
  const [pagesRes, tenantsRes] = await Promise.all(['api/pages', 'api/tenants'].map((path) =>
    fetch(new URL(path, import.meta.url))));
  if (!pagesRes.ok || !tenantsRes.ok) return;
  const [pages, tenants] = await Promise.all([pagesRes.json(), tenantsRes.json()]);
  if (seq !== refreshSeq) return;
  if (isSaving()) sawRefreshWhileSaving = true;
  const keepOrder = savingAtStart || isSaving() || genAtStart !== orderGen;
  // The grill page is at the root, so the longest match is the page we are on.
  const current = pages
    .filter((p) => location.pathname.startsWith(p.href))
    .sort((a, b) => b.href.length - a.href.length)[0];
  showTenants(tenants, reorderLinkFrom(tenantsRes), keepOrder);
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
