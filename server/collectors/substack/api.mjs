const PAGE_LIMIT = 25;
const START_GAP_MS = 1000;
const MAX_GAP_MS = 8000;
const MAX_RETRIES = 5;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class SubstackError extends Error {
    constructor(message, { status, path } = {}) {
        super(message);
        this.name = 'SubstackError';
        this.status = status;
        this.path = path;
    }
}

export function parsePublication(input) {
    const raw = String(input || '').trim();
    if (!raw) throw new SubstackError('Give a Substack publication, e.g. name.substack.com or its custom domain.');
    let url;
    try {
        url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
    } catch {
        throw new SubstackError(`"${raw}" isn't a web address.`);
    }
    const host = url.hostname.toLowerCase();
    if (host === 'substack.com' || host === 'www.substack.com') {
        throw new SubstackError('That is a substack.com page, not a publication. Use the publication\'s own address.');
    }
    if (!host.includes('.')) throw new SubstackError(`"${host}" isn't a public web address.`);
    return host;
}

export function createClient({ onLog } = {}) {
    let lastRequestAt = 0;
    let requestCount = 0;
    let gap = START_GAP_MS;

    async function get(host, endpoint) {
        const url = `https://${host}${endpoint}`;
        for (let attempt = 0; ; attempt++) {
            const wait = lastRequestAt + gap - Date.now();
            if (wait > 0) await sleep(wait);
            lastRequestAt = Date.now();
            requestCount++;

            let res;
            try {
                res = await fetch(url, { headers: { Accept: 'application/json' } });
            } catch (err) {
                if (attempt < MAX_RETRIES) {
                    const backoff = 2 ** attempt * 2;
                    onLog?.(`connection failed on ${endpoint} (${err.message}); retrying in ${backoff}s`);
                    await sleep(backoff * 1000);
                    continue;
                }
                throw new SubstackError(`Network error calling ${host}${endpoint}: ${err.message}`, { path: endpoint });
            }

            if ((res.status === 429 || res.status === 503) && attempt < MAX_RETRIES) {
                if (res.status === 429 && gap < MAX_GAP_MS) {
                    gap = Math.min(gap * 2, MAX_GAP_MS);
                    onLog?.(`Substack rate limit; spacing requests to ${gap / 1000}s`);
                }
                const retryAfter = Number(res.headers.get('retry-after')) || 2 ** attempt * 5;
                onLog?.(`${res.status} on ${endpoint}; waiting ${retryAfter}s`);
                await sleep(retryAfter * 1000);
                continue;
            }

            let body = null;
            try { body = await res.json(); } catch { /* handled below */ }
            if (res.ok && body) return body;
            if (res.ok) throw new SubstackError(`${host} returned non-JSON at ${endpoint}.`, { status: res.status, path: endpoint });
            if (res.status === 404) throw new SubstackError(`${host}${endpoint} not found. Is ${host} a Substack publication?`, { status: 404, path: endpoint });
            const detail = body?.error?.message || body?.errors?.[0]?.msg || res.statusText;
            throw new SubstackError(`${host}${endpoint} failed (${res.status}): ${detail}`, { status: res.status, path: endpoint });
        }
    }

    async function archivePage(host, cursor) {
        const q = new URLSearchParams({ sort: 'new', limit: String(PAGE_LIMIT) });
        if (cursor) q.set('cursor', cursor);
        const body = await get(host, `/api/v1/archive?${q}`);
        const posts = Array.isArray(body) ? body : body?.posts;
        if (!Array.isArray(posts)) throw new SubstackError(`${host} returned no post list.`, { path: '/api/v1/archive' });
        return { posts, nextCursor: (!Array.isArray(body) && body.nextCursor) || null };
    }

    return {
        archivePage,
        post: (host, slug) => get(host, `/api/v1/posts/${encodeURIComponent(slug)}`),
        get requestCount() { return requestCount; },
    };
}
