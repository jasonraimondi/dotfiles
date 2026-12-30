import { readFileSync } from 'node:fs';
import { join } from 'node:path';

type Package = { version: string; integrity?: string; dev?: boolean; optional?: boolean; devOptional?: boolean };

const root = join(import.meta.dirname, '..');
const read = (file: string) => JSON.parse(readFileSync(join(root, file), 'utf8'));

/** The packages that the pages need when they run, by their path in the checkout. */
export const runtimePackages = () => Object.entries<Package>(read('package-lock.json').packages)
  .filter(([path, { dev, optional, devOptional }]) => path !== '' && !dev && !optional && !devOptional);

/** The list that npm writes last can still be newer than the files, so the version of the files counts too. */
function isInstalled([path, wanted]: [string, Package]): boolean {
  try {
    return read('node_modules/.package-lock.json').packages[path].integrity === wanted.integrity &&
      read(join(path, 'package.json')).version === wanted.version;
  } catch {
    return false;
  }
}

export function requireInstalled(): void {
  const missing = runtimePackages().filter((entry) => !isInstalled(entry))
    .map(([path]) => path.replace('node_modules/', '').replaceAll('/node_modules/', ' > '));
  if (missing.length === 0) return;
  const installer = join(root, 'agent-pages/install.sh').replaceAll("'", "'\\''");
  throw new Error(`the agent pages in ${root} need packages that are missing or of another version: ${missing.join(', ')}.
Nothing was sent, and a running server goes on. Install them, then run the command again:
  bash '${installer}'`);
}
