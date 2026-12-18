// Pure parser for X (Twitter) GraphQL responses → Noöscope Contract 1 messages.
//
// No browser or DOM code lives here, so the exact same parser works inside the bookmarklet
// (src/collectors/twitter/scraper.js), unit tests, and any future CLI collector.
//
// Supports both X's current Relay GraphQL shape (`details.full_text`, `details.created_at_ms`,
// `counts.favorite_count`, `reply_to_results.rest_id`, `url_entities`, `user.core.screen_name`)
// and the classic `legacy.*` GraphQL shape (`legacy.full_text`, `legacy.created_at`,
// `legacy.favorite_count`, `legacy.in_reply_to_status_id_str`, `legacy.entities.urls`).

import { createMessage } from '../../shared/message-format.js';

const GRAPHQL_PATH_RE = /\/graphql\/[^/?]+\/[^/?]+/;

/** True for X GraphQL operation URLs (both api.x.com/graphql/... and x.com/i/api/graphql/...). */
export function isGraphQLUrl(url) {
    if (typeof url !== 'string') return false;
    if (!GRAPHQL_PATH_RE.test(url)) return false;
    // Skip telemetry/noise endpoints under /1.1/graphql/
    if (url.includes('/1.1/graphql/')) return false;
    return true;
}

/** Extract the numeric tweet id from an x.com or twitter.com status URL, or null. */
export function statusIdFromUrl(url) {
    if (typeof url !== 'string') return null;
    const match = url.match(/\/status\/(\d+)/);
    return match ? match[1] : null;
}

function toIsoTimestamp(tweet) {
    const ms = tweet.details?.created_at_ms;
    if (ms != null && Number.isFinite(Number(ms))) {
        const d = new Date(Number(ms));
        if (!Number.isNaN(d.getTime())) return d.toISOString();
    }
    const raw = tweet.legacy?.created_at;
    if (typeof raw === 'string' && raw) {
        const d = new Date(raw);
        if (!Number.isNaN(d.getTime())) return d.toISOString();
    }
    return '';
}

function extractUrls(tweet) {
    const groups = [
        tweet.note_tweet?.note_tweet_results?.result?.entity_set?.urls,
        tweet.url_entities,
        tweet.legacy?.entities?.urls,
    ];
    const seen = new Set();
    const out = [];
    for (const list of groups) {
        if (!Array.isArray(list)) continue;
        for (const item of list) {
            const href = item?.expanded_url || item?.url;
            if (typeof href === 'string' && href && !seen.has(href)) {
                seen.add(href);
                out.push(href);
            }
        }
    }
    return out;
}

function decodeTwitterEntities(text) {
    return text.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
}

function extractText(tweet) {
    const noteText = tweet.note_tweet?.note_tweet_results?.result?.text;
    if (typeof noteText === 'string' && noteText.trim()) return decodeTwitterEntities(noteText);
    if (typeof tweet.details?.full_text === 'string') return decodeTwitterEntities(tweet.details.full_text);
    if (typeof tweet.legacy?.full_text === 'string') return decodeTwitterEntities(tweet.legacy.full_text);
    return '';
}

/** Unwrap TweetResults / TweetWithVisibilityResults down to the core Tweet object, or null. */
export function unwrapTweet(node) {
    let cur = node;
    for (let depth = 0; depth < 4 && cur && typeof cur === 'object'; depth++) {
        if (cur.__typename === 'TweetTombstone' || cur.__typename === 'TweetUnavailable') return null;
        if (cur.result && typeof cur.result === 'object') { cur = cur.result; continue; }
        if (cur.__typename === 'TweetWithVisibilityResults' && cur.tweet) { cur = cur.tweet; continue; }
        if (cur.tweet && typeof cur.tweet === 'object' && !cur.details && !cur.legacy) { cur = cur.tweet; continue; }
        break;
    }
    if (!cur || typeof cur !== 'object') return null;
    if (!cur.rest_id && !cur.legacy?.id_str) return null;
    if (!cur.details && !cur.legacy && !cur.note_tweet) return null;
    return cur;
}

