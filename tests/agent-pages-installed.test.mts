import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { guardScratch, until } from './page-harness.mts';

const repository = join(import.meta.dirname, '..');
const PARSER = 'invented-parser';
const LINTER = 'invented-linter';

/** Packed after everything else, so only a complete package has it. */
const LAST_FILE = 'last.js';

type Versions = Record<string, string>;

/** Checkouts of the pages that need invented packages, a registry of this machine that has them, and one page server. */
async function setUp(t: TestContext) {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'agent-pages-installed-')));
  const guarded = guardScratch(scratch);
  const bin = join(scratch, 'bin');
  mkdirSync(bin);
  symlinkSync('/usr/bin/true', join(bin, 'open'));
  symlinkSync('/usr/bin/false', join(bin, 'hc'));
  // The packages that the pages import come from this folder above the checkouts, so the checks see only the invented ones.
  symlinkSync(join(repository, 'node_modules'), join(scratch, 'node_modules'));

  const asked: string[] = [];
  let answer: 'packages' | 'slowly' | 'halves' | 'errors' | 'nothing' = 'packages';
  const registry = createServer((req, res) => {
    asked.push(req.url!);
    const file = join(scratch, 'registry', req.url!);
    if (answer === 'nothing') return;
    if (answer === 'errors' || !existsSync(file)) return res.writeHead(404).end();
    const packed = readFileSync(file);
    if (answer === 'halves') res.write(packed.subarray(0, packed.length / 2));
    else setTimeout(() => res.end(packed), answer === 'slowly' ? 1_000 : 0);
  });
  registry.listen(0, '127.0.0.1');
  await once(registry, 'listening');
  const address = `http://127.0.0.1:${(registry.address() as AddressInfo).port}`;

  const env = {
    HOME: scratch,
    PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`,
    AGENT_PAGES_HOME: join(scratch, 'home'),
    AGENT_PAGES_HOST: '127.0.0.1',
    AGENT_PAGES_PORT: '0',
    npm_config_cache: join(scratch, 'cache'),
    npm_config_registry: address,
    npm_config_fetch_retries: '0',
  };
  const run = (command: string, args: string[], extra = {}) => new Promise<{ code: number; output: string }>((resolve) => {
    execFile(command, args, { cwd: scratch, env: { ...env, ...extra } }, (err, stdout, stderr) =>
      resolve({ code: err ? Number(err.code) : 0, output: stdout + stderr }));
  });

  const pack = (name: string, version: string) => {
    const file = `${name}-${version}.tgz`;
    const packed = join(scratch, 'registry', file);
    if (!existsSync(packed)) {
      const source = join(scratch, 'packed', file, 'package');
      mkdirSync(source, { recursive: true });
      mkdirSync(dirname(packed), { recursive: true });
      const install = `echo ran > '${join(scratch, 'install-script-ran')}'`;
      writeFileSync(join(source, 'package.json'), JSON.stringify({ name, version, main: 'index.js', scripts: { install } }));
      writeFileSync(join(source, 'index.js'), 'module.exports = {};\n');
      writeFileSync(join(source, 'filler'), randomBytes(500_000));
      writeFileSync(join(source, LAST_FILE), '');
      const files = ['package.json', 'index.js', 'filler', LAST_FILE].map((name) => `package/${name}`);
      execFileSync('tar', ['czf', packed, '-C', dirname(source), ...files], { env: { ...process.env, COPYFILE_DISABLE: '1' } });
    }
    const integrity = `sha512-${createHash('sha512').update(readFileSync(packed)).digest('base64')}`;
    return { version, resolved: `${address}/${file}`, integrity, hasInstallScript: true };
  };
  const lock = (root: string, dependencies: Versions, devDependencies: Versions = {}) => {
    const manifest = { name: 'invented-checkout', private: true, dependencies, devDependencies };
    const entries = (versions: Versions, extra = {}) => Object.entries(versions)
      .map(([name, version]) => [`node_modules/${name}`, { ...pack(name, version), ...extra }]);
    writeFileSync(join(root, 'package.json'), JSON.stringify(manifest));
    writeFileSync(join(root, 'package-lock.json'), JSON.stringify({
      name: manifest.name, lockfileVersion: 3, requires: true,
      packages: { '': manifest, ...Object.fromEntries([...entries(dependencies), ...entries(devDependencies, { dev: true })]) },
    }));
  };
  const checkout = (name: string, dependencies: Versions, devDependencies?: Versions) => {
    const root = join(scratch, name);
    cpSync(join(repository, 'agent-pages'), join(root, 'agent-pages'), { recursive: true });
    cpSync(join(repository, '.npmrc'), join(root, '.npmrc'));
    lock(root, dependencies, devDependencies);
    return root;
  };

  const brief = join(scratch, 'brief.json');
  writeFileSync(brief, JSON.stringify({ title: 'Brief', asOf: '2026-01-01T00:00:00Z', summary: 'Update', workstreams: [
    { id: 'api', name: 'API', headline: 'Decide', status: 'on-track' },
  ] }));
  const cli = (root: string, ...args: string[]) => run(join(root, 'agent-pages/run-cli.sh'), ['ea/cli.mts', ...args]);
  const serverUrl = () => {
    const { port, token } = JSON.parse(readFileSync(join(scratch, 'home/server.json'), 'utf8'));
    return `http://127.0.0.1:${port}/${token}/`;
  };
  const serverPid = async () => (await (await fetch(`${serverUrl()}api/ping`)).json()).pid as number;
  t.after(async () => {
    registry.closeAllConnections();
    registry.close();
    try {
      if (!existsSync(join(scratch, 'home/server.json'))) return;
      const pid = await serverPid();
      await fetch(`${serverUrl()}api/stop`, { method: 'POST', body: JSON.stringify({ pid }) });
    } finally {
      await guarded.stop();
    }
  });
  return {
    scratch, bin, env, asked, run, lock, checkout, cli, serverPid,
    answerWith: (next: typeof answer) => { answer = next; },
    install: (root: string, extra = {}) => run('bash', [join(root, 'agent-pages/install.sh')], extra),
    pushArgs: (desk: string) => ['brief', join(scratch, desk), brief],
    push: (root: string, desk: string) => cli(root, 'brief', join(scratch, desk), brief),
    pageStatus: async () => (await fetch(`${serverUrl()}t/shop/`)).status,
  };
}

