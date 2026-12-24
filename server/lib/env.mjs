import fs from 'node:fs';

// Loads KEY=VALUE pairs from .env or /etc/nooscope.env without overriding
// variables already set in the environment.
export function loadEnv(paths = ['.env', '/etc/nooscope.env']) {
    for (const file of paths) {
        if (!file || !fs.existsSync(file)) continue;
        const text = fs.readFileSync(file, 'utf8');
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
