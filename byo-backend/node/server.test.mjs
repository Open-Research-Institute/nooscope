import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
    createInvite,
    acceptInvite,
    listWriters,
    revoke,
    isWriter,
    migrateLegacyWriters,
    SESSION_COOKIE,
} from './writers.mjs';
import { startServer } from './server.mjs';

async function withTempDir(fn) {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'nooscope-server-test-'));
    try {
        return await fn(dir);
    } finally {
        await fsp.rm(dir, { recursive: true, force: true });
    }
}

test('writers.mjs stores state in .private/writers.json and manages invite/session/revoke lifecycle', async () => {
    await withTempDir(async (dataDir) => {
        assert.deepEqual(listWriters(dataDir), []);

        const invite = createInvite(dataDir, 'Alice@Example.org', { hours: 1 });
        assert.equal(invite.email, 'alice@example.org');
        assert.equal(fs.existsSync(path.join(dataDir, '.private', 'writers.json')), true);
        assert.equal(fs.existsSync(path.join(dataDir, 'writers.json')), false);

        const accepted = acceptInvite(dataDir, invite.token);
        assert.equal(accepted.email, 'alice@example.org');
        assert.ok(accepted.session?.id);
        assert.deepEqual(listWriters(dataDir), ['alice@example.org']);

        // Invites are one-use only.
        const secondTry = acceptInvite(dataDir, invite.token);
        assert.match(secondTry.error, /already used/i);

        const req = { headers: { cookie: `${SESSION_COOKIE}=${accepted.session.id}` } };
        assert.equal(isWriter(dataDir, req), true);

        assert.equal(revoke(dataDir, 'alice@example.org'), true);
        assert.deepEqual(listWriters(dataDir), []);
        assert.equal(isWriter(dataDir, req), false);
    });
});

test('writers.mjs fails loudly on corrupt writers.json instead of treating it as empty', async () => {
    await withTempDir(async (dataDir) => {
        const privateDir = path.join(dataDir, '.private');
        await fsp.mkdir(privateDir, { recursive: true });
        const file = path.join(privateDir, 'writers.json');
        await fsp.writeFile(file, '{ not valid json');

        assert.throws(() => listWriters(dataDir), /Could not parse/);
        assert.throws(() => createInvite(dataDir, 'bob@example.org'), /Could not parse/);

        // The broken file was NOT overwritten.
        assert.equal(await fsp.readFile(file, 'utf8'), '{ not valid json');
    });
});

test('writers.mjs migrates legacy DATA_DIR/writers.json into .private/writers.json', async () => {
    await withTempDir(async (dataDir) => {
        const legacy = path.join(dataDir, 'writers.json');
        await fsp.writeFile(legacy, JSON.stringify({
            writers: [{ email: 'omar@example.org', addedAt: 1 }],
            invites: [],
            sessions: [],
        }));

        assert.deepEqual(listWriters(dataDir), ['omar@example.org']);
        assert.equal(migrateLegacyWriters(dataDir), true);
        assert.equal(fs.existsSync(legacy), false);
        assert.equal(fs.existsSync(path.join(dataDir, '.private', 'writers.json')), true);
        assert.deepEqual(listWriters(dataDir), ['omar@example.org']);
    });
});

test('server protects collected sources on PUT, omits canCollect, and keeps writers.json unreachable', async () => {
    await withTempDir(async (tmp) => {
        const dataDir = path.join(tmp, 'data');
        const staticDir = path.join(tmp, 'static');
        await fsp.mkdir(dataDir, { recursive: true });
        await fsp.mkdir(staticDir, { recursive: true });

        // Pre-seed a collected source (Substack) and a legacy writers.json.
        await fsp.writeFile(path.join(dataDir, 'substack-example-com.json'), JSON.stringify({
            context: { version: '0.1', collector: 'substack', source: { publication: 'example.com' } },
            messages: [{ id: '1', author: 'a', text: 'hello', timestamp: '2026-12-01T00:00:00Z' }],
        }));
        await fsp.writeFile(path.join(dataDir, 'substack-example-com.meta.json'), JSON.stringify({
            title: 'example.com',
            kind: 'substack',
            source: { kind: 'substack', publication: 'example.com' },
            messageCount: 1,
            savedAt: 1000,
        }));
        const invite = createInvite(dataDir, 'writer@example.org');

        const handle = await startServer({
            port: 0,
            host: '127.0.0.1',
            dataDir,
            staticDir,
            relayBase: 'http://127.0.0.1:1',
            log: () => {},
        });
        const base = `http://127.0.0.1:${handle.port}`;

        try {
            // Private writer state is never reachable as a dataset.
            const writersRes = await fetch(`${base}/datasets/writers`);
            assert.equal(writersRes.status, 404);
            const privateRes = await fetch(`${base}/datasets/.private`);
            assert.equal(privateRes.status, 400);

            // Missing source for an unauthenticated reader returns 404 with code: 'not_collected' and no canCollect field.
            const missingRes = await fetch(`${base}/substack/not-there.substack.com`);
            assert.equal(missingRes.status, 404);
            const missingBody = await missingRes.json();
            assert.equal(missingBody.code, 'not_collected');
            assert.equal('canCollect' in missingBody, false);

            // Accept invite to obtain a writer session cookie.
            const inviteRes = await fetch(`${base}/invite/${invite.token}`, { redirect: 'manual' });
            assert.equal(inviteRes.status, 302);
            const setCookie = inviteRes.headers.get('set-cookie');
            assert.ok(setCookie && setCookie.startsWith(`${SESSION_COOKIE}=`));
            const cookie = setCookie.split(';')[0];

            // Writer PUT over a collected source is refused with 409 and preserves raw source + meta.
            const clobberBody = JSON.stringify({ points: [] });
            const clobberRes = await fetch(`${base}/datasets/substack-example-com`, {
                method: 'PUT',
                headers: {
                    'Cookie': cookie,
                    'Content-Type': 'application/json',
                    'Content-Length': String(Buffer.byteLength(clobberBody)),
                    'X-Nooscope-Title': 'Accidental map',
                },
                body: clobberBody,
            });
            assert.equal(clobberRes.status, 409);
            const preservedMeta = JSON.parse(await fsp.readFile(path.join(dataDir, 'substack-example-com.meta.json'), 'utf8'));
            assert.equal(preservedMeta.kind, 'substack');
            assert.equal(preservedMeta.messageCount, 1);

            // Writer PUT for a normal map dataset works and can be overwritten.
            const mapBody = JSON.stringify({ version: '0.1', sources: [], points: [{ x: 0, y: 0 }] });
            const saveRes = await fetch(`${base}/datasets/my-map`, {
                method: 'PUT',
                headers: {
                    'Cookie': cookie,
                    'Content-Type': 'application/json',
                    'Content-Length': String(Buffer.byteLength(mapBody)),
                    'X-Nooscope-Title': 'My Map',
                    'X-Nooscope-Points': '1',
                },
                body: mapBody,
            });
            assert.equal(saveRes.status, 201);
            const overwriteRes = await fetch(`${base}/datasets/my-map`, {
                method: 'PUT',
                headers: {
                    'Cookie': cookie,
                    'Content-Type': 'application/json',
                    'Content-Length': String(Buffer.byteLength(mapBody)),
                    'X-Nooscope-Title': 'My Map v2',
                    'X-Nooscope-Points': '1',
                },
                body: mapBody,
            });
            assert.equal(overwriteRes.status, 201);
        } finally {
            await handle.close();
        }
    });
});
