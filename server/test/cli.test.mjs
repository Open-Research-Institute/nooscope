import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSnapshot } from '../lib/format.mjs';
import { writeSnapshot } from '../lib/store.mjs';

const execFileAsync = promisify(execFile);
const here = path.dirname(fileURLToPath(import.meta.url));
const cliPath = path.resolve(here, '../bin/nooscope.mjs');

async function runCli(args) {
    return execFileAsync(process.execPath, [cliPath, ...args]);
}

test('CLI --help and per-command help print cleanly', async () => {
    const root = await runCli(['--help']);
    assert.match(root.stdout, /Usage:\s+nooscope <command>/);
    const collect = await runCli(['collect', '--help']);
    assert.match(collect.stdout, /nooscope collect <url>/);
    const derive = await runCli(['help', 'derive']);
    assert.match(derive.stdout, /nooscope derive <map\|lexicon>/);
});

test('CLI derive lexicon accepts shorthand source key and ls lists store', async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'nooscope-cli-test-'));
    try {
        const snap = buildSnapshot(
            { collector: 'hackernews', source: 'https://news.ycombinator.com/item?id=42', collectedAt: '2026-12-24T10:00:00Z' },
            [{ id: '42', author: 'alice', text: 'protocol design and open tools', timestamp: '2026-12-24T09:00:00Z' }],
        );
        await writeSnapshot(dir, 'hn-42', snap);

        const derived = await runCli(['derive', 'lexicon', 'hn-42', '-s', dir]);
        assert.match(derived.stdout, /saved derived\/lexicon\/[a-f0-9]+\.json/);

        const listed = await runCli(['ls', '-s', dir]);
        assert.match(listed.stdout, /Snapshots \(1\)/);
        assert.match(listed.stdout, /hn-42/);
        assert.match(listed.stdout, /Derived \(1\)/);

        // Re-collecting the same URL without --refresh skips without hitting the network
        const skipped = await runCli(['collect', 'https://news.ycombinator.com/item?id=42', '-s', dir]);
        assert.match(skipped.stdout, /already collected at sources\/hn-42\/messages\.json: 1 messages, 2026-12-24T10:00:00Z — pass --refresh to re-collect/);

        // A partial snapshot says so
        const partial = buildSnapshot({ ...snap.context, report: { complete: false, stoppedEarly: 'reached limit of 1' } }, snap.messages);
        await writeSnapshot(dir, 'hn-42', partial, { overwrite: true });
        const skippedPartial = await runCli(['collect', 'https://news.ycombinator.com/item?id=42', '-s', dir]);
        assert.match(skippedPartial.stdout, /\(partial: reached limit of 1\) — pass --refresh/);
    } finally {
        await fsp.rm(dir, { recursive: true, force: true });
    }
});

test('CLI derive shorthand prefers messages.json over renamed snapshots', async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'nooscope-cli-prefer-'));
    try {
        const current = buildSnapshot(
            { collector: 'hackernews', source: 'https://news.ycombinator.com/item?id=77', collectedAt: '2026-12-24T12:00:00Z' },
            [{ id: '77', author: 'alice', text: 'current fresh snapshot token', timestamp: '2026-12-24T11:00:00Z' }],
        );
        await writeSnapshot(dir, 'hn-77', current);

        // Place a renamed older snapshot that sorts alphabetically AFTER messages.json
        const archived = buildSnapshot(
            { collector: 'hackernews', source: 'https://news.ycombinator.com/item?id=77', collectedAt: '2026-12-24T08:00:00Z' },
            [{ id: '77', author: 'alice', text: 'archived old snapshot token', timestamp: '2026-12-24T07:00:00Z' }],
        );
        await fsp.writeFile(
            path.join(dir, 'sources', 'hn-77', 'v1-old.json'),
            JSON.stringify(archived, null, 2) + '\n',
            'utf8',
        );

        const derived = await runCli(['derive', 'lexicon', 'hn-77', '-s', dir]);
        const match = derived.stdout.match(/saved (derived\/lexicon\/[a-f0-9]+\.json)/);
        assert.ok(match);
        const lex = JSON.parse(await fsp.readFile(path.join(dir, match[1]), 'utf8'));
        assert.deepEqual(lex._meta.inputs, ['sources/hn-77/messages.json']);
    } finally {
        await fsp.rm(dir, { recursive: true, force: true });
    }
});
