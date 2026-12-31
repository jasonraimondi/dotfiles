// The user's own Slack app: the only file that knows the address of Slack and the key. It can only read, because it asks for nothing but `METHODS`.
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { z } from 'zod';

/** What Slack may be asked. The key can do more than this, so nothing that writes or marks as read may get in here. */
export const METHODS = ['auth.test'] as const;
type Method = (typeof METHODS)[number];

const SCOPES = [
  'search:read.public', 'search:read.private', 'search:read.im', 'search:read.mpim',
  'channels:history', 'groups:history', 'im:history', 'mpim:history', 'users:read', 'usergroups:read',
];
/** The item and the field in the vault of the user. */
const KEY_AT = 'agent-pages/SLACK_USER_TOKEN';
/** Long enough to walk to the Mac after a press on the phone. */
const CONFIRM_MS = 120_000;
const ANSWER_MS = 10_000;
const ASK_AGAIN_MS = 1_000;
const MIN_PAUSE_MS = 1_000;
const DEFAULT_PAUSE_MS = 60_000;
const MAX_PAUSE_MS = 24 * 60 * 60_000;
const MAX_NAME = 80;
const PLAIN_ERROR = /^[a-z_]{1,80}$/;

type NamedKind = 'expires' | 'wrongKind' | 'refused' | 'denied' | 'twoFactor' | 'moving' | 'down';
/**
 * Why the key does not work. `unconfirmed` is a prompt without an answer in time, `unreadable` one that was refused or gave
 * no key, `wrongKind` no user token, `refused` a key that Slack does not take, `denied` an app that the workspace does not
 * let in, `twoFactor` an account that has to set that up first, `moving` a workspace on its way into an organization, `down`
 * a fault of Slack itself, `unknown` any other error, with its name if that is a plain one, and `silent` no answer in a
 * known form.
 */
type Problem =
  | { kind: 'unconfirmed' | 'silent' | NamedKind }
  | { kind: 'unknown'; error: string | null }
  | { kind: 'unreadable'; keyAt: string }
  | { kind: 'scopes'; missing: string[] }
  | { kind: 'paused'; until: number };
type State = Problem | { kind: 'unchecked' | 'confirming' | 'asking' } | { kind: 'works'; user: string; team: string; readAt: number };

class Fault extends Error {
  problem: Problem;
  constructor(problem: Problem) {
    super(problem.kind);
    this.problem = problem;
  }
}

const KINDS: Record<string, NamedKind> = {
  token_expired: 'expires',
  not_allowed_token_type: 'wrongKind',
  invalid_auth: 'refused', not_authed: 'refused', token_revoked: 'refused', account_inactive: 'refused',
  access_denied: 'denied', team_access_not_granted: 'denied', enterprise_is_restricted: 'denied', accesslimited: 'denied',
  no_permission: 'denied', ekm_access_denied: 'denied',
  two_factor_setup_required: 'twoFactor',
  org_login_required: 'moving', team_added_to_org: 'moving',
  internal_error: 'down', fatal_error: 'down', service_unavailable: 'down',
};

const Answer = z.discriminatedUnion('ok', [z.looseObject({ ok: z.literal(true) }), z.object({ ok: z.literal(false), error: z.string() })]);
const name = z.string().transform((text) => (text.length > MAX_NAME ? `${text.slice(0, MAX_NAME)}…` : text));
const Owner = z.object({ user: name, team: name });

/**
 * Where the key goes, and the program that prints it. With an address for tests the program comes from the tests too, so
 * a changed address never gets the real key.
 */
function endpoint(): { url: string; program: string | undefined } {
  const { AGENT_PAGES_SLACK_URL: url, AGENT_PAGES_SLACK_SECRET: program } = process.env;
  return url
    ? { url, program }
    : { url: 'https://slack.com/api/', program: join(import.meta.dirname, '..', '..', 'bin', 'secret') };
}

