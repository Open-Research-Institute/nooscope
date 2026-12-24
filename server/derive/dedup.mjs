const DEFAULT_EPSILON = 0.02;

function cosineDistance(a, b) {
    let dot = 0;
    let normA = 0;
    let normB = 0;
    for (let i = 0; i < a.length; i++) {
        dot += a[i] * b[i];
        normA += a[i] * a[i];
        normB += b[i] * b[i];
    }
    return 1 - dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

export async function dedupeItems(embedded, { epsilon = DEFAULT_EPSILON, onLog } = {}) {
    const { items } = embedded;
    const kept = [];
    const keptEmbeddings = [];
    let dropped = 0;

    items.forEach((item, i) => {
        const isDuplicate = keptEmbeddings.some((e) => cosineDistance(e, item.embedding) < epsilon);
        if (isDuplicate) {
            dropped++;
        } else {
            kept.push(item);
            keptEmbeddings.push(item.embedding);
        }
        if (onLog && i > 0 && i % 500 === 0) {
            onLog(`scanned ${i}/${items.length}, dropped ${dropped} near-duplicates...`);
        }
    });

    onLog?.(`kept ${kept.length}/${items.length} items (dropped ${dropped} within epsilon=${epsilon})`);
    return { ...embedded, items: kept };
}
