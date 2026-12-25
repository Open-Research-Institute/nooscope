#!/usr/bin/env node
import fsp from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { loadEnv } from '../lib/env.mjs';
import { sourceKeyFromUrl } from '../lib/keys.mjs';
import {
    DEFAULT_SNAPSHOT_FILENAME,
    readStoreFile,
    rebuildIndex,
    snapshotPath,
    storeFileExists,
    syncFromRemote,
    writeDerived,
    writeSnapshot,
} from '../lib/store.mjs';
import { startStoreServer } from '../lib/http.mjs';
import { collectUrl } from '../collectors/index.mjs';
import { DEFAULT_EMBED_MODEL, embedItems } from '../derive/embed.mjs';
import { dedupeItems } from '../derive/dedup.mjs';
import { projectItems } from '../derive/project.mjs';
import { lexiconItems } from '../derive/lexicon.mjs';

const HELP = {
    root: `nooscope — collect, derive, serve, and sync discourse stores

Usage:
  nooscope <command> [options]

Commands:
  collect <url>              Collect posts from a link into the store
  derive <map|lexicon> ...   Build a 2D map or word counts from saved snapshots
  serve                      Serve the store read-only over HTTP (CORS: *)
  sync <remote-store-url>    Pull missing snapshots and views from another store
  ls                         List saved snapshots and derived views in the store
  index                      Rebuild index.json from files on disk
  help [command]             Show help for a command

Global options:
  -s, --store <dir>          Store directory (default: $NOOSCOPE_STORE or ./store)
  -h, --help                 Show help

Run "nooscope <command> --help" for command options and examples.
`,
    collect: `Usage: nooscope collect <url> [options]

Collect posts from Hacker News, Bluesky, YouTube, Substack, or Community Archive.

Options:
  -s, --store <dir>          Store directory (default: $NOOSCOPE_STORE or ./store)
  -c, --collector <name>     Force collector (e.g. substack for custom domains)
  -n, --max <count>          Limit number of posts/tweets collected
      --from <YYYY-MM-DD>    Start date (X / Community Archive)
      --to <YYYY-MM-DD>      End date (X / Community Archive)
      --refresh              Re-collect and overwrite an existing snapshot
  -h, --help                 Show this help

Examples:
  nooscope collect "https://news.ycombinator.com/item?id=41234567"
  nooscope collect "https://news.ycombinator.com/item?id=41234567" --refresh
  nooscope collect "https://www.astralcodexten.com" -c substack -n 50
  nooscope collect "https://x.com/visakanv" --from 2024-01-01 --to 2024-12-31
`,
    derive: `Usage: nooscope derive <map|lexicon> <key-or-snapshot...> [options]

Build a derived view from one or more snapshots.
You can pass a source key (like "hn-41234567" to use sources/hn-41234567/messages.json)
or an explicit snapshot path (like "sources/hn-41234567/messages.json").

Options:
  -s, --store <dir>          Store directory (default: $NOOSCOPE_STORE or ./store)
  -m, --method <name>        Map projection: pca, umap, or tsne (default: pca)
      --model <name>         Embedding model (default: text-embedding-3-small)
  -d, --dedup                Drop near-duplicate posts before projecting
      --rarefaction <n>      Lexicon rarefaction target (default: 500)
      --limit <n>            Max n-grams per table (default: 100)
      --cache <dir>          Embedding cache directory
  -h, --help                 Show this help

Examples:
  nooscope derive lexicon hn-41234567
  nooscope derive map hn-41234567 -m umap
  nooscope derive map hn-41234567 bsky-alice.bsky.social-3kxyz -m umap -d
`,
    serve: `Usage: nooscope serve [options]

Serve the store read-only over HTTP with Access-Control-Allow-Origin: *.

Options:
  -s, --store <dir>          Store directory (default: $NOOSCOPE_STORE or ./store)
  -p, --port <port>          Port to listen on (default: $PORT or 8787)
      --host <addr>          Host to bind (default: $HOST or 127.0.0.1)
  -h, --help                 Show this help

Examples:
  nooscope serve
  nooscope serve -p 8787 -s /var/lib/nooscope
`,
    sync: `Usage: nooscope sync <remote-store-url> [options]

Download missing snapshots and derived views from another store, verifying SHA-256 hashes.
Local snapshots that differ from the remote are reported and kept unless you pass --refresh.

Options:
  -s, --store <dir>          Store directory (default: $NOOSCOPE_STORE or ./store)
      --refresh              Overwrite local snapshots that differ from the remote
  -h, --help                 Show this help

Example:
  nooscope sync https://store.example.org
`,
    ls: `Usage: nooscope ls [options]

List saved snapshots and derived views in the store.

Options:
  -s, --store <dir>          Store directory (default: $NOOSCOPE_STORE or ./store)
  -h, --help                 Show this help
`,
    index: `Usage: nooscope index [options]

Rebuild index.json by scanning sources/ and derived/ on disk.

Options:
  -s, --store <dir>          Store directory (default: $NOOSCOPE_STORE or ./store)
  -h, --help                 Show this help
`,
};

