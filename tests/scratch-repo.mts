import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', [
    '-c', 'user.name=test', '-c', 'user.email=test@example.com',
    '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null',
    ...args,
  ], { cwd, stdio: 'ignore' });

/** Makes a git repository with one commit, so it can have worktrees. */
export function makeRepo(path: string): string {
  mkdirSync(path, { recursive: true });
  git(path, 'init', '--quiet');
  git(path, 'commit', '--quiet', '--allow-empty', '-m', 'first');
  return path;
}

export function setOrigin(repo: string, url: string): void {
  git(repo, 'config', 'remote.origin.url', url);
}

export function addWorktree(repo: string, path: string): string {
  git(repo, 'worktree', 'add', '--quiet', '-b', 'side', path);
  return path;
}
