import { accessSync, constants, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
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
  UsageError,
} from '../client.mts';
import { detectPane } from '../hosts.mts';
import { HttpError } from '../http.mts';
import { ME, NOBODY } from '../new-ticket.mjs';
import { pageUrls, readServerInfo } from '../store.mts';
import { tenantKey, tenantName, tenantOf } from '../tenant.mts';
import { hasNotebook, readTickets, SAME, STATES } from '../local-tickets.mts';
import { defaultPlace, type Place } from '../linear.mts';
import { briefWarnings, parseBrief, unbegunTickets } from './brief.mts';
import { readEntries } from './conversation.mts';
import { Caller, claimHandover, claimInPlace, claimOutcome, nextOfHandover, placeOf, readHandover, refusalFor, takeDesk, takenOf, takerFrom } from './handover.mts';
import { claimClose, recordPane } from './launch.mts';
import { entryLog, submissionLog } from './log.mts';
import { claudePid, recordEa, terminalId } from './memory.mts';
import { nextLines } from './next.mts';
import { claimParallel, hasParallelNews, noteSaid } from './parallel.mts';
import {
  allSubmissions,
  approvalIn,
  claimSubmission,
  deskFacts,
  deskPath,
  hasBrief,
  hasUnclaimed,
  listDesks,
  newestDesk,
  putOffIn,
  requireSubmission,
  takeApproval,
  tenantOfDesk,
  ticketsInWork,
} from './server.mts';
import { claimClosedTickets, hasClosedTicketNews } from './closed-tickets.mts';
import { claimStars, hasStarNews, noteStarsSaid } from './stars.mts';
import { shellQuote } from '../unread.mts';
import { acquireWaiter, liveWaiters, requireTerminal, stopWaiters } from '../waiter.mts';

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
      It warns about each field that the page ignores, and each file or line of
      a "context" that is not there.
      It warns when a workstream waits on the user but has no item for him, when
      one is done but nobody began its ticket on this Mac, and once for each
      dropped item on which he had typed text and not sent it. The page keeps
      such a text for him, and it answers nothing.
      --handled marks submissions as handled (auto-claiming them if needed).
      --base refuses the push if the desk is not currently at brief N.
      --repo resolves the desk's tenant from <path> instead of the working directory.
  ea-page reply <dir> <workstream> <file> [--handled N[,N...]]
      Answer the user in the conversation of a workstream with the Markdown in
      <file>. <workstream> is an id of the brief, or the id of a new request.
      --handled marks the messages it deals with as acted on. The others stay
      as they are, here and with progress.
  ea-page progress <dir> <workstream> "<line>" [--handled N[,N...]]
      Add a one-line update with the time to that conversation.
  ea-page fold <dir> <request> <workstream>
      Continue the conversation of a request, or of a workstream that is off
      the brief, in another workstream of the brief.
  ea-page approved <dir> <submission> <workstream>/<question> <folder> [--create]
      Write the comment that the user approved in <submission>, word for word,
      to a new file in <folder>, and print that file, the id for the comment,
      the ticket, the state the ticket must still have, the new state if he
      approved one, and his notes, as JSON. Exit 1 when no approval stands, and
      delete the files of an earlier run: then post nothing.
      "argsFile" sets the shell array "args" to the arguments that linear needs
      for the new state, so that no shell reads a name as anything else.
      For a new ticket it prints its title, team, state and person, and the
      paths of two files. Only --create writes them, "file" with the text and
      "argsFile" with all arguments of linear issue create, and only once for
      each approval, because a create whose reply was lost can have made the
      ticket. After that it says how to look for it.
  ea-page tickets [<dir>]
      Print one line per open ticket on this Mac for the repository of the desk
      <dir>, or of the working directory: number, state, title as JSON, file.
  ea-page make-ticket <dir> <workstream> <file> [--here] [--not-in-linear]
      Make a ticket on this Mac from the idea with that id, and print its number
      and its file. The first line of <file> is the title and the rest, which
      can be empty, your text. All words of the user on the idea go in by
      themselves. An idea that has a ticket gets that one again, so a second try
      is safe. --here is for a repository whose tickets go elsewhere, when his
      own words ask for one on this Mac. --not-in-linear is for an idea on which a
      create in Linear began, when none came of it: a refusal says how to look.
  ea-page move-ticket <dir> <number> <state> ["<line>"] [--he-asked]
      Set the state of a ticket on this Mac: ${STATES.map((state) => `"${state}"`).join(', ')}.
      <line> goes into its history. To add only a line, give "${SAME}" as the
      state, because the one that you know can be an old one. A ticket that the
      user closed on the page gets another state only with --he-asked, for when
      his own words since then ask for that state.
  ea-page wait <dir> [--timeout seconds] [--replace]
      Print the oldest submission no other wait has printed, as JSON, once
      there is one (exit 0). A submission with "message" is what the user wrote
      in a conversation. Exit 2 if the timeout passes first. Refuses to
      start if another wait already runs on <dir>, unless --replace is given,
      which ends that wait with exit 143. Exit 1, with nothing taken, once
      Herdr no longer has the terminal of this wait.
      It can also print a "close" request, only in a session that the page
      started, after a day without work. It prints "parallel" when the user turned
      "Work in parallel" on or off, and "stars" when he starred cards or took
      stars away. It prints "tickets" when he closed a ticket on this Mac whose
      work is open on the brief, or took that back. And it can print a "handover" request to
      an EA whose memory is full, or the outcome of its handover. For the fresh
      EA of a handover, the first wait takes the desk.
  ea-page handover <dir> <note>
      Offer the desk to a fresh EA, once a "handover" request came. It stops the
      wait of this EA, and the server checks that nothing else runs. <note> is
      the file that the fresh EA reads first. Then run ea-page wait again, which
      prints the outcome. Exit 1 when the desk was not offered.
  ea-page close <dir>
      Agree to a "close" request: the server checks that nothing is left to do,
      then ends this terminal. Exit 1 when the session stays open.
  ea-page log <dir>
      Print every submission as markdown: each item the user answered in the
      words of the brief he read, with his pick, notes, rejected options and
      edited message, each decision he vetoed, and the conversations. It claims
      none of them.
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

