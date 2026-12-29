// Starts one EA in Herdr for a desk that has none, and ends an EA that it started after a quiet day.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { type AgentPane, which } from '../hosts.mts';
import { HttpError, isRecord } from '../http.mts';
import { dirId, home, readJson, writeJson } from '../store.mts';
import { tenantName, tenantOf } from '../tenant.mts';
import { shellQuote } from '../unread.mts';
import { liveWaiters } from '../waiter.mts';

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

type State = 'waiting' | 'working' | 'stuck' | 'starting' | 'failed' | 'none' | 'refused' | 'unknown';
export type EaState = {
  state: State;
  text: string;
  /** Whether the user can ask for a start now. */
  canStart: boolean;
  askAgainIn: number;
  /** The terminal of the EA that this tells of, when it is known. */
  terminal?: string;
};

type Terminal = {
  address: string;
  status: string | null;
  program: string | null;
  labels: Record<string, unknown>;
  /** Whether something in it still runs, as far as Herdr says so in a way that this file knows. */
  busy: boolean;
};

const launchPath = (dir: string) => join(dir, 'ea.json');
const askPath = (dir: string) => join(dir, 'close.json');
const toldPath = (dir: string) => join(dir, 'close.told.json');
const OWN_FILES = new Set(['ea.json', 'close.json', 'close.told.json']);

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
  return seen;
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
      .filter((f) => f.isFile() && !(folder === '' && OWN_FILES.has(f.name)))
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
  exec?: Exec;
  find?: (name: string) => string | undefined;
};

export class Launcher {
  #options: Required<Options>;
  #queue = new Map<string, Promise<unknown>>();
  #starting = new Set<string>();
  #looks = new Map<string, { state: Promise<EaState>; until: number }>();

  constructor(options: Options) {
    this.#options = { quietMs: 24 * 60 * 60_000, freshMs: FRESH_MS, killMs: KILL_MS, exec: execHerdr, find: which, ...options };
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
        busy: !isRecord(records) || Object.values(records).some((r) => !isRecord(r) || !OVER.has(String(r.state))),
      };
    } catch {
      return undefined;
    }
  }

  /** The live terminal with the label of a desk, null when there is none, or undefined when Herdr does not say. */
  async #labelled(id: string): Promise<Terminal | null | undefined> {
    const { code, stdout } = await this.#hc('ls', '--label', `ea.desk=${id}`, '--json');
    try {
      const listed: unknown = code === 0 && JSON.parse(stdout);
      if (!isRecord(listed) || !Array.isArray(listed.terminals)) return undefined;
      const [first] = listed.terminals;
      if (first === undefined) return null;
      return isRecord(first) && typeof first.address === 'string' ? await this.#terminal(first.address) : undefined;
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
    const panes = seenPanes(desk);
    const waiters = liveWaiters(dir);
    const own = await this.#labelled(id);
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
        const counts = !terminal || isRecent(seen) || terminal.busy ||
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
    return this.#inTurn(id, async () => {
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
    });
  }

  async #launch(id: string, { dir, tenant }: LaunchDesk): Promise<void> {
    const launch: Launch = { at: new Date().toISOString() };
    writeJson(launchPath(dir), launch);
    const fail = (error: string) => writeJson(launchPath(dir), { ...launch, error });
    const claude = this.#options.find('claude');
    if (!claude) return fail('this server does not find the claude command.');
    const herdr = this.#options.find('herdr-app');
    const listed = herdr ? await this.#options.exec(herdr, ['ls']) : null;
    const space = (listed?.code === 0 && spaceOf(listed.stdout, tenant!)) || newSpace(tenant!);
    // The login shell gives Claude Code the environment of a terminal that the user opens. No text of the user is in here.
    const { code, stdout, stderr } = await this.#hc(
      'run', '--bg', '--json', '--no-parent', '--name', `ea-${id}`,
      '--label', `ea.desk=${id}`, '--label', 'ea.by=page', '--label', `herdr.space=${space}`,
      '--cwd', tenant!, '--',
      '/bin/zsh', '-lc', 'exec "$0" "$1"', claude,
      `/ea The Briefs page started you for the desk ${shellQuote(dir)}. Begin with ea-page next on it.`,
    );
    const answer = parseAnswer(code === 0 ? stdout : stderr);
    if (code === 0 && typeof answer?.address === 'string') {
      return writeJson(launchPath(dir), { ...launch, terminal: answer.address });
    }
    const error = isRecord(answer?.error) ? answer.error : {};
    // When the name is that of this desk's own EA, the look after this start finds it by its label.
    if (error.kind === 'name_taken') return fail(`another terminal in Herdr has the name ea-${id}. Close it in Herdr on your Mac, then try again.`);
    fail(code === null ? 'Herdr did not answer in time.' : `Herdr refused: ${String(error.message ?? 'it gave no reason')}.`);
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

  /** Ends the terminal of an EA that says it is done. It throws, and the terminal stays, when anything speaks against it. */
  close(id: string, terminal: unknown): Promise<void> {
    return this.#inTurn(id, async () => {
      const refuse = (why: string) => new HttpError(409, why);
      const desk = this.#options.desk(id);
      const told = desk && readJson(toldPath(desk.dir)) as { at: string; terminal: string } | null;
      if (!told || told.terminal !== terminal || !(Date.now() - Date.parse(told.at) <= AGREE_MS)) throw refuse('the page did not ask this terminal to end');
      const { dir } = desk!;
      const address = told.terminal;
      const children = await this.#childrenOf(address);
      if (!children) throw refuse('Herdr does not say whether a terminal that it started still runs');
      if (children.length) throw refuse(`terminals that it started still run: ${children.join(', ')}`);
      const own = await this.#terminal(address);
      if (!isOwn(own, id)) throw refuse('Herdr does not show this terminal as one that the page started');
      if (own.busy) throw refuse('Herdr shows that something still runs in it');
      if (!(lastChange(dir) <= Date.parse(told.at)) || !this.#options.isIdle(dir)) throw refuse('something changed on the desk');
      await this.#hc('kill', address, '--json');
      const deadline = Date.now() + this.#options.killMs;
      let left = await this.#terminal(address);
      while (left !== null && Date.now() < deadline) {
        await sleep(250);
        left = await this.#terminal(address);
      }
      if (left !== null) throw refuse(`the terminal ${address} did not end`);
      await this.#hc('rm', address, '--json');
      rmSync(toldPath(dir), { force: true });
      const closedAt = new Date().toISOString();
      writeJson(launchPath(dir), { at: closedAt, terminal: address, ...readLaunch(dir), closedAt });
      this.#changed(id);
    });
  }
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
