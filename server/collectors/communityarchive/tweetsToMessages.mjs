import { createMessage } from '../../lib/format.mjs';

export function tweetIdOf(t) {
    return t?.tweet_id != null ? String(t.tweet_id) : '';
}

export function tweetUrl(t) {
    return `https://x.com/${t.username || 'i'}/status/${t.tweet_id}`;
}

export function skipReason(t, id, seen, { keepRetweets = false } = {}) {
    if (!id) return 'missing tweet_id';
    if (seen.has(id)) return 'duplicate tweet_id in batch';
    if (!keepRetweets && t.retweeted_tweet_id) return `retweet of ${t.retweeted_tweet_id}`;
    if (!t.full_text || !t.full_text.trim()) return 'empty full_text';
    return null;
}

export function tweetToMessage(t, id) {
    return createMessage({
        id,
        author: t.username ?? t.account_id ?? '',
        text: t.full_text,
        timestamp: t.created_at ?? null,
        metadata: {
            sourceUrl: tweetUrl(t),
            likes: t.favorite_count ?? 0,
            retweets: t.retweet_count ?? 0,
            ...(t.reply_to_tweet_id ? { replyToTweetId: t.reply_to_tweet_id } : {}),
            ...(t.reply_to_username ? { replyToUsername: t.reply_to_username } : {}),
            ...(t.conversation_id ? { conversationId: t.conversation_id } : {}),
            ...(t.quoted_tweet_id ? { quotedTweetId: t.quoted_tweet_id } : {}),
            urls: (t.urls || []).map((u) => u.expanded_url || u.url).filter(Boolean),
            ...(t.account_id ? { accountId: t.account_id } : {}),
        },
    });
}

export function tweetsToMessages(tweets, { keepRetweets = false } = {}) {
    const messages = [];
    const skipped = [];
    const seen = new Set();

    for (const t of tweets) {
        const id = tweetIdOf(t);
        const reason = skipReason(t, id, seen, { keepRetweets });
        if (reason) {
            skipped.push({ tweetId: id || null, reason });
            continue;
        }
        seen.add(id);
        messages.push(tweetToMessage(t, id));
    }

    const byId = new Map(messages.map((m) => [m.id, m]));
    for (const m of messages) {
        const parentId = m.metadata?.replyToTweetId;
        if (!parentId || !byId.has(parentId)) continue;
        m.parent = parentId;
        const parent = byId.get(parentId);
        (parent.children ||= []).push(m.id);
    }

    return { messages, skipped };
}
