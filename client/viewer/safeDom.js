// Safe DOM builders for viewer text that comes from scraped posts, dataset files, or URLs.
// Everything untrusted is assigned via textContent (never innerHTML) so a scraped post or
// crafted dataset cannot inject script into the viewer.

function el(doc, tag, className, text) {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = String(text);
    return node;
}

function truncate(str, maxLength) {
    const text = String(str ?? '');
    if (text.length <= maxLength) return text;
    return `${text.slice(0, maxLength)}...`;
}

function formatTimestamp(timestamp, options) {
    if (!timestamp) return '';
    try {
        const date = new Date(timestamp);
        if (Number.isNaN(date.getTime())) return '';
        return date.toLocaleString(undefined, options);
    } catch {
        return '';
    }
}

export function isSafeHttpUrl(url) {
    if (typeof url !== 'string') return false;
    try {
        const parsed = new URL(url);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
        return false;
    }
}

export function buildInfoBanner(message, doc = document) {
    return el(doc, 'div', 'info-banner', message ?? '');
}

export function buildErrorBanner(message, doc = document) {
    const container = el(doc, 'div', 'error-container');
    container.appendChild(el(doc, 'p', '', message ?? ''));
    return container;
}

export function buildSourceInfo(sources, postCount, doc = document) {
    const labels = (sources || []).map((s) => s?.label).filter(Boolean);
    const p = el(doc, 'p');
    p.appendChild(doc.createTextNode('Visualizing '));
    p.appendChild(el(doc, 'b', '', postCount));
    p.appendChild(doc.createTextNode(' posts from '));

    if (labels.length === 1) {
        p.appendChild(el(doc, 'b', '', truncate(labels[0], 60)));
        p.appendChild(doc.createTextNode('.'));
    } else {
        p.appendChild(el(doc, 'b', '', labels.length));
        p.appendChild(doc.createTextNode(' sources: '));
        p.appendChild(el(doc, 'b', '', labels.map((l) => truncate(l, 40)).join(', ')));
    }
    return p;
}

export function buildResponseItem(item, doc = document) {
    const author = String(item?.author ?? 'Unknown');
    const avatarChar = (author.charAt(0) || '?').toUpperCase();
    const formattedDate = formatTimestamp(item?.timestamp, {
        year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
    });

    const itemDiv = el(doc, 'div', 'response-item');
    itemDiv.dataset.originalIndex = String(item.globalIndex);

    const inner = el(doc, 'div', 'response-item-inner');
    const avatarContainer = el(doc, 'div', 'response-avatar-container');
    avatarContainer.appendChild(el(doc, 'div', 'response-avatar-placeholder', avatarChar));

    const contentCol = el(doc, 'div', 'response-content');
    const header = el(doc, 'div', 'response-header');
    header.appendChild(el(doc, 'b', '', `@${author}`));
    header.appendChild(doc.createTextNode(' '));
    header.appendChild(el(doc, 'span', 'text-slate-500 text-xs', `(❤️ ${item?.likes ?? 0})`));
    if (formattedDate) {
        header.appendChild(el(doc, 'span', 'text-slate-500 text-xs ml-2', `• ${formattedDate}`));
    }

    contentCol.appendChild(header);
    contentCol.appendChild(el(doc, 'div', 'mt-1', item?.content ?? ''));

    inner.appendChild(avatarContainer);
    inner.appendChild(contentCol);
    itemDiv.appendChild(inner);
    return itemDiv;
}

export function buildPopupContent(properties, doc = document) {
    const authorName = String(properties?.author ?? 'Unknown');
    const avatarChar = (authorName.charAt(0) || '?').toUpperCase();
    const formattedDate = formatTimestamp(properties?.timestamp, {
        month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
    });

    const root = el(doc, 'div', 'post-popup-content');

    const headerRow = el(doc, 'div', 'popup-header-row');
    const avatarContainer = el(doc, 'div', 'popup-avatar-container');
    avatarContainer.appendChild(el(doc, 'div', 'popup-avatar-placeholder', avatarChar));

    const meta = el(doc, 'div', 'popup-meta');
    meta.appendChild(el(doc, 'strong', 'popup-author', `@${authorName}`));
    if (formattedDate) {
        meta.appendChild(el(doc, 'span', 'popup-timestamp', formattedDate));
    }

    headerRow.appendChild(avatarContainer);
    headerRow.appendChild(meta);

    const body = el(doc, 'div', 'popup-body', properties?.text ?? '');

    const footer = el(doc, 'div', 'popup-footer');
    footer.appendChild(el(doc, 'span', 'popup-likes', `❤️ ${properties?.likes ?? 0}`));

    root.appendChild(headerRow);
    root.appendChild(body);
    root.appendChild(footer);
    return root;
}
