import test from 'node:test';
import assert from 'node:assert/strict';
import { createContext } from '../shared/message-format.js';
import {
    isGraphQLUrl,
    statusIdFromUrl,
    extractTweetsFromPayload,
    extractGraphQLPayloadsFromHtml,
    buildTwitterMessages,
} from '../collectors/twitter/graphqlToMessages.js';

// Helper to construct a realistic 2026 X Relay TweetDetail TimelineTweet entry.
function relayTweetEntry({
    id,
    author,
    text,
    createdAtMs = 1797607550000,
    replyToId = null,
    conversationId = '100',
    likes = 0,
    replies = 0,
    retweets = 0,
    urls = [],
    noteText = null,
    quotedTweet = null,
    visibilityWrapped = false,
    promoted = false,
}) {
    const tweet = {
        __typename: 'Tweet',
        rest_id: id,
        core: {
            user_results: {
                result: {
                    __typename: 'User',
                    core: { name: author, screen_name: author },
                    avatar: { image_url: `https://pbs.twimg.com/${author}.jpg` },
                },
            },
        },
        counts: { favorite_count: likes, reply_count: replies, retweet_count: retweets },
        details: { created_at_ms: createdAtMs, full_text: text },
        legacy: { conversation_id_str: conversationId, entities: {} },
        url_entities: urls.map((u) => ({ __typename: 'UrlsEntity', expanded_url: u, url: 'https://t.co/short' })),
        ...(replyToId ? { reply_to_results: { __typename: 'TweetResults', rest_id: replyToId } } : {}),
        ...(noteText ? { note_tweet: { note_tweet_results: { result: { text: noteText } } } } : {}),
        ...(quotedTweet ? { quoted_status_result: { result: quotedTweet } } : {}),
    };

    const result = visibilityWrapped
        ? { __typename: 'TweetWithVisibilityResults', tweet }
        : tweet;

    return {
        entryId: promoted ? `promoted-tweet-${id}` : `tweet-${id}`,
        content: {
            __typename: 'TimelineTimelineItem',
            itemContent: {
                __typename: 'TimelineTweet',
                ...(promoted ? { promotedMetadata: { impressionId: 'ad-1' } } : {}),
                tweet_results: { result },
            },
        },
    };
}

test('isGraphQLUrl matches api.x.com and /i/api/graphql endpoints and skips telemetry', () => {
    assert.equal(isGraphQLUrl('https://api.x.com/graphql/BefcKTJ8/TweetDetail?variables={}'), true);
    assert.equal(isGraphQLUrl('https://x.com/i/api/graphql/abc123/UserTweets'), true);
    assert.equal(isGraphQLUrl('/i/api/graphql/abc123/SearchTimeline'), true);

    assert.equal(isGraphQLUrl('https://api.x.com/1.1/graphql/viewer_context.json'), false);
    assert.equal(isGraphQLUrl('https://api.x.com/1.1/flow/timeline.json'), false);
    assert.equal(isGraphQLUrl('https://x.com/home'), false);
    assert.equal(isGraphQLUrl(null), false);
});

test('statusIdFromUrl extracts numeric tweet ids', () => {
    assert.equal(statusIdFromUrl('https://x.com/alice/status/2096923006958182542'), '2096923006958182542');
    assert.equal(statusIdFromUrl('/bob/status/12345?s=20'), '12345');
    assert.equal(statusIdFromUrl('https://x.com/home'), null);
});

