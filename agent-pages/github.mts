import { execFileSync } from 'node:child_process';
import { statSync } from 'node:fs';
import { join } from 'node:path';
import type { Links } from './server.mts';

const GITHUB_REMOTE =
  /^(?:(?:https?|ssh):\/\/(?:[^/]*@)?github\.com(?::\d+)?\/|(?:[^/@]+@)?github\.com:\/?)([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i;

/** The links to the GitHub repository a remote names. They hold only its owner and name, never the credentials of the remote. */
export function githubLinks(remote: string): Links | undefined {
  const [, owner, repo] = GITHUB_REMOTE.exec(remote) ?? [];
  if (!owner || !repo) return undefined;
  const href = `https://github.com/${owner}/${repo}`;
  return {
    repository: { href, method: 'GET' },
    pulls: { href: `${href}/pulls`, method: 'GET' },
  };
}

function originOf(tenant: string): string {
  try {
    return execFileSync('git', ['-C', tenant, 'remote', 'get-url', 'origin'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return '';
  }
}

function changedAt(file: string): number | undefined {
  try {
    return statSync(file).mtimeMs;
  } catch {
    return undefined;
  }
}

/** When the git config of a tenant last changed, or undefined for a folder that is gone, unreadable or no repository. */
const configChangedAt = (tenant: string) =>
  changedAt(join(tenant, '.git/config')) ?? changedAt(join(tenant, 'config'));

const found = new Map<string, { at: number; links: Links | undefined }>();

/** The GitHub links of a tenant's `origin`. Every open tab asks after each event, so git runs only when the config has changed. */
export function repositoryLinks(tenant: string): Links | undefined {
  const at = configChangedAt(tenant);
  if (at === undefined) return undefined;
  const known = found.get(tenant);
  if (known?.at === at) return known.links;
  const links = githubLinks(originOf(tenant));
  found.set(tenant, { at, links });
  return links;
}
