# Node backend

The Node backend is the full nooscope server: it serves the page, keeps collected sources, and
can collect from Substack and the Community Archive itself. No npm dependencies, Node 18+.

```
node byo-backend/bin/nooscope.mjs                             # run it (needs a built dist/)
npm run build && STATIC_DIR=dist node byo-backend/bin/nooscope.mjs
PORT=8787 DATA_DIR=./datasets STATIC_DIR=dist node byo-backend/bin/nooscope.mjs
```

Files:

| File | What it does |
|---|---|
| `byo-backend/bin/nooscope.mjs` | the `nooscope` command: run the server, invite/writers/revoke, collect from the terminal |
| `node/server.mjs` | the HTTP server: data routes, collection triggers, invites, static page, uploads |
| `node/collect.mjs` | calls the collectors and saves the export under a name derived from the request |
| `node/writers.mjs` | `.private/writers.json`: who may write, invite tokens, browser sessions |
| `relay/relay.mjs` | used in the same process (bound to 127.0.0.1) so the Substack fetch gets its guards |

## Variables

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `8787` | port to listen on |
| `DATA_DIR` | `./datasets` | where datasets and `.private/writers.json` live (created if missing) |
| `STATIC_DIR` | `./dist` | the built page to serve at `/` |
| `HOST` | `127.0.0.1` | address to listen on; `0.0.0.0` to expose directly |
| `ALLOW_UPLOADS` | off | `true` lets anyone with the URL save datasets (old behaviour) |
| `CA_API_KEY` | — | this server's Community Archive key; enables collecting for the CA |
| `MAX_POSTS` | `0` | collect at most this many Substack essays (0 = all) |
| `ALLOW_ORIGIN` | `*` | `*` keeps the old cross-origin reads; set to one origin (e.g. `http://localhost:3000`) to allow that origin's browser to send the writer cookie |
| `NOOSCOPE_PUBLIC_URL` | — | the address printed in invite links, e.g. `https://nooscope.example.org` (the command reads it from `/etc/nooscope.env`) |
| `NOOSCOPE_ENV` | `/etc/nooscope.env` | where the `nooscope` command reads `DATA_DIR`, `NOOSCOPE_PUBLIC_URL`, `CA_API_KEY`, ... from, when readable |

## Routes

| Request | Who | Answer |
|---|---|---|
| `GET /datasets` | anyone | `[{ name, title, kind, messageCount, savedAt }]` newest first |
| `GET /datasets/:name` | anyone | the stored file, as saved |
| `PUT /datasets/:name` | writers (or anyone if `ALLOW_UPLOADS=true`) | save a file, `201` (`409` if `<name>` is a collected source) |
| `GET /substack/<host>` | anyone | the stored collection, or `404 { code: "not_collected" }` |
| `GET /ca/account/<name>`, `GET /ca/last-24h`, `GET /ca/last-7d` | anyone | the stored collection, or `404 { code: "not_collected" }` |
| same routes, missing, writer | writer | `202 { jobId }`; the server collects in the background |
| same routes, stored, `?refresh=1` | writer | `202 { jobId }`; collects again and replaces the copy |
| `GET /jobs/<id>` | writer | `{ status: "running" \| "done" \| "failed", progress, error }` |
| `GET /invite/<token>` | invited person | sets the session cookie, adds them to the writer list, redirects to `/` |
| `GET /health` | anyone | `{ ok: true, service: "nooscope" }` |

A reader asking for a source that isn't stored gets `404` with `"Nothing here yet"`. Only
invited people can make the server collect.

`/` serves `index.html`; when that page has no run form (the older landing page) and `run.html`
exists, `/` serves `run.html` instead, so anyone opening the address lands on "paste a link".

## Invites and the writer list

```
nooscope invite friend@example.com                          # address from NOOSCOPE_PUBLIC_URL
nooscope invite friend@example.com nooscope.example.org     # or as a second word
nooscope invite friend@example.com --base https://nooscope.example.org --expires 48
nooscope writers
nooscope revoke friend@example.com
```

The command reads `DATA_DIR` and `NOOSCOPE_PUBLIC_URL` from `/etc/nooscope.env` when that file
is readable (`NOOSCOPE_ENV` overrides the path); environment variables win over the file. On
the server, keep the file group-readable by the service's group and put yourself in that group:
`chown root:nooscope /etc/nooscope.env`, `chmod 640 /etc/nooscope.env`.

`invite` prints a one-use link (`--expires` sets how many hours it stays usable, default 24).
Opening it once marks that email a writer and sets an HttpOnly cookie in their browser. The
same browser can then ask the server to collect sources it doesn't have, upload files with
`PUT /datasets/:name`, and read job status.

To also have the command on `PATH`:

```
npm link            # or: ln -s "$PWD/byo-backend/bin/nooscope.mjs" /usr/local/bin/nooscope
```

## Collect from the terminal

```
DATA_DIR=./datasets CA_API_KEY=cak_... node byo-backend/bin/nooscope.mjs collect substack defender.substack.com
DATA_DIR=./datasets CA_API_KEY=cak_... node byo-backend/bin/nooscope.mjs collect ca --account defender
DATA_DIR=./datasets CA_API_KEY=cak_... node byo-backend/bin/nooscope.mjs collect ca --last 24
```

Saves straight into `DATA_DIR`; the page then serves it to everyone. `--max-posts N` caps a
Substack run.

## Storage

Each source is two files: `<name>.json` (the collected export `{ context, messages, report }`)
and `<name>.meta.json` (`{ title, kind, source, messageCount, savedAt }`). Names come from the
request: `substack-<host>`, `ca-account-<name>`, `ca-last-24h`, `ca-last-7d`. Map files saved
from the viewer keep their old `{ title, pointCount, savedAt }` meta.

Private server state (`writers.json`) lives in `DATA_DIR/.private/` — outside the public dataset
root so `/datasets/:name` can never reach it. Existing `DATA_DIR/writers.json` files are moved
there automatically on startup.

## Public access

The server speaks plain HTTP. Put it behind HTTPS (Caddy, nginx, a tunnel): invite cookies and
the page over HTTPS need it. If Caddy proxies to `127.0.0.1:8787`, the server itself can bind
localhost only (or use a firewall).

When the service runs as its own user (`nooscope`), make `DATA_DIR` a group folder of that user
(mode `0770`) and add your own account to the group. `writers.json` is written group-writable
(`0660`) so `nooscope invite` — run by you — and the service both update it.
