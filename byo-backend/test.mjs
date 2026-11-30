// Checks that a backend speaks the nooscope backend interface.
// Run it against either implementation (or your own):
//
//   node byo-backend/test.mjs http://localhost:8787             # uploads on
//   node byo-backend/test.mjs http://localhost:8787 --read-only  # uploads off
//
// It saves (and overwrites) one dataset named "contract-test" when uploads are on.

const [base, flag] = process.argv.slice(2);
if (!base) { console.error('usage: node byo-backend/test.mjs <backend-url> [--read-only]'); process.exit(2); }
const url = base.replace(/\/+$/, '');
const readOnly = flag === '--read-only';

let failed = 0;
async function check(label, fn) {
    try { await fn(); console.log(`ok    ${label}`); }
    catch (err) { failed++; console.log(`FAIL  ${label}: ${err.message}`); }
}
function expect(cond, message) { if (!cond) throw new Error(message); }

const sample = { title: 'contract test', points: [{ x: 0, y: 0 }, { x: 1, y: 1 }] };

function put(name, body, headers = {}) {
    return fetch(`${url}/datasets/${name}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'X-Nooscope-Title': encodeURIComponent('Contract test ✓'), 'X-Nooscope-Points': '2', ...headers },
        body: JSON.stringify(body),
    });
}

await check('OPTIONS preflight allows PUT from any origin', async () => {
    const r = await fetch(`${url}/datasets/x`, { method: 'OPTIONS' });
    expect(r.status === 204, `status ${r.status}`);
    expect(r.headers.get('access-control-allow-origin') === '*', 'no CORS origin header');
    expect((r.headers.get('access-control-allow-methods') || '').includes('PUT'), 'PUT not allowed');
});

await check('GET /datasets returns a JSON array with CORS', async () => {
    const r = await fetch(`${url}/datasets`);
    expect(r.status === 200, `status ${r.status}`);
    expect(r.headers.get('access-control-allow-origin') === '*', 'no CORS header');
    expect(Array.isArray(await r.json()), 'not an array');
});

await check('unknown dataset is 404 with an error message', async () => {
    const r = await fetch(`${url}/datasets/does-not-exist-${Date.now()}`);
    expect(r.status === 404, `status ${r.status}`);
    expect(typeof (await r.json()).error === 'string', 'no error field');
});

await check('bad dataset name is 400', async () => {
    const r = await fetch(`${url}/datasets/Bad%20Name`);
    expect(r.status === 400, `status ${r.status}`);
});

await check('unknown path is 404', async () => {
    const r = await fetch(`${url}/nope`);
    expect(r.status === 404, `status ${r.status}`);
});

if (readOnly) {
    await check('PUT is refused with 403 when uploads are off', async () => {
        const r = await put('contract-test', sample);
        expect(r.status === 403, `status ${r.status}`);
    });
} else {
    await check('PUT saves a dataset (201, metadata echoed)', async () => {
        const r = await put('contract-test', sample);
        const text = await r.text();
        expect(r.status === 201, `status ${r.status}: ${text}`);
        const meta = JSON.parse(text);
        expect(meta.name === 'contract-test', 'name not echoed');
        expect(meta.title === 'Contract test ✓', `title is ${JSON.stringify(meta.title)}`);
        expect(meta.pointCount === 2, `pointCount is ${meta.pointCount}`);
        expect(typeof meta.savedAt === 'number', 'savedAt missing');
    });

    await check('GET returns the file byte-for-byte', async () => {
        const r = await fetch(`${url}/datasets/contract-test`);
        expect(r.status === 200, `status ${r.status}`);
        expect((await r.text()) === JSON.stringify(sample), 'body differs from what was saved');
    });

    await check('list shows the dataset with its metadata', async () => {
        const list = await (await fetch(`${url}/datasets`)).json();
        const d = list.find((x) => x.name === 'contract-test');
        expect(d, 'not listed');
        expect(d.title === 'Contract test ✓' && d.pointCount === 2, `listed as ${JSON.stringify(d)}`);
    });

    await check('PUT again overwrites', async () => {
        const next = { ...sample, points: [{ x: 5, y: 5 }] };
        expect((await put('contract-test', next, { 'X-Nooscope-Points': '1' })).status === 201, 'overwrite refused');
        const body = await (await fetch(`${url}/datasets/contract-test`)).text();
        expect(body === JSON.stringify(next), 'old content still served');
    });
}

console.log(failed ? `\n${failed} check(s) failed against ${url}` : `\nall checks passed against ${url}`);
process.exit(failed ? 1 : 0);
