import { UMAP } from 'umap-js';
import { Matrix } from 'ml-matrix';
import tsnejs from 'tsne';
import { SPEC_VERSION } from '../lib/format.mjs';

const RANDOM_SEED = 1991;

function mulberry32(a) {
    return function () {
        let t = (a += 0x6D2B79F5);
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function projectUmap(items, embeddings, options = {}, onLog) {
    const nNeighbors = Math.min(options.nNeighbors ?? 15, embeddings.length - 1);
    if (nNeighbors < 2) {
        throw new Error(`Not enough points to project with UMAP (found ${embeddings.length}, need at least 3).`);
    }
    const random = mulberry32(options.seed ?? RANDOM_SEED);
    const umap = new UMAP({ nComponents: 2, nNeighbors, minDist: options.minDist ?? 0.1, random });
    const nEpochs = umap.initializeFit(embeddings);
    for (let i = 0; i < nEpochs; i++) {
        umap.step();
        if (i % 50 === 0) onLog?.(`projecting: ${Math.round((i / nEpochs) * 100)}%`);
    }
    return umap.getEmbedding().map(([x, y]) => ({ x, y }));
}

function projectTsne(items, embeddings, options = {}, onLog) {
    const n = embeddings.length;
    const maxPerplexity = Math.floor((n - 1) / 3);
    if (maxPerplexity < 1) {
        throw new Error(`Not enough points to project with t-SNE (found ${n}, need at least 4).`);
    }
    const perplexity = Math.min(options.perplexity ?? 30, maxPerplexity);
    const tsne = new tsnejs.tSNE({ dim: 2, perplexity, epsilon: options.epsilon ?? 10 });
    tsne.initDataRaw(embeddings);

    const nIter = options.nIter ?? 500;
    for (let i = 0; i < nIter; i++) {
        tsne.step();
        if (i % 50 === 0) onLog?.(`projecting: ${Math.round((i / nIter) * 100)}%`);
    }
    return tsne.getSolution().map(([x, y]) => ({ x, y }));
}

function orthonormalizeColumns(M) {
    const norms = [];
    for (let col = 0; col < M.columns; col++) {
        let v = M.getColumnVector(col);
        for (let prev = 0; prev < col; prev++) {
            const u = M.getColumnVector(prev);
            v = v.sub(u.mulS(u.transpose().mmul(v).get(0, 0)));
        }
        const norm = v.norm();
        norms.push(norm);
        M.setColumn(col, norm > 1e-12 ? v.div(norm) : v);
    }
    return norms;
}

function powerIteratePca(X, k, { seed, maxIterations = 100, tolerance = 1e-6, onLog } = {}) {
    const random = mulberry32(seed ?? RANDOM_SEED);
    let V = Matrix.rand(X.columns, k, { random });
    orthonormalizeColumns(V);

    let prevEigenvalues = new Array(k).fill(0);
    for (let iter = 0; iter < maxIterations; iter++) {
        V = X.transpose().mmul(X.mmul(V));
        const eigenvalues = orthonormalizeColumns(V);

        const delta = Math.max(...eigenvalues.map((ev, i) =>
            Math.abs(ev - prevEigenvalues[i]) / Math.max(Math.abs(ev), 1e-12)));
        prevEigenvalues = eigenvalues;
        const converged = delta < tolerance;
        if (converged || iter % 5 === 0) {
            onLog?.(`projecting: iteration ${iter + 1}/${maxIterations} (Δ=${delta.toExponential(2)})`);
        }
        if (converged) break;
    }

    return X.mmul(V);
}

function projectPca(items, embeddings, options = {}, onLog) {
    if (embeddings[0].length < 2) {
        throw new Error(`Not enough embedding dimensions to project (found ${embeddings[0].length}, need at least 2).`);
    }
    const X = new Matrix(embeddings);
    const centered = X.subRowVector(X.mean('column'));
    const scores = powerIteratePca(centered, 2, {
        seed: options.seed,
        maxIterations: options.maxIterations,
        tolerance: options.tolerance,
        onLog,
    });
    return scores.to2DArray().map(([x, y]) => ({ x, y }));
}

const PROJECTORS = {
    umap: projectUmap,
    pca: projectPca,
    tsne: projectTsne,
};

export async function projectItems(embedded, { method = 'pca', onLog, ...options } = {}) {
    const projector = PROJECTORS[method];
    if (!projector) {
        throw new Error(`Unknown projection method "${method}". Available: ${Object.keys(PROJECTORS).join(', ')}`);
    }

    const { items, sources } = embedded;
    const embeddings = items.map((item) => item.embedding);
    onLog?.(`projecting to 2D (${method})...`);
    const coords = await projector(items, embeddings, options, onLog);

    const points = items.map((item, i) => ({
        x: coords[i].x,
        y: coords[i].y,
        text: item.content,
        author: item.author,
        timestamp: item.timestamp,
        url: item.url,
        likes: item.likes,
        sourceId: item.sourceIndex,
    }));

    return { version: embedded.version || SPEC_VERSION, sources, points };
}
