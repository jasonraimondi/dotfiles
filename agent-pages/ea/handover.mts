// Hands the desk of a full EA to a fresh one. The outcome file of a handover says which of the two has the desk.
import { linkSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isRecord } from '../http.mts';
import { readJson, writeJson } from '../store.mts';
import { shellQuote } from '../unread.mts';
import { matchesWaiter } from '../waiter.mts';

/** An agent on a desk: its process, a time at which that ran, and its terminal. */
export type Holder = { pid: number; at: string; terminal: string };

/** `handover.json`, which only the server writes. */
export type Handover = {
  h: number;
  from: Holder;
  /** Whether the page started the EA that hands over. */
  own: boolean;
  tokens: number;
  askedAt: string;
  note?: string;
  offeredAt?: string;
  launchedAt?: string;
  /** The terminal of the fresh EA. */
  to?: string;
  /** When a fresh EA that came too late was seen to be gone. */
  stoppedAt?: string;
  /** When the EA that has the desk now first wrote on it. */
  saidAt?: string;
  /** When the terminal of the EA that lost the desk was seen to be gone. */
  endedAt?: string;
};

export type Outcome = {
  h: number;
  outcome: 'taken' | 'called off';
  at: string;
  from: Holder;
  /** Whether the EA had offered the desk, or was only asked to. */
  offered: boolean;
  why?: string;
  /** Neither of the two is left, so the page starts another EA. */
  lost?: true;
};

const handoverPath = (dir: string) => join(dir, 'handover.json');
const OUTCOME = /^handover\.(\d+)\.outcome$/;

export function readHandover(dir: string): Handover | null {
  const saved = readJson(handoverPath(dir));
  return isRecord(saved) && Number.isInteger(saved.h) && isRecord(saved.from) ? saved as Handover : null;
}

export const writeHandover = (dir: string, hand: Handover) => writeJson(handoverPath(dir), hand);

/** Adds to what is there now, because a write on the desk can come while Herdr is asked. */
export function updateHandover(dir: string, h: number, more: Partial<Handover>): void {
  const hand = readHandover(dir);
  if (hand?.h === h) writeHandover(dir, { ...hand, ...more });
}

/** How each handover of a desk ended, the first one first. */
export function outcomesOf(dir: string): Outcome[] {
  return readdirSync(dir)
    .filter((f) => OUTCOME.test(f))
    .map((f) => readJson(join(dir, f)) as Outcome)
    .sort((a, b) => a.h - b.h);
}

export const lastTaken = (dir: string) => outcomesOf(dir).findLast(({ outcome }) => outcome === 'taken');

/** The newest handover of a desk, and how it ended if it did. */
export function handoverOf(dir: string): { hand: Handover; end: Outcome | undefined } | null {
  const hand = readHandover(dir);
  return hand && { hand, end: outcomesOf(dir).find(({ h }) => h === hand.h) };
}

/** Whether a handover was offered and has no outcome yet, which is when nobody may act on the desk. */
export function isOffered(dir: string): boolean {
  const now = handoverOf(dir);
  return Boolean(now?.hand.offeredAt && !now.end);
}

