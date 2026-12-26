<h1><img src="./client/public/ori-icon.png" alt="Noöscope" width="32" align="absmiddle" /> Noöscope</h1>

A modular pipeline for collecting internet discourse into plain-file stores and exploring it through standalone maps and word-count viewers.

[Web App](https://openresearchinstitute.org/nooscope/) · [Spec](./docs/spec.md) · [Run a Store](./docs/run-a-store.md) · [Server CLI](./server/README.md) · [Open Research Institute](https://openresearchinstitute.org)

<p>
  <img src="./docs/nooscope-map-preview.png" alt="Noöscope map view showing 13,330 mapped posts" width="100%" />
</p>

---

## Why

Say you're a researcher, and you want to understand how Twitter and Bluesky react differently to the same post. Right now, the only way to compare them is to read all of the replies yourself and take notes as you go. That takes a long time, and what you end up noticing tends to depend on which arguments you already agree with.

Noöscope takes those replies and lays them out as a map instead. Each reply becomes a dot, replies that say similar things land near each other, and each platform gets its own colour. The groups that form are the topics people are actually arguing about. A group in one colour is a topic only one platform is talking about, while a mixed group is a topic both platforms share.

The map shows what people talk about, not what they think about it. A mixed group could mean both platforms agree, or that they're arguing against each other. To find out which, you still read the replies in that group. Noöscope doesn't replace reading; it tells you where to read. Instead of hundreds of replies, you open the group that interests you.

The map isn't free of judgement. A language model ([set in `server/derive/embed.mjs`](./server/derive/embed.mjs), currently OpenAI's `text-embedding-3-small`) decides which replies count as similar. Its judgement is consistent across every reply, but it isn't neutral: you're trading your own bias for the model's. See [Embedding-based similarity](./docs/embedding.md) for what this gets right and where it breaks down.

## Towards an open database

Noöscope is built on the principles of open data. When a researcher has made their map, they can decide to open the data their map was built on. This way different researchers can contribute to an open database of internet discourses, which others around the world can freely sample for their research.

Beyond saving time by not having to scrape discourses over again, an open database creates an environment where more people are able to look at the same data from different perspectives, with different interests in mind. One researcher trades their bias for the language model's, but many researchers reading the same map can catch each other's blind spots. Because everyone has the same map, a finding is something others can open and verify, not something they have to take on trust alone.

Noöscope aims to facilitate findings by allowing researchers to add notes to their view of a map. With observations sitting next to the data, the next researcher can start from what others have noticed, and either push against it or support it. Our goal is for this to grow into an internet commons of discourses: a shared resource that belongs to no one in particular, which everyone can use and add to.

---

## How it works

1. **Collect:** turn any supported thread or publication link into a standard snapshot (`sources/<key>/messages.json`).
2. **Derive:** compute deterministic views from snapshots (2D semantic maps, word counts, and future lenses) under `derived/<step>/<hash>.json`.
3. **View & Sync:** open any store in the hosted web app or a local static viewer, or sync missing files from someone else's store with SHA-256 verification.

```text
  Links (HN, Bluesky, YouTube, Substack, X)
                      │
                      ▼
        ┌───────────────────────────┐
        │   Plain-file Store        │  index.json
        │   (read-only, CORS: *)    │  sources/<key>/messages.json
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
nooscope collect "https://news.ycombinator.com/item?id=41234567"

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
