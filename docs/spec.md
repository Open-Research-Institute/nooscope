# Specification

v0.2

Noöscope is a modular pipeline for collecting and processing internet discourse.
Two things make stores interoperable across independent servers, laptops, and clients:

1. **Standard file formats** (snapshots and derived outputs).
2. **Standard naming and store layout** (source keys, snapshot filenames, derived hashes, and `index.json`).

---

## 1. Snapshot format (raw collected evidence)

A snapshot is one immutable collection of messages from a source.

```json
{
  "context": {
    "version": "0.2",
    "collector": "hackernews",
    "source": "https://news.ycombinator.com/item?id=41234567",
    "collectedAt": "2026-12-24T10:00:00Z"
  },
  "messages": [
    {
      "id": "41234567",
      "author": "pg",
      "text": "...",
      "timestamp": "2024-08-12T14:22:01Z",
      "parent": null,
      "children": ["41234580"],
      "metadata": {
        "sourceUrl": "https://news.ycombinator.com/item?id=41234567",
        "likes": 42
      }
    }
  ]
}
```

### Message fields

- `id` — required; the platform's own stable identifier (HN item id, tweet id, Bluesky URI, ...), unique within the snapshot. The same message must get the same `id` in every snapshot, because `sync` matches messages across stores by `id`.
- `author` — string (handle, username, or display name).
- `text` — string (plain text body).
- `timestamp` — ISO-8601 UTC string when known, or `null`.
- `parent` — optional; `id` of the message this replies to (`null` for top-level).
- `children` — optional; array of direct reply `id`s.
- `metadata` — optional; collector-specific extra fields (`sourceUrl`, `likes`, `profilePic`, etc.).

`parent` and `children` always reference `id`, never array index — arrays are filtered, sorted, and merged across snapshots. There is no top-level `url` field on a message; per-message permalinks live in `metadata.sourceUrl`.

### Context fields

- `version` — schema version (e.g. `"0.2"`).
- `collector` — collector name (`"hackernews"`, `"bluesky"`, `"youtube"`, `"substack"`, `"communityarchive"`, `"twitter"`).
- `source` — URL or structured object identifying where this snapshot came from.
- `collectedAt` — required; ISO-8601 UTC timestamp (`YYYY-MM-DDTHH:MM:SSZ`) when collection completed.
- `report` — optional; collector run diagnostics (counts, skipped items, errors). Never silently discarded. When a limit or an error cuts a collection short, `report.complete` is `false` and `report.stoppedEarly` says why.

---

## 2. Source keys (`url -> key`)

Every source URL maps to one deterministic, filesystem-safe, single-segment **source key**, so two independent stores collecting the same thread name it identically.

All implementations (server and browser) MUST pass the shared test cases in [`docs/source-keys.test.json`](./source-keys.test.json).

| Source | Input examples | Key format | Example key |
|---|---|---|---|
| Hacker News | `https://news.ycombinator.com/item?id=41234567` | `hn-<itemId>` | `hn-41234567` |
| Bluesky | `https://bsky.app/profile/<actor>/post/<rkey>` | `bsky-<actor>-<rkey>` | `bsky-alice.bsky.social-3kxyz` |
| YouTube | `youtube.com/watch?v=<id>`, `youtu.be/<id>`, `/shorts/<id>`, `/embed/<id>`, `/live/<id>` | `youtube-<videoId>` | `youtube-dQw4w9WgXcQ` |
| X / Community Archive | `https://x.com/<handle>`, `https://twitter.com/<handle>` | `x-<handle>` or `x-<handle>-<from>..<to>` | `x-visakanv` |
| Substack | `https://<name>.substack.com[/p/<slug>]` (or custom domain with explicit collector `substack`) | `substack-<host>` | `substack-example.substack.com` |

### Normalization rules

- Strip whitespace, URL fragments (`#...`), and unrelated query parameters (`utm_*`, `t=`, `si=`, etc.).
- **Case:** lowercase everything **except** YouTube video IDs (case-sensitive base64url) and Bluesky post `rkey` (preserved as-is).
- **Filesystem safety:** replace `:` with `_` (e.g. Bluesky DIDs `did:plc:abc` become `did_plc_abc`). Keys must match `/^[a-z0-9][a-zA-Z0-9._-]*$/` and contain no `/`, `:`, or `..` path traversal.
- **X handles:** strip leading `@`, ignore trailing paths like `/status/...` only when keyed by account (account-level snapshots use `x-<handle>`). Optional time window appends `-<YYYY-MM-DD>..<YYYY-MM-DD>`.
- **Substack custom domains:** URLs on `*.substack.com` auto-detect as Substack; custom domains (e.g. `astralcodexten.com`) require specifying the collector (`substack`) so arbitrary websites aren't misclassified.

