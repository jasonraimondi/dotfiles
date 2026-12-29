# Vendored browser libraries

Unmodified copies from the `preact` and `htm` packages, which the pages load through an import map. `package-lock.json` holds their versions, and `tests/agent-pages-vendor.test.mts` checks that the copies match. To update one, run this in the root of the checkout:

```bash
npm install -D preact@VERSION
npm run vendor
```

Licences: `LICENSE-preact` (MIT) and `LICENSE-htm` (Apache-2.0).
