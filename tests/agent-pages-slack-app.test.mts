import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { METHODS, SlackApp } from '../agent-pages/slack/api.mts';
import { tenantPath } from '../agent-pages/tenant.mts';
import { fakeClaude, shopDay } from './fake-claude.mts';
import { ALLOWED, answer, fakeSlack, hang, KEY, SCOPES } from './fake-slack.mts';
import { cleanUp, questions, startPages, until, workstream } from './page-harness.mts';

const AGENT_PAGES = join(import.meta.dirname, '..', 'agent-pages');
const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const scratch = (t: TestContext) => {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'slack-app-')));
  cleanUp(t, async () => rmSync(folder, { recursive: true, force: true }));
  return folder;
};

/** The app in this process, with a fake Slack and a fake 1Password, and all that it printed. */
async function setUp(t: TestContext) {
  const slack = await fakeSlack(t, scratch(t));
  const env = { ...slack.env, OP_SERVICE_ACCOUNT_TOKEN: 'inherited-token', OP_CONNECT_HOST: 'inherited-host', OP_CONNECT_TOKEN: 'inherited' };
  const before = Object.keys(env).map((name) => [name, process.env[name]] as const);
  Object.assign(process.env, env);
  const printed: string[] = [];
  for (const name of ['log', 'error', 'warn'] as const) t.mock.method(console, name, (...args: unknown[]) => { printed.push(args.map(String).join(' ')); });
  const app = new SlackApp();
  t.after(() => {
    app.stop();
    for (const [name, value] of before) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    assert.doesNotMatch(printed.join('\n'), /FAKE|xox/, 'the key is in the log');
  });
  const kind = () => app.view().kind;
  const checked = async () => {
    app.check();
    await until(() => ['confirming', 'asking'].includes(kind()), false);
    return app.view();
  };
  return { slack, app, kind, checked, printed };
}

test('a key that works says whose it is, and one finger is enough for the run of the server', async (t) => {
  const { slack, app, checked } = await setUp(t);
  assert.deepEqual([app.view().kind, slack.prompts()], ['unchecked', []], 'nothing asks for a finger by itself');
  const view = await checked();
  assert.deepEqual([view.kind, 'user' in view && view.user, 'team' in view && view.team], ['works', 'robin', 'Lantern and Fern']);
  assert.deepEqual(slack.asked, [{ name: 'auth.test', key: `Bearer ${KEY}`, method: 'POST', body: '' }]);
  assert.equal((await checked()).kind, 'works');
  assert.deepEqual([slack.prompts().length, slack.asked.length], [1, 2]);
  assert.doesNotMatch(JSON.stringify(app.view()), /FAKE/);
});

test('a key that works says when it was read, and is read anew after a stop', async (t) => {
  const { slack, app, checked } = await setUp(t);
  const readAt = Date.parse('2026-03-04T10:40:00Z');
  t.mock.timers.enable({ apis: ['Date'], now: readAt });
  const read = async () => {
    const view = await checked();
    return [view.kind, 'readAt' in view && view.readAt, slack.prompts().length];
  };
  assert.deepEqual(await read(), ['works', readAt, 1]);
  slack.setKey('xoxb-FAKE');
  t.mock.timers.setTime(readAt + 60_000);
  assert.deepEqual(await read(), ['works', readAt, 1], 'the key in memory, not the one in 1Password');
  app.stop();
  assert.equal(app.view().kind, 'unchecked');
  assert.equal((await checked()).kind, 'wrongKind');
});

test('the key comes from the vault of the user, without the token that the agents use', async (t) => {
  const { slack, checked } = await setUp(t);
  await checked();
  assert.deepEqual(slack.prompts().map(({ args }) => args), [
    'read --account raimondi.1password.com op://Private/agent-pages/SLACK_USER_TOKEN token= connect=',
  ]);
});

test('two presses at once cause one prompt, and the page says that it waits for the finger', async (t) => {
  const { slack, app, kind } = await setUp(t);
  slack.lock();
  app.check();
  app.check();
  await until(() => slack.prompts().length, 1);
  assert.deepEqual([kind(), app.view().canCheck], ['confirming', false]);
  app.check();
  await sleep(200);
  slack.unlock();
  await until(kind, 'works');
  assert.deepEqual([slack.prompts().length, slack.asked.length], [1, 1]);
});

