// The run page: link in → collect → embed → place → view, all in this tab.
//
//   Collect: the existing browser collectors (HN, Bluesky, YouTube); through the relay, Community
//            Archive (x.com profile links) and Substack (any other link: tried as a publication);
//            from a nooscope server when one is set (it collects and keeps a copy, and the page
//            asks it first); or posts handed over by the X bookmarklet (?from=x).
//   Embed:   OpenAI embeddings, called straight from the browser with the user's own key.
//   Place:   src/pipeline/project.mjs in a Web Worker (PCA or UMAP).
//   View:    the existing viewer, in an iframe, reading the result from a blob: URL.
//
// Nothing is sent to or kept on an ORI server except the Community Archive and Substack requests,
// which pass through the relay. The hand-offs between steps are Contract 1 (posts) and Contract 2 (map), in
// memory. Every failure stops the run and says what broke and what to do about it.
import * as hn from '../collectors/hackernews/api.js';
import { threadToMessages as hnToMessages } from '../collectors/hackernews/threadToMessages.js';
import * as bsky from '../collectors/bluesky/api.js';
import { threadToMessages as bskyToMessages } from '../collectors/bluesky/threadToMessages.js';
import { parseYoutubeVideoUrl, fetchAllCommentsForVideo } from '../collectors/youtube/api.js';
import { commentsToMessages } from '../collectors/youtube/commentsToMessages.js';
import { createClient as createCaClient } from '../collectors/communityarchive/api.js';
import { tweetsToMessages } from '../collectors/communityarchive/tweetsToMessages.js';
import { collect as collectSubstack } from '../collectors/substack/collect.js';
import { createContext } from '../shared/message-format.js';
import { OPENAI_EMBEDDINGS_URL, batchRanges, stageItems, fetchEmbeddingBatch } from '../pipeline/embedShared.js';
import { lexiconItems } from '../pipeline/lexicon.mjs';

const X_HANDOFF_TIMEOUT_MS = 20_000;
const CA_MAX_TWEETS = 2000;
const CA_WINDOW_DAYS = 30;
const X_RESERVED_PATHS = new Set(['home', 'search', 'explore', 'notifications', 'messages', 'settings', 'i', 'compose', 'login']);

// Stored keys and settings. localStorage is this frontend's choice to remember them for the user.
const STORE = {
    openai: 'nooscope:openai-api-key',
    youtube: 'noscope:youtube-api-key', // same name the YouTube page already uses
    ca: 'nooscope:ca-api-key',
    relay: 'nooscope:relay-url',
    server: 'nooscope:server-url',
    // Dev/test only: point embedding at a local stand-in, or accept the X hand-off from another origin.
    openaiEndpoint: 'nooscope:openai-endpoint',
    xOrigins: 'nooscope:x-origins',
    substackMax: 'nooscope:substack-max', // stop after n essays (default: all)
};
const store = {
    get: (k) => { try { return localStorage.getItem(k) || ''; } catch { return ''; } },
    set: (k, v) => { try { v ? localStorage.setItem(k, v) : localStorage.removeItem(k); } catch { /* private mode */ } },
};

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);

// A failure the user can act on: what broke, and what to do.
class RunError extends Error {
    constructor(title, detail) { super(title); this.title = title; this.detail = detail; }
}

// ---------- UI ----------

// state: active | done | failed | skipped (a step this kind of run doesn't use) | anything else = waiting
function setStep(name, state, detail) {
    const el = document.querySelector(`[data-step="${name}"]`);
    el.classList.remove('border-sky-500', 'border-green-600', 'border-red-500', 'border-slate-200');
    el.classList.add({ active: 'border-sky-500', done: 'border-green-600', failed: 'border-red-500' }[state] || 'border-slate-200');
    el.classList.toggle('opacity-50', state === 'skipped');
    if (detail !== undefined) el.querySelector('.step-detail').textContent = detail;
}

