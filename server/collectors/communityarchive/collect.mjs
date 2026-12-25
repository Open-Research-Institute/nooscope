import { buildSnapshot } from '../../lib/format.mjs';
import { createClient } from './api.mjs';
import { tweetsToMessages } from './tweetsToMessages.mjs';

export function parseXHandle(url) {
    const parsed = new URL(url.trim());
    const seg = parsed.pathname.split('/').filter(Boolean)[0];
    if (!seg) throw new Error(`Not a valid X account URL: "${url}"`);
    return seg.replace(/^@/, '').toLowerCase();
}

export async function collect({
    url,
    apiKey = process.env.CA_API_KEY,
    from,
    to,
    maxTweets = Infinity,
    keepRetweets = false,
    onLog,
} = {}) {
    const account = parseXHandle(url);
    const client = createClient({ apiKey, onLog });
    const startedAt = new Date().toISOString();

    onLog?.(`fetching Community Archive tweets for @${account}...`);
    const { tweets, truncated } = await client.accountTweets(
        { account, since: from, until: to },
        { maxTweets },
    );

    const { messages, skipped } = tweetsToMessages(tweets, { keepRetweets });
    const report = {
        startedAt,
        finishedAt: new Date().toISOString(),
        requests: client.requestCount,
        fetched: tweets.length,
        kept: messages.length,
        skipped,
        complete: !truncated,
        ...(truncated ? { stoppedEarly: `reached limit of ${maxTweets}` } : {}),
    };

    return buildSnapshot(
        {
            collector: 'communityarchive',
            source: { account, url: `https://x.com/${account}`, ...(from ? { from } : {}), ...(to ? { to } : {}) },
            report,
        },
        messages,
    );
}
