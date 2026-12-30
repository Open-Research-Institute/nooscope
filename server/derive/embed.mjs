import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { SPEC_VERSION, messagesToViewerItems } from '../lib/format.mjs';

const OPENAI_EMBEDDINGS_URL = 'https://api.openai.com/v1/embeddings';
export const DEFAULT_EMBED_MODEL = 'text-embedding-3-small';
export const DEFAULT_CACHE_FILENAME = 'embeddings.jsonl';
const BATCH_SIZE = 100;
const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_RETRY_DELAY_MS = 500;

function sleep(ms) {
    return ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
}

function isRetryableStatus(status) {
    return status === 408 || status === 429 || status >= 500;
}

async function fetchBatchWithRetry({
    apiKey,
    model,
    inputs,
    fetchImpl,
    maxRetries,
    retryDelayMs,
    onLog,
}) {
    let attempt = 0;
    while (true) {
        let response;
        try {
            response = await fetchImpl(OPENAI_EMBEDDINGS_URL, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${apiKey}`,
                },
                body: JSON.stringify({ model, input: inputs, encoding_format: 'float' }),
            });
        } catch (err) {
            if (attempt >= maxRetries) throw err;
            attempt++;
            const waitMs = retryDelayMs * (2 ** (attempt - 1));
            onLog?.(`transient network error (${err.message || err}); retrying batch (${attempt}/${maxRetries})...`);
            await sleep(waitMs);
            continue;
        }

        const data = await response.json();
        if (response.ok) return data;

        const message = data.error?.message || `OpenAI embeddings request failed (${response.status})`;
        if (!isRetryableStatus(response.status) || attempt >= maxRetries) {
            throw new Error(message);
        }
        attempt++;
        const waitMs = retryDelayMs * (2 ** (attempt - 1));
        onLog?.(`OpenAI returned ${response.status} (${message}); retrying batch (${attempt}/${maxRetries})...`);
        await sleep(waitMs);
    }
}

function sourceLabelFor(context, fileName, usedLabels) {
    const base = (context.collector === 'twitter' && context.source?.author)
        ? `Twitter (@${context.source.author})`
        : context.collector.charAt(0).toUpperCase() + context.collector.slice(1);
    const label = usedLabels.has(base) ? `${base} (${fileName})` : base;
    usedLabels.add(label);
    return label;
}

export function encodeEmbedding(vector) {
    const f32 = Float32Array.from(vector);
    return Buffer.from(f32.buffer, f32.byteOffset, f32.byteLength).toString('base64');
}

export function decodeEmbedding(value) {
    if (Array.isArray(value)) return value;
    if (typeof value !== 'string') {
        throw new Error('Invalid cached embedding: expected base64 string or number array');
    }
    const buf = Buffer.from(value, 'base64');
    if (buf.byteLength % 4 !== 0) {
        throw new Error(`Invalid cached embedding byte length (${buf.byteLength})`);
    }
    const aligned = buf.byteOffset % 4 === 0 ? buf : Uint8Array.from(buf);
    return Array.from(new Float32Array(aligned.buffer, aligned.byteOffset, aligned.byteLength / 4));
}

export function cacheKeyFor(model, text) {
    return crypto.createHash('sha256').update(`${model}\0${text}`).digest('hex');
}

function recordCacheHit(hits, entry, model, neededKeys, cacheFile, lineNum) {
    if (!entry || typeof entry !== 'object' || typeof entry.key !== 'string') {
        throw new Error(`Corrupt embeddings cache entry at ${cacheFile}:${lineNum}: missing string "key"`);
    }
    if (entry.model === model && neededKeys.has(entry.key)) {
        hits.set(entry.key, decodeEmbedding(entry.embedding));
    }
}

// Streams a JSONL embeddings cache line-by-line without reading the whole file
// into a single V8 string, keeping only vectors needed by the current run.
async function loadCache(cacheFile, { model, neededKeys, onLog } = {}) {
    const hits = new Map();
    let validBytes = 0;
    let lineNum = 0;
    let remainder = Buffer.alloc(0);

    try {
        for await (const chunk of fs.createReadStream(cacheFile)) {
            const buf = remainder.length ? Buffer.concat([remainder, chunk]) : chunk;
            let start = 0;
            let nl;
            while ((nl = buf.indexOf(0x0a, start)) !== -1) {
                const lineBuf = buf.subarray(start, nl);
                validBytes += lineBuf.length + 1;
                start = nl + 1;
                lineNum++;

                const line = lineBuf.toString('utf8').trim();
                if (!line) continue;
                let entry;
                try {
                    entry = JSON.parse(line);
                } catch (err) {
                    throw new Error(`Corrupt embeddings cache at ${cacheFile}:${lineNum}: ${err.message}`);
                }
                recordCacheHit(hits, entry, model, neededKeys, cacheFile, lineNum);
            }
            remainder = Buffer.from(buf.subarray(start));
        }
    } catch (err) {
        if (err.code === 'ENOENT') return hits;
        throw err;
    }

    const tail = remainder.toString('utf8').trim();
    if (tail) {
        let entry = null;
        try {
            entry = JSON.parse(tail);
        } catch {
            onLog?.(`dropping incomplete trailing cache line in ${cacheFile}`);
            await fsp.truncate(cacheFile, validBytes);
        }
        if (entry) {
            recordCacheHit(hits, entry, model, neededKeys, cacheFile, lineNum + 1);
            await fsp.appendFile(cacheFile, '\n', 'utf8');
        }
    }

    return hits;
}

async function appendCacheBatch(cacheFile, entries) {
    let chunk = '';
    for (const entry of entries) {
        chunk += `${JSON.stringify(entry)}\n`;
    }
    await fsp.appendFile(cacheFile, chunk, 'utf8');
}

export async function embedTexts(texts, {
    apiKey,
    model = DEFAULT_EMBED_MODEL,
    cacheFile,
    fetchImpl = fetch,
    maxRetries = DEFAULT_MAX_RETRIES,
    retryDelayMs = DEFAULT_RETRY_DELAY_MS,
    onProgress,
    onLog,
}) {
    const keys = texts.map((text) => cacheKeyFor(model, text));
    const neededKeys = new Set(keys);
    const cached = cacheFile ? await loadCache(cacheFile, { model, neededKeys, onLog }) : new Map();

    const results = new Array(texts.length);
    const pendingByKey = new Map();
    let cachedCount = 0;

    for (let i = 0; i < texts.length; i++) {
        const key = keys[i];
        const hit = cached.get(key);
        if (hit) {
            results[i] = hit;
            cachedCount++;
            continue;
        }
        const existing = pendingByKey.get(key);
        if (existing) {
            existing.indices.push(i);
            cachedCount++;
        } else {
            pendingByKey.set(key, { key, text: texts[i], indices: [i] });
        }
    }

    const uncached = Array.from(pendingByKey.values());
    if (cacheFile && uncached.length > 0) {
        await fsp.mkdir(path.dirname(cacheFile), { recursive: true });
    }

    for (let start = 0; start < uncached.length; start += BATCH_SIZE) {
        const batch = uncached.slice(start, start + BATCH_SIZE);
        onProgress?.(Math.min(start + BATCH_SIZE, uncached.length), uncached.length);

        const data = await fetchBatchWithRetry({
            apiKey,
            model,
            inputs: batch.map((b) => b.text),
            fetchImpl,
            maxRetries,
            retryDelayMs,
            onLog,
        });

        const vectors = new Array(batch.length);
        for (const item of data.data) vectors[item.index] = item.embedding;

        const now = Date.now();
        const toPersist = [];
        for (let j = 0; j < batch.length; j++) {
            const vec = vectors[j];
            for (const idx of batch[j].indices) {
                results[idx] = vec;
            }
            if (cacheFile) {
                toPersist.push({
                    key: batch[j].key,
                    model,
                    embedding: encodeEmbedding(vec),
                    timestamp: now,
                });
            }
        }

        if (cacheFile) await appendCacheBatch(cacheFile, toPersist);
    }

    return { vectors: results, cachedCount, newCount: uncached.length };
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

    const cacheFile = cacheDir ? path.join(cacheDir, DEFAULT_CACHE_FILENAME) : null;
    const texts = allItems.map((item) => item.content);
    const { vectors, cachedCount, newCount } = await embedTexts(texts, {
        apiKey,
        model,
        cacheFile,
        fetchImpl,
        onLog,
        onProgress: (done, total) => onLog?.(`embedding ${done} / ${total} new items...`),
    });
    onLog?.(`embedded ${allItems.length} items (cached: ${cachedCount}, new: ${newCount})`);

    const items = allItems.map((item, i) => ({ ...item, embedding: vectors[i] }));
    return { version: SPEC_VERSION, model, sources, items };
}
