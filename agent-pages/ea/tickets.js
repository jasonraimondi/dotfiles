// The tickets of the user, in Linear or on this Mac, which a brief lists while its tenant uses one of them.
import { ANSWER_MS, askLater, follow, html, request } from '../ui.js';
import { clockTime, duration } from './conversation.js';
import { difference, isFresh } from './ticket-state.mjs';

// The status whose mark each kind of state borrows.
const MARKS = { started: 'in-progress', completed: 'done', canceled: 'dropped', duplicate: 'dropped' };

const names = new Intl.ListFormat('en', { type: 'conjunction' });

function dueDay(day) {
  const date = new Date(`${day}T00:00`);
  const isThisYear = date.getFullYear() === new Date().getFullYear();
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(isThisYear ? {} : { year: 'numeric' }) });
}

/**
 * `getLink` gives the link to the tickets from the last view, or nothing while the tenant uses no tickets, `workOf` the workstream
 * that a ticket is in, `isLocal` whether they are on this Mac, `getNamed` the numbers of the tickets that the brief names, `talk` the conversations, and `draw` draws the page.
 */
export function tickets({ getLink, isLocal, workOf, getNamed, talk, draw }) {
  let list = null;
  let wasLocal = false;
  let rows = [];
  let drawn = null;
  let gotAt = 0;
  let isPressed = false;
  let failed = '';
  let failedAt = 0;
  // An answer that comes after a newer one says nothing new.
  let asked = 0;
  let shown = 0;
  // The tickets that the brief named when the page last asked.
  let named = '';

  async function take(ask) {
    const number = ++asked;
    named = getNamed().join();
    const next = await ask;
    if (number < shown || !getLink()) return;
    shown = number;
    list = next;
    wasLocal = Boolean(next.isLocal);
    if (number > failedAt) failed = '';
    // The clock of the page can stand still while the computer sleeps, and an old state would then count as new.
    gotAt = Date.now();
    if (!list.isReading && !list.isSoon) isPressed = false;
    draw();
    askTicketsLater(list.askAgainIn);
  }
  const askTicketsLater = askLater(async () => {
    if (getLink()) await take(request(getLink().href));
  });

  async function refresh() {
    if (isPressed) return;
    isPressed = true;
    failed = '';
    draw();
    const number = asked + 1;
    try {
      await take(follow(list.links.refresh, {}, AbortSignal.timeout(ANSWER_MS)));
    } catch (err) {
      failed = `Not refreshed: ${err.message}.`;
      failedAt = number;
      isPressed = false;
      draw();
    }
  }

  /**
   * The tickets in the order of the server. While the form of one is open no row moves and that ticket stays, because
   * a field that moves in the document loses the focus.
   */
  function arrange() {
    const all = list?.tickets ?? [];
    const open = talk.openTickets();
    const held = open.length || list === drawn ? [...rows.map(({ number }) => number), ...open] : [];
    const find = (tickets, number) => tickets.find((ticket) => ticket.number === number);
    rows = [...new Set([...held, ...all.map(({ number }) => number)])].flatMap((number) =>
      find(all, number) ?? (open.includes(number) ? { ...find(rows, number), number, links: {} } : []));
    drawn = list;
    return rows;
  }

  const ageOfList = () => (list?.readAt == null ? 0 : list.now - list.readAt + Date.now() - gotAt);

  /** What is wrong, in words. */
  function trouble({ problem, readAt, isLocal, trouble: why, damaged }, age) {
    if (isLocal) return why || (damaged.length ? `Cannot be read: ${names.format(damaged)}.` : failed);
    if (!problem) return failed;
    const from = readAt === null ? '' : ` This is from ${clockTime(readAt)}, ${duration(age)} ago.`;
    return {
      silent: `Linear does not answer.${from} The page tries again by itself.`,
      paused: `Linear asked for a pause until ${clockTime(problem.until)}.${from}`,
      refused: `Linear refuses the key.${from}`,
      unreadable: `The server cannot read the key.${from}`,
    }[problem.kind];
  }

  function Ticket({ ticket: { number, title, url, state, isStarted, priority, due, links } }) {
    const ws = workOf(number);
    return html`
      <li>
        <div class="what">
          <p>${url ? html`<a href=${url} target="_blank" rel="noreferrer">${number}</a>` : number} ${title}</p>
          <p class="facts">
            ${state ? html`<span class="status" data-status=${isStarted ? 'in-progress' : undefined}>${state}</span>` : null}
            ${priority ? html`<span>${priority}</span>` : null}
            ${due ? html`<span>${`Due ${dueDay(due)}`}</span>` : null}
            ${ws ? html`<span class="work">${ws.status === 'done' ? 'Done' : 'In work'}: <a href=${`#${encodeURIComponent(ws.id)}`}>${ws.name}</a></span>` : null}
          </p>
        </div>
        <${talk.TicketStart} number=${number} canStart=${Boolean(links?.start)} ws=${ws} />
      </li>
    `;
  }

  /** What there is to show, or nothing while there is no list. `count` is empty while it is not known. */
  function look() {
    if (!getLink()) list = null;
    const shown = arrange();
    if (!getLink() && !shown.length) return null;
    const { teams = [], tickets: all = null, hasMore, isLocal } = list ?? {};
    const hasTeams = list === null || isLocal || teams.length > 0;
    const isStale = Boolean(hasTeams && (list?.problem || list?.trouble));
    return {
      shown, all, hasTeams, isStale,
      count: hasTeams && all ? `${all.length}${hasMore ? '+' : ''}` : '',
      late: isStale ? html`<span class="delivery late">${all ? 'Not up to date' : 'Not loaded'}</span>` : null,
    };
  }

  /** A way to the list from elsewhere on the page, there for as long as the list is. */
  function TicketsButton({ id, class: name, onClick }) {
    const seen = look();
    if (!seen) return null;
    return html`
      <button type="button" id=${id} class=${name} onClick=${onClick}>Your tickets${seen.count ? html` <span class="total">${seen.count}</span>` : null}${seen.late ? [' ', seen.late] : null}</button>
    `;
  }

  function Tickets({ open, onToggle }) {
    const seen = look();
    if (!seen) return null;
    const { shown, all, hasTeams, isStale, count, late } = seen;
    const { teams = [], links = {}, readAt = null, hasMore } = list ?? {};
    const age = ageOfList();
    const wrong = list && hasTeams ? trouble(list, age) : '';
    const line = !getLink() ? (wasLocal ? 'This repository uses no tickets on this Mac now.' : 'Linear is off here.')
      : !hasTeams ? 'No team is picked yet.'
      : wrong ? ''
      : list?.isLocal ? 'On this Mac and not done. Your EA keeps their state.'
      : all === null ? isLocal() ? 'Loading your tickets…' : 'Loading your tickets from Linear…'
      : `Assigned to you and not done, in ${names.format(teams)}. Updated ${duration(age)} ago.`;
    const needsSettings = !hasTeams || ['refused', 'unreadable'].includes(list?.problem?.kind);
    return html`
      <details class="tickets" open=${open} onToggle=${onToggle}>
        <summary>
          <span>${count ? `Your tickets (${count})` : 'Your tickets'}</span>
          ${late}
        </summary>
        <div class="about">
          <p class="notes">${line}<span class="delivery late" role="status">${wrong}</span></p>
          ${needsSettings ? html`<a href=${links.settings.href}>Open Settings</a>` : null}
          ${(links.refresh && (all || isStale)) || isPressed ? html`
            <button type="button" aria-disabled=${isPressed} onClick=${refresh}>${isPressed ? 'Asking Linear…' : isStale ? 'Try again' : 'Refresh'}</button>
          ` : null}
        </div>
        ${shown.length ? html`<ul>${shown.map((ticket) => html`<${Ticket} key=${ticket.number} ticket=${ticket} />`)}</ul>` : null}
        ${hasTeams && hasMore ? html`<p class="notes">There can be more: only the 100 that changed last are read.</p>` : null}
      </details>
    `;
  }

  /** The state of each ticket that a workstream names. Its height is the same before the state comes. */
  function TicketStates({ ws }) {
    if (!getLink() || !ws.tickets) return null;
    const age = ageOfList();
    return html`
      <ul class="ticket-states">${[...new Set(ws.tickets)].map((number) => {
        const ticket = list?.linked?.find((ticket) => ticket.number === number);
        const differs = difference(ws, ticket, age);
        const isNew = isFresh(age);
        return html`
          <li key=${number} class=${differs ? 'differs' : undefined}>
            ${ticket?.url ? html`<a href=${ticket.url} target="_blank" rel="noreferrer">${number}</a>` : html`<span class="number">${number}</span>`}
            <span class="status" data-status=${isNew ? MARKS[ticket?.type] : undefined}><span>${
              ticket ? `${isNew ? '' : 'was '}${ticket.state}` : !list ? (isLocal() ? 'Reading…' : 'Asking Linear…') : !list.isLocal && !list.teams.length ? 'No team is picked yet' : list.isAsking ? 'Asking Linear…' : 'State not known'}</span></span>
            ${differs && !list.isLocal ? html`<${talk.DraftUpdate} ws=${ws} number=${number} />` : null}
            <p>${differs ? html`<span>${differs}</span> ` : null}${
              ticket && !list.isLocal ? html`<span class="age">${!isNew ? `at ${clockTime(list.readAt)}` : age < 60_000 ? 'just now' : `${duration(age)} ago`}</span>` : null}</p>
          </li>
        `;
      })}</ul>
    `;
  }

  /** What Linear says of the ticket that a draft is for. Its height is the same before the answer comes. */
  function DraftTicket({ draft: { ticket: number, from } }) {
    if (!getLink()) return null;
    const ticket = [...list?.tickets ?? [], ...list?.linked ?? []].find((ticket) => ticket.number === number);
    const isMoved = ticket && isFresh(ageOfList()) && ticket.state !== from;
    return html`
      <p class="ticket">
        ${ticket?.url ? html`<a href=${ticket.url} target="_blank" rel="noreferrer">${number}</a>` : html`<span class="number">${number}</span>`}
        <span class="title" title=${ticket?.title}>${ticket?.title}</span>
        ${isMoved ? html`<span class="now">${`Now ${ticket.state} in Linear`}</span>` : null}
      </p>
    `;
  }

  return {
    Tickets, TicketsButton, TicketStates, DraftTicket,
    /** Follows a new view, which has the link only while Linear is on. */
    follow() {
      // A list that waits for a change elsewhere plans no request, and the page can have missed the news of that change.
      if (getLink() && (list?.askAgainIn === undefined || getNamed().join() !== named)) askTicketsLater(0);
    },
    ask: () => askTicketsLater(0),
  };
}
