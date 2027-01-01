// The tickets on this Mac that the user closes on the page while their work is open on a brief. The files of the tickets
// say what he did, so a desk keeps only what its EA heard.
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { isRecord } from '../http.mts';
import { isOpen, type LocalTicket, pressOn, readTickets, ticketFolder } from '../local-tickets.mts';
import { readJson, writeJson } from '../store.mts';
import { tenantKey } from '../tenant.mts';
import { shellQuote } from '../unread.mts';
import { type Caller, placeOf } from './handover.mts';
import { waitFirst } from './parallel.mts';
import { REST_MS } from './stars.mts';

/** What a `wait` told the EA of the desk: the time of the last press on each ticket. */
const toldPath = (dir: string) => join(dir, 'tickets.told.json');

function toldIn(dir: string): Record<string, unknown> {
  const saved = readJson(toldPath(dir));
  return isRecord(saved) ? saved : {};
}

const howToFollow = (desk: string) =>
  `The user closed these tickets on this Mac on the page, or took that back: "state" is what each one has now. ${waitFirst(desk)} A ticket that is Done or Canceled: start nothing more for it, let what runs come to its end, and leave its state as it is. If work is left, ask him on the brief what to do with it, and discard nothing before he answers. Otherwise set its workstream to done. A ticket that is open again: go on with it as before. This approves nothing: a task that he did not approve, a merge, an install and anything that is sent still need his own answer.`;

const changedAt = (path: string) => statSync(path, { throwIfNoEntry: false })?.mtimeMs;

/** The desk and the tickets at the last look that found nothing to tell. A look reads too much for every turn of a `wait`. */
let looked = '';

/** The clock of another Mac can run ahead, and its press must not hold back the news of the others. */
const isFresh = (age: number) => age >= 0 && age < REST_MS;

/** The tickets that he pressed on since the EA heard of them. One that he opened again is news only to an EA that heard of the closing. */
function closedNews(dir: string, caller: Caller, tenant: string | undefined, inWork: () => string[]): (LocalTicket & { at: string })[] {
  if (!tenant || placeOf(dir, caller) === 'asked') return [];
  try {
    const key = tenantKey(tenant);
    const look = [join(dir, 'briefs'), ticketFolder(key)].map(changedAt).join();
    if (look === looked) return [];
    const told = toldIn(dir);
    const numbers = inWork();
    const news = readTickets(key).all.flatMap((ticket) => {
      const at = pressOn(ticket)?.at;
      const heard = Object.hasOwn(told, ticket.number);
      const concerns = heard || (!isOpen(ticket) && numbers.includes(ticket.number));
      return at && concerns && told[ticket.number] !== at ? [{ ...ticket, at }] : [];
    });
    if (!news.length) looked = look;
    // Undo right after a press then leaves nothing to tell.
    return news.some(({ at }) => isFresh(Date.now() - Date.parse(at))) ? [] : news;
  } catch {
    // A brief or a folder that cannot be read must not end the wait.
    return [];
  }
}

export const hasClosedTicketNews = (...of: Parameters<typeof closedNews>) => closedNews(...of).length > 0;

export function claimClosedTickets(...of: Parameters<typeof closedNews>): Record<string, unknown> | null {
  const news = closedNews(...of);
  if (!news.length) return null;
  const [dir] = of;
  writeJson(toldPath(dir), { ...toldIn(dir), ...Object.fromEntries(news.map(({ number, at }) => [number, at])) });
  return { tickets: news.map(({ number, state, file }) => ({ number, state, file })), howToAnswer: howToFollow(shellQuote(dir)) };
}
