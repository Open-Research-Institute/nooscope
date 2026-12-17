// Server-side collection: turn "give me defender.substack.com" (or an x.com account, or a fixed
// time window) into the collector's export, save it in DATA_DIR, and report progress while it runs.
//
// The collectors themselves are the same files the browser run page uses
// (src/collectors/...): Substack through the relay's guarded fetch, Community Archive directly
// with this server's own key. Nothing here knows about HTTP; server.mjs calls it.

import fsp from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { collect as collectSubstack, summarize as summarizeSubstack } from '../../src/collectors/substack/collect.js';
import { parsePublication } from '../../src/collectors/substack/api.js';
import { collect as collectCommunityArchive, summarize as summarizeCa, windowFromHours } from '../../src/collectors/communityarchive/collect.js';

const ACCOUNT_RE = /^[A-Za-z0-9_]{1,64}$/;

// Fixed windows only. An arbitrary "since date until date" would make endless near-identical
// copies on disk; an odd range is a one-off file someone uploads under their own name.
export const WINDOWS = { 'last-24h': 24, 'last-7d': 24 * 7 };

/** Validate and normalise a request into the spec everything else uses. Throws with a message a person can read. */
export function sourceSpec({ kind, publication, account, window }) {
    if (kind === 'substack') {
        const host = parsePublication(publication);
        return { kind: 'substack', publication: host };
    }
    if (kind === 'communityarchive' || kind === 'ca') {
        if (window) {
            const hours = WINDOWS[window];
            if (!hours) throw new Error(`Unknown window "${window}". Use ${Object.keys(WINDOWS).join(' or ')}.`);
            return { kind: 'communityarchive', window, windowHours: hours };
        }
        const name = String(account || '').trim().replace(/^@/, '');
        if (!ACCOUNT_RE.test(name)) throw new Error(`"${account}" doesn't look like an x.com account name.`);
        return { kind: 'communityarchive', account: name };
    }
    throw new Error(`Unknown source kind "${kind}". Use "substack" or "communityarchive".`);
}

const slug = (text) => text.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64);

/** The name the source is stored under: the request itself, so the same request hits the cache. */
export function sourceName(spec) {
    if (spec.kind === 'substack') return slug(`substack-${spec.publication}`);
    if (spec.window) return slug(`ca-${spec.window}`);
    return slug(`ca-account-${spec.account}`);
}

export function sourceTitle(spec) {
    if (spec.kind === 'substack') return spec.publication;
    if (spec.window) return `Community Archive, ${spec.window.replace('last-', 'last ')}`;
    return `@${spec.account} (Community Archive)`;
}

const dataFile = (dataDir, name) => path.join(dataDir, `${name}.json`);
const metaFile = (dataDir, name) => path.join(dataDir, `${name}.meta.json`);

export async function hasSource(dataDir, name) {
    try { await fsp.access(dataFile(dataDir, name)); return true; } catch { return false; }
}

/**
 * A collector bound to this server's settings.
 *   dataDir    where exports and their .meta.json files go
 *   relayBase  a relay base URL (the server starts one on 127.0.0.1 for Substack's guards)
 *   caKey      this server's Community Archive key (CA_API_KEY)
 *   maxPosts   stop Substack after this many essays (0/undefined: all)
 */
export function createCollector({ dataDir, relayBase, caKey, maxPosts = 0, log = () => {} } = {}) {
    const jobs = new Map();

    async function fetchExport(spec, onLog) {
        if (spec.kind === 'substack') {
            if (!relayBase) throw new Error('No relay is running, so Substack cannot be fetched.');
            const { exportData, summary } = await collectSubstack({
                publication: spec.publication,
                via: relayBase,
                maxPosts: maxPosts || Infinity,
                onLog,
            });
            if (!summary.complete) {
                throw new Error(`Substack stopped answering after ${summary.kept} essays (${summary.stoppedEarly}). Try again later.`);
            }
            if (!exportData.messages.length) {
                throw new Error(`${summary.listed} posts listed, ${summary.skipped} skipped (${JSON.stringify(summary.skippedByReason)}). Paid posts are left out.`);
            }
            onLog?.(`${summary.kept} free essays (${summary.skippedByReason.paid || 0} paid skipped)`);
            return exportData;
        }

        if (!caKey) throw new Error('This server has no Community Archive key (set CA_API_KEY).');
        const window = spec.windowHours ? windowFromHours(spec.windowHours) : undefined;
        const { exportData, summary } = await collectCommunityArchive({
            apiKey: caKey,
            account: spec.account,
            window,
            onLog,
        });
        if (!exportData.messages.length) {
            throw new Error(`${summary.fetched} tweets fetched, none kept (${JSON.stringify(summary.skippedByReason)}).`);
        }
        onLog?.(`${summary.kept} posts (${summary.skipped} skipped)`);
        return exportData;
    }

    async function save(spec, exportData) {
        const name = sourceName(spec);
        const meta = {
            title: sourceTitle(spec),
            kind: spec.kind,
            source: spec,
            messageCount: exportData.messages.length,
            savedAt: Date.now(),
        };
        // Write both files under temporary names, then rename: a reader never sees half a file,
        // and a failed collection never replaces a good one.
        const tmpJson = path.join(dataDir, `.tmp-${randomUUID()}`);
        const tmpMeta = path.join(dataDir, `.tmp-${randomUUID()}`);
        await fsp.writeFile(tmpJson, JSON.stringify(exportData));
        await fsp.writeFile(tmpMeta, JSON.stringify(meta));
        await fsp.rename(tmpJson, dataFile(dataDir, name));
        await fsp.rename(tmpMeta, metaFile(dataDir, name));
        return { name, meta };
    }

    /** Collect and save, waiting for the result. The command line uses this. */
    async function collectAndSave(spec, onLog = log) {
        const exportData = await fetchExport(spec, onLog);
        return save(spec, exportData);
    }

    /**
     * Collect in the background. Returns the job straight away; the same source being collected
     * twice returns the first job instead of starting a second scrape.
     */
    function start(spec) {
        const name = sourceName(spec);
        for (const job of jobs.values()) {
            if (job.name === name && job.status === 'running') return job;
        }

        const job = {
            id: randomUUID(),
            name,
            title: sourceTitle(spec),
            status: 'running',
            progress: 'starting...',
            startedAt: Date.now(),
        };
        jobs.set(job.id, job);

        (async () => {
            try {
                const exportData = await fetchExport(spec, (message) => { job.progress = message; log(`${name}: ${message}`); });
                const { meta } = await save(spec, exportData);
                job.status = 'done';
                job.progress = `${meta.messageCount} posts`;
                job.messageCount = meta.messageCount;
                job.finishedAt = Date.now();
                log(`${name}: done, ${meta.messageCount} posts`);
            } catch (err) {
                job.status = 'failed';
                job.error = err.message;
                job.finishedAt = Date.now();
                log(`${name}: failed, ${err.message}`);
            } finally {
                // Keep the list short: the newest 30 finished jobs are plenty for a status page.
                const finished = [...jobs.values()].filter((j) => j.status !== 'running').sort((a, b) => b.startedAt - a.startedAt);
                for (const old of finished.slice(30)) jobs.delete(old.id);
            }
        })();

        return job;
    }

    return { start, collectAndSave, jobs, getJob: (id) => jobs.get(id) || null };
}
