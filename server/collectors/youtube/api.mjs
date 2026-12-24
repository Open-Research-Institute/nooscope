const API_BASE = 'https://www.googleapis.com/youtube/v3';

export function parseYoutubeVideoUrl(url) {
    let parsed;
    try {
        parsed = new URL(url.trim());
    } catch {
        throw new Error('Not a recognizable YouTube URL');
    }
    if (parsed.hostname.endsWith('youtu.be')) {
        const id = parsed.pathname.slice(1).split('/')[0];
        if (id) return id;
    }
    if (parsed.hostname.endsWith('youtube.com')) {
        if (parsed.pathname === '/watch') {
            const id = parsed.searchParams.get('v');
            if (id) return id;
        }
        const match = parsed.pathname.match(/^\/(shorts|embed|live)\/([^/?#]+)/);
        if (match) return match[2];
    }
    throw new Error('Not a recognizable YouTube URL (expected youtube.com/watch, youtu.be, shorts, embed, or live)');
}

async function apiFetch(endpoint, params, apiKey) {
    const url = new URL(`${API_BASE}/${endpoint}`);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    url.searchParams.set('key', apiKey);
    const res = await fetch(url);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error?.message || `YouTube API error (${res.status})`);
    return data;
}

export async function fetchAllCommentsForVideo(videoId, apiKey, { includeReplies = false, onLog } = {}) {
    if (!apiKey) throw new Error('YouTube collector requires YOUTUBE_API_KEY.');

    onLog?.(`fetching YouTube video ${videoId}...`);
    const videoData = await apiFetch('videos', { part: 'snippet', id: videoId }, apiKey);
    const video = videoData.items?.[0];
    if (!video) throw new Error(`No YouTube video found for id "${videoId}"`);

    const rawThreads = [];
    let pageToken;
    do {
        const data = await apiFetch('commentThreads', {
            part: 'snippet,replies',
            videoId,
            maxResults: 100,
            ...(pageToken ? { pageToken } : {}),
        }, apiKey);
        rawThreads.push(...(data.items || []));
        pageToken = data.nextPageToken;
        onLog?.(`fetched ${rawThreads.length} YouTube comment threads${pageToken ? '...' : '.'}`);
    } while (pageToken);

    const threads = [];
    for (const thread of rawThreads) {
        const comment = thread.snippet.topLevelComment;
        let replies = [];
        if (includeReplies) {
            const total = thread.snippet.totalReplyCount ?? 0;
            const inline = thread.replies?.comments ?? [];
            replies = inline;
            if (inline.length < total) {
                const full = [];
                let replyToken;
                do {
                    const data = await apiFetch('comments', {
                        part: 'snippet',
                        parentId: comment.id,
                        maxResults: 100,
                        ...(replyToken ? { pageToken: replyToken } : {}),
                    }, apiKey);
                    full.push(...(data.items || []));
                    replyToken = data.nextPageToken;
                } while (replyToken);
                replies = full;
            }
        }
        threads.push({ comment, replies });
    }

    return { video, threads };
}
