# Agent pages may use runtime packages, behind an install check

The server and commands of the agent pages may import npm packages, listed under `dependencies` in the root `package.json`. This narrows ADR 0001: there is still no bundler and no build step, and the browser libraries stay vendored, but a checkout needs an install before its commands run. The first such package is `zod`, which checks each question and brief that an agent sends and names all of its wrong fields together.

A push from newer code stops the running server and starts its own, so with a package missing nothing would replace the server that stopped. Each command therefore compares the lockfile with `node_modules` first, and refuses to run on a difference: nothing is sent, and the running server goes on. Before a push stops the old server, it also loads the code of the new one once, because a broken import would lose the server in the same way. `merge-and-install` and `setup.sh` install the packages.

## Considered Options

- **No check, only an install after each pull.** A pull by hand, a failed install or a new worktree would then end the server for every agent.
- **Install on the first command.** A push would wait for the network, and several agents could install into one folder at once.
- **`npm ci` in the checkout.** It empties `node_modules` before it asks the registry, so a failed install would lose the packages that worked. The installer runs it in a folder beside `node_modules` and swaps the two when it is complete.
- **`npm install --no-save` in the checkout.** It keeps the old packages, but takes a package that an earlier, killed install unpacked halfway for a complete one, and two installs at once write into the same folders.
- **Preact from `node_modules` too.** The server reads browser files on each request, so a pull alone would blank the open pages.

## Consequences

The check also stops commands that need no package, such as `log` and `stop`, until the install is done. The installer leaves out development packages, and the swap removes those that are there. Between the two renames of the swap a checkout has no packages: a kill at that moment leaves it so until the next install, and the check refuses its commands until then.

The check of the new code ends where the server begins to act. A server that fails after that, for example because its port is taken, still leaves none.
