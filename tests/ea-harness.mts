import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { type Exec, type LaunchDesk, Launcher } from '../agent-pages/ea/launch.mts';
import { dirId } from '../agent-pages/store.mts';

export type Fake = { address: string; status: { state: string } | null; program: string | null; labels: Record<string, string>; records?: unknown; parent?: string };

/** A home, a notebook, a trusted repository and a desk, with a Herdr that keeps its terminals in memory. */
export function setUp(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'ea-launch-')));
  // A command that a test did not wait for can still write a file.
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  const [home, notebook, tenant, dir, pagesHome] = ['user', 'notebook', 'code/shop', 'desk', 'home'].map((name) => {
    const folder = join(root, name);
    mkdirSync(folder, { recursive: true });
    return folder;
  });
  const before = { ...process.env };
  t.after(() => {
    for (const key of ['HOME', 'AI_NOTEBOOK_PATH', 'AGENT_PAGES_HOME']) process.env[key] = before[key];
    if (before.AI_NOTEBOOK_PATH === undefined) delete process.env.AI_NOTEBOOK_PATH;
    if (before.AGENT_PAGES_HOME === undefined) delete process.env.AGENT_PAGES_HOME;
  });
  Object.assign(process.env, { HOME: home, AI_NOTEBOOK_PATH: notebook, AGENT_PAGES_HOME: pagesHome });
  const trust = (projects: object | string) =>
    writeFileSync(join(home, '.claude.json'), typeof projects === 'string' ? projects : JSON.stringify({ projects }));
  trust({ [tenant]: { hasTrustDialogAccepted: true } });
  mkdirSync(join(dir, 'briefs'));
  writeFileSync(join(dir, 'briefs', '1.json'), '{}');

  const id = dirId(dir);
  const terminals = new Map<string, Fake>();
  const calls: string[][] = [];
  const herdr = {
    terminals,
    calls,
    runs: () => calls.filter(([command]) => command === 'run'),
    spaces: '{"spaces":[]}',
    /** Gives an answer in place of the usual one, or nothing to go on. */
    instead: (_args: string[]): Awaited<ReturnType<Exec>> | undefined => undefined,
    afterRun: async () => {},
  };
  const ok = (value: unknown) => ({ code: 0, stdout: JSON.stringify(value), stderr: '' });
  const refused = (code: number, kind: string, message: string) => ({ code, stdout: '', stderr: JSON.stringify({ error: { kind, message } }) });
  const exec: Exec = async (bin, args) => {
    if (bin === 'herdr-app') return { code: 0, stdout: herdr.spaces, stderr: '' };
    calls.push(args);
    await new Promise((resolve) => setTimeout(resolve, 5));
    const other = herdr.instead(args);
    if (other) return other;
    const shown = (f: Fake) => ({ address: f.address, state: 'live', status: f.status, foreground: { name: f.program }, labels: f.labels, records: f.records, ...(f.parent && { parent: f.parent }) });
    const valueOf = (name: string) => args.flatMap((arg, i) => (arg === name ? [args[i + 1]] : []));
    if (args[0] === 'ls') {
      return ok({ terminals: [...terminals.values()].filter((f) => valueOf('--label').every((l) => `ea.desk=${f.labels['ea.desk']}` === l)).map(shown) });
    }
    if (args[0] === 'run') {
      if ([...terminals.values()].some((f) => f.labels.name === valueOf('--name')[0])) return refused(1, 'name_taken', 'taken');
      const address = `t${99 + herdr.runs().length}`;
      const labels = Object.fromEntries(valueOf('--label').map((l) => l.split('=')));
      terminals.set(address, { address, status: null, program: 'zsh', labels: { ...labels, name: valueOf('--name')[0] } });
      await herdr.afterRun();
      return ok({ address });
    }
    const found = terminals.get(args[1]);
    if (!found) return refused(3, 'not_found', 'none');
    if (args[0] === 'kill') terminals.delete(args[1]);
    return ok(shown(found));
  };
  const desk: LaunchDesk = { dir, tenant };
  const dirs = [dir];
  let idle = true;
  let unread = false;
  const changes: string[] = [];
  const make = (options: Partial<ConstructorParameters<typeof Launcher>[0]> = {}) => new Launcher({
    desk: (asked) => (asked === id ? desk : undefined),
    ids: () => [id],
    dirs: () => dirs,
    isIdle: () => idle,
    hasUnread: () => unread,
    onChange: (changed) => { changes.push(changed); },
    exec,
    find: (name) => name,
    freshMs: 0,
    killMs: 300,
    ...options,
  });
  /** Another desk, which has no brief yet. */
  const addDesk = () => {
    const other = join(root, `desk-${dirs.length + 1}`);
    mkdirSync(other);
    dirs.push(other);
    return other;
  };
  /** A wait of this process, as if it ran in `terminal`. */
  const waitIn = (terminal?: string, on = dir) => {
    const folder = join(pagesHome, 'waiters', dirId(on));
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, `${process.pid}.json`), JSON.stringify({
      startedAt: new Date().toISOString(), ...(terminal && { agentPane: { host: 'herdr', id: terminal, label: 'x', raise: [] } }),
    }));
    return () => rmSync(folder, { recursive: true, force: true });
  };
  const pane = (address: string, host: 'herdr' | 'rex' = 'herdr') => ({ host, id: address, label: `${host} ${address}`, raise: [] });
  const age = (ms: number) => {
    const at = new Date(Date.now() - ms);
    for (const folder of ['', 'briefs', 'submissions', 'attachments']) {
      if (!existsSync(join(dir, folder))) continue;
      for (const f of readdirSync(join(dir, folder), { withFileTypes: true })) if (f.isFile()) utimesSync(join(dir, folder, f.name), at, at);
    }
    const launch = JSON.parse(readFileSync(join(dir, 'ea.json'), 'utf8'));
    writeFileSync(join(dir, 'ea.json'), JSON.stringify({ ...launch, at: at.toISOString() }));
  };
  return { root, home, notebook, tenant, dir, id, desk, herdr, terminals, exec, make, addDesk, waitIn, pane, trust, age, changes, setIdle: (now: boolean) => { idle = now; }, setUnread: (now: boolean) => { unread = now; } };
}
