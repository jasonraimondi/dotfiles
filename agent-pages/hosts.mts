import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { basename, delimiter, isAbsolute, join } from 'node:path';
import { InputError, isRecord } from './http.mts';

/**
 * Where an agent runs, recorded at push so a page can bring the user back to
 * it. `bin` is an absolute path because the server runs detached, with
 * whatever PATH it started with.
 */
export type AgentPane = {
  host: 'herdr' | 'rex' | 'app';
  id: string;
  label: string;
  bin?: string;
  /** Arguments to `open` that bring the host app to the front. */
  raise: string[];
};

/** Runs a command and resolves with its exit code. */
export type Runner = (bin: string, args: string[]) => Promise<number>;

type Env = Record<string, string | undefined>;
type Which = (name: string) => string | undefined;

/** The commands the server may run to focus a pane, by host. */
export const PANE_COMMANDS = { herdr: 'herdr-app', rex: 'rex' } as const;

const REX_BIN = '/Applications/Rex.app/Contents/Helpers/Rex Server.rex/Contents/MacOS/rex';

type Host = {
  detect(env: Env, which: Which): AgentPane | undefined;
  focus(pane: AgentPane, run: Runner): Promise<'shown' | 'gone'>;
};

/** Focuses a pane by its host's command; the app is raised either way. */
function paneHost(
  host: 'herdr' | 'rex',
  name: string,
  envKey: string,
  raise: string[],
  focusArgs: (id: string) => string[],
  fallbackBin?: string,
): Host {
  return {
    detect(env, which) {
      const id = env[envKey];
      if (!id) return undefined;
      const bin = which(PANE_COMMANDS[host]) ??
        (fallbackBin && existsSync(fallbackBin) ? fallbackBin : undefined);
      if (!bin) return { host: 'app', id, label: name, raise };
      return { host, id, label: `${name} ${id}`, bin, raise };
    },
    async focus(pane, run) {
      const code = await run(pane.bin!, focusArgs(pane.id));
      await run('open', pane.raise);
      return code === 0 ? 'shown' : 'gone';
    },
  };
}

const herdr = paneHost(
  'herdr',
  'Herdr',
  'HC_TERMINAL_ID',
  ['-b', 'dev.herdr.app'],
  (id) => ['do', 'agent.focus', '--terminal', id],
);

const rex = paneHost(
  'rex',
  'Rex',
  'REX_BLOCK',
  ['-b', 'com.superlogical.rex'],
  (id) => ['focus', id],
  REX_BIN,
);

const app: Host = {
  detect(env) {
    const program = env.TERM_PROGRAM;
    if (!program) return undefined;
    const name = program.replace(/\.app$/, '');
    const bundle = env.__CFBundleIdentifier;
    return {
      host: 'app',
      id: program,
      label: name,
      raise: bundle ? ['-b', bundle] : ['-a', name],
    };
  },
  async focus(pane, run) {
    await run('open', pane.raise);
    return 'shown';
  },
};

const HOSTS = { herdr, rex, app };

export function which(name: string, path = process.env.PATH ?? ''): string | undefined {
  return path.split(delimiter).filter(Boolean).map((dir) => join(dir, name))
    .find((file) => existsSync(file));
}

/** The agent pane of the calling process, from the environment its host sets. */
export function detectPane(env: Env, find: Which = which): AgentPane | undefined {
  return herdr.detect(env, find) ?? rex.detect(env, find) ?? app.detect(env, find);
}

/** Checks a pane sent on a push before storing it, so focus only ever runs a known host command. */
export function parseAgentPane(p: unknown): AgentPane | null {
  if (p === undefined || p === null) return null;
  const bad = (why: string) => new InputError(`agentPane ${why}`);
  if (!isRecord(p)) throw bad('is not an object');
  const { host, id, label, bin, raise } = p;
  if (host !== 'herdr' && host !== 'rex' && host !== 'app') {
    throw bad('.host must be herdr, rex or app');
  }
  if (typeof id !== 'string' || id === '' || typeof label !== 'string') {
    throw bad('needs an "id" and a "label"');
  }
  if (
    !Array.isArray(raise) || raise.length !== 2 ||
    (raise[0] !== '-a' && raise[0] !== '-b') || typeof raise[1] !== 'string'
  ) {
    throw bad('.raise must be ["-a", app] or ["-b", bundle id]');
  }
  if (host === 'app') return { host, id, label, raise };
  if (
    typeof bin !== 'string' || !isAbsolute(bin) || basename(bin) !== PANE_COMMANDS[host]
  ) {
    throw bad(`.bin must be an absolute path to ${PANE_COMMANDS[host]}`);
  }
  return { host, id, label, bin, raise };
}

const execRunner: Runner = (bin, args) =>
  new Promise((resolve) => {
    execFile(bin, args, { timeout: 5_000 }, (err) => {
      resolve(err ? (typeof err.code === 'number' ? err.code : 1) : 0);
    });
  });

export function focusPane(pane: AgentPane, run: Runner = execRunner): Promise<'shown' | 'gone'> {
  return HOSTS[pane.host].focus(pane, run);
}
