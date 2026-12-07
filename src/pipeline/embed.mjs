import fs from 'node:fs/promises';
import path from 'node:path';
import { MODEL_NAME, batchRanges, stageItems, fetchEmbeddingBatch } from './embedShared.js';

// The OpenAI API can return embeddings as base64-encoded strings instead of
// float arrays (observed inconsistently across requests, and some entries in
// older caches are stuck in this format). Normalize both to a plain number[].
function decodeEmbedding(value) {
    if (Array.isArray(value)) return value;
    const buf = Buffer.from(value, 'base64');
    return Array.from(new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4));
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

// One shared cache file, keyed by the literal text string — not per input file or
// per run. Every call reads it first, only sends genuinely-uncached text to OpenAI,
// then merges the new entries back in and rewrites it.
async function embedTexts(texts, { apiKey, cacheFile, onProgress }) {
    const cache = await loadCache(cacheFile);
    const results = new Array(texts.length);
    const uncachedIndices = [];
    const uncachedTexts = [];

    texts.forEach((text, i) => {
        const cached = cache[text];
        if (cached) {
            results[i] = decodeEmbedding(cached.embedding);
        } else {
            uncachedIndices.push(i);
            uncachedTexts.push(text);
        }
    });

    for (const [start, end] of batchRanges(uncachedTexts)) {
        const batch = uncachedTexts.slice(start, end);
        onProgress?.(end, uncachedTexts.length);

        const vectors = await fetchEmbeddingBatch(batch, { apiKey });

        for (let j = 0; j < batch.length; j++) {
            cache[batch[j]] = { embedding: vectors[j], model: MODEL_NAME, timestamp: Date.now() };
            results[uncachedIndices[start + j]] = vectors[j];
        }
    }

    if (uncachedTexts.length > 0) await saveCache(cacheFile, cache);

    return { vectors: results, cachedCount: texts.length - uncachedTexts.length, newCount: uncachedTexts.length };
}

/**
 * stagedFiles: [{ fileName, context, messages }, ...] — one entry per collector
 * export file (each already the `{context, messages}` shape from
 * src/shared/message-format.js).
 *
 * Returns { version, sources, items } where each item is a flat viewer item
 * (see src/shared/toViewerItem.js) plus its `embedding`. This is the embed↔project
 * boundary — keep it around to iterate on projection without re-embedding.
 */
export async function embedItems(stagedFiles, { apiKey, cacheDir = '.cache', onLog } = {}) {
    if (!apiKey) throw new Error('embedItems: apiKey is required (set OPENAI_API_KEY)');
    if (!stagedFiles || stagedFiles.length === 0) throw new Error('embedItems: no input files given');

    const { sources, items: allItems } = stageItems(stagedFiles, { onLog });

    const cacheFile = path.join(cacheDir, 'embeddings.json');
    const texts = allItems.map(item => item.content);
    const { vectors, cachedCount, newCount } = await embedTexts(texts, {
        apiKey,
        cacheFile,
        onProgress: (done, total) => onLog?.(`embedding ${done} / ${total} new items...`),
    });
    onLog?.(`embedding ${allItems.length} items... (cached: ${cachedCount}, new: ${newCount})`);

    const items = allItems.map((item, i) => ({ ...item, embedding: vectors[i] }));

    return { version: '0.1', sources, items };
}