/** Ends a handover, unless it has ended. Gives the outcome that holds, which can be that of another process. */
export function settle(dir: string, { h, from, offeredAt }: Handover, end: Pick<Outcome, 'outcome' | 'why' | 'lost'>): Outcome {
  const path = join(dir, `handover.${h}.outcome`);
  const own = `${path}.${process.pid}.tmp`;
  writeFileSync(own, JSON.stringify({ h, at: new Date().toISOString(), from, offered: Boolean(offeredAt), ...end }));
  try {
    linkSync(own, path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
  } finally {
    rmSync(own, { force: true });
  }
  return readJson(path) as Outcome;
}

/** An agent that runs a command on a desk. An agent of another kind than Claude Code has no process number. */
export class Caller {
  terminal: string | undefined;
  #pid: number | undefined;
  /** A `wait` asks often, and each answer costs a `ps`. */
  #known = new Map<string, boolean>();

  constructor(pid: number | undefined, terminal: string | undefined) {
    this.#pid = pid;
    this.terminal = terminal;
  }

  /** Whether this is that process, or can be. */
  is({ pid, at }: Holder): boolean {
    if (pid !== this.#pid) return false;
    const known = this.#known.get(at) ?? matchesWaiter(pid, at) !== false;
    this.#known.set(at, known);
    return known;
  }
}

/**
 * What an agent may do on a desk. `free`: all. `asked`: all, but it is to hand over. `watching`: it offered the desk
 * and waits for the outcome. `taking`: its first wait takes the desk. `unclear`: it can be the fresh EA, but the
 * server does not know the terminal yet. `closed`: a handover of others runs. `out`: it handed the desk over.
 * `stopped`: it came to take the desk and was too late.
 */
export type Place = 'free' | 'asked' | 'watching' | 'taking' | 'unclear' | 'closed' | 'out' | 'stopped';

export function placeOf(dir: string, caller: Caller): Place {
  if (outcomesOf(dir).some(({ outcome, from }) => outcome === 'taken' && caller.is(from))) return 'out';
  const now = handoverOf(dir);
  if (!now) return 'free';
  const { hand, end } = now;
  const isFrom = caller.is(hand.from);
  if (end) {
    const mayBeFresh = hand.to === undefined ? !isFrom : hand.to === caller.terminal;
    return end.outcome === 'called off' && hand.launchedAt && !hand.stoppedAt && mayBeFresh ? 'stopped' : 'free';
  }
  if (!hand.offeredAt) return isFrom ? 'asked' : 'free';
  if (isFrom) return 'watching';
  if (hand.to === undefined) return hand.launchedAt ? 'unclear' : 'closed';
  return hand.to === caller.terminal ? 'taking' : 'closed';
}

const REFUSALS: Partial<Record<Place, string>> = {
  watching: 'you offered this desk to a fresh EA, so do nothing on it until ea-page wait prints the outcome',
  taking: 'this desk is not yours yet: read the note that ea-page next names, then run ea-page wait, which takes the desk',
  unclear: 'the desk is being handed to a fresh EA, so nobody else may act on it now',
  closed: 'the desk is being handed to a fresh EA, so nobody else may act on it now',
  out: 'you handed this desk to a fresh EA, so you are out of it',
  stopped: 'the handover to you was called off, so the desk is not yours',
};

/** Why an agent may not act on a desk now, or undefined when it may. */
export const refusalFor = (dir: string, caller: Caller): string | undefined => REFUSALS[placeOf(dir, caller)];

/** Whether this is the first to ask for a mark of a handover. */
function isFirst(dir: string, h: number, mark: 'told' | 'heard'): boolean {
  try {
    writeFileSync(join(dir, `handover.${h}.${mark}`), '', { flag: 'wx' });
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw err;
  }
}

const about = (tokens: number) => (Math.round(tokens / 1000) * 1000).toLocaleString('en');

const howToHandOver = (dir: string, { tokens }: Handover) => {
  const desk = shellQuote(dir);
  return `Your memory is full (about ${about(tokens)} tokens), so the page asks you to hand this desk over to a fresh EA. This is no message of the user. From now on start no new helper, also not for a new request: answer him yourself, and say that the next EA starts it. Stop no helper to get done sooner. Keep ea-page wait ${desk} running in the background, and answer what comes. When all that you started has ended (subagents, background commands, terminals): (1) Write a handoff note to the notebook with the handoff skill. It has to hold all that the next EA needs: each workstream, what he authorized, what is not done. (2) Check what the page cannot see: that nothing detached still runs, such as a nohup process, a terminal started with --no-parent, or a cloud task. (3) Run in the foreground: ea-page handover ${desk} <note>. It stops your wait, which then ends with code 143, and it refuses while something still runs. (4) Run ea-page wait ${desk} in the background again. It prints the outcome. Until then do nothing, on the desk or outside it: no brief, no reply, no message, no commit, no push.`;
};

/** Takes the request to hand over, which only a `wait` of the EA that was measured gets, and one time only. */
export function claimHandover(dir: string, caller: Caller): Record<string, unknown> | null {
  if (placeOf(dir, caller) !== 'asked') return null;
  const hand = readHandover(dir)!;
  if (!isFirst(dir, hand.h, 'told')) return null;
  return { handover: { askedAt: hand.askedAt, tokens: hand.tokens }, howToAnswer: howToHandOver(dir, hand) };
}

/** Takes the desk for the fresh EA. False when it is not the one, or came too late. */
export function takeDesk(dir: string, caller: Caller): boolean {
  return placeOf(dir, caller) === 'taking' && settle(dir, readHandover(dir)!, { outcome: 'taken' }).outcome === 'taken';
}

/** What a `wait` prints in place of a submission, once a handover has ended for the agent that waits. */
export function claimOutcome(dir: string, caller: Caller): Record<string, unknown> | null {
  const desk = shellQuote(dir);
  const place = placeOf(dir, caller);
  if (place === 'out') {
    return {
      handover: { outcome: 'taken' },
      howToAnswer: 'A fresh EA has taken this desk over, so you are out of it. Do nothing more on the desk or for its work, start no ea-page wait, and end your turn. If the page started this terminal, it ends it. If not, the page asks the user to close it.',
    };
  }
  const now = handoverOf(dir);
  if (now?.end?.outcome !== 'called off') return null;
  const { why, offered } = now.end;
  if (place === 'stopped') {
    return {
      handover: { outcome: 'called off', why },
      howToAnswer: `The handover to you was called off: ${why}. The EA before you goes on, and the desk is not yours. Do nothing on the desk or for its work, start no ea-page wait, and end your turn.`,
    };
  }
  if (!caller.is(now.hand.from) || !(offered || readdirSync(dir).includes(`handover.${now.hand.h}.told`))) return null;
  if (!isFirst(dir, now.hand.h, 'heard')) return null;
  return {
    handover: { outcome: 'called off', why },
    howToAnswer: `The handover was called off: ${why}. The desk is still yours, so go on as before: run ea-page next ${desk}, and run ea-page wait ${desk} in the background again.${offered ? ' Tell the user on the desk that the handover failed, and why. You are not asked again.' : ''}`,
  };
}

/** What `ea-page next` says of a handover. `alone` leaves out all other lines, because their work is not for this agent now. */
export function nextOfHandover(dir: string, caller: Caller): { alone: boolean; lines: string[] } {
  const now = handoverOf(dir);
  const place = placeOf(dir, caller);
  const desk = shellQuote(dir);
  const alone = (line: string) => ({ alone: true, lines: [line] });
  switch (place) {
    case 'asked':
      return { alone: false, lines: [`do hand this desk over: ${howToHandOver(dir, now!.hand)}`] };
    case 'watching':
      return alone(`wait for the outcome of your handover: run ea-page wait ${desk} in the background if none runs, and do nothing else`);
    case 'taking':
    case 'unclear':
      return alone(`do take this desk over: read ${now!.hand.note}, then run ea-page wait ${desk} in the background, which takes the desk. Then run ea-page next ${desk} again, which shows whether the desk is yours. Do nothing else before that`);
    case 'closed':
      return alone('note this desk is being handed to a fresh EA: do nothing on it, and leave it to that one');
    case 'out':
    case 'stopped':
      return alone(`note ${REFUSALS[place]}: do nothing on it`);
  }
  if (!now?.end) return { alone: false, lines: [] };
  const { hand, end } = now;
  if (end.outcome === 'called off' && caller.is(hand.from)) {
    return { alone: false, lines: [`note the handover was called off: ${end.why}. The desk is still yours`] };
  }
  const isNew = (end.outcome === 'taken' || end.lost) && hand.note && !hand.saidAt;
  return {
    alone: false,
    lines: isNew ? [`do reply on the desk that you took it over, once you have read the note of the EA before you: ${hand.note}`] : [],
  };
}
