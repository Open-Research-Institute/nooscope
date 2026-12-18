// A "bring your own backend" for the nooscope viewer (plain Node version).
// Same interface as the Cloudflare Worker in ../cloudflare-worker/, plus collection and invites.
//
//   GET  /datasets          -> [{ name, title, pointCount, kind, messageCount, savedAt }]
//   GET  /datasets/:name    -> the stored file, as saved (a collected export or a map)
//   PUT  /datasets/:name    -> save/overwrite a file (writers, or anyone if ALLOW_UPLOADS=true)
//
//   GET  /substack/<host>       -> the collected posts of one publication
//   GET  /ca/account/<name>     -> one x.com account's posts from the Community Archive
//   GET  /ca/last-24h           -> everything in the Community Archive, last 24 hours
//   GET  /ca/last-7d            -> the same, last 7 days
//        Stored: anyone gets it. Not stored: a writer gets 202 and a job to poll; anyone else 404.
//        ?refresh=1 (writers only) collects again even when a copy is stored.
//
//   GET  /jobs/<id>         -> { status, progress, error, messageCount } for a running collection
//   GET  /invite/<token>    -> marks the invited email a writer, sets a cookie, redirects to /
//   GET  /health            -> { ok: true, service: "nooscope" }
//
// Reading is open. Writing and collecting are for emails on the invite list (.private/writers.json
// in DATA_DIR); the command line manages that list (`nooscope invite`, see ../bin/nooscope.mjs).
//
//   node server.mjs                                   # port 8787, ./datasets, uploads off
//   ALLOW_UPLOADS=true PORT=8787 DATA_DIR=./datasets node server.mjs
//   CA_API_KEY=cak_... STATIC_DIR=../dist node server.mjs
//
// Storage: DATA_DIR/<name>.json holds the file exactly as saved, and
// DATA_DIR/<name>.meta.json holds { title, kind, source, messageCount, savedAt } for the list.
//
// Substack is fetched through an in-process relay (../relay/relay.mjs) bound to 127.0.0.1, so the
// guards that stop the relay being aimed at private addresses protect this server too.

import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { startRelay } from '../relay/relay.mjs';
import { createCollector, sourceSpec, sourceName, sourceTitle, hasSource, WINDOWS } from './collect.mjs';
import { acceptInvite, isWriter, listWriters, migrateLegacyWriters, sessionCookie } from './writers.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

const PORT = Number(process.env.PORT) || 8787;
const HOST = process.env.HOST || '127.0.0.1'; // behind a reverse proxy; set HOST=0.0.0.0 to expose directly
const DATA_DIR = path.resolve(process.env.DATA_DIR || './datasets');
const STATIC_DIR = path.resolve(process.env.STATIC_DIR || path.join(HERE, '..', '..', 'dist'));
const ALLOW_UPLOADS = String(process.env.ALLOW_UPLOADS || '').toLowerCase() === 'true';
const CA_API_KEY = process.env.CA_API_KEY || '';
const MAX_POSTS = Number(process.env.MAX_POSTS) || 0; // 0: every free essay
const ALLOW_ORIGIN = process.env.ALLOW_ORIGIN || '*';

const NAME_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const MAX_BYTES = 64 * 1024 * 1024; // collected exports can pass the Worker's 25 MB; disk has room

const TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.webp': 'image/webp',
    '.ico': 'image/x-icon',
    '.woff2': 'font/woff2',
    '.map': 'application/json',
};

// Same-origin pages need no CORS at all. A cross-origin page (a local dev server, say) can be
// allowed with ALLOW_ORIGIN; credentials are then allowed for that one origin so the cookie works.
function corsFor(req) {
    if (ALLOW_ORIGIN === '*') return { 'Access-Control-Allow-Origin': '*' };
    const origin = req.headers.origin;
    if (origin !== ALLOW_ORIGIN) return { 'Access-Control-Allow-Origin': ALLOW_ORIGIN };
    return {
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Credentials': 'true',
        'Vary': 'Origin',
    };
}

