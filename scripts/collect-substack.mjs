#!/usr/bin/env node
// Substack collector command. Run with no options to see the help.
// The work happens in src/collectors/substack/collect.js; this file reads options, calls it,
// saves the result, reads it back, and prints what happened.
import fsSync from 'node:fs';
import path from 'node:path';
import { collect } from '../src/collectors/substack/collect.js';
import { parsePublication, SubstackError } from '../src/collectors/substack/api.js';
import { isCollectorExport, parseArgs } from './lib/collectorFiles.mjs';

const HELP = `Collect every free essay from one Substack publication into a nooscope posts file.

  npm run collect:substack -- <publication>              all free essays, newest first
  npm run collect:substack -- <publication> --max 20     stop after 20 free essays

<publication> is the publication's address, in any of these forms:
  name.substack.com · example.com (a custom domain) · https://www.example.com · a post link on it

Options:
  --max <n>        stop after n free essays
  -o <file.json>   where to save (default: data/sources/substack-<publication>-<time>.json)
  --help           this text

Paid posts are skipped (the API only gives a preview of them); each skip is listed in the
file's report section. No key needed. If the run has to stop part-way, the essays collected so
far are still saved, the report says "complete": false and why, and the command exits with 1.
It also saves as it goes (after every 25 posts), so a run that's killed or loses power leaves
its essays in the file, marked incomplete. Ctrl+C saves before exiting.`;

const log = (msg) => console.log(`[collect:substack] ${msg}`);
const fail = (msg) => { console.error(`[collect:substack] ${msg}`); process.exit(1); };

function defaultOutPath(host, now = new Date()) {
    const stamp = now.toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-');
    return `data/sources/substack-${host.replace(/^www\./, '').replace(/[^a-z0-9.-]/g, '-')}-${stamp}.json`;
}

// Write to a temporary file next to the target, read it back, then rename it into place. The
// rename is atomic, so the file at `filePath` is always a whole export: the last checkpoint or
// the final result, never half of one, even if the power goes in the middle of a save.
// Synchronous on purpose: it also runs from the signal handler, where the process is about to exit.
function saveExport(filePath, exportData) {
    fsSync.mkdirSync(path.dirname(filePath) || '.', { recursive: true });
    const tmp = `${filePath}.partial`;
    fsSync.writeFileSync(tmp, JSON.stringify(exportData, null, 2));
    const reread = JSON.parse(fsSync.readFileSync(tmp, 'utf-8'));
    if (!isCollectorExport(reread) || reread.messages.length !== exportData.messages.length) {
        throw new Error(`wrote ${tmp} but it did not read back as a valid export`);
    }
    fsSync.renameSync(tmp, filePath);
    return fsSync.statSync(filePath).size;
}

async function main() {
    const argv = process.argv.slice(2);
    if (argv.length === 0 || argv.includes('--help') || argv.includes('-h')) {
        console.log(HELP);
        return;
    }
    const args = parseArgs(argv, { flags: ['max'] });
    if (args._.length !== 1) fail('give exactly one publication (run with --help for examples)');
    const max = args.max ? Number(args.max) : Infinity;
    if (!(max > 0)) fail(`--max must be a positive number (got "${args.max}")`);

    const host = parsePublication(args._[0]);
    const out = args.out || defaultOutPath(host);

    // Saves as it goes: after every page of the list (25 posts), the file is rewritten with
    // everything so far, marked incomplete. Ctrl+C or a kill saves the latest state before exiting.
    let latest = null;
    const onProgress = (snapshot, { pageDone }) => {
        latest = snapshot;
        if (pageDone && snapshot.messages.length) {
            saveExport(out, snapshot);
            log(`checkpoint: ${snapshot.messages.length} essays saved to ${out}`);
        }
    };
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
        process.on(signal, () => {
            if (latest?.messages.length) {
                latest.report.stoppedEarly = `interrupted (${signal})`;
                latest.report.complete = false;
                latest.report.finishedAt = new Date().toISOString();
                saveExport(out, latest);
                console.error(`[collect:substack] INTERRUPTED (${signal}): saved the ${latest.messages.length} essays collected so far to ${out}, marked incomplete`);
            } else {
                console.error(`[collect:substack] INTERRUPTED (${signal}) before any essay was collected; nothing saved`);
            }
            process.exit(130);
        });
    }

    const { exportData, summary } = await collect({ publication: host, maxPosts: max, onLog: log, onProgress });
    if (exportData.messages.length === 0) {
        fail(summary.stoppedEarly
            ? `stopped before collecting anything: ${summary.stoppedEarly}`
            : `no free essays found on ${host} (${summary.listed} listed, ${summary.skipped} skipped: ${JSON.stringify(summary.skippedByReason)})`);
    }
    const bytes = saveExport(out, exportData);

    log(`listed ${summary.listed} · kept ${summary.kept} · ${summary.requests} requests`);
    log(summary.skipped ? `skipped: ${summary.skipped} ${JSON.stringify(summary.skippedByReason)} (each listed in report.skipped)` : 'skipped: 0');
    log(`saved ${out} (${bytes} bytes), read back OK`);
    if (!summary.complete) {
        fail(`INCOMPLETE: stopped early, so the file has only the ${summary.kept} essays collected before this: ${summary.stoppedEarly}`);
    }
}

main().catch((err) => {
    if (err instanceof SubstackError) fail(err.message);
    console.error(err.stack || err.message);
    process.exit(1);
});
