import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { HttpError } from './http.mts';

/**
 * The tenant an agent in `cwd` works for: the main checkout of its repository,
 * which every worktree of it shares. Outside a repository, `cwd` itself.
 */
export function tenantOf(cwd: string): string {
  let gitDir: string;
  try {
    gitDir = execFileSync(
      'git',
      ['rev-parse', '--path-format=absolute', '--git-common-dir'],
      { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
    ).trim();
  } catch {
    return cwd;
  }
  return basename(gitDir) === '.git' ? dirname(gitDir) : gitDir;
}

export const tenantName = (tenant: string) => basename(tenant);

/** Refuses a push to the desk or session in `dir` from a tenant that does not own it, unless the owner's folder is gone. */
export function requireOwner(
  kind: 'desk' | 'session',
  dir: string | null,
  owner: string | undefined,
  pushed: string | undefined,
): void {
  if (!owner || !pushed || owner === pushed || !existsSync(owner)) return;
  throw new HttpError(
    409,
    `${kind} ${dir} belongs to tenant "${tenantName(owner)}" (${owner}), not "${tenantName(pushed)}" (${pushed}); pass --repo ${owner} or push to a ${kind} for ${tenantName(pushed)}`,
  );
}

/** A tenant in a URL: its name, and a hash that keeps two folders of one name apart. */
export function tenantKey(tenant: string): string {
  const hash = createHash('sha256').update(tenant).digest('hex').slice(0, 6);
  return `${tenantName(tenant).replace(/[^\w.-]+/g, '-')}-${hash}`;
}

/** The name a key was made from, for a tenant known only by its URL. */
export const nameOfKey = (key: string) => key.replace(/-[0-9a-f]{6}$/, '');

/** Where the pages of the tenant with this key live below the token. */
export const keyPath = (key: string) => `t/${key}/`;

/** Where a tenant's pages live below the token. Without a tenant, where the pages show every tenant. */
export const tenantPath = (tenant: string | undefined) =>
  tenant ? keyPath(tenantKey(tenant)) : '';

/** Whether a page asked for under a tenant's key shows what `tenant` owns. Asked for without a key, it shows everything. */
export const shows = (key: string | null, tenant: string | undefined) =>
  key === null || (tenant !== undefined && tenantKey(tenant) === key);
