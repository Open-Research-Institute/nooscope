import { buildSnapshot, createMessage } from '../../lib/format.mjs';
import { createClient, parsePublication } from './api.mjs';
import { htmlToText } from './htmlToText.mjs';

const FREE_AUDIENCE = 'everyone';

export function postToMessage(post, host) {
    const body = htmlToText(post.body_html);
    const text = [post.title, post.subtitle, body].map((s) => (s || '').trim()).filter(Boolean).join('\n\n');
    return createMessage({
        id: String(post.id),
        author: post.publishedBylines?.[0]?.name || host,
        text,
        timestamp: post.post_date ?? null,
        metadata: {
            sourceUrl: post.canonical_url || `https://${host}/p/${post.slug}`,
            title: post.title || '',
            subtitle: post.subtitle || '',
            slug: post.slug,
            type: post.type,
            wordcount: post.wordcount ?? null,
            likes: post.reaction_count ?? 0,
            commentCount: post.comment_count ?? 0,
        },
    });
}

export async function collect({ url, maxPosts = Infinity, onLog, onProgress } = {}) {
    let host = parsePublication(url);
    const client = createClient({ onLog });
    const startedAt = new Date().toISOString();
    const messages = [];
    const skipped = [];
    let listed = 0;
    let cursor = null;
    let page = 0;

    onLog?.(`listing posts on ${host}...`);
    let firstPage;
    try {
        firstPage = await client.archivePage(host, null);
    } catch (err) {
        if (err.status !== 404 || host.startsWith('www.') || host.endsWith('.substack.com')) throw err;
        onLog?.(`${host} returned 404; trying www.${host}`);
        firstPage = await client.archivePage(`www.${host}`, null);
        host = `www.${host}`;
    }

    let stoppedEarly = null;
    const makeSnapshot = (reason) => {
        // Shallow-copy arrays so earlier checkpoints cannot drift out of sync.
        const messagesCopy = [...messages];
        const skippedCopy = [...skipped];
        const report = {
            startedAt,
            finishedAt: new Date().toISOString(),
            requests: client.requestCount,
            listed,
            kept: messagesCopy.length,
            skipped: skippedCopy,
            complete: !reason,
            ...(reason ? { stoppedEarly: reason } : {}),
        };
        return buildSnapshot(
            { collector: 'substack', source: `https://${host}`, report },
            messagesCopy,
        );
    };

    try {
        do {
            const { posts, nextCursor } = firstPage || await client.archivePage(host, cursor);
            firstPage = null;
            page++;
            listed += posts.length;
            onLog?.(`page ${page}: ${posts.length} posts (${listed} listed, ${messages.length} collected)`);

            for (const meta of posts) {
                if (messages.length >= maxPosts) {
                    stoppedEarly = `reached limit of ${maxPosts}`;
                    break;
                }
                if (meta.audience !== FREE_AUDIENCE) {
                    skipped.push({ slug: meta.slug, reason: `paid (${meta.audience})` });
                    continue;
                }
                const post = await client.post(host, meta.slug);
                if (!htmlToText(post.body_html)) {
                    skipped.push({ slug: meta.slug, reason: 'no text' });
                    continue;
                }
                messages.push(postToMessage(post, host));
                onLog?.(`${messages.length}: ${meta.title}`);
                onProgress?.(makeSnapshot('still running'), { pageDone: false });
            }
            cursor = nextCursor;
            if (cursor && messages.length < maxPosts) {
                onProgress?.(makeSnapshot('still running'), { pageDone: true });
            }
        } while (cursor && messages.length < maxPosts);
        if (cursor) stoppedEarly = `reached limit of ${maxPosts}`;
    } catch (err) {
        stoppedEarly = err.message;
    }

    return makeSnapshot(stoppedEarly);
}