const installedVersion = (root: string, name = PARSER) =>
  JSON.parse(readFileSync(join(root, 'node_modules', name, 'package.json'), 'utf8')).version;

const isComplete = (root: string) => existsSync(join(root, 'node_modules', PARSER, LAST_FILE));

const INSTALLED_CHECKOUT = ['.npmrc', 'agent-pages', 'node_modules', 'package-lock.json', 'package.json'];

/** Makes only the server need the package, so without a check the command would stop the old server first. */
function importInServer(root: string) {
  const file = join(root, 'agent-pages/serve.mts');
  writeFileSync(file, `import '${PARSER}';\n${readFileSync(file, 'utf8')}`);
}

test('a push without its packages sends nothing and leaves the server running, and the command it prints repairs that', async (t) => {
  const { scratch, checkout, push, run, serverPid, pageStatus } = await setUp(t);
  const first = await push(checkout('old', {}, { [LINTER]: '1.0.0' }), 'first');
  assert.equal(first.code, 0, first.output);
  const old = await serverPid();

  const root = checkout("new user's", { [PARSER]: '1.0.0' });
  importInServer(root);
  const refused = await push(root, 'second');
  assert.equal(refused.code, 78, refused.output);
  assert.match(refused.output, /invented-parser/);
  assert.match(refused.output, /Nothing was sent/);
  assert.doesNotMatch(refused.output, /\n\s+at /);
  assert.equal(existsSync(join(scratch, 'second')), false);
  assert.equal(await serverPid(), old);
  assert.equal(await pageStatus(), 200);

  const commands = refused.output.split('\n').filter((line) => line.startsWith('  '));
  assert.equal(commands.length, 1, refused.output);
  const repair = await run('bash', ['-c', commands[0]]);
  assert.equal(repair.code, 0, repair.output);
  const second = await push(root, 'second');
  assert.equal(second.code, 0, second.output);
  assert.notEqual(await serverPid(), old);

  rmSync(join(root, 'node_modules'), { recursive: true });
  assert.equal(await pageStatus(), 200);
});

test('a command that started before its packages went missing does not stop the server', async (t) => {
  const { checkout, push, pushArgs, run, serverPid } = await setUp(t);
  await push(checkout('old', {}), 'first');
  const old = await serverPid();
  const root = checkout('new', { [PARSER]: '1.0.0' });
  importInServer(root);
  const refused = await run(process.execPath, [join(root, 'agent-pages/ea/cli.mts'), ...pushArgs('second')]);
  assert.equal(refused.code, 1, refused.output);
  assert.match(refused.output, /invented-parser/);
  assert.equal(await serverPid(), old);
});

