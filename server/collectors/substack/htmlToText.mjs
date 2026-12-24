const DROP_ELEMENTS = /<(script|style|button|svg|iframe|form|noscript)\b[\s\S]*?<\/\1>/gi;
const DROP_WIDGETS = /<div\b[^>]*class="[^"]*\b(subscription-widget|subscribe-widget|button-wrapper|captioned-button|share-dialog|digest-post-embed|embedded-post-wrap)\b[^"]*"[^>]*>[\s\S]*?<\/div>/gi;
const BLOCK_BREAK = /<\/?(p|div|h[1-6]|li|ul|ol|blockquote|pre|figure|figcaption|table|tr|hr|section|article)\b[^>]*>/gi;
const LINE_BREAK = /<br\s*\/?>/gi;
const ANY_TAG = /<[^>]+>/g;

const NAMED = {
    amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
    rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“',
    mdash: '—', ndash: '–', hellip: '…', middot: '·', bull: '•',
    copy: '©', reg: '®', trade: '™', times: '×', deg: '°', eacute: 'é',
};

export function decodeEntities(s) {
    return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, code) => {
        if (code[0] === '#') {
            const n = code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
            return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
        }
        return NAMED[code.toLowerCase()] ?? m;
    });
}

export function htmlToText(html) {
    if (!html) return '';
    const text = String(html)
        .replace(DROP_ELEMENTS, ' ')
        .replace(DROP_WIDGETS, ' ')
        .replace(LINE_BREAK, '\n')
        .replace(BLOCK_BREAK, '\n\n')
        .replace(ANY_TAG, '');
    return decodeEntities(text)
        .replace(/[ \t\u00a0]+/g, ' ')
        .replace(/ *\n */g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}
