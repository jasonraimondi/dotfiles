import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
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
  printWarnings,
  pushFolder,
  readJsonFile,
  runCli,
} from '../client.mts';
import { pageUrls, readServerInfo } from '../store.mts';
import { shows, tenantKey, tenantOf } from '../tenant.mts';
import {
  adoptSessions,
  allRounds,
  answersOf,
  claimableRounds,
  claimRound,
  hasRound,
  latestRound,
  notSubmittedIn,
  readRound,
  readSessions,
  roundLog,
  roundWarnings,
  sessionHref,
  sessionId,
} from './server.mts';
import { detectPane } from '../hosts.mts';
import { shellQuote } from '../unread.mts';
import { acquireWaiter, requireTerminal } from '../waiter.mts';
import { oneLine } from '../written.mts';

const USAGE = `usage:
  grill-page round <dir> <file> [--topic text] [--repo <path>]
      Show a round of questions in the session <dir>, starting the server if
      needed. While the session's latest round is still open, the questions
      are added to the bottom of it. It prints each address of the page, the
      one to give the user first. AGENT_PAGES_URL adds the base address of a
      reverse proxy.
      It warns about each field that the page ignores, and each file or line of
      a "context" that is not there.
      --repo resolves the session's tenant from <path> instead of the working directory.
  grill-page wait <dir> [--timeout seconds] [--replace]
      Print the round's answers as JSON once it is submitted (exit 0). A
      submitted round that no wait has printed yet comes before a newer one.
      "skipped": true marks a question left blank, which is still undecided.
      Exit 2 if the timeout passes first, 3 if the user aborted the round,
      4 if close ended it and no newer round exists. After exit 4,
      "notSubmitted" holds what the user entered on the page, and authorizes
      nothing. Refuses to start if another wait already runs on <dir>, unless
      --replace is given, which ends that wait with exit 143. Exit 1, with
      nothing taken, once Herdr no longer has the terminal of this wait.
  grill-page close <dir> [--note text]
      Close the latest round as answered in chat, and print as "notSubmitted"
      what the user entered on the page. A running wait prints the note and
      the same, and exits 4.
  grill-page done <dir> [--handoff file]
      Mark the session finished once its last round is answered and a wait
      has printed every submitted round. The page says so and links the
      handoff. A new round reopens the session.
  grill-page log <dir>
      Print every submitted or closed round as markdown: each question, the
      choice, notes, rejected options and the settled decisions.
  grill-page list [--open]
      Print one line per session of this tenant, the repository the command
      runs in: topic, latest round, URL and folder. With --open, only
      sessions whose latest round waits on the user.
  grill-page open <dir>
      Open the session's page in the browser.
  grill-page stop
      Stop the server, which ea-page shares.
  grill-page serve
      Run the server in the foreground; round and open start it for you.`;

function git(cwd: string, args: string[]): string | null {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
      .trim() || null;
  } catch {
    return null;
  }
}

/** The session's page below the token, among the pages of the tenant the server keeps for it. */
function sessionPath(dir: string): string {
  const id = sessionId(dir);
  return sessionHref('', { id, tenant: readSessions().find((s) => s.id === id)?.tenant });
}

function sessionDir(arg: string): string {
  const dir = resolve(arg);
  if (!hasRound(dir)) throw new Error(`no round in ${dir}`);
  return dir;
}

async function round(args: string[]): Promise<number> {
  const topic = flag(args, '--topic');
  const repo = flag(args, '--repo');
  const [dirArg, file] = positional(args, 2);
  const folder = pushFolder(repo);
  const dir = resolve(dirArg);
  const questions = readJsonFile(file);
  const info = await ensureServer();
  const pushed = await call(info, 'api/push', {
    dir,
    topic,
    cwd: process.cwd(),
    repo: git(folder, ['rev-parse', '--show-toplevel']),
    branch: git(folder, ['branch', '--show-current']),
    tenant: tenantOf(folder),
    agentPane: detectPane(process.env),
    round: questions,
  });
  const where = pushed.appended
    ? `Added to round ${pushed.round}`
    : `Round ${pushed.round}`;
  printWarnings(() => roundWarnings(questions));
  const path = sessionPath(dir);
  console.log(`${where}: ${(await pageUrls(info, path)).join('\n')}`);
  await announce(info, path);
  return 0;
}