const STEP_TITLES = {
    map: { collect: '1 · Collect', embed: '2 · Embed', project: '3 · Place', view: '4 · View' },
    words: { collect: '1 · Collect', embed: '2 · Count words', project: '3 · Place', view: '4 · View' },
};
function resetSteps(analysis = 'map') {
    for (const s of ['collect', 'embed', 'project', 'view']) {
        document.querySelector(`[data-step="${s}"] b`).textContent = STEP_TITLES[analysis][s];
        setStep(s, 'idle', 'waiting');
    }
    $('error-box').classList.add('hidden');
}

function fail(step, err) {
    const title = err instanceof RunError ? err.title : `${step[0].toUpperCase()}${step.slice(1)} failed`;
    const detail = err instanceof RunError ? err.detail : err.message;
    setStep(step, 'failed', 'failed');
    $('error-title').textContent = title;
    $('error-detail').textContent = detail;
    $('error-box').classList.remove('hidden');
    console.error(`[run] ${step}:`, err);
}

const KEY_FIELDS = [
    ['key-openai', STORE.openai, 'OpenAI'],
    ['key-youtube', STORE.youtube, 'YouTube'],
    ['key-ca', STORE.ca, 'Community Archive'],
    ['relay-url', STORE.relay, 'Relay'],
    ['server-url', STORE.server, 'Server'],
];

// True when this page itself came from a Noöscope server. Its address is then fixed and its
// own keys do the collecting, so neither a Server field nor CA/relay fields are shown.
let servedByNooscope = false;

function setupKeys() {
    for (const [id, key] of KEY_FIELDS) {
        $(id).value = store.get(key);
        $(id).addEventListener('change', () => {
            store.set(key, $(id).value.trim());
            if (key === STORE.server) {
                applyMode();
                refreshSources();
            } else {
                summarizeKeys();
            }
        });
    }
    const relayParam = params.get('relay');
    if (relayParam && !store.get(STORE.relay)) { store.set(STORE.relay, relayParam); $('relay-url').value = relayParam; }
    const serverParam = params.get('server');
    if (serverParam && !store.get(STORE.server)) { store.set(STORE.server, serverParam); $('server-url').value = serverParam; }
    applyMode();
}

// Show only the fields that apply: a server does the Community Archive and Substack collecting
// (and when the page is served by one, its address isn't something to type).
function applyMode() {
    const base = serverBase();
    for (const id of ['key-ca', 'relay-url']) $(id).closest('label').classList.toggle('hidden', !!base);
    $('server-url').closest('label').classList.toggle('hidden', servedByNooscope);

    $('keys-intro').textContent = base
        ? 'This page uses a Noöscope server. The server collects Substack and Community Archive sources and keeps a copy, using its own keys — you don’t need those. Your OpenAI key makes the map, and stays in this browser.'
        : 'Keys stay in this browser (localStorage). They’re sent only to the service they belong to. Community Archive and Substack can’t be called from a browser, so those requests go through a relay, which keeps nothing. If you have a Noöscope server, put its address under Server instead.';
    $('mode-note').textContent = servedByNooscope
        ? 'This page and its stored sources come from this Noöscope server.'
        : base ? `Using the Noöscope server at ${base}.` : '';
    summarizeKeys();
}

function summarizeKeys() {
    const have = [];
    for (const [id, key, name] of KEY_FIELDS) {
        if ($(id).closest('label').classList.contains('hidden')) continue;
        if (store.get(key)) have.push(name);
    }
    $('keys-summary').textContent = have.length ? `· saved: ${have.join(', ')}` : '· none saved yet';
}

// ---------- Collect (link → Contract 1) ----------

