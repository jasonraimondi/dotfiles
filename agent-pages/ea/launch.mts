// Starts one EA in Herdr for a desk that has none, and ends an EA that it started after a quiet day.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { type AgentPane, which } from '../hosts.mts';
import { HttpError, isRecord } from '../http.mts';
import { dirId, home, readJson, writeJson } from '../store.mts';
import { tenantName, tenantOf } from '../tenant.mts';
import { shellQuote } from '../unread.mts';
import { formatWaiter, liveWaiters, matchesWaiter } from '../waiter.mts';
import {
  type Handover, handoverOf, type Holder, isOffered, lastTaken, type Outcome, outcomesOf, readHandover, settle, updateHandover, writeHandover,
} from './handover.mts';
import { eaOf, type Memory, readMemory } from './memory.mts';

/** Runs a program and gives what it printed. `code` is null when it did not run or did not end in time. */
export type Exec = (bin: string, args: string[]) => Promise<{ code: number | null; stdout: string; stderr: string }>;

const HC_TIMEOUT_MS = 10_000;
/** How long the shell that starts Claude Code can show before it. */
const SHELL_MS = 60_000;
const SLOW_START_MS = 2 * 60_000;
/** How long the EA gets to save its notes and agree to end. */
const AGREE_MS = 60 * 60_000;
const KILL_MS = 15_000;
const NOT_FOUND = 3;
/** How long the tabs of a desk share one look, so that many open tabs do not run many `hc`. */
const FRESH_MS = 2_000;
/** How long after its last act on a desk a terminal still counts as its EA. After that it does only while its agent works or asks. */
const SEEN_MS = 24 * 60 * 60_000;
/** The size of the memory from which an EA hands its desk over. */
const FULL_TOKENS = 250_000;
/** How long a handover waits for its next step before it is called off. */
const STEP_MS = 10 * 60_000;
/** How long after a handover the next one can begin. */
const REST_MS = 60 * 60_000;
/** How long Herdr can need to drop the record of a `wait` that was stopped. */
const SETTLE_MS = 10_000;
/** How long the page tells of a handover that is over. */
const NEWS_MS = 24 * 60 * 60_000;
/** How many terminals Herdr is asked about at once. */
const ASK_AT_ONCE = 4;
/** The states of a record of work that is over. */
const OVER = new Set(['idle', 'done', 'error']);
const SHELLS = new Set(['zsh', 'bash', 'sh', 'fish', 'nu', 'dash', 'ksh', 'login']);

export const execHerdr: Exec = (bin, args) =>
  new Promise((resolve) => {
    execFile(bin, args, { timeout: HC_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : null) : 0, stdout, stderr });
    });
  });

export type LaunchDesk = { dir: string; tenant?: string; agentPane?: AgentPane };

/** What the server keeps in a desk about the last EA that it started there. */
type Launch = {
  at: string;
  terminal?: string;
  /** When it was first seen to wait for messages. */
  upAt?: string;
  error?: string;
  askedAt?: string;
  closedAt?: string;
};

type State = 'waiting' | 'working' | 'stuck' | 'starting' | 'handover' | 'failed' | 'none' | 'refused' | 'unknown';
export type EaState = {
  state: State;
  text: string;
  /** Whether the user can ask for a start now. */
  canStart: boolean;
  askAgainIn: number;
  /** The terminal of the EA that this tells of, when it is known. */
  terminal?: string;
};

/** What the page tells of a handover beside the state of the EA. */
export type HandoverNews =
  | { state: 'asked'; tokens: number; isLate: boolean }
  | { state: 'cannot'; tokens: number; why: string }
  | { state: 'taken'; at: string; isSilent: boolean; close?: string }
  | { state: 'failed'; at: string; why: string; offered: boolean; lost: boolean };

type Terminal = {
  address: string;
  status: string | null;
  program: string | null;
  labels: Record<string, unknown>;
  /** What still runs in it. A record that this file does not understand counts as one. */
  running: string[];
};

const launchPath = (dir: string) => join(dir, 'ea.json');
const askPath = (dir: string) => join(dir, 'close.json');
const toldPath = (dir: string) => join(dir, 'close.told.json');
const isOwnFile = (name: string) => ['ea.json', 'close.json', 'close.told.json'].includes(name) || name.startsWith('handover.');

/** What `ea.json` holds, or null when it is missing or damaged. */
function readLaunch(dir: string): Launch | null {
  const saved = readJson(launchPath(dir));
  return isRecord(saved) && typeof saved.at === 'string' && Number.isFinite(Date.parse(saved.at)) ? saved as Launch : null;
}

const panesOf = (dir: string) => join(home(), 'panes', dirId(dir));

/** Remembers that an agent in `pane` worked on a desk, and when. Only an act on the desk calls this, never a look. An EA can take over a desk without a push of a brief. */
export function recordPane(dir: string, pane: AgentPane | null | undefined): void {
  if (pane) writeJson(join(panesOf(dir), `${encodeURIComponent(`${pane.host}:${pane.id}`)}.json`), pane);
}

type SeenPane = { pane: AgentPane; at: number; forget(): void };