test('a prompt that nobody answers ends after 2 minutes with its process, and can be asked again', async (t) => {
  const { slack, app, kind, checked } = await setUp(t);
  slack.lock();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  app.check();
  // `until` would wait with the clock that stands still.
  while (!slack.prompts().length) await new Promise(setImmediate);
  t.mock.timers.tick(119_999);
  await new Promise(setImmediate);
  assert.equal(kind(), 'confirming');
  t.mock.timers.tick(1);
  t.mock.timers.reset();
  await until(kind, 'unconfirmed');
  assert.equal(app.view().canCheck, true);
  const [{ pid }] = slack.prompts();
  await until(() => isAlive(pid), false);
  slack.unlock();
  await sleep(200);
  assert.deepEqual([kind(), slack.asked], ['unconfirmed', []], 'a late answer changes nothing');
  assert.equal((await checked()).kind, 'works');
});

test('a refused prompt, a missing field and a missing program say that there is no key', async (t) => {
  const { slack, app, checked } = await setUp(t);
  slack.setKey(null);
  const view = await checked();
  assert.deepEqual([view.kind, 'keyAt' in view && view.keyAt, app.view().canCheck], ['unreadable', 'agent-pages/SLACK_USER_TOKEN', true]);
  process.env.AGENT_PAGES_SLACK_SECRET = '/nowhere/secret';
  assert.equal((await checked()).kind, 'unreadable');
  assert.deepEqual(slack.asked, []);
});

for (const [key, kind] of [
  ['xoxe.xoxp-1-FAKE', 'expires'], ['xoxe-1-FAKE', 'expires'], ['xoxb-FAKE', 'wrongKind'], ['xapp-FAKE', 'wrongKind'], ['FAKE', 'wrongKind'],
  ['xoxp-FAKE\nsecond: FAKE', 'wrongKind'], ['', 'unreadable'],
] as const) {
  test(`a key like ${JSON.stringify(key)} never reaches Slack (${kind})`, async (t) => {
    const { slack, checked } = await setUp(t);
    slack.setKey(key);
    assert.equal((await checked()).kind, kind);
    assert.deepEqual(slack.asked, []);
    slack.setKey(KEY);
    assert.equal((await checked()).kind, 'works', 'the next press reads the field again');
  });
}

test('the scopes that are missing are named', async (t) => {
  const { slack, app, checked } = await setUp(t);
  slack.scopes = ['identify', 'chat:write'];
  const all = await checked();
  assert.deepEqual([all.kind, 'missing' in all && all.missing], ['scopes', SCOPES]);
  slack.scopes = SCOPES.filter((name) => !['im:history', 'usergroups:read'].includes(name));
  const two = await checked();
  assert.deepEqual('missing' in two && two.missing, ['im:history', 'usergroups:read']);
  slack.scopes = [...SCOPES];
  assert.equal((await checked()).kind, 'works');
  assert.equal(app.view().canCheck, true);
});

for (const [error, kind] of [
  ['invalid_auth', 'refused'], ['token_revoked', 'refused'], ['account_inactive', 'refused'], ['token_expired', 'expires'],
  ['not_authed', 'refused'], ['access_denied', 'denied'], ['team_access_not_granted', 'denied'], ['no_permission', 'denied'], ['ekm_access_denied', 'denied'],
  ['two_factor_setup_required', 'twoFactor'], ['org_login_required', 'moving'], ['team_added_to_org', 'moving'],
  ['not_allowed_token_type', 'wrongKind'], ['invalid_arguments', 'unknown'], ['internal_error', 'down'], ['service_unavailable', 'down'],
] as const) {
  test(`${error} of Slack shows as ${kind}, and a key that Slack does not take is read again`, async (t) => {
    const { slack, checked, printed } = await setUp(t);
    slack.fault = answer({ ok: false, error, detail: KEY });
    assert.equal((await checked()).kind, kind);
    assert.deepEqual(printed, [`slack app: ${kind}, status 200`]);
    slack.fault = null;
    assert.equal((await checked()).kind, 'works');
    assert.equal(slack.prompts().length, kind === 'down' ? 1 : 2);
  });
}

test('an error that nobody knows shows its name only when it is a plain one', async (t) => {
  const { slack, checked } = await setUp(t);
  for (const [error, shown] of [['some_new_error', 'some_new_error'], [`no ${KEY}`, null], ['<b>no</b>', null], ['', null], ['a'.repeat(81), null], ['toString', null]] as const) {
    slack.fault = answer({ ok: false, error });
    const view = await checked();
    assert.deepEqual([view.kind, 'error' in view && view.error], ['unknown', shown]);
  }
});