const CLI_OPTIONS = {
    store: { type: 'string', short: 's' },
    port: { type: 'string', short: 'p' },
    host: { type: 'string' },
    collector: { type: 'string', short: 'c' },
    max: { type: 'string', short: 'n' },
    from: { type: 'string' },
    to: { type: 'string' },
    refresh: { type: 'boolean' },
    method: { type: 'string', short: 'm' },
    model: { type: 'string' },
    dedup: { type: 'boolean', short: 'd' },
    rarefaction: { type: 'string' },
    limit: { type: 'string' },
    cache: { type: 'string' },
    help: { type: 'boolean', short: 'h' },
};

// Resolves either a snapshot path ("sources/hn-1/messages.json") or a shorthand
// source key ("hn-1", preferring messages.json if present, else the latest .json).
async function resolveSnapshotPath(storeDir, input) {
    if (input.endsWith('.json')) {
        return path.isAbsolute(input)
            ? path.relative(storeDir, input).split(path.sep).join('/')
            : input.replace(/^\/+/, '');
    }

    const dir = path.join(storeDir, 'sources', input);
    let files;
    try {
        files = (await fsp.readdir(dir)).filter((f) => f.endsWith('.json')).sort();
    } catch (err) {
        if (err.code === 'ENOENT') {
            throw new Error(`No snapshots found for source key "${input}" in ${storeDir}`);
        }
        throw err;
    }
    if (files.length === 0) {
        throw new Error(`No snapshots found for source key "${input}" in ${storeDir}`);
    }
    const chosen = files.includes(DEFAULT_SNAPSHOT_FILENAME)
        ? DEFAULT_SNAPSHOT_FILENAME
        : files[files.length - 1];
    return path.posix.join('sources', input, chosen);
}

// Collectors set report.complete to false when a limit or an error cut them short.
function partialNote({ context }) {
    return context.report?.complete === false ? ` (partial: ${context.report.stoppedEarly})` : '';
}