function send(req, res, status, body, extra = {}) {
    res.writeHead(status, {
        ...corsFor(req),
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
        ...extra,
    });
    res.end(JSON.stringify(body));
}

function html(res, status, title, message) {
    res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(`<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>body{font-family:system-ui,sans-serif;max-width:34rem;margin:15vh auto;padding:0 1.5rem;color:#0f172a}
h1{font-size:1.25rem}p{color:#475569;line-height:1.5}</style></head>
<body><h1>${title}</h1><p>${message}</p></body></html>`);
}

const dataFile = (dataDir, name) => path.join(dataDir, `${name}.json`);
const metaFile = (dataDir, name) => path.join(dataDir, `${name}.meta.json`);

// ---------- datasets ----------

async function listDatasets(req, res, dataDir) {
    const datasets = [];
    for (const file of await fsp.readdir(dataDir)) {
        if (!file.endsWith('.meta.json')) continue;
        const name = file.slice(0, -'.meta.json'.length);
        try {
            datasets.push({ name, ...JSON.parse(await fsp.readFile(metaFile(dataDir, name), 'utf8')) });
        } catch { /* half-written or hand-edited meta: skip it */ }
    }
    datasets.sort((x, y) => (y.savedAt || 0) - (x.savedAt || 0));
    send(req, res, 200, datasets);
}

function getDataset(req, res, dataDir, name) {
    const stream = fs.createReadStream(dataFile(dataDir, name));
    stream.on('open', () => {
        res.writeHead(200, { ...corsFor(req), 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        stream.pipe(res);
    });
    stream.on('error', (err) => {
        if (res.headersSent) return res.destroy(err);
        if (err.code === 'ENOENT') return send(req, res, 404, { error: `No dataset named "${name}".` });
        send(req, res, 500, { error: 'Could not read the dataset.' });
    });
}

// Stream the body to a temp file, then rename it into place, so a reader never
// sees half a file and a failed upload never replaces a good one.
async function putDataset(req, res, dataDir, name, { allowUploads = ALLOW_UPLOADS } = {}) {
    if (!allowUploads && !isWriter(dataDir, req)) {
        return send(req, res, 403, { error: 'This backend is read-only unless you are on its writer list. Ask its owner for an invite link.' });
    }

    // Refuse overwriting a server-collected raw source (Substack / Community Archive) so a map
    // upload cannot silently replace raw collected messages or wipe their collection metadata.
    try {
        const existingMeta = JSON.parse(await fsp.readFile(metaFile(dataDir, name), 'utf8'));
        if (existingMeta?.kind) {
            return send(req, res, 409, {
                error: `"${name}" is a collected source and cannot be overwritten via PUT. Save under another name, or refresh it via its source route.`,
            });
        }
    } catch { /* no existing meta or not JSON: proceed */ }

    const length = Number(req.headers['content-length']);
    if (!length) return send(req, res, 411, { error: 'Content-Length is required.' });
    if (length > MAX_BYTES) return send(req, res, 413, { error: `File is ${length} bytes; the limit is ${MAX_BYTES}.` });

    let title = '';
    try { title = decodeURIComponent(req.headers['x-nooscope-title'] || ''); } catch { /* keep empty */ }
    const metadata = {
        title: title.slice(0, 200) || name,
        pointCount: Number(req.headers['x-nooscope-points']) || null,
        savedAt: Date.now(),
    };

    const tmp = path.join(dataDir, `.upload-${randomUUID()}`);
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
        await fsp.rename(tmp, dataFile(dataDir, name));
        await fsp.writeFile(metaFile(dataDir, name), JSON.stringify(metadata));
    } catch {
        await fsp.rm(tmp, { force: true });
        if (!res.headersSent) send(req, res, 400, { error: 'Upload failed or did not match Content-Length.' });
        return;
    }
    send(req, res, 201, { name, ...metadata });
}

// ---------- collected sources ----------

async function getSource(req, res, dataDir, collector, spec, searchParams) {
    const name = sourceName(spec);
    const refresh = searchParams.get('refresh') === '1';
    const stored = await hasSource(dataDir, name);

    if (stored && !refresh) return getDataset(req, res, dataDir, name);
    if (!isWriter(dataDir, req)) {
        if (stored) return getDataset(req, res, dataDir, name); // a reader's ?refresh=1 just gets the copy
        return send(req, res, 404, {
            error: `Nothing here yet for ${sourceTitle(spec)}.`,
            code: 'not_collected',
        });
    }

    const job = collector.start(spec);
    send(req, res, 202, {
        code: 'collecting',
        jobId: job.id,
        name: job.name,
        title: job.title,
        progress: job.progress,
    });
}

// ---------- static page ----------

async function hasFile(dir, name) {
    try { return (await fsp.stat(path.join(dir, name))).isFile(); } catch { return false; }
}

async function serveStatic(req, res, staticDir, pathname) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(req, res, 405, { error: 'Use GET.' });

    let file = pathname === '/' ? 'index.html' : decodeURIComponent(pathname.slice(1));

    // At "/" show the page that lets someone paste a link: if index.html has no run form (the
    // older landing page), serve run.html instead. Once index.html itself carries the form,
    // index serves at "/" as usual.
    if (file === 'index.html') {
        try {
            const index = await fsp.readFile(path.join(staticDir, 'index.html'), 'utf8');
            if (!index.includes('run-form') && await hasFile(staticDir, 'run.html')) file = 'run.html';
        } catch { /* no index or no static dir: handled below */ }
    }

    const resolved = path.resolve(staticDir, file);
    if (resolved !== staticDir && !resolved.startsWith(staticDir + path.sep)) {
        return send(req, res, 404, { error: 'Not found.' });
    }

    let stat;
    try { stat = await fsp.stat(resolved); } catch { stat = null; }
    if (!stat?.isFile()) {
        // A page route (/run.html, /viewer.html) is a file; anything else is a 404.
        if (path.extname(file)) return send(req, res, 404, { error: `No file named "${file}".` });
        return send(req, res, 404, { error: 'Not found.' });
    }

    const type = TYPES[path.extname(resolved).toLowerCase()] || 'application/octet-stream';
    res.writeHead(200, {
        'Content-Type': type,
        'Content-Length': stat.size,
        'Cache-Control': /\.(html|json)$/.test(resolved) ? 'no-cache' : 'public, max-age=3600',
    });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(resolved).pipe(res);
}

