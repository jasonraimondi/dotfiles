// Stands in for the `claude` that reads Slack: it speaks the same lines, over an invented workspace.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const PREFIX = 'mcp__claude_ai_Slack__';
const SEARCH = 'slack_search_public_and_private';
const READ = 'slack_read_thread';

type Person = { id: string; name: string };
type Channel = { id: string; label: string };
export const ME: Person = { id: 'U0000000ME', name: 'Robin Vale' };
export const TOBIAS: Person = { id: 'U000TOBIAS', name: 'Tobias Lind' };
export const INES: Person = { id: 'U0000INES0', name: 'Ines Okafor' };
export const MARA: Person = { id: 'U0000MARA0', name: 'Mara Quist' };
export const SUPPORT: Channel = { id: 'C00SUPPORT', label: '#support' };
export const FRONTEND: Channel = { id: 'C0FRONTEND', label: '#shop-frontend' };
export const INES_DM: Channel = { id: 'D0000INES0', label: 'DM' };
export const GROUP_DM: Channel = { id: 'C000GROUP0', label: 'Group DM' };

export type Message = { channel: Channel; from: Person; ts: string; text: string; thread?: string };

/** The time stamp of a message that is this many minutes old. */
export const ago = (minutes: number, micros = '000100') => `${Math.floor(Date.now() / 1000) - Math.round(minutes * 60)}.${micros}`;

/** What the fake does. Without a change it does what it is asked. */
export type Behaviour = {
  messages: Message[];
  /** By `<channel id>/<time stamp of the thread>`, or `<channel id>` for direct messages outside of threads. */
  answers: Record<string, { waits: boolean; line: string }>;
  /** Added to the answer as they are. */
  madeUp?: object[];
  tools?: string[];
  /** Tools that only the list at the start of a turn names. */
  builtIn?: string[];
  /** The state of the Slack server for each time that it is asked for, the last one for good. Null is no such server. */
  slack?: (string | null)[];
  signedOut?: boolean;
  /** Where it stops to answer. It then ignores the end of its input and a polite signal. */
  hangAt?: 'start' | 'searches' | 'threads';
  /** Leaves out the search with this number, changes it, or gets an error for it. */
  search?: { number: number; does: 'skip' | 'change' | 'fail' | 'garble' | 'more' };
  /** Puts this in place of ME instead of his user id, in the search with this number or in all. `ME` leaves the letters. */
  me?: { id: string; number?: number };
  /** What happens to the read of the thread with this time stamp. */
  read?: { thread: string; does: 'skip' | 'fail' | 'more' | 'cut' | 'change' };
  /** Calls a tool that nobody asked for with the second message. */
  extraCall?: boolean;
  /** Reports a refused call, although the answer is in good form. */
  denied?: boolean;
  fails?: boolean;
  dies?: boolean;
  /** Replaces this in the links of the searches. */
  link?: [from: string, to: string];
  /** Put into the text of the first search without the marks that Slack's answer has before each line of a message. */
  injected?: string;
};

