// What the pages share: the header of the sidebar, which names the tenant and lists whatever pages the server has,
// the circles that move between tenants, the drawer, and the look of the groups in its list.
import { h, render } from 'preact';
import htm from 'htm';
import { followScheme } from './settings.mjs';

const html = htm.bind(h);
followScheme();

const DRAG_THRESHOLD = 6;
const TOUCH_HOLD_MS = 260;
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

/** Reads a text out to the user of a screen reader. */
export function announce(text) {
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
  const { name, href, waiting, blocked, working, doing, current } = tenant;
  // The key ends in a hash of the tenant's folder, so its colour stays, and two names with the same letters differ.
  const key = tenantKeyOf(tenant);
  const hue = key && (parseInt(key.slice(-6), 16) % 360 || 0);
  const draggable = Boolean(canReorder && key);
  const work = [
    working > 0 && `${working} ${working === 1 ? 'agent' : 'agents'} working`,
    doing > 0 && `${doing} ${doing === 1 ? 'task' : 'tasks'} in progress`,
  ];
  return html`<a
    key=${key ?? ''}
    href=${href}
    title=${[name, ...work].filter(Boolean).join(', ')}
    data-tenant=${key ?? null}
    data-work=${working > 0 ? 'working' : doing > 0 ? 'doing' : null}
    draggable=${draggable ? 'false' : null}
    class=${draggedKey && draggedKey === key ? 'drag-slot' : null}
    aria-current=${current ? 'true' : null}
    aria-label=${[name, waiting && `${waiting} waiting on you`, blocked && `${blocked} blocked`, ...work].filter(Boolean).join(', ')}
    aria-keyshortcuts=${draggable ? 'Alt+ArrowUp Alt+ArrowDown Alt+ArrowLeft Alt+ArrowRight' : null}
  >
    <span class="circle" style=${key && { '--chroma-hue': `0.12 ${hue}` }}>${index ? [...name].slice(0, 2).join('').toUpperCase() : 'All'}</span>
    ${waiting > 0 && html`<span class="n">${waiting}</span>`}
    ${blocked > 0 && html`<span class="blocked">${blocked}</span>`}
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

function activateDrag(x, y) {
  if (!drag || drag.active) return;
  clearTimeout(drag.holdTimer);
  drag.holdTimer = null;
  drag.active = true;
  document.documentElement.classList.add('tenant-dragging');
  try { wiredNav?.setPointerCapture(drag.pointerId); } catch {}
  drag.ghost = createGhost(drag.tenant, x, y);
  drawTenants(latestTenants);
}

function onTouchMove(e) {
  if (drag?.active && e.cancelable) e.preventDefault();
}

function endDrag(cancel, { waitForRelease = false } = {}) {
  if (!drag) return;
  const finished = drag;
  drag = null;
  clearTimeout(finished.holdTimer);
  window.removeEventListener('pointermove', onPointerMove);
  window.removeEventListener('pointerup', onPointerUp);
  window.removeEventListener('pointercancel', onPointerCancel);
  window.removeEventListener('touchmove', onTouchMove);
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
      // Moving before the long-press fires cancels drag so native touch scrolling stays smooth.
      if (Math.hypot(dx, dy) >= DRAG_THRESHOLD) endDrag(true);
      return;
    }
    if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
    activateDrag(e.clientX, e.clientY);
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
      holdTimer: null,
    };
    if (e.pointerType === 'touch') {
      drag.holdTimer = setTimeout(() => activateDrag(e.clientX, e.clientY), TOUCH_HOLD_MS);
      window.addEventListener('touchmove', onTouchMove, { passive: false });
    }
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
  const header = document.querySelector('#page-header');
  if (!header) return;
  render(html`
    <p id="tenant" title=${tenant.name}>${tenant.name}</p>
    <div id="header-icons">${externalLinks(tenant.links ?? {})}${settingsLink}</div>
    <div id="pages">${pages.map((p) => pageTab(p, p === current))}</div>
  `, header);
}

export async function refreshPages() {
  const seq = ++refreshSeq;
  const genAtStart = orderGen;
  const savingAtStart = isSaving();
  if (savingAtStart) sawRefreshWhileSaving = true;
  let pagesRes;
  let tenantsRes;
  try {
    [pagesRes, tenantsRes] = await Promise.all(['api/pages', 'api/tenants'].map((path) =>
      fetch(new URL(path, import.meta.url))));
  } catch {
    return;
  }
  if (!pagesRes.ok || !tenantsRes.ok) return;
  let pages;
  let tenants;
  try {
    [pages, tenants] = await Promise.all([pagesRes.json(), tenantsRes.json()]);
  } catch {
    return;
  }
  if (seq !== refreshSeq) return;
  if (isSaving()) sawRefreshWhileSaving = true;
  const keepOrder = savingAtStart || isSaving() || genAtStart !== orderGen;
  // The grill page is at the root, which every other address starts with too.
  const root = new URL('.', import.meta.url).pathname;
  const current = pages.find(({ href }) => (href === root ? location.pathname === root : location.pathname.startsWith(href)));
  showTenants(tenants, reorderLinkFrom(tenantsRes), keepOrder);
  shown = {
    tenant: tenants.find((t) => t.current) ?? { name: '' },
    pages,
    current,
  };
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
  return { close: () => set(false) };
}

/**
 * Puts text on the clipboard. Uses the Async Clipboard API on secure origins (including multi-type
 * `ClipboardItem`), falling back to a selection + `execCommand` copy over plain HTTP on a LAN.
 */
export async function copyText(text, types) {
  if (isSecureContext && navigator.clipboard) {
    if (!types) return navigator.clipboard.writeText(text);
    if (navigator.clipboard.write && typeof ClipboardItem !== 'undefined') {
      try {
        const blobs = Object.fromEntries(
          Object.entries(types).map(([type, data]) => [type, new Blob([data], { type })]),
        );
        return await navigator.clipboard.write([new ClipboardItem(blobs)]);
      } catch {
        // Fall through to execCommand when a browser restricts ClipboardItem types.
      }
    }
  }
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