test('a server whose code does not load does not replace the running one, and the command says why', async (t) => {
  const { checkout, push, serverPid } = await setUp(t);
  await push(checkout('old', {}), 'first');
  const old = await serverPid();
  const root = checkout('new', {});
  const file = join(root, 'agent-pages/serve.mts');
  writeFileSync(file, `import './invented-part.mts';\n${readFileSync(file, 'utf8')}`);
  const refused = await push(root, 'second');
  assert.equal(refused.code, 1, refused.output);
  assert.match(refused.output, /Cannot find module .*invented-part\.mts/);
  assert.match(refused.output, /the running server goes on/);
  assert.doesNotMatch(refused.output, /\n\s+at /);
  assert.equal(await serverPid(), old);
});

test('each half-finished or old install is refused, and the installer repairs it', async (t) => {
  const { scratch, checkout, cli, install, lock, env, asked, answerWith } = await setUp(t);
  const modules = (root: string) => join(root, 'node_modules');
  const killInstall = async (root: string, when: () => boolean) => {
    const installer = spawn('bash', [join(root, 'agent-pages/install.sh')], { detached: true, env, stdio: 'ignore' });
    await until(when, true);
    process.kill(-installer.pid!, 'SIGKILL');
    await once(installer, 'exit');
    answerWith('packages');
  };
  const states: Record<string, (root: string) => void | Promise<void>> = {
    'the lockfile moved on': (root) => lock(root, { [PARSER]: '2.0.0' }),
    'the list of npm is gone': (root) => rmSync(join(modules(root), '.package-lock.json')),
    'the folder of the package is gone': (root) => rmSync(join(modules(root), PARSER), { recursive: true }),
    'the list of npm is newer than the files': (root) => {
      const kept = join(scratch, 'kept');
      cpSync(join(modules(root), PARSER), kept, { recursive: true, preserveTimestamps: true });
      lock(root, { [PARSER]: '2.0.0' });
      cpSync(join(root, 'package-lock.json'), join(modules(root), '.package-lock.json'));
      rmSync(join(modules(root), PARSER), { recursive: true });
      renameSync(kept, join(modules(root), PARSER));
    },
    'the list of npm names other bytes': (root) => {
      const list = join(modules(root), '.package-lock.json');
      writeFileSync(list, readFileSync(list, 'utf8').replace('sha512-', 'sha512-other'));
    },
    'the install was killed before the package came': async (root) => {
      lock(root, { [PARSER]: '3.0.0' });
      answerWith('nothing');
      const before = asked.length;
      await killInstall(root, () => asked.length > before);
    },
    'the install was killed while it unpacked': async (root) => {
      lock(root, { [PARSER]: '4.0.0' });
      answerWith('halves');
      const unpacked = () => readdirSync(root, { recursive: true, encoding: 'utf8' })
        .some((path) => path.endsWith(join(PARSER, 'filler')) && !existsSync(join(root, dirname(path), LAST_FILE)));
      await killInstall(root, unpacked);
    },
  };
  for (const [state, damage] of Object.entries(states)) {
    const root = checkout(state.replaceAll(' ', '-'), { [PARSER]: '1.0.0' });
    assert.equal((await install(root)).code, 0, state);
    assert.equal((await cli(root, '--help')).code, 0, state);
    await damage(root);
    const refused = await cli(root, '--help');
    assert.equal(refused.code, 78, `${state}: ${refused.output}`);
    assert.match(refused.output, /invented-parser/, state);
    const repair = await install(root);
    assert.equal(repair.code, 0, `${state}: ${repair.output}`);
    assert.equal((await cli(root, '--help')).code, 0, state);
    assert.ok(isComplete(root), state);
    assert.deepEqual(readdirSync(root).sort(), INSTALLED_CHECKOUT, state);
  }
});

test('of two installs at once, the second waits for the first and then has nothing to do', async (t) => {
  const { scratch, checkout, install, asked, answerWith } = await setUp(t);
  const root = checkout('new', { [PARSER]: '1.0.0' });
  answerWith('slowly');
  const installs = await Promise.all(['one', 'two'].map((cache) => install(root, { npm_config_cache: join(scratch, cache) })));
  assert.deepEqual(installs.map(({ code }) => code), [0, 0], installs.map(({ output }) => output).join());
  assert.equal(installs.filter(({ output }) => output.includes('Waiting for another install')).length, 1);
  assert.ok(isComplete(root));
  assert.equal(asked.filter((url) => url.endsWith('.tgz')).length, 1);
});

