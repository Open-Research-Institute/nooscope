# Node backend

The whole backend is [`server.mjs`](server.mjs): one file, no dependencies, Node 18+. Copy it anywhere and run it.

```
node server.mjs                                              # read-only
ALLOW_UPLOADS=true node server.mjs                           # accept uploads
ALLOW_UPLOADS=true PORT=8787 DATA_DIR=./datasets node server.mjs
```

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `8787` | port to listen on |
| `DATA_DIR` | `./datasets` | where datasets are stored (created if missing) |
| `ALLOW_UPLOADS` | off | `true` lets anyone with the URL save datasets |

Each dataset is two files: `<name>.json` (the file exactly as uploaded) and `<name>.meta.json` (title, point count, saved time).
Uploads go to a temp file first and are renamed into place, so readers never see half a file.

It speaks plain HTTP. For a public link, put it behind HTTPS (Caddy, nginx, a tunnel): the viewer is served over HTTPS, and browsers block calls from an HTTPS page to an `http://` backend.

Then open `https://openresearchinstitute.org/nooscope/?backend=https://<your host>`.
