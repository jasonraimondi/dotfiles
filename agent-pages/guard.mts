// Node loads this before a command, because an import of a missing package ends the command before its own code can say why.
import { requireInstalled } from './installed.mts';

try {
  requireInstalled();
} catch (err) {
  console.error((err as Error).message);
  // Node itself never exits with this code, so install.sh can tell missing packages from a Node that fails.
  process.exit(78);
}