function classifyLink(raw) {
    let url;
    try { url = new URL(raw.trim()); } catch {
        throw new RunError('That isn’t a link', 'Paste a full link, starting with https://');
    }
    const host = url.hostname.replace(/^www\./, '');
    if (host.endsWith('ycombinator.com')) return { kind: 'hackernews', url: url.href };
    if (host === 'bsky.app') return { kind: 'bluesky', url: url.href };
    if (host === 'youtube.com' || host === 'youtu.be' || host === 'm.youtube.com') return { kind: 'youtube', url: url.href };
    if (host === 'x.com' || host === 'twitter.com') {
        const parts = url.pathname.split('/').filter(Boolean);
        if (parts.length >= 2 && parts[1] === 'status') {
            throw new RunError('Conversations on X come in through the bookmarklet',
                'Open this post on x.com and click the Noöscope bookmarklet there. X needs your logged-in tab to read replies.');
        }
        if (parts.length === 1 && !X_RESERVED_PATHS.has(parts[0])) return { kind: 'communityarchive', account: parts[0], url: url.href };
        throw new RunError('Not a link Noöscope can read', 'For X, paste a profile link (x.com/<name>), or use the bookmarklet on a post.');
    }
    if (host === 'substack.com') {
        throw new RunError('That’s a substack.com page, not a publication', 'Paste the publication’s own address, e.g. name.substack.com or its custom domain.');
    }
    // Any other site might be a Substack publication on its own domain: the collector checks.
    return { kind: 'substack', url: url.href, host };
}

async function collect(link, log) {
    if (link.kind === 'hackernews') {
        const thread = await hn.fetchThreadForUrl(link.url, log);
        return { context: createContext({ collector: 'hackernews', source: link.url }), messages: hnToMessages(thread) };
    }
    if (link.kind === 'bluesky') {
        log('fetching the thread...');
        const thread = await bsky.fetchThreadForUrl(link.url);
        return { context: createContext({ collector: 'bluesky', source: link.url }), messages: bskyToMessages(thread) };
    }
    if (link.kind === 'youtube') {
        const apiKey = store.get(STORE.youtube);
        if (!apiKey) throw new RunError('YouTube key missing', 'YouTube links need your YouTube Data API key. Add it under "Your keys".');
        const videoId = parseYoutubeVideoUrl(link.url);
        const { video, threads } = await fetchAllCommentsForVideo(videoId, apiKey, log);
        return { context: createContext({ collector: 'youtube', source: link.url }), messages: commentsToMessages({ video, threads }) };
    }
    if (link.kind === 'communityarchive') {
        if (serverBase()) return collectFromServer(link, log);
        const apiKey = store.get(STORE.ca);
        const relay = relayBase();
        if (!apiKey) throw new RunError('Community Archive key missing', 'x.com profiles are read from the Community Archive. Add your cak_... key under "Your keys".');
        if (!relay) throw new RunError('No Community Archive relay set', 'The Community Archive API can’t be called from a browser directly. Set the relay address under "Your keys".');
        const until = new Date();
        const since = new Date(until.getTime() - CA_WINDOW_DAYS * 86400_000);
        const client = createCaClient({ apiKey, apiBase: `${relay}/ca`, onLog: log });
        let tweets;
        try {
            tweets = await client.accountTweets({ account: link.account, since: since.toISOString(), until: until.toISOString() }, { maxTweets: CA_MAX_TWEETS });
        } catch (err) {
            if (/Network error/.test(err.message)) throw new RunError('Couldn’t reach the Community Archive relay', `${relay} didn’t answer. Check the relay address, or try again later.`);
            if (err.status === 401 || err.status === 403) throw new RunError('Community Archive rejected your key', 'Check the cak_... key under "Your keys", or make a new one at community-archive.org/settings/api-keys.');
            if (err.status === 404) throw new RunError('Account not in the Community Archive', `@${link.account} hasn’t uploaded an archive, so there’s nothing to read.`);
            throw err;
        }
        const { messages } = tweetsToMessages(tweets);
        return {
            context: createContext({ collector: 'communityarchive', source: { api: 'community-archive v1', account: link.account, since: since.toISOString(), until: until.toISOString() } }),
            messages,
        };
    }
    if (link.kind === 'substack') {
        if (serverBase()) return collectFromServer(link, log);
        const relay = relayBase();
        if (!relay) throw new RunError('No relay set', 'Substack can’t be called from a browser directly. Set the relay address under "Your keys".');
        let result;
        try {
            result = await collectSubstack({ publication: link.url, via: relay, maxPosts: Number(store.get(STORE.substackMax)) || Infinity, onLog: log });
        } catch (err) {
            if (err.status === 404 || /answer like a Substack/.test(err.message)) {
                throw new RunError('Not a link Noöscope can read',
                    `${link.host} isn’t a Substack publication. Supported: Hacker News items, Bluesky posts, YouTube videos, x.com profiles, Substack publications.`);
            }
            if (/Network error/.test(err.message)) throw new RunError('Couldn’t reach the relay', `${relay} didn’t answer. Check the relay address, or try again later.`);
            throw err;
        }
        const { exportData, summary } = result;
        if (!summary.complete) {
            throw new RunError(`Substack stopped answering after ${summary.kept} essays`,
                `${summary.stoppedEarly}. Try again later; Substack limits how fast it can be read.`);
        }
        if (!exportData.messages.length) {
            throw new RunError('No free essays here', `${summary.listed} posts listed, ${summary.skipped} skipped (${JSON.stringify(summary.skippedByReason)}). Paid posts are left out.`);
        }
        log(`${summary.kept} free essays (${summary.skippedByReason.paid || 0} paid skipped)`);
        return { context: exportData.context, messages: exportData.messages };
    }
    throw new RunError('Unknown source', link.kind);
}

