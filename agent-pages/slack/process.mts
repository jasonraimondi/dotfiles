// The `claude` process of one look: how it starts, what it may know of this Mac, and that it surely ends.
import { type ChildProcessByStdio, spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { which } from '../hosts.mts';
import { isRecord } from '../http.mts';
import { ensureHomeDir, home } from '../store.mts';
import { Fault, type FaultKind } from './look.mts';

/** Where the program is. The server can lack the folder in its `PATH`. A test names a stand-in. */
const program = () => process.env.AGENT_PAGES_CLAUDE ?? which('claude') ?? join(homedir(), '.local', 'bin', 'claude');

function environment(): NodeJS.ProcessEnv {
  const { USER, TMPDIR } = process.env;
  return { HOME: homedir(), PATH: '/usr/bin:/bin', ...(USER && { USER }), ...(TMPDIR && { TMPDIR }) };
}

function emptyFolder(): string {
  ensureHomeDir();
  const folder = join(home(), 'slack');
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  return folder;
}

export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** One `claude` process, over whose input and output the server talks. The first fault ends it. */
export class ClaudeProcess {
  #child: ChildProcessByStdio<Writable, Readable, null>;
  #over = Promise.withResolvers<never>();
  #rest = '';
  #limit: NodeJS.Timeout;
  #signal: AbortSignal;
  #take: (message: Record<string, unknown>) => void;

  /** `take` gets each message that the process writes. */
  constructor(args: string[], take: (message: Record<string, unknown>) => void, signal: AbortSignal, limitMs: number) {
    this.#signal = signal;
    this.#take = take;
    this.#over.promise.catch(() => {});
    this.#child = spawn(program(), args, { cwd: emptyFolder(), env: environment(), stdio: ['pipe', 'pipe', 'ignore'] });
    this.#child.on('error', () => this.fail('missing'));
    this.#child.on('close', () => this.fail('ended'));
    this.#child.stdin.on('error', () => {});
    this.#child.stdout.setEncoding('utf8').on('data', (chunk: string) => this.#read(chunk));
    this.#limit = setTimeout(() => this.fail('slow'), limitMs);
    signal.addEventListener('abort', this.#stop);
    for (const name of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.once(name, this.#onSignal);
    process.once('exit', this.#onExit);
    if (signal.aborted) this.#stop();
  }

  #stop = () => this.fail('stopped');

  /** A process that hangs would outlive a server that a signal ends. */
  #onSignal = (name: NodeJS.Signals) => {
    this.end();
    process.kill(process.pid, name);
  };

  /** The same after an uncaught exception. */
  #onExit = () => this.end();

  fail(kind: FaultKind): void {
    this.#over.reject(new Fault(kind));
    this.end();
  }

  end(): void {
    clearTimeout(this.#limit);
    this.#signal.removeEventListener('abort', this.#stop);
    for (const name of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.off(name, this.#onSignal);
    process.off('exit', this.#onExit);
    this.#child.kill('SIGKILL');
  }

  /** Waits for a promise, or throws the fault that comes first. */
  orFault = <T,>(promise: Promise<T>): Promise<T> => Promise.race([promise, this.#over.promise]);

  write(message: object): void {
    this.#child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  /** Not with `readline`, which also breaks a line at characters that JSON leaves in the text of a message. */
  #read(chunk: string): void {
    const lines = (this.#rest + chunk).split('\n');
    this.#rest = lines.pop()!;
    for (const line of lines) {
      const message = parseJson(line);
      if (isRecord(message)) this.#take(message);
    }
  }
}
