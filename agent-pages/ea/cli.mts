import { realpathSync, statSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import {
  announce,
  call,
  ensureServer,
  flag,
  hasFlag,
  openPage,
  parseTimeout,
  poll,
  positional,
  readJsonFile,
  runCli,
  UsageError,
} from '../client.mts';
import { detectPane } from '../hosts.mts';
import { pageUrls, readServerInfo } from '../store.mts';
import { tenantKey, tenantName, tenantOf } from '../tenant.mts';
import { parseBrief, unaskedWaits } from './brief.mts';
import { submissionLog } from './log.mts';
import { nextLines } from './next.mts';
import {
  allSubmissions,
  claimSubmission,
  deskFacts,
  deskPath,
  hasBrief,
  listDesks,
  markHandled,
  newestDesk,
  requireSubmission,
} from './server.mts';
import { acquireWaiter, liveWaiters } from '../waiter.mts';

const USAGE = `usage:
  ea-page next [<dir>]
      Print what to do on the desk <dir> (or the newest desk of this tenant
      when <dir> is omitted), most urgent first, from its files alone: "do"
      lines for you, "wait" for what is open for the user or blocked, "note"
      for the rest.
  ea-page brief <dir> <file> [--handled N[,N...]] [--base N] [--repo <path>]
      Show the brief in <file> as the current brief of the desk <dir>,
      starting the server if needed. A new brief replaces the last one, and the
      notes and message edits the user has typed stay on every item whose id
      still exists.
      It prints each address of the page, the one to give the user first,
      followed by "Brief N".
      AGENT_PAGES_URL adds the base address of a reverse proxy.
      It warns when a workstream waits on the user but has no item for him.
      --handled marks submissions as handled (auto-claiming them if needed).
      --base refuses the push if the desk is not currently at brief N.
      --repo resolves the desk's tenant from <path> instead of the working directory.
  ea-page wait <dir> [--timeout seconds] [--replace]
      Print the oldest submission no other wait has printed, as JSON, once
      there is one (exit 0). Exit 2 if the timeout passes first. Refuses to
      start if another wait already runs on <dir>, unless --replace is given.
  ea-page log <dir>
      Print every submission as markdown: each item the user answered in the
      words of the brief he read, with his pick, notes, rejected options and
      edited message, and each decision he vetoed. It claims none of them.
  ea-page list [--open]
      Print one line per desk of this tenant, the repository the command runs
      in: title, latest brief, how much waits on the user, URL (when the
      server runs) and desk folder. With --open, only the desks where something
      waits on the user.
  ea-page open <dir>
      Open the desk's page in the browser.
  ea-page stop
      Stop the server, which grill-page shares.
  ea-page serve
      Run the server in the foreground; brief and open start it for you.`;

function deskDir(arg: string): string {
  const dir = resolve(arg);
  if (!hasBrief(dir)) throw new Error(`no brief in ${dir}`);
  return dir;
}

function submissionNumbers(list: string | undefined): number[] {
  if (list === undefined) return [];
  if (!/^\d+(,\d+)*$/.test(list)) {
    throw new UsageError('--handled takes submission numbers, such as 3 or 3,4');
  }
  return list.split(',').map(Number);
}

function realOrResolved(path: string): string {
  const abs = resolve(path);
  try {
    return realpathSync(abs);
  } catch {
    return abs;
  }
}

function isInsideDir(target: string, parent: string): boolean {
  const rel = relative(realOrResolved(parent), realOrResolved(target));
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function resolveBriefTenant(repo: string | undefined): string {
  if (repo !== undefined) {
    if (repo.trim() === '') throw new UsageError('--repo needs a directory');
    const repoDir = resolve(repo);
    if (!statSync(repoDir, { throwIfNoEntry: false })?.isDirectory()) {
      throw new Error(`--repo: no directory ${repoDir}`);
    }
    return tenantOf(repoDir);
  }
  const notebook = process.env.AI_NOTEBOOK_PATH;
  const cwd = process.cwd();
  if (notebook && isInsideDir(cwd, notebook)) {
    throw new Error(
      `refusing to push a brief with cwd inside $AI_NOTEBOOK_PATH (${cwd}); run from the target repository or pass --repo <path>`,
    );
  }
  return tenantOf(cwd);
}

function currentTenantDesk(): string {
  const tenant = tenantOf(process.cwd());
  const dir = newestDesk(tenantKey(tenant));
  if (!dir) {
    throw new Error(`no desk registered for ${tenantName(tenant)} (${tenant}); pass <dir> or push a brief first`);
  }
  return dir;
}

function next(args: string[]): number {
  if (args.length > 1) throw new UsageError('expected 0 or 1 argument(s)');
  const dir = args.length === 1 ? deskDir(args[0]) : currentTenantDesk();
  console.log(nextLines(deskFacts(dir), liveWaiters(dir)).join('\n'));
  return 0;
}

function baseNumber(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (!/^\d+$/.test(value)) throw new UsageError('--base takes a brief number');
  return Number(value);
}

async function brief(args: string[]): Promise<number> {
  const repo = flag(args, '--repo');
  const base = baseNumber(flag(args, '--base'));
  const handled = submissionNumbers(flag(args, '--handled'));
  const [dirArg, file] = positional(args, 2);
  const tenant = resolveBriefTenant(repo);
  const dir = resolve(dirArg);
  for (const n of handled) requireSubmission(dir, n);
  const content = readJsonFile(file);
  const info = await ensureServer();
  const pushed = await call(info, 'ea/api/push', {
    dir,
    tenant,
    agentPane: detectPane(process.env),
    ...(base !== undefined && { base }),
    brief: content,
  });
  for (const n of handled) markHandled(dir, n);
  for (const warning of unaskedWaits(parseBrief(content))) console.error(`warning: ${warning}`);
  console.log((await pageUrls(info, deskPath(dir))).join('\n'));
  console.log(`Brief ${pushed.brief}`);
  await announce(info, deskPath(dir));
  return 0;
}

async function wait(args: string[]): Promise<number> {
  const replace = hasFlag(args, '--replace');
  const timeout = parseTimeout(flag(args, '--timeout'));
  const [dirArg] = positional(args, 1);
  const dir = deskDir(dirArg);
  await acquireWaiter(dir, { replace, target: 'desk' });
  return await poll(timeout, 'nothing submitted yet', () => {
    const submission = claimSubmission(dir);
    if (!submission) return undefined;
    console.log(JSON.stringify(submission, null, 2));
    return 0;
  });
}

function log(args: string[]): number {
  const [dirArg] = positional(args, 1);
  console.log(allSubmissions(deskDir(dirArg)).map(submissionLog).join('\n'));
  return 0;
}

async function list(args: string[]): Promise<number> {
  const onlyOpen = args[0] === '--open';
  positional(args, onlyOpen ? 1 : 0);
  const info = readServerInfo();
  const root = info && (await pageUrls(info, ''))[0];
  for (const desk of listDesks(tenantKey(tenantOf(process.cwd())))) {
    if (desk.damage !== undefined) {
      console.error(`warning: cannot read the latest brief in ${desk.dir}: ${desk.damage}`);
      continue;
    }
    const { dir, title, n, waiting } = desk;
    if (onlyOpen && waiting === 0) continue;
    const state = waiting ? `${waiting} waiting on the user` : 'nothing waits on the user';
    const where = root ? `${root + deskPath(dir)}\t${dir}` : dir;
    console.log(`${title}\tbrief ${n}, ${state}\t${where}`);
  }
  return 0;
}

async function open(args: string[]): Promise<number> {
  const [dirArg] = positional(args, 1);
  await openPage(deskPath(deskDir(dirArg)));
  return 0;
}

await runCli('ea-page', USAGE, { next, brief, wait, log, list, open });
