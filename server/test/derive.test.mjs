import test from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { embedTexts } from '../derive/embed.mjs';
import { dedupeItems } from '../derive/dedup.mjs';
import { tokenize, lexiconItems } from '../derive/lexicon.mjs';

test('lexicon tokenize normalizes curly apostrophes to straight ones', () => {
    assert.deepEqual(tokenize("Don\u2019t stop, don't quit"), ["don't", 'stop', "don't", 'quit']);
});

test('embedTexts refuses to reuse cached vectors from a different model', async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'nooscope-embed-test-'));
    try {
        const cacheFile = path.join(dir, 'embeddings.json');
        await fsp.writeFile(cacheFile, JSON.stringify({
            hello: { embedding: [1, 0], model: 'old-model', timestamp: 1 },
        }));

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
