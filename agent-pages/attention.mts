import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { isAbsolute } from 'node:path';
import { createInterface } from 'node:readline';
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

/** A terminal that Herdr says is blocked. */
type Block = Alert & { terminal: string };
/** What the hook of an agent said about one request for permission. */
type Report = Alert & { expires: number };

export const MAX_SUMMARY = 200;
/** How far apart the hook and Herdr can tell of the same request. */
const SETTLE_MS = 2_000;
const MAX_RETRY_MS = 60_000;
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
  /** Called when `alerts()` gives something else than before. */
  onChange(): void;
  hc?: () => string | undefined;
  graceMs?: number;
  retryMs?: number;
  ttlMs?: number;
};

/** Which agents wait on the user now: what Herdr tells while a page is open, and what the hooks of agents send. */
export class Attention {
  #onChange: () => void;
  #hc: () => string | undefined;
  #graceMs: number;
  #retryMs: number;
  #ttlMs: number;

  #blocks = new Map<string, Block>();
  #reports = new Map<string, Report>();
  /** The last block of each terminal and the time of its status. It outlives `#blocks`, so that an incident keeps its id. */
  #seen = new Map<string, { at: number; block: Block }>();
  #tenants = new Map<string, string>();
  #shown = '[]';

  #following = false;
  #child: ChildProcess | undefined;
  #seq = 0;
  #delay: number;
  #grace: NodeJS.Timeout | undefined;
  #retry: NodeJS.Timeout | undefined;

  constructor({ onChange, hc = () => which('hc'), graceMs = 20_000, retryMs = 1_000, ttlMs = 10 * 60_000 }: Options) {
    this.#onChange = onChange;
    this.#hc = hc;
    this.#graceMs = graceMs;
    this.#retryMs = retryMs;
    this.#delay = retryMs;
    this.#ttlMs = ttlMs;
  }

  /** The longest wait comes first. A terminal shows once, with the words of its hook where it has one. */
  alerts(): Alert[] {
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
    return [...blocks, ...alone].sort((a, b) => a.since - b.since);
  }

  /** Follows Herdr only while a page is open, and for a moment after, so that a reload does not start it again. */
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

  stop(): void {
    this.#following = false;
    clearTimeout(this.#grace);
    clearTimeout(this.#retry);
    this.#grace = undefined;
    const child = this.#child;
    this.#child = undefined;
    child?.kill();
    this.#blocks.clear();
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
    const now = JSON.stringify(this.alerts());
    if (now === this.#shown) return;
    this.#shown = now;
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
    this.#seq = 0;
    createInterface({ input: child.stdout }).on('line', (line) => {
      if (this.#child === child) this.#read(line);
    });
    const ended = () => {
      if (this.#child !== child) return;
      this.#child = undefined;
      // Nobody would say now that a terminal goes on, so none of them may stay on the page.
      this.#blocks.clear();
      this.#changed();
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
    const params = isRecord(message.params) ? message.params : message;
    const seq = typeof params.seq === 'number' ? params.seq : Infinity;
    if (Array.isArray(params.terminals)) {
      if (Number.isFinite(seq)) this.#seq = seq;
      const before = this.#blocks;
      this.#blocks = new Map();
      for (const terminal of params.terminals) {
        if (!isRecord(terminal) || typeof terminal.address !== 'string') continue;
        this.#status(terminal.address, terminal.status, terminal.status_ms, before.get(terminal.address));
        this.#place(terminal);
      }
      for (const terminal of this.#seen.keys()) if (!this.#blocks.has(terminal)) this.#seen.delete(terminal);
      return this.#changed();
    }
    if (message.method !== 'event' || typeof params.terminal !== 'string' || seq <= this.#seq) return;
    const { terminal, type } = params;
    if (type === 'status' && isRecord(params.data)) {
      const before = this.#blocks.get(terminal);
      this.#status(terminal, params.data.status, params.data.status_ms, before);
      if (this.#blocks.has(terminal) && !before) this.#locate(terminal);
    } else if (type === 'finished' || type === 'removed' || type === 'lost') {
      this.#status(terminal, null, Date.now(), this.#blocks.get(terminal));
    }
    this.#changed();
  }

  #status(terminal: string, status: unknown, at: unknown, before: Block | undefined): void {
    if (!TERMINAL.test(terminal)) return;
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

  /** The folder of a terminal can change without an event, so it is asked for when the terminal gets blocked. */
  #locate(terminal: string): void {
    const bin = this.#hc();
    if (!bin) return;
    execFile(bin, ['get', terminal, '--json'], { timeout: 5_000 }, (err, stdout) => {
      if (err) return;
      try {
        this.#place(JSON.parse(stdout));
      } catch {
        return;
      }
      this.#changed();
    });
  }

  #place(terminal: unknown): void {
    if (!isRecord(terminal)) return;
    const block = this.#blocks.get(String(terminal.address));
    if (!block) return;
    const cwd = isRecord(terminal.foreground) ? terminal.foreground.cwd : terminal.cwd;
    // `machine/t7` runs on another machine, where a path says nothing about the folders of this one.
    if (typeof cwd === 'string' && !block.terminal.includes('/')) block.tenant = this.#tenant(cwd);
  }
}

/** Whether a hook told of what blocks the terminal now, and not of an earlier request. */
const describes = (report: Report, block: Block) =>
  paneKey(report.pane) === paneKey(block.pane) && report.since >= block.since - SETTLE_MS;
