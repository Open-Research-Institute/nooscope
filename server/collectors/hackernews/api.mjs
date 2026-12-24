const API_BASE = 'https://hacker-news.firebaseio.com/v0';
const CONCURRENCY = 20;

export function parseHackerNewsUrl(url) {
    let parsed;
    try {
        parsed = new URL(url.trim());
    } catch {
        throw new Error('Not a recognizable Hacker News URL');
    }
    if (!parsed.hostname.endsWith('ycombinator.com')) {
        throw new Error('Not a recognizable Hacker News URL (expected news.ycombinator.com/item?id=...)');
    }
    const id = parsed.searchParams.get('id');
    if (!id || !/^\d+$/.test(id)) throw new Error('Not a recognizable Hacker News URL (expected .../item?id=<id>)');
    return id;
}

async function fetchItem(id) {
    const res = await fetch(`${API_BASE}/item/${id}.json`);
    if (!res.ok) throw new Error(`Hacker News API error (${res.status}) fetching item ${id}`);
    return res.json();
}

async function mapWithConcurrency(items, limit, fn) {
    const results = new Array(items.length);
    let next = 0;
    async function worker() {
        while (next < items.length) {
            const i = next++;
            results[i] = await fn(items[i]);
        }
    }
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
    return results;
}

export async function fetchThreadForUrl(url, onLog) {
    const rootId = Number(parseHackerNewsUrl(url));
    const itemsById = new Map();
    let frontier = [rootId];
    let fetched = 0;

    while (frontier.length > 0) {
        const items = await mapWithConcurrency(frontier, CONCURRENCY, async (id) => {
            const item = await fetchItem(id);
            fetched++;
            if (fetched % 25 === 0) onLog?.(`fetched ${fetched} HN items...`);
            return item;
        });

        frontier = [];
        for (const item of items) {
            if (!item) continue;
            itemsById.set(item.id, item);
            if (item.kids) frontier.push(...item.kids);
        }
    }

    onLog?.(`done: ${itemsById.size} HN items.`);
    return { rootId, itemsById };
}
