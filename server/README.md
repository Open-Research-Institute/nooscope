# Noöscope Server

Reference implementation of the Noöscope store, collectors, derive steps, and read-only HTTP server.

The server serves **no HTML pages** and accepts **no HTTP writes**. Whoever owns the machine runs `nooscope collect` / `nooscope derive` / `nooscope sync` from the CLI, and `nooscope serve` exposes the resulting store read-only with `Access-Control-Allow-Origin: *`.

For a full step-by-step setup guide (laptop, Linux VPS with `systemd` + Caddy, or static hosting), see [docs/run-a-store.md](../docs/run-a-store.md).

## Setup

```bash
cd server
npm install
```

API keys live in `.env` (or `/etc/nooscope.env`) and never leave the server:

```env
OPENAI_API_KEY=sk-...
YOUTUBE_API_KEY=...
CA_API_KEY=cak_...
NOOSCOPE_STORE=./store
```

## Commands

```bash
# Collect a source into the store (sources/<key>/<collectedAt>.json)
node bin/nooscope.mjs collect https://news.ycombinator.com/item?id=41234567
node bin/nooscope.mjs collect https://bsky.app/profile/alice.bsky.social/post/3kxyz
node bin/nooscope.mjs collect https://www.youtube.com/watch?v=dQw4w9WgXcQ
node bin/nooscope.mjs collect https://example.substack.com
node bin/nooscope.mjs collect https://www.astralcodexten.com --collector substack
node bin/nooscope.mjs collect https://x.com/visakanv --from 2024-01-01 --to 2024-12-31

# Derive word counts (no API key needed)
node bin/nooscope.mjs derive lexicon sources/hn-41234567/2026-12-24T10-00-00Z.json

# Derive a 2D map (PCA by default, or --method umap | tsne)
node bin/nooscope.mjs derive map sources/hn-41234567/2026-12-24T10-00-00Z.json --method umap

# Serve the store read-only
node bin/nooscope.mjs serve --port 8787

# Sync missing snapshots and derived files from another store
node bin/nooscope.mjs sync https://store.example.org

# Rebuild index.json after manually copying files into the store
node bin/nooscope.mjs index
```

## Tests

```bash
npm test
```
