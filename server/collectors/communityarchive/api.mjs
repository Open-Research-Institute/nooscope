const API_BASE = 'https://analytics.community-archive.org/v1';
const PAGE_LIMIT = 100;
const MIN_REQUEST_GAP_MS = 1100;
const MAX_RETRIES = 4;
const KEYS_PAGE = 'https://www.community-archive.org/settings/api-keys';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class CommunityArchiveError extends Error {
    constructor(message, { status, code, requestId, path } = {}) {
        super(message);
        this.name = 'CommunityArchiveError';
        this.status = status;
        this.code = code;
        this.requestId = requestId;
        this.path = path;
    }
}

export function checkKeyShape(apiKey) {
    if (!apiKey) throw new CommunityArchiveError(`No CA_API_KEY set (create one at ${KEYS_PAGE}).`, { code: 'no_key' });
    if (!/^cak_\S+$/.test(apiKey)) throw new CommunityArchiveError('CA_API_KEY must start with "cak_".', { code: 'bad_key_shape' });
}

export function createClient({ apiKey, onLog } = {}) {
    checkKeyShape(apiKey);
    let lastRequestAt = 0;
    let requestCount = 0;

    async function get(endpoint, params = {}) {
        const url = new URL(API_BASE + endpoint);
        for (const [k, v] of Object.entries(params)) {
            if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
        }

        for (let attempt = 0; ; attempt++) {
            const wait = lastRequestAt + MIN_REQUEST_GAP_MS - Date.now();
            if (wait > 0) await sleep(wait);
            lastRequestAt = Date.now();
            requestCount++;

            let res;
            try {
                res = await fetch(url, { headers: { Authorization: `Bearer ${apiKey}` } });
            } catch (err) {
                throw new CommunityArchiveError(`Network error calling ${endpoint}: ${err.message}`, { path: endpoint });
            }

            let body = null;
            try { body = await res.json(); } catch { /* handled below */ }
            if (res.ok) return body;

            if ((res.status === 429 || res.status === 503) && attempt < MAX_RETRIES) {
                const retryAfter = Number(res.headers.get('retry-after')) || 2 ** attempt * 5;
                onLog?.(`${res.status} on ${endpoint}; waiting ${retryAfter}s`);
                await sleep(retryAfter * 1000);
                continue;
            }

            const code = body?.error?.code ?? `http_${res.status}`;
            const message = body?.error?.message ?? res.statusText;
            const requestId = body?.request_id ?? res.headers.get('x-request-id');
            throw new CommunityArchiveError(`${endpoint} failed (${res.status} ${code}): ${message} [request_id ${requestId}]`, {
                status: res.status, code, requestId, path: endpoint,
            });
        }
    }

    async function paginate(endpoint, params, { maxTweets = Infinity } = {}) {
        const tweets = [];
        let cursor;
        let page = 0;
        do {
            const body = await get(endpoint, { ...params, limit: PAGE_LIMIT, cursor });
            const data = Array.isArray(body?.data) ? body.data : [];
            tweets.push(...data);
            page++;
            onLog?.(`page ${page}: +${data.length} tweets (${tweets.length} total)`);
            cursor = body?.next_cursor || undefined;
        } while (cursor && tweets.length < maxTweets);
        return {
            tweets: tweets.slice(0, maxTweets),
            truncated: Boolean(cursor) || tweets.length > maxTweets,
        };
    }

    return {
        accountTweets: ({ account, since, until }, opts) =>
            paginate(`/accounts/${encodeURIComponent(account)}/tweets`, { since, until, order: 'asc' }, opts),
        get requestCount() { return requestCount; },
    };
}
