/**
 * What an import saves, and under which names: duplicates, taken names, imports at the same time and
 * uploads that fail. index.js runs unchanged in a simulated browser.
 */

import { test, afterEach } from 'node:test';
import { strict as assert } from 'node:assert';
import {
    simulate, runImport, assertNothingWrittenOver, chubCard, png, textBytes, cardAddress,
    simulatedLockTool, failingLockTool,
} from './helpers/simulated-sillytavern.js';

/** One character named Bob whose first message shows the pictures at these addresses. */
const bobWith = (...addresses) => [{ name: 'Bob', card: chubCard({ first_mes: addresses.map(address => `<img src="${address}">`).join(' ') }) }];

afterEach(assertNothingWrittenOver);

// --- Imports at the same time ---

test('an import runs under the guard of the page when the browser has no lock tool', async () => {
    const world = simulate();
    await runImport(world);

    assert.deepEqual(world.names(), ['card.png']);
    assert.deepEqual(world.messages, [{ kind: 'info', text: '1 added' }]);
});

test('an import runs when the request for the lock fails before it starts', async () => {
    const world = simulate({ locks: failingLockTool() });
    await runImport(world);

    assert.deepEqual(world.names(), ['card.png']);
    assert.deepEqual(world.messages, [{ kind: 'info', text: '1 added' }]);
});

// --- Uploads that fail ---

test('a refused upload that leaves no file gives no warning about an incomplete file', async () => {
    const badge = 'https://pictures.test/badge.svg';
    const world = simulate({ characters: bobWith(badge), web: { [badge]: { bytes: textBytes('<svg/>'), type: 'image/svg+xml' } } });
    await runImport(world);

    assert.deepEqual(world.messages, [{ kind: 'info', text: '1 added, 1 failed' }]);
});

// --- Duplicates ---

test('a picture found at two addresses is saved once', async () => {
    const [first, second] = ['https://pictures.test/a.png', 'https://pictures.test/b.png'];
    const picture = { bytes: png('shared'), type: 'image/png' };
    const world = simulate({ characters: bobWith(first, second), web: { [first]: picture, [second]: picture } });
    await runImport(world);

    assert.equal(world.copiesOf(picture.bytes), 1);
    assert.deepEqual(world.messagesOf('info'), ['2 added, 1 skipped']);
});

test('a second import of the same card saves nothing', async () => {
    const world = simulate({ characters: bobWith('https://pictures.test/a.png') });
    const page = await runImport(world);
    assert.deepEqual(world.names(), ['card.png', 'first_message_01.png']);

    await page.click();
    assert.equal(world.uploads.length, 2);
    assert.deepEqual(world.messagesOf('info'), ['2 added', '2 skipped']);
});
