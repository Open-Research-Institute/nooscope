import { initThemeToggle } from '../shared/theme.js';

initThemeToggle();

const emptyState = document.getElementById('empty-state');
const statusArea = document.getElementById('status-area');
const content = document.getElementById('lexicon-content');
const loadFileInput = document.getElementById('load-file-input');

function esc(value) {
    return String(value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function showStatus(message, isError = false) {
    statusArea.textContent = message;
    statusArea.className = `text-xs mb-4 ${isError ? 'text-[var(--err-ink)]' : 'text-[var(--muted)]'}`;
}

function sourceLabel(sources, id) {
    return sources.find((s) => s.id === id)?.label ?? `#${id}`;
}

function renderOverview(sources, range) {
    const rows = sources.map((source) => {
        const r = range.find((x) => x.sourceId === source.id);
        const rangeCell = r?.insufficientData
            ? `<span class="text-[var(--muted)]">too few words</span>`
            : esc(r?.rangeScore ?? '—');
        return `
            <tr>
                <td class="font-medium text-[var(--text)]">${esc(source.label)}</td>
                <td class="text-[var(--muted)]">${esc(source.collector)}</td>
                <td class="num">${esc(source.tokenCount)}</td>
                <td class="num">${esc(source.vocabSize)}</td>
                <td class="num font-semibold text-[var(--text)]">${rangeCell}</td>
            </tr>`;
    }).join('');

    return `
        <section class="ns-card space-y-3">
            <h2 class="text-base font-semibold text-[var(--text)]">Sources</h2>
            <div class="overflow-x-auto">
                <table class="ns-table">
                    <thead>
                        <tr>
                            <th>Source</th>
                            <th>From</th>
                            <th class="num">Words</th>
                            <th class="num">Unique</th>
                            <th class="num">Variety</th>
                        </tr>
                    </thead>
                    <tbody>${rows}</tbody>
                </table>
            </div>
        </section>`;
}

function renderOverlap(sources, overlap) {
    if (overlap.length === 0) return '';
    const rows = overlap
        .slice()
        .sort((a, b) => b.score - a.score)
        .map((pair) => `
            <tr>
                <td class="font-medium text-[var(--text)]">${esc(sourceLabel(sources, pair.a))}</td>
                <td class="font-medium text-[var(--text)]">${esc(sourceLabel(sources, pair.b))}</td>
                <td class="num font-semibold text-[var(--text)]">${esc(pair.score)}</td>
            </tr>`)
        .join('');

    return `
        <section class="ns-card space-y-3">
            <div>
                <h2 class="text-base font-semibold text-[var(--text)]">Shared vocabulary</h2>
                <p class="text-xs text-[var(--muted)]">0 means no overlap, 1 means identical word usage.</p>
            </div>
            <div class="overflow-x-auto">
                <table class="ns-table">
                    <thead>
                        <tr>
                            <th>Source A</th>
                            <th>Source B</th>
                            <th class="num">Overlap</th>
                        </tr>
                    </thead>
                    <tbody>${rows}</tbody>
                </table>
            </div>
        </section>`;
}

function renderNgramTable(title, rows, limit = 25) {
    const body = rows.slice(0, limit).map((row) => `
        <tr>
            <td class="text-[var(--text)]">${esc(row.ngram)}</td>
            <td class="num">${esc(row.count)}</td>
            <td class="num text-[var(--muted)]">${esc(row.per1k)}</td>
        </tr>`).join('');

    return `
        <div class="rounded-xl border border-[var(--border)] bg-[var(--bg)] overflow-hidden">
            <div class="px-3 py-2 border-b border-[var(--border)] text-xs font-medium text-[var(--muted)]">
                ${esc(title)}
            </div>
            <table class="ns-table text-xs">
                <thead>
                    <tr>
                        <th>Phrase</th>
                        <th class="num">Count</th>
                        <th class="num">Per 1k</th>
                    </tr>
                </thead>
                <tbody>${body || `<tr><td class="text-[var(--muted)]" colspan="3">No data</td></tr>`}</tbody>
            </table>
        </div>`;
}

function renderSourceNgrams(source, ngrams) {
    const tableFor = (n) => ngrams.find((g) => g.sourceId === source.id && g.n === n)?.top ?? [];
    return `
        <section class="ns-card space-y-4">
            <h2 class="text-base font-semibold text-[var(--text)]">${esc(source.label)}</h2>
            <div class="grid grid-cols-1 md:grid-cols-3 gap-4">
                ${renderNgramTable('Top words', tableFor(1))}
                ${renderNgramTable('2-word phrases', tableFor(2))}
                ${renderNgramTable('3-word phrases', tableFor(3))}
            </div>
        </section>`;
}

function renderLexicon(data) {
    const { sources = [], range = [], overlap = [], ngrams = [] } = data;
    content.innerHTML = [
        renderOverview(sources, range),
        renderOverlap(sources, overlap),
        ...sources.map((source) => renderSourceNgrams(source, ngrams)),
    ].join('');

    emptyState.classList.add('hidden');
    content.classList.remove('hidden');
}

function loadFromData(data) {
    try {
        renderLexicon(data);
        showStatus('');
    } catch (err) {
        showStatus(`Could not read file: ${err.message}`, true);
    }
}

async function loadFromFile(file) {
    try {
        loadFromData(JSON.parse(await file.text()));
    } catch (err) {
        showStatus(`Could not open "${file.name}": ${err.message}`, true);
    }
}

async function loadFromUrl(url) {
    showStatus('Loading...');
    try {
        const response = await fetch(url);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        loadFromData(await response.json());
    } catch (err) {
        showStatus(`Could not load "${url}": ${err.message}`, true);
    }
}

loadFileInput.addEventListener('change', (e) => {
    const file = e.target.files[0];
    if (file) loadFromFile(file);
    e.target.value = null;
});

['dragenter', 'dragover'].forEach((eventName) => {
    document.body.addEventListener(eventName, (e) => {
        if (e.dataTransfer.types.includes('Files')) e.preventDefault();
    });
});
document.body.addEventListener('drop', (e) => {
    e.preventDefault();
    const file = e.dataTransfer.files[0];
    if (file) loadFromFile(file);
});

const dataUrl = new URLSearchParams(window.location.search).get('data');
if (dataUrl) loadFromUrl(dataUrl);