test('a worktree inside an installed checkout does not use the packages of that checkout', async (t) => {
  const { checkout, cli, install } = await setUp(t);
  assert.equal((await install(checkout('main', { [PARSER]: '1.0.0' }))).code, 0);
  const refused = await cli(checkout('main/worktrees/inner', { [PARSER]: '1.0.0' }), '--help');
  assert.equal(refused.code, 78, refused.output);
  assert.match(refused.output, /invented-parser/);
});

test('a failed install keeps the old packages and the lockfile, and the commands stay refused', async (t) => {
  const { checkout, cli, install, lock, answerWith } = await setUp(t);
  const root = checkout('new', { [PARSER]: '1.0.0' });
  assert.equal((await install(root)).code, 0);
  lock(root, { [PARSER]: '2.0.0' });
  const lockfile = readFileSync(join(root, 'package-lock.json'), 'utf8');
  answerWith('errors');
  assert.notEqual((await install(root)).code, 0);
  assert.deepEqual(readdirSync(root).sort(), INSTALLED_CHECKOUT);
  assert.equal(installedVersion(root), '1.0.0');
  assert.equal(readFileSync(join(root, 'package-lock.json'), 'utf8'), lockfile);
  assert.equal((await cli(root, '--help')).code, 78);
});

test('the installer takes only what the pages need to run, and runs no script of a package', async (t) => {
  const { scratch, checkout, install } = await setUp(t);
  const root = checkout('new', { [PARSER]: '1.0.0' }, { [LINTER]: '1.0.0' });
  const { code, output } = await install(root);
  assert.equal(code, 0, output);
  assert.equal(installedVersion(root), '1.0.0');
  assert.equal(existsSync(join(root, 'node_modules', LINTER)), false);
  assert.equal(existsSync(join(scratch, 'install-script-ran')), false);
});

test('the installer does not start npm while the pages need no package, or have them all', async (t) => {
  const { scratch, checkout, install } = await setUp(t);
  const complete = checkout('complete', { [PARSER]: '1.0.0' });
  assert.equal((await install(complete)).code, 0);
  const missing = checkout('missing', { [PARSER]: '1.0.0' });
  const optional = checkout('optional', {}, { [LINTER]: '1.0.0' });
  const lockfile = join(optional, 'package-lock.json');
  writeFileSync(lockfile, readFileSync(lockfile, 'utf8').replace('"dev":true', '"optional":true'));

  const [global, old, pinned] = ['global', 'old', 'pinned'].map((name) => join(scratch, name));
  const script = (folder: string, name: string, body: string) => {
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  };
  script(global, 'node', `exec '${process.execPath}' "$@"`);
  script(global, 'npm', 'echo "npm started"; mkdir node_modules');
  script(old, 'node', 'echo "node is too old" >&2; exit 1');
  script(old, 'npm', 'echo "npm started"');
  script(pinned, 'mise', `shift 6; PATH='${global}':$PATH exec "$@"`);
  const installWith = (folder: string, root: string) => install(root, { PATH: `${folder}:/usr/bin:/bin` });

  const empty = await installWith(pinned, missing);
  assert.match(empty.output, /npm started/);
  assert.match(empty.output, /invented-parser/);
  assert.equal(empty.code, 78);
  assert.deepEqual(await installWith(old, missing), { code: 1, output: 'node is too old\n' });
  for (const root of [complete, checkout('none', {}, { [LINTER]: '1.0.0' }), optional]) {
    assert.deepEqual(await installWith(global, root), { code: 0, output: '' });
  }
});

test('a push replaces a server that runs with other packages, but not for another development tool', async (t) => {
  const { checkout, install, push, serverPid } = await setUp(t);
  const roots = [
    checkout('one', { [PARSER]: '1.0.0' }, { [LINTER]: '1.0.0' }),
    checkout('other-tool', { [PARSER]: '1.0.0' }, { [LINTER]: '2.0.0' }),
    checkout('other-package', { [PARSER]: '2.0.0' }, { [LINTER]: '2.0.0' }),
  ];
  const pids: number[] = [];
  for (const root of roots) {
    assert.equal((await install(root)).code, 0);
    const { code, output } = await push(root, 'desk');
    assert.equal(code, 0, output);
    pids.push(await serverPid());
  }
  assert.equal(pids[1], pids[0]);
  assert.notEqual(pids[2], pids[0]);
});