/** Convert one unwrapped GraphQL Tweet object into a normalized record, or null if unusable. */
export function parseTweet(raw) {
    const tweet = unwrapTweet(raw);
    if (!tweet) return null;

    const id = String(tweet.rest_id || tweet.legacy?.id_str || '').trim();
    if (!id) return null;

    const user = tweet.core?.user_results?.result || null;
    const author = String(user?.core?.screen_name || user?.legacy?.screen_name || '').trim();
    const text = extractText(tweet);
    if (!author || !text.trim()) return null;

    const replyToTweetId = tweet.reply_to_results?.rest_id
        || tweet.legacy?.in_reply_to_status_id_str
        || null;
    const conversationId = tweet.legacy?.conversation_id_str
        || tweet.conversation_id_str
        || null;
    const quotedTweetId = tweet.quoted_tweet_results?.rest_id
        || tweet.quoted_tweet_results?.result?.rest_id
        || tweet.quoted_tweet_results?.result?.tweet?.rest_id
        || tweet.quoted_status_result?.rest_id
        || tweet.quoted_status_result?.result?.rest_id
        || tweet.quoted_status_result?.result?.tweet?.rest_id
        || tweet.legacy?.quoted_status_id_str
        || null;

    const likes = Number(tweet.counts?.favorite_count ?? tweet.legacy?.favorite_count ?? 0) || 0;
    const replies = tweet.counts?.reply_count ?? tweet.legacy?.reply_count;
    const retweets = tweet.counts?.retweet_count ?? tweet.legacy?.retweet_count;
    const quotes = tweet.counts?.quote_count ?? tweet.legacy?.quote_count;
    const bookmarks = tweet.counts?.bookmark_count ?? tweet.legacy?.bookmark_count;

    const profilePic = user?.avatar?.image_url || user?.legacy?.profile_image_url_https || '';
    const isRetweet = Boolean(tweet.legacy?.retweeted_status_result) || text.startsWith('RT @');

    return {
        id,
        author,
        text,
        timestamp: toIsoTimestamp(tweet),
        replyToTweetId: replyToTweetId ? String(replyToTweetId) : null,
        conversationId: conversationId ? String(conversationId) : null,
        quotedTweetId: quotedTweetId ? String(quotedTweetId) : null,
        likes,
        replies: replies != null ? Number(replies) : null,
        retweets: retweets != null ? Number(retweets) : null,
        quotes: quotes != null ? Number(quotes) : null,
        bookmarks: bookmarks != null ? Number(bookmarks) : null,
        urls: extractUrls(tweet),
        profilePic,
        sourceUrl: `https://x.com/${author}/status/${id}`,
        isRetweet,
        source: 'graphql',
    };
}

function isPromotedContainer(node) {
    if (!node || typeof node !== 'object') return false;
    if (node.promotedMetadata || node.promoted_metadata) return true;
    if (node.display_type === 'Promoted' || node.tweetDisplayType === 'Promoted') return true;
    if (typeof node.entryId === 'string' && node.entryId.startsWith('promoted-')) return true;
    return false;
}

/**
 * Walk any X GraphQL response payload (TweetDetail, UserTweets, HomeLatestTimelineQuery,
 * SearchTimeline, Bookmarks, ListLatestTweetsTimeline, TweetResultByRestId, etc.) and
 * return every non-promoted tweet record found.
 *
 * Quoted tweets are NOT emitted as standalone replies (their id is kept in `quotedTweetId`
 * on the quoting tweet instead).
 */
export function extractTweetsFromPayload(payload) {
    const tweets = [];
    let promotedSkipped = 0;

    function walk(node) {
        if (!node || typeof node !== 'object') return;
        if (Array.isArray(node)) {
            for (const item of node) walk(item);
            return;
        }
        if (isPromotedContainer(node)) {
            promotedSkipped++;
            return;
        }

        // TimelineTweet item (TweetDetail / Home / Profile / Search / Bookmarks / Lists / Communities).
        if (node.__typename === 'TimelineTweet' && node.tweet_results) {
            const parsed = parseTweet(node.tweet_results);
            if (parsed) tweets.push(parsed);
            return;
        }
        // Single-tweet lookup fields can appear alongside a full conversation timeline on `data`
        // (e.g. `tweet_result_by_rest_id` + `threaded_conversation_with_injections_v2`), so parse
        // them here and keep walking sibling keys.
        if (node.tweet_result_by_rest_id) {
            const parsed = parseTweet(node.tweet_result_by_rest_id);
            if (parsed) tweets.push(parsed);
        }
        if (node.tweetResult) {
            const parsed = parseTweet(node.tweetResult);
            if (parsed) tweets.push(parsed);
        }

        for (const [key, value] of Object.entries(node)) {
            if (
                key === 'quoted_status_result'
                || key === 'quoted_tweet_results'
                || key === 'retweeted_status_result'
                || key === 'reply_to_results'
                || key === 'tweet_result_by_rest_id'
                || key === 'tweetResult'
            ) continue;
            walk(value);
        }
    }

    walk(payload);
    return { tweets, promotedSkipped };
}