/** Asks for the finger of the user and gives what the program printed. Every way out ends the program. */
async function readSecret(program: string, signal: AbortSignal): Promise<string> {
  const { promise, resolve, reject } = Promise.withResolvers<string>();
  const child = spawn(program, ['--touch-id', KEY_AT], {
    // The agent whose command started the server can lack the folder of Homebrew, where `op` is. With its cache on, `op` leaves a process behind.
    env: { ...process.env, PATH: `${process.env.PATH}:/opt/homebrew/bin:/usr/local/bin`, OP_CACHE: 'false' },
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  const end = () => { child.kill('SIGKILL'); };
  /** A prompt that nobody answers would outlive a server that a signal ends. */
  const onSignal = (signalName: NodeJS.Signals) => {
    end();
    process.kill(process.pid, signalName);
  };
  const signals = ['SIGTERM', 'SIGINT', 'SIGHUP'] as const;
  const unreadable = () => reject(new Fault({ kind: 'unreadable', keyAt: KEY_AT }));
  const stopped = () => reject(new Error('stopped'));
  let printed = '';
  child.stdout.setEncoding('utf8').on('data', (text: string) => { printed += text; });
  child.on('error', unreadable);
  child.on('close', (code) => (code === 0 ? resolve(printed.trim()) : unreadable()));
  const limit = setTimeout(() => reject(new Fault({ kind: 'unconfirmed' })), CONFIRM_MS);
  signal.addEventListener('abort', stopped);
  for (const signalName of signals) process.once(signalName, onSignal);
  process.once('exit', end);
  try {
    return await promise;
  } finally {
    clearTimeout(limit);
    signal.removeEventListener('abort', stopped);
    for (const signalName of signals) process.off(signalName, onSignal);
    process.off('exit', end);
    end();
  }
}

async function readKey(signal: AbortSignal): Promise<string> {
  const { program } = endpoint();
  const key = program ? await readSecret(program, signal) : '';
  if (!key) throw new Fault({ kind: 'unreadable', keyAt: KEY_AT });
  if (/^xoxe[.-]/.test(key)) throw new Fault({ kind: 'expires' });
  if (!/^xoxp-[\x21-\x7e]+$/.test(key)) throw new Fault({ kind: 'wrongKind' });
  return key;
}

function pauseOf(res: Response): number {
  const seconds = Number(res.headers.get('retry-after') ?? NaN);
  return Number.isFinite(seconds) ? Math.min(Math.max(seconds * 1000, MIN_PAUSE_MS), MAX_PAUSE_MS) : DEFAULT_PAUSE_MS;
}

/** The scopes that the key lacks, or null when Slack does not say which it has. */
function missingIn(res: Response): string[] | null {
  const scopes = res.headers.get('x-oauth-scopes')?.split(',').map((scope) => scope.trim());
  return scopes ? SCOPES.filter((scope) => !scopes.includes(scope)) : null;
}

/**
 * The key of the user's own Slack app, and what came of its last check. Only `check()` can ask for a finger. The key stays
 * in memory while it works, so one finger is enough until `stop()`.
 */
export class SlackApp {
  #key: string | null = null;
  #readAt = 0;
  #state: State = { kind: 'unchecked' };
  #running: AbortController | null = null;

  view() {
    const now = Date.now();
    const pause = this.#state.kind === 'paused' ? Math.max(this.#state.until - now, 0) : 0;
    return {
      ...this.#state,
      canCheck: !this.#running && pause === 0,
      askAgainIn: this.#running ? ASK_AGAIN_MS : pause || undefined,
    };
  }

  /** Begins a check, unless one runs or Slack asked for a pause. */
  check(): void {
    if (this.view().canCheck) void this.#check();
  }

  /** Ends a check and its prompt, and forgets the key. A pause that Slack asked for stays. */
  stop(): void {
    this.#running?.abort();
    this.#running = null;
    this.#key = null;
    if (this.#state.kind !== 'paused') this.#state = { kind: 'unchecked' };
  }

  async #check(): Promise<void> {
    const running = new AbortController();
    this.#running = running;
    this.#state = { kind: this.#key ? 'asking' : 'confirming' };
    let result: State;
    try {
      if (!this.#key) {
        const key = await readKey(running.signal);
        if (this.#running !== running) return;
        this.#key = key;
        this.#readAt = Date.now();
        this.#state = { kind: 'asking' };
      }
      const { user, team } = await this.call('auth.test', running.signal);
      result = { kind: 'works', user, team, readAt: this.#readAt };
    } catch (err) {
      result = err instanceof Fault ? err.problem : { kind: 'silent' };
    }
    if (this.#running !== running) return;
    this.#running = null;
    this.#state = result;
    // The user can put another key in the place of one that does not work, and it is read only while none is in memory.
    if (!['works', 'silent', 'down', 'paused'].includes(result.kind)) this.#key = null;
  }

  /** Asks Slack with the key in memory. It throws no error of `fetch`, which can quote the key. */
  async call(method: Method, signal?: AbortSignal): Promise<z.infer<typeof Owner>> {
    if (!METHODS.includes(method)) throw new Error('this method of Slack is not on the list');
    if (!this.#key) throw new Fault({ kind: 'unreadable', keyAt: KEY_AT });
    let res: Response;
    let body: unknown;
    try {
      const limit = AbortSignal.timeout(ANSWER_MS);
      res = await fetch(endpoint().url + method, {
        method: 'POST',
        redirect: 'error',
        signal: signal ? AbortSignal.any([signal, limit]) : limit,
        headers: { authorization: `Bearer ${this.#key}` },
      });
      body = await res.json().catch(() => null);
    } catch {
      if (!signal?.aborted) console.error('slack app: no answer');
      throw new Fault({ kind: 'silent' });
    }
    const fail = (problem: Problem) => {
      console.error(`slack app: ${problem.kind}, status ${res.status}`);
      return new Fault(problem);
    };
    const { data: answer } = Answer.safeParse(body);
    const error = answer?.ok === false ? answer.error : null;
    if (res.status === 429 || error === 'ratelimited') throw fail({ kind: 'paused', until: Date.now() + pauseOf(res) });
    if (error !== null && Object.hasOwn(KINDS, error)) throw fail({ kind: KINDS[error] });
    const isOk = res.ok && answer?.ok;
    const missing = missingIn(res);
    if (missing?.length && (isOk || error === 'missing_scope')) throw fail({ kind: 'scopes', missing });
    if (error !== null) throw fail({ kind: 'unknown', error: PLAIN_ERROR.test(error) ? error : null });
    const { data: owner } = Owner.safeParse(body);
    if (!isOk || !missing || !owner) throw fail({ kind: 'silent' });
    return owner;
  }
}