/** The terminals whose agents worked on a desk, the last one first. */
function seenPanes({ dir, agentPane }: LaunchDesk): SeenPane[] {
  const folder = panesOf(dir);
  const seen = !existsSync(folder) ? [] : readdirSync(folder).filter((f) => f.endsWith('.json')).flatMap((f): SeenPane[] => {
    const path = join(folder, f);
    const pane = readJson(path) as AgentPane | null;
    const at = statSync(path, { throwIfNoEntry: false })?.mtimeMs;
    if (!pane || at === undefined) return [];
    const forget = () => {
      // It can have worked on the desk again while Herdr was asked.
      if (statSync(path, { throwIfNoEntry: false })?.mtimeMs === at) rmSync(path, { force: true });
    };
    return [{ pane, at, forget }];
  }).sort((a, b) => b.at - a.at);
  // A desk from an older version has only the terminal of the last push.
  if (agentPane && !seen.some(({ pane }) => pane.id === agentPane.id)) {
    seen.push({ pane: agentPane, at: lastChange(dir, ['briefs']), forget: () => {} });
  }
  const taken = outcomesOf(dir).filter(({ outcome }) => outcome === 'taken');
  // An EA that handed the desk over is out, but the next session in its terminal is not.
  return seen.filter(({ pane, at }) => !taken.some((end) => end.from.terminal === pane.id && at <= Date.parse(end.at)));
}

/** The terminal from which an agent last worked on a desk. */
export const lastTerminal = (dir: string): string | undefined => seenPanes({ dir })[0]?.pane.id;

function realOrNull(path: string): string | null {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}

function isWithin(path: string, parent: string): boolean {
  const rel = relative(parent, path);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`));
}

/** Whether Claude Code would start in `folder` without its trust dialog. It takes the trust of a folder above, but never that of the home folder. */
export function isTrusted(folder: string, home = homedir()): boolean {
  let projects: unknown;
  try {
    projects = (JSON.parse(readFileSync(join(home, '.claude.json'), 'utf8')) as { projects?: unknown }).projects;
  } catch {
    return false;
  }
  if (!isRecord(projects)) return false;
  const realHome = realOrNull(home);
  for (let at = folder; at !== realHome; at = dirname(at)) {
    const known = projects[at];
    if (isRecord(known) && known.hasTrustDialogAccepted === true) return true;
    if (at === dirname(at)) break;
  }
  return false;
}

const shown = (path: string) => (path.startsWith(`${homedir()}${sep}`) ? `~${path.slice(homedir().length)}` : path);

/** Why the page may hold no work for a tenant, or null when it may. */
export function unfit(tenant: string): string | null {
  const folder = realOrNull(tenant);
  if (!folder || !statSync(folder).isDirectory()) return `the folder ${shown(tenant)} is gone.`;
  const home = realOrNull(homedir());
  if (!home || isWithin(home, folder)) return 'it would run in your home folder.';
  const notebook = process.env.AI_NOTEBOOK_PATH && realOrNull(process.env.AI_NOTEBOOK_PATH);
  if (!notebook) return 'this server does not know where your notebook is ($AI_NOTEBOOK_PATH).';
  if (isWithin(folder, notebook)) return 'it would run in your notebook.';
  return null;
}

/** When something last changed on a desk, whoever did it, in milliseconds. */
function lastChange(dir: string, folders = ['', 'briefs', 'submissions', 'attachments']): number {
  const times = folders.flatMap((folder) => {
    const path = join(dir, folder);
    if (!existsSync(path)) return [];
    return readdirSync(path, { withFileTypes: true })
      .filter((f) => f.isFile() && !(folder === '' && isOwnFile(f.name)))
      .map((f) => statSync(join(path, f.name), { throwIfNoEntry: false })?.mtimeMs ?? Date.now());
  });
  return Math.max(0, ...times);
}

/**
 * Takes the request to end, which only a `wait` in the terminal that the server started gets, and one time only.
 * Anything that changed since the server asked takes the request back.
 */
export function claimClose(dir: string, terminal = process.env.HC_TERMINAL_ID): Record<string, unknown> | null {
  const asked = readJson(askPath(dir)) as { at: string; terminal: string; quietMs: number } | null;
  if (!asked || !terminal || asked.terminal !== terminal) return null;
  if (!(lastChange(dir) <= Date.parse(asked.at))) {
    rmSync(askPath(dir), { force: true });
    return null;
  }
  try {
    renameSync(askPath(dir), toldPath(dir));
  } catch {
    return null;
  }
  const desk = shellQuote(dir);
  const limit = asked.quietMs < 60 * 60_000 ? `${asked.quietMs / 1000} seconds` : `${asked.quietMs / (60 * 60_000)} hours`;
  return {
    close: { askedAt: asked.at },
    howToAnswer: `The Briefs page started this session, and nothing has happened on its desk for ${limit}, the limit set on this server, so it asks to end the session. This is no message of the user. End it only when all of this holds: no subagent, background command or terminal that you started still runs, and the user typed nothing in this session in that time. Then save what the next session needs to the \`ea\` topic page of the notebook, change nothing on the desk, and run this in the foreground, as your last step: ea-page close ${desk}. When it ends this terminal, the command is cut off: that is the end you agreed to. When it fails, the session stays: do what it says. In every other case, or when you are unsure, keep the session and run ea-page wait ${desk} in the background again.`,
  };
}

