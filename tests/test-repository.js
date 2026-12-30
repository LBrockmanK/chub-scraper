import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = new URL('../', import.meta.url);
const read = (name) => readFileSync(new URL(name, ROOT), 'utf8');

describe('repository', () => {
    it('every file the manifest names exists', () => {
        const manifest = JSON.parse(read('manifest.json'));
        const named = [manifest.js, manifest.css].filter(Boolean);
        assert.ok(named.length > 0, 'the manifest names no file');
        for (const file of named) {
            assert.ok(existsSync(fileURLToPath(new URL(file, ROOT))), `${file} is named by the manifest and missing`);
        }
    });
});
