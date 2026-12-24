import { initThemeToggle } from '../shared/theme.js';
import { sourceKeyFromUrl } from '../collectors/keys.js';
import { createContext } from '../shared/message-format.js';
import { fetchThreadForUrl as fetchHn } from '../collectors/hackernews/api.js';
import { threadToMessages as hnToMessages } from '../collectors/hackernews/threadToMessages.js';
import { fetchThreadForUrl as fetchBsky } from '../collectors/bluesky/api.js';
import { threadToMessages as bskyToMessages } from '../collectors/bluesky/threadToMessages.js';
import { parseYoutubeVideoUrl, fetchAllCommentsForVideo } from '../collectors/youtube/api.js';
import { commentsToMessages as ytToMessages } from '../collectors/youtube/commentsToMessages.js';
import twitterScraperCode from '../generated/twitter-scraper.js?raw';

initThemeToggle();

const collectForm = document.getElementById('collect-form');
const sourceUrlInput = document.getElementById('source-url');
const youtubeKeyWrap = document.getElementById('youtube-key-wrap');
const youtubeKeyInput = document.getElementById('youtube-key');
const keyPreview = document.getElementById('key-preview');
const detectedCollector = document.getElementById('detected-collector');
const collectStatus = document.getElementById('collect-status');

const storeForm = document.getElementById('store-form');
const storeUrlInput = document.getElementById('store-url');
const storeStatus = document.getElementById('store-status');
const storeContents = document.getElementById('store-contents');

const bookmarkletLink = document.getElementById('x-bookmarklet');
if (bookmarkletLink) {
    bookmarkletLink.href = `javascript:${encodeURIComponent(twitterScraperCode)}`;
}

const LABELS = {
    hackernews: 'Hacker News',
    bluesky: 'Bluesky',
    youtube: 'YouTube',
    substack: 'Substack',
    x: 'X',
};

sourceUrlInput?.addEventListener('input', () => {
    const raw = sourceUrlInput.value.trim();
    if (!raw) {
        keyPreview.textContent = '';
        detectedCollector.textContent = '';
        youtubeKeyWrap?.classList.add('hidden');
        return;
    }
    try {
        const { collector, key } = sourceKeyFromUrl(raw);
        keyPreview.textContent = LABELS[collector] || collector;
        detectedCollector.textContent = key;
        youtubeKeyWrap?.classList.toggle('hidden', collector !== 'youtube');
    } catch {
        keyPreview.textContent = '';
        detectedCollector.textContent = '';
        youtubeKeyWrap?.classList.add('hidden');
    }
});

function downloadJson(filename, data) {
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
}

collectForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const url = sourceUrlInput.value.trim();
    collectStatus.textContent = 'Reading link...';

    try {
        const { collector, key } = sourceKeyFromUrl(url);
        let messages;

        if (collector === 'hackernews') {
            const thread = await fetchHn(url, (msg) => { collectStatus.textContent = msg; });
            messages = hnToMessages(thread);
        } else if (collector === 'bluesky') {
            collectStatus.textContent = 'Fetching Bluesky thread...';
            const thread = await fetchBsky(url);
            messages = bskyToMessages(thread);
        } else if (collector === 'youtube') {
            const apiKey = youtubeKeyInput.value.trim();
            if (!apiKey) throw new Error('Enter your YouTube API key to collect YouTube comments.');
            const videoId = parseYoutubeVideoUrl(url);
            const data = await fetchAllCommentsForVideo(videoId, apiKey, (msg) => { collectStatus.textContent = msg; });
            messages = ytToMessages(data);
        } else {
            throw new Error(`This link needs to be collected from the server or the X bookmarklet.`);
        }

        const context = createContext({ collector, source: url });
        const stamp = context.collectedAt.replaceAll(':', '-');
        const filename = `${key}__${stamp}.json`;
        downloadJson(filename, { context, messages });
        collectStatus.textContent = `Downloaded ${messages.length} posts (${filename}).`;
    } catch (err) {
        collectStatus.textContent = err.message;
    }
});

function buildSectionLabel(text) {
    const p = document.createElement('p');
    p.className = 'text-xs font-medium text-[var(--muted)] mb-2';
    p.textContent = text;
    return p;
}

const LAST_STORE_KEY = 'nooscope:lastStore';

