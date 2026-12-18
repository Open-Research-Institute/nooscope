import test from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { embedItems } from '../src/pipeline/embed.mjs';
import { collect as collectSubstack } from '../src/collectors/substack/collect.js';

async function withMockFetch(handler, fn) {
    const original = globalThis.fetch;
    globalThis.fetch = handler;
    try {
        return await fn();
    } finally {
        globalThis.fetch = original;
    }
}

test('embedItems reuses cache only when cached.model matches the active model', async () => {
    const cacheDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'nooscope-embed-test-'));
    try {
        await fsp.writeFile(path.join(cacheDir, 'embeddings.json'), JSON.stringify({
            'cached current': { embedding: [1, 2], model: 'text-embedding-3-small', timestamp: 1 },
            'cached old model': { embedding: [9, 9], model: 'text-embedding-ada-002', timestamp: 1 },
            'cached no model': { embedding: [8, 8], timestamp: 1 },
        }));

        const sentInputs = [];
        await withMockFetch(async (_url, init) => {
            const body = JSON.parse(init.body);
            sentInputs.push(...body.input);
            return {
                ok: true,
                status: 200,
                json: async () => ({
                    data: body.input.map((text, index) => ({
                        index,
                        embedding: text === 'cached old model' ? [3, 4] : [5, 6],
                    })),
                }),
            };
        }, async () => {
            const staged = [{
                fileName: 'sample.json',
                context: { version: '0.1', collector: 'hackernews', source: 'https://news.ycombinator.com/item?id=1' },
                messages: [
                    { id: '1', author: 'a', text: 'cached current', timestamp: '2026-12-01T00:00:00Z' },
                    { id: '2', author: 'b', text: 'cached old model', timestamp: '2026-12-01T00:01:00Z' },
                    { id: '3', author: 'c', text: 'cached no model', timestamp: '2026-12-01T00:02:00Z' },
                ],
            }];

            const result = await embedItems(staged, { apiKey: 'sk-test', cacheDir });
            assert.deepEqual(sentInputs, ['cached old model', 'cached no model']);
            assert.deepEqual(result.items.map((item) => item.embedding), [[1, 2], [3, 4], [5, 6]]);

            const savedCache = JSON.parse(await fsp.readFile(path.join(cacheDir, 'embeddings.json'), 'utf8'));
            assert.equal(savedCache['cached old model'].model, 'text-embedding-3-small');
            assert.deepEqual(savedCache['cached old model'].embedding, [3, 4]);
            assert.equal(savedCache['cached no model'].model, 'text-embedding-3-small');
        });
    } finally {
        await fsp.rm(cacheDir, { recursive: true, force: true });
    }
});

test('substack collect snapshots copy messages and skipped so earlier checkpoints stay frozen', async () => {
    const snapshots = [];

    await withMockFetch(async (url) => {
        const href = String(url);
        if (href.includes('/api/v1/archive')) {
            return {
                ok: true,
                status: 200,
                headers: new Headers(),
                json: async () => ([
                    { id: 1, slug: 'first', title: 'First', audience: 'everyone', post_date: '2026-12-01T00:00:00Z' },
                    { id: 2, slug: 'paid-one', title: 'Paid', audience: 'only_paid', post_date: '2026-12-02T00:00:00Z' },
                    { id: 3, slug: 'second', title: 'Second', audience: 'everyone', post_date: '2026-12-03T00:00:00Z' },
                ]),
            };
        }
        if (href.endsWith('/api/v1/posts/first')) {
            return {
                ok: true,
                status: 200,
                headers: new Headers(),
                json: async () => ({
                    id: 1, slug: 'first', title: 'First', subtitle: '',
                    body_html: '<p>First essay body</p>',
                    post_date: '2026-12-01T00:00:00Z',
                }),
            };
        }
        if (href.endsWith('/api/v1/posts/second')) {
            return {
                ok: true,
                status: 200,
                headers: new Headers(),
                json: async () => ({
                    id: 3, slug: 'second', title: 'Second', subtitle: '',
                    body_html: '<p>Second essay body</p>',
                    post_date: '2026-12-03T00:00:00Z',
                }),
            };
        }
        throw new Error(`Unexpected fetch URL: ${href}`);
    }, async () => {
        const { exportData } = await collectSubstack({
            publication: 'example.substack.com',
            onProgress: (snap) => snapshots.push(snap),
        });

        assert.equal(snapshots.length, 2);
        // The first snapshot must still contain only the 1 essay and 0 skipped posts it had when taken,
        // even after the paid post and second essay were processed later in the run.
        assert.equal(snapshots[0].messages.length, 1);
        assert.equal(snapshots[0].report.kept, 1);
        assert.equal(snapshots[0].report.skipped.length, 0);

        assert.equal(snapshots[1].messages.length, 2);
        assert.equal(snapshots[1].report.kept, 2);
        assert.equal(snapshots[1].report.skipped.length, 1);

        assert.equal(exportData.messages.length, 2);
        assert.equal(exportData.report.kept, 2);
        assert.equal(exportData.report.complete, true);
    });
});
