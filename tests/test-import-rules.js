/** The rules of lib.js that an import follows. */

import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import * as lib from '../lib.js';

// --- The site filter ---

test('Chub\'s own logo, favicon and /static/ addresses are site chrome', () => {
    for (const address of [
        'https://chub.ai/logo/main.png',
        'https://chub.ai/favicon.ico',
        'https://chub.ai/static/banner.png',
        'https://www.chub.ai/assets/static/banner.png',
    ]) assert.equal(lib.isSiteChrome(address), true, address);
});

test('a relative address is judged as an address on chub.ai', () => {
    assert.equal(lib.isSiteChrome('/static/banner.png'), true);
    assert.equal(lib.isSiteChrome('/pictures/portrait.png'), false);
});
