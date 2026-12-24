import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sourceKeyFromUrl } from '../collectors/keys.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixturePath = path.resolve(here, '../../docs/source-keys.test.json');
const fixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));

test('client sourceKeyFromUrl passes docs/source-keys.test.json valid cases', () => {
    for (const tc of fixture.valid) {
        const result = sourceKeyFromUrl(tc.input, tc.options || {});
        assert.equal(result.key, tc.key, `input: ${tc.input}`);
        assert.equal(result.collector, tc.collector, `collector for: ${tc.input}`);
    }
});

test('client sourceKeyFromUrl throws on docs/source-keys.test.json invalid cases', () => {
    for (const tc of fixture.invalid) {
        assert.throws(() => sourceKeyFromUrl(tc.input, tc.options || {}), `expected throw for: ${tc.input}`);
    }
});