test('extracts nested 2026 Relay reply tree, full note_tweet text, URLs, and skips ads/quoted tweets', () => {
    const quoted = {
        __typename: 'Tweet',
        rest_id: '999',
        core: { user_results: { result: { core: { screen_name: 'quoted_user' } } } },
        details: { created_at_ms: 1797600000000, full_text: 'Original quoted post' },
        counts: { favorite_count: 1 },
        legacy: { conversation_id_str: '999' },
    };

    const payload = {
        data: {
            threaded_conversation_with_injections_v2: {
                instructions: [{
                    __typename: 'TimelineAddEntries',
                    entries: [
                        relayTweetEntry({
                            id: '100',
                            author: 'alice',
                            text: 'Truncated preview...',
                            noteText: 'Full untruncated long-form essay text on X.',
                            likes: 42,
                            urls: ['https://openresearchinstitute.org/nooscope'],
                            visibilityWrapped: true,
                        }),
                        relayTweetEntry({
                            id: '101',
                            author: 'bob',
                            text: '@alice Good point',
                            replyToId: '100',
                            likes: 5,
                            quotedTweet: quoted,
                        }),
                        relayTweetEntry({
                            id: '102',
                            author: 'carol',
                            text: '@bob Replying specifically to Bob, not Alice!',
                            replyToId: '101',
                            likes: 9,
                        }),
                        relayTweetEntry({
                            id: '103',
                            author: 'dave',
                            text: 'Reply to missing parent outside batch',
                            replyToId: '888888',
                        }),
                        relayTweetEntry({
                            id: '777',
                            author: 'sponsor',
                            text: 'Buy something',
                            promoted: true,
                        }),
                        {
                            entryId: 'tombstone-1',
                            content: {
                                itemContent: {
                                    __typename: 'TimelineTweet',
                                    tweet_results: { result: { __typename: 'TweetTombstone' } },
                                },
                            },
                        },
                    ],
                }],
            },
        },
    };

    const { tweets, promotedSkipped } = extractTweetsFromPayload(payload);
    assert.equal(promotedSkipped, 1);
    // 4 real tweets: ad skipped, tombstone skipped, quoted tweet NOT emitted as a top-level reply.
    assert.equal(tweets.length, 4);

    const { messages, report } = buildTwitterMessages(tweets, {
        pageType: 'post',
        rootId: '100',
        promotedSkipped,
    });

    assert.equal(report.kept, 4);
    assert.equal(report.fromGraphQL, 4);
    assert.equal(report.fromDomFallback, 0);
    assert.equal(report.threaded, 2); // 101 -> 100 and 102 -> 101
    assert.equal(report.promotedSkipped, 1);

    const byId = new Map(messages.map((m) => [m.id, m]));
    assert.equal(byId.get('100').text, 'Full untruncated long-form essay text on X.');
    assert.deepEqual(byId.get('100').metadata.urls, ['https://openresearchinstitute.org/nooscope']);
    assert.deepEqual(byId.get('100').children, ['101']);

    // True nested threading: 102's parent is 101 (Bob), NOT 100 (Alice).
    assert.equal(byId.get('101').parent, '100');
    assert.deepEqual(byId.get('101').children, ['102']);
    assert.equal(byId.get('101').metadata.quotedTweetId, '999');

    assert.equal(byId.get('102').parent, '101');
    assert.equal(byId.get('102').metadata.replyToTweetId, '101');

    // Missing parent outside batch: parent omitted, replyToTweetId preserved in metadata.
    assert.equal(byId.get('103').parent, undefined);
    assert.equal(byId.get('103').metadata.replyToTweetId, '888888');

    // Spec v0.2 snapshot shape check: context has collector + collectedAt, every message has id and valid parent ref.
    const exportData = { context: createContext({ collector: 'twitter', source: { type: 'post' } }), messages, report };
    assert.equal(exportData.context.collector, 'twitter');
    assert.ok(exportData.context.collectedAt);
    const idSet = new Set(exportData.messages.map((m) => m.id));
    for (const m of exportData.messages) {
        assert.ok(m.id);
        if (m.parent) assert.ok(idSet.has(m.parent), `parent ${m.parent} must exist in batch`);
    }
});

