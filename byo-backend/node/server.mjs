// A "bring your own backend" for the nooscope viewer (plain Node version).
// Same interface as the Cloudflare Worker in ../cloudflare-worker/.
// One file, no dependencies: copy it anywhere with Node 18+ and run it.
//
//   GET  /datasets          -> [{ name, title, pointCount, savedAt }]
//   GET  /datasets/:name    -> the visualization file, as saved
//   PUT  /datasets/:name    -> save/overwrite a visualization file (only if uploads are on)
//
// There are no accounts or keys yet: the backend URL is the secret. Uploads are
// OFF by default (read-only); start with ALLOW_UPLOADS=true to turn them on.
//
//   node server.mjs                                   # read-only, port 8787, ./datasets
//   ALLOW_UPLOADS=true PORT=8787 DATA_DIR=./datasets node server.mjs
//
// Storage: DATA_DIR/<name>.json holds the file exactly as uploaded, and
// DATA_DIR/<name>.meta.json holds { title, pointCount, savedAt } for the list.

import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const PORT = Number(process.env.PORT) || 8787;
const DATA_DIR = path.resolve(process.env.DATA_DIR || './datasets');
const ALLOW_UPLOADS = String(process.env.ALLOW_UPLOADS || '').toLowerCase() === 'true';

const NAME_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const MAX_BYTES = 25 * 1024 * 1024; // same limit as the Worker (one KV value)

const CORS = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, PUT, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Nooscope-Title, X-Nooscope-Points',
    'Access-Control-Max-Age': '86400',
};

function send(res, status, body) {
    res.writeHead(status, { ...CORS, 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
}

function error(res, status, message) {
    send(res, status, { error: message });
}

const dataFile = (name) => path.join(DATA_DIR, `${name}.json`);
const metaFile = (name) => path.join(DATA_DIR, `${name}.meta.json`);

async function listDatasets(res) {
    const datasets = [];
    for (const file of await fsp.readdir(DATA_DIR)) {
        if (!file.endsWith('.meta.json')) continue;
        const name = file.slice(0, -'.meta.json'.length);
        try {
            datasets.push({ name, ...JSON.parse(await fsp.readFile(metaFile(name), 'utf8')) });
        } catch { /* half-written or hand-edited meta: skip it */ }
    }
    datasets.sort((x, y) => (y.savedAt || 0) - (x.savedAt || 0));
    send(res, 200, datasets);
}

function getDataset(res, name) {
    const stream = fs.createReadStream(dataFile(name));
    stream.on('open', () => {
        res.writeHead(200, { ...CORS, 'Content-Type': 'application/json' });
        stream.pipe(res);
    });
    stream.on('error', (err) => {
        if (res.headersSent) return res.destroy(err);
        if (err.code === 'ENOENT') return error(res, 404, `No dataset named "${name}".`);
        error(res, 500, 'Could not read the dataset.');
    });
}

// Stream the body to a temp file, then rename it into place, so a reader never
// sees half a file and a failed upload never replaces a good one.
async function putDataset(req, res, name) {
    if (!ALLOW_UPLOADS) return error(res, 403, 'This backend is read-only (its owner has not turned uploads on).');

    const length = Number(req.headers['content-length']);
    if (!length) return error(res, 411, 'Content-Length is required.');
    if (length > MAX_BYTES) return error(res, 413, `File is ${length} bytes; the limit is ${MAX_BYTES}.`);

    let title = '';
    try { title = decodeURIComponent(req.headers['x-nooscope-title'] || ''); } catch { /* keep empty */ }
    const metadata = {
        title: title.slice(0, 200) || name,
        pointCount: Number(req.headers['x-nooscope-points']) || null,
        savedAt: Date.now(),
    };

    const tmp = path.join(DATA_DIR, `.upload-${randomUUID()}`);
    const out = fs.createWriteStream(tmp);
    let received = 0;
    try {
        await new Promise((resolve, reject) => {
            req.on('data', (chunk) => {
                received += chunk.length;
                if (received > MAX_BYTES) req.destroy(new Error('too large'));
            });
            req.on('error', reject);
            out.on('error', reject);
            out.on('finish', resolve);
            req.pipe(out);
        });
        if (received !== length) throw new Error('short body');
        await fsp.rename(tmp, dataFile(name));
        await fsp.writeFile(metaFile(name), JSON.stringify(metadata));
    } catch {
        await fsp.rm(tmp, { force: true });
        if (!res.headersSent) error(res, 400, 'Upload failed or did not match Content-Length.');
        return;
    }
    send(res, 201, { name, ...metadata });
}

const server = http.createServer(async (req, res) => {
    try {
        if (req.method === 'OPTIONS') { res.writeHead(204, CORS); return res.end(); }

        const { pathname } = new URL(req.url, 'http://localhost');
        const parts = pathname.split('/').filter(Boolean);

        if (parts[0] !== 'datasets' || parts.length > 2) return error(res, 404, 'Not found. Try GET /datasets.');

        if (parts.length === 1) {
            if (req.method === 'GET') return await listDatasets(res);
            return error(res, 405, 'Use GET on /datasets.');
        }

        let name = '';
        try { name = decodeURIComponent(parts[1]); } catch { /* falls through to the name check */ }
        if (!NAME_RE.test(name)) return error(res, 400, 'Dataset names are 1-64 chars of a-z, 0-9, "-" or "_", starting with a letter or digit.');

        if (req.method === 'GET') return getDataset(res, name);
        if (req.method === 'PUT') return await putDataset(req, res, name);
        return error(res, 405, 'Use GET or PUT on /datasets/:name.');
    } catch (err) {
        console.error(err);
        if (!res.headersSent) error(res, 500, 'Internal error.');
    }
});

await fsp.mkdir(DATA_DIR, { recursive: true });
server.listen(PORT, () => {
    console.log(`nooscope backend on http://localhost:${PORT}  data: ${DATA_DIR}  uploads: ${ALLOW_UPLOADS ? 'ON' : 'off (read-only)'}`);
});
