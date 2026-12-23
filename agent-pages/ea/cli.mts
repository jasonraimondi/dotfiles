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
} from '../client.mts';
import { lanHost, pageUrl } from '../store.mts';
import { tenantOf } from '../tenant.mts';
import { claimSubmission, deskPath, hasBrief } from './server.mts';

const USAGE = `usage:
  ea-page brief <dir> <file>
      Show the brief in <file> as the current brief of the desk <dir>,
      starting the server if needed. A new brief replaces the last one, and
      the notes the user has typed stay on every item whose id still exists.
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

async function brief(args: string[]): Promise<number> {
  const [dirArg, file] = positional(args, 2);
  const dir = resolve(dirArg);
  const content = readJsonFile(file);
  const info = await ensureServer();
  const { tabs } = await call(info, 'ea/api/push', {
    dir,
    tenant: tenantOf(process.cwd()),
    brief: content,
  });
  console.log(pageUrl(info, deskPath(dir), await lanHost()));
  announce(info, deskPath(dir), tabs, 'The page is already open; it shows the new brief.');
  return 0;
}

async function wait(args: string[]): Promise<number> {
  const timeout = flag(args, '--timeout');
  const [dirArg] = positional(args, 1);
  const dir = deskDir(dirArg);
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

await runCli('ea-page', USAGE, { brief, wait, open });