test('supports classic legacy.* GraphQL shape and upgrades DOM fallback records when GraphQL arrives', () => {
    const classicPayload = {
        data: {
            tweetResult: {
                result: {
                    __typename: 'Tweet',
                    rest_id: '200',
                    core: {
                        user_results: {
                            result: {
                                legacy: {
                                    screen_name: 'legacy_user',
                                    profile_image_url_https: 'https://pbs.twimg.com/legacy.jpg',
                                },
                            },
                        },
                    },
                    legacy: {
                        id_str: '200',
                        full_text: 'Full classic GraphQL text https://t.co/xyz',
                        created_at: 'Fri Dec 18 12:00:00 +0000 2026',
                        favorite_count: 15,
                        in_reply_to_status_id_str: '199',
                        conversation_id_str: '199',
                        entities: { urls: [{ expanded_url: 'https://example.org/essay' }] },
                    },
                },
            },
        },
    };

    const { tweets: gqlTweets } = extractTweetsFromPayload(classicPayload);
    assert.equal(gqlTweets.length, 1);

    const domRoot = {
        id: '199',
        author: 'root_user',
        text: 'Root tweet seen from DOM before clicking bookmarklet',
        timestamp: '2026-12-18T11:59:00.000Z',
        replyToTweetId: null,
        likes: 3,
        urls: [],
        sourceUrl: 'https://x.com/root_user/status/199',
        source: 'dom',
    };
    const domReplyStale = {
        id: '200',
        author: 'legacy_user',
        text: 'Truncated DOM text',
        timestamp: '2026-12-18T12:00:00.000Z',
        replyToTweetId: null,
        likes: 0,
        urls: [],
        sourceUrl: 'https://x.com/legacy_user/status/200',
        source: 'dom',
    };

    const { messages, report } = buildTwitterMessages([domRoot, domReplyStale, ...gqlTweets], {
        pageType: 'post',
        rootId: '199',
    });

    assert.equal(report.kept, 2);
    assert.equal(report.fromGraphQL, 1);
    assert.equal(report.fromDomFallback, 1);
    assert.equal(report.threaded, 1);

    const reply = messages.find((m) => m.id === '200');
    assert.equal(reply.text, 'Full classic GraphQL text https://t.co/xyz');
    assert.equal(reply.parent, '199');
    assert.equal(reply.metadata.likes, 15);
    assert.deepEqual(reply.metadata.urls, ['https://example.org/essay']);
});

test('walks sibling conversation timeline alongside tweet_result_by_rest_id, decodes entities, and parses SSR HTML', () => {
    const quoted = {
        __typename: 'Tweet',
        rest_id: '555',
        core: { user_results: { result: { core: { screen_name: 'quoted_person' } } } },
        details: { created_at_ms: 1797600000000, full_text: 'Quoted text' },
        counts: { favorite_count: 1 },
        legacy: {},
    };

    const ssrPayload = {
        data: {
            tweet_result_by_rest_id: {
                result: {
                    __typename: 'Tweet',
                    rest_id: '300',
                    core: { user_results: { result: { core: { screen_name: 'omar' } } } },
                    details: { created_at_ms: 1797600000000, full_text: 'Pre &amp; post &lt;change&gt;' },
                    counts: { favorite_count: 10 },
                    legacy: { conversation_id_str: '300' },
                    quoted_tweet_results: { result: quoted },
                },
            },
            threaded_conversation_with_injections_v2: {
                instructions: [{
                    __typename: 'TimelineAddEntries',
                    entries: [
                        relayTweetEntry({ id: '301', author: 'alice', text: 'First reply', replyToId: '300', conversationId: '300' }),
                        relayTweetEntry({ id: '302', author: 'omar', text: 'Reply to Alice', replyToId: '301', conversationId: '300' }),
                    ],
                }],
            },
        },
    };

    // Embed the payload the same way X's SSR stream wraps it: value:"{\"data\":...}"
    const fakeHtml = `<html><script>($R=>$R[1]={kind:0,value:${JSON.stringify(JSON.stringify(ssrPayload))}})()</script></html>`;
    const extractedPayloads = extractGraphQLPayloadsFromHtml(fakeHtml);
    assert.equal(extractedPayloads.length, 1);

    const { tweets } = extractTweetsFromPayload(extractedPayloads[0]);
    // 3 tweets (300, 301, 302) — NOT stopped after 300, and quoted tweet 555 is NOT promoted to top-level.
    assert.equal(tweets.length, 3);

    const { messages, report } = buildTwitterMessages(tweets, { pageType: 'post', rootId: '300' });
    assert.equal(report.kept, 3);
    assert.equal(report.threaded, 2);

    const byId = new Map(messages.map((m) => [m.id, m]));
    assert.equal(byId.get('300').text, 'Pre & post <change>');
    assert.equal(byId.get('300').metadata.quotedTweetId, '555');
    assert.equal(byId.get('301').parent, '300');
    assert.equal(byId.get('302').parent, '301');
});