/** The space of a repository: the one with its name, else one in its folder, else one in a worktree of it. */
function spaceOf(listed: string, tenant: string): string | undefined {
  let spaces: unknown;
  try {
    ({ spaces } = JSON.parse(listed) as { spaces?: unknown });
  } catch {
    return undefined;
  }
  if (!Array.isArray(spaces)) return undefined;
  const local = spaces.filter(isRecord).filter((s) => typeof s.id === 'string' && !s.machine);
  const isWorktree = ({ folder }: Record<string, unknown>) =>
    typeof folder === 'string' && existsSync(folder) && tenantOf(folder) === tenant;
  return (local.find((s) => s.name === tenantName(tenant)) ?? local.find((s) => s.folder === tenant) ??
    local.find(isWorktree))?.id as string | undefined;
}

/** Herdr makes a new space, named after the folder, for an id that it does not know. */
const newSpace = (tenant: string) => `sp${createHash('sha256').update(tenant).digest('hex').slice(0, 32)}`;

type Options = {
  desk(id: string): LaunchDesk | undefined;
  /** Every desk by id, to look for a quiet one. */
  ids(): string[];
  /** Whether nothing on a desk is left to do for its EA. */
  isIdle(dir: string): boolean;
  /** Whether the user sent something for his EA that no agent has read. */
  hasUnread(dir: string): boolean;
  /** Called when the state of the EA of a desk can have changed. */
  onChange(id: string): void;
  quietMs?: number;
  freshMs?: number;
  /** How long the end of a terminal may take. */
  killMs?: number;
  fullTokens?: number;
  settleMs?: number;
  exec?: Exec;
  find?: (name: string) => string | undefined;
};

export class Launcher {
  #options: Required<Options>;
  #queue = new Map<string, Promise<unknown>>();
  #starting = new Set<string>();
  #looks = new Map<string, { state: Promise<EaState>; until: number }>();

  constructor(options: Options) {
    this.#options = { quietMs: 24 * 60 * 60_000, freshMs: FRESH_MS, killMs: KILL_MS, fullTokens: FULL_TOKENS, settleMs: SETTLE_MS, exec: execHerdr, find: which, ...options };
  }

  /** Runs one thing at a time for each desk. */
  #inTurn<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const mine = (this.#queue.get(id) ?? Promise.resolve()).then(fn);
    const settled = mine.catch(() => {});
    this.#queue.set(id, settled);
    void settled.then(() => { if (this.#queue.get(id) === settled) this.#queue.delete(id); });
    return mine;
  }

  #hc(...args: string[]) {
    const bin = this.#options.find('hc');
    return bin ? this.#options.exec(bin, args) : Promise.resolve({ code: null, stdout: '', stderr: '' });
  }

  /** A live terminal, null when there is none, or undefined when Herdr does not say. */
  async #terminal(address: string): Promise<Terminal | null | undefined> {
    const { code, stdout } = await this.#hc('get', address, '--json');
    if (code === NOT_FOUND) return null;
    try {
      const found: unknown = code === 0 && JSON.parse(stdout);
      if (!isRecord(found) || typeof found.address !== 'string') return undefined;
      if (found.state !== 'live') return found.state === 'finished' ? null : undefined;
      // Herdr leaves the records out when there are none.
      const { records = {} } = found;
      return {
        address: found.address,
        status: isRecord(found.status) ? String(found.status.state) : null,
        program: isRecord(found.foreground) && typeof found.foreground.name === 'string' ? found.foreground.name : null,
        labels: isRecord(found.labels) ? found.labels : {},
        running: !isRecord(records) ? ['something'] : Object.entries(records).flatMap(([name, r]) =>
          isRecord(r) && OVER.has(String(r.state)) ? [] : [isRecord(r) && typeof r.title === 'string' ? r.title : name]),
      };
    } catch {
      return undefined;
    }
  }

