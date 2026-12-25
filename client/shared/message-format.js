// Browser-side snapshot schema helpers (docs/spec.md v0.2).
// Independent from server/ (zero shared code).

export const SCHEMA_VERSION = '0.2';

export function createContext({ collector, source, collectedAt } = {}) {
    if (!collector) throw new Error('createContext: collector is required');
    return {
        version: SCHEMA_VERSION,
        collector,
        source,
        collectedAt: collectedAt || new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    };
}

export function createMessage({ id, author, text, timestamp, parent, children, metadata }) {
    if (!id) throw new Error('createMessage: id is required');
    const message = { id: String(id), author: author ?? '', text: text ?? '', timestamp: timestamp ?? null };
    if (parent !== undefined && parent !== null) message.parent = String(parent);
    if (Array.isArray(children) && children.length > 0) message.children = children.map(String);
    if (metadata && Object.keys(metadata).length > 0) message.metadata = metadata;
    return message;
}
