import { randomBytes } from 'node:crypto';
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { Attention } from './attention.mts';
import { repositoryLinks } from './github.mts';
import { focusPane } from './hosts.mts';
import { HttpError, InputError, isRecord, readBody, readJsonBody, sendAsset, sendJson, sendText } from './http.mts';
import { Linear } from './linear.mts';
import { ticketFolder } from './local-tickets.mts';
import { sendShown, shownBy, shownHref } from './shown.mts';
import { isKnownDevice, rememberDevice, sendStartPage, sendToStartPage } from './start.mts';
import { assetVersion, readServerInfo, type ServerInfo, serverInfoPath, serverPort, version, writeJson } from './store.mts';
import { compareTenantOrder, parseTenantOrder, readTenantOrder, saveTenantOrder } from './tenant-order.mts';
import { keyPath, nameOfKey, tenantKey, tenantName } from './tenant.mts';

/** How long a tab of an earlier server gets to connect again. Chromium takes about 3 seconds. */
const RECONNECT_MS = 5_000;

/** Longer than the 2 minutes for which Caddy keeps an idle connection, so that Caddy closes it first. */
const KEEP_ALIVE_MS = 150_000;

/** The open tabs of every page. A tab listens on the channel its page names. */
export class Tabs {
  #channels = new Map<ServerResponse, string>();
  #reconnectBy: number;
  #assets: () => string;
  #toldAssets: string;
  #onCount: (open: number) => void;

  /** `assets` gives the version of the page files now, and `onCount` gets the number of open tabs each time that one opens or closes. */
  constructor(reconnectBy: number, assets = () => '', onCount: (open: number) => void = () => {}) {
    this.#reconnectBy = reconnectBy;
    this.#assets = assets;
    this.#toldAssets = assets();
    this.#onCount = onCount;
  }

  #drop(res: ServerResponse): void {
    if (this.#channels.delete(res)) this.#onCount(this.#channels.size);
  }

  #hello = () => `event: hello\ndata: ${JSON.stringify({ assets: this.#toldAssets })}\n\n`;

  /** Tells every tab when the page files changed, so that it loads them or offers to. */
  #tellAssets(): void {
    const assets = this.#assets();
    if (assets === this.#toldAssets) return;
    this.#toldAssets = assets;
    for (const res of [...this.#channels.keys()]) this.#write(res, this.#hello());
  }

  open(req: IncomingMessage, res: ServerResponse, channel: string): void {
    this.#tellAssets();
    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-store',
      connection: 'keep-alive',
    });
    const drop = () => this.#drop(res);
    this.#channels.set(res, channel);
    this.#onCount(this.#channels.size);
    req.on('close', drop);
    res.on('close', drop);
    res.on('error', () => {
      drop();
      res.destroy();
    });
    this.#write(res, `: connected\n\n${this.#hello()}`);
  }

