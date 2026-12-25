import test from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { buildSnapshot, compareMessages } from '../lib/format.mjs';
import { writeSnapshot, writeDerived, readStoreFile, syncFromRemote } from '../lib/store.mjs';
import { startStoreServer } from '../lib/http.mjs';

async function tempDir() {
    return fsp.mkdtemp(path.join(os.tmpdir(), 'nooscope-store-test-'));
}

test('writeSnapshot writes messages.json, refuses overwrite by default, and supports overwrite: true', async () => {
    const dir = await tempDir();
    try {
        const snap = buildSnapshot(
            { collector: 'hackernews', source: 'https://news.ycombinator.com/item?id=123', collectedAt: '2026-12-24T10:00:00Z' },
            [{ id: '123', author: 'alice', text: 'hello', timestamp: '2026-12-24T09:00:00Z' }],
        );
        const written = await writeSnapshot(dir, 'hn-123', snap);
        assert.equal(written.path, 'sources/hn-123/messages.json');

        // Without overwrite: true, must refuse to overwrite
        await assert.rejects(() => writeSnapshot(dir, 'hn-123', snap), /refusing to overwrite/);

        // With overwrite: true, replaces messages.json and updates index.json
        const updated = buildSnapshot(
            { collector: 'hackernews', source: 'https://news.ycombinator.com/item?id=123', collectedAt: '2026-12-24T12:00:00Z' },
            [
                { id: '123', author: 'alice', text: 'hello', timestamp: '2026-12-24T09:00:00Z' },
                { id: '124', author: 'bob', text: 'reply', timestamp: '2026-12-24T11:00:00Z' },
            ],
        );
        const overwritten = await writeSnapshot(dir, 'hn-123', updated, { overwrite: true });
        assert.equal(overwritten.path, 'sources/hn-123/messages.json');

        const index = JSON.parse(await fsp.readFile(path.join(dir, 'index.json'), 'utf8'));
        assert.equal(index.sources.length, 1);
        assert.equal(index.sources[0].key, 'hn-123');
        assert.equal(index.sources[0].messageCount, 2);
        assert.equal(index.sources[0].collectedAt, '2026-12-24T12:00:00Z');
    } finally {
        await fsp.rm(dir, { recursive: true, force: true });
    }
});

test('compareMessages matches by id and rejects missing or duplicate ids', () => {
    const [a, b, c] = ['a', 'b', 'c'].map((id) => ({ id, text: id }));
    assert.deepEqual(compareMessages([a, b], [{ ...b, text: 'edited' }, c]), { onlyLocal: [a], onlyRemote: [c] });
    assert.throws(() => compareMessages([a, a], [a]), /duplicate message id "a"/);
    assert.throws(() => compareMessages([a], [{ text: 'no id' }]), /without an id/);
});

test('HTTP server serves store read-only with CORS and supports syncFromRemote', async () => {
    const remoteDir = await tempDir();
    const localDir = await tempDir();
    let srv;
    try {
        const snap = buildSnapshot(
            { collector: 'hackernews', source: 'https://news.ycombinator.com/item?id=999', collectedAt: '2026-12-24T11:00:00Z' },
            [{ id: '999', author: 'bob', text: 'world', timestamp: '2026-12-24T10:30:00Z' }],
        );
        const snapEntry = await writeSnapshot(remoteDir, 'hn-999', snap);
        const loaded = await readStoreFile(remoteDir, snapEntry.path);
        const derived = await writeDerived(remoteDir, {
            step: 'lexicon',
            inputs: [{ path: loaded.path, sha256: loaded.sha256 }],
            params: { rarefactionTarget: 500 },
            data: { version: '0.2', sources: [], ngrams: [], range: [], overlap: [] },
        });

        srv = await startStoreServer({ storeDir: remoteDir, port: 0 });
        const base = `http://127.0.0.1:${srv.port}`;

        // CORS + read-only checks
        const idxRes = await fetch(`${base}/index.json`);
        assert.equal(idxRes.status, 200);
        assert.equal(idxRes.headers.get('access-control-allow-origin'), '*');

        const putRes = await fetch(`${base}/index.json`, { method: 'PUT', body: '{}' });
        assert.equal(putRes.status, 405);

        // Path traversal blocked
        const badRes = await fetch(`${base}/../etc/passwd`);
        assert.equal(badRes.status, 404);

        // Sync remote -> local
        const synced = await syncFromRemote(localDir, base);
        assert.equal(synced.downloaded, 2);
        assert.equal(synced.skipped, 0);
        assert.equal(synced.index.sources.length, 1);
        assert.equal(synced.index.derived.length, 1);
        assert.equal(synced.index.derived[0].path, derived.path);

        // Re-sync skips existing files
        const resynced = await syncFromRemote(localDir, base);
        assert.equal(resynced.downloaded, 0);
        assert.equal(resynced.skipped, 2);
        assert.equal(resynced.differing, 0);

        // A snapshot refreshed on the remote is reported, but kept unless overwrite: true
        const refreshed = buildSnapshot({ ...snap.context, collectedAt: '2026-12-24T12:00:00Z' }, [
            ...snap.messages,
            { id: '1000', author: 'alice', text: 'new reply', timestamp: '2026-12-24T11:30:00Z', parent: '999' },
        ]);
        await writeSnapshot(remoteDir, 'hn-999', refreshed, { overwrite: true });
        const localCollectedAt = async () =>
            (await readStoreFile(localDir, snapEntry.path)).data.context.collectedAt;

        const logs = [];
        const kept = await syncFromRemote(localDir, base, { onLog: (m) => logs.push(m) });
        assert.match(logs.join('\n'), /1 only in remote, 0 only in local/);
        assert.equal(kept.downloaded, 0);
        assert.equal(kept.skipped, 1);
        assert.equal(kept.differing, 1);
        assert.equal(await localCollectedAt(), '2026-12-24T11:00:00Z');

        const overwritten = await syncFromRemote(localDir, base, { overwrite: true });
        assert.equal(overwritten.downloaded, 1);
        assert.equal(overwritten.differing, 0);
        assert.equal(await localCollectedAt(), '2026-12-24T12:00:00Z');
        assert.equal(overwritten.index.sources[0].collectedAt, '2026-12-24T12:00:00Z');
    } finally {
        if (srv) await new Promise((r) => srv.server.close(r));
        await fsp.rm(remoteDir, { recursive: true, force: true });
        await fsp.rm(localDir, { recursive: true, force: true });
    }
});
