// The tickets of the user, those in Linear while its tenant uses it, and those on this Mac, which each tenant can have.
import { ANSWER_MS, askLater, failedLine, follow, html, request } from '../ui.js';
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
 * `getLink` gives the link to the tickets from the last view, or nothing while the tenant has none, `workOf` the workstream
 * that a ticket is in, `getPlace` where the settings put a new one, or nothing for None, `getNamed` the numbers of the tickets that the brief names, `talk` the conversations, and `draw` draws the page.
 */
export function tickets({ getLink, getPlace, workOf, getNamed, talk, draw }) {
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
  /**
   * What he does to close a ticket on this Mac, by its number: `choosing`, `closing`, `closed` with the way back in `undo`,
   * `undoing`, or `refused` because it changed elsewhere. Its row keeps its place meanwhile. `since` is the last request
   * for the list that can lack what he did. `lost` is a press whose reply did not come, and `isUnclear` says that nobody
   * knows yet what became of it. The page then only asks, and never presses by itself.
   */
  const closings = new Map();
  let said = '';

  const isListedHere = (id) => list?.tickets?.some((ticket) => ticket.isLocal && ticket.number === id);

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
    for (const [id, { step, since }] of closings) {
      if (!(number > since)) continue;
      const isBack = step === 'closed' && isListedHere(id);
      if (isBack) said = `${id} is open again.`;
      if (step === 'undoing' || isBack) closings.delete(id);
    }
    drawRows();
    askTicketsLater(list.askAgainIn);
  }
  const askTicketsLater = askLater(async () => {
    if (!getLink()) return;
    await take(request(getLink().href));
    // A press that seemed lost can still arrive, and the list then lacks the ticket.
    const open = [...closings].filter(([id, { lost, isUnclear }]) => lost && (isUnclear || !isListedHere(id)));
    await Promise.all(open.map(([id]) => check(id)));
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

  const rowId = (number) => `ticket-row/${number}`;

  /** Draws, and keeps the focus in the row that had it. Safari gives a button that he clicks no focus, so `pressed` names its ticket. */
  function drawRows(pressed) {
    const { activeElement } = document;
    const id = activeElement.closest('.tickets li')?.id ?? (pressed && activeElement === document.body ? rowId(pressed) : '');
    draw();
    if (!id || document.activeElement !== document.body) return;
    const row = document.getElementById(id);
    (row?.querySelector('.undo, .close') ?? row?.querySelector('[tabindex]') ?? document.querySelector('.tickets > summary'))?.focus({ preventScroll: true });
  }

  const isNoReply = ({ status }) => status === 0 || status >= 500;

  /** Puts what the server said in the row, and says it. */
  function settle(number, next, pressed) {
    said = next.problem || (next.step === 'closed' ? `${number} is closed as ${next.state}.` : `${number} is open again as ${next.state}.`);
    closings.set(number, { ...next, since: asked });
    drawRows(pressed);
  }

  /** Sends what he presses to close a ticket or to take that back. */
  async function send(number, closing, link, body) {
    const from = closings.get(number);
    said = '';
    closings.set(number, { ...closing, lost: undefined, isUnclear: false, since: Infinity });
    drawRows(number);
    let next;
    try {
      const { state, undo, links } = await follow(link, body, AbortSignal.timeout(ANSWER_MS));
      const problem = undo && state !== body.state ? `You closed it as ${state} before, so this press changed nothing.` : '';
      next = undo ? { step: 'closed', state, undo, link: links.undo, ask: closing.ask, problem } : { ...closing, state };
    } catch (err) {
      next = isNoReply(err) ? { ...from, problem: 'No reply from the server, so this is perhaps not saved. You can press again.', lost: body, isUnclear: true }
        : { ...from, ...(err.status === 409 && { step: 'refused', undo: undefined, lost: undefined, isUnclear: false }), problem: `${err.message}.` };
    }
    settle(number, next, number);
    askTicketsLater(0);
  }

  /** Asks what became of a press whose reply did not come. What he pressed since then counts more than the answer. */
  async function check(number) {
    const closing = { ...closings.get(number) };
    closings.set(number, closing);
    const { ask, lost } = closing;
    const isUndo = lost.closedAt !== undefined;
    let next;
    try {
      const { state, isOpen, undo, links } = await request(ask.href);
      if (undo) {
        const problem = isUndo ? `${number} is still closed as ${state}. You can press again.` : '';
        next = { step: 'closed', state, undo, link: links.undo, ask, problem };
      } else if (!isOpen) next = { step: 'refused', problem: `${number} changed in between and is ${state} now.` };
      else if (isUndo) next = { ...closing, step: 'undoing', state, problem: '', lost: undefined };
      else next = { ...closing, isUnclear: false, problem: `Not closed: ${number} is ${state}. You can press again.` };
    } catch (err) {
      if (isNoReply(err)) throw err;
      next = { ...closing, isUnclear: false, problem: `${err.message}.` };
    }
    if (closings.get(number) !== closing) return;
    settle(number, next);
    if (!next.lost) askTicketsLater(0);
  }

  function toggleClosing({ number, links }) {
    said = '';
    if (closings.get(number)?.step === 'choosing') closings.delete(number);
    else closings.set(number, { step: 'choosing', link: links.close, ask: links.closing });
    drawRows(number);
  }

  /** Lets the closed tickets go when he closes the list. */
  function forgetClosed({ currentTarget }) {
    if (currentTarget.open) return;
    for (const [number, { step }] of closings) if (step === 'closed' || step === 'refused') closings.delete(number);
    said = '';
    draw();
  }

  /**
   * The tickets in the order of the server. While the form of one is open, or he closes one, no row moves and that ticket
   * stays, because a field that moves in the document loses the focus.
   */
  function arrange() {
    const all = list?.tickets ?? [];
    const open = [...talk.openTickets(), ...closings.keys()];
    const held = open.length || list === drawn ? [...rows.map(({ number }) => number), ...open] : [];
    const find = (tickets, number) => tickets.find((ticket) => ticket.number === number);
    rows = [...new Set([...held, ...all.map(({ number }) => number)])].flatMap((number) =>
      find(all, number) ?? (open.includes(number) ? { ...find(rows, number), number, links: {} } : []));
    drawn = list;
    return rows;
  }

  const ageOfList = () => (list?.readAt == null ? 0 : list.now - list.readAt + Date.now() - gotAt);

  /** What is wrong with the files on this Mac, in words. */
  const troubleHere = ({ trouble: why, damaged = [], conflicts = [], hidden = [] }) => [
    why,
    damaged.length ? `Cannot be read: ${names.format(damaged)}.` : '',
    ...conflicts.map(({ name, number }) => `A sync kept a second version of ${number}, which is not in the list: ${name}.`),
    hidden.length ? `${names.format(hidden)} in Linear ${hidden.length === 1 ? 'has' : 'have'} the number of a ticket on this Mac, so only Linear shows ${hidden.length === 1 ? 'it' : 'them'}.` : '',
  ].filter(Boolean).join(' ');

  /** What is wrong with Linear, in words. */
  function trouble({ problem, readAt }, age) {
    if (!problem) return failed;
    const from = readAt === null ? '' : ` This is from ${clockTime(readAt)}, ${duration(age)} ago.`;
    return {
      silent: `Linear does not answer.${from} The page tries again by itself.`,
      paused: `Linear asked for a pause until ${clockTime(problem.until)}.${from}`,
      refused: `Linear refuses the key.${from}`,
      unreadable: `The server cannot read the key.${from}`,
    }[problem.kind];
  }

  /** What stands in the place of a ticket that he closed, or that changed elsewhere while he did. */
  function ClosedTicket({ ticket: { number, title }, closing: { step, state, undo, link, problem } }) {
    const isUndoing = step === 'undoing';
    return html`
      <li id=${rowId(number)} class="gone">
        <div class="what" key="gone">
          <p tabindex="-1">${number} ${title}</p>
          <p class="facts">${undo ? html`<span>${`Closed as ${state}`}</span>` : null}${problem ? failedLine(problem) : null}</p>
        </div>
        ${undo ? html`<button type="button" key="undo" class="undo" aria-label=${isUndoing ? undefined : `Undo closing ${number}`} aria-disabled=${isUndoing}
          onClick=${() => { if (!isUndoing) send(number, { step: 'undoing', state, undo, link }, link, undo); }}>${isUndoing ? 'Undoing…' : 'Undo'}</button>` : null}
      </li>
    `;
  }

  /** The two ways to close a ticket. They have a line of their own, so that a second tap on the button hits neither. */
  function CloseChoice({ ticket: { number, state }, closing, ws }) {
    const isClosing = closing.step === 'closing';
    const pick = (to, label) => html`
      <button type="button" aria-disabled=${isClosing} onClick=${() => {
        if (!isClosing) send(number, { ...closing, step: 'closing', to, problem: '' }, closing.link, { number, state: to, was: state });
      }}>${isClosing && closing.to === to ? 'Closing…' : label}</button>
    `;
    return html`
      <div key="choice" class="closing" role="group" aria-label=${`Close ${number}`}>
        <p>${`Is ${number} done, or do you cancel it?`}${ws && ws.status !== 'done' ? ' Its work is open here. An open EA hears of it, or else the next one.' : ''}</p>
        ${pick('Done', 'Done')}
        ${pick('Canceled', 'Cancel ticket')}
      </div>
    `;
  }

  function Ticket({ ticket }) {
    const { number, title, url, state, isStarted, priority, due, isLocal, links } = ticket;
    const ws = workOf(number);
    const closing = closings.get(number);
    const isListed = list?.tickets?.some((ticket) => ticket.number === number);
    if (closing?.undo || (closing?.step === 'refused' && !isListed)) return html`<${ClosedTicket} ticket=${ticket} closing=${closing} />`;
    const isChoosing = ['choosing', 'closing'].includes(closing?.step);
    // While nobody knows whether it is closed, "Keep open" could do the opposite.
    const isUnclear = closing?.step === 'closing' || Boolean(closing?.isUnclear);
    const canClose = (links?.close || isChoosing) && !talk.openTickets().includes(number);
    return html`
      <li id=${rowId(number)}>
        <div class="what" key="what">
          <p>${url ? html`<a href=${url} target="_blank" rel="noreferrer">${number}</a>` : number} ${title}</p>
          <p class="facts">
            ${state ? html`<span class="status" data-status=${isStarted ? 'in-progress' : undefined}>${state}</span>` : null}
            ${isLocal && !list?.isLocal ? html`<span>On this Mac</span>` : null}
            ${priority ? html`<span>${priority}</span>` : null}
            ${due ? html`<span>${`Due ${dueDay(due)}`}</span>` : null}
            ${ws ? html`<span class="work">${ws.status === 'done' ? 'Done' : 'In work'}: <a href=${`#${encodeURIComponent(ws.id)}`}>${ws.name}</a></span>` : null}
          </p>
        </div>
        <${talk.TicketStart} key="start" number=${number} canStart=${Boolean(links?.start)} ws=${ws} isLocal=${isLocal} />
        ${canClose ? html`<button type="button" key="close" class="close" aria-label=${isChoosing ? `Keep ${number} open` : `Close ${number}`} aria-disabled=${isUnclear}
          onClick=${() => { if (!isUnclear) toggleClosing(ticket); }}>${isChoosing ? 'Keep open' : 'Close'}</button>` : null}
        ${canClose && isChoosing ? html`<${CloseChoice} key="choice" ticket=${ticket} closing=${closing} ws=${ws} />` : null}
        ${closing?.problem ? html`<p key="problem" class="closing">${failedLine(closing.problem)}</p>` : null}
      </li>
    `;
  }

  /** What there is to show, or nothing while there is no list. `count` is empty while it is not known. */
  function look() {
    if (!getLink()) list = null;
    const shown = arrange();
    if (!getLink() && !shown.length) return null;
    const here = list ? troubleHere(list) : '';
    // A repository that uses no tickets shows the list only while a file is in it.
    if (!getPlace() && !shown.length && !here) return null;
    const { teams = [], tickets: all = null, readAt, hasMore, isLocal } = list ?? {};
    const hasTeams = list === null || isLocal || teams.length > 0;
    // The files on this Mac come before the first answer of Linear.
    const isKnown = all !== null && (isLocal || !teams.length || readAt !== null);
    const isStale = Boolean(hasTeams && list?.problem);
    return {
      shown, isKnown, hasTeams, isStale, here,
      count: (hasTeams || shown.length) && isKnown ? `${all.length}${hasMore ? '+' : ''}` : '',
      late: isStale || list?.trouble ? html`<span class="delivery late">${isKnown ? 'Not up to date' : 'Not loaded'}</span>` : null,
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
    const { shown, isKnown, hasTeams, isStale, here, count, late } = seen;
    const { teams = [], links = {}, readAt = null, hasMore } = list ?? {};
    const age = ageOfList();
    const wrong = list && !list.isLocal && hasTeams ? trouble(list, age) : '';
    const line = !getLink() ? (wasLocal ? 'This repository uses no tickets on this Mac now.' : 'Linear is off here.')
      : !hasTeams ? 'No team is picked yet.'
      : list?.isLocal ? here ? '' : 'On this Mac and not done. Your EA keeps their state, and you can close one here.'
      : wrong ? ''
      : !list && getPlace() !== 'linear' ? 'Loading your tickets…'
      : readAt === null ? 'Loading your tickets from Linear…'
      : `Assigned to you and not done, in ${names.format(teams)}. Updated ${duration(age)} ago.`;
    const needsSettings = !hasTeams || ['refused', 'unreadable'].includes(list?.problem?.kind);
    return html`
      <details class="tickets" open=${open} onToggle=${(e) => { onToggle(e); forgetClosed(e); }}>
        <summary>
          <span>${count ? `Your tickets (${count})` : 'Your tickets'}</span>
          ${late}
        </summary>
        <div class="about">
          <p class="notes">${line}<span class="delivery late" role="status">${wrong}</span><span class="delivery late" role="status">${here}</span></p>
          ${needsSettings ? html`<a href=${links.settings.href}>Open Settings</a>` : null}
          ${(links.refresh && (isKnown || isStale)) || isPressed ? html`
            <button type="button" aria-disabled=${isPressed} onClick=${refresh}>${isPressed ? 'Asking Linear…' : isStale ? 'Try again' : 'Refresh'}</button>
          ` : null}
        </div>
        <p class="sr-only" role="status">${said}</p>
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
        const isNew = Boolean(ticket?.isLocal) || isFresh(age);
        const differs = difference(ws, ticket, ticket?.isLocal ? 0 : age);
        return html`
          <li key=${number} class=${differs ? 'differs' : undefined}>
            ${ticket?.url ? html`<a href=${ticket.url} target="_blank" rel="noreferrer">${number}</a>` : html`<span class="number">${number}</span>`}
            <span class="status" data-status=${isNew ? MARKS[ticket?.type] : undefined}><span>${
              ticket ? `${isNew ? '' : 'was '}${ticket.state}` : !list ? (getPlace() === 'linear' ? 'Asking Linear…' : 'Reading…') : !list.isLocal && !list.teams.length ? 'No team is picked yet' : list.isAsking ? 'Asking Linear…' : 'State not known'}</span></span>
            ${differs && !ticket.isLocal ? html`<${talk.DraftUpdate} ws=${ws} number=${number} />` : null}
            <p>${differs ? html`<span>${differs}</span> ` : null}${
              ticket && !ticket.isLocal ? html`<span class="age">${!isNew ? `at ${clockTime(list.readAt)}` : age < 60_000 ? 'just now' : `${duration(age)} ago`}</span>` : null}</p>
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
    /** Follows a new view, which has the link only while there can be tickets. */
    follow() {
      // A list that waits for a change elsewhere plans no request, and the page can have missed the news of that change.
      if (getLink() && (list?.askAgainIn === undefined || getNamed().join() !== named)) askTicketsLater(0);
    },
    ask: () => askTicketsLater(0),
  };
}