  /** The live terminal that the page started for a desk after handover `h`, null when there is none, or undefined when Herdr does not say. */
  async #labelled(id: string, h: number): Promise<Terminal | null | undefined> {
    const { code, stdout } = await this.#hc('ls', '--label', `ea.desk=${id}`, '--json');
    try {
      const listed: unknown = code === 0 && JSON.parse(stdout);
      if (!isRecord(listed) || !Array.isArray(listed.terminals)) return undefined;
      const found = await Promise.all(listed.terminals.map((t) =>
        isRecord(t) && typeof t.address === 'string' ? this.#terminal(t.address) : undefined));
      if (found.includes(undefined)) return undefined;
      return found.find((t) => t && Number(t.labels['ea.handover'] ?? 0) === h) ?? null;
    } catch {
      return undefined;
    }
  }

  /** Whether an EA is open for a desk, and what to tell the user of it. */
  async look(id: string): Promise<EaState> {
    if (this.#starting.has(id)) return say('starting', 'Starting your EA…');
    const shared = this.#looks.get(id);
    if (shared && Date.now() < shared.until) {
      const state = await shared.state;
      return { ...state, askAgainIn: Math.min(state.askAgainIn, Math.max(250, shared.until - Date.now())) };
    }
    const own = { state: this.#look(id), until: Infinity };
    this.#looks.set(id, own);
    try {
      return await own.state;
    } finally {
      own.until = Date.now() + this.#options.freshMs;
    }
  }

  /** Drops what the tabs share, and tells them to ask again. */
  #changed(id: string): void {
    this.#looks.delete(id);
    this.#options.onChange(id);
  }

  async #look(id: string): Promise<EaState> {
    const desk = this.#options.desk(id);
    if (!desk) throw new HttpError(404, 'no such desk');
    const { dir, tenant } = desk;
    if (isOffered(dir)) return handingOver(readHandover(dir)!);
    adoptFresh(dir);
    const panes = seenPanes(desk);
    const waiters = liveWaiters(dir);
    const own = await this.#labelled(id, holderOf(dir));
    let launch = readLaunch(dir);
    if (own && launch && launch.terminal !== own.address) {
      // A start that Herdr finished after this server gave up on it, or stopped.
      const { error: _late, ...rest } = launch;
      launch = { ...rest, terminal: own.address };
      writeJson(launchPath(dir), launch);
    }
    if (!launch && isOwn(own, id)) {
      launch = { at: new Date().toISOString(), terminal: own.address };
      writeJson(launchPath(dir), launch);
    }
    const isUp = Boolean(launch?.upAt) || (launch?.terminal !== undefined &&
      [...panes.map(({ pane }) => pane), ...waiters.map((w) => w.agentPane)].some((pane) => pane?.id === launch.terminal));
    if (launch && isUp && !launch.upAt) writeJson(launchPath(dir), { ...launch, upAt: new Date().toISOString() });
    if (own?.status === 'blocked') return describe(own);
    if (waiters.length) {
      const terminal = waiters[0].agentPane?.id;
      // An older EA can wait while the one that this page started comes up.
      return { ...say('waiting', 'Your EA is open and gets what you send.'), ...(terminal && (!own || own.address === terminal) && { terminal }) };
    }
    if (own === undefined) return unknown('Herdr did not answer, so this page cannot tell whether your EA is open.');
    if (own) {
      const age = launch ? Date.now() - Date.parse(launch.at) : 0;
      const isShell = own.status === null && SHELLS.has(own.program ?? '');
      if (isShell && age > SHELL_MS) {
        return say('stuck', `Your EA no longer runs, but its terminal is still open. Close that tab ${where(own)}, then start your EA again.`);
      }
      if (isUp || own.status === 'error') return describe(own);
      return age < SLOW_START_MS
        ? say('starting', 'Starting your EA…')
        : say('stuck', `Your EA has not begun to read messages ${Math.floor(age / 60_000)} minutes after its start. Look at it ${where(own)}.`);
    }
    const elsewhere = await this.#openPane(panes);
    if (elsewhere) return elsewhere;
    const refusal = this.#refusal(tenant);
    if (refusal) return { ...say('refused', `No EA is open, and this page cannot start one: ${refusal}`), canStart: false };
    if (launch && !launch.closedAt && !isUp) {
      return say('failed', `Your EA could not start: ${launch.error ?? (launch.terminal ? 'Claude Code ended before it was ready.' : 'the start was interrupted.')}`);
    }
    if (this.#options.hasUnread(dir)) return say('none', 'No EA is open, so nobody has read what you sent.');
    return say('none', launch?.closedAt ? 'Your EA closed after a quiet day.' : 'No EA is open. A message or your answers start one.');
  }

  /**
   * What the terminals say in which agents worked on the desk, or null when none of them can still hold an EA.
   * All of them count, because a helper that wrote last from its own terminal can end before the EA does.
   */
  async #openPane(panes: SeenPane[]): Promise<EaState | null> {
    const isRecent = ({ at }: SeenPane) => Date.now() - at < SEEN_MS;
    const [inHerdr, elsewhere] = [true, false].map((is) => panes.filter(({ pane }) => (pane.host === 'herdr') === is));
    const found: (Terminal | null | undefined)[] = [];
    for (let i = 0; i < inHerdr.length; i += ASK_AT_ONCE) {
      found.push(...await Promise.all(inHerdr.slice(i, i + ASK_AT_ONCE).map(async (seen) => {
        const terminal = await this.#terminal(seen.pane.id);
        if (terminal === null) seen.forget();
        // Between two turns an agent looks idle while its own work still runs, so the record of a live terminal stays.
        const counts = !terminal || isRecent(seen) || terminal.running.length > 0 ||
          terminal.status === 'working' || terminal.status === 'blocked';
        return counts ? terminal : null;
      })));
    }
    for (const seen of elsewhere) if (!isRecent(seen)) seen.forget();
    const open = found.filter((t) => t != null && (t.status !== null || (t.program !== null && !SHELLS.has(t.program)))) as Terminal[];
    if (open.length) return describe(open.find((t) => t.status === 'working') ?? open[0]);
    if (found.some((t) => t === undefined || (t && t.status === null && t.program === null))) {
      return unknown('Herdr did not answer, so this page cannot tell whether your EA is open.');
    }
    const outside = elsewhere.find(isRecent);
    return outside
      ? { ...unknown(`Your EA last ran outside Herdr (${outside.pane.label}), so this page cannot tell whether it is still open.`), terminal: outside.pane.id }
      : null;
  }

  #refusal(tenant: string | undefined): string | null {
    if (!tenant) return 'this brief does not say which repository it is for.';
    const why = unfit(tenant);
    if (why) return why;
    if (isTrusted(realpathSync(tenant))) return null;
    return `Claude Code does not trust ${shown(tenant)} yet. Open Claude Code in that folder on your Mac once and accept its question, then start your EA here.`;
  }

