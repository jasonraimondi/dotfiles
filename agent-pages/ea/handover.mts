// Hands the desk of a full EA to a fresh one. The outcome file of a handover says which of the two has the desk.
import { closeSync, existsSync, fsyncSync, linkSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { HttpError, isRecord } from '../http.mts';
import { dirId } from '../store.mts';
import { shellQuote } from '../unread.mts';
import { matchesWaiter, processStart } from '../waiter.mts';
import { eaOf } from './memory.mts';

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
  /** The terminal of the fresh EA, once Herdr told it. */
  to?: string;
};

export type Outcome = {
  h: number;
  outcome: 'taken' | 'called off';
  at: string;
  from: Holder;
  own: boolean;
  /** Whether the EA had offered the desk, or was only asked to. */
  offered: boolean;
  /** The EA that took the desk. */
  to?: Holder;
  why?: string;
  /** Neither of the two is left, so the page starts another EA. */
  lost?: true;
};

/** A file of a handover that is there and does not say what it should, so nobody can tell who has the desk. */
class Damaged extends HttpError {
  path: string;
  constructor(path: string) {
    super(409, `the file ${path} cannot be read, so it is not known who has this desk`);
    this.path = path;
  }
}

const handoverPath = (dir: string) => join(dir, 'handover.json');
const OUTCOME = /^handover\.(\d+)\.outcome$/;

function read(path: string): Record<string, unknown> | null {
  try {
    const saved: unknown = JSON.parse(readFileSync(path, 'utf8'));
    if (isRecord(saved) && Number.isInteger(saved.h) && isRecord(saved.from)) return saved;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
  }
  throw new Damaged(path);
}

export const readHandover = (dir: string) => read(handoverPath(dir)) as Handover | null;

function readOutcome(path: string): Outcome {
  const end = read(path) as Outcome | null;
  const isWhole = end?.outcome === 'called off' || (end?.outcome === 'taken' && Number.isInteger(end.to?.pid));
  if (!isWhole) throw new Damaged(path);
  return end;
}

/** Writes a file that is whole on the disk before `place` gives it its name, so that no loss of power leaves an empty one. */
function writeWhole(path: string, value: unknown, place: (own: string, path: string) => void): void {
  const own = `${path}.${process.pid}.tmp`;
  const file = openSync(own, 'w');
  try {
    writeFileSync(file, JSON.stringify(value));
    fsyncSync(file);
  } finally {
    closeSync(file);
  }
  try {
    place(own, path);
  } finally {
    rmSync(own, { force: true });
  }
}

export const writeHandover = (dir: string, hand: Handover) => writeWhole(handoverPath(dir), hand, renameSync);

export function updateHandover(dir: string, h: number, more: Partial<Handover>): void {
  const hand = readHandover(dir);
  if (hand?.h === h) writeHandover(dir, { ...hand, ...more });
}

/** How each handover of a desk ended, the first one first. */
export function outcomesOf(dir: string): Outcome[] {
  return readdirSync(dir).filter((f) => OUTCOME.test(f)).map((f) => readOutcome(join(dir, f))).sort((a, b) => a.h - b.h);
}

export const takenOf = (dir: string) => outcomesOf(dir).filter(({ outcome }) => outcome === 'taken');

/** The newest handover of a desk, and how it ended if it did. */
export function handoverOf(dir: string): { hand: Handover; end: Outcome | undefined } | null {
  const hand = readHandover(dir);
  return hand && { hand, end: outcomesOf(dir).find(({ h }) => h === hand.h) };
}

/** The file that keeps anyone from telling who has a desk, if there is one. */
export function damageOf(dir: string): string | undefined {
  try {
    handoverOf(dir);
    outcomesOf(dir);
    return undefined;
  } catch (err) {
    if (err instanceof Damaged) return err.path;
    throw err;
  }
}

/** Ends a handover, unless it has ended. Gives the outcome that holds, which can be that of another process. */
export function settle(dir: string, { h, from, own, offeredAt }: Handover, end: Pick<Outcome, 'outcome' | 'to' | 'why' | 'lost'>): Outcome {
  const path = join(dir, `handover.${h}.outcome`);
  try {
    writeWhole(path, { h, at: new Date().toISOString(), from, own, offered: Boolean(offeredAt), ...end }, linkSync);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
  }
  return readOutcome(path);
}

/**
 * What happened once in a handover: the EA was `told` of the request, or `heard` that it was called off. The EA that has
 * the desk since has `said` something on it. The terminal of the EA that lost the desk has `ended`.
 */
type Mark = 'told' | 'heard' | 'said' | 'ended';
const markPath = (dir: string, h: number, mark: Mark) => join(dir, `handover.${h}.${mark}`);
export const isMarked = (dir: string, h: number, mark: Mark) => existsSync(markPath(dir, h, mark));

/** Sets a mark. True for the one that set it. */
export function setMark(dir: string, h: number, mark: Mark): boolean {
  try {
    writeFileSync(markPath(dir, h, mark), '', { flag: 'wx' });
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw err;
  }
}