function currentTenantDesk(): string {
  const tenant = tenantOf(process.cwd());
  const dir = newestDesk(tenantKey(tenant));
  if (!dir) {
    throw new Error(`no desk registered for ${tenantName(tenant)} (${tenant}); pass <dir> or push a brief first`);
  }
  return dir;
}

/** What tells the server which agent this is. */
const whoAmI = () => ({ pid: claudePid(), start: process.env.EA_HANDOVER });
const caller = () => new Caller(claudePid(), process.env.EA_HANDOVER);

/** Where the settings put a new ticket of the repository, and the numbers of its open tickets on this Mac, which it can have with each setting. */
function ticketFacts(dir: string): { ticketPlace?: Place; tickets: string[] } {
  const tenant = tenantOfDesk(dir);
  if (!tenant) return { tickets: [] };
  const ticketPlace = defaultPlace(tenantKey(tenant));
  if (ticketPlace !== 'local' && !hasNotebook()) return { ticketPlace, tickets: [] };
  try {
    return { ticketPlace, tickets: readTickets(tenantKey(tenant)).open.map(({ number }) => number) };
  } catch (err) {
    console.error(`warning: ${(err as Error).message}`);
    return { ticketPlace, tickets: [] };
  }
}

/** The states of the open tickets on this Mac by number, or none while they cannot be read. */
function ticketStates(dir: string): Map<string, string> {
  const tenant = tenantOfDesk(dir);
  try {
    return new Map(tenant ? readTickets(tenantKey(tenant)).open.map(({ number, state }) => [number, state]) : []);
  } catch {
    return new Map();
  }
}

