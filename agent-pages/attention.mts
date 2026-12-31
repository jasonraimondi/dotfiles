import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { isAbsolute } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { type AgentPane, detectPane, which } from './hosts.mts';
import { InputError, isRecord } from './http.mts';
import { tenantOf } from './tenant.mts';

const KINDS = ['permission', 'question', 'auth'] as const;
type Kind = typeof KINDS[number];

/** An agent that cannot go on without the user. */
export type Alert = {
  /** Stays the same for as long as the agent waits on the same thing. */
  id: string;
  /** Null when the agent did not say what it waits on. */
  kind: Kind | null;
  agent: string;
  terminal: string | null;
  /** What the agent asks for, such as a command. It can hold a secret, so only a page behind the token shows it. */
  summary: string;
  /** The tenant of the folder the agent works in, or null while it is not known. */
  tenant: string | null;
  since: number;
  pane: AgentPane | null;
};

/** `isLocating` says that the tenant is null only because `hc` has not answered yet. It ends soon, with or without a tenant. */
type ShownAlert = Alert & { isLocating: boolean };

/** A terminal that Herdr says is blocked. */
type Block = Alert & { terminal: string };
/** What the hook of an agent said about one request for permission. */
type Report = Alert & { expires: number };

export const MAX_SUMMARY = 200;
/** How far apart the hook and Herdr can tell of the same request. */
const SETTLE_MS = 2_000;
const MAX_RETRY_MS = 60_000;
/** How long the start page may wait for the first list of Herdr, which takes about 10 ms. */
const MAX_LOOK_MS = 1_000;
const TERMINAL = /^\w[\w./-]*$/;

/** One line of plain text. The characters it drops could make a command look like another one. */
function tidy(text: unknown): string {
  if (typeof text !== 'string') return '';
  const line = [...text.slice(0, 10 * MAX_SUMMARY).replace(/[\p{Cc}\s]+/gu, ' ').replace(/\p{Cf}/gu, '').trim()];
  return line.length > MAX_SUMMARY ? `${line.slice(0, MAX_SUMMARY - 1).join('')}…` : line.join('');
}

const kindOf = (kind: unknown) => KINDS.find((k) => k === kind) ?? null;
const paneKey = (pane: AgentPane | null) => pane && `${pane.host}:${pane.id}`;
const herdrPane = (terminal: string) => detectPane({ HC_TERMINAL_ID: terminal }) ?? null;

/** The pane that a hook names. Only its host and id count: which command focuses it is up to the server. */
function reportedPane(value: unknown): AgentPane | null {
  if (value === undefined || value === null) return null;
  if (!isRecord(value) || typeof value.id !== 'string' || !TERMINAL.test(value.id)) {
    throw new InputError('"agentPane" needs a "host" and an "id"');
  }
  if (value.host === 'herdr') return herdrPane(value.id);
  if (value.host === 'rex') return detectPane({ REX_BLOCK: value.id }) ?? null;
  throw new InputError('"agentPane.host" must be herdr or rex');
}

type Options = {
  /** Called when `alerts()` or `working()` gives something else than before, or a terminal of an alert starts or ends. */
  onChange(): void;
  /** Called with the terminals for which `isLive()` gives something else than before. It comes at most every `pauseMs`, and not beside an `onChange`. */
  onLive?: (terminals: ReadonlySet<string>) => void;
  /** Whether a page shows this tenant. Work in any other one is not told. */
  lists?: (tenant: string) => boolean;
  hc?: () => string | undefined;
  graceMs?: number;
  retryMs?: number;
  ttlMs?: number;
  /** How long an alert says that its tenant is still looked for. */
  locateMs?: number;
  /** How long an agent that ends a turn still counts as working, and how far apart changes of work are told. */
  pauseMs?: number;
  /** How long a Herdr that sent a heartbeat may say nothing. It sends one every 15 seconds. */
  silentMs?: number;
};

