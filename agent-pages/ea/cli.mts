import { resolve } from 'node:path';
import {
  announce,
  call,
  ensureServer,
  flag,
  openPage,
  poll,
  positional,
  readJsonFile,
  runCli,
  UsageError,
} from '../client.mts';
import { pageUrls } from '../store.mts';
import { tenantOf } from '../tenant.mts';
import { parseBrief, unaskedWaits } from './brief.mts';
import { nextLines } from './next.mts';
import {
  claimSubmission,
  deskFacts,
  deskPath,
  hasBrief,
  markHandled,
  requireClaimed,
} from './server.mts';
import { liveWaiters, recordWaiter } from './waiter.mts';

const USAGE = `usage:
  ea-page next <dir>
      Print what to do on the desk <dir>, most urgent first, from its files
      alone: "do" lines for you, "wait" for what is open for the user or
      blocked, "note" for the rest.
  ea-page brief <dir> <file> [--handled N[,N...]]
      Show the brief in <file> as the current brief of the desk <dir>,
      starting the server if needed. A new brief replaces the last one, and the
      notes and message edits the user has typed stay on every item whose id
      still exists.
      It prints each address of the page, the one to give the user first.
      AGENT_PAGES_URL adds the base address of a reverse proxy.
      It warns when a workstream waits on the user but has no item for him.
      --handled marks submissions you claimed with wait and have acted on.
  ea-page wait <dir> [--timeout seconds]
      Print the oldest submission no other wait has printed, as JSON, once
      there is one (exit 0). Exit 2 if the timeout passes first.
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

function next(args: string[]): number {
  const [dirArg] = positional(args, 1);
  const dir = deskDir(dirArg);
  console.log(nextLines(deskFacts(dir), liveWaiters(dir)).join('\n'));
  return 0;
}

async function brief(args: string[]): Promise<number> {
  const handled = submissionNumbers(flag(args, '--handled'));
  const [dirArg, file] = positional(args, 2);
  const dir = resolve(dirArg);
  for (const n of handled) requireClaimed(dir, n);
  const content = readJsonFile(file);
  const info = await ensureServer();
  await call(info, 'ea/api/push', {
    dir,
    tenant: tenantOf(process.cwd()),
    brief: content,
  });
  for (const n of handled) markHandled(dir, n);
  for (const warning of unaskedWaits(parseBrief(content))) console.error(`warning: ${warning}`);
  console.log((await pageUrls(info, deskPath(dir))).join('\n'));
  await announce(info, deskPath(dir));
  return 0;
}

async function wait(args: string[]): Promise<number> {
  const timeout = flag(args, '--timeout');
  const [dirArg] = positional(args, 1);
  const dir = deskDir(dirArg);
  recordWaiter(dir);
  return await poll(timeout, 'nothing submitted yet', () => {
    const submission = claimSubmission(dir);
    if (!submission) return undefined;
    console.log(JSON.stringify(submission, null, 2));
    return 0;
  });
}

async function open(args: string[]): Promise<number> {
  const [dirArg] = positional(args, 1);
  await openPage(deskPath(deskDir(dirArg)));
  return 0;
}

await runCli('ea-page', USAGE, { next, brief, wait, open });