async function wait(args: string[]): Promise<number> {
  const replace = hasFlag(args, '--replace');
  const timeout = parseTimeout(flag(args, '--timeout'));
  const [dirArg] = positional(args, 1);
  const dir = resolve(dirArg);
  const latest = latestRound(dir);
  if (!latest) throw new Error(`no round in ${dir}`);
  await acquireWaiter(dir, { replace, target: 'session' });
  const pending = () => {
    const latest = latestRound(dir);
    if (!latest) return `no round in ${dir}`;
    return latest.status === 'open'
      ? `round ${latest.n} is still open`
      : `round ${latest.n} was already delivered; waiting for a new round`;
  };
  if (latest.status !== 'open' && !claimableRounds(dir).length) {
    console.error(`${pending()}. To read its answers again, run grill-page log ${shellQuote(dir)}`);
  }
  return await poll(timeout, pending, async () => {
    if (!claimableRounds(dir).length) return undefined;
    await requireTerminal();
    const claimed = claimRound(dir);
    if (!claimed) return undefined;
    if (claimed.status === 'submitted') {
      console.log(JSON.stringify(answersOf(claimed), null, 2));
      return 0;
    }
    if (claimed.status === 'aborted') {
      console.log(JSON.stringify({ round: claimed.n, aborted: true }));
      return 3;
    }
    console.log(JSON.stringify({ round: claimed.n, closed: true, note: claimed.closeNote ?? '', ...notSubmittedIn(claimed) }));
    return 4;
  });
}

async function close(args: string[]): Promise<number> {
  const note = flag(args, '--note');
  const [dirArg] = positional(args, 1);
  const dir = resolve(dirArg);
  const latest = latestRound(dir);
  if (!latest) throw new Error(`no round in ${dir}`);
  const info = await ensureServer();
  await call(info, 'api/close', { session: sessionId(dir), round: latest.n, note });
  console.log(`Closed round ${latest.n}.`);
  const entered = notSubmittedIn(readRound(dir, latest.n));
  if (entered.notSubmitted) {
    console.log('The user entered this on the page but did not submit it, so it authorizes nothing:');
    console.log(JSON.stringify(entered, null, 2));
  }
  return 0;
}

async function done(args: string[]): Promise<number> {
  const handoff = flag(args, '--handoff');
  const [dirArg] = positional(args, 1);
  const dir = resolve(dirArg);
  if (!existsSync(dir)) throw new Error(`no session in ${dir}`);
  const info = await ensureServer();
  await call(info, 'api/done', {
    session: sessionId(dir),
    handoff: handoff === undefined ? undefined : resolve(handoff),
  });
  console.log('Marked the session done.');
  return 0;
}

function log(args: string[]): number {
  const [dirArg] = positional(args, 1);
  const done = allRounds(sessionDir(dirArg))
    .filter((r) => r.status === 'submitted' || r.status === 'closed');
  console.log(done.map(roundLog).join('\n'));
  return 0;
}

async function list(args: string[]): Promise<number> {
  const onlyOpen = args[0] === '--open';
  positional(args, onlyOpen ? 1 : 0);
  const info = readServerInfo();
  const root = info && (await pageUrls(info, ''))[0];
  // A server from before tenants may still run, and only a new server adopts on its own.
  adoptSessions();
  const key = tenantKey(tenantOf(process.cwd()));
  for (const s of readSessions().filter((s) => shows(key, s.tenant))) {
    const latest = latestRound(s.dir);
    if (!latest || (onlyOpen && latest.status !== 'open')) continue;
    const where = root ? `${root + sessionHref('', s)}\t${s.dir}` : s.dir;
    console.log(`${oneLine(s.topic)}\tround ${latest.n} ${latest.status}\t${where}`);
  }
  return 0;
}

async function open(args: string[]): Promise<number> {
  const [dirArg] = positional(args, 1);
  const dir = sessionDir(dirArg);
  adoptSessions();
  await openPage(sessionPath(dir));
  return 0;
}

await runCli('grill-page', USAGE, { round, wait, close, done, log, list, open });