/** Which agents work, and which wait on the user now: what Herdr tells while a page is open, and what the hooks of agents send. */
export class Attention {
  #onChange: () => void;
  #onLive: (terminals: ReadonlySet<string>) => void;
  #hc: () => string | undefined;
  #graceMs: number;
  #retryMs: number;
  #ttlMs: number;
  #locateMs: number;
  #lists: (tenant: string) => boolean;
  #pauseMs: number;
  #silentMs: number;

  #blocks = new Map<string, Block>();
  #reports = new Map<string, Report>();
  /** The last block of each terminal and the time of its status. It outlives `#blocks`, so that an incident keeps its id. */
  #seen = new Map<string, { at: number; block: Block }>();
  #tenants = new Map<string, string>();
  #shown = '[]';
  /** The terminals of working agents, and until when each counts. */
  #workers = new Map<string, number>();
  /** The folder of each terminal that has an agent. */
  #folders = new Map<string, string>();
  /** The last question to `hc` about each terminal, until its answer. An answer to an earlier one can come after it, and is old. */
  #asked = new Map<string, { isLate: boolean }>();
  #shownWork = new Map<string, number>();
  /** The live terminals of the last list. They stay while nobody follows Herdr, so that a page does not lose them for a moment at each start. */
  #live = new Set<string>();
  #toldLive = this.#live;
  #livePause: NodeJS.Timeout | undefined;
  #toldAt = 0;
  #later: NodeJS.Timeout | undefined;

  #following = false;
  #child: ChildProcess | undefined;
  /** Settles when the running `hc` gives its first list, or ends without one. */
  #listed = Promise.withResolvers<void>();
  #beats = false;
  #seq = 0;
  #delay: number;
  #grace: NodeJS.Timeout | undefined;
  #retry: NodeJS.Timeout | undefined;

  constructor({
    onChange, onLive = () => {}, lists = () => true, hc = () => which('hc'),
    graceMs = 20_000, retryMs = 1_000, ttlMs = 10 * 60_000, locateMs = 3_000, pauseMs = 3_000, silentMs = 45_000,
  }: Options) {
    this.#onChange = onChange;
    this.#onLive = onLive;
    this.#hc = hc;
    this.#graceMs = graceMs;
    this.#retryMs = retryMs;
    this.#delay = retryMs;
    this.#ttlMs = ttlMs;
    this.#locateMs = locateMs;
    this.#lists = lists;
    this.#pauseMs = pauseMs;
    this.#silentMs = silentMs;
  }

  /** How many agents work in each tenant. */
  working(): Map<string, number> {
    const counts = new Map<string, number>();
    for (const [terminal, until] of this.#workers) {
      const folder = this.#folders.get(terminal);
      if (folder === undefined || until <= Date.now()) continue;
      const tenant = this.#tenant(folder);
      counts.set(tenant, (counts.get(tenant) ?? 0) + 1);
    }
    return counts;
  }

  /** Whether Herdr said last that this terminal runs. A session outside Herdr never does. */
  isLive = (terminal: string): boolean => this.#live.has(terminal);

