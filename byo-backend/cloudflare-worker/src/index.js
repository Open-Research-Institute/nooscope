// A "bring your own backend" for the nooscope viewer (Cloudflare Worker version).
// A plain Node version with the same interface lives in ../node/.
//
// Whoever deploys this Worker owns the data. The static viewer talks to it via
// viewer.html?backend=<this worker's URL>.
//
//   GET  /datasets          -> [{ name, title, pointCount, savedAt }]
//   GET  /datasets/:name    -> the visualization file, as saved
//   PUT  /datasets/:name    -> save/overwrite a visualization file (only if uploads are on)
//
// There are no accounts or keys yet: the backend URL is the secret, like an
// unlisted video. Uploads are OFF by default (read-only). The owner turns them on
// with the ALLOW_UPLOADS variable in wrangler.toml. Proper auth comes later.
//
// Storage is Workers KV (binding DATASETS): one key per dataset, with the list
// fields kept in KV metadata so listing never has to read the files themselves.
// The body is stored as-is and never parsed here: a large JSON.parse would blow
// the free plan's 10 ms CPU budget. The viewer validates files when it loads them.

const NAME_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const MAX_BYTES = 25 * 1024 * 1024; // KV's per-value limit

const CORS = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, PUT, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Nooscope-Title, X-Nooscope-Points',
    'Access-Control-Max-Age': '86400',
};

function json(body, status = 200) {
    return new Response(JSON.stringify(body), {
        status,
        headers: { ...CORS, 'Content-Type': 'application/json' },
    });
}

function error(status, message) {
    return json({ error: message }, status);
}

function uploadsAllowed(env) {
    return String(env.ALLOW_UPLOADS || '').toLowerCase() === 'true';
}

async function listDatasets(env) {
    const datasets = [];
    let cursor;
    do {
        const page = await env.DATASETS.list({ cursor });
        for (const k of page.keys) datasets.push({ name: k.name, ...(k.metadata || {}) });
        cursor = page.list_complete ? undefined : page.cursor;
    } while (cursor);
    datasets.sort((x, y) => (y.savedAt || 0) - (x.savedAt || 0));
    return json(datasets);
}

async function getDataset(env, name) {
    const body = await env.DATASETS.get(name, 'stream');
    if (body === null) return error(404, `No dataset named "${name}".`);
    return new Response(body, { headers: { ...CORS, 'Content-Type': 'application/json' } });
}

async function putDataset(request, env, name) {
    if (!uploadsAllowed(env)) return error(403, 'This backend is read-only (its owner has not turned uploads on).');

    const length = Number(request.headers.get('Content-Length'));
    if (!length) return error(411, 'Content-Length is required.');
    if (length > MAX_BYTES) return error(413, `File is ${length} bytes; the limit is ${MAX_BYTES}.`);

    let title = '';
    try { title = decodeURIComponent(request.headers.get('X-Nooscope-Title') || ''); } catch { /* keep empty */ }
    const metadata = {
        title: title.slice(0, 200) || name,
        pointCount: Number(request.headers.get('X-Nooscope-Points')) || null,
        savedAt: Date.now(),
    };

    await env.DATASETS.put(name, request.body, { metadata });
    return json({ name, ...metadata }, 201);
}

export default {
    async fetch(request, env) {
        if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });

        const { pathname } = new URL(request.url);
        const parts = pathname.split('/').filter(Boolean);

        if (parts[0] !== 'datasets' || parts.length > 2) return error(404, 'Not found. Try GET /datasets.');

        if (parts.length === 1) {
            if (request.method === 'GET') return listDatasets(env);
            return error(405, 'Use GET on /datasets.');
        }

        const name = decodeURIComponent(parts[1]);
        if (!NAME_RE.test(name)) return error(400, 'Dataset names are 1-64 chars of a-z, 0-9, "-" or "_", starting with a letter or digit.');

        if (request.method === 'GET') return getDataset(env, name);
        if (request.method === 'PUT') return putDataset(request, env, name);
        return error(405, 'Use GET or PUT on /datasets/:name.');
    },
};
