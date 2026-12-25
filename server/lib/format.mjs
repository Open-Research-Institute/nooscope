// Standard snapshot format helpers (docs/spec.md v0.2).

export const SPEC_VERSION = '0.2';

export function createMessage({ id, author, text, timestamp, parent, children, metadata } = {}) {
    const msg = {
        id: String(id),
        author: author ?? '',
        text: text ?? '',
        timestamp: timestamp ?? null,
    };
    if (parent !== undefined && parent !== null) msg.parent = String(parent);
    if (Array.isArray(children) && children.length > 0) msg.children = children.map(String);
    if (metadata && Object.keys(metadata).length > 0) msg.metadata = metadata;
    return msg;
}

export function buildSnapshot(context, messages) {
    if (!context || typeof context !== 'object') {
        throw new Error('Snapshot context must be an object.');
    }
    if (!context.collector) {
        throw new Error('Snapshot context.collector is required.');
    }
    if (!Array.isArray(messages)) {
        throw new Error('Snapshot messages must be an array.');
    }
    const collectedAt = context.collectedAt || new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
    return {
        context: {
            version: SPEC_VERSION,
            ...context,
            collectedAt,
        },
        messages,
    };
}

export function validateSnapshot(data) {
    if (!data || typeof data !== 'object') throw new Error('Snapshot must be a JSON object.');
    if (!data.context || typeof data.context !== 'object') throw new Error('Snapshot is missing context.');
    if (!data.context.collector) throw new Error('Snapshot is missing context.collector.');
    if (!data.context.collectedAt) throw new Error('Snapshot is missing context.collectedAt.');
    if (!Array.isArray(data.messages)) throw new Error('Snapshot is missing messages array.');
    return data;
}

function indexMessagesById(messages) {
    const byId = new Map();
    for (const msg of messages) {
        if (!msg.id) throw new Error('Cannot compare snapshots: found a message without an id.');
        if (byId.has(msg.id)) throw new Error(`Cannot compare snapshots: duplicate message id "${msg.id}".`);
        byId.set(msg.id, msg);
    }
    return byId;
}

// Matches messages across two snapshots of the same source by id, which must be
// the platform's own stable identifier. Returns the messages unique to each side.
export function compareMessages(localMessages, remoteMessages) {
    const local = indexMessagesById(localMessages);
    const remote = indexMessagesById(remoteMessages);
    return {
        onlyLocal: localMessages.filter((msg) => !remote.has(msg.id)),
        onlyRemote: remoteMessages.filter((msg) => !local.has(msg.id)),
    };
}

export function messagesToViewerItems(messages, sourceIndex = 0) {
    return messages.map((msg) => ({
        id: msg.id,
        content: msg.text ?? '',
        author: msg.author ?? '',
        timestamp: msg.timestamp ?? null,
        url: msg.metadata?.sourceUrl ?? null,
        likes: msg.metadata?.likes ?? 0,
        sourceIndex,
    }));
}
