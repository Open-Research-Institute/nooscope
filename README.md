<h1><img src="./client/public/ori-icon.png" alt="Noöscope" width="32" align="absmiddle" /> Noöscope</h1>

A modular pipeline for collecting internet discourse into plain-file stores and exploring it through standalone maps and word-count viewers.

[Web App](https://openresearchinstitute.org/nooscope/) · [Spec](./docs/spec.md) · [Run a Store](./docs/run-a-store.md) · [Server CLI](./server/README.md) · [Open Research Institute](https://openresearchinstitute.org)

<p>
  <img src="./docs/nooscope-map-preview.png" alt="Noöscope map view showing 13,330 mapped posts" width="100%" />
</p>

---

## How it works

1. **Collect:** turn any supported thread or publication link into a standard snapshot (`sources/<key>/<timestamp>.json`).
2. **Derive:** compute deterministic views from snapshots (2D semantic maps, word counts, and future lenses) under `derived/<step>/<hash>.json`.
3. **View & Sync:** open any store in the hosted web app or a local static viewer, or sync missing files from someone else's store with SHA-256 verification.

```text
  Links (HN, Bluesky, YouTube, Substack, X)
                      │
                      ▼
        ┌───────────────────────────┐
        │   Plain-file Store        │  index.json
        │   (read-only, CORS: *)    │  sources/<key>/<timestamp>.json
        └─────────────┬─────────────┘  derived/<step>/<hash>.json
                      │
          ┌───────────┴───────────┐
          ▼                       ▼
   Static Client            Another Store
  (Map · Words · Run)     (nooscope sync)
```

No database, no accounts, no lock-in. Client and server share zero code and can be used independently.

---

## Browser vs. Noöscope server

You can use the [hosted web app](https://openresearchinstitute.org/nooscope/) right away for Hacker News, Bluesky, YouTube, and the X bookmarklet. Because browsers cannot fetch Substack or Community Archive directly, accessing those collections in the web app works by pasting a **Noöscope server link** (your own or a public one).

| Source | Browser | Server CLI | API key needed |
| --- | :---: | :---: | --- |
| **Hacker News** | Yes | Yes | None |
| **Bluesky** | Yes | Yes | None |
| **YouTube** | Yes | Yes | `YOUTUBE_API_KEY` |
| **Substack** | Via server link | Yes | None |
| **X / Community Archive** | Bookmarklet / server link | Yes | `CA_API_KEY` (server only) |

---

## Quick start

### Server & CLI (Node 20+)

```bash
cd server
npm install
npm link

# Collect a thread (no API key needed for HN, Bluesky, or Substack)
nooscope collect https://news.ycombinator.com/item?id=41234567

# Build word counts (no API key needed) or a 2D map (needs OPENAI_API_KEY)
nooscope derive lexicon hn-41234567
nooscope derive map hn-41234567 -m umap

# Serve your store read-only
nooscope serve -p 8787
```

See [docs/run-a-store.md](./docs/run-a-store.md) for a full laptop, Linux VPS (`systemd` + Caddy), and static-hosting setup guide.

### Static Client

```bash
cd client
npm install
npm run dev
```

Open `http://127.0.0.1:5173` and enter `http://127.0.0.1:8787` under **Open a collection** (it remembers your last server automatically).

---

## Repository layout

```text
docs/
  spec.md                  # snapshot format, url -> key rules, store layout
  source-keys.test.json    # shared test cases verified by both server/ and client/
  run-a-store.md           # setup guide for local, VPS, and static stores

server/                    # reference implementation (collectors, derive steps, CLI, read-only HTTP)
client/                    # static pages (collect, map viewer, word-count viewer, X bookmarklet)
```

---

## Tests

```bash
cd server && npm test
cd ../client && npm test && npm run build
```

---

## References

- [FreshRSS](https://github.com/freshrss/freshrss) maintains similar web scraping pipelines that convert web content into standardized RSS.

---

## License

[MIT](./LICENSE) · Made by [Open Research Institute](https://openresearchinstitute.org).
