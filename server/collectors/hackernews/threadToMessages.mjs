import { createMessage } from '../../lib/format.mjs';

const itemUrl = (id) => `https://news.ycombinator.com/item?id=${id}`;

// Deleted/dead items are skipped, while their surviving replies are reparented
// to the nearest living ancestor so real comments are not lost.
export function threadToMessages({ rootId, itemsById }) {
    const messages = [];
    const childrenOf = new Map();

    const addChild = (parentId, childId) => {
        if (parentId === undefined) return;
        if (!childrenOf.has(parentId)) childrenOf.set(parentId, []);
        childrenOf.get(parentId).push(childId);
    };

    const walk = (id, effectiveParentId) => {
        const item = itemsById.get(id);
        if (!item) return;

        if (item.deleted || item.dead) {
            (item.kids || []).forEach((kidId) => walk(kidId, effectiveParentId));
            return;
        }

        const messageId = String(item.id);
        addChild(effectiveParentId, messageId);

        messages.push(createMessage({
            id: messageId,
            author: item.by,
            text: item.type === 'story' ? [item.title, item.text].filter(Boolean).join('\n\n') : (item.text || ''),
            timestamp: item.time ? new Date(item.time * 1000).toISOString() : null,
            parent: effectiveParentId,
            metadata: {
                sourceUrl: itemUrl(item.id),
                likes: item.score ?? 0,
                type: item.type,
                ...(item.url ? { externalUrl: item.url } : {}),
            },
        }));

        (item.kids || []).forEach((kidId) => walk(kidId, messageId));
    };

    walk(rootId, undefined);

    for (const message of messages) {
        const kids = childrenOf.get(message.id);
        if (kids && kids.length > 0) message.children = kids;
    }

    return messages;
}
