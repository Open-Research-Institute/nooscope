// Read-only HTTP store server.
// Serves index.json, sources/<key>/<file>.json, and derived/<step>/<hash>.json
// with Access-Control-Allow-Origin: *. Serves no HTML pages and accepts no writes.

import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { rebuildIndex } from './store.mjs';

const CORS = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
    'Access-Control-Max-Age': '86400',
};

const ALLOWED_PATH_RE = /^(index\.json|sources\/[a-z0-9][a-zA-Z0-9._-]*\/[a-zA-Z0-9][a-zA-Z0-9._-]*\.json|derived\/[a-z0-9_-]+\/[a-f0-9]+\.json)$/;

function sendJson(res, status, body) {
    res.writeHead(status, { ...CORS, 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(body));
}

export function createStoreServer(storeDir) {
    const resolvedRoot = path.resolve(storeDir);

    return http.createServer((req, res) => {
        if (req.method === 'OPTIONS') {
            res.writeHead(204, CORS);
            return res.end();
        }
        if (req.method !== 'GET' && req.method !== 'HEAD') {
            return sendJson(res, 405, { error: 'Store server is read-only (GET/HEAD only).' });
        }

        let pathname;
        try {
            pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname).replace(/^\/+/, '');
        } catch {
            return sendJson(res, 400, { error: 'Malformed request path.' });
        }

        if (pathname === 'health') {
            return sendJson(res, 200, { ok: true });
        }

        if (!ALLOWED_PATH_RE.test(pathname) || pathname.includes('..')) {
            return sendJson(res, 404, { error: 'Not found.' });
        }

        const fullPath = path.resolve(resolvedRoot, pathname);
        if (!fullPath.startsWith(resolvedRoot + path.sep)) {
            return sendJson(res, 403, { error: 'Forbidden.' });
        }

        const cacheControl = pathname.startsWith('derived/')
            ? 'public, max-age=31536000, immutable'
            : 'no-cache';

        if (req.method === 'HEAD') {
            fsp.stat(fullPath).then((st) => {
                res.writeHead(200, {
                    ...CORS,
                    'Content-Type': 'application/json; charset=utf-8',
                    'Content-Length': st.size,
                    'Cache-Control': cacheControl,
                });
                res.end();
            }).catch((err) => {
                if (err.code === 'ENOENT') return sendJson(res, 404, { error: 'Not found.' });
                sendJson(res, 500, { error: 'Failed to read store file.' });
            });
            return;
        }

        const stream = fs.createReadStream(fullPath);
        stream.on('open', () => {
            res.writeHead(200, {
                ...CORS,
                'Content-Type': 'application/json; charset=utf-8',
                'Cache-Control': cacheControl,
            });
            stream.pipe(res);
        });
        stream.on('error', (err) => {
            if (res.headersSent) return res.destroy(err);
            if (err.code === 'ENOENT') return sendJson(res, 404, { error: 'Not found.' });
            sendJson(res, 500, { error: 'Failed to read store file.' });
        });
    });
}

export async function startStoreServer({ storeDir, port = 8787, host = '127.0.0.1' }) {
    const resolved = path.resolve(storeDir);
    await fsp.mkdir(resolved, { recursive: true });
    try {
        await fsp.access(path.join(resolved, 'index.json'));
    } catch {
        await rebuildIndex(resolved);
    }

    const server = createStoreServer(resolved);
    await new Promise((resolve) => server.listen(port, host, resolve));
    const addr = server.address();
    return { server, port: addr.port, host: addr.address, storeDir: resolved };
}