test('a refusal by name counts with any status, and a yes only with a good one', async (t) => {
  const { slack, checked } = await setUp(t);
  const yes = { ok: true, user: 'robin', team: 'Shop' };
  slack.fault = answer(yes, { 'x-oauth-scopes': SCOPES.join(',') }, 500);
  assert.equal((await checked()).kind, 'silent');
  slack.fault = answer(yes, { 'x-oauth-scopes': 'identify' }, 500);
  assert.equal((await checked()).kind, 'silent');
  slack.fault = answer({ ok: false, error: 'invalid_auth' }, {}, 401);
  assert.equal((await checked()).kind, 'refused');
});

test('an answer that is not known is never taken for a key that works', async (t) => {
  const { slack, checked } = await setUp(t);
  for (const fault of [answer('<html>', {}, 502), answer({ ok: true }), answer({ ok: 'true', user: 'robin', team: 'Shop' }), answer([])]) {
    slack.fault = fault;
    assert.equal((await checked()).kind, 'silent');
  }
  slack.fault = null;
  slack.scopes = null;
  assert.equal((await checked()).kind, 'silent', 'no word about the scopes');
  assert.equal(slack.prompts().length, 1);
});

test('a pause that Slack asks for is kept', async (t) => {
  const { slack, app, checked } = await setUp(t);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  slack.fault = answer({ ok: false, error: 'ratelimited' }, { 'retry-after': '30' }, 429);
  const view = await checked();
  assert.deepEqual([view.kind, 'until' in view && view.until, view.canCheck, view.askAgainIn], ['paused', Date.now() + 30_000, false, 30_000]);
  app.check();
  assert.equal(app.view().kind, 'paused');
  app.stop();
  assert.equal(app.view().canCheck, false, 'also when Slack was off meanwhile');
  t.mock.timers.setTime(Date.now() + 30_000);
  slack.fault = null;
  assert.equal((await checked()).kind, 'works');
  assert.deepEqual([slack.asked.length, slack.prompts().length], [2, 2]);
});

test('turned off while it waits, the prompt ends and nothing comes of it', async (t) => {
  const { slack, app, kind } = await setUp(t);
  slack.lock();
  app.check();
  await until(() => slack.prompts().length, 1);
  app.stop();
  const [{ pid }] = slack.prompts();
  await until(() => isAlive(pid), false);
  assert.equal(kind(), 'unchecked');
  slack.unlock();
  slack.fault = hang;
  app.check();
  await until(() => slack.asked.length, 1);
  app.stop();
  await sleep(100);
  assert.equal(kind(), 'unchecked');
});

test('a method that is not on the list throws before anything is sent, with a key in memory', async (t) => {
  const { slack, app, checked } = await setUp(t);
  await checked();
  for (const name of ['chat.postMessage', 'reactions.add', 'conversations.mark', 'auth.revoke', 'auth.test/../chat.postMessage', 'auth.test?x=1', 'toString']) {
    await assert.rejects(app.call(name as 'auth.test'), /not on the list/, name);
  }
  assert.deepEqual(slack.asked.map(({ name }) => name), ['auth.test']);
});

test('a redirect to another host is not followed, and that host never sees the key', async (t) => {
  const { slack, checked } = await setUp(t);
  const heard: unknown[] = [];
  const other = createServer((req, res) => { heard.push(req.headers); answer({ ok: true, user: 'robin', team: 'Shop' }, { 'x-oauth-scopes': SCOPES.join(',') })(res); });
  await new Promise<void>((resolve) => other.listen(0, '127.0.0.1', resolve));
  t.after(() => { other.closeAllConnections(); other.close(); });
  const { port } = other.address() as { port: number };
  for (const code of [302, 307, 308]) {
    slack.fault = answer('', { location: `http://localhost:${port}/api/auth.test` }, code);
    assert.equal((await checked()).kind, 'silent');
  }
  assert.deepEqual(heard, []);
});

