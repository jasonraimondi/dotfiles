import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { pathToFileURL } from 'node:url';

export const SHOP = { id: 'team-shop', name: 'Shop' };
export const WAREHOUSE = { id: 'team-warehouse', name: 'Warehouse' };
export const ATLAS = { id: 'team-atlas', name: 'Atlas' };
export const KEY = 'lin_api_FAKE_read_only';

/** A ticket as Linear sends it. */
export const issue = (identifier: string, title: string, { team = SHOP, state = ['Todo', 'unstarted'], ...extra }: Record<string, any> = {}) => ({
  identifier, title, url: `https://linear.app/plants/issue/${identifier}`, updatedAt: '2026-01-02T00:00:00.000Z',
  priority: 0, priorityLabel: 'No priority', dueDate: null, state: { name: state[0], type: state[1] }, team: { id: team.id },
  previousIdentifiers: [], trashed: null, archivedAt: null, ...extra,
});

export const issues = [
  issue('SHOP-140', 'Sold-out plants still show “Add to cart”', { state: ['Triage', 'triage'], priority: 1, priorityLabel: 'Urgent', updatedAt: '2026-01-03T00:00:00.000Z' }),
  issue('SHOP-131', 'Loyalty points: show the balance in the checkout', { priority: 2, priorityLabel: 'High', dueDate: '2027-01-09', updatedAt: '2026-01-04T00:00:00.000Z' }),
  issue('SHOP-88', 'Let shoppers pay without an account', { state: ['In Progress', 'started'], priority: 2, priorityLabel: 'High', updatedAt: '2026-01-01T00:00:00.000Z' }),
  issue('WARE-17', 'Packing list prints the wrong pot size', { team: WAREHOUSE, state: ['Backlog', 'backlog'] }),
  issue('ATL-5', 'Draw the map of the greenhouse', { team: ATLAS }),
];

/** Turns Linear on with these teams for the tenant whose pages are under `root`, as its settings do. */
export async function turnOn(root: string, ...teams: { id: string }[]) {
  const send = async (path: string, body?: object) => {
    const res = await fetch(root + path, body && { method: 'POST', body: JSON.stringify(body) });
    if (!res.ok) throw new Error(`${path}: ${res.status} ${await res.text()}`);
  };
  await send('api/linear', { on: true });
  await send('api/linear/teams');
  for (const { id } of teams) await send('api/linear', { team: id, isPicked: true });
}

/** The tickets that the second part of the query asks for, with only the fields that it names. Nothing when it has no such part. */
function named(query: string, variables: Record<string, any>, all: any[]) {
  const part = query.match(/^  issues\(([^\n]*)\)(?: @include\(if: \$(\w+)\))? \{\n    nodes \{ ([^\n]*) \}\n/m);
  if (!part || (part[2] && !variables[part[2]])) return {};
  const [, args, , selection] = part;
  const wanted: string[] = variables[args.match(/filter: \{ id: \{ in: \$(\w+) \} \}/)?.[1] ?? ''] ?? [];
  const fields = selection.replace(/\{[^}]*\}/g, '').split(/\s+/);
  const nodes = all
    .filter((node) => [node.identifier, ...node.previousIdentifiers].some((number) => wanted.includes(number)))
    .filter((node) => !node.archivedAt || args.includes('includeArchived: true'));
  return { issues: { nodes: nodes.map((node) => Object.fromEntries(fields.flatMap((field) => (field in node ? [[field, node[field]]] : [])))) } };
}

type Asked = { key: string | undefined; query: string; teams: string[] | undefined; linked: string[] | undefined };
/** What Linear does with a request, in place of an answer. */
type Fault = (res: ServerResponse, asked: Asked) => void;

export const status = (code: number, body: unknown = {}, headers: Record<string, string> = {}): Fault => (res) => {
  res.writeHead(code, headers);
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
};
export const hang: Fault = () => {};

/**
 * A Linear and a `bin/secret` for one test. A server with `env` reads from this Linear, and gets its key from a program
 * in `folder` that notes each call.
 */
export async function fakeLinear(t: TestContext, folder: string) {
  mkdirSync(folder, { recursive: true });
  const [program, keyFile, calls] = ['secret', 'key', 'calls'].map((name) => join(folder, name));
  writeFileSync(program, `#!/bin/sh\n{ echo "args: $*"; env; } >> '${calls}'\ncat '${keyFile}'\n`);
  chmodSync(program, 0o755);
  writeFileSync(keyFile, `${KEY}\n`);
  // The clock of a server can only be moved from inside it.
  const [clock, ahead] = [join(folder, 'clock.mjs'), join(folder, 'ahead')];
  writeFileSync(ahead, '0');
  writeFileSync(clock, `import { readFileSync } from 'node:fs';
const now = Date.now;
Date.now = () => now() + Number(readFileSync(${JSON.stringify(ahead)}, 'utf8'));
`);
  const asked: Asked[] = [];
  let fault: Fault | null = null;
  const linear = {
    env: { AGENT_PAGES_LINEAR_URL: '', AGENT_PAGES_LINEAR_SECRET: program, NODE_OPTIONS: `--import=${pathToFileURL(clock)}` },
    issues: [...issues] as object[],
    /** Tickets that are not assigned to the user. */
    others: [] as object[],
    /** Numbers that Linear answers with an error, and with nothing else. */
    refuses: [] as string[],
    teams: [SHOP, WAREHOUSE, ATLAS] as object[],
    hasMore: false,
    /** Each request so far. */
    asked,
    askedFor: (name: 'Tickets' | 'Teams') => asked.filter(({ query }) => query.startsWith(`query ${name}`)),
    /** Makes Linear do this with each request, or answer again. */
    fail(next: Fault | null) { fault = next; },
    /** Sets the clock of the server this far ahead. */
    ahead(ms: number) {
      // The server can read the file at any moment, and an empty one would set its clock back to now.
      writeFileSync(`${ahead}.new`, String(ms));
      renameSync(`${ahead}.new`, ahead);
    },
    /** Stores another key, or takes it away. */
    setKey: (key: string | null) => (key === null ? rmSync(keyFile) : writeFileSync(keyFile, key)),
    /** What the program that prints the key was given, for each time that it ran. */
    keyCalls: () => (existsSync(calls) ? readFileSync(calls, 'utf8').split(/^(?=args: )/m) : []),
  };
  const server = createServer(async (req, res) => {
    const { query, variables } = JSON.parse(Buffer.concat(await req.toArray()).toString());
    const request = { key: req.headers.authorization, query, teams: variables.teams, linked: variables.linked };
    asked.push(request);
    if (fault) return fault(res, request);
    const isDone = ({ state }: any) => ['completed', 'canceled', 'duplicate'].includes(state.type);
    const data = query.startsWith('query Teams') ? { teams: { nodes: linear.teams } } : {
      viewer: {
        assignedIssues: {
          nodes: linear.issues.filter((node: any) => variables.teams.includes(node.team?.id) && !isDone(node)),
          pageInfo: { hasNextPage: linear.hasMore },
        },
      },
      ...named(query, variables, [...linear.issues, ...linear.others]),
    };
    if ('issues' in data && variables.linked.some((number: string) => linear.refuses.includes(number))) {
      return status(200, { data: null, errors: [{ message: 'Argument Validation Error' }] })(res, request);
    }
    status(200, { data })(res, request);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  linear.env.AGENT_PAGES_LINEAR_URL = `http://127.0.0.1:${(server.address() as { port: number }).port}/graphql`;
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return linear;
}
