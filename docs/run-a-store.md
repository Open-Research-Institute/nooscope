# Running a Noöscope Store

A Noöscope store is just a folder of plain JSON files (`index.json`, `sources/`, `derived/`) served read-only over HTTP with `Access-Control-Allow-Origin: *`.

There is no database and no user login system. Whoever controls the machine writes to the store using the `nooscope` CLI (or by copying files in); everyone else reads it by pasting the server link into any hosted or local Noöscope client (which is also how the web app accesses Substack and Community Archive collections), or syncs from it.

---

## Requirements

- **Node.js 20+**
- API keys only for the sources/steps you actually use:
  - **No key needed:** Hacker News, Bluesky, Substack, Word Counts (`derive lexicon`), serving, and syncing.
  - **`OPENAI_API_KEY`:** needed only to build 2D maps (`derive map`).
  - **`YOUTUBE_API_KEY`:** needed only for YouTube comments.
  - **`CA_API_KEY`:** needed only for Community Archive (X archives).

---

## 1. Run a store locally (5 minutes)

```bash
git clone https://github.com/Open-Research-Institute/nooscope.git
cd nooscope/server
npm install
npm link
```

`npm link` installs the `nooscope` command globally on your machine so you can run it from any folder. Check `nooscope --help` anytime.

Create `server/.env` with any keys you want to use (optional):

```env
NOOSCOPE_STORE=./store
OPENAI_API_KEY=sk-...
YOUTUBE_API_KEY=...
CA_API_KEY=cak_...
```

Collect a thread, build a view, and serve the store:

```bash
# 1. Collect a Hacker News thread (no API key needed; quote URLs with ?)
nooscope collect "https://news.ycombinator.com/item?id=41234567"

# 2. Build word counts from that thread's snapshot (no API key needed)
nooscope derive lexicon hn-41234567

# 3. Optional: build a 2D map (requires OPENAI_API_KEY)
nooscope derive map hn-41234567 -m umap

# 4. See what is in your store
nooscope ls

# 5. Serve the store read-only on localhost:8787
nooscope serve -p 8787
```

Check that it is live:

```bash
curl -i http://127.0.0.1:8787/index.json
```

You should see `200 OK`, `Access-Control-Allow-Origin: *`, and your snapshots and derived files listed in JSON. Paste `http://127.0.0.1:8787` into **Open a collection** in any Noöscope client to browse it.

---

## 2. Run a public store on a Linux server

Keep the server bound to `127.0.0.1:8787` and let a reverse proxy (Caddy or Nginx) handle HTTPS.

### Place code, data, CLI symlink, and secrets

```bash
sudo mkdir -p /srv/nooscope /var/lib/nooscope
sudo chown "$USER:" /srv/nooscope /var/lib/nooscope
git clone https://github.com/Open-Research-Institute/nooscope.git /srv/nooscope
(cd /srv/nooscope/server && npm ci --omit=dev)
sudo ln -sf /srv/nooscope/server/bin/nooscope.mjs /usr/local/bin/nooscope
```

Put your environment variables in `/etc/nooscope.env` readable only by root and you:

```bash
sudo tee /etc/nooscope.env >/dev/null <<'EOF'
NOOSCOPE_STORE=/var/lib/nooscope
PORT=8787
HOST=127.0.0.1
OPENAI_API_KEY=sk-...
YOUTUBE_API_KEY=...
CA_API_KEY=cak_...
EOF
sudo chown "root:$(id -gn)" /etc/nooscope.env
sudo chmod 640 /etc/nooscope.env
```

### Add a `systemd` service

Create `/etc/systemd/system/nooscope.service` (replace `<your-user>` with your Linux user):

```ini
[Unit]
Description=Nooscope Read-Only Store
After=network.target

[Service]
Type=simple
User=<your-user>
EnvironmentFile=/etc/nooscope.env
ExecStart=/usr/local/bin/nooscope serve
Restart=on-failure
RestartSec=3

[Install]
WantedBy=multi-user.target
```

Enable and start it:

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now nooscope.service
sudo systemctl status nooscope.service
```

### Put HTTPS in front (Caddy example)

In `/etc/caddy/Caddyfile`:

```caddy
store.example.org {
    reverse_proxy 127.0.0.1:8787
}
```

Reload Caddy (`sudo systemctl reload caddy`) and verify:

```bash
curl -i https://store.example.org/index.json
```

### Adding new threads to your server

SSH in and run `nooscope` from anywhere (it reads `/etc/nooscope.env` automatically):

```bash
nooscope collect https://example.substack.com
nooscope derive map substack-example.substack.com -m umap
```

No server restart is needed — `index.json` updates atomically after every command.

### Updating the code

```bash
cd /srv/nooscope && git pull && (cd server && npm ci --omit=dev) && sudo systemctl restart nooscope
```

To have the server follow `main` by itself, see [deploy/README.md](../deploy/README.md), which is how `nooscope.openresearchinstitute.org` runs.

---

## 3. Sync from another store (or host statically)

### Pull from someone else's store

```bash
nooscope sync https://store.example.org
```

`sync` compares `index.json`, downloads only files you do not already have, verifies every file's SHA-256 hash, and rebuilds your local `index.json`. Local snapshots that differ from the remote are kept, and `sync` reports how many messages each side is missing (matched by message `id`); pass `--refresh` to overwrite them with the remote's version.

### Host without running a server at all

Because a store is plain static files, you can upload the contents of your `store/` folder (`index.json`, `sources/`, `derived/`) to any static host (Cloudflare R2, S3, GitHub Pages, Netlify) as long as it serves JSON with `Access-Control-Allow-Origin: *`.

---

## Troubleshooting

- **Need flag options?** Run `nooscope --help` or `nooscope <command> --help` (e.g. `nooscope derive --help`).
- **Dropped files in manually?** Run `nooscope index` to regenerate `index.json`.
- **Client says it cannot load the store?** Check `curl -i https://your-store/index.json` and confirm both `200 OK` and `Access-Control-Allow-Origin: *` are present.
- **Want to verify your installation?** Run `npm test` inside `server/`.
