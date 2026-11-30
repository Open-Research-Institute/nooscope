// Talks to a "bring your own backend" (see byo-backend/: a Cloudflare Worker and
// a plain Node server implement the same interface). The viewer stays static:
// the backend URL comes from ?backend=. There are no keys yet; the backend's
// owner decides whether it accepts uploads.

export function createBackend(rawUrl) {
    const base = rawUrl.replace(/\/+$/, '');

    async function request(path, init) {
        let response;
        try {
            response = await fetch(`${base}${path}`, init);
        } catch (err) {
            throw new Error(`Could not reach the backend at ${base} (${err.message}).`);
        }
        if (!response.ok) {
            let message = `HTTP ${response.status}`;
            try { message = (await response.json()).error || message; } catch { /* not JSON */ }
            throw new Error(message);
        }
        return response.json();
    }

    return {
        url: base,

        list() {
            return request('/datasets');
        },

        load(name) {
            return request(`/datasets/${encodeURIComponent(name)}`);
        },

        save(name, data, { title }) {
            const body = JSON.stringify(data);
            return request(`/datasets/${encodeURIComponent(name)}`, {
                method: 'PUT',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Nooscope-Title': encodeURIComponent(title || name),
                    'X-Nooscope-Points': String(data.points?.length ?? ''),
                },
                body,
            });
        },
    };
}

// Lowercase, dashes for anything else, trimmed to the Worker's name rule.
export function toDatasetName(text) {
    return (text || '')
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, '-')
        .replace(/^[-_]+|-+$/g, '')
        .slice(0, 64);
}
