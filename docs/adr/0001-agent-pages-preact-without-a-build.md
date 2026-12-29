# Agent pages use vendored Preact and htm, with no build step

The agent pages kept typed text alive across server pushes with hand-written DOM bookkeeping, which made every change to a card costly. The page scripts now use Preact with `htm` templates, loaded through an import map from copies tracked in `agent-pages/vendor/`, so the checkout still serves each file as written and an edit needs no rebuild.

`package.json` locks the development tools and the versions of the vendored libraries, and a test holds the copies equal to the packages. The pages import no package when they run, so a checkout works without an install. This matters because a push from newer code stops the running server and starts its own: if a package were missing, nothing would replace the server that stopped.

## Considered Options

- **Svelte, or React with JSX.** Both need a bundler, which ends live edits from the checkout.
- **Alpine.** It is markup-first, so pages that build themselves in script would be rewritten, and it has no components that own their state.
- **The single-file `htm/preact/standalone` bundle.** It carries an old Preact 10 and gets no releases.
- **A CDN or a Nix pin for the library.** A CDN needs internet on the phone. With a Nix pin the server must find a store path, and each update needs a rebuild.
- **Preact and htm served from `node_modules`.** It works without a bundler, but every machine would need an install to replace three small files.
- **A runtime package.** It needs an install in every checkout whose commands run, and a check that stops a push before it replaces the server while a package is missing. This decision does not rule one out, but that check has to come first.