async function loadStore(rawUrl) {
    const base = rawUrl.replace(/\/$/, '');
    storeStatus.textContent = 'Loading...';
    storeContents.textContent = '';

    try {
        const res = await fetch(`${base}/index.json`);
        if (!res.ok) throw new Error(`Could not open collection (HTTP ${res.status})`);
        const index = await res.json();
        try { localStorage.setItem(LAST_STORE_KEY, base); } catch { /* ignore */ }
        const sources = index.sources || [];
        const derived = index.derived || [];
        storeStatus.textContent = `${sources.length} saved ${sources.length === 1 ? 'thread' : 'threads'} · ${derived.length} ${derived.length === 1 ? 'view' : 'views'}`;

        if (derived.length > 0) {
            const wrap = document.createElement('div');
            wrap.appendChild(buildSectionLabel('Views'));
            const list = document.createElement('div');
            list.className = 'ns-list';

            for (const item of derived) {
                const row = document.createElement('div');
                row.className = 'ns-list-row';

                const isLexicon = item.step === 'lexicon';
                const left = document.createElement('div');
                left.className = 'flex items-center gap-2 min-w-0';
                const tag = document.createElement('span');
                tag.className = 'ns-pill';
                tag.textContent = isLexicon ? 'Words' : 'Map';
                const name = document.createElement('span');
                name.className = 'text-[var(--text)] truncate';
                name.textContent = item.hash;
                left.append(tag, name);

                const fileUrl = `${base}/${item.path}`;
                const targetPage = isLexicon ? 'lexicon.html' : 'viewer.html';
                const relHref = `${targetPage}?data=${encodeURIComponent(fileUrl)}`;

                const actions = document.createElement('div');
                actions.className = 'flex items-center gap-3 shrink-0';

                const copyBtn = document.createElement('button');
                copyBtn.type = 'button';
                copyBtn.className = 'text-xs text-[var(--muted)] hover:text-[var(--text)] cursor-pointer bg-transparent border-0 p-0';
                copyBtn.textContent = 'Copy link';
                copyBtn.addEventListener('click', async () => {
                    const shareUrl = new URL(relHref, window.location.href).href;
                    try {
                        await navigator.clipboard.writeText(shareUrl);
                        copyBtn.textContent = 'Copied';
                        setTimeout(() => { copyBtn.textContent = 'Copy link'; }, 1500);
                    } catch {
                        window.prompt('Copy share link:', shareUrl);
                    }
                });

                const open = document.createElement('a');
                open.href = relHref;
                open.className = 'text-xs font-medium text-[var(--text)] hover:underline';
                open.textContent = isLexicon ? 'Open words →' : 'Open map →';

                actions.append(copyBtn, open);
                row.append(left, actions);
                list.appendChild(row);
            }
            wrap.appendChild(list);
            storeContents.appendChild(wrap);
        }

        if (sources.length > 0) {
            const wrap = document.createElement('div');
            wrap.appendChild(buildSectionLabel('Saved posts'));
            const list = document.createElement('div');
            list.className = 'ns-list';

            for (const s of sources) {
                const row = document.createElement('div');
                row.className = 'ns-list-row';

                const left = document.createElement('div');
                left.className = 'min-w-0 truncate text-[var(--text-2)]';
                left.textContent = `${s.key} · ${s.messageCount} posts`;

                const link = document.createElement('a');
                link.href = `${base}/${s.path}`;
                link.target = '_blank';
                link.rel = 'noopener noreferrer';
                link.className = 'text-xs text-[var(--muted)] hover:text-[var(--text)] shrink-0';
                link.textContent = 'File ↗';

                row.append(left, link);
                list.appendChild(row);
            }
            wrap.appendChild(list);
            storeContents.appendChild(wrap);
        }
    } catch (err) {
        storeStatus.textContent = err.message;
    }
}

storeForm?.addEventListener('submit', (e) => {
    e.preventDefault();
    loadStore(storeUrlInput.value.trim());
});

let initialStore = new URLSearchParams(window.location.search).get('store');
if (!initialStore) {
    try { initialStore = localStorage.getItem(LAST_STORE_KEY); } catch { /* ignore */ }
}
if (initialStore) {
    storeUrlInput.value = initialStore;
    loadStore(initialStore);
}