// ---------- server ----------

/**
 * Start the whole thing: the page, the data routes, collection, and the guarded relay it uses.
 * Resolves with { server, port, close }.
 */
export async function startServer({
    port = PORT,
    host = HOST,
    dataDir = DATA_DIR,
    staticDir = STATIC_DIR,
    allowUploads = ALLOW_UPLOADS,
    caKey = CA_API_KEY,
    maxPosts = MAX_POSTS,
    relayBase = '',
    log = console.log,
} = {}) {
    await fsp.mkdir(dataDir, { recursive: true });
    migrateLegacyWriters(dataDir);
    const writers = listWriters(dataDir);

    let relayHandle = null;
    if (!relayBase) {
        relayHandle = await startRelay({ port: 0, host: '127.0.0.1', quiet: true });
        relayBase = `http://127.0.0.1:${relayHandle.port}`;
    }
    const collector = createCollector({ dataDir, relayBase, caKey, maxPosts, log });

    const server = http.createServer(async (req, res) => {
        try {
            if (req.method === 'OPTIONS') {
                res.writeHead(204, {
                    ...corsFor(req),
                    'Access-Control-Allow-Methods': 'GET, PUT, OPTIONS',
                    'Access-Control-Allow-Headers': 'Content-Type, X-Nooscope-Title, X-Nooscope-Points',
                    'Access-Control-Max-Age': '86400',
                });
                return res.end();
            }

            const { pathname, searchParams } = new URL(req.url, 'http://localhost');
            const parts = pathname.split('/').filter(Boolean);

            if (pathname === '/health') return send(req, res, 200, { ok: true, service: 'nooscope', collecting: true });
            if (pathname === '/favicon.ico') return send(req, res, 404, { error: 'No favicon.' });

            if (parts[0] === 'datasets' && parts.length <= 2) {
                if (parts.length === 1) {
                    if (req.method === 'GET') return await listDatasets(req, res, dataDir);
                    return send(req, res, 405, { error: 'Use GET on /datasets.' });
                }
                let name = '';
                try { name = decodeURIComponent(parts[1]); } catch { /* falls through to the name check */ }
                if (!NAME_RE.test(name)) return send(req, res, 400, { error: 'Dataset names are 1-64 chars of a-z, 0-9, "-" or "_", starting with a letter or digit.' });
                if (req.method === 'GET') return getDataset(req, res, dataDir, name);
                if (req.method === 'PUT') return await putDataset(req, res, dataDir, name, { allowUploads });
                return send(req, res, 405, { error: 'Use GET or PUT on /datasets/:name.' });
            }

            if (parts[0] === 'substack' && parts.length === 2 && req.method === 'GET') {
                let spec;
                try { spec = sourceSpec({ kind: 'substack', publication: parts[1] }); }
                catch (err) { return send(req, res, 400, { error: err.message }); }
                return await getSource(req, res, dataDir, collector, spec, searchParams);
            }

            if (parts[0] === 'ca' && req.method === 'GET') {
                let spec;
                try {
                    if (parts.length === 2 && WINDOWS[parts[1]]) spec = sourceSpec({ kind: 'communityarchive', window: parts[1] });
                    else if (parts.length === 3 && parts[1] === 'account') spec = sourceSpec({ kind: 'communityarchive', account: parts[2] });
                    else return send(req, res, 404, { error: 'Use GET /ca/account/<name>, GET /ca/last-24h or GET /ca/last-7d.' });
                } catch (err) { return send(req, res, 400, { error: err.message }); }
                return await getSource(req, res, dataDir, collector, spec, searchParams);
            }

            if (parts[0] === 'jobs' && parts.length === 2) {
                if (!isWriter(dataDir, req)) return send(req, res, 403, { error: 'Collection status is for writers only.' });
                const job = collector.getJob(parts[1]);
                if (!job) return send(req, res, 404, { error: 'No such job. It may have finished and aged out.' });
                return send(req, res, 200, job);
            }

            if (parts[0] === 'invite' && parts.length === 2) {
                if (req.method !== 'GET') return send(req, res, 405, { error: 'Use GET.' });
                const result = acceptInvite(dataDir, parts[1]);
                if (result.error) return html(res, 400, 'That invite link is not usable', result.error);
                log(`invite accepted: ${result.email}`);
                const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
                const secure = proto === 'https' || Boolean(req.socket.encrypted);
                res.writeHead(302, { 'Set-Cookie': sessionCookie(result.session.id, { secure }), Location: '/' });
                return res.end();
            }

            return await serveStatic(req, res, staticDir, pathname);
        } catch (err) {
            console.error(err);
            if (!res.headersSent) send(req, res, 500, { error: 'Internal error.' });
        }
    });

    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => resolve());
    });

    const actualPort = server.address().port;
    log(`nooscope on http://${host === '0.0.0.0' ? 'localhost' : host}:${actualPort}  data: ${dataDir}  page: ${staticDir}`);
    log(`  writers: ${writers.length ? `${writers.length} in .private/writers.json` : 'none yet (run: nooscope invite <email>)'}  collecting: ${caKey ? 'Community Archive key set' : 'no Community Archive key'}`);

    return {
        server,
        port: actualPort,
        close: async () => {
            await new Promise((resolve) => server.close(resolve));
            await relayHandle?.close();
        },
    };
}

// Started directly (`node server.mjs`) — run it.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    await startServer();
}
