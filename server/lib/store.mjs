// Plain-file Noöscope store:
//   <store>/index.json
//   <store>/sources/<key>/messages.json
//   <store>/derived/<step>/<hash>.json

import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { SPEC_VERSION, compareMessages, validateSnapshot } from './format.mjs';

export const DEFAULT_SNAPSHOT_FILENAME = 'messages.json';

export function snapshotPath(key) {
    return path.posix.join('sources', key, DEFAULT_SNAPSHOT_FILENAME);
}

export async function storeFileExists(storeDir, relPath) {
    try {
        await fsp.access(path.join(storeDir, relPath));
        return true;
    } catch (err) {
        if (err.code === 'ENOENT') return false;
        throw err;
    }
}

export function sha256Buffer(buf) {
    return crypto.createHash('sha256').update(buf).digest('hex');
}

export function canonicalJson(value) {
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
    const keys = Object.keys(value).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
}

export function derivedHash({ step, inputs, params = {} }) {
    const sortedInputs = [...inputs].sort((a, b) => a.path.localeCompare(b.path));
    const payload = canonicalJson({ step, inputs: sortedInputs, params });
    return crypto.createHash('sha256').update(payload).digest('hex').slice(0, 16);
}

async function atomicWriteFile(filePath, content) {
    await fsp.mkdir(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.tmp-${crypto.randomUUID()}`;
    try {
        await fsp.writeFile(tmp, content);
        await fsp.rename(tmp, filePath);
    } catch (err) {
        await fsp.rm(tmp, { force: true });
        throw err;
    }
}

async function listJsonFiles(dir) {
    let entries;
    try {
        entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch (err) {
        if (err.code === 'ENOENT') return [];
        throw err;
    }
    const out = [];
    for (const entry of entries) {
        if (entry.name.startsWith('.')) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            out.push(...await listJsonFiles(full));
        } else if (entry.name.endsWith('.json')) {
            out.push(full);
        }
    }
    return out;
}

// Writes a snapshot under sources/<key>/messages.json.
// Refuses to overwrite unless { overwrite: true } is explicitly passed.
export async function writeSnapshot(storeDir, key, snapshot, { overwrite = false } = {}) {
    validateSnapshot(snapshot);
    const relPath = snapshotPath(key);
    const fullPath = path.join(storeDir, relPath);

    if (!overwrite && await storeFileExists(storeDir, relPath)) {
        throw new Error(`Snapshot already exists (refusing to overwrite): ${relPath}`);
    }

    const buf = Buffer.from(JSON.stringify(snapshot, null, 2) + '\n', 'utf8');
    await atomicWriteFile(fullPath, buf);
    await rebuildIndex(storeDir);

    return { path: relPath, sha256: sha256Buffer(buf), bytes: buf.length };
}

// Writes a derived artifact under derived/<step>/<hash>.json.
// Stores lightweight provenance metadata on the file's `_meta` block if not present.
export async function writeDerived(storeDir, { step, inputs, params = {}, data }) {
    const hash = derivedHash({ step, inputs, params });
    const relPath = path.posix.join('derived', step, `${hash}.json`);
    const fullPath = path.join(storeDir, relPath);

    const payload = {
        ...data,
        _meta: {
            step,
            hash,
            inputs: inputs.map((i) => i.path).sort(),
            params,
            derivedAt: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
        },
    };
    const buf = Buffer.from(JSON.stringify(payload, null, 2) + '\n', 'utf8');
    await atomicWriteFile(fullPath, buf);
    await rebuildIndex(storeDir);

    return { step, hash, path: relPath, sha256: sha256Buffer(buf), bytes: buf.length };
}

export async function readStoreFile(storeDir, relPath) {
    const fullPath = path.join(storeDir, relPath);
    const buf = await fsp.readFile(fullPath);
    return { path: relPath, sha256: sha256Buffer(buf), bytes: buf.length, data: JSON.parse(buf.toString('utf8')) };
}

// Rebuilds <store>/index.json from the actual files on disk.
export async function rebuildIndex(storeDir) {
    const sources = [];
    for (const full of await listJsonFiles(path.join(storeDir, 'sources'))) {
        const relPath = path.relative(storeDir, full).split(path.sep).join('/');
        const parts = relPath.split('/');
        if (parts.length !== 3) continue; // sources/<key>/<file>.json
        const key = parts[1];
        const buf = await fsp.readFile(full);
        const parsed = JSON.parse(buf.toString('utf8'));
        sources.push({
            key,
            collectedAt: parsed.context?.collectedAt ?? null,
            path: relPath,
            sha256: sha256Buffer(buf),
            bytes: buf.length,
            collector: parsed.context?.collector ?? null,
            source: parsed.context?.source ?? null,
            messageCount: Array.isArray(parsed.messages) ? parsed.messages.length : 0,
        });
    }
    sources.sort((a, b) => a.path.localeCompare(b.path));

    const derived = [];
    for (const full of await listJsonFiles(path.join(storeDir, 'derived'))) {
        const relPath = path.relative(storeDir, full).split(path.sep).join('/');
        const parts = relPath.split('/');
        if (parts.length !== 3) continue; // derived/<step>/<hash>.json
        const step = parts[1];
        const hash = path.basename(parts[2], '.json');
        const buf = await fsp.readFile(full);
        const parsed = JSON.parse(buf.toString('utf8'));
        derived.push({
            step,
            hash,
            path: relPath,
            sha256: sha256Buffer(buf),
            bytes: buf.length,
            inputs: parsed._meta?.inputs ?? [],
            params: parsed._meta?.params ?? {},
        });
    }
    derived.sort((a, b) => a.path.localeCompare(b.path));

    const index = {
        version: SPEC_VERSION,
        updatedAt: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
        sources,
        derived,
    };

    await atomicWriteFile(path.join(storeDir, 'index.json'), JSON.stringify(index, null, 2) + '\n');
    return index;
}

function describeDifference(relPath, local, remote) {
    const { onlyLocal, onlyRemote } = compareMessages(local.messages, remote.messages);
    const side = (snap) => `${snap.messages.length} messages, collected ${snap.context.collectedAt}`;
    return [
        `kept local ${relPath} (differs from remote)`,
        `  local:  ${side(local)}`,
        `  remote: ${side(remote)}`,
        `  ${onlyRemote.length} only in remote, ${onlyLocal.length} only in local`,
    ].join('\n');
}

// Pulls missing files from a remote store URL into storeDir.
// Existing snapshots that differ from the remote are reported, and only replaced
// with { overwrite: true }. TODO: merge them by message id instead. Verifies SHA-256 on every downloaded file.
export async function syncFromRemote(storeDir, remoteUrl, { overwrite = false, fetchImpl = fetch, onLog } = {}) {
    const base = remoteUrl.replace(/\/$/, '');
    const res = await fetchImpl(`${base}/index.json`);
    if (!res.ok) throw new Error(`Failed to fetch ${base}/index.json (${res.status})`);
    const remoteIndex = await res.json();

    const entries = [...(remoteIndex.sources || []), ...(remoteIndex.derived || [])];
    let downloaded = 0;
    let skipped = 0;
    let differing = 0;

    for (const entry of entries) {
        if (!entry.path || entry.path.includes('..') || (!entry.path.startsWith('sources/') && !entry.path.startsWith('derived/'))) {
            throw new Error(`Refusing unsafe remote path: "${entry.path}"`);
        }
        const dest = path.join(storeDir, entry.path);
        let localBuf = null;
        if (await storeFileExists(storeDir, entry.path)) {
            localBuf = await fsp.readFile(dest);
            // Derived paths already identify their inputs and settings, and their bytes
            // vary by derivedAt, so only snapshots are compared by content.
            const differs = entry.path.startsWith('sources/') && entry.sha256
                && sha256Buffer(localBuf) !== entry.sha256;
            if (!differs) {
                skipped++;
                continue;
            }
        }

        const fileRes = await fetchImpl(`${base}/${entry.path}`);
        if (!fileRes.ok) throw new Error(`Failed to fetch ${entry.path} (${fileRes.status})`);
        const buf = Buffer.from(await fileRes.arrayBuffer());
        if (entry.sha256) {
            const actual = sha256Buffer(buf);
            if (actual !== entry.sha256) {
                throw new Error(`SHA-256 mismatch for ${entry.path}: expected ${entry.sha256}, got ${actual}`);
            }
        }
        if (localBuf && !overwrite) {
            const local = validateSnapshot(JSON.parse(localBuf.toString('utf8')));
            const remote = validateSnapshot(JSON.parse(buf.toString('utf8')));
            onLog?.(describeDifference(entry.path, local, remote));
            differing++;
            continue;
        }
        await atomicWriteFile(dest, buf);
        downloaded++;
        onLog?.(`synced ${entry.path} (${buf.length} bytes)`);
    }

    const index = await rebuildIndex(storeDir);
    return { downloaded, skipped, differing, index };
}