  #tellLive(): void {
    const moved = this.#live.symmetricDifference(this.#toldLive);
    if (!moved.size || this.#livePause) return;
    this.#toldLive = this.#live;
    this.#livePause = setTimeout(() => {
      this.#livePause = undefined;
      this.#tellLive();
    }, this.#pauseMs).unref();
    this.#onLive(moved);
  }

  /** The longest wait comes first. A terminal shows once, with the words of its hook where it has one. */
  alerts(): ShownAlert[] {
    const reports = [...this.#reports.values()].sort((a, b) => b.since - a.since);
    const blocks = [...this.#blocks.values()].map((block) => {
      const report = block.kind === 'question' ? undefined : reports.find((r) => describes(r, block));
      return report ? { ...block, summary: report.summary, tenant: block.tenant ?? report.tenant } : block;
    });
    const taken = new Set<string | null>(blocks.map((b) => paneKey(b.pane)));
    const alone = reports.filter((report) => {
      const key = paneKey(report.pane);
      if (report.expires <= Date.now() || (key && taken.has(key))) return false;
      if (key) taken.add(key);
      return true;
    }).map(({ expires, ...alert }) => alert);
    return [...blocks, ...alone].sort((a, b) => a.since - b.since).map((alert) => ({
      ...alert,
      isLocating: alert.tenant === null && alert.terminal !== null && this.#asked.get(alert.terminal)?.isLate === false,
    }));
  }

  /** Follows Herdr while a page is open, and for a moment after, so that a reload does not start it again. */
  tabsOpen(count: number): void {
    if (count > 0) {
      clearTimeout(this.#grace);
      this.#grace = undefined;
      if (this.#following) return;
      this.#following = true;
      this.#delay = this.#retryMs;
      this.#follow();
    } else if (this.#following && !this.#grace) {
      this.#grace = setTimeout(() => this.stop(), this.#graceMs).unref();
    }
  }

  /** Follows Herdr for a moment, as after the last tab, and waits for its first list. For a page that keeps no stream open. */
  async look(limitMs = MAX_LOOK_MS): Promise<void> {
    if (!this.#following || this.#grace) {
      this.tabsOpen(1);
      this.tabsOpen(0);
    }
    if (this.#child) await Promise.race([this.#listed.promise, sleep(limitMs, undefined, { ref: false })]);
  }

  stop(): void {
    this.#following = false;
    clearTimeout(this.#grace);
    clearTimeout(this.#retry);
    this.#grace = undefined;
    const child = this.#child;
    this.#child = undefined;
    child?.kill();
    this.#listed.resolve();
    this.#forget();
  }

  /** Nobody would say now that a terminal goes on or stops, so none of them may stay on the page. */
  #forget(): void {
    this.#blocks.clear();
    this.#workers.clear();
    this.#toldAt = 0;
    this.#changed();
  }

  /** Takes what the hook of an agent sends when it asks for permission, and when it no longer waits. */
  report(body: Record<string, unknown>): void {
    const { id, action, agent, cwd } = body;
    if (typeof id !== 'string' || id === '' || id.length > MAX_SUMMARY) throw new InputError('"id" must be a short text');
    if (action === 'clear') {
      this.#reports.delete(id);
      return this.#changed();
    }
    if (action !== 'set') throw new InputError('"action" must be set or clear');
    if (typeof cwd !== 'string' || !isAbsolute(cwd)) throw new InputError('"cwd" must be an absolute path');
    const kind = kindOf(body.kind);
    if (!kind) throw new InputError(`"kind" must be one of ${KINDS.join(', ')}`);
    const pane = reportedPane(body.agentPane);
    const tool = tidy(body.tool);
    const since = Date.now();
    const report: Report = {
      id: `${id}:${since}`,
      kind,
      agent: tidy(agent),
      terminal: pane?.id ?? null,
      summary: tidy(tool ? `${tool}: ${body.summary ?? ''}` : body.summary),
      tenant: this.#tenant(cwd),
      since,
      pane,
      expires: since + this.#ttlMs,
    };
    // Herdr can tell first. The request is still one incident, with one id.
    const block = [...this.#blocks.values()].find((b) => describes(report, b));
    if (block) report.id = block.id;
    this.#reports.set(id, report);
    setTimeout(() => this.#changed(), this.#ttlMs + 1).unref();
    this.#changed();
  }

  #changed(): void {
    const blocked = new Set([...this.#blocks.values()].map((b) => paneKey(b.pane)));
    for (const [id, report] of this.#reports) {
      if (report.expires <= Date.now() && !blocked.has(paneKey(report.pane))) this.#reports.delete(id);
    }
    const now = JSON.stringify(this.alerts().map((alert) => [alert, alert.terminal !== null && this.isLive(alert.terminal)]));
    const work = this.working();
    if (now === this.#shown) {
      const moved = [...new Set([...work.keys(), ...this.#shownWork.keys()])].filter((t) => work.get(t) !== this.#shownWork.get(t));
      if (!moved.length) return;
      const early = this.#toldAt + this.#pauseMs - Date.now();
      if (early > 0) {
        this.#later ??= setTimeout(() => {
          this.#later = undefined;
          this.#changed();
        }, early).unref();
        return;
      }
      if (!moved.some(this.#lists)) {
        this.#shownWork = work;
        return;
      }
    }
    this.#toldLive = this.#live;
    this.#shown = now;
    this.#shownWork = work;
    this.#toldAt = Date.now();
    this.#onChange();
  }

  #tenant(cwd: string): string {
    const known = this.#tenants.get(cwd);
    if (known !== undefined) return known;
    const tenant = tenantOf(cwd);
    this.#tenants.set(cwd, tenant);
    return tenant;
  }

  #follow(): void {
    const bin = this.#hc();
    if (!bin) return;
    const started = Date.now();
    const child = spawn(bin, ['events', '--json'], { stdio: ['ignore', 'pipe', 'ignore'] });
    this.#child = child;
    this.#listed = Promise.withResolvers();
    this.#seq = 0;
    this.#beats = false;
    let silence: NodeJS.Timeout | undefined;
    createInterface({ input: child.stdout }).on('line', (line) => {
      if (this.#child !== child) return;
      this.#read(line);
      if (!this.#beats) return;
      clearTimeout(silence);
      silence = setTimeout(() => {
        ended();
        child.kill();
      }, this.#silentMs).unref();
    });
    const ended = () => {
      clearTimeout(silence);
      if (this.#child !== child) return;
      this.#child = undefined;
      this.#listed.resolve();
      this.#forget();
      if (Date.now() - started > MAX_RETRY_MS) this.#delay = this.#retryMs;
      this.#retry = setTimeout(() => this.#follow(), this.#delay).unref();
      this.#delay = Math.min(2 * this.#delay, MAX_RETRY_MS);
    };
    child.once('error', ended);
    child.once('exit', ended);
  }

  #read(line: string): void {
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (!isRecord(message)) return;
    if (message.method === 'heartbeat') this.#beats = true;
    const params = isRecord(message.params) ? message.params : message;
    const seq = typeof params.seq === 'number' ? params.seq : Infinity;
    if (Array.isArray(params.terminals)) {
      if (Number.isFinite(seq)) this.#seq = seq;
      const before = this.#blocks;
      this.#blocks = new Map();
      this.#folders.clear();
      this.#asked.clear();
      const live = new Set<string>();
      for (const terminal of params.terminals) {
        if (!isRecord(terminal) || typeof terminal.address !== 'string') continue;
        if (terminal.state !== 'finished') live.add(terminal.address);
        this.#status(terminal.address, terminal.status, terminal.status_ms, before.get(terminal.address));
        this.#place(terminal);
      }
      this.#live = live;
      for (const terminal of this.#seen.keys()) if (!this.#blocks.has(terminal)) this.#seen.delete(terminal);
      for (const terminal of this.#workers.keys()) if (!this.#folders.has(terminal)) this.#workers.delete(terminal);
      this.#listed.resolve();
      this.#changed();
      return this.#tellLive();
    }
    if (message.method !== 'event' || typeof params.terminal !== 'string' || seq <= this.#seq) return;
    const { terminal, type } = params;
    if (type === 'status' && isRecord(params.data)) {
      const before = this.#blocks.get(terminal);
      const worked = this.#works(terminal);
      this.#status(terminal, params.data.status, params.data.status_ms, before);
      if ((this.#works(terminal) && !worked) || (this.#blocks.has(terminal) && !before)) this.#locate(terminal);
    } else if (type === 'finished' || type === 'removed' || type === 'lost') {
      this.#status(terminal, null, Date.now(), this.#blocks.get(terminal));
      this.#live = this.#live.difference(new Set([terminal]));
    } else if (type === 'created' || type === 'restarted') {
      this.#live = this.#live.union(new Set([terminal]));
    }
    this.#changed();
    this.#tellLive();
  }

  #works = (terminal: string) => this.#workers.get(terminal) === Infinity;

  #work(terminal: string, status: unknown): void {
    const state = isRecord(status) ? status.state : null;
    // The next agent in this terminal can start in another folder.
    if (state === null) {
      this.#folders.delete(terminal);
      this.#asked.delete(terminal);
    }
    if (state === 'working') {
      this.#workers.set(terminal, Infinity);
    } else if (state === null || state === 'blocked') {
      this.#workers.delete(terminal);
    } else if (this.#works(terminal)) {
      this.#workers.set(terminal, Date.now() + this.#pauseMs);
      setTimeout(() => this.#changed(), this.#pauseMs + 1).unref();
    }
  }

  #status(terminal: string, status: unknown, at: unknown, before: Block | undefined): void {
    if (!TERMINAL.test(terminal)) return;
    this.#work(terminal, status);
    const pane = before?.pane ?? herdrPane(terminal);
    if (!isRecord(status) || status.state !== 'blocked') {
      this.#blocks.delete(terminal);
      this.#seen.delete(terminal);
      // A hook can be a moment ahead of Herdr, so an old status does not end what it said.
      for (const [id, report] of this.#reports) {
        if (paneKey(report.pane) === paneKey(pane) && (before || Number(at) > report.since + SETTLE_MS)) this.#reports.delete(id);
      }
      return;
    }
    const since = typeof at === 'number' ? at : Date.now();
    const kind = kindOf(status.kind);
    const summary = tidy(status.msg);
    const seen = this.#seen.get(terminal);
    const same = before ?? (seen?.at === since ? seen.block : undefined);
    if (same?.kind === kind && same.summary === summary) return this.#block(same, since);
    const block: Block = {
      id: `${terminal}:${since}`,
      kind,
      agent: tidy(status.app),
      terminal,
      summary,
      tenant: before?.tenant ?? null,
      since,
      pane,
    };
    const report = [...this.#reports.values()].findLast((r) => describes(r, block));
    if (report) block.id = report.id;
    this.#block(block, since);
  }

  #block(block: Block, at: number): void {
    this.#blocks.set(block.terminal, block);
    this.#seen.set(block.terminal, { at, block });
  }

  /** The folder of a terminal can change without an event, so it is asked for when an agent starts a turn or gets blocked. */
  #locate(terminal: string): void {
    const bin = this.#hc();
    if (!bin) return;
    const question = { isLate: false };
    this.#asked.set(terminal, question);
    const late = setTimeout(() => {
      question.isLate = true;
      this.#changed();
    }, this.#locateMs).unref();
    execFile(bin, ['get', terminal, '--json'], { timeout: 5_000 }, (err, stdout) => {
      clearTimeout(late);
      if (this.#asked.get(terminal) !== question) return;
      this.#asked.delete(terminal);
      try {
        if (!err) this.#place(JSON.parse(stdout));
      } catch {}
      this.#changed();
    });
  }

  #place(terminal: unknown): void {
    if (!isRecord(terminal)) return;
    const address = String(terminal.address);
    const block = this.#blocks.get(address);
    if (!block && !this.#workers.has(address) && !isRecord(terminal.status)) return;
    const cwd = isRecord(terminal.foreground) ? terminal.foreground.cwd : terminal.cwd;
    // `machine/t7` runs on another machine, where a path says nothing about the folders of this one.
    if (typeof cwd !== 'string' || address.includes('/')) return;
    this.#folders.set(address, cwd);
    if (block) block.tenant = this.#tenant(cwd);
  }
}

/** Whether a hook told of what blocks the terminal now, and not of an earlier request. */
const describes = (report: Report, block: Block) =>
  paneKey(report.pane) === paneKey(block.pane) && report.since >= block.since - SETTLE_MS;
