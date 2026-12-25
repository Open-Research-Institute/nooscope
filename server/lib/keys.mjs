// Deterministic url -> source key normalization.
// Must pass every case in docs/source-keys.test.json.

const SAFE_KEY_RE = /^[a-z0-9][a-zA-Z0-9._-]*$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function assertSafeKey(key) {
    if (!SAFE_KEY_RE.test(key) || key.includes('..') && !/^\S+-\d{4}-\d{2}-\d{2}\.\.\d{4}-\d{2}-\d{2}$/.test(key)) {
        throw new Error(`Derived source key "${key}" is not filesystem-safe.`);
    }
    return key;
}

function parseUrl(input) {
    const raw = String(input || '').trim();
    if (!raw) throw new Error('Source URL is empty.');
    let parsed;
    try {
        parsed = new URL(raw);
    } catch {
        throw new Error(`Invalid URL: "${raw}"`);
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error(`Unsupported URL protocol: "${parsed.protocol}"`);
    }
    return parsed;
}

export function sourceKeyFromUrl(input, options = {}) {
    const parsed = parseUrl(input);
    const host = parsed.hostname.toLowerCase();
    const forced = options.collector ? String(options.collector).toLowerCase() : null;

    // 1. Hacker News
    if (forced === 'hackernews' || host === 'news.ycombinator.com' || host.endsWith('.ycombinator.com')) {
        const id = parsed.searchParams.get('id');
        if (!id || !/^\d+$/.test(id)) {
            throw new Error(`Not a valid Hacker News item URL: "${input}"`);
        }
        return { collector: 'hackernews', key: assertSafeKey(`hn-${id}`) };
    }

    // 2. Bluesky
    if (forced === 'bluesky' || host === 'bsky.app' || host.endsWith('.bsky.app')) {
        const match = parsed.pathname.match(/^\/profile\/([^/]+)\/post\/([^/]+)\/?$/);
        if (!match) {
            throw new Error(`Not a valid Bluesky post URL: "${input}"`);
        }
        const actor = match[1].toLowerCase().replaceAll(':', '_');
        const rkey = match[2];
        return { collector: 'bluesky', key: assertSafeKey(`bsky-${actor}-${rkey}`) };
    }

    // 3. YouTube
    if (forced === 'youtube' || host === 'youtu.be' || host === 'youtube.com' || host.endsWith('.youtube.com')) {
        let videoId = null;
        if (host === 'youtu.be') {
            videoId = parsed.pathname.slice(1).split('/')[0] || null;
        } else if (parsed.pathname === '/watch') {
            videoId = parsed.searchParams.get('v');
        } else {
            const match = parsed.pathname.match(/^\/(shorts|embed|live)\/([^/]+)/);
            if (match) videoId = match[2];
        }
        if (!videoId || !/^[A-Za-z0-9_-]+$/.test(videoId)) {
            throw new Error(`Not a valid YouTube video URL: "${input}"`);
        }
        return { collector: 'youtube', key: assertSafeKey(`youtube-${videoId}`) };
    }

    // 4. X / Twitter / Community Archive
    if (forced === 'x' || forced === 'communityarchive' || host === 'x.com' || host === 'www.x.com' || host === 'twitter.com' || host === 'www.twitter.com') {
        const seg = parsed.pathname.split('/').filter(Boolean)[0];
        if (!seg) throw new Error(`Not a valid X account URL: "${input}"`);
        const handle = seg.replace(/^@/, '').toLowerCase();
        if (!/^[a-z0-9_]+$/.test(handle)) {
            throw new Error(`Invalid X handle "${handle}" in "${input}"`);
        }
        let suffix = '';
        if (options.from || options.to) {
            const from = options.from || '';
            const to = options.to || '';
            if (!DATE_RE.test(from) || !DATE_RE.test(to)) {
                throw new Error('Time window options "from" and "to" must be YYYY-MM-DD.');
            }
            suffix = `-${from}..${to}`;
        }
        return { collector: 'x', key: assertSafeKey(`x-${handle}${suffix}`) };
    }

    // 5. Substack (*.substack.com auto-detected, or custom domain with forced collector)
    if (forced === 'substack' || host.endsWith('.substack.com')) {
        if (host === 'substack.com' || host === 'www.substack.com') {
            throw new Error(`"${input}" is substack.com, not a publication host.`);
        }
        if (!host.includes('.')) {
            throw new Error(`Invalid Substack publication host: "${host}"`);
        }
        return { collector: 'substack', key: assertSafeKey(`substack-${host}`) };
    }

    throw new Error(`Unrecognized source URL: "${input}" (pass collector: "substack" for custom Substack domains).`);
}

export function collectedAtToFilename(isoString) {
    const d = new Date(isoString);
    if (Number.isNaN(d.getTime())) {
        throw new Error(`Invalid collectedAt timestamp: "${isoString}"`);
    }
    const normalized = d.toISOString().replace(/\.\d{3}Z$/, 'Z');
    return `${normalized.replaceAll(':', '-')}.json`;
}
