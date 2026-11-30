# Cloudflare Worker backend

A backend on Cloudflare's free plan, storing datasets in Workers KV. The interface is in [`../README.md`](../README.md).

## Deploy

```
cd byo-backend/cloudflare-worker
npx wrangler login
npx wrangler kv namespace create DATASETS    # paste the printed id into wrangler.toml
npx wrangler deploy
```

It starts **read-only**. To accept uploads, set `ALLOW_UPLOADS = "true"` under `[vars]` in `wrangler.toml` and deploy again.
Anyone with the Worker's URL can then save, so share the URL only with people you trust.

Then open `https://openresearchinstitute.org/nooscope/?backend=https://<your worker>.workers.dev`.

## Save a dataset

In the viewer (`?backend=...`): load a file, open "Save to this backend", enter a name and press Save.
The address bar then holds the share link.

Or from the terminal, with a pipeline output file:

```
curl -X PUT -H "X-Nooscope-Title: My dataset" -H "X-Nooscope-Points: 1234" \
  --data-binary @data/my-run/output.json \
  https://<your worker>/datasets/my-dataset
```

Free-plan limits: files up to 25 MB (one KV value), 1,000 saves a day. The Worker never parses
the file (a large `JSON.parse` would exceed the 10 ms CPU limit); the viewer validates it on load.

## Local run

```
npx wrangler dev --var ALLOW_UPLOADS:true
node ../test.mjs http://localhost:8787
```
