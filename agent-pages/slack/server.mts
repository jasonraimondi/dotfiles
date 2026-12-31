// The page that lists who waits on the user in Slack, for all repositories. It keeps the list in memory and only there.
import { join } from 'node:path';
import { fromPage, HttpError, InputError, isRecord, readJsonBody, sendAsset, sendJson, sendText } from '../http.mts';
import type { Links, Page, Tabs } from '../server.mts';
import { home, readJson, writeJson } from '../store.mts';
import { Fault, type FaultKind, type Look, look } from './reader.mts';

const MOUNT = 'slack/';
const CHANNEL = 'slack';
const CHECK_EVERY_MS = 10_000;
/** A page hears of the end of a look, unless its connection was lost at that moment. */
const ASK_AGAIN_MS = 10_000;

const choicePath = () => join(home(), 'slack.json');

function isOn(): boolean {
  const saved = readJson(choicePath());
  return isRecord(saved) && saved.on === true;
}

type View = { on: false } | {
  on: true;
  isLooking: boolean;
  /** The last good look, which stays when a later one fails. */
  seen: Look | null;
  problem: FaultKind | null;
  now: number;
  canCheck: boolean;
  askAgainIn: number | undefined;
};

/** The threads that wait on the user. It looks only when he asks, once at a time, and `tell` runs when `view()` has news. */
export class Inbox {
  #tell: () => void;
  #running: AbortController | null = null;
  #askedAt = 0;
  #seen: Look | null = null;
  #problem: FaultKind | null = null;
  /** The user id that Slack proved, for a week without a message of his own. */
  #me: string | null = null;

  constructor(tell: () => void) {
    this.#tell = tell;
  }

  view(): View {
    if (!isOn()) return { on: false };
    const now = Date.now();
    const isLooking = this.#running !== null;
    // The clock can be set back, so that the last look lies ahead.
    const wait = Math.max(CHECK_EVERY_MS - Math.abs(now - this.#askedAt), 0);
    return {
      on: true, isLooking, seen: this.#seen, problem: this.#problem, now,
      canCheck: !isLooking && wait === 0,
      askAgainIn: isLooking ? ASK_AGAIN_MS : wait || undefined,
    };
  }

  choose(on: boolean): void {
    writeJson(choicePath(), { on }, 0o600);
    if (!on) this.stop();
    this.#tell();
  }

  /** Begins a look, unless one runs or began just now. */
  check(): void {
    const view = this.view();
    if (view.on && view.canCheck) void this.#look();
  }

  /** Ends a look and forgets everything. */
  stop(): void {
    this.#running?.abort();
    this.#running = null;
    this.#seen = null;
    this.#problem = null;
    this.#me = null;
    this.#askedAt = 0;
  }

  async #look(): Promise<void> {
    const running = new AbortController();
    this.#running = running;
    this.#askedAt = Date.now();
    this.#tell();
    const began = performance.now();
    const result = await look(running.signal, undefined, this.#me).catch((err: Fault) => err);
    if (this.#running !== running) return;
    this.#running = null;
    if (result instanceof Fault) {
      this.#problem = result.kind;
      console.error(`slack: ${result.kind} after ${Math.round((performance.now() - began) / 1000)} s`);
    } else {
      const { me, ...seen } = result;
      this.#me = me;
      this.#seen = seen;
      this.#problem = null;
    }
    this.#tell();
  }
}

let tabs: Tabs | null = null;
const inbox = new Inbox(() => tabs?.send(CHANNEL, { kind: 'look' }));

async function handle({ req, res, path, tenant, site }: Parameters<Page['handle']>[0]): Promise<void> {
  const at = site.root + MOUNT;
  if (req.method === 'POST' && !fromPage(req)) throw new HttpError(403, 'only the page may do that');
  const sendView = () => {
    const view = inbox.view();
    if (!view.on) return sendJson(res, { on: false, links: { settings: { href: `${site.root}settings`, method: 'GET' } } satisfies Links });
    const { canCheck, ...shown } = view;
    return sendJson(res, { ...shown, links: (canCheck ? { check: { href: `${at}api/check`, method: 'POST' } } : {}) satisfies Links });
  };
  switch (`${req.method} ${path}`) {
    case 'GET ':
      if (tenant === null) return sendAsset(res, 'html', join(import.meta.dirname, 'page.html'));
      res.writeHead(302, { location: at, 'cache-control': 'no-store' });
      res.end();
      return;
    case 'GET api/view':
      return sendView();
    case 'POST api/check':
      if (!isOn()) throw new HttpError(409, 'Slack is off');
      inbox.check();
      return sendView();
    case 'POST api/on': {
      const { on } = await readJsonBody(req);
      if (typeof on !== 'boolean') throw new InputError('on is not true or false');
      inbox.choose(on);
      site.tabs.linksChanged();
    }
    // falls through
    case 'GET api/on':
      return sendJson(res, { on: isOn(), links: { choose: { href: `${at}api/on`, method: 'POST' } } satisfies Links });
    default:
      return sendText(res, 404, 'not found');
  }
}

export const slackPage: Page = {
  name: 'Slack',
  mount: MOUNT,
  isShared: true,
  localOnly: [],
  run: (open) => { tabs = open; },
  stop: () => inbox.stop(),
  waiting: () => (isOn() ? 0 : null),
  tenants: () => [],
  tellLive() {},
  related: () => [],
  openItems: () => [],
  handle,
};
