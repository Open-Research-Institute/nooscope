// Substack client: one publication's post list, and one post's full text.
//
//   GET https://<publication>/api/v1/archive?sort=new&limit=25&cursor=<nextCursor>
//       -> { posts: [post metadata, no text], nextCursor }   (25 is the largest page it accepts)
//   GET https://<publication>/api/v1/posts/<slug>
//       -> one post with body_html (the whole text for free posts, a short preview for paid ones)
//
// These endpoints aren't documented by Substack; they're what substack.com's own pages call.
// No key is needed. They send no CORS headers, so a browser page can't call them directly:
// pass `via` (a relay, see byo-backend/) and requests go to <via>/substack/<host>/api/v1/...
//
// Requests run one at a time, at least `gap` apart. Substack rate-limits without saying its limit
// (a run 0.5 s apart got 429s after about 70 requests), so the gap starts at 1 s and doubles,
// up to 8 s, every time it answers 429. 429/503 and dropped connections are retried, waiting
// Retry-After when given.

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

// Accepts a publication address in the forms people paste: "name.substack.com",
// "example.com" (a custom domain), "https://www.example.com", or any post link on it (".../p/<slug>").
// Returns the host to call. substack.com itself (profiles, the reader) isn't a publication.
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
        throw new SubstackError('That is a substack.com page, not a publication. Use the publication\'s own address (e.g. name.substack.com or its custom domain).');
    }
    if (!host.includes('.')) throw new SubstackError(`"${host}" isn't a public web address.`);
    return host;
}

export function createClient({ via, onLog } = {}) {
    let lastRequestAt = 0;
    let requestCount = 0;
    let gap = START_GAP_MS;

    const urlFor = (host, path) => via
        ? `${via.replace(/\/$/, '')}/substack/${host}${path}`
        : `https://${host}${path}`;

    async function get(host, path) {
        const url = urlFor(host, path);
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
                    onLog?.(`connection failed on ${path} (${err.message}); retrying in ${backoff}s (${attempt + 1}/${MAX_RETRIES})`);
                    await sleep(backoff * 1000);
                    continue;
                }
                throw new SubstackError(`Network error calling ${host}${path}: ${err.message}`, { path });
            }

            if ((res.status === 429 || res.status === 503) && attempt < MAX_RETRIES) {
                if (res.status === 429 && gap < MAX_GAP_MS) {
                    gap = Math.min(gap * 2, MAX_GAP_MS);
                    onLog?.(`Substack says slow down; now ${gap / 1000}s between requests`);
                }
                const retryAfter = Number(res.headers.get('retry-after')) || 2 ** attempt * 5;
                onLog?.(`${res.status} on ${path}; waiting ${retryAfter}s (retry ${attempt + 1}/${MAX_RETRIES})`);
                await sleep(retryAfter * 1000);
                continue;
            }

            let body = null;
            try { body = await res.json(); } catch { /* not JSON: handled below */ }
            if (res.ok && body) return body;
            if (res.ok) throw new SubstackError(`${host} didn't answer like a Substack publication (no JSON at ${path}).`, { status: res.status, path });
            if (res.status === 404) throw new SubstackError(`${host}${path} was not found. Is ${host} a Substack publication?`, { status: 404, path });
            const detail = body?.error?.message || body?.errors?.[0]?.msg || res.statusText;
            throw new SubstackError(`${host}${path} failed (${res.status}): ${detail}`, { status: res.status, path });
        }
    }

    // One page of the post list. Returns { posts, nextCursor } (nextCursor is null on the last page).
    async function archivePage(host, cursor) {
        const q = new URLSearchParams({ sort: 'new', limit: String(PAGE_LIMIT) });
        if (cursor) q.set('cursor', cursor);
        const body = await get(host, `/api/v1/archive?${q}`);
        const posts = Array.isArray(body) ? body : body?.posts;
        if (!Array.isArray(posts)) throw new SubstackError(`${host} didn't answer like a Substack publication (no post list).`, { path: '/api/v1/archive' });
        return { posts, nextCursor: (!Array.isArray(body) && body.nextCursor) || null };
    }

    return {
        archivePage,
        post: (host, slug) => get(host, `/api/v1/posts/${encodeURIComponent(slug)}`),
        get requestCount() {
            return requestCount;
        },
    };
}