async function main() {
    loadEnv();

    let parsed;
    try {
        parsed = parseArgs({ args: process.argv.slice(2), options: CLI_OPTIONS, allowPositionals: true });
    } catch (err) {
        console.error(`${err.message}\n\nRun "nooscope --help" for usage.`);
        process.exit(1);
    }

    const { values: flags, positionals } = parsed;
    const [rawCmd, ...positional] = positionals;
    const cmd = rawCmd === 'list' ? 'ls' : rawCmd;

    if (!cmd || cmd === 'help') {
        const topic = cmd === 'help' ? positional[0] : null;
        process.stdout.write(HELP[topic] || HELP.root);
        return;
    }

    if (flags.help) {
        process.stdout.write(HELP[cmd] || HELP.root);
        return;
    }

    const storeDir = path.resolve(flags.store || process.env.NOOSCOPE_STORE || './store');

    if (cmd === 'serve') {
        const port = Number(flags.port || process.env.PORT || 8787);
        const host = flags.host || process.env.HOST || '127.0.0.1';
        const info = await startStoreServer({ storeDir, port, host });
        console.log(`nooscope store on http://${info.host}:${info.port} (dir: ${info.storeDir})`);
        return;
    }

    if (cmd === 'index') {
        const idx = await rebuildIndex(storeDir);
        console.log(`indexed ${idx.sources.length} snapshots, ${idx.derived.length} derived files in ${storeDir}`);
        return;
    }

    if (cmd === 'ls') {
        const idx = await rebuildIndex(storeDir);
        console.log(`Store: ${storeDir}`);
        console.log(`Snapshots (${idx.sources.length}):`);
        for (const s of idx.sources) {
            console.log(`  ${s.key}  ${s.collectedAt}  (${s.messageCount} msgs)  ${s.path}`);
        }
        console.log(`Derived (${idx.derived.length}):`);
        for (const d of idx.derived) {
            console.log(`  ${d.step}  ${d.hash}  ${d.path}`);
        }
        return;
    }

    if (cmd === 'sync') {
        const remote = positional[0];
        if (!remote) {
            console.error(HELP.sync);
            process.exit(1);
        }
        const res = await syncFromRemote(storeDir, remote, {
            overwrite: Boolean(flags.refresh),
            onLog: (m) => console.log(m),
        });
        console.log(`sync complete: ${res.downloaded} downloaded, ${res.skipped} already present`);
        if (res.differing > 0) {
            console.log(`${res.differing} local snapshot(s) differ from the remote — pass --refresh to overwrite them`);
        }
        return;
    }

    if (cmd === 'collect') {
        const url = positional[0];
        if (!url) {
            console.error(HELP.collect);
            process.exit(1);
        }
        const { key: resolvedKey } = sourceKeyFromUrl(url, {
            collector: flags.collector,
            from: flags.from,
            to: flags.to,
        });
        const existingPath = snapshotPath(resolvedKey);
        if (!flags.refresh && await storeFileExists(storeDir, existingPath)) {
            const { data } = await readStoreFile(storeDir, existingPath);
            console.log(`already collected at ${existingPath}: ${data.messages.length} messages, ${data.context.collectedAt}${partialNote(data)} — pass --refresh to re-collect`);
            return;
        }
        const max = flags.max ? Number(flags.max) : Infinity;
        const { key, snapshot } = await collectUrl(url, {
            collector: flags.collector,
            from: flags.from,
            to: flags.to,
            maxPosts: max,
            maxTweets: max,
            onLog: (m) => console.log(`[collect] ${m}`),
        });
        const written = await writeSnapshot(storeDir, key, snapshot, { overwrite: Boolean(flags.refresh) });
        console.log(`saved ${written.path} (key: ${key}, ${snapshot.messages.length} messages, ${written.bytes} bytes)${partialNote(snapshot)}`);
        return;
    }

    if (cmd === 'derive') {
        const [step, ...targets] = positional;
        if (!step || targets.length === 0) {
            console.error(HELP.derive);
            process.exit(1);
        }

        const loaded = await Promise.all(targets.map(async (target) => {
            const rel = await resolveSnapshotPath(storeDir, target);
            const file = await readStoreFile(storeDir, rel);
            return {
                relPath: file.path,
                sha256: file.sha256,
                fileName: path.basename(file.path),
                context: file.data.context,
                messages: file.data.messages,
            };
        }));

        const inputs = loaded.map((f) => ({ path: f.relPath, sha256: f.sha256 }));

        if (step === 'lexicon') {
            const rarefactionTarget = flags.rarefaction ? Number(flags.rarefaction) : 500;
            const ngramLimit = flags.limit ? Number(flags.limit) : 100;
            const data = lexiconItems(loaded, { rarefactionTarget, ngramLimit });
            const written = await writeDerived(storeDir, {
                step: 'lexicon',
                inputs,
                params: { rarefactionTarget, ngramLimit },
                data,
            });
            console.log(`saved ${written.path} (${data.sources.length} sources, ${written.bytes} bytes)`);
            return;
        }

        if (step === 'map') {
            const apiKey = process.env.OPENAI_API_KEY;
            if (!apiKey) {
                console.error('Error: OPENAI_API_KEY is required for "nooscope derive map".');
                process.exit(1);
            }
            const method = flags.method || 'pca';
            const model = flags.model || DEFAULT_EMBED_MODEL;
            const cacheDir = flags.cache || process.env.NOOSCOPE_CACHE_DIR || path.join(storeDir, '.cache');
            let embedded = await embedItems(loaded, {
                apiKey,
                model,
                cacheDir,
                onLog: (m) => console.log(`[embed] ${m}`),
            });
            if (flags.dedup) {
                embedded = await dedupeItems(embedded, { onLog: (m) => console.log(`[dedup] ${m}`) });
            }
            const data = await projectItems(embedded, {
                method,
                onLog: (m) => console.log(`[project] ${m}`),
            });
            const written = await writeDerived(storeDir, {
                step: 'map',
                inputs,
                params: { method, model, ...(flags.dedup ? { dedup: true } : {}) },
                data,
            });
            console.log(`saved ${written.path} (${data.points.length} points, ${written.bytes} bytes)`);
            return;
        }

        console.error(`Unknown derive step "${step}". Available: map, lexicon`);
        process.exit(1);
    }

    console.error(`Unknown command "${cmd}".\n\n${HELP.root}`);
    process.exit(1);
}

main().catch((err) => {
    console.error(err.message || err);
    process.exit(1);
});
