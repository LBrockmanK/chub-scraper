/**
 * What an import reads before it saves: the gallery folder, Chub's gallery list and the files that
 * are already there. index.js runs unchanged in a simulated browser.
 */

import { test, afterEach } from 'node:test';
import { strict as assert } from 'node:assert';
import {
    simulate, runImport, assertNothingWrittenOver, jsonAnswer, png, cardAddress,
    galleryEntries, galleryOf, galleryPicture,
} from './helpers/simulated-sillytavern.js';

const FIRST_HOST = 'gateway.chub.ai';
const SECOND_HOST = 'api.chub.ai';

const hostsAsked = world => world.galleryRequests().map(({ address }) => new URL(address).hostname);
const pagesAsked = world => world.galleryRequests().map(({ address }) => Number(new URL(address).searchParams.get('page')));

afterEach(assertNothingWrittenOver);

// --- The gallery folder ---

test('a listing answer that is not a list stops the import before any upload', async () => {
    const world = simulate({ files: { 'card.png': png('mine') } });
    world.onList = () => jsonAnswer(200, { error: 'nope' });
    await runImport(world);

    assert.deepEqual(world.uploads, []);
    assert.equal(world.messagesOf('error').length, 1);
});

test('an empty gallery folder is not a failure', async () => {
    const world = simulate();
    await runImport(world);

    assert.deepEqual(world.names(), ['card.png']);
    assert.deepEqual(world.messages, [{ kind: 'info', text: '1 added' }]);
});

// --- Chub's gallery list ---

test('a Chub gallery answer that is not JSON gives a warning', async () => {
    const world = simulate({ gallery: { every: () => new Response('<html>blocked</html>') } });
    await runImport(world);

    assert.equal(world.messagesOf('warning').length, 1);
    assert.deepEqual(world.names(), ['card.png']);
});

test('a refused Chub gallery request gives a warning', async () => {
    const world = simulate({ gallery: { every: () => jsonAnswer(503, {}) } });
    await runImport(world);

    assert.equal(world.messagesOf('warning').length, 1);
    assert.match(world.messagesOf('warning')[0], /gallery list.*503/);
    assert.deepEqual(world.names(), ['card.png']);
});

test('an empty Chub gallery list gives no warning', async () => {
    const world = simulate({ gallery: { every: () => [] } });
    await runImport(world);

    assert.deepEqual(world.messages, [{ kind: 'info', text: '1 added' }]);
    assert.deepEqual(hostsAsked(world), [FIRST_HOST]);
});

test('a gallery of 130 pictures is read whole in pages of 24', async () => {
    const world = simulate({ gallery: { every: galleryOf(130) } });
    await runImport(world);

    assert.equal(world.names('gallery').length, 130);
    assert.deepEqual(pagesAsked(world), [1, 2, 3, 4, 5, 6]);
    assert.deepEqual(new Set(hostsAsked(world)), new Set([FIRST_HOST]));
    for (const { address } of world.galleryRequests()) assert.equal(new URL(address).searchParams.get('limit'), '24');
    assert.deepEqual(world.messagesOf('warning'), []);
});

test('a host that fails on a later page is replaced by the other host without a warning', async () => {
    const world = simulate({
        gallery: { [FIRST_HOST]: page => (page < 3 ? galleryOf(60)(page) : jsonAnswer(500, {})), [SECOND_HOST]: galleryOf(60) },
    });
    await runImport(world);

    assert.equal(world.names('gallery').length, 60);
    assert.deepEqual(world.messagesOf('warning'), []);
});

test('the gallery list and its pictures are asked from the browser first and then through the proxy', async () => {
    const world = simulate({ gallery: { every: () => galleryEntries(0, 2) } });
    world.onWeb = (address, via) => {
        if (via === 'direct') throw new TypeError('Failed to fetch');
    };
    await runImport(world);

    const [first, second, ...further] = world.galleryRequests();
    assert.ok(first.url.startsWith(`https://${FIRST_HOST}/api/gallery/project/7?`), first.url);
    assert.equal(second.url, `/proxy/${encodeURIComponent(first.url)}`);
    assert.deepEqual(further, []);
    for (const number of [0, 1]) {
        const address = galleryPicture(number);
        assert.deepEqual(world.requestsTo(address).map(({ url }) => url), [address, `/proxy/${encodeURIComponent(address)}`]);
        assert.equal(world.copiesOf(png(address)), 1);
    }
});

test('a gallery host that answers with an error is not asked again through the proxy', async () => {
    const world = simulate({ gallery: { [FIRST_HOST]: () => jsonAnswer(503, {}), [SECOND_HOST]: galleryOf(2) } });
    await runImport(world);

    assert.deepEqual(world.galleryRequests().map(({ via }) => via), ['direct', 'direct']);
    assert.deepEqual(hostsAsked(world), [FIRST_HOST, SECOND_HOST]);
    assert.equal(world.names('gallery').length, 2);
});
