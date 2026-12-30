import test from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { cacheKeyFor, encodeEmbedding, embedTexts } from '../derive/embed.mjs';
import { dedupeItems } from '../derive/dedup.mjs';
import { tokenize, lexiconItems } from '../derive/lexicon.mjs';

test('lexicon tokenize normalizes curly apostrophes to straight ones', () => {
    assert.deepEqual(tokenize("Don\u2019t stop, don't quit"), ["don't", 'stop', "don't", 'quit']);
});

test('embedTexts refuses to reuse cached vectors from a different model', async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'nooscope-embed-test-'));
    try {
        const cacheFile = path.join(dir, 'embeddings.jsonl');
        await fsp.writeFile(cacheFile, `${JSON.stringify({
            key: cacheKeyFor('old-model', 'hello'),
            model: 'old-model',
            embedding: encodeEmbedding([1, 0]),
            timestamp: 1,
        })}\n`);

        let called = 0;
        const fakeFetch = async () => {
            called++;
            return {
                ok: true,
                json: async () => ({ data: [{ index: 0, embedding: [0, 1] }] }),
            };
        };

        const res = await embedTexts(['hello'], {
            apiKey: 'sk-test',
            model: 'text-embedding-3-small',
            cacheFile,
            fetchImpl: fakeFetch,
        });
        assert.equal(called, 1);
        assert.equal(res.newCount, 1);
        assert.deepEqual(res.vectors, [[0, 1]]);
    } finally {
        await fsp.rm(dir, { recursive: true, force: true });
    }
});

test('embedTexts persists JSONL batches incrementally, deduplicates identical inputs, and recovers from truncated EOF', async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'nooscope-embed-jsonl-'));
    try {
        const cacheFile = path.join(dir, 'embeddings.jsonl');
        // 120 unique texts + 30 duplicates = 150 items (2 batches of 100 and 20 unique items)
        const unique = Array.from({ length: 120 }, (_, i) => `comment-${i}`);
        const texts = [...unique, ...unique.slice(0, 30)];

        // Simulate failure on batch 2 after batch 1 (first 100 unique texts) already succeeded
        let calls = 0;
        const failingOnSecondBatch = async (_url, init) => {
            calls++;
            const body = JSON.parse(init.body);
            if (calls === 2) {
                return { ok: false, status: 500, json: async () => ({ error: { message: 'upstream hiccup' } }) };
            }
            return {
                ok: true,
                json: async () => ({
                    data: body.input.map((_, index) => ({ index, embedding: [index + 0.5, 1] })),
                }),
            };
        };

        await assert.rejects(
            () => embedTexts(texts, {
                apiKey: 'sk-test',
                cacheFile,
                fetchImpl: failingOnSecondBatch,
                maxRetries: 0,
            }),
            /upstream hiccup/,
        );
        assert.equal(calls, 2);

        // Append a simulated crash fragment without trailing newline to verify EOF recovery
        await fsp.appendFile(cacheFile, '{"key":"truncated-eof');

        // Retry: first 100 unique items must load from disk; only the remaining 20 unique items hit fetch
        // Also simulate one transient socket reset ("terminated") on that batch to verify automatic retry.
        const retryBatches = [];
        const logs = [];
        let retryAttempt = 0;
        const retryFetch = async (_url, init) => {
            retryAttempt++;
            if (retryAttempt === 1) throw new TypeError('terminated');
            const body = JSON.parse(init.body);
            retryBatches.push(body.input.length);
            return {
                ok: true,
                json: async () => ({
                    data: body.input.map((_, index) => ({ index, embedding: [100 + index + 0.5, 1] })),
                }),
            };
        };

        const res = await embedTexts(texts, {
            apiKey: 'sk-test',
            cacheFile,
            fetchImpl: retryFetch,
            retryDelayMs: 0,
            onLog: (m) => logs.push(m),
        });

        assert.equal(retryAttempt, 2);
        assert.ok(logs.some((m) => m.includes('transient network error (terminated)')));

        assert.deepEqual(retryBatches, [20]);
        assert.equal(res.newCount, 20);
        assert.equal(res.cachedCount, 130);
        assert.equal(res.vectors.length, 150);
        assert.deepEqual(res.vectors[0], [0.5, 1]);
        assert.deepEqual(res.vectors[120], [0.5, 1]); // duplicate of comment-0
        assert.deepEqual(res.vectors[119], [119.5, 1]);
        assert.ok(logs.some((m) => m.includes('dropping incomplete trailing cache line')));

        // Every line in embeddings.jsonl must now be valid JSON (120 unique entries total)
        const rawLines = (await fsp.readFile(cacheFile, 'utf8')).trim().split('\n');
        assert.equal(rawLines.length, 120);
        for (const line of rawLines) {
            const parsed = JSON.parse(line);
            assert.equal(parsed.model, 'text-embedding-3-small');
        }
    } finally {
        await fsp.rm(dir, { recursive: true, force: true });
    }
});

test('dedupeItems drops near-duplicate embeddings within epsilon', async () => {
    const embedded = {
        version: '0.2',
        sources: [],
        items: [
            { id: '1', content: 'a', embedding: [1, 0] },
            { id: '2', content: 'a dup', embedding: [0.9999, 0.01] },
            { id: '3', content: 'b', embedding: [0, 1] },
        ],
    };
    const res = await dedupeItems(embedded, { epsilon: 0.02 });
    assert.equal(res.items.length, 2);
    assert.deepEqual(res.items.map((i) => i.id), ['1', '3']);
});

test('lexiconItems computes ngrams and overlap without API keys', () => {
    const snapA = {
        fileName: 'a.json',
        context: { collector: 'hackernews', source: 'https://news.ycombinator.com/item?id=1' },
        messages: [{ id: '1', author: 'a', text: "protocol design matters; don\u2019t overcomplicate protocol design", timestamp: null }],
    };
    const snapB = {
        fileName: 'b.json',
        context: { collector: 'bluesky', source: 'https://bsky.app/profile/a/post/1' },
        messages: [{ id: '2', author: 'b', text: 'protocol design and open standards', timestamp: null }],
    };
    const out = lexiconItems([snapA, snapB], { rarefactionTarget: 100 });
    assert.equal(out.sources.length, 2);
    assert.equal(out.overlap.length, 1);
    assert.ok(out.overlap[0].score > 0);
    // "don't" should be filtered as a stopword in unigrams
    const unigramsA = out.ngrams.find((g) => g.sourceId === 0 && g.n === 1).top.map((r) => r.ngram);
    assert.ok(!unigramsA.includes("don't"));
    assert.ok(unigramsA.includes('protocol'));
});