// The relay address, without a trailing slash. Older versions stored it with /ca on the end.
function relayBase() {
    return store.get(STORE.relay).replace(/\/+$/, '').replace(/\/ca$/, '');
}

// The nooscope server address, without a trailing slash.
function serverBase() {
    return store.get(STORE.server).replace(/\/+$/, '');
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Ask the server for one source. A stored copy comes straight back. If it isn't stored and this
// browser is on the writer list (its invite cookie), the server collects it and we wait for the
// job; anyone else is told it isn't there yet.
async function collectFromServer(link, log) {
    const base = serverBase();
    const path = link.kind === 'substack'
        ? `/substack/${encodeURIComponent(link.host)}`
        : `/ca/account/${encodeURIComponent(link.account)}`;

    let response;
    try {
        response = await fetch(`${base}${path}`, { credentials: 'include' });
    } catch (err) {
        throw new RunError('Couldn’t reach the server', `${base} didn’t answer (${err.message}). Check the server address under "Your keys".`);
    }

    if (response.status === 202) {
        const job = await response.json();
        log(`the server is collecting ${job.title || 'it'}...`);
        await waitForJob(base, job.jobId, log);
        const after = await fetch(`${base}${path}`, { credentials: 'include' });
        if (!after.ok) throw new RunError('The collection finished but the server didn’t return it', `It answered ${after.status}. Try again in a moment.`);
        return after.json();
    }

    if (response.ok) { log('already on the server'); return response.json(); }

    if (response.status === 404) {
        const body = await response.json().catch(() => ({}));
        const who = link.kind === 'substack' ? link.host : `@${link.account}`;
        if (body.code === 'not_collected') {
            throw new RunError('Nothing here yet', `${who} hasn’t been collected on this server. Ask whoever runs it to add it — collecting needs an invite on their list.`);
        }
    }

    const detail = await response.text().catch(() => '');
    throw new RunError('The server refused that request', `${base} answered ${response.status}. ${detail.slice(0, 300)}`);
}

async function waitForJob(base, jobId, log) {
    const started = Date.now();
    let last = '';
    for (;;) {
        await sleep(2000);
        let job;
        try {
            const response = await fetch(`${base}/jobs/${encodeURIComponent(jobId)}`, { credentials: 'include' });
            if (!response.ok) throw new Error(`status ${response.status}`);
            job = await response.json();
        } catch (err) {
            throw new RunError('Lost track of the server’s collection', `Couldn’t read its status (${err.message}). Check the server, then run it again.`);
        }
        if (job.progress && job.progress !== last) { last = job.progress; log(job.progress); }
        if (job.status === 'done') return job;
        if (job.status === 'failed') throw new RunError('The server couldn’t collect it', job.error || 'No reason given.');
        if (Date.now() - started > 2 * 3600_000) throw new RunError('The collection is taking too long', 'It has run for two hours. Check the server’s log.');
    }
}

// ---------- Stored sources (the server's list) ----------

async function refreshSources() {
    const panel = $('sources-panel');
    const base = serverBase();
    if (!base) { panel.classList.add('hidden'); return; }

    let list;
    try {
        const response = await fetch(`${base}/datasets`, { credentials: 'include' });
        if (!response.ok) throw new Error(`status ${response.status}`);
        list = await response.json();
    } catch {
        panel.classList.add('hidden');
        return;
    }

    const collected = (Array.isArray(list) ? list : []).filter((d) => d.kind === 'substack' || d.kind === 'communityarchive');
    const container = $('sources-list');
    container.replaceChildren();
    panel.classList.toggle('hidden', collected.length === 0);
    $('sources-summary').textContent = collected.length ? `· ${collected.length} on ${base.replace(/^https?:\/\//, '')}` : '';

    for (const source of collected) {
        const item = document.createElement('li');
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'w-full text-left rounded-md border border-slate-200 px-3 py-2 hover:border-sky-500';
        button.textContent = source.title || source.name;
        const detail = document.createElement('span');
        detail.className = 'block text-xs text-slate-500';
        detail.textContent = `${source.messageCount || 0} posts · ${source.kind === 'substack' ? 'word counts' : 'map'}`;
        button.append(detail);
        button.addEventListener('click', () => {
            const analysis = source.kind === 'substack' ? 'words' : 'map';
            runFrom(async () => {
                const response = await fetch(`${base}/datasets/${encodeURIComponent(source.name)}`, { credentials: 'include' });
                if (!response.ok) throw new RunError('Couldn’t load that source', `The server answered ${response.status}.`);
                return response.json();
            }, { analysis });
        });
        item.append(button);
        container.append(item);
    }
}

// If this page is served by a nooscope server, its address is the page's own address — nobody
// types it, and whatever was saved before doesn't matter.
async function detectServer() {
    try {
        const body = await (await fetch('/health')).json();
        if (body?.service === 'nooscope') {
            servedByNooscope = true;
            store.set(STORE.server, location.origin);
            $('server-url').value = location.origin;
        }
    } catch { /* not served by a nooscope server */ }
    applyMode();
}

// ---------- Embed (Contract 1 → items with vectors) ----------

async function embed(stagedFiles, log) {
    const apiKey = store.get(STORE.openai);
    if (!apiKey) throw new RunError('OpenAI key missing', 'Placing posts by meaning needs your OpenAI key. Add it under "Your keys". It stays in this browser.');
    const endpoint = store.get(STORE.openaiEndpoint) || OPENAI_EMBEDDINGS_URL;

    const { sources, items } = stageItems(stagedFiles);
    const texts = items.map(i => i.content);
    const vectors = [];
    for (const [start, end] of batchRanges(texts)) {
        log(`${end} / ${texts.length} posts`);
        try {
            vectors.push(...await fetchEmbeddingBatch(texts.slice(start, end), { apiKey, endpoint }));
        } catch (err) {
            if (err.status === 401) throw new RunError('OpenAI rejected your key', 'Check the key under "Your keys" (it starts with sk-).');
            if (err.status === 400 && /maximum (context|input) length|too many tokens|maximum.*tokens/i.test(err.message)) {
                throw new RunError('A post is too long to embed in one piece',
                    'The embedding model takes about 8,000 tokens per text, and at least one post here is longer. Long-form writing (Substack essays) goes to word counts instead of the map, as agreed on issue #5.');
            }
            if (err.status === 429) throw new RunError('OpenAI said slow down', `Rate limit or no credit left on this key: ${err.message}`);
            if (!err.status) throw new RunError('Couldn’t reach OpenAI', `The request didn’t go through (${err.message}). Check your connection and try again.`);
            throw err;
        }
    }
    return { version: '0.1', sources, items: items.map((item, i) => ({ ...item, embedding: vectors[i] })) };
}

// ---------- Place (items → Contract 2), in a worker ----------

function project(embedded, method, log) {
    return new Promise((resolve, reject) => {
        const worker = new Worker(new URL('./project.worker.js', import.meta.url), { type: 'module' });
        worker.onmessage = ({ data }) => {
            if (data.type === 'log') return log(data.message);
            worker.terminate();
            if (data.type === 'done') resolve(data.result);
            else reject(new RunError('Placing the posts failed', data.message));
        };
        worker.onerror = (e) => { worker.terminate(); reject(new RunError('Placing the posts failed', e.message || 'the worker crashed')); };
        worker.postMessage({ embedded, method });
    });
}

// ---------- View (Contract 2 → viewer) ----------

// Both result pages read ?data=<url>: the map viewer (Contract 2) and the word-count page
// (Contract 3, src/pipeline/lexicon.mjs). The result is handed over as a blob: URL.
let currentBlobUrl = null;
function view(result, { page, fileName, summary, linkText }) {
    if (currentBlobUrl) URL.revokeObjectURL(currentBlobUrl);
    currentBlobUrl = URL.createObjectURL(new Blob([JSON.stringify(result)], { type: 'application/json' }));
    const frame = $('viewer-frame');
    return new Promise((resolve) => {
        frame.onload = () => resolve();
        frame.src = `${page}?data=${encodeURIComponent(currentBlobUrl)}`;
        $('download-map').href = currentBlobUrl;
        $('download-map').download = fileName;
        $('download-map').textContent = linkText;
        $('result-summary').textContent = summary;
        $('result').classList.remove('hidden');
    });
}

// ---------- The run ----------

let running = false;
// analysis: 'map' (embed + place → map viewer) or 'words' (word counts → word-count page).
// Essays (Substack) get 'words': they're longer than the embedding model takes, and word counts
// are the analysis agreed for them on issue #5.
async function runFrom(collectStep, { analysis = 'map' } = {}) {
    if (running) return;
    running = true;
    $('run-btn').disabled = true;
    resetSteps(analysis);
    const method = $('method-select').value;
    let step = 'collect';
    try {
        // A map needs the OpenAI key: check it before collecting, so nobody waits for a
        // collection that can't go anywhere.
        if (analysis === 'map' && !store.get(STORE.openai)) {
            step = 'embed';
            $('keys-panel').open = true;
            throw new RunError('OpenAI key missing', 'Placing posts by meaning needs your OpenAI key. Add it under "Your keys" and run again. It stays in this browser.');
        }
        setStep('collect', 'active', 'collecting...');
        const exportData = await collectStep((m) => setStep('collect', 'active', m));
        if (!exportData?.messages?.length) throw new RunError('Nothing collected', 'The source returned no posts. Check the link, or try a busier conversation.');
        setStep('collect', 'done', `${exportData.messages.length} posts`);
        refreshSources();

        if (analysis === 'words') {
            step = 'embed';
            setStep('embed', 'active', 'counting...');
            const lexicon = lexiconItems([{ fileName: exportData.context.collector, ...exportData }]);
            const src = lexicon.sources[0];
            setStep('embed', 'done', `${src.tokenCount.toLocaleString()} words, ${src.vocabSize.toLocaleString()} distinct`);
            setStep('project', 'skipped', 'skipped: word counts need no placing');
            step = 'view';
            setStep('view', 'active', 'opening...');
            await view(lexicon, {
                page: 'lexicon.html',
                fileName: `nooscope-words-${exportData.messages.length}.json`,
                summary: `Word counts for ${exportData.messages.length} posts from ${src.label}`,
                linkText: 'Download the word-count file',
            });
            setStep('view', 'done', 'word counts below');
            return;
        }

        step = 'embed';
        setStep('embed', 'active', 'starting...');
        const embedded = await embed([{ fileName: exportData.context.collector, ...exportData }], (m) => setStep('embed', 'active', m));
        setStep('embed', 'done', `${embedded.items.length} posts`);

        step = 'project';
        setStep('project', 'active', `${method}...`);
        const t0 = performance.now();
        const result = await project(embedded, method, (m) => setStep('project', 'active', m));
        setStep('project', 'done', `${method}, ${((performance.now() - t0) / 1000).toFixed(1)}s`);

        step = 'view';
        setStep('view', 'active', 'opening...');
        await view(result, {
            page: 'viewer.html',
            fileName: `nooscope-map-${result.points.length}.json`,
            summary: `${result.points.length} posts from ${result.sources.map(s => s.label).join(', ')}`,
            linkText: 'Download the map file',
        });
        setStep('view', 'done', 'on the map below');
    } catch (err) {
        fail(step, err);
    } finally {
        running = false;
        $('run-btn').disabled = false;
    }
}

// ---------- X hand-off (?from=x) ----------
// The bookmarklet on x.com opens this page, waits for 'nooscope:ready', then posts the export.
// This side announces itself until the posts arrive, and fails loudly if they never do.

function allowedXOrigins() {
    const extra = store.get(STORE.xOrigins).split(',').map(s => s.trim()).filter(Boolean);
    return ['https://x.com', 'https://twitter.com', ...extra];
}

function isExport(p) {
    return !!p && typeof p === 'object' && p.context?.collector && Array.isArray(p.messages);
}

function receiveFromX() {
    const origins = allowedXOrigins();
    runFrom((log) => new Promise((resolve, reject) => {
        if (!window.opener) {
            return reject(new RunError('No X tab to receive posts from',
                'This page was opened without the X tab that collected the posts (or that tab was closed). Go back to x.com and click the bookmarklet again.'));
        }
        log('waiting for posts from your X tab...');
        const announce = () => { for (const o of origins) { try { window.opener?.postMessage({ type: 'nooscope:ready' }, o); } catch { /* opener gone */ } } };
        const ping = setInterval(announce, 500);
        announce();
        const timer = setTimeout(() => {
            cleanup();
            reject(new RunError('The posts from X never arrived',
                `Nothing came from the X tab within ${X_HANDOFF_TIMEOUT_MS / 1000}s. Keep the X tab open until this page shows the posts, then click the bookmarklet again.`));
        }, X_HANDOFF_TIMEOUT_MS);
        const onMessage = (event) => {
            if (!origins.includes(event.origin) || event.data?.type !== 'nooscope:posts') return;
            cleanup();
            if (!isExport(event.data.data)) {
                event.source?.postMessage({ type: 'nooscope:rejected', reason: 'not a { context, messages } export' }, event.origin);
                return reject(new RunError('The X tab sent something that isn’t posts', 'Expected { context, messages }. The bookmarklet may be out of date: reinstall it from the Noöscope home page.'));
            }
            event.source?.postMessage({ type: 'nooscope:received' }, event.origin);
            resolve(event.data.data);
        };
        function cleanup() { clearInterval(ping); clearTimeout(timer); window.removeEventListener('message', onMessage); }
        window.addEventListener('message', onMessage);
    }));
}

// ---------- Start ----------

window.addEventListener('load', async () => {
    setupKeys();
    await detectServer();
    refreshSources();
    $('run-form').addEventListener('submit', (e) => {
        e.preventDefault();
        const raw = $('link-input').value;
        if (!raw.trim()) return;
        let analysis = 'map';
        try { if (classifyLink(raw).kind === 'substack') analysis = 'words'; } catch { /* the collect step reports it */ }
        runFrom(async (log) => collect(classifyLink(raw), log), { analysis });
    });
    const link = params.get('link');
    if (link) $('link-input').value = link;
    if (params.get('from') === 'x') receiveFromX();
});
