import { randomBytes } from 'node:crypto';
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import { HttpError, sendJson, sendText } from './http.mts';
import { readServerInfo, type ServerInfo, serverInfoPath, version, writeJson } from './store.mts';

/** The open tabs of every page. A tab listens on the channels its page names. */
export class Tabs {
  #channels = new Map<ServerResponse, string[]>();

  open(req: IncomingMessage, res: ServerResponse, ...channels: string[]): void {
    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-store',
      connection: 'keep-alive',
    });
    res.write(': connected\n\n');
    this.#channels.set(res, channels);
    req.on('close', () => this.#channels.delete(res));
  }

  #on(channel: string): ServerResponse[] {
    return [...this.#channels].filter(([, on]) => on.includes(channel)).map(([res]) => res);
  }

  count(channel: string): number {
    return this.#on(channel).length;
  }

  send(channel: string, message: unknown): void {
    for (const res of this.#on(channel)) res.write(`data: ${JSON.stringify(message)}\n\n`);
  }

  keepAlive(): void {
    for (const res of this.#channels.keys()) res.write(': keepalive\n\n');
  }

  close(): void {
    for (const res of this.#channels.keys()) res.end();
  }
}

export type Request = {
  req: IncomingMessage;
  res: ServerResponse;
  /** The path below the page's own mount. */
  path: string;
  query: URLSearchParams;
};

export type Page = {
  /** Where the page lives below the token: "" or a name that ends in "/". */
  mount: string;
  /** Paths that name files the page may read, so a LAN device must not reach them. */
  localOnly: string[];
  handle(request: Request, tabs: Tabs): Promise<void>;
};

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
 * mount matches gets the request. It reuses the last port and token so a tab
 * left open reconnects after a restart.
 */
export async function serve(pages: Page[]): Promise<void> {
  const saved = readServerInfo();
  const token = saved?.token ?? randomBytes(16).toString('hex');
  const ownVersion = version();
  const tabs = new Tabs();

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const prefix = `/${token}/`;
    if (!url.pathname.startsWith(prefix)) return sendText(res, 404, 'not found');
    // A page is reached by loopback or a LAN address, so a write must come from a
    // page this server served: the origin has to be the host that was asked.
    const sameOrigin = req.headers.origin === `http://${req.headers.host}`;
    if (req.method !== 'GET' && req.headers.origin && !sameOrigin) {
      return sendText(res, 403, 'wrong origin');
    }
    const rest = url.pathname.slice(prefix.length);
    const local = req.socket.remoteAddress === '127.0.0.1';
    const refuse = () => sendText(res, 403, 'only this machine may do that');

    if (rest === 'api/ping') return sendJson(res, { version: ownVersion, pid: process.pid });
    if (rest === 'api/stop' && req.method === 'POST') {
      if (!local) return refuse();
      sendJson(res, { ok: true });
      tabs.close();
      server.close();
      setImmediate(() => process.exit(0));
      return;
    }

    const page = pages.find((p) => rest.startsWith(p.mount));
    if (!page) return sendText(res, 404, 'not found');
    const path = rest.slice(page.mount.length);
    if (page.localOnly.includes(path) && !local) return refuse();
    await page.handle({ req, res, path, query: url.searchParams }, tabs);
  };

  const server = createServer((req, res) => {
    handle(req, res).catch((err: unknown) => {
      if (res.headersSent) return res.end();
      if (err instanceof HttpError) return sendText(res, err.status, err.message);
      console.error(err);
      sendText(res, 500, (err as Error).message);
    });
  });
  let port: number;
  try {
    port = await listen(server, saved?.port ?? 0);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw err;
    port = await listen(server, 0);
  }
  setInterval(() => tabs.keepAlive(), 25_000);
  writeJson(serverInfoPath(), {
    port,
    token,
    pid: process.pid,
    version: ownVersion,
  } satisfies ServerInfo);
  console.log(`agent-pages serving http://127.0.0.1:${port}/${token}/`);
}