---

## 3. Store layout

A store is a plain directory of static JSON files so any static host, local disk, or `nooscope serve` process can serve it read-only with `Access-Control-Allow-Origin: *`.

```text
<store>/
├── index.json                             # manifest of all snapshots and derived files
├── sources/
│   └── <key>/
│       └── messages.json                  # default snapshot for this source
└── derived/
    └── <step>/
        └── <hash>.json                    # deterministic derived output
```

### Snapshot filenames

- Each source defaults to `sources/<key>/messages.json` so any store collecting the same thread writes to the same predictable path and can be reused directly.
- Running `nooscope collect` when `sources/<key>/messages.json` already exists skips the network fetch and prints what is there (message count, `collectedAt`, and whether it is partial) with a reminder to pass `--refresh` if you want to overwrite it.
- To preserve an older capture before refreshing, rename the existing file inside `sources/<key>/` (e.g. `2026-12-24.json`). `index.json` tracks every `.json` file under `sources/<key>/`, and `context.collectedAt` inside each file records when it was captured.

### Derived filenames

- `<step>` is the derive step name (e.g. `embed`, `map`, `lexicon`).
- `<hash>` is the first 16 hex characters of the SHA-256 hash of a canonical JSON object describing the step's inputs and settings:
  - `step`: step name (e.g. `"map"`, `"lexicon"`, `"embed"`)
  - `inputs`: sorted array of `{ path, sha256 }` for the input snapshot/derived files
  - `params`: sorted key-value object of step settings (e.g. `{ "method": "umap", "model": "text-embedding-3-small" }`)
- Because the name is derived from inputs and settings, identical runs produce identical filenames and can be cached and synced across stores without collisions.

### `index.json`

Lists every file in the store along with its SHA-256 content hash, byte size, and lightweight summary metadata so clients and sync tools can inspect or diff a store in one request.

```json
{
  "version": "0.2",
  "updatedAt": "2026-12-24T10:05:00Z",
  "sources": [
    {
      "key": "hn-41234567",
      "collectedAt": "2026-12-24T10:00:00Z",
      "path": "sources/hn-41234567/messages.json",
      "sha256": "...",
      "bytes": 48210,
      "collector": "hackernews",
      "source": "https://news.ycombinator.com/item?id=41234567",
      "messageCount": 142
    }
  ],
  "derived": [
    {
      "step": "map",
      "hash": "a1b2c3d4e5f60718",
      "path": "derived/map/a1b2c3d4e5f60718.json",
      "sha256": "...",
      "bytes": 91304,
      "inputs": ["sources/hn-41234567/messages.json"],
      "params": { "method": "pca", "model": "text-embedding-3-small" }
    }
  ]
}
```

### Reading and syncing

- **Read:** fetch `index.json`, then fetch only the `sources/...` or `derived/...` files needed.
- **Sync:** fetch the remote store's `index.json`, compare `path` entries against the local store, download missing files, verify `sha256`, and rebuild local `index.json`. For `sources/` files that exist in both stores, compare `sha256`: for any that differ, match messages by `id` and report what each side is missing, and overwrite them only when explicitly asked (`--refresh`).

---

## 4. Derived output formats

### Map output (`derived/map/<hash>.json`)

What viewers read to render a 2D map. Viewers do not need to know how collectors, embeddings, or projections were computed.

```json
{
  "version": "0.2",
  "sources": [
    { "id": 0, "label": "Hackernews", "collector": "hackernews", "source": "...", "fileName": "..." }
  ],
  "points": [
    {
      "x": 0.12,
      "y": -0.45,
      "text": "...",
      "author": "pg",
      "timestamp": "2024-08-12T14:22:01Z",
      "url": "https://news.ycombinator.com/item?id=41234567",
      "likes": 42,
      "sourceId": 0
    }
  ]
}
```

### Lexicon output (`derived/lexicon/<hash>.json`)

Word-level linguistic diversity derived directly from snapshots (no embeddings or API key needed):

```json
{
  "version": "0.2",
  "rarefactionTarget": 500,
  "sources": [
    { "id": 0, "label": "Hackernews", "collector": "hackernews", "fileName": "...", "tokenCount": 4200, "vocabSize": 1310 }
  ],
  "ngrams": [
    { "sourceId": 0, "n": 1, "top": [{ "ngram": "protocol", "count": 24, "per1k": 5.71 }] }
  ],
  "range": [
    { "sourceId": 0, "rangeScore": 241.3, "insufficientData": false }
  ],
  "overlap": [
    { "a": 0, "b": 1, "score": 0.412 }
  ]
}
```