test('only one file knows the address of Slack and the name of the key', () => {
  const files = readdirSync(AGENT_PAGES, { recursive: true, encoding: 'utf8' }).filter((name) => /\.(mts|mjs|js|html|sh|css)$/.test(name));
  const holders = (pattern: RegExp) => files.filter((name) => pattern.test(readFileSync(join(AGENT_PAGES, name), 'utf8')));
  assert.deepEqual(holders(/slack\.com\/api|SLACK_USER_TOKEN/), ['slack/api.mts']);
  assert.deepEqual(holders(/op:\/\//), [], 'only bin/secret names the password manager');
});

test('with the address of a test the real key is never fetched, and without one bin/secret gets its name', async (t) => {
  const { slack } = await setUp(t);
  const copy = scratch(t);
  const calls = join(copy, 'calls');
  cpSync(AGENT_PAGES, join(copy, 'agent-pages'), { recursive: true });
  symlinkSync(join(AGENT_PAGES, '..', 'node_modules'), join(copy, 'node_modules'));
  mkdirSync(join(copy, 'bin'));
  // It fails, so that nothing goes to the real Slack.
  writeFileSync(join(copy, 'bin', 'secret'), `#!/bin/sh\nprintf '%s\\n' "$*" "$PATH" "$OP_CACHE" >> '${calls}'\nexit 1\n`, { mode: 0o755 });
  const { SlackApp: Copied } = await import(pathToFileURL(join(copy, 'agent-pages', 'slack', 'api.mts')).href) as { SlackApp: typeof SlackApp };
  delete process.env.AGENT_PAGES_SLACK_SECRET;
  const app = new Copied();
  app.check();
  await until(() => app.view().kind, 'unreadable');
  assert.deepEqual([existsSync(calls), slack.asked], [false, []]);
  delete process.env.AGENT_PAGES_SLACK_URL;
  app.check();
  await until(() => app.view().kind, 'unreadable');
  const [args, path, cache] = readFileSync(calls, 'utf8').trim().split('\n');
  assert.deepEqual([args, cache], ['--touch-id agent-pages/SLACK_USER_TOKEN', 'false']);
  assert.ok(path.split(':').includes('/opt/homebrew/bin'));
});

async function setUpServer(t: TestContext) {
  const folder = scratch(t);
  const slack = await fakeSlack(t, folder);
  const claude = fakeClaude(folder, shopDay());
  const pages = await startPages(t, { ...slack.env, AGENT_PAGES_CLAUDE: claude.program });
  const url = await pages.brief('desk', workstream('a'));
  await pages.briefIn('/projects/atlas', 'atlas-desk', workstream('b'));
  const root = url.replace(/t\/[^/]+\/ea\/.*/, '');
  const { origin } = new URL(root);
  const [shop, atlas] = ['/projects/shop', '/projects/atlas'].map((tenant) => root + tenantPath(tenant));
  const send = async (url: string, body?: object, headers: Record<string, string> = { origin }) => {
    const res = await fetch(url, body && { method: 'POST', headers, body: JSON.stringify(body) });
    const isJson = res.headers.get('content-type')?.includes('json');
    return { status: res.status, body: isJson ? await res.json() : await res.text() };
  };
  const turn = (base: string, on: boolean) => send(`${base}slack/api/on`, { on });
  const app = (base = shop) => send(`${base}slack/api/app`);
  const press = (base = shop, headers?: Record<string, string>) => send(`${base}slack/api/app/check`, {}, headers);
  return { folder, slack, claude, pages, root, shop, atlas, send, turn, app, press };
}

test('only the press of the button in a tenant that has Slack on asks for the finger', async (t) => {
  const { slack, shop, atlas, root, send, turn, app, press } = await setUpServer(t);
  assert.deepEqual([(await press()).status, (await app()).status], [409, 409], 'off');
  assert.equal((await send(`${shop}slack/api/on`)).body.links.app, undefined);
  await turn(shop, true);
  assert.equal((await send(`${shop}slack/api/on`)).body.links.app.href, `${new URL(shop).pathname}slack/api/app`);
  for (const path of ['settings', 'slack/', 'slack/api/view', 'slack/api/on', 'slack/api/app', 'slack/api/app', '']) await send(shop + path);
  const { body } = await app();
  assert.deepEqual([body.kind, body.links], ['unchecked', { check: { href: `${new URL(shop).pathname}slack/api/app/check`, method: 'POST' } }]);
  assert.equal((await press(shop, {})).status, 403, 'not from another site');
  assert.equal((await press(atlas)).status, 409, 'off in this tenant');
  assert.equal((await press(root)).status, 404);
  await sleep(200);
  assert.deepEqual([slack.prompts(), slack.asked], [[], []]);
});

test('while the finger is awaited the server answers at once, each tenant sees it, and off everywhere ends it', async (t) => {
  const { slack, shop, atlas, send, turn, app, press } = await setUpServer(t);
  slack.lock();
  await turn(shop, true);
  await turn(atlas, true);
  const start = performance.now();
  const { body } = await press();
  assert.deepEqual([body.kind, body.links, body.askAgainIn > 0], ['confirming', {}, true]);
  await press(atlas);
  await until(() => slack.prompts().length, 1);
  assert.equal((await app(atlas)).body.kind, 'confirming');
  assert.equal((await send(`${shop}settings`)).status, 200);
  assert.ok(performance.now() - start < 5_000);
  await turn(shop, false);
  assert.equal((await app(atlas)).body.kind, 'confirming', 'the other tenant still has it on');
  await turn(atlas, false);
  const [{ pid }] = slack.prompts();
  await until(() => isAlive(pid), false);
  await turn(shop, true);
  assert.equal((await app()).body.kind, 'unchecked');
  assert.equal(slack.prompts().length, 1);
});

test('a key that works stays while one tenant has Slack on, and is forgotten once it is off in all of them', async (t) => {
  const { slack, shop, atlas, turn, app, press } = await setUpServer(t);
  await turn(shop, true);
  await turn(atlas, true);
  await press();
  await until(async () => (await app()).body.kind, 'works');
  await turn(shop, false);
  assert.equal((await app(atlas)).body.kind, 'works');
  await turn(atlas, false);
  await turn(shop, true);
  assert.equal((await app()).body.kind, 'unchecked');
  await press();
  await until(async () => (await app()).body.kind, 'works');
  assert.equal(slack.prompts().length, 2);
});

test('the key is in no file, no route and nothing that Claude gets, also after a failed call', async (t) => {
  const { folder, slack, claude, pages, root, shop, send, turn, app, press } = await setUpServer(t);
  await turn(shop, true);
  slack.fault = answer({ ok: false, error: 'internal_error' });
  await press();
  await until(async () => (await app()).body.kind, 'down');
  slack.fault = null;
  await press();
  await until(async () => (await app()).body.kind, 'works');
  await send(`${shop}slack/api/check`, {});
  await until(async () => (await send(`${shop}slack/api/view`)).body.isLooking, false);
  assert.equal(claude.starts().length, 1);
  assert.deepEqual(slack.asked.map(({ key }) => key), [`Bearer ${KEY}`, `Bearer ${KEY}`]);
  const filesIn = (folder: string) => readdirSync(folder, { recursive: true, encoding: 'utf8' }).map((name) => join(folder, name))
    .filter((path) => statSync(path, { throwIfNoEntry: false })?.isFile());
  const holding = [folder, join(pages.folder('home'), '..')].flatMap(filesIn).filter((path) => readFileSync(path, 'utf8').includes('xoxp-FAKE'));
  assert.deepEqual(holding, [join(folder, 'slack-key')], 'only the fake 1Password holds it');
  for (const base of [root, shop]) {
    for (const path of ['settings', 'api/tenants', 'api/pages', 'api/attention', 'slack/api/app', 'slack/api/view', 'slack/api/on']) {
      assert.doesNotMatch(JSON.stringify((await send(base + path)).body), /xoxp-FAKE/, path);
    }
  }
});

const CRASH = 'data:text/javascript,process.on("SIGUSR2",()=>{throw new Error("crash")})';

for (const how of ['asked to stop', 'ended by a signal', 'ended by an uncaught exception'] as const) {
  test(`a server that is ${how} while it waits for the finger leaves no process`, async (t) => {
    const folder = scratch(t);
    const slack = await fakeSlack(t, folder);
    slack.lock();
    const home = scratch(t);
    // Not with `startPages`, which ends whatever the server leaves.
    const server = spawn(process.execPath, [join(AGENT_PAGES, 'serve.mts')], {
      env: { ...process.env, ...slack.env, AGENT_PAGES_HOME: home, AGENT_PAGES_PORT: '0', AGENT_PAGES_HOST: '127.0.0.1', PATH: '/usr/bin:/bin', NODE_OPTIONS: `--import=${CRASH.replaceAll('"', "'").replaceAll(' ', '%20')}` }, stdio: 'ignore',
    });
    const ended = new Promise((resolve) => server.once('exit', resolve));
    t.after(() => server.kill('SIGKILL'));
    await until(() => existsSync(join(home, 'server.json')), true);
    const { port, token } = JSON.parse(readFileSync(join(home, 'server.json'), 'utf8'));
    const origin = `http://127.0.0.1:${port}`;
    const post = (path: string, body?: object) => fetch(`${origin}/${token}/${path}`, { method: 'POST', headers: { origin }, body: JSON.stringify(body) });
    await post('api/push', { dir: join(home, 'grill'), topic: 'grill', tenant: '/projects/shop', round: { title: 'grill', ...questions('a') } });
    await post(`${tenantPath('/projects/shop')}slack/api/on`, { on: true });
    await post(`${tenantPath('/projects/shop')}slack/api/app/check`);
    await until(() => slack.prompts().length, 1);
    const [{ pid }] = slack.prompts();
    assert.ok(isAlive(pid));
    if (how === 'asked to stop') await post('api/stop');
    else server.kill(how === 'ended by a signal' ? 'SIGTERM' : 'SIGUSR2');
    await ended;
    await until(() => isAlive(pid), false);
  });
}

test('the list of what Slack may be asked holds reading alone', () => {
  assert.deepEqual([...METHODS], ALLOWED);
});