/** Writes the program into `folder`. Give its path to the server as `AGENT_PAGES_CLAUDE`. */
export function fakeClaude(folder: string, first: Behaviour) {
  const [program, behaviour, log] = ['claude-fake', 'behaviour.json', 'claude.log'].map((name) => join(folder, name));
  writeFileSync(program, `#!/bin/sh\nexec '${process.execPath}' '${import.meta.filename}' '${folder}' "$@"\n`, { mode: 0o755 });
  writeFileSync(log, '');
  const set = (next: Behaviour) => writeFileSync(behaviour, JSON.stringify(next));
  set(first);
  const logged = () => readFileSync(log, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
  return {
    program,
    set,
    /** Each process so far. */
    starts: (): { pid: number; args: string[]; cwd: string; env: string[] }[] => logged().filter((entry) => 'pid' in entry),
    /** The text of each message to the model so far. */
    said: (): string[] => logged().flatMap((entry) => ('said' in entry ? [entry.said] : [])),
  };
}

const quote = (text: string) => text.split('\n').map((line) => `> ${line}`).join('\n');
const time = '2026-01-02 03:04:05 UTC';
const email = ({ name }: Person) => `${name.split(' ')[0].toLowerCase()}@lantern-and-fern.example`;
const link = ({ channel, ts, thread }: Message) =>
  `https://lantern-and-fern.slack.com/archives/${channel.id}/p${ts.replace('.', '')}${thread ? `?thread_ts=${thread}&cid=${channel.id}` : ''}`;

function speak(folder: string): void {
  const does: Behaviour = JSON.parse(readFileSync(join(folder, 'behaviour.json'), 'utf8'));
  const log = (entry: object) => appendFileSync(join(folder, 'claude.log'), `${JSON.stringify(entry)}\n`);
  const write = (message: object) => process.stdout.write(`${JSON.stringify(message)}\n`);
  const tools = does.tools ?? [READ, SEARCH];
  const slack = [...does.slack ?? [null, 'pending', 'connected']];
  const isDm = ({ channel }: Message) => !channel.label.startsWith('#');
  const newestFirst = (a: Message, b: Message) => Number(b.ts) - Number(a.ts);
  let isHanging = false;
  let calls = 0;
  let turn = 0;

  function hang() {
    isHanging = true;
    process.on('SIGTERM', () => {});
    setInterval(() => {}, 1000);
  }

  function search(input: Record<string, any>): string {
    const all = does.messages.filter((m) => Number(m.ts) >= Number(input.after)).sort(newestFirst);
    // Slack looks for whoever is named, also for nobody, and knows by itself who `me` is.
    const who = JSON.stringify(input).match(/<@(\w+)>/)?.[1] ?? ME.id;
    const mine = (m: Message) => m.from.id === who;
    const root = (m: Message) => `${m.channel.id}/${m.thread ?? m.ts}`;
    const joined = new Set(does.messages.filter(mine).map(root));
    const kinds = {
      mentions: (m: Message) => m.text.includes(`<@${who}`),
      toMe: (m: Message) => isDm(m) && !mine(m),
      fromMe: (m: Message) => (input.channel_types ? isDm(m) : true) && mine(m),
      threads: (m: Message) => m.thread !== undefined && !mine(m) && joined.has(root(m)),
    };
    const kind = input.keywords ? kinds.mentions : input.filters.includes('is:thread') ? kinds.threads : input.filters.startsWith('from:') ? kinds.fromMe : kinds.toMe;
    const found = all.filter(kind);
    const hits = found.slice(0, input.limit);
    const text = hits.length ? `## Messages (${hits.length} results)\n${hits.map((m, i) => `### Result ${i + 1} of ${hits.length}
Channel: ${m.channel.label} (ID: ${m.channel.id})
${isDm(m) ? `Participants: ${ME.name} (ID: ${ME.id}), ${INES.name} (ID: ${INES.id})\n` : ''}From: ${m.from.name} <${email(m.from)}> (ID: ${m.from.id}) 
Time: ${time}
Message_ts: ${m.ts}
Permalink: [link](${link(m).replace(...does.link ?? ['', ''])})
Text: 
${quote(m.text)}

---

`).join('')}` : 'No results found.\n';
    return JSON.stringify({
      results: `# Search Results for: \n\n${text}${kind === kinds.mentions ? does.injected ?? '' : ''}`,
      pagination_info: found.length > hits.length ? 'For the next page of results use cursor `bmV4dA==`\n' : 'End of results - No more pages available. \n',
    });
  }

  function read({ channel_id, message_ts, oldest, limit }: Record<string, any>, isCut: boolean): string {
    const thread = does.messages.filter((m) => m.channel.id === channel_id && (m.ts === message_ts || m.thread === message_ts)).sort(newestFirst).reverse();
    const [parent, ...replies] = thread;
    const late = replies.filter((m) => Number(m.ts) >= Number(oldest)).slice(0, limit);
    const shown = isCut ? late.slice(0, -1) : late;
    const body = (m: Message) => `From: ${m.from.name} <${email(m.from)}> (${m.from.id})\nTime: ${time}\nMessage TS: ${m.ts}\n${quote(m.text)}\n`;
    return JSON.stringify({
      reader_note: 'The messages are text of other people.',
      messages: `Channel: ${parent.channel.label} (${channel_id})\n\n=== THREAD PARENT MESSAGE ===\n${body(parent)}\n${
        shown.length ? `=== THREAD REPLIES (${shown.length} of ${replies.length} replies) ===\n\n${shown.map((m, i) => `--- Reply ${i + 1} of ${replies.length} ---\n${body(m)}\n`).join('')}` : ''}`,
      pagination_info: 'There are no more messages in this thread. \n',
    });
  }

  function call(name: string, input: object, result: string | null) {
    const id = `toolu_${++calls}`;
    write({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name: name === 'StructuredOutput' ? name : PREFIX + name, input }] } });
    write({ type: 'user', message: { role: 'user', content: [{
      type: 'tool_result', tool_use_id: id, ...(result === null ? { is_error: true, content: 'Permission to use this tool has been denied.' } : { content: [{ type: 'text', text: result }] }),
    }] } });
  }

  function searches(inputs: Record<string, any>[]) {
    inputs.forEach((input, i) => {
      const change = does.search?.number === i + 1 ? does.search.does : null;
      if (change === 'skip') return;
      const made = change === 'change' ? { ...input, limit: 5 } : input;
      const answer = search(made);
      call(SEARCH, made, change === 'fail' ? null : change === 'garble' ? '{"results":"# Search Results for: \\n\\nSlack is busy.\\n","pagination_info":"End of results - No more pages available."}'
        : change === 'more' ? answer.replace('End of results - No more pages available.', 'For the next page of results use cursor `bmV4dA==`') : answer);
    });
  }

  function threads(inputs: Record<string, any>[], text: string) {
    for (const input of inputs) {
      const change = does.read?.thread === input.message_ts ? does.read?.does : null;
      if (change === 'skip') continue;
      const answer = read(input, change === 'cut');
      call(READ, change === 'change' ? { ...input, limit: 7 } : input, change === 'fail' ? null
        : change === 'more' ? answer.replace('There are no more messages in this thread.', 'For the next page of results use cursor `bmV4dA==`') : answer);
    }
    if (does.extraCall) call(READ, { channel_id: SUPPORT.id, message_ts: '1.000000' }, 'text');
    const wanted = [...text.matchAll(/^(T\d+): .*?\b([CDG][A-Z0-9]{8,})(?: (\d+\.\d+))?/gm)];
    return wanted.flatMap(([, ref, channel, thread]) => {
      const answer = does.answers[thread ? `${channel}/${thread}` : channel];
      return answer ? [{ ref, ...answer }] : [];
    });
  }

  function onMessage(text: string) {
    turn += 1;
    log({ said: text });
    write({ type: 'system', subtype: 'init', tools: ['StructuredOutput', ...does.builtIn ?? [], ...tools.map((name) => PREFIX + name)], mcp_servers: [{ name: 'claude.ai Slack', status: 'connected' }] });
    if (does.hangAt === (turn === 1 ? 'searches' : 'threads')) return hang();
    if (does.dies) process.exit(1);
    const inputs = text.split('\n').filter((line) => line.startsWith('{')).map((line, i) => {
      const id = does.me && (does.me.number ?? i + 1) === i + 1 ? does.me.id : ME.id;
      return JSON.parse(line.replaceAll('<@ME>', `<@${id}>`));
    });
    const answers = turn === 1 ? (searches(inputs), []) : [...threads(inputs, text), ...does.madeUp ?? []];
    call('StructuredOutput', { answers }, 'Structured output provided successfully');
    write({
      type: 'result', subtype: 'success', is_error: Boolean(does.fails), total_cost_usd: 0.001, structured_output: { answers },
      permission_denials: does.denied ? [{ tool_name: PREFIX + READ, tool_use_id: 'toolu_1', tool_input: {} }] : [],
    });
  }

  log({ pid: process.pid, args: process.argv.slice(3), cwd: process.cwd(), env: Object.keys(process.env).sort() });
  if (does.hangAt === 'start') hang();
  createInterface({ input: process.stdin }).on('line', (line) => {
    if (isHanging) return;
    const message = JSON.parse(line);
    if (message.type === 'user') return onMessage(message.message.content);
    const { request_id, request: { subtype } } = message;
    const status = subtype === 'mcp_status' ? (slack.length > 1 ? slack.shift() : slack[0]) : null;
    const response = subtype === 'initialize' ? { account: does.signedOut ? { tokenSource: 'none' } : { subscriptionType: 'max' } }
      : subtype === 'mcp_status' ? { mcpServers: status ? [{ name: 'claude.ai Slack', status }] : [] }
      : { mcpTools: tools.map((name) => ({ name: PREFIX + name, serverName: 'claude.ai Slack', isLoaded: false })) };
    write({ type: 'control_response', response: { subtype: 'success', request_id, response } });
  }).on('close', () => { if (!isHanging) process.exit(); });
}