/**
 * X's SSR pages stream initial GraphQL responses (including the focal tweet and first ~35 replies)
 * inside inline `<script>` chunks as double-quoted JSON strings (`"{\"data\":...}"`), which React
 * removes from the DOM after hydration. Re-fetching the current page HTML and extracting those
 * embedded GraphQL payloads captures the initial thread with full IDs and reply links.
 */
export function extractGraphQLPayloadsFromHtml(html) {
    if (typeof html !== 'string' || !html) return [];
    const payloads = [];
    const marker = '"{\\"data\\":';
    let pos = 0;

    while (true) {
        const start = html.indexOf(marker, pos);
        if (start === -1) break;

        let i = start + 1;
        let escaped = false;
        while (i < html.length) {
            const ch = html[i];
            if (escaped) escaped = false;
            else if (ch === '\\') escaped = true;
            else if (ch === '"') break;
            i++;
        }
        if (i >= html.length) break;

        const literal = html.slice(start, i + 1);
        pos = i + 1;
        try {
            const inner = JSON.parse(literal);
            if (typeof inner === 'string') {
                const obj = JSON.parse(inner);
                if (obj && typeof obj === 'object' && obj.data) payloads.push(obj);
            }
        } catch {
            // Skip non-JSON fragments and continue scanning.
        }
    }

    return payloads;
}

/**
 * Turn collected tweet records (GraphQL and/or DOM fallback) into standard Contract 1 messages
 * with linked parent/children threading and a summary report.
 */
export function buildTwitterMessages(records, { pageType, rootId, filterAuthor, promotedSkipped = 0 } = {}) {
    const byId = new Map();
    const skipped = [];
    const authorFilter = filterAuthor ? filterAuthor.toLowerCase() : null;

    for (const rec of records) {
        if (!rec || !rec.id) continue;
        if (authorFilter && rec.author?.toLowerCase() !== authorFilter) {
            skipped.push({ id: rec.id, reason: 'other author' });
            continue;
        }
        const existing = byId.get(rec.id);
        // Always prefer GraphQL data over a DOM fallback record for the same tweet id.
        if (!existing || (existing.source !== 'graphql' && rec.source === 'graphql')) {
            byId.set(rec.id, rec);
        }
    }

    const messageMap = new Map();
    let fromGraphQL = 0;
    let fromDomFallback = 0;

    for (const rec of byId.values()) {
        if (rec.source === 'graphql') fromGraphQL++;
        else fromDomFallback++;

        // True parent link: use GraphQL's replyToTweetId when the parent is in this batch.
        // Only fall back to rootId for DOM-scraped replies on a single-post page where no
        // replyToTweetId was available.
        let parent;
        if (rec.replyToTweetId && byId.has(rec.replyToTweetId) && rec.replyToTweetId !== rec.id) {
            parent = rec.replyToTweetId;
        } else if (!rec.replyToTweetId && rec.source !== 'graphql' && pageType === 'post' && rootId && rec.id !== rootId) {
            parent = rootId;
        }

        const metadata = {
            likes: rec.likes || 0,
            ...(rec.profilePic ? { profilePic: rec.profilePic } : {}),
            ...(rec.sourceUrl ? { sourceUrl: rec.sourceUrl } : {}),
            ...(rec.replyToTweetId ? { replyToTweetId: rec.replyToTweetId } : {}),
            ...(rec.conversationId ? { conversationId: rec.conversationId } : {}),
            ...(rec.quotedTweetId ? { quotedTweetId: rec.quotedTweetId } : {}),
            ...(rec.urls?.length ? { urls: rec.urls } : {}),
            ...(rec.replies != null ? { replyCount: rec.replies } : {}),
            ...(rec.retweets != null ? { retweetCount: rec.retweets } : {}),
        };

        messageMap.set(rec.id, createMessage({
            id: rec.id,
            author: rec.author,
            text: rec.text,
            timestamp: rec.timestamp,
            parent,
            metadata,
        }));
    }

    // Second pass: populate `children` on each parent message present in the batch.
    let threaded = 0;
    for (const message of messageMap.values()) {
        if (message.parent && messageMap.has(message.parent)) {
            const parentMessage = messageMap.get(message.parent);
            (parentMessage.children ??= []).push(message.id);
            threaded++;
        }
    }

    const messages = Array.from(messageMap.values());
    return {
        messages,
        report: {
            kept: messages.length,
            fromGraphQL,
            fromDomFallback,
            threaded,
            promotedSkipped,
            skipped,
        },
    };
}
