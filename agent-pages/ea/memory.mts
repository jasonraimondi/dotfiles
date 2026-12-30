/**
 * How full the memory of a desk's EA is, and whether the user still uses an old one, from the log that Claude Code keeps
 * of each session. The log holds private text, so only numbers, a yes or a no leave this file.
 */
import { readdirSync, statSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { isRecord } from '../http.mts';
import { dirId, home, readJson, writeJson } from '../store.mts';
import { matchesWaiter } from '../waiter.mts';
import { lastTerminal } from './launch.mts';

export type Memory = {
  /** The size of the context at the last answer, or null when it was cut since. */
  tokens: number | null;
  /** How often Claude Code replaced the conversation with a summary. */
  cuts: number;
  /** The size at which it did so last. */
  cutFrom?: number;
};

type Log = Memory & {
  ino: number;
  offset: number;
  /** The ids of the answers, cuts and messages so far. */
  seen: Set<unknown>;
  /** When each answer came. */
  answers: number[];
  /** When the user last wrote, or NaN once that cannot be told. */
  usedAt: number;
};

const READ_BYTES = 1024 * 1024;
const NEWLINE = 0x0a;
const eaPath = (dir: string) => join(home(), 'eas', `${dirId(dir)}.json`);

type Env = Record<string, string | undefined>;

/** The process of the calling Claude Code, or undefined for another agent. */
export function claudePid(env: Env = process.env): number | undefined {
  // An agent that was started from Claude Code has its variables too.
  const isClaude = env.AI_AGENT?.startsWith('claude-code') && !env.ANTIGRAVITY_CONVERSATION_ID && !env.CODEX_THREAD_ID;
  const pid = isClaude ? Number(env.CLAUDE_PID) : 0;
  return pid > 0 ? pid : undefined;
}

export const terminalId = (env: Env = process.env) => env.HC_TERMINAL_ID || env.REX_BLOCK || undefined;

/** Remembers the calling agent, and its terminal, as the EA of a desk. The process goes by its number, because the session in it can change. */
export function recordEa(dir: string, env: Env = process.env): void {
  writeJson(eaPath(dir), { at: new Date().toISOString(), terminal: terminalId(env), pid: claudePid(env) });
}

/** The agent that last waited on a desk. */
export function eaOf(dir: string): { at: string; terminal?: string; pid?: number } | null {
  const ea = readJson(eaPath(dir));
  return isRecord(ea) && typeof ea.at === 'string' ? ea as { at: string } : null;
}

/**
 * The memory of the EA of a desk in `terminal`, null when it is not known, or undefined when that EA is gone.
 * A new EA can work on the desk before its first wait, while the one before it still runs. So the terminal has to be
 * the one of the last wait, and also the last one from which an agent worked on the desk.
 */
export async function readMemory(dir: string, terminal: string | undefined): Promise<Memory | null | undefined> {
  const ea = eaOf(dir);
  if (!terminal || ea?.terminal !== terminal || lastTerminal(dir) !== terminal) return null;
  if (typeof ea.pid !== 'number') return null;
  const runs = matchesWaiter(ea.pid, ea.at);
  if (!runs) return runs === false ? undefined : null;
  const log = await readSession(ea.pid);
  if (!log) return null;
  const { tokens, cuts, cutFrom } = log;
  return tokens === null && cuts === 0 ? null : { tokens, cuts, ...(cutFrom !== undefined && { cutFrom }) };
}

/** Whether the user wrote in the session of an old EA after it lost the desk at `end`, or null when that is not known. */
export async function isUsedSince({ pid, at }: { pid: number; at: string }, end: string): Promise<boolean | null> {
  const log = await readSession(pid);
  const [from, to] = [Date.parse(at), Date.parse(end)];
  // An EA answers between its last wait and the end of the handover. A log without that is of another conversation, as after a /clear.
  if (!log?.answers.some((answer) => answer >= from && answer <= to) || Number.isNaN(log.usedAt)) return null;
  return log.usedAt > to;
}

/** The log of the session that a process of Claude Code is in now, or null when it is not known. */
async function readSession(pid: number): Promise<Log | null> {
  const session = readJson(join(homedir(), '.claude', 'sessions', `${pid}.json`));
  if (!isRecord(session) || typeof session.sessionId !== 'string' || !/^[\w-]+$/.test(session.sessionId)) return null;
  try {
    const path = logOf(session.sessionId);
    return path ? await readLog(path) : null;
  } catch {
    return null;
  }
}

/** The log of a session. A session that moves to another folder can leave an old one behind. */
function logOf(sessionId: string): string | undefined {
  const projects = join(homedir(), '.claude', 'projects');
  return readdirSync(projects).flatMap((project) => {
    const path = join(projects, project, `${sessionId}.jsonl`);
    const at = statSync(path, { throwIfNoEntry: false })?.mtimeMs;
    return at === undefined ? [] : [{ path, at }];
  }).sort((a, b) => b.at - a.at)[0]?.path;
}

const logs = new Map<string, Promise<Log | null>>();

/** Reads what a log got since the last look. Looks at one log wait for each other, so that none counts a line twice. */
function readLog(path: string): Promise<Log> {
  const next = (logs.get(path) ?? Promise.resolve(null)).then((before) => readOn(path, before));
  logs.set(path, next.catch(() => null));
  return next;
}

async function readOn(path: string, before: Log | null): Promise<Log> {
  const file = await open(path);
  try {
    const { ino, size } = await file.stat();
    const chunk = Buffer.alloc(READ_BYTES);
    // A log that was cut short in place can have grown past the old end since.
    const goesOn = before?.ino === ino && before.offset <= size &&
      (before.offset === 0 || ((await file.read(chunk, 0, 1, before.offset - 1)).bytesRead === 1 && chunk[0] === NEWLINE));
    const log: Log = goesOn ? { ...before } : { ino, offset: 0, tokens: null, cuts: 0, seen: new Set(), answers: [], usedAt: -Infinity };
    let rest = Buffer.alloc(0);
    for (let at = log.offset; at < size;) {
      const { bytesRead } = await file.read(chunk, 0, READ_BYTES, at);
      if (bytesRead === 0) break;
      at += bytesRead;
      const data = Buffer.concat([rest, chunk.subarray(0, bytesRead)]);
      const end = data.lastIndexOf(NEWLINE) + 1;
      for (const line of data.toString('utf8', 0, end).split('\n')) take(log, line);
      log.offset += end;
      rest = data.subarray(end);
    }
    return log;
  } finally {
    await file.close();
  }
}

function take(log: Log, line: string): void {
  if (line && !line.endsWith('}')) {
    log.usedAt = NaN;
    return;
  }
  // Most of a log is other lines, some of several megabytes.
  // The result of a tool is an entry of the user too.
  const canBeMessage = ['"user"', '"queued_command"', '"local_command"'].some((mark) => line.includes(mark)) && !line.includes('"toolUseResult"');
  if (!canBeMessage && !line.includes('"assistant"') && !line.includes('"compact_boundary"')) return;
  let entry: unknown;
  try {
    entry = JSON.parse(line);
  } catch {
    if (canBeMessage) log.usedAt = NaN;
    return;
  }
  if (!isRecord(entry) || entry.isSidechain) return;
  // Claude Code can write old lines again, also after a cut.
  if (entry.uuid !== undefined && log.seen.has(entry.uuid)) return;
  log.seen.add(entry.uuid);
  if (entry.type === 'system' && entry.subtype === 'compact_boundary') {
    const from = isRecord(entry.compactMetadata) ? entry.compactMetadata.preTokens : undefined;
    log.cuts += 1;
    log.tokens = null;
    log.cutFrom = typeof from === 'number' ? from : undefined;
  }
  if (canBeMessage && isOfUser(entry)) log.usedAt = Math.max(log.usedAt, Date.parse(String(entry.timestamp)));
  if (entry.type === 'assistant') log.answers.push(Date.parse(String(entry.timestamp)));
  if (entry.type === 'assistant' && isRecord(entry.message) && isRecord(entry.message.usage)) {
    const { input_tokens, cache_creation_input_tokens, cache_read_input_tokens, output_tokens } = entry.message.usage;
    const size = [input_tokens, cache_creation_input_tokens, cache_read_input_tokens, output_tokens]
      .reduce((sum: number, n) => sum + (typeof n === 'number' ? n : 0), 0);
    if (size > 0) log.tokens = size;
  }
}

/**
 * Whether an entry can be something that the user wrote. Claude Code also logs what it gives a session itself as entries
 * of the user, and marks those that it knows of, so an entry with no such mark counts as his.
 */
function isOfUser(entry: Record<string, unknown>): boolean {
  // Some commands, such as /rename, are logged only in this way.
  if (entry.type === 'system' && entry.subtype === 'local_command') return true;
  // What comes during a turn is logged as an attachment.
  const isQueued = entry.type === 'attachment' && isRecord(entry.attachment) && entry.attachment.type === 'queued_command';
  const input = isQueued ? entry.attachment as Record<string, unknown> : entry;
  if (!isQueued && entry.type !== 'user') return false;
  const kind = isRecord(input.origin) ? input.origin.kind : undefined;
  return !(input.isMeta || input.isCompactSummary || kind === 'task-notification' || kind === 'peer');
}