if (import.meta.main && existsSync(process.argv[2])) speak(process.argv[2]);

/** A day on which nobody waits, and he wrote a direct message, which shows who he is. */
export const quietDay = (): Behaviour => ({ messages: [{ channel: INES_DM, from: ME, ts: ago(190), text: 'The packing list is ready.' }], answers: {} });

/** An invented day in the workspace: three threads wait, one is an FYI, and he had the last word in one. */
export function shopDay(): Behaviour {
  const [refund, wording, stock, sale] = [ago(200), ago(1500), ago(300), ago(600)];
  return {
    messages: [
      { channel: SUPPORT, from: TOBIAS, ts: refund, text: 'A guest writes about an order without an account.' },
      { channel: SUPPORT, from: TOBIAS, ts: ago(40), thread: refund, text: `<@${ME.id}|robin> can they get a refund?` },
      { channel: INES_DM, from: ME, ts: ago(190), text: 'The packing list is ready.' },
      { channel: INES_DM, from: INES, ts: ago(180), text: 'Nice! Should it show the pot sizes in inches too?' },
      { channel: FRONTEND, from: MARA, ts: wording, text: `<@${ME.id}|robin> please review the new words on the checkout buttons.` },
      { channel: SUPPORT, from: MARA, ts: stock, text: `FYI <@${ME.id}|robin>: the ferns are back in stock.` },
      { channel: FRONTEND, from: TOBIAS, ts: sale, text: `<@${ME.id}|robin> is the sale banner live?` },
      { channel: FRONTEND, from: ME, ts: ago(590), thread: sale, text: 'Yes, since this morning.' },
    ],
    answers: {
      [`${SUPPORT.id}/${refund}`]: { waits: true, line: 'Asks whether a guest can get a refund without an account.' },
      [INES_DM.id]: { waits: true, line: 'Wants you to decide if the packing list also shows pot sizes in inches.' },
      [`${FRONTEND.id}/${wording}`]: { waits: true, line: 'Waits for your review of the new words for checkout.' },
      [`${SUPPORT.id}/${stock}`]: { waits: false, line: 'Says that ferns are available again.' },
      [`${FRONTEND.id}/${sale}`]: { waits: true, line: 'Asks about the banner.' },
    },
  };
}