  #write(res: ServerResponse, chunk: string): void {
    if (res.destroyed || res.writableEnded) {
      this.#drop(res);
      return;
    }
    try {
      res.write(chunk);
    } catch {
      this.#drop(res);
      res.destroy();
    }
  }

  #on(channel: string): ServerResponse[] {
    return [...this.#channels].filter(([, on]) => on === channel).map(([res]) => res);
  }

  /** Whether any page is open. Says no only once the tabs of an earlier server had time to connect again. */
  async anyOpen(): Promise<boolean> {
    while (this.#channels.size === 0 && Date.now() < this.#reconnectBy) await sleep(100);
    return this.#channels.size > 0;
  }

  send(channel: string, message: unknown): void {
    const chunk = `data: ${JSON.stringify(message)}\n\n`;
    for (const res of this.#on(channel)) this.#write(res, chunk);
    const shared = this.#on('*');
    if (shared.length) {
      const wrapped = `event: update\ndata: ${JSON.stringify({ channel, message })}\n\n`;
      for (const res of shared) this.#write(res, wrapped);
    }
  }

  /** Lets one tab of each browser tell the user, whichever page and tenant it shows. */
  notify(notice: Notice): void {
    this.send('notice', notice);
  }

  /** Tells every tab that what a page links to, or how much waits on the user, changed. */
  linksChanged(): void {
    for (const res of [...this.#channels.keys()]) this.#write(res, 'event: links\ndata: {}\n\n');
  }

  keepAlive(): void {
    this.#tellAssets();
    for (const res of [...this.#channels.keys()]) this.#write(res, ': keepalive\n\n');
  }

  close(): void {
    for (const res of [...this.#channels.keys()]) {
      this.#drop(res);
      try {
        if (!res.destroyed && !res.writableEnded) {
          res.once('finish', () => res.socket?.end());
          res.end();
          if (res.writableFinished) res.socket?.end();
        } else {
          res.socket?.end();
        }
      } catch {
        res.destroy();
      }
    }
  }
}

/** News for the user, which a browser shows as a notification unless he sees it on a page already. */
export type Notice = {
  /** The same for one event, however a tab hears of it. */
  id: string;
  title: string;
  body: string;
  /** A notification replaces an earlier one with the same tag. */
  tag: string;
  /** The address of the page below the token, and the parts of it that the news is about, as its hash names them. */
  path: string;
  parts: string[];
};

/** Something the client may do next. The server leaves out a link that is not allowed now. */
export type Link = { href: string; method: 'GET' | 'POST' };
export type Links = Record<string, Link>;

/** What a page holds about the work of one agent session, as another page shows it. */
export type Related = { title: string; href: string; status: string; open: boolean };

/** A brief or grill that the user can enter now, as the start page lists it. */
export type OpenItem = {
  kind: 'Brief' | 'Grill';
  title: string;
  href: string;
  /** What the page saved as its owner. Items from older versions lack it. */
  tenant: string | undefined;
  /** How many things in it wait on the user. */
  waiting: number;
};

export type Site = {
  tabs: Tabs;
  /** The path every page is under, which holds the token. */
  root: string;
  /** The path the pages of the request are under: `root`, then the tenant. The commands of an agent name none. */
  base: string;
  /** The address that opens one HTML file of a desk or session. */
  htmlHref(id: string, name: string): string;
  /** What the other pages hold about the agent in a terminal. */
  related(terminal: string | undefined): ({ page: string } & Related)[];
  /** The address to find a session by in Herdr, as a field to spread, or nothing when it does not run there. */
  addressOf(terminal: string | undefined): { address?: string };
  /** The tenants that own something on any page. */
  tenants(): string[];
  linear: Linear;
};

export type Request = {
  req: IncomingMessage;
  res: ServerResponse;
  /** The path below the page's own mount. */
  path: string;
  query: URLSearchParams;
  /** The key of the tenant the URL names. The commands of an agent name none, and no page is served without one. */
  tenant: string | null;
  site: Site;
};

export type Page = {
  name: string;
  /** Where the page lives below the token: "" or a name that ends in "/". */
  mount: string;
  /** Paths that name files the page may read, so a LAN device must not reach them. */
  localOnly: string[];
  /** Whether a tenant never opens on it, although its tab comes before that of another page. */
  opensNoTenant?: boolean;
  /** Runs once, when the server starts. `tenants` gives those that own something on any page. */
  run?(tabs: Tabs, tenants: () => string[]): void;
  /** Runs once, before the server ends because it was asked to. */
  stop?(): void;
  /** How many things of a tenant wait on the user, or null while the page has nothing to show. */
  waiting(tenant: string): number | null;
  /** How many things it holds, over all tenants, that wait on nobody. Its tab comes last and shows this without a badge. */
  aside?(): number;
  /** How many tasks of a tenant are in progress. */
  doing?(tenant: string): number;
  /** Whether the user can begin something here for a tenant that the page holds nothing of. */
  canBegin?(tenant: string): boolean;
  /** The tenants that own something the page holds. */
  tenants(): string[];
  /** Tells the tabs that show the agent session in one of these terminals, which started or ended, and no other tab. */
  tellLive(tabs: Tabs, terminals: ReadonlySet<string>): void;
  /** Each link starts at `root` and goes to the tenant of what it shows. */
  related(terminal: string, root: string): Related[];
  /** The folder of the desk or session with this id, for a page that agents push files to. */
  folderOf?(id: string): string | undefined;
  /** What the user can enter now, for every tenant, with links like those of `related`. */
  openItems(root: string): OpenItem[];
  handle(request: Request): Promise<void>;
};

/** The scripts a page may load. A request gets no other file of this folder, whatever path it names. */
const SHARED_SCRIPTS = new Set([
  'pages.js', 'ui.js', 'attention.js', 'message.mjs', 'answer.mjs', 'new-ticket.mjs', 'blank.mjs', 'settings.mjs', 'ea/conversation.js', 'ea/tickets.js', 'ea/ticket-state.mjs', 'slack/start.js', 'vendor/preact.mjs', 'vendor/hooks.mjs', 'vendor/htm.mjs',
]);

/** The stylesheets a page may load. */
const SHARED_STYLES = new Set(['base.css']);

function listen(server: Server, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '0.0.0.0', () => {
      server.off('error', reject);
      const address = server.address();
      resolve(typeof address === 'object' && address ? address.port : port);
    });
  });
}

/**
 * Runs the one server every page and agent session shares. The first page whose
 * mount matches gets the request. It reuses the last token so a tab left open
 * reconnects after a restart.
 */
export async function serve(pages: Page[]): Promise<void> {
  const saved = readServerInfo();
  const token = saved?.token ?? randomBytes(16).toString('hex');
  const ownVersion = version();
  let assets = assetVersion();
  /** Keeps the old version while the code of this server is old or gone: new page files can need the server that replaces it. */
  const currentAssets = () => {
    try {
      if (version() === ownVersion) assets = assetVersion();
    } catch {}
    return assets;
  };
  const attention = new Attention({
    onChange: () => tabs.linksChanged(),
    onLive: (terminals) => { for (const page of pages) page.tellLive(tabs, terminals); },
    lists: (tenant) => allTenants().includes(tenant),
  });
  const tabs = new Tabs(saved ? Date.now() + RECONNECT_MS : 0, currentAssets, (open) => attention.tabsOpen(open));
  const addressOf: Site['addressOf'] = (terminal) => (terminal !== undefined && attention.isLive(terminal) ? { address: terminal } : {});
  const linear = new Linear((channel) => tabs.send(channel, { kind: 'tickets' }));
  const prefix = `/${token}/`;

  const allTenants = () => [...new Set(pages.flatMap((p) => p.tenants()))];
  // A tenant opens on the first page that has something to show: its brief, else its grills.
  const landing = (key: string) => pages.find((p) => !p.opensNoTenant && p.waiting(key) !== null)?.mount ?? '';
  /**
   * Gives the agents that a tenant shows as blocked: those in its folder, and those that a brief or grill of it lists.
   * It is made for one request, because it keeps what it read of the briefs and grills.
   */
  const readBlocked = () => {
    const alerts = attention.alerts();
    const links = new Map<string, string[]>();
    const linksOf = (terminal: string) => {
      const known = links.get(terminal) ?? pages.flatMap((p) => p.related(terminal, prefix).map((r) => r.href));
      links.set(terminal, known);
      return known;
    };
    return (key: string | null) => alerts.filter(({ tenant, terminal }) =>
      key === null || (tenant !== null && tenantKey(tenant) === key) ||
      (terminal !== null && linksOf(terminal).some((href) => href.startsWith(prefix + keyPath(key)))));
  };

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const url = URL.parse(req.url ?? '/', 'http://127.0.0.1');
    if (!url?.pathname.startsWith(prefix)) {
      // The one path that the cookie opens.
      if (req.method === 'GET' && url?.pathname === '/' && isKnownDevice(req, token)) {
        await attention.look();
        const blockedIn = readBlocked();
        return sendStartPage(res, pages, prefix, (key) => blockedIn(key).map(({ id }) => id));
      }
      // Each of these addresses opens one file, and like the token nobody can guess it.
      const shown = req.method === 'GET' && url ? shownBy(token, url.pathname) : null;
      if (shown) {
        const dir = pages.map((p) => p.folderOf?.(shown.id)).find((folder) => folder !== undefined);
        return sendShown(res, dir, shown.name);
      }
      return sendText(res, 404, 'not found');
    }
    // A page is reached by loopback, a LAN address or a proxy that adds TLS, so a write must
    // come from a page this server served: the origin has to be the host that was asked.
    const { host, origin } = req.headers;
    const sameOrigin = origin === `http://${host}` || origin === `https://${host}`;
    if (req.method !== 'GET' && origin && !sameOrigin) {
      return sendText(res, 403, 'wrong origin');
    }
    const below = url.pathname.slice(prefix.length);
    const scoped = /^t\/([^/]+)\/(.*)$/s.exec(below);
    const tenant = scoped ? scoped[1] : null;
    const rest = scoped ? scoped[2] : below;
    const base = tenant ? prefix + keyPath(tenant) : prefix;
    // Such an address is an old link to the pages that showed every tenant.
    if (tenant === null && req.method === 'GET' && (rest === 'settings' || /(^|\/)$/.test(rest))) {
      rememberDevice(req, res, token);
      return sendToStartPage(res);
    }
    // A proxy on this machine connects from loopback for every device it serves.
    const proxied =
      req.headers['x-forwarded-for'] !== undefined ||
      req.headers.forwarded !== undefined ||
      req.headers['x-forwarded-proto'] !== undefined ||
      req.headers['x-forwarded-host'] !== undefined;
    const local = req.socket.remoteAddress === '127.0.0.1' && !proxied;
    const refuse = () => sendText(res, 403, 'only this machine may do that');

    if (rest === 'api/ping') return sendJson(res, { version: ownVersion, pid: process.pid });
    if (rest === 'api/tabs') return sendJson(res, { open: await tabs.anyOpen() });
    if (rest === 'api/pages' && tenant !== null) {
      const owner = allTenants().find((t) => tenantKey(t) === tenant);
      return sendJson(
        res,
        pages.toSorted((a, b) => Number('aside' in a) - Number('aside' in b)).flatMap(({ name, mount, waiting, canBegin, aside }) => {
          const n = waiting(tenant) ?? (owner && canBegin?.(owner) ? 0 : null);
          return n === null ? [] : [{ name, href: base + mount, waiting: n, ...(aside && { aside: aside() }) }];
        }),
      );
    }
    if (rest === 'api/tenants') {
      const blockedIn = readBlocked();
      const working = attention.working();
      const entry = (name: string, key: string, repo?: string) => {
        const shown = {
          name,
          href: prefix + keyPath(key) + landing(key),
          waiting: pages.reduce((sum, p) => sum + (p.waiting(key) ?? 0), 0),
          blocked: blockedIn(key).length,
          working: working.get(repo ?? '') ?? 0,
          doing: pages.reduce((sum, p) => sum + (p.doing?.(key) ?? 0), 0),
          current: key === tenant,
        };
        const links = repo && shown.current ? repositoryLinks(repo) : undefined;
        return { key, shown: links ? { ...shown, links } : shown };
      };
      const items = allTenants()
        .map((t) => entry(tenantName(t), tenantKey(t), t));
      // The tenant of the URL stays in the list after its last session or brief is gone,
      // so the column of circles still shows where the user is.
      if (tenant !== null && !items.some((o) => o.shown.current)) {
        items.push(entry(nameOfKey(tenant), tenant));
      }
      const order = readTenantOrder();
      items.sort((a, b) => compareTenantOrder(a.key, b.key, order) || a.shown.name.localeCompare(b.shown.name));
      return sendJson(
        res,
        items.map((o) => o.shown),
        items.length > 1 ? { link: `<${prefix}api/tenants/order>; rel="reorder"` } : undefined,
      );
    }
    if (rest === 'api/tenants/order') {
      if (req.method !== 'POST') return sendText(res, 405, 'method not allowed');
      const body = await readJsonBody(req);
      const order = saveTenantOrder(parseTenantOrder(body.order));
      tabs.linksChanged();
      return sendJson(res, { ok: true, order });
    }
    if (rest === 'api/attention' && req.method === 'GET') {
      const known = new Set(allTenants());
      const blockedIn = readBlocked();
      const here = new Set(blockedIn(tenant));
      return sendJson(res, blockedIn(null).map((blocked) => ({ ...blocked, isHere: here.has(blocked) })).map(({ pane, tenant: owner, ...alert }) => ({
        ...alert,
        ...addressOf(alert.terminal ?? undefined),
        tenantName: owner && tenantName(owner),
        tenantHref: owner && known.has(owner) ? prefix + keyPath(tenantKey(owner)) + landing(tenantKey(owner)) : null,
        links: pane ? { focus: { href: `${base}api/attention/focus`, method: 'POST' } satisfies Link } : {},
      })));
    }
    if (rest === 'api/attention' && req.method === 'POST') {
      if (!local) return refuse();
      attention.report(await readJsonBody(req));
      return sendJson(res, { ok: true });
    }
    if (rest === 'api/attention/focus' && req.method === 'POST') {
      const { id } = await readJsonBody(req);
      const pane = attention.alerts().find((a) => a.id === id)?.pane;
      if (!pane) throw new HttpError(404, 'that agent no longer waits, or has no pane');
      return sendJson(res, { result: await focusPane(pane) });
    }
    if (rest === 'api/linear' || rest.startsWith('api/linear/')) {
      const owner = allTenants().find((t) => tenantKey(t) === tenant);
      // Without a link the settings say where the user can choose.
      if (!owner && tenant !== null && req.method === 'GET' && rest === 'api/linear') return sendJson(res, { links: {} });
      if (!owner) throw new HttpError(404, 'no such tenant');
      const key = tenantKey(owner);
      switch (`${req.method} ${rest}`) {
        case 'GET api/linear':
          break;
        case 'POST api/linear': {
          const body = await readJsonBody(req);
          // It throws while the notebook, where these tickets live, is not known.
          if (body.isLocal === true) ticketFolder(key);
          await linear.choose(key, body);
          tabs.linksChanged();
          break;
        }
        case 'POST api/linear/check':
          await linear.check();
          break;
        case 'GET api/linear/teams':
          await linear.loadTeams(key);
          break;
        default:
          return sendText(res, 404, 'not found');
      }
      const { canLoadTeams, ...settings } = linear.settings(key);
      return sendJson(res, {
        name: tenantName(owner),
        ...settings,
        links: {
          choose: { href: `${base}api/linear`, method: 'POST' },
          check: { href: `${base}api/linear/check`, method: 'POST' },
          ...(canLoadTeams && { teams: { href: `${base}api/linear/teams`, method: 'GET' } }),
        } satisfies Links,
      });
    }
    if (SHARED_SCRIPTS.has(rest)) {
      return sendAsset(res, 'javascript', join(import.meta.dirname, rest));
    }
    if (SHARED_STYLES.has(rest)) {
      return sendAsset(res, 'css', join(import.meta.dirname, rest));
    }
    if (rest === 'stream' && req.method === 'GET') {
      return tabs.open(req, res, '*');
    }
    if (rest === 'settings') {
      const isListed = allTenants().some((t) => tenantKey(t) === tenant);
      return sendAsset(res, 'html', join(import.meta.dirname, 'settings.html'), (page) => (isListed ? page : page.replace('<html', '<html data-no-repository')));
    }
    if (rest === 'api/stop' && req.method === 'POST') {
      if (!local) return refuse();
      const raw = (await readBody(req, 4096)).toString('utf8').trim();
      if (raw !== '') {
        let body: unknown;
        try {
          body = JSON.parse(raw);
        } catch {
          throw new InputError('body is not JSON');
        }
        if (!isRecord(body)) throw new InputError('body is not a JSON object');
        if (body.pid !== undefined && body.pid !== process.pid) {
          return sendJson(res, { error: 'pid mismatch', pid: process.pid }, undefined, 409);
        }
      }
      const closeIdle = () => server.closeIdleConnections();
      res.once('finish', closeIdle);
      sendJson(res, { ok: true }, { connection: 'close' });
      if (res.writableFinished) closeIdle();
      tabs.close();
      attention.stop();
      for (const page of pages) page.stop?.();
      const force = setTimeout(() => process.exit(0), 1_500);
      force.unref();
      server.close(() => process.exit(0));
      return;
    }

    const page = pages.find((p) => rest.startsWith(p.mount));
    if (!page) return sendText(res, 404, 'not found');
    const path = rest.slice(page.mount.length);
    if (page.localOnly.includes(path) && !local) return refuse();
    const related: Site['related'] = (terminal) =>
      terminal === undefined ? [] : pages
        .filter((p) => p !== page)
        .flatMap((p) => p.related(terminal, prefix).map((r) => ({ page: p.name, ...r })));
    const htmlHref: Site['htmlHref'] = (id, name) => shownHref(token, id, name);
    const site = { tabs, root: prefix, base, htmlHref, related, addressOf, tenants: allTenants, linear };
    rememberDevice(req, res, token);
    await page.handle({ req, res, path, query: url.searchParams, tenant, site });
  };

  const server = createServer({ keepAliveTimeout: KEEP_ALIVE_MS }, (req, res) => {
    handle(req, res).catch((err: unknown) => {
      if (res.headersSent) return res.end();
      if (err instanceof HttpError) {
        if (err.status === 413) res.setHeader('connection', 'close');
        if (err.data) sendJson(res, { error: err.message, ...err.data }, undefined, err.status);
        else sendText(res, err.status, err.message);
        if (err.status === 413) res.once('finish', () => req.destroy());
        return;
      }
      console.error(err);
      sendText(res, 500, (err as Error).message);
    });
  });
  const port = await listen(server, serverPort());
  for (const page of pages) page.run?.(tabs, allTenants);
  setInterval(() => tabs.keepAlive(), 25_000).unref();
  writeJson(serverInfoPath(), {
    port,
    token,
    pid: process.pid,
    version: ownVersion,
  } satisfies ServerInfo, 0o600);
  console.log(`agent-pages serving http://127.0.0.1:${port}/ (pid ${process.pid})`);
}
