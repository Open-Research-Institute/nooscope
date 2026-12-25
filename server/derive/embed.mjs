import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { SPEC_VERSION, messagesToViewerItems } from '../lib/format.mjs';

const OPENAI_EMBEDDINGS_URL = 'https://api.openai.com/v1/embeddings';
export const DEFAULT_EMBED_MODEL = 'text-embedding-3-small';
const BATCH_SIZE = 100;

function sourceLabelFor(context, fileName, usedLabels) {
    const base = (context.collector === 'twitter' && context.source?.author)
        ? `Twitter (@${context.source.author})`
        : context.collector.charAt(0).toUpperCase() + context.collector.slice(1);
    const label = usedLabels.has(base) ? `${base} (${fileName})` : base;
    usedLabels.add(label);
    return label;
}

function decodeEmbedding(value) {
    if (Array.isArray(value)) return value;
    const buf = Buffer.from(value, 'base64');
    return Array.from(new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4));
}

function cacheKeyFor(model, text) {
    return crypto.createHash('sha256').update(`${model}\0${text}`).digest('hex');
}

async function loadCache(cacheFile) {
    try {
        return JSON.parse(await fs.readFile(cacheFile, 'utf-8'));
    } catch {
        return {};
    }
}

async function saveCache(cacheFile, cache) {
    await fs.mkdir(path.dirname(cacheFile), { recursive: true });
    await fs.writeFile(cacheFile, JSON.stringify(cache));
}

export async function embedTexts(texts, {
    apiKey,
    model = DEFAULT_EMBED_MODEL,
    cacheFile,
    fetchImpl = fetch,
    onProgress,
}) {
    const cache = cacheFile ? await loadCache(cacheFile) : {};
    const results = new Array(texts.length);
    const uncachedIndices = [];
    const uncachedTexts = [];

    texts.forEach((text, i) => {
        const hashKey = cacheKeyFor(model, text);
        const cached = cache[hashKey] || cache[text];
        // Validate cached.model so switching models never silently reuses old vectors.
        if (cached && cached.model === model) {
            results[i] = decodeEmbedding(cached.embedding);
        } else {
            uncachedIndices.push(i);
            uncachedTexts.push(text);
        }
    });

    for (let start = 0; start < uncachedTexts.length; start += BATCH_SIZE) {
        const batch = uncachedTexts.slice(start, start + BATCH_SIZE);
        onProgress?.(Math.min(start + BATCH_SIZE, uncachedTexts.length), uncachedTexts.length);

        const response = await fetchImpl(OPENAI_EMBEDDINGS_URL, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${apiKey}`,
            },
            body: JSON.stringify({ model, input: batch, encoding_format: 'float' }),
        });
        const data = await response.json();
        if (!response.ok) {
            throw new Error(data.error?.message || `OpenAI embeddings request failed (${response.status})`);
        }

        const vectors = new Array(batch.length);
        for (const item of data.data) vectors[item.index] = item.embedding;

        for (let j = 0; j < batch.length; j++) {
            cache[cacheKeyFor(model, batch[j])] = { embedding: vectors[j], model, timestamp: Date.now() };
            results[uncachedIndices[start + j]] = vectors[j];
        }
    }

    if (cacheFile && uncachedTexts.length > 0) await saveCache(cacheFile, cache);

    return { vectors: results, cachedCount: texts.length - uncachedTexts.length, newCount: uncachedTexts.length };
}

export async function embedItems(stagedFiles, {
    apiKey,
    model = DEFAULT_EMBED_MODEL,
    cacheDir = '.cache',
    fetchImpl = fetch,
    onLog,
} = {}) {
    if (!apiKey) throw new Error('embedItems: apiKey is required (set OPENAI_API_KEY)');
    if (!stagedFiles || stagedFiles.length === 0) throw new Error('embedItems: no input snapshots given');

    const usedLabels = new Set();
    const sources = [];
    const allItems = [];

    stagedFiles.forEach((file, i) => {
        const { context, messages, fileName } = file;
        const items = messagesToViewerItems(messages, i);
        const kept = items.filter((item) => item.content && item.content.trim());
        const skipped = items.length - kept.length;
        onLog?.(`${fileName}: ${kept.length} messages${skipped ? ` (${skipped} skipped, empty text)` : ''}`);

        allItems.push(...kept);
        sources.push({
            id: i,
            collector: context.collector,
            source: context.source,
            fileName,
            label: sourceLabelFor(context, fileName, usedLabels),
        });
    });

    if (allItems.length === 0) throw new Error('No messages with text to embed.');

    const cacheFile = cacheDir ? path.join(cacheDir, 'embeddings.json') : null;
    const texts = allItems.map((item) => item.content);
    const { vectors, cachedCount, newCount } = await embedTexts(texts, {
        apiKey,
        model,
        cacheFile,
        fetchImpl,
        onProgress: (done, total) => onLog?.(`embedding ${done} / ${total} new items...`),
    });
    onLog?.(`embedded ${allItems.length} items (cached: ${cachedCount}, new: ${newCount})`);

    const items = allItems.map((item, i) => ({ ...item, embedding: vectors[i] }));
    return { version: SPEC_VERSION, model, sources, items };
}
