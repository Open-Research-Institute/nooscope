import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const serverRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Loads KEY=VALUE pairs from ./.env, <server>/.env, or /etc/nooscope.env
// without overriding variables already set in the environment.
export function loadEnv(paths = ['.env', path.join(serverRoot, '.env'), '/etc/nooscope.env']) {
    const seen = new Set();
    for (const file of paths) {
        if (!file) continue;
        const resolved = path.resolve(file);
        if (seen.has(resolved) || !fs.existsSync(resolved)) continue;
        seen.add(resolved);

        const text = fs.readFileSync(resolved, 'utf8');
        for (const rawLine of text.split(/\r?\n/)) {
            const line = rawLine.trim();
            if (!line || line.startsWith('#')) continue;
            const eq = line.indexOf('=');
            if (eq === -1) continue;
            const key = line.slice(0, eq).trim();
            let val = line.slice(eq + 1).trim();
            if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
                val = val.slice(1, -1);
            }
            if (!(key in process.env)) process.env[key] = val;
        }
    }
}
