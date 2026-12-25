import { createMessage } from '../../lib/format.mjs';

const postPermalink = (uri, handle) => `https://bsky.app/profile/${handle}/post/${uri.split('/').pop()}`;

export function threadToMessages(threadNode, { includeNestedReplies = false } = {}) {
    const messages = [];

    const walk = (node, parentId, depth) => {
        if (!node || !node.post) return;
        const willWalkReplies = includeNestedReplies || depth === 0;
        const post = node.post;
        const childIds = willWalkReplies
            ? (node.replies || []).filter((r) => r && r.post).map((r) => r.post.uri)
            : [];

        messages.push(createMessage({
            id: post.uri,
            author: post.author.handle,
            text: post.record?.text || '',
            timestamp: post.record?.createdAt || post.indexedAt || null,
            parent: parentId,
            children: childIds,
            metadata: {
                sourceUrl: postPermalink(post.uri, post.author.handle),
                likes: post.likeCount ?? 0,
                repostCount: post.repostCount ?? 0,
                replyCount: post.replyCount ?? 0,
                avatar: post.author.avatar || null,
            },
        }));

        if (willWalkReplies) {
            (node.replies || []).forEach((child) => walk(child, post.uri, depth + 1));
        }
    };

    walk(threadNode, undefined, 0);
    return messages;
}
