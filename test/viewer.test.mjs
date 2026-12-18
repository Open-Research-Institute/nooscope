import test from 'node:test';
import assert from 'node:assert/strict';
import { AppState } from '../src/state/appState.js';
import {
    isSafeHttpUrl,
    buildInfoBanner,
    buildErrorBanner,
    buildSourceInfo,
    buildResponseItem,
    buildPopupContent,
} from '../src/ui/safeDom.js';

// Minimal DOM fake that rejects any attempt to write innerHTML/outerHTML, proving the
// viewer builders rely strictly on textContent and explicit child nodes.
function createFakeDocument() {
    function makeNode(tag) {
        const node = {
            tag,
            className: '',
            textContent: '',
            dataset: {},
            children: [],
            appendChild(child) {
                this.children.push(child);
                return child;
            },
        };
        Object.defineProperty(node, 'innerHTML', {
            set() { throw new Error('innerHTML must not be used'); },
        });
        Object.defineProperty(node, 'outerHTML', {
            set() { throw new Error('outerHTML must not be used'); },
        });
        return node;
    }

    return {
        createElement: (tag) => makeNode(tag),
        createTextNode: (text) => ({ tag: '#text', textContent: String(text), children: [] }),
    };
}

function collectText(node) {
    return [node.textContent || '', ...(node.children || []).map(collectText)].join('');
}

function collectTags(node) {
    return [node.tag, ...(node.children || []).flatMap(collectTags)];
}

test('isSafeHttpUrl allows only http and https URLs', () => {
    assert.equal(isSafeHttpUrl('https://x.com/user/status/123'), true);
    assert.equal(isSafeHttpUrl('http://localhost:8787/datasets/demo'), true);

    assert.equal(isSafeHttpUrl('javascript:alert(1)'), false);
    assert.equal(isSafeHttpUrl('JAVASCRIPT:alert(1)'), false);
    assert.equal(isSafeHttpUrl('data:text/html,<script>alert(1)</script>'), false);
    assert.equal(isSafeHttpUrl('/relative/path'), false);
    assert.equal(isSafeHttpUrl(''), false);
    assert.equal(isSafeHttpUrl(null), false);
    assert.equal(isSafeHttpUrl(undefined), false);
});

test('viewer DOM builders keep XSS payloads as literal text and never touch innerHTML', () => {
    const doc = createFakeDocument();
    const xss = '<img src=x onerror="alert(1)"><script>evil()</script>';

    const info = buildInfoBanner(`Loading ${xss}`, doc);
    assert.equal(info.className, 'info-banner');
    assert.equal(info.textContent, `Loading ${xss}`);
    assert.deepEqual(collectTags(info), ['div']);

    const err = buildErrorBanner(`Failed: ${xss}`, doc);
    assert.equal(err.className, 'error-container');
    assert.equal(collectText(err), `Failed: ${xss}`);
    assert.deepEqual(collectTags(err), ['div', 'p']);

    const srcInfo = buildSourceInfo([{ label: xss }], 12, doc);
    assert.ok(collectText(srcInfo).includes(xss));
    assert.equal(collectTags(srcInfo).includes('img'), false);
    assert.equal(collectTags(srcInfo).includes('script'), false);

    const responseItem = buildResponseItem({
        author: xss,
        content: `Post body ${xss}`,
        likes: 7,
        timestamp: '2026-12-01T12:00:00Z',
        globalIndex: 42,
    }, doc);
    assert.equal(responseItem.dataset.originalIndex, '42');
    assert.ok(collectText(responseItem).includes(`@${xss}`));
    assert.ok(collectText(responseItem).includes(`Post body ${xss}`));
    assert.equal(collectTags(responseItem).includes('img'), false);
    assert.equal(collectTags(responseItem).includes('script'), false);

    const popup = buildPopupContent({
        author: xss,
        text: `Hover ${xss}`,
        likes: 3,
        timestamp: 'not-a-date',
    }, doc);
    assert.ok(collectText(popup).includes(`@${xss}`));
    assert.ok(collectText(popup).includes(`Hover ${xss}`));
    assert.equal(collectText(popup).includes('Invalid Date'), false);
    assert.equal(collectTags(popup).includes('img'), false);
    assert.equal(collectTags(popup).includes('script'), false);
});

test('buildResponseItem and buildPopupContent handle missing author gracefully', () => {
    const doc = createFakeDocument();
    const responseItem = buildResponseItem({ content: 'hello', globalIndex: 0 }, doc);
    assert.ok(collectText(responseItem).includes('@Unknown'));

    const popup = buildPopupContent({ text: 'hello' }, doc);
    assert.ok(collectText(popup).includes('@Unknown'));
});

test('AppState preserves originalIndex across time-range and visibility filters', () => {
    const state = new AppState();
    state.loadFromPipelineOutput({
        version: '0.1',
        sources: [
            { id: 0, label: 'Source A', collector: 'hackernews', source: 'a', fileName: 'a.json' },
            { id: 1, label: 'Source B', collector: 'bluesky', source: 'b', fileName: 'b.json' },
        ],
        points: [
            { x: 10, y: 10, text: 'early A', author: 'u1', timestamp: '2026-01-01T00:00:00Z', likes: 1, sourceId: 0 },
            { x: 20, y: 20, text: 'mid A',   author: 'u2', timestamp: '2026-01-01T00:01:00Z', likes: 2, sourceId: 0 },
            { x: 30, y: 30, text: 'late A',  author: 'u3', timestamp: '2026-01-10T00:00:00Z', likes: 3, sourceId: 0 },
            { x: 40, y: 40, text: 'early B', author: 'u4', timestamp: '2026-01-01T00:00:00Z', likes: 4, sourceId: 1 },
            { x: 50, y: 50, text: 'late B',  author: 'u5', timestamp: '2026-01-10T00:00:00Z', likes: 5, sourceId: 1 },
        ],
    });

    // Narrow timeline to the later half so the earliest points are filtered out.
    state.setTimeRange(80, 100);
    const filtered = state.getFilteredData({ ignoreVisibility: true });

    assert.equal(filtered.items.length, 2);
    assert.deepEqual(filtered.items.map((item) => item.content), ['late A', 'late B']);
    assert.deepEqual(filtered.items.map((item) => item.originalIndex), [2, 4]);

    // Indexing into unfiltered data2D with originalIndex returns the exact point coordinates.
    for (let i = 0; i < filtered.items.length; i++) {
        const item = filtered.items[i];
        assert.deepEqual(state.getData2D()[item.originalIndex], filtered.coords[i]);
    }

    // Hiding Source A also preserves Source B's originalIndex values.
    state.setTimeRange(0, 100);
    state.setSourceVisibility(0, false);
    const visibleOnly = state.getFilteredData();
    assert.deepEqual(visibleOnly.items.map((item) => item.originalIndex), [3, 4]);
    for (let i = 0; i < visibleOnly.items.length; i++) {
        const item = visibleOnly.items[i];
        assert.deepEqual(state.getData2D()[item.originalIndex], visibleOnly.coords[i]);
    }
});
