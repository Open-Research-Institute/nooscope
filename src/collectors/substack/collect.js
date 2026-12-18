// The whole Substack collector without the saving: list every post of one publication, page by
// page, fetch each free post's text, reshape into spec messages, and report what was skipped.
// Runs in Node (scripts/collect-substack.mjs saves the result) and in the browser (through a relay).
import { createClient, parsePublication } from './api.js';
import { htmlToText } from './htmlToText.js';
import { createContext, createMessage } from '../../shared/message-format.js';

// Only posts anyone can read in full are collected. Everything else (only_paid, founding, ...)
// would give a preview, not the essay.
const FREE_AUDIENCE = 'everyone';

// One essay → one message. The text is the title, the subtitle and the body, so the meaning the
// author put in the headline is part of what gets embedded.
export function postToMessage(post, host) {
    const body = htmlToText(post.body_html);
    const text = [post.title, post.subtitle, body].map((s) => (s || '').trim()).filter(Boolean).join('\n\n');
    return createMessage({
        id: String(post.id),
        author: post.publishedBylines?.[0]?.name || host,
        text,
        timestamp: post.post_date,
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

/**
 * publication: anything parsePublication accepts (host, URL, or a post link)
 * via:         a relay base URL (browser), or nothing (Node calls Substack directly)
 * maxPosts:    stop after this many free posts (default: all of them)
 * onProgress:  called after every essay with (exportData so far, { pageDone }); pageDone is true
 *              at the end of each page of the list. A caller that saves to disk can save then,
 *              so a run that dies part-way (power cut, killed) leaves its essays behind.
 * Returns { exportData: { context, messages, report }, summary }.
 */
export async function collect({ publication, via, maxPosts = Infinity, onLog, onProgress } = {}) {
    let host = parsePublication(publication);
    const client = createClient({ via, onLog });
    const startedAt = new Date().toISOString();
    const messages = [];
    const skipped = [];
    let listed = 0;
    let cursor = null;
    let page = 0;

    onLog?.(`listing posts on ${host}...`);
    // A bare custom domain (example.com) can redirect its pages to www., but its API answers
    // 404 there. So the first page is tried on www. too before giving up.
    let firstPage;
    try {
        firstPage = await client.archivePage(host, null);
    } catch (err) {
        if (err.status !== 404 || host.startsWith('www.') || host.endsWith('.substack.com')) throw err;
        onLog?.(`${host} has no post list; trying www.${host}`);
        firstPage = await client.archivePage(`www.${host}`, null);
        host = `www.${host}`;
    }
    // If the run has to stop part-way (the site keeps refusing, the connection keeps dropping),
    // what was collected is kept: the report says where and why it stopped, and the caller
    // decides what to do with an incomplete batch.
    let stoppedEarly = null;
    // The batch as it stands. While the run is going, report.complete is false and stoppedEarly
    // says so, so a file saved from a snapshot can never pass for a finished run. Copy messages
    // and skipped so later iterations cannot mutate an earlier checkpoint out of sync with its counts.
    const snapshot = (reason) => {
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
        const source = { publication: host, url: `https://${host}` };
        return { context: createContext({ collector: 'substack', source }), messages: messagesCopy, report };
    };
    const RUNNING = 'still running: this is a checkpoint, not a finished run';
    try {
        do {
            const { posts, nextCursor } = firstPage || await client.archivePage(host, cursor);
            firstPage = null;
            page++;
            listed += posts.length;
            onLog?.(`page ${page}: ${posts.length} posts (${listed} listed, ${messages.length} collected)`);

            for (const meta of posts) {
                if (messages.length >= maxPosts) break;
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
                onProgress?.(snapshot(RUNNING), { pageDone: false });
            }
            cursor = nextCursor;
            if (cursor && messages.length < maxPosts) onProgress?.(snapshot(RUNNING), { pageDone: true });
        } while (cursor && messages.length < maxPosts);
    } catch (err) {
        stoppedEarly = err.message;
    }

    const exportData = snapshot(stoppedEarly);
    return { exportData, summary: summarize(exportData.report) };
}

export function summarize(report) {
    const skippedByReason = {};
    for (const s of report.skipped) {
        const key = s.reason.startsWith('paid') ? 'paid' : s.reason;
        skippedByReason[key] = (skippedByReason[key] || 0) + 1;
    }
    const { listed, kept, requests, complete, stoppedEarly } = report;
    return { listed, kept, skipped: report.skipped.length, skippedByReason, requests, complete, stoppedEarly };
}