function next(args: string[]): number {
  if (args.length > 1) throw new UsageError('expected 0 or 1 argument(s)');
  const dir = args.length === 1 ? deskDir(args[0]) : currentTenantDesk();
  const me = caller();
  const facts = deskFacts(dir);
  const handover = nextOfHandover(dir, me);
  // The request to hand over forbids new helpers, so only the next EA hears of the switch and the stars.
  if (placeOf(dir, me) === 'asked') Object.assign(facts, { parallel: false, starred: [] });
  if (facts.parallel && !handover.alone) noteSaid(dir);
  if (!handover.alone) noteStarsSaid(dir, facts.starred);
  console.log(nextLines({ ...facts, ...ticketFacts(dir) }, liveWaiters(dir), handover).join('\n'));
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
  const tenant = tenantOf(pushFolder(repo));
  const dir = resolve(dirArg);
  for (const n of handled) requireSubmission(dir, n);
  const content = readJsonFile(file);
  const info = await ensureServer();
  const pushed = await call(info, 'ea/api/push', {
    dir,
    tenant,
    agentPane: detectPane(process.env),
    ...whoAmI(),
    ...(base !== undefined && { base }),
    ...(handled.length && { handled }),
    brief: content,
  });
  printWarnings(() => [...briefWarnings(content), ...unbegunTickets(parseBrief(content), ticketStates(dir))]);
  for (const key of (pushed.kept as string[] | undefined) ?? []) {
    console.error(`warning: "${key}" is off the brief, but the user had typed text there and not sent it. The page keeps that text for him. It is no answer: if you still need one, ask again.`);
  }
  for (const key of (pushed.laterDropped as string[] | undefined) ?? []) {
    console.error(`warning: "${key}" is off the brief, but the user had put it off to answer later. If you still need his answer, push it again word for word, and it is under Later as before.`);
  }
  for (const key of (pushed.laterReworded as string[] | undefined) ?? []) {
    console.error(`warning: the user had put off "${key}", and its new words wait on him again. Change the words of such an item only when you ask for something else.`);
  }
  for (const key of (pushed.laterAgain as string[] | undefined) ?? []) {
    console.error(`warning: "${key}" is on the brief again in the words that the user put off, so it is still under Later and does not wait on him. If you ask it anew, change its words.`);
  }
  console.log((await pageUrls(info, deskPath(dir))).join('\n'));
  console.log(`Brief ${pushed.brief}`);
  await announce(info, deskPath(dir));
  return 0;
}

/** Sends what the EA writes to the server, which stores it and tells the open pages. */
async function write(dir: string, entry: Record<string, unknown>): Promise<number> {
  await call(await ensureServer(), 'ea/api/entry', { dir: deskDir(dir), agentPane: detectPane(process.env), ...whoAmI(), ...entry });
  console.log('Saved, and open pages show it.');
  return 0;
}

async function reply(args: string[]): Promise<number> {
  const handled = submissionNumbers(flag(args, '--handled'));
  const [dir, workstream, file] = positional(args, 3);
  return write(dir, { kind: 'message', workstream, text: readFileSync(file, 'utf8'), handled });
}

async function progress(args: string[]): Promise<number> {
  const handled = submissionNumbers(flag(args, '--handled'));
  const [dir, workstream, text] = positional(args, 3);
  return write(dir, { kind: 'progress', workstream, text, handled });
}

async function fold(args: string[]): Promise<number> {
  const [dir, workstream, into] = positional(args, 3);
  return write(dir, { kind: 'fold', workstream, into });
}

function tickets(args: string[]): number {
  if (args.length > 1) throw new UsageError('expected 0 or 1 argument(s)');
  const tenant = args.length ? tenantOfDesk(deskDir(args[0])) : tenantOf(process.cwd());
  if (!tenant) throw new Error('this desk belongs to no repository, so it has no tickets');
  const { open, damaged, conflicts } = readTickets(tenantKey(tenant));
  for (const { number, state, title, file } of open) console.log([number, state, JSON.stringify(title), file].join('\t'));
  for (const { name, why } of damaged) console.error(`warning: cannot read the ticket ${name}: ${why}`);
  for (const { name, number } of conflicts) console.error(`warning: ${name} is a second version of ${number}, which a sync set aside. It is no ticket: show the user both`);
  return 0;
}

async function sendTicket(dir: string, ticket: Record<string, unknown>): Promise<number> {
  const { number, state, title, file } = await call(await ensureServer(), 'ea/api/ticket', { dir: deskDir(dir), agentPane: detectPane(process.env), ...whoAmI(), ...ticket });
  console.log([number, state, JSON.stringify(title), file].join('\t'));
  return 0;
}

async function makeTicket(args: string[]): Promise<number> {
  const isHere = hasFlag(args, '--here');
  const isNotInLinear = hasFlag(args, '--not-in-linear');
  const [dir, workstream, file] = positional(args, 3);
  const [title, ...text] = readFileSync(file, 'utf8').trim().split('\n');
  return sendTicket(dir, { workstream, title, text: text.join('\n').trim(), isHere, isNotInLinear });
}

async function moveTicket(args: string[]): Promise<number> {
  const isAsked = hasFlag(args, '--he-asked');
  if (args.length !== 3 && args.length !== 4) throw new UsageError('expected 3 or 4 argument(s)');
  const [dir, number, state, text] = args;
  return sendTicket(dir, { number, state, text, isAsked });
}

