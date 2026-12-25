import test from 'node:test';
import assert from 'node:assert/strict';
import { threadToMessages as hnToMessages } from '../collectors/hackernews/threadToMessages.mjs';
import { threadToMessages as bskyToMessages } from '../collectors/bluesky/threadToMessages.mjs';
import { commentsToMessages as ytToMessages } from '../collectors/youtube/commentsToMessages.mjs';
import { htmlToText } from '../collectors/substack/htmlToText.mjs';
import { tweetsToMessages } from '../collectors/communityarchive/tweetsToMessages.mjs';
import { collect as collectSubstack } from '../collectors/substack/collect.mjs';
import { collect as collectCommunityArchive } from '../collectors/communityarchive/collect.mjs';

test('HN reparents surviving replies past deleted comments', () => {
    const itemsById = new Map([
        [1, { id: 1, type: 'story', by: 'alice', title: 'Root', text: 'Body', time: 1700000000, kids: [2] }],
        [2, { id: 2, type: 'comment', deleted: true, kids: [3] }],
        [3, { id: 3, type: 'comment', by: 'bob', text: 'Surviving reply', time: 1700000100 }],
    ]);
    const msgs = hnToMessages({ rootId: 1, itemsById });
    assert.equal(msgs.length, 2);
    assert.equal(msgs[1].parent, '1');
    assert.deepEqual(msgs[0].children, ['3']);
});

test('Bluesky flattens root and direct replies by default', () => {
    const thread = {
        post: { uri: 'at://did:plc:1/app.bsky.feed.post/a', author: { handle: 'alice.bsky.social' }, record: { text: 'root', createdAt: '2026-01-01T00:00:00Z' }, likeCount: 5 },
        replies: [{
            post: { uri: 'at://did:plc:2/app.bsky.feed.post/b', author: { handle: 'bob.bsky.social' }, record: { text: 'reply', createdAt: '2026-01-01T00:01:00Z' }, likeCount: 2 },
            replies: [{
                post: { uri: 'at://did:plc:3/app.bsky.feed.post/c', author: { handle: 'carol.bsky.social' }, record: { text: 'nested', createdAt: '2026-01-01T00:02:00Z' } },
            }],
        }],
    };
    const flat = bskyToMessages(thread);
    assert.equal(flat.length, 2);
    const full = bskyToMessages(thread, { includeNestedReplies: true });
    assert.equal(full.length, 3);
});

test('YouTube turns video into root message with top-level comments', () => {
    const msgs = ytToMessages({
        video: { id: 'abc', snippet: { channelTitle: 'Ch', title: 'Vid', publishedAt: '2026-01-01T00:00:00Z' } },
        threads: [{ comment: { id: 'c1', snippet: { authorDisplayName: 'u1', textOriginal: 'nice', publishedAt: '2026-01-01T00:05:00Z', likeCount: 3 } }, replies: [] }],
    });
    assert.equal(msgs.length, 2);
    assert.equal(msgs[1].parent, 'abc');
});

test('Substack htmlToText strips widgets and decodes entities', () => {
    const html = '<p>Hello &amp; welcome</p><div class="subscription-widget">Subscribe</div><p>Second&#8217;s line</p>';
    assert.equal(htmlToText(html), 'Hello & welcome\n\nSecond’s line');
});

test('Community Archive skips retweets by default and links in-batch replies', () => {
    const { messages, skipped } = tweetsToMessages([
        { tweet_id: '10', username: 'alice', full_text: 'root', created_at: '2026-01-01T00:00:00Z' },
        { tweet_id: '11', username: 'bob', full_text: 'reply', created_at: '2026-01-01T00:01:00Z', reply_to_tweet_id: '10' },
        { tweet_id: '12', username: 'bob', full_text: 'RT @alice: root', retweeted_tweet_id: '10' },
    ]);
    assert.equal(messages.length, 2);
    assert.equal(skipped.length, 1);
    assert.equal(messages[1].parent, '10');
    assert.deepEqual(messages[0].children, ['11']);
});

const jsonResponse = (body) => ({ ok: true, status: 200, headers: new Headers(), json: async () => body });

test('Substack marks a snapshot partial only when the limit cut it short', async (t) => {
    let nextCursor = null;
    t.mock.method(globalThis, 'fetch', async (url) => jsonResponse(String(url).includes('/archive?')
        ? { posts: [{ slug: 'a', audience: 'everyone' }], nextCursor }
        : { id: 1, slug: 'a', title: 'A', body_html: '<p>Hi</p>' }));
    const collect = () => collectSubstack({ url: 'https://x.substack.com', maxPosts: 1 });

    assert.equal((await collect()).context.report.complete, true);
    nextCursor = 'more';
    const { report } = (await collect()).context;
    assert.equal(report.complete, false);
    assert.equal(report.stoppedEarly, 'reached limit of 1');
});

test('Community Archive marks a snapshot partial only when the limit cut it short', async (t) => {
    t.mock.method(globalThis, 'fetch', async () => jsonResponse({
        data: ['1', '2'].map((tweet_id) => ({ tweet_id, username: 'alice', full_text: 'hi' })),
    }));
    const collect = (maxTweets) => collectCommunityArchive({ url: 'https://x.com/alice', apiKey: 'cak_test', maxTweets });

    assert.equal((await collect(2)).context.report.complete, true);
    const { context, messages } = await collect(1);
    assert.equal(messages.length, 1);
    assert.equal(context.report.complete, false);
    assert.equal(context.report.stoppedEarly, 'reached limit of 1');
});
