// What a look at Slack gives, and the rules that make its list of threads, whichever way Slack was read.
import { lineOf } from './line.mts';

/** How far back a look goes. */
export const DAYS = 7;
const MAX_READS = 12;

/**
 * Why a look has no list. `slow` is over the time limit, `signedOut` out of Slack, `claudeSignedOut` out of Claude, `missing`
 * without a `claude`, `changed` with other tools than the two, `unconnected` without Slack, `searches` and `answer` with a
 * step that was not done as asked, `refused` when Claude gave an error, `ended` when it stopped, and `stopped` when we did.
 */
export type FaultKind =
  'slow' | 'signedOut' | 'claudeSignedOut' | 'missing' | 'changed' | 'unconnected' | 'searches' | 'answer' | 'refused' | 'ended' | 'stopped';

export class Fault extends Error {
  kind: FaultKind;
  constructor(kind: FaultKind) {
    super(kind);
    this.kind = kind;
  }
}

/** A conversation in Slack. `from`, `where` and `line` hold text of other people. */
export type Thread = {
  id: string;
  /** Who wrote last, besides the user, and when. */
  from: string;
  at: number;
  where: string;
  url: string;
  /** `unread` is one that can wait, because nobody could tell. */
  state: 'waits' | 'calm' | 'unread';
  /** What the model says of one that waits, or null when that cannot be shown. */
  line: string | null;
};
export type Look = {
  at: number;
  threads: Thread[];
  /** Whether Slack had more than the look could take. */
  hasMore: boolean;
  /** Whether Slack showed that the searches were for the user. If not, somebody can wait who is not here. */
  isProven: boolean;
};

const msOf = (ts: string) => Math.floor(Number(ts) * 1000);

/** A message that a search found. `thread` is the time stamp of the first message of its thread, or null outside of one. */
export type Hit = { channel: string; where: string; isDm: boolean; user: string; from: string; ts: string; thread: string | null; url: string };
/** A message of a thread. `user` is null when Slack names none. */
export type Said = { user: string | null; from: string; ts: string };

/** What the hits have in common. `root` is null for the direct messages outside of threads, which are one conversation. */
export type Conversation = { id: string; channel: string; root: string | null; last: Hit; isAnswered: boolean };

/** The conversations in which somebody else wrote. `last` is the last hit of the others. */
export function conversationsOf(hits: Hit[], me: string | null): Conversation[] {
  const all = new Map<string, Conversation>();
  for (const hit of hits.toSorted((a, b) => Number(b.ts) - Number(a.ts))) {
    const root = hit.thread ?? (hit.isDm ? null : hit.ts);
    const id = root ? `${hit.channel}/${root}` : hit.channel;
    const known = all.get(id);
    if (!known) all.set(id, { id, channel: hit.channel, root, last: hit, isAnswered: hit.user === me });
    else if (known.last.user === me) known.last = hit;
  }
  return [...all.values()].filter(({ last }) => last.user !== me).sort((a, b) => Number(b.last.ts) - Number(a.last.ts));
}

/** The conversations that the model judges, newest first, with the `ref` that names each in its answer. The others wait unread. */
export const toJudge = (conversations: Conversation[]) =>
  conversations.filter(({ isAnswered }) => !isAnswered).slice(0, MAX_READS).map((conversation, i) => ({ ref: `T${i + 1}`, ...conversation }));

/** What a look read of the conversations that `toJudge` gave. */
type Read = {
  me: string | null;
  isProven: boolean;
  /** By the id of a conversation, the messages of its thread from the oldest on, or null unless they surely reach to its end. */
  said: Map<string, Said[] | null>;
  answers: Record<string, unknown>[];
  /** What `runsOf` gives for all text that the model saw. */
  raw: Set<string>;
};

/** The list, newest first. Who wrote last beats what the model says, and a doubt makes a thread `unread`. */
export function threadsOf(conversations: Conversation[], read: Read): Thread[] {
  const { me, raw } = read;
  const candidates = conversations.filter(({ isAnswered }) => !isAnswered);
  const named = toJudge(conversations);
  const threadOf = ({ id, last }: Conversation, state: Thread['state']): Thread =>
    ({ id, from: last.from, at: msOf(last.ts), where: last.where, url: last.url, state, line: null });
  const calm = read.isProven ? 'calm' : 'unread';
  const answered = conversations.filter(({ isAnswered }) => isAnswered).map((conversation) => threadOf(conversation, calm));
  const judged = candidates.map((conversation, i): Thread => {
    const { id, root } = conversation;
    const thread = threadOf(conversation, 'unread');
    if (i >= named.length) return thread;
    if (root !== null) {
      const said = read.said.get(id);
      if (!said) return thread;
      const other = said.findLast(({ user }) => user !== me);
      if (other) Object.assign(thread, { from: other.from, at: msOf(other.ts) });
      if (said.at(-1)!.user === me) return { ...thread, state: calm };
    }
    const answers = read.answers.filter(({ ref, waits }) => ref === named[i].ref && typeof waits === 'boolean');
    if (!answers.length) return thread;
    const waiting = answers.find(({ waits }) => waits);
    return waiting ? { ...thread, state: 'waits', line: lineOf(waiting.line, raw) } : { ...thread, state: calm };
  });
  return [...judged, ...answered].sort((a, b) => b.at - a.at);
}