function approved(args: string[]): number {
  const isCreating = hasFlag(args, '--create');
  const [dirArg, number, key, folder] = positional(args, 4);
  if (!/^\d+$/.test(number)) throw new UsageError('<submission> is a number, such as 3');
  if (!/^[\w.-]+\/[\w.-]+$/.test(key)) throw new UsageError('the item is <workstream>/<question>');
  // No id holds a "+", so no two approvals share a file.
  const file = join(resolve(folder), `${Number(number)}+${key.replace('/', '+')}.md`);
  const argsFile = file.replace(/md$/, 'args.sh');
  const writeArgs = (args: string[], setup = '') => writeFileSync(argsFile, `${setup}args=(${args.map(shellQuote).join(' ')})\n`, { flag: 'wx' });
  // Before any check, so that no refusal leaves a text that he took back.
  for (const old of [file, argsFile]) rmSync(old, { force: true });
  const dir = deskDir(dirArg);
  const refusal = refusalFor(dir, caller());
  if (refusal) throw new Error(refusal);
  // The EA pastes the printed paths between single quotes, and JSON prints these characters in another way.
  if (/['"\\\p{Cc}]/u.test(file)) {
    throw new Error('the path of this folder has a quote, a backslash or a control character, which breaks the next command. The approval is as it was: run this again with another folder');
  }
  // An approval is good for one create, so it is not used up for files that cannot be written.
  accessSync(resolve(folder), constants.W_OK | constants.X_OK);
  const approval = approvalIn(dir, Number(number), key);
  if ('title' in approval) {
    const { text, title, team, state, person, note, submissionNote } = approval;
    if (isCreating) {
      takeApproval(dir, Number(number), key, title);
      writeFileSync(file, text, { flag: 'wx' });
      writeArgs([
        `--title=${title}`, `--description-file=${file}`, `--team=${team}`, `--state=${state}`,
        ...(person === NOBODY ? [] : [`--assignee=${person === ME ? '@me' : person}`]),
        '--no-use-default-template', '--no-input',
      ], 'export LINEAR_ISSUE_CREATE_ASSIGN_SELF=never\n');
    }
    console.log(JSON.stringify({ file, argsFile, title, team, state, person, note, submissionNote }, null, 2));
    return 0;
  }
  if (isCreating) throw new UsageError('--create is only for a new ticket');
  const { comment, ...update } = approval;
  writeFileSync(file, comment, { flag: 'wx' });
  if (update.to) writeArgs([`--state=${update.to}`]);
  console.log(JSON.stringify({ file, ...(update.to && { argsFile }), ...update }, null, 2));
  return 0;
}

/** How long the EA that lost the desk gets to print that and leave, before its `wait` is stopped. */
const LEAVE_MS = 5_000;

/** Whether the `wait` of the EA that handed the desk over still runs, after it had the time to end. */
async function isOldWaitLeft(dir: string): Promise<boolean> {
  const taken = takenOf(dir).at(-1);
  if (!taken) return false;
  const isLeft = () => liveWaiters(dir).some(({ agentPane, startedAt }) => agentPane?.id === taken.from.terminal && startedAt <= taken.at);
  const deadline = Date.now() + LEAVE_MS;
  while (isLeft()) {
    if (Date.now() >= deadline) return true;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return false;
}

async function wait(args: string[]): Promise<number> {
  const replace = hasFlag(args, '--replace');
  const timeout = parseTimeout(flag(args, '--timeout'));
  const [dirArg] = positional(args, 1);
  const dir = deskDir(dirArg);
  const me = caller();
  const print = (found: object) => {
    console.log(JSON.stringify(found, null, 2));
    return 0;
  };
  takeDesk(dir, me, terminalId());
  const outcome = claimOutcome(dir, me);
  if (outcome) return print(outcome);
  const refusal = refusalFor(dir, me);
  if (refusal && placeOf(dir, me) !== 'watching') throw new Error(refusal);
  await acquireWaiter(dir, { replace: await isOldWaitLeft(dir) || replace, target: 'desk' });
  const starredNow = () => {
    try {
      return deskFacts(dir).starred;
    } catch {
      // A brief that cannot be read must not end the wait.
      return [];
    }
  };
  const tenant = tenantOfDesk(dir);
  const inWork = () => ticketsInWork(dir);
  const claimAnswers = () => {
    const found = claimSubmission(dir);
    if (!found) return null;
    try {
      const putOff = putOffIn(dir);
      return { ...found, ...(putOff.length && { putOff }) };
    } catch {
      // The submission is claimed now, so it has to be printed.
      return found;
    }
  };
  /** To watch for the outcome of a handover is no act on the desk. */
  const isActing = () => !refusalFor(dir, me);
  if (isActing()) {
    recordPane(dir, detectPane(process.env));
    recordEa(dir);
  }
  try {
    return await poll(timeout, 'nothing submitted yet', async () => {
      const isNews = isActing() && (hasUnclaimed(dir) || hasParallelNews(dir, me) || hasStarNews(dir, me, starredNow) || hasClosedTicketNews(dir, me, tenant, inWork));
      if (isNews) await requireTerminal();
      // Herdr can take seconds, in which the desk can go to another EA, so the place on it is checked after that.
      const found = claimInPlace(dir, me, () =>
        (isNews ? claimAnswers() ?? claimParallel(dir, me) ?? claimStars(dir, me, starredNow) ?? claimClosedTickets(dir, me, tenant, inWork) : null) ?? claimHandover(dir, me) ?? claimClose(dir));
      return found ? print(found) : undefined;
    });
  } finally {
    // It can have waited for days, and its agent goes on from here.
    if (isActing()) recordPane(dir, detectPane(process.env));
  }
}

async function handover(args: string[]): Promise<number> {
  const [dirArg, note] = positional(args, 2);
  const dir = deskDir(dirArg);
  const me = caller();
  const place = placeOf(dir, me);
  if (place === 'replaced') throw new Error(refusalFor(dir, me));
  const taker = place === 'free' && takerFrom(dir, me);
  if (taker) throw new Error(`${taker}, so do nothing on it or for its work, and start no ea-page wait`);
  if (place !== 'asked' && place !== 'watching') throw new Error('the page did not ask this session to hand the desk over, so nothing changed');
  const info = await ensureServer();
  const { terminal } = readHandover(dir)!.from;
  if (place === 'asked') await stopWaiters(dir, liveWaiters(dir).filter(({ agentPane }) => agentPane?.id === terminal));
  const desk = shellQuote(dir);
  try {
    await call(info, 'ea/api/handover', { dir, note: resolve(note), pid: claudePid(), terminal });
  } catch (err) {
    const { message } = err as Error;
    if (!(err instanceof HttpError && err.status === 409)) {
      throw new Error(`it is not known whether the desk is offered: ${message}. Run ea-page next ${desk}, and do only what it says`);
    }
    const refusal = refusalFor(dir, me);
    if (refusal) throw new Error(refusal);
    throw new Error(`the desk is still yours: ${message}. Run ea-page wait ${desk} in the background again. Then run ea-page next ${desk}, because the wait that was stopped can have claimed a submission without printing it. Offer the desk once that is settled`);
  }
  console.log(`The desk is offered. Now run ea-page wait ${desk} in the background, which prints the outcome. The fresh EA starts only while that runs. Until then do nothing, on the desk or outside it.`);
  return 0;
}

async function close(args: string[]): Promise<number> {
  const [dirArg] = positional(args, 1);
  const dir = deskDir(dirArg);
  const info = await ensureServer();
  const isEnding = () => {
    console.log('This terminal ends now, as agreed. Nothing is left to do.');
    process.exit(0);
  };
  // The end of the terminal reaches this command before its answer does.
  for (const signal of ['SIGHUP', 'SIGTERM'] as const) process.once(signal, isEnding);
  try {
    await call(info, 'ea/api/close', { dir, terminal: process.env.HC_TERMINAL_ID });
  } catch (err) {
    throw new Error(`this session stays open: ${(err as Error).message}. Run ea-page wait again: ea-page wait ${shellQuote(dir)}`);
  }
  return isEnding();
}

function log(args: string[]): number {
  const [dirArg] = positional(args, 1);
  const dir = deskDir(dirArg);
  const sections = [
    ...allSubmissions(dir).map((s) => ({ at: s.submission.submittedAt, text: submissionLog(s) })),
    ...readEntries(dir).entries.map((e) => ({ at: e.at, text: entryLog(e) })),
  ];
  console.log(sections.sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).map(({ text }) => text).join('\n'));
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

await runCli('ea-page', USAGE, {
  next, brief, reply, progress, fold, approved, tickets, 'make-ticket': makeTicket, 'move-ticket': moveTicket,
  wait, handover, close, log, list, open,
});
