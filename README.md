# Noöscope

A modular pipeline for collecting and processing internet discourse with standard message formats, plain-file stores, and standalone static viewers.

## Layout

```text
docs/     spec.md (formats, url -> key rules, store layout) + shared source-keys.test.json
server/   reference implementation: collectors, derive steps, read-only store HTTP server, CLI
client/   static pages: run page, map viewer, lexicon viewer, browser collectors, X bookmarklet
```

- **Server (`server/`):** the source of truth for collectors, derive steps, and the store. Serves `index.json`, `sources/`, and `derived/` read-only with `Access-Control-Allow-Origin: *`. Serves no pages. See [server/README.md](./server/README.md) and [docs/run-a-store.md](./docs/run-a-store.md).
- **Client (`client/`):** static pages with zero shared code from `server/`. Can browse any store URL, load local files (`?data=<url>`), or collect supported sources directly in the browser.
- **Spec (`docs/spec.md`):** defines snapshot format, deterministic `url -> key` normalization (`docs/source-keys.test.json`), and store layout so independent stores can sync without collisions.

## Quick start

```bash
# Server CLI & read-only store
cd server
npm install
npm test
node bin/nooscope.mjs collect https://news.ycombinator.com/item?id=41234567
node bin/nooscope.mjs derive lexicon sources/hn-41234567/<timestamp>.json
node bin/nooscope.mjs serve --port 8787

# Static client
cd ../client
npm install
npm test
npm run dev
```

## References

- [FreshRSS](https://github.com/freshrss/freshrss) maintains similar web scraping pipelines that convert web content into standardized RSS. 