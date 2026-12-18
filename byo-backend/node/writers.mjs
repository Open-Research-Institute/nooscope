// Who may write to this server, and the invite links that put them there.
//
// One small JSON file in DATA_DIR/.private/writers.json (outside the public datasets root):
//
//   { "writers":  [{ "email": "...", "addedAt": 0 }],
//     "invites":  [{ "token": "...", "email": "...", "createdAt": 0, "expiresAt": 0, "usedAt": 0 }],
//     "sessions": [{ "id": "...", "email": "...", "createdAt": 0 }] }
//
// A writer is an email on the list. A session is a browser that clicked an invite link; the
// browser keeps its session id in a cookie. Revoking the email drops its sessions too, so the
// cookie stops working immediately.
//
// Read and written with sync calls on purpose: the file is tiny, the server is one process, and
// a read-modify-write that can't interleave is worth more here than non-blocking I/O.

import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

const PRIVATE_DIR = '.private';
const FILE = 'writers.json';
const DEFAULT_HOURS = 24;
export const SESSION_COOKIE = 'nooscope_session';
const SESSION_MAX_AGE_S = 365 * 24 * 3600;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const privateDirFor = (dataDir) => path.join(dataDir, PRIVATE_DIR);
const fileFor = (dataDir) => path.join(privateDirFor(dataDir), FILE);
const legacyFileFor = (dataDir) => path.join(dataDir, FILE);
const newToken = () => randomBytes(24).toString('hex');

function normalizeEmail(email) {
    const value = String(email || '').trim().toLowerCase();
    if (!EMAIL_RE.test(value)) throw new Error(`"${email}" doesn't look like an email address.`);
    return value;
}

function parseStateFile(file) {
    const raw = fs.readFileSync(file, 'utf8');
    let state;
    try {
        state = JSON.parse(raw);
    } catch (err) {
        throw new Error(`Could not parse ${file}: ${err.message}`);
    }
    if (!state || typeof state !== 'object' || Array.isArray(state)) {
        throw new Error(`Invalid writer state in ${file}: expected a JSON object.`);
    }
    return {
        writers: Array.isArray(state.writers) ? state.writers : [],
        invites: Array.isArray(state.invites) ? state.invites : [],
        sessions: Array.isArray(state.sessions) ? state.sessions : [],
    };
}

// Only a missing file (ENOENT) means "no writers yet". Parse or permission errors throw loudly
// instead of silently pretending the list is empty and wiping writers.json on the next write.
function read(dataDir) {
    const primary = fileFor(dataDir);
    try {
        return parseStateFile(primary);
    } catch (err) {
        if (err.code !== 'ENOENT') throw err;
    }

    // One-time fallback for servers that stored writers.json in DATA_DIR directly.
    const legacy = legacyFileFor(dataDir);
    try {
        return parseStateFile(legacy);
    } catch (err) {
        if (err.code === 'ENOENT') return { writers: [], invites: [], sessions: [] };
        throw err;
    }
}

// Group-writable (0660) and replaced atomically: the service and the command line (the owner
// and a member of the service's group) both write this file, and neither should be able to
// leave the other reading half of it.
function write(dataDir, state) {
    const dir = privateDirFor(dataDir);
    const existed = fs.existsSync(dir);
    fs.mkdirSync(dir, { recursive: true, mode: 0o770 });
    if (!existed) {
        try { fs.chmodSync(dir, 0o770); } catch { /* ignore if not owner */ }
    }
    const file = fileFor(dataDir);
    const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o660 });
    fs.chmodSync(tmp, 0o660);
    fs.renameSync(tmp, file);

    // If we just migrated from an older DATA_DIR/writers.json, remove the legacy copy now that
    // the private copy is safely in place.
    try { fs.unlinkSync(legacyFileFor(dataDir)); } catch (err) {
        if (err.code !== 'ENOENT') throw err;
    }
}

export function listWriters(dataDir) {
    return read(dataDir).writers.map((w) => w.email).sort();
}

/**
 * If an older server left writers.json directly inside DATA_DIR, move it into
 * DATA_DIR/.private/writers.json so nothing private sits next to public datasets.
 */
export function migrateLegacyWriters(dataDir) {
    if (fs.existsSync(fileFor(dataDir)) || !fs.existsSync(legacyFileFor(dataDir))) return false;
    const state = parseStateFile(legacyFileFor(dataDir));
    write(dataDir, state);
    return true;
}

/**
 * Put an email on the list and hand back a one-use invite link's token.
 * `hours` is how long the link stays usable; the default is one day.
 */
export function createInvite(dataDir, email, { hours = DEFAULT_HOURS } = {}) {
    const value = normalizeEmail(email);
    const h = Number(hours);
    if (!Number.isFinite(h) || h <= 0) throw new Error(`--expires must be a positive number of hours (got "${hours}").`);

    const state = read(dataDir);
    const now = Date.now();
    const invite = { token: newToken(), email: value, createdAt: now, expiresAt: now + h * 3600_000 };

    // Unused links that ran out are noise; drop them as we go.
    state.invites = state.invites.filter((i) => i.usedAt || i.expiresAt > now);
    state.invites.push(invite);
    write(dataDir, state);

    return { ...invite, hours: h };
}

export function revoke(dataDir, email) {
    const value = normalizeEmail(email);
    const state = read(dataDir);
    const had = state.writers.some((w) => w.email === value);
    state.writers = state.writers.filter((w) => w.email !== value);
    state.sessions = state.sessions.filter((s) => s.email !== value);
    state.invites = state.invites.filter((i) => i.email !== value);
    write(dataDir, state);
    return had;
}

/**
 * Turn an invite token into a session. Returns { session, email } or { error }.
 * One use only: a second click is refused, so a forwarded link is useless once opened.
 */
export function acceptInvite(dataDir, token) {
    const state = read(dataDir);
    const now = Date.now();
    const invite = state.invites.find((i) => i.token === token);
    if (!invite) return { error: 'This invite link is not valid.' };
    if (invite.usedAt) return { error: 'This invite link was already used. Ask for a new one.' };
    if (invite.expiresAt < now) return { error: 'This invite link has expired. Ask for a new one.' };

    invite.usedAt = now;
    if (!state.writers.some((w) => w.email === invite.email)) {
        state.writers.push({ email: invite.email, addedAt: now });
    }
    const session = { id: newToken(), email: invite.email, createdAt: now };
    state.sessions.push(session);
    write(dataDir, state);
    return { session, email: invite.email };
}

/** The session named by the request's cookie, if it is still valid. */
export function sessionFromRequest(dataDir, req) {
    const header = req.headers.cookie || '';
    const match = header.split(';').map((p) => p.trim()).find((p) => p.startsWith(`${SESSION_COOKIE}=`));
    if (!match) return null;
    const id = match.slice(SESSION_COOKIE.length + 1);
    if (!id) return null;
    const state = read(dataDir);
    const session = state.sessions.find((s) => s.id === id);
    if (!session) return null;
    // A session only counts while its email is still on the list.
    if (!state.writers.some((w) => w.email === session.email)) return null;
    return session;
}

export function isWriter(dataDir, req) {
    return sessionFromRequest(dataDir, req) !== null;
}

export function sessionCookie(sessionId, { secure = false } = {}) {
    return `${SESSION_COOKIE}=${sessionId}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_MAX_AGE_S}${secure ? '; Secure' : ''}`;
}
