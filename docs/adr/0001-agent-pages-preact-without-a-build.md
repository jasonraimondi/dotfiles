# Agent pages use vendored Preact and htm, with no build step

The agent pages kept typed text alive across server pushes with hand-written DOM bookkeeping, which made every change to a card costly. The page scripts now use Preact with `htm` templates, loaded through an import map from copies tracked in `agent-pages/vendor/`, so the checkout still serves each file as written and an edit needs no rebuild.

## Considered Options

- **Svelte, or React with JSX.** Both need a bundler and `node_modules`, which ends live edits from the checkout.
- **Alpine.** It is markup-first, so pages that build themselves in script would be rewritten, and it has no components that own their state.
- **The single-file `htm/preact/standalone` bundle.** It carries an old Preact 10 and gets no releases.
- **A CDN or a Nix pin for the library.** A CDN needs internet on the phone. With a Nix pin the server must find a store path, and each update needs a rebuild.