/** What the page gives an EA that it starts for a handover. The shell adds the process number, so that no agent the EA starts passes for it. */
export const startOf = (desk: string, h: number) => `${desk}-${h}`;

/** An agent that runs a command on a desk. An agent of another kind than Claude Code has no process number. */
export class Caller {
  #pid: number | undefined;
  #start: string | undefined;
  /** A `wait` asks often, and each answer costs a `ps`. */
  #known = new Map<string, boolean>();

  /** `start` is the `EA_HANDOVER` of the agent. */
  constructor(pid: number | undefined, start?: string) {
    this.#pid = pid;
    this.#start = start;
  }

  /** Whether this is that process, or can be. */
  is({ pid, at }: Holder): boolean {
    if (pid !== this.#pid) return false;
    const known = this.#known.get(at) ?? matchesWaiter(pid, at) !== false;
    this.#known.set(at, known);
    return known;
  }

  /** Whether the page started this process to take a desk in handover `h`. */
  cameFor(dir: string, h: number): boolean {
    return this.#start === `${startOf(dirId(dir), h)}:${this.#pid}`;
  }

  /** Whether that is so for this process, or for the one that it comes from. */
  belongsTo(dir: string, h: number): boolean {
    return this.#start?.startsWith(`${startOf(dirId(dir), h)}:`) ?? false;
  }

  /** The caller as the EA that takes a desk now. */
  holder(terminal: string | undefined): Holder {
    // When the clock was set back since the start, a time before it would tell of another process.
    const at = Math.max(Date.now(), processStart(this.#pid!) ?? 0);
    return { pid: this.#pid!, at: new Date(at).toISOString(), terminal: terminal ?? '' };
  }
}

export const isSameAgent = (ea: { pid?: number; terminal?: string } | null, { pid, terminal }: Holder) =>
  ea?.pid === pid && ea.terminal === terminal;

const isGone = ({ pid, at }: Holder) => matchesWaiter(pid, at) === false;

/**
 * What an agent may do on a desk. `free`: all. `asked`: all, but it is to hand over. `replaced`: it was asked, and
 * another session took the desk since. `watching`: it offered the desk and waits for the outcome. `taking`: its first
 * wait takes the desk. `closed`: a handover of others runs. `out`: it handed the desk over. `stopped`: it came to take
 * the desk and did not get it.
 */
export type Place = 'free' | 'asked' | 'replaced' | 'watching' | 'taking' | 'closed' | 'out' | 'stopped';

function locate(dir: string, caller: Caller): Place {
  const now = handoverOf(dir);
  const ends = outcomesOf(dir);
  if (ends.some(({ outcome, from }) => outcome === 'taken' && caller.is(from))) return 'out';
  if (ends.some(({ h, to }) => (to ? caller.cameFor(dir, h) && !caller.is(to) : caller.belongsTo(dir, h)))) return 'stopped';
  if (!now) return 'free';
  const { hand, end } = now;
  if (!end) {
    const isFrom = caller.is(hand.from);
    if (!hand.offeredAt && isFrom) return takerAfter(dir, hand.from) ? 'replaced' : 'asked';
    if (!hand.offeredAt) return 'free';
    if (isFrom) return 'watching';
    return caller.cameFor(dir, hand.h) ? 'taking' : 'closed';
  }
  // The fresh EA has the desk, but it waits there only once the wait of the old one has left.
  const isArriving = end.to && isSameAgent(eaOf(dir), end.from) && !isGone(end.to);
  return isArriving && !caller.is(end.to!) ? 'closed' : 'free';
}

/** The place of an agent, or `damaged` when nobody can tell. */
export function placeOf(dir: string, caller: Caller): Place | 'damaged' {
  try {
    return locate(dir, caller);
  } catch (err) {
    if (err instanceof Damaged) return 'damaged';
    throw err;
  }
}

const REFUSALS: Partial<Record<Place, string>> = {
  replaced: 'another session has this desk now, so do nothing on it or for its work, and start no ea-page wait',
  watching: 'you offered this desk to a fresh EA, so do nothing on it until ea-page wait prints the outcome',
  taking: 'this desk is not yours yet: read the note that ea-page next names, then run ea-page wait, which takes the desk',
  closed: 'this desk is being handed to a fresh EA, so nobody else may act on it now',
  out: 'you handed this desk to a fresh EA, so you are out of it',
  stopped: 'the handover to you is over, and the desk is not yours',
};

/** Why an agent may not act on a desk now, or undefined when it may. */
export function refusalFor(dir: string, caller: Caller): string | undefined {
  try {
    return REFUSALS[locate(dir, caller)];
  } catch (err) {
    if (err instanceof Damaged) return err.message;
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
  if (!setMark(dir, hand.h, 'told')) return null;
  return { handover: { askedAt: hand.askedAt, tokens: hand.tokens }, howToAnswer: howToHandOver(dir, hand) };
}

/** Takes the desk for the fresh EA, unless it is not the one or came too late. */
export function takeDesk(dir: string, caller: Caller, terminal: string | undefined): void {
  if (placeOf(dir, caller) === 'taking') settle(dir, readHandover(dir)!, { outcome: 'taken', to: caller.holder(terminal) });
}

/** The session that took a desk after the handover of `from` was called off, if it can still run. */
function takerAfter(dir: string, from: Holder): string | undefined {
  const ea = eaOf(dir);
  if (!ea || ea.pid === from.pid || (ea.pid && matchesWaiter(ea.pid, ea.at) === false)) return undefined;
  return `another session${ea.terminal ? ` (${ea.terminal})` : ''} has this desk now`;
}

/** The same for the agent that was asked in that handover, and undefined for any other. */
export function takerFrom(dir: string, caller: Caller): string | undefined {
  const { hand, end } = handoverOf(dir) ?? {};
  return hand && end?.outcome === 'called off' && caller.is(hand.from) ? takerAfter(dir, hand.from) : undefined;
}

/** What a `wait` prints in place of a submission, once a handover has ended for the agent that waits. */
export function claimOutcome(dir: string, caller: Caller): Record<string, unknown> | null {
  const desk = shellQuote(dir);
  const place = placeOf(dir, caller);
  if (place === 'damaged') return null;
  if (place === 'out') {
    return {
      handover: { outcome: 'taken' },
      howToAnswer: 'A fresh EA has taken this desk over, so you are out of it. Do nothing more on the desk or for its work, start no ea-page wait, and end your turn. If the page started this terminal, it ends it. If not, the page asks the user to close it, or closes it itself when he has set that.',
    };
  }
  if (place === 'stopped') {
    const { why = 'another EA took the desk' } = outcomesOf(dir).find(({ h }) => caller.belongsTo(dir, h))!;
    return {
      handover: { outcome: 'called off', why },
      howToAnswer: `The handover to you is over: ${why}. Another EA goes on, and the desk is not yours. Do nothing on the desk or for its work, start no ea-page wait, and end your turn.`,
    };
  }
  const { hand, end } = handoverOf(dir) ?? {};
  if (!hand || end?.outcome !== 'called off' || !caller.is(hand.from)) return null;
  const { h, offered, why } = end;
  const taker = takerAfter(dir, hand.from);
  if (!(taker || offered || isMarked(dir, h, 'told')) || !setMark(dir, h, 'heard')) return null;
  return {
    handover: { outcome: 'called off', why },
    howToAnswer: `The handover was called off: ${why}. ${taker
      ? `${taker[0].toUpperCase()}${taker.slice(1)}. Do nothing more on the desk or for its work, start no ea-page wait, and end your turn.`
      : `The desk is still yours, so go on as before: run ea-page next ${desk}, and run ea-page wait ${desk} in the background again.${offered ? ' Tell the user on the desk that the handover failed, and why. You are not asked again.' : ''}`}`,
  };
}

/** What a `wait` prints now, or null when there is nothing yet. It throws when the agent may not wait on the desk. */
export function claimInPlace(dir: string, caller: Caller, claim: () => object | null): object | null {
  // In this order, because the handover can end between the two.
  const place = placeOf(dir, caller);
  const outcome = claimOutcome(dir, caller);
  if (outcome || place === 'watching' || place === 'damaged') return outcome;
  const refusal = refusalFor(dir, caller);
  if (refusal) throw new Error(refusal);
  return claim();
}

/** What `ea-page next` says of a handover. `alone` leaves out all other lines, because their work is not for this agent now. */
export function nextOfHandover(dir: string, caller: Caller): { alone: boolean; lines: string[] } {
  const place = placeOf(dir, caller);
  const desk = shellQuote(dir);
  const alone = (line: string) => ({ alone: true, lines: [line] });
  const beside = (...lines: string[]) => ({ alone: false, lines });
  switch (place) {
    case 'asked':
      return beside(`do hand this desk over: ${howToHandOver(dir, readHandover(dir)!)}`);
    case 'watching':
      return alone(`wait for the outcome of your handover: run ea-page wait ${desk} in the background if none runs, and do nothing else`);
    case 'taking':
      return alone(`do take this desk over: read ${readHandover(dir)!.note}, then run ea-page wait ${desk} in the background, which takes the desk. Start it once only, and run ea-page next ${desk} until it no longer prints this line. Do nothing else before that`);
    case 'replaced':
      return alone(`note ${refusalFor(dir, caller)}`);
    case 'closed':
    case 'out':
    case 'stopped':
    case 'damaged':
      return alone(`note ${refusalFor(dir, caller)}: do nothing on it`);
  }
  const { hand, end } = handoverOf(dir) ?? {};
  if (!hand || !end) return beside();
  if (end.outcome === 'called off' && caller.is(hand.from)) {
    const taker = takerAfter(dir, hand.from);
    return taker ? alone(`note ${taker}: do nothing on it`) : beside(`note the handover was called off: ${end.why}. The desk is still yours`);
  }
  const isNext = end.to ? caller.is(end.to) || isGone(end.to) : end.lost;
  const isNew = isNext && hand.note && !isMarked(dir, hand.h, 'said');
  return beside(...(isNew ? [`do reply on the desk that you took it over, once you have read the note of the EA before you: ${hand.note}`] : []));
}
