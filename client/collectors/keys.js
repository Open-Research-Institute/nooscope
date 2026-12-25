// Independent browser implementation of url -> source key (docs/spec.md v0.2).
// Tested against docs/source-keys.test.json.

const SAFE_KEY_RE = /^[a-z0-9][a-zA-Z0-9._-]*$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function assertSafeKey(key) {
    if (!SAFE_KEY_RE.test(key) || (key.includes('..') && !/^\S+-\d{4}-\d{2}-\d{2}\.\.\d{4}-\d{2}-\d{2}$/.test(key))) {
        throw new Error(`Derived source key "${key}" is not filesystem-safe.`);
    }
    return key;
}

export function sourceKeyFromUrl(input, options = {}) {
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

    const host = parsed.hostname.toLowerCase();
    const forced = options.collector ? String(options.collector).toLowerCase() : null;

    if (forced === 'hackernews' || host === 'news.ycombinator.com' || host.endsWith('.ycombinator.com')) {
        const id = parsed.searchParams.get('id');
        if (!id || !/^\d+$/.test(id)) throw new Error(`Not a valid Hacker News item URL: "${input}"`);
        return { collector: 'hackernews', key: assertSafeKey(`hn-${id}`) };
    }

    if (forced === 'bluesky' || host === 'bsky.app' || host.endsWith('.bsky.app')) {
        const match = parsed.pathname.match(/^\/profile\/([^/]+)\/post\/([^/]+)\/?$/);
        if (!match) throw new Error(`Not a valid Bluesky post URL: "${input}"`);
        const actor = match[1].toLowerCase().replaceAll(':', '_');
        return { collector: 'bluesky', key: assertSafeKey(`bsky-${actor}-${match[2]}`) };
    }

    if (forced === 'youtube' || host === 'youtu.be' || host === 'youtube.com' || host.endsWith('.youtube.com')) {
        let videoId = null;
        if (host === 'youtu.be') videoId = parsed.pathname.slice(1).split('/')[0] || null;
        else if (parsed.pathname === '/watch') videoId = parsed.searchParams.get('v');
        else {
            const match = parsed.pathname.match(/^\/(shorts|embed|live)\/([^/]+)/);
            if (match) videoId = match[2];
        }
        if (!videoId || !/^[A-Za-z0-9_-]+$/.test(videoId)) throw new Error(`Not a valid YouTube video URL: "${input}"`);
        return { collector: 'youtube', key: assertSafeKey(`youtube-${videoId}`) };
    }

    if (forced === 'x' || forced === 'communityarchive' || host === 'x.com' || host === 'www.x.com' || host === 'twitter.com' || host === 'www.twitter.com') {
        const seg = parsed.pathname.split('/').filter(Boolean)[0];
        if (!seg) throw new Error(`Not a valid X account URL: "${input}"`);
        const handle = seg.replace(/^@/, '').toLowerCase();
        if (!/^[a-z0-9_]+$/.test(handle)) throw new Error(`Invalid X handle "${handle}"`);
        let suffix = '';
        if (options.from || options.to) {
            if (!DATE_RE.test(options.from || '') || !DATE_RE.test(options.to || '')) {
                throw new Error('Time window options "from" and "to" must be YYYY-MM-DD.');
            }
            suffix = `-${options.from}..${options.to}`;
        }
        return { collector: 'x', key: assertSafeKey(`x-${handle}${suffix}`) };
    }

    if (forced === 'substack' || host.endsWith('.substack.com')) {
        if (host === 'substack.com' || host === 'www.substack.com') {
            throw new Error(`"${input}" is substack.com, not a publication host.`);
        }
        if (!host.includes('.')) throw new Error(`Invalid Substack host: "${host}"`);
        return { collector: 'substack', key: assertSafeKey(`substack-${host}`) };
    }

    throw new Error(`Unrecognized source URL: "${input}"`);
}
