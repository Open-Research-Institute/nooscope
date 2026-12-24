import { sourceKeyFromUrl } from '../collectors/keys.js';
import { createContext } from '../shared/message-format.js';
import { fetchThreadForUrl as fetchHn } from '../collectors/hackernews/api.js';
import { threadToMessages as hnToMessages } from '../collectors/hackernews/threadToMessages.js';
import { fetchThreadForUrl as fetchBsky } from '../collectors/bluesky/api.js';
import { threadToMessages as bskyToMessages } from '../collectors/bluesky/threadToMessages.js';
import { parseYoutubeVideoUrl, fetchAllCommentsForVideo } from '../collectors/youtube/api.js';
import { commentsToMessages as ytToMessages } from '../collectors/youtube/commentsToMessages.js';
import twitterScraperCode from '../generated/twitter-scraper.js?raw';

const collectForm = document.getElementById('collect-form');
const sourceUrlInput = document.getElementById('source-url');
const youtubeKeyInput = document.getElementById('youtube-key');
const collectStatus = document.getElementById('collect-status');

const storeForm = document.getElementById('store-form');
const storeUrlInput = document.getElementById('store-url');
const storeStatus = document.getElementById('store-status');
const storeContents = document.getElementById('store-contents');

const bookmarkletLink = document.getElementById('x-bookmarklet');
if (bookmarkletLink) {
    bookmarkletLink.href = `javascript:${encodeURIComponent(twitterScraperCode)}`;
}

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
    collectStatus.textContent = 'Parsing URL...';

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
            if (!apiKey) throw new Error('Enter a YouTube API key to collect YouTube comments in the browser.');
            const videoId = parseYoutubeVideoUrl(url);
            const data = await fetchAllCommentsForVideo(videoId, apiKey, (msg) => { collectStatus.textContent = msg; });
            messages = ytToMessages(data);
        } else {
            throw new Error(`"${collector}" cannot be collected directly from a browser. Use the server CLI or bookmarklet.`);
        }

        const context = createContext({ collector, source: url });
        const stamp = context.collectedAt.replaceAll(':', '-');
        const filename = `${key}__${stamp}.json`;
        downloadJson(filename, { context, messages });
        collectStatus.textContent = `Downloaded ${filename} (${messages.length} messages).`;
    } catch (err) {
        collectStatus.textContent = `Error: ${err.message}`;
    }
});

async function loadStore(rawUrl) {
    const base = rawUrl.replace(/\/$/, '');
    storeStatus.textContent = `Loading ${base}/index.json...`;
    storeContents.textContent = '';

    try {
        const res = await fetch(`${base}/index.json`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const index = await res.json();
        storeStatus.textContent = `Loaded store: ${(index.sources || []).length} snapshots, ${(index.derived || []).length} derived files.`;

        const derived = index.derived || [];
        if (derived.length > 0) {
            const h3 = document.createElement('h3');
            h3.textContent = 'Derived views';
            const ul = document.createElement('ul');
            for (const item of derived) {
                const li = document.createElement('li');
                const fileUrl = `${base}/${item.path}`;
                const targetPage = item.step === 'lexicon' ? 'lexicon.html' : 'viewer.html';
                const a = document.createElement('a');
                a.href = `${targetPage}?data=${encodeURIComponent(fileUrl)}`;
                a.textContent = `${item.step}: ${item.hash} (${(item.inputs || []).join(', ')})`;
                li.appendChild(a);
                ul.appendChild(li);
            }
            storeContents.append(h3, ul);
        }

        const sources = index.sources || [];
        if (sources.length > 0) {
            const h3 = document.createElement('h3');
            h3.textContent = 'Snapshots';
            const ul = document.createElement('ul');
            for (const s of sources) {
                const li = document.createElement('li');
                const a = document.createElement('a');
                a.href = `${base}/${s.path}`;
                a.target = '_blank';
                a.rel = 'noopener noreferrer';
                a.textContent = `${s.key} (${s.collectedAt}, ${s.messageCount} messages)`;
                li.appendChild(a);
                ul.appendChild(li);
            }
            storeContents.append(h3, ul);
        }
    } catch (err) {
        storeStatus.textContent = `Could not load store: ${err.message}`;
    }
}

storeForm?.addEventListener('submit', (e) => {
    e.preventDefault();
    loadStore(storeUrlInput.value.trim());
});

const initialStore = new URLSearchParams(window.location.search).get('store');
if (initialStore) {
    storeUrlInput.value = initialStore;
    loadStore(initialStore);
}
