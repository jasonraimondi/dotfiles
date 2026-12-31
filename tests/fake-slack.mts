import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import type { TestContext } from 'node:test';

export const KEY = 'xoxp-FAKE-1111-2222-lantern';
/** Every method that the pages may ever ask Slack for, written a second time on purpose: a new one has to be added here too. */
export const ALLOWED = ['auth.test'];
export const SCOPES = [
  'search:read.public', 'search:read.private', 'search:read.im', 'search:read.mpim',
  'channels:history', 'groups:history', 'im:history', 'mpim:history', 'users:read', 'usergroups:read',
];

type Fault = (res: ServerResponse) => void;

export const answer = (body: unknown, headers: Record<string, string> = {}, code = 200): Fault => (res) => {
  res.writeHead(code, headers);
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
};
export const hang: Fault = () => {};

/**
 * A Slack and a 1Password for one test. A server with `env` asks this Slack, and gets its key through the real
 * `bin/secret`, which finds only the `op` in `folder`. That one waits for a finger like the real one while `lock()` holds.
 */
export async function fakeSlack(t: TestContext, folder: string) {
  mkdirSync(folder, { recursive: true });
  const [program, op, security, keyFile, calls, locked] = ['secret', 'op', 'security', 'slack-key', 'op-calls', 'locked'].map((name) => join(folder, name));
  const script = (path: string, text: string) => {
    writeFileSync(path, `#!/bin/sh\n${text}\n`);
    chmodSync(path, 0o755);
  };
  // The folder of Homebrew is not in this path, so the real `op` cannot run.
  script(program, `PATH='${folder}:/usr/bin:/bin' exec '${join(import.meta.dirname, '..', 'bin', 'secret')}' "$@"`);
  script(op, `echo "$$ $* token=$OP_SERVICE_ACCOUNT_TOKEN connect=$OP_CONNECT_HOST$OP_CONNECT_TOKEN" >> '${calls}'
while [ -e '${locked}' ]; do /bin/sleep 0.05; done
exec /bin/cat '${keyFile}'`);
  script(security, 'echo the-token-of-the-agents');
  writeFileSync(keyFile, `${KEY}\n`);
  const asked: { name: string; key: string | undefined; method: string | undefined; body: string }[] = [];
  const slack = {
    env: { AGENT_PAGES_SLACK_URL: '', AGENT_PAGES_SLACK_SECRET: program },
    /** The scopes of the key, or null for an answer that names none. */
    scopes: [...SCOPES] as string[] | null,
    /** Each request so far. */
    asked,
    fault: null as Fault | null,
    setKey: (key: string | null) => (key === null ? rmSync(keyFile) : writeFileSync(keyFile, key)),
    /** Lets each `op` from now on wait for a finger, until `unlock()`. */
    lock: () => writeFileSync(locked, ''),
    unlock: () => rmSync(locked, { force: true }),
    /** Each time that `op` ran. The file can be there before its line is, so only whole lines count. */
    prompts: () => (existsSync(calls) ? readFileSync(calls, 'utf8').split('\n').slice(0, -1) : []).map((line) => {
      const [, pid, args] = line.match(/^(\d+) (.*)$/)!;
      return { pid: Number(pid), args };
    }),
  };
  const server = createServer(async (req, res) => {
    const body = Buffer.concat(await req.toArray()).toString();
    const name = req.url!.replace('/api/', '');
    asked.push({ name, key: req.headers.authorization, method: req.method, body });
    if (slack.fault) return slack.fault(res);
    if (name !== 'auth.test') return answer({ ok: false, error: 'unknown_method' })(res);
    answer(
      { ok: true, url: 'https://lantern-and-fern.slack.com/', team: 'Lantern and Fern', user: 'robin', team_id: 'T00SHOP', user_id: 'U00ROBIN' },
      slack.scopes ? { 'x-oauth-scopes': slack.scopes.join(',') } : {},
    )(res);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  slack.env.AGENT_PAGES_SLACK_URL = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/`;
  t.after(() => {
    slack.unlock();
    server.closeAllConnections();
    server.close();
    assert.deepEqual(asked.filter(({ name }) => !ALLOWED.includes(name)), [], 'Slack was asked for something that is not allowed');
  });
  return slack;
}