  /** Starts an EA for a desk unless one is open, or can be. */
  start(id: string): Promise<EaState> {
    return this.#inTurn(id, () => this.#start(id));
  }

  async #start(id: string): Promise<EaState> {
    const before = await this.#look(id);
    if (!before.canStart || before.state === 'unknown') {
      this.#changed(id);
      this.#looks.set(id, { state: Promise.resolve(before), until: Date.now() + this.#options.freshMs });
      return before;
    }
    this.#starting.add(id);
    this.#changed(id);
    try {
      await this.#launch(id, this.#options.desk(id)!);
    } finally {
      this.#starting.delete(id);
      this.#changed(id);
    }
    return this.#look(id);
  }

  async #launch(id: string, desk: LaunchDesk): Promise<void> {
    const launch: Launch = { at: new Date().toISOString() };
    writeJson(launchPath(desk.dir), launch);
    const { address: terminal, error } = await this.#run(id, desk, holderOf(desk.dir));
    writeJson(launchPath(desk.dir), { ...launch, ...(terminal ? { terminal } : { error }) });
  }

  /** Runs an EA in a new terminal, whose name and label tell the EA before handover `h` from the one after it. */
  async #run(id: string, { dir, tenant }: LaunchDesk, h: number): Promise<{ address?: string; error?: string; isUnclear?: boolean }> {
    const claude = this.#options.find('claude');
    if (!claude) return { error: 'this server does not find the claude command.' };
    const herdr = this.#options.find('herdr-app');
    const listed = herdr ? await this.#options.exec(herdr, ['ls']) : null;
    const space = (listed?.code === 0 && spaceOf(listed.stdout, tenant!)) || newSpace(tenant!);
    const name = h ? `ea-${id}-${h}` : `ea-${id}`;
    // The login shell gives Claude Code the environment of a terminal that the user opens. No text of the user or of an EA is in here.
    const { code, stdout, stderr } = await this.#hc(
      'run', '--bg', '--json', '--no-parent', '--name', name,
      '--label', `ea.desk=${id}`, '--label', 'ea.by=page', ...(h ? ['--label', `ea.handover=${h}`] : []), '--label', `herdr.space=${space}`,
      '--cwd', tenant!, '--',
      '/bin/zsh', '-lc', 'exec "$0" "$1"', claude,
      `/ea The Briefs page started you for the desk ${shellQuote(dir)}. Begin with ea-page next on it.`,
    );
    const answer = parseAnswer(code === 0 ? stdout : stderr);
    if (code === 0 && typeof answer?.address === 'string') return { address: answer.address };
    const error = isRecord(answer?.error) ? answer.error : {};
    // When the name is that of this desk's own EA, the look after this start finds it by its label.
    if (error.kind === 'name_taken') return { error: `another terminal in Herdr has the name ${name}. Close it in Herdr on your Mac, then try again.`, isUnclear: true };
    if (code === null) return { error: 'Herdr did not answer in time.', isUnclear: true };
    return { error: `Herdr refused: ${String(error.message ?? 'it gave no reason')}.`, isUnclear: code === 0 };
  }

  /** Asks each EA that the server started, and whose desk was quiet for long enough, to end. */
  async askQuietOnes(): Promise<void> {
    for (const id of this.#options.ids()) {
      await this.#inTurn(id, () => this.#askIfQuiet(id)).catch((err) => console.error(`ea: ${id}: ${(err as Error).message}`));
    }
  }

  async #askIfQuiet(id: string): Promise<void> {
    const desk = this.#options.desk(id);
    const launch = desk && readLaunch(desk.dir);
    if (!desk || !launch?.terminal || launch.closedAt) return;
    const { dir } = desk;
    const now = handoverOf(dir);
    if (now && !now.end) return;
    const last = Math.max(lastChange(dir), Date.parse(launch.at), Date.parse(launch.askedAt ?? launch.at));
    if (!(Date.now() - last >= this.#options.quietMs) || !this.#options.isIdle(dir)) return;
    if (!liveWaiters(dir).some((w) => w.agentPane?.id === launch.terminal)) return;
    if (!isOwn(await this.#terminal(launch.terminal), id)) return;
    const at = new Date().toISOString();
    rmSync(toldPath(dir), { force: true });
    writeJson(launchPath(dir), { ...launch, askedAt: at });
    writeJson(askPath(dir), { at, terminal: launch.terminal, quietMs: this.#options.quietMs });
  }

  /** The live terminals that a terminal started, which end with it, or undefined when Herdr does not say. */
  async #childrenOf(address: string): Promise<string[] | undefined> {
    const { code, stdout } = await this.#hc('ls', '--json');
    const { terminals } = (code === 0 && parseAnswer(stdout)) || {};
    if (!Array.isArray(terminals)) return undefined;
    return terminals.filter(isRecord).filter((t) => t.parent === address).map((t) => String(t.address));
  }

  /** Throws with what runs in a live terminal besides its agent, or when Herdr does not say. */
  async #requireQuiet(address: string): Promise<void> {
    const children = await this.#childrenOf(address);
    if (!children) throw refuse('Herdr does not say whether a terminal that it started still runs');
    if (children.length) throw refuse(`terminals that it started still run: ${children.join(', ')}`);
    const terminal = await this.#terminal(address);
    if (!terminal) throw refuse('Herdr does not show this terminal');
    if (terminal.running.length) throw refuse(`Herdr shows that something still runs in it: ${terminal.running.join(', ')}`);
  }

  /** Ends a terminal, and throws when it does not end. */
  async #kill(address: string): Promise<void> {
    await this.#hc('kill', address, '--json');
    const deadline = Date.now() + this.#options.killMs;
    let left = await this.#terminal(address);
    while (left !== null && Date.now() < deadline) {
      await sleep(250);
      left = await this.#terminal(address);
    }
    if (left !== null) throw refuse(`the terminal ${address} did not end`);
    await this.#hc('rm', address, '--json');
  }

  /** Ends the terminal of an EA that says it is done. It throws, and the terminal stays, when anything speaks against it. */
  close(id: string, terminal: unknown): Promise<void> {
    return this.#inTurn(id, async () => {
      const desk = this.#options.desk(id);
      const told = desk && readJson(toldPath(desk.dir)) as { at: string; terminal: string } | null;
      if (!told || told.terminal !== terminal || !(Date.now() - Date.parse(told.at) <= AGREE_MS)) throw refuse('the page did not ask this terminal to end');
      const { dir } = desk!;
      const address = told.terminal;
      if (!isOwn(await this.#terminal(address), id)) throw refuse('Herdr does not show this terminal as one that the page started');
      await this.#requireQuiet(address);
      if (!(lastChange(dir) <= Date.parse(told.at)) || !this.#options.isIdle(dir)) throw refuse('something changed on the desk');
      await this.#kill(address);
      rmSync(toldPath(dir), { force: true });
      const closedAt = new Date().toISOString();
      writeJson(launchPath(dir), { at: closedAt, terminal: address, ...readLaunch(dir), closedAt });
      this.#changed(id);
    });
  }

  /** Takes the offer of an EA that was asked to hand its desk over. It throws, and the EA keeps the desk, when anything speaks against it. */
  offer(id: string, { pid, terminal, note }: Record<string, unknown>): Promise<void> {
    return this.#inTurn(id, async () => {
      const { dir } = this.#options.desk(id)!;
      const now = handoverOf(dir);
      const { h, from, askedAt, offeredAt } = now?.hand ?? {};
      if (!now || now.end || !from || from.pid !== pid || from.terminal !== terminal || matchesWaiter(from.pid, from.at) !== true) {
        throw refuse('the page did not ask this session to hand the desk over');
      }
      // The answer to the first offer can have been lost.
      if (offeredAt) return;
      const path = typeof note === 'string' && isAbsolute(note) ? realOrNull(note) : null;
      const file = path && statSync(path);
      if (!path || !file || !file.isFile()) throw refuse('the note is not a file');
      const notebook = process.env.AI_NOTEBOOK_PATH && realOrNull(process.env.AI_NOTEBOOK_PATH);
      if (![notebook, realpathSync(dir)].some((folder) => folder && isWithin(path, folder))) throw refuse('the note is not in the notebook or the desk');
      if (!(file.mtimeMs > Date.parse(askedAt!))) throw refuse('the note is older than the request, so write what holds now');
      const deadline = Date.now() + this.#options.settleMs;
      for (;;) {
        try {
          await this.#requireQuiet(from.terminal);
          break;
        } catch (err) {
          if (Date.now() >= deadline) throw err;
          await sleep(250);
        }
      }
      // Herdr took its time, and another session can have come to the desk since.
      const waiters = liveWaiters(dir);
      if (waiters.length) throw refuse(`a wait still runs on the desk: ${waiters.map(formatWaiter).join(', ')}`);
      if (!isSameAgent(eaOf(dir), from)) throw refuse('another session took the desk since');
      updateHandover(dir, h!, { note: path, offeredAt: new Date().toISOString() });
      this.#changed(id);
    });
  }

  /** Asks each full EA to hand its desk over, and moves each handover on. */
  async tendHandovers(): Promise<void> {
    for (const id of this.#options.ids()) {
      await this.#inTurn(id, () => this.#tend(id)).catch((err) => console.error(`ea: ${id}: ${(err as Error).message}`));
    }
  }

  async #tend(id: string): Promise<void> {
    const desk = this.#options.desk(id);
    if (!desk) return;
    const now = handoverOf(desk.dir);
    if (now && !now.end) return now.hand.offeredAt ? this.#tendOffer(id, desk, now.hand) : this.#tendRequest(id, desk.dir, now.hand);
    if (now?.end?.outcome === 'taken') await this.#tendTaken(id, desk.dir, now.hand);
    if (now?.end?.outcome === 'called off') await this.#tendCalledOff(id, desk.dir, now.hand, now.end);
    // While a fresh EA that came too late can still run, its handover has to stay the newest one, which keeps it off the desk.
    const last = readHandover(desk.dir);
    if (now?.end?.outcome === 'called off' && last?.launchedAt && !last.stoppedAt) return;
    await this.#askIfFull(id, desk);
  }

  /** How full the EA of a desk is, or null when that is not known for sure. */
  async #measure(dir: string): Promise<{ from: Holder; tokens: number } | null> {
    const ea = eaOf(dir);
    if (!ea?.pid || !ea.terminal) return null;
    const memory = await readMemory(dir, ea.terminal);
    const from = { pid: ea.pid, at: ea.at, terminal: ea.terminal };
    return memory && memory.tokens !== null ? { from, tokens: memory.tokens } : null;
  }

  async #askIfFull(id: string, { dir, tenant }: LaunchDesk): Promise<void> {
    const full = await this.#measure(dir);
    if (!full || full.tokens < this.#options.fullTokens) return;
    const { from, tokens } = full;
    const ends = outcomesOf(dir);
    if (ends.some((end) => end.offered && end.from.pid === from.pid && matchesWaiter(from.pid, end.from.at) !== false)) return;
    const taken = lastTaken(dir);
    if (taken && Date.now() - Date.parse(taken.at) < REST_MS) return;
    const told = readJson(toldPath(dir)) as { at: string } | null;
    if (existsSync(askPath(dir)) || (told && Date.now() - Date.parse(told.at) <= AGREE_MS)) return;
    if (this.#refusal(tenant)) return;
    const terminal = await this.#terminal(from.terminal);
    // Another process can have taken the desk while its memory was read.
    if (!terminal || !isSameAgent(eaOf(dir), from)) return;
    const h = Math.max(0, readHandover(dir)?.h ?? 0, ...ends.map((end) => end.h)) + 1;
    writeHandover(dir, { h, from, own: isOwn(terminal, id), tokens, askedAt: new Date().toISOString() });
    this.#changed(id);
  }

  async #tendRequest(id: string, dir: string, hand: Handover): Promise<void> {
    const { from } = hand;
    if (matchesWaiter(from.pid, from.at) === false) return this.#callOff(id, dir, hand, 'the EA ended before it');
    if (!isSameAgent(eaOf(dir), from)) return this.#callOff(id, dir, hand, 'another session took the desk');
    const now = await this.#measure(dir);
    if (now && now.tokens < this.#options.fullTokens) {
      await this.#callOff(id, dir, hand, `the memory of the EA was cut to about ${(Math.round(now.tokens / 1000) * 1000).toLocaleString('en')} tokens first`);
    }
  }

  async #tendOffer(id: string, desk: LaunchDesk, hand: Handover): Promise<void> {
    const { dir } = desk;
    const { from, h, to, offeredAt, launchedAt } = hand;
    const runs = matchesWaiter(from.pid, from.at);
    const fresh = to ? await this.#terminal(to) : await this.#labelled(id, h);
    if (!to && fresh) updateHandover(dir, h, { to: fresh.address, launchedAt: launchedAt ?? new Date().toISOString() });
    const isLate = Date.now() - Date.parse(launchedAt ?? offeredAt!) > STEP_MS;
    if (fresh === null && runs === false) return this.#callOff(id, dir, hand, 'both EAs ended before it was done', true);
    if (runs !== true) return;
    const watches = liveWaiters(dir);
    if (watches.some(({ pid, startedAt }) => matchesWaiter(pid, startedAt) === true)) {
      if (launchedAt && isLate) return this.#callOff(id, dir, hand, `the fresh EA did not take the desk within ${STEP_MS / 60_000} minutes`);
      if (fresh === null && to) return this.#callOff(id, dir, hand, 'the fresh EA ended before it took the desk');
      if (fresh === null) return this.#launchFresh(id, desk, hand);
    } else if (fresh === null && watches.length === 0 && isLate) {
      return this.#callOff(id, dir, hand, 'the EA did not wait for its outcome');
    }
  }

  async #launchFresh(id: string, desk: LaunchDesk, { h, launchedAt }: Handover): Promise<void> {
    const { dir, tenant } = desk;
    const refusal = this.#refusal(tenant);
    // The mark comes first, because a server that ends now must know that a terminal can exist.
    if (!refusal) updateHandover(dir, h, { launchedAt: launchedAt ?? new Date().toISOString() });
    const run = refusal ? { error: `this page cannot start an EA: ${refusal}` } : await this.#run(id, desk, h);
    if (run.address) updateHandover(dir, h, { to: run.address });
    else if (!run.isUnclear) {
      updateHandover(dir, h, { stoppedAt: new Date().toISOString() });
      await this.#callOff(id, dir, readHandover(dir)!, `the fresh EA could not start: ${run.error}`);
    }
    this.#changed(id);
  }

  async #callOff(id: string, dir: string, hand: Handover, why: string, lost?: true): Promise<void> {
    const end = settle(dir, hand, { outcome: 'called off', why: why.replace(/\.$/, ''), ...(lost && { lost }) });
    this.#changed(id);
    if (end.outcome === 'called off') await this.#tendCalledOff(id, dir, readHandover(dir)!, end);
  }

  /** Ends the fresh EA that came too late, then starts an EA when none is left. */
  async #tendCalledOff(id: string, dir: string, hand: Handover, end: Outcome): Promise<void> {
    if (hand.launchedAt && !hand.stoppedAt) {
      const fresh = await this.#labelled(id, hand.h);
      if (fresh === undefined) return;
      if (fresh) await this.#kill(fresh.address);
      // Herdr can still be about to make a terminal for a start that it did not answer.
      else if (!hand.to && Date.now() - Date.parse(hand.launchedAt) < SHELL_MS) return;
      updateHandover(dir, hand.h, { stoppedAt: new Date().toISOString() });
    }
    const launch = readLaunch(dir);
    if (end.lost && !(launch && launch.at > end.at)) await this.#start(id);
  }

  async #tendTaken(id: string, dir: string, { h, from, to, saidAt, endedAt }: Handover): Promise<void> {
    adoptFresh(dir);
    if (!saidAt) {
      if (readLaunch(dir)?.terminal === to && await this.#terminal(to!) === null) await this.#start(id);
      return;
    }
    if (endedAt) return;
    const old = await this.#terminal(from.terminal);
    if (old === undefined) return;
    if (old) {
      // The user can still talk with it in its terminal.
      if (!isOwn(old, id) || old.status === 'working' || old.status === 'blocked') return;
      if (!await this.#requireQuiet(from.terminal).then(() => true, () => false)) return;
      await this.#kill(from.terminal);
    }
    updateHandover(dir, h, { endedAt: new Date().toISOString() });
    this.#changed(id);
  }

  /** What to tell the user of a handover, given the memory of his EA. */
  news(id: string, memory: Memory | null | undefined): HandoverNews | undefined {
    const desk = this.#options.desk(id)!;
    const now = handoverOf(desk.dir);
    if (now && !now.end) {
      const { tokens, askedAt, offeredAt } = now.hand;
      return offeredAt ? undefined : { state: 'asked', tokens, isLate: Date.now() - Date.parse(askedAt) > REST_MS };
    }
    if (now?.end) {
      const { hand: { own, from, saidAt, endedAt }, end: { outcome, at, why = '', offered, lost } } = now;
      const age = Date.now() - Date.parse(at);
      const close = outcome === 'taken' && saidAt && !own && !endedAt ? from.terminal : undefined;
      if (outcome === 'called off' && age < NEWS_MS) return { state: 'failed', at, why, offered, lost: Boolean(lost) };
      if (close || (outcome === 'taken' && age < NEWS_MS)) return { state: 'taken', at, isSilent: !saidAt && age > STEP_MS, ...(close && { close }) };
    }
    if (!memory?.tokens || memory.tokens < this.#options.fullTokens) return undefined;
    const last = seenPanes(desk)[0]?.pane;
    const why = last?.host === 'herdr' ? this.#refusal(desk.tenant) : 'it does not run in Herdr, so this page cannot see its helpers.';
    return why ? { state: 'cannot', tokens: memory.tokens, why } : undefined;
  }
}

/** Remembers that the EA that has a desk since a handover wrote on it, once it has also waited there. */
export function recordFirstWrite(dir: string, terminal: string | undefined): void {
  const now = handoverOf(dir);
  if (!now?.end || now.hand.saidAt || !(now.end.outcome === 'taken' || now.end.lost)) return;
  const ea = eaOf(dir);
  if (terminal && ea?.terminal === terminal && ea.at >= now.end.at) updateHandover(dir, now.hand.h, { saidAt: new Date().toISOString() });
}

const refuse = (why: string) => new HttpError(409, why);

/** The number of the handover that gave the desk to its EA, or 0 when none did. */
const holderOf = (dir: string) => lastTaken(dir)?.h ?? 0;

const isSameAgent = (ea: { pid?: number; terminal?: string } | null, { pid, terminal }: Holder) =>
  ea?.pid === pid && ea.terminal === terminal;

/** Makes the EA that took a desk the one that the page started there. The wait that takes it tells the server nothing. */
function adoptFresh(dir: string): void {
  const now = handoverOf(dir);
  const { launchedAt: at, to: terminal } = now?.hand ?? {};
  if (now?.end?.outcome !== 'taken' || !at || (readLaunch(dir)?.at ?? '') >= at) return;
  writeJson(launchPath(dir), { at, terminal, upAt: now.end.at } satisfies Launch);
}

const isOwn = (terminal: Terminal | null | undefined, id: string): terminal is Terminal =>
  terminal?.labels['ea.desk'] === id && terminal.labels['ea.by'] === 'page';

function parseAnswer(text: string): Record<string, unknown> | null {
  try {
    const answer: unknown = JSON.parse(text);
    return isRecord(answer) ? answer : null;
  } catch {
    return null;
  }
}

function say(state: State, text: string): EaState {
  return { state, text, canStart: state === 'none' || state === 'failed', askAgainIn: state === 'starting' ? 1_500 : 15_000 };
}

function handingOver({ launchedAt, to }: Handover): EaState {
  const isLate = launchedAt && Date.now() - Date.parse(launchedAt) > STEP_MS;
  return say('handover', `A fresh EA is taking over. What you send is kept for it.${isLate && to ? ` It has not begun yet, so look at it in Herdr on your Mac (${to}).` : ''}`);
}

const unknown = (why: string): EaState => ({
  ...say('unknown', `${why} Anything you send is saved, but no EA starts until this page can tell. Try again later.`), canStart: true,
});
const where = ({ address }: Terminal) => `in Herdr on your Mac (${address})`;

const describe = (terminal: Terminal): EaState => ({ ...stateIn(terminal), terminal: terminal.address });

function stateIn(terminal: Terminal): EaState {
  switch (terminal.status) {
    case 'blocked': return say('stuck', `Your EA waits on a prompt. Answer it ${where(terminal)}.`);
    case 'error': return say('stuck', `Your EA stopped on an error. Look at it ${where(terminal)}.`);
    case 'working': return say('working', 'Your EA is open and busy. It reads what you send after what it does now.');
    default: return say('stuck', `Your EA is open but does not wait for messages. Tell it to go on ${where(terminal)}.`);
  }
}
