#!/usr/bin/env node
import path from 'node:path';
import { loadEnv } from '../lib/env.mjs';
import { readStoreFile, rebuildIndex, syncFromRemote, writeDerived, writeSnapshot } from '../lib/store.mjs';
import { startStoreServer } from '../lib/http.mjs';
import { collectUrl } from '../collectors/index.mjs';
import { DEFAULT_EMBED_MODEL, embedItems } from '../derive/embed.mjs';
import { dedupeItems } from '../derive/dedup.mjs';
import { projectItems } from '../derive/project.mjs';
import { lexiconItems } from '../derive/lexicon.mjs';

const USAGE = `nooscope — reference store, collector, and derive CLI

Usage:
  nooscope serve   [--store ./store] [--port 8787] [--host 127.0.0.1]
  nooscope index   [--store ./store]
  nooscope sync    <remote-store-url> [--store ./store]
  nooscope collect <url> [--store ./store] [--collector <name>]
  nooscope derive  <map|lexicon> <snapshot-path...> [--store ./store] [--method pca|umap|tsne]
`;

function parseFlags(argv) {
    const positional = [];
    const flags = {};
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg.startsWith('--')) {
            const key = arg.slice(2);
            const next = argv[i + 1];
            if (!next || next.startsWith('--')) {
                flags[key] = true;
            } else {
                flags[key] = next;
                i++;
            }
        } else {
            positional.push(arg);
        }
    }
    return { positional, flags };
}

async function main() {
    loadEnv();
    const [cmd, ...rest] = process.argv.slice(2);
    const { positional, flags } = parseFlags(rest);
    const storeDir = path.resolve(flags.store || process.env.NOOSCOPE_STORE || './store');

    if (!cmd || cmd === '-h' || cmd === '--help' || flags.help) {
        process.stdout.write(USAGE);
        return;
    }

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

    if (cmd === 'sync') {
        const remote = positional[0];
        if (!remote) {
            console.error('Usage: nooscope sync <remote-store-url> [--store ./store]');
            process.exit(1);
        }
        const res = await syncFromRemote(storeDir, remote, { onLog: (m) => console.log(m) });
        console.log(`sync complete: ${res.downloaded} downloaded, ${res.skipped} already present`);
        return;
    }

    if (cmd === 'collect') {
        const url = positional[0];
        if (!url) {
            console.error('Usage: nooscope collect <url> [--store ./store] [--collector substack] [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--max N]');
            process.exit(1);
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
        const written = await writeSnapshot(storeDir, key, snapshot);
        console.log(`saved ${written.path} (${snapshot.messages.length} messages, ${written.bytes} bytes)`);
        return;
    }

    if (cmd === 'derive') {
        const [step, ...snapshotPaths] = positional;
        if (!step || snapshotPaths.length === 0) {
            console.error('Usage: nooscope derive <map|lexicon> <sources/...json...> [--store ./store] [--method pca|umap|tsne] [--dedup]');
            process.exit(1);
        }

        const loaded = await Promise.all(snapshotPaths.map(async (p) => {
            const rel = path.isAbsolute(p) ? path.relative(storeDir, p).split(path.sep).join('/') : p.replace(/^\/+/, '');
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
                console.error('Error: OPENAI_API_KEY is required for derive map.');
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
                const epsilon = typeof flags.dedup === 'string' ? Number(flags.dedup) : 0.02;
                embedded = await dedupeItems(embedded, { epsilon, onLog: (m) => console.log(`[dedup] ${m}`) });
            }
            const data = await projectItems(embedded, {
                method,
                onLog: (m) => console.log(`[project] ${m}`),
            });
            const written = await writeDerived(storeDir, {
                step: 'map',
                inputs,
                params: { method, model, ...(flags.dedup ? { dedup: flags.dedup } : {}) },
                data,
            });
            console.log(`saved ${written.path} (${data.points.length} points, ${written.bytes} bytes)`);
            return;
        }

        console.error(`Unknown derive step "${step}". Available: map, lexicon`);
        process.exit(1);
    }

    console.error(`Unknown or not-yet-wired command "${cmd}".\n\n${USAGE}`);
    process.exit(1);
}

main().catch((err) => {
    console.error(err.message || err);
    process.exit(1);
});
