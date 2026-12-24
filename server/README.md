# Noöscope Server

Reference implementation of the Noöscope store, collectors, derive steps, and read-only HTTP server.

The server serves **no HTML pages** and accepts **no HTTP writes**. Whoever owns the machine runs `nooscope collect` / `nooscope derive` / `nooscope sync` from the CLI, and `nooscope serve` exposes the resulting store read-only with `Access-Control-Allow-Origin: *`.

For a full step-by-step setup guide (laptop, Linux VPS with `systemd` + Caddy, or static hosting), see [docs/run-a-store.md](../docs/run-a-store.md).

## Setup

```bash
cd server
npm install
npm link
```

API keys live in `server/.env` (or `/etc/nooscope.env`) and never leave the server:

```env
OPENAI_API_KEY=sk-...
YOUTUBE_API_KEY=...
CA_API_KEY=cak_...
NOOSCOPE_STORE=./store
```

## Commands

Run `nooscope --help` or `nooscope <command> --help` for all options.

```bash
# Collect a source into the store (quote URLs with ? in zsh/bash)
nooscope collect "https://news.ycombinator.com/item?id=41234567"
nooscope collect "https://bsky.app/profile/alice.bsky.social/post/3kxyz"
nooscope collect "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
nooscope collect "https://example.substack.com"
nooscope collect "https://www.astralcodexten.com" -c substack
nooscope collect "https://x.com/visakanv" --from 2024-01-01 --to 2024-12-31

# Re-collect an existing source and overwrite sources/<key>/messages.json
nooscope collect "https://news.ycombinator.com/item?id=41234567" --refresh

# Derive word counts (no API key needed; accepts source key or snapshot path)
nooscope derive lexicon hn-41234567

# Derive a 2D map (PCA by default, or -m umap | tsne, -d to dedup)
nooscope derive map hn-41234567 -m umap

# List what is in the store
nooscope ls

# Serve the store read-only
nooscope serve -p 8787

# Sync missing snapshots and derived files from another store
nooscope sync https://store.example.org

# Rebuild index.json after manually copying files into the store
nooscope index
```

## Tests

```bash
npm test
```
