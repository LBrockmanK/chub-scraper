/**
 * What an import reads before it saves: the gallery folder, Chub's gallery list and the files that
 * are already there. index.js runs unchanged in a simulated browser.
 */

import { test, afterEach } from 'node:test';
import { strict as assert } from 'node:assert';
import * as lib from '../lib.js';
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

test('a failed listing of the gallery folder stops the import before any upload', async () => {
    const refuse = () => { throw new TypeError('Failed to fetch'); };
    for (const onList of [() => jsonAnswer(500, { error: 'Unable to retrieve files' }), refuse]) {
        const world = simulate({ files: { 'card.png': png('mine') } });
        world.onList = onList;
        await runImport(world);

        assert.deepEqual(world.uploads, []);
        assert.deepEqual(world.files.get('card.png'), png('mine'));
        assert.equal(world.messages.length, 1);
        assert.match(world.messagesOf('error')[0], /could not be listed.* 0 pictures/);
    }
});

test('a listing answer with the status 206 is a failed listing, at the start and before a save', async () => {
    for (const wholeListings of [0, 1]) {
        const world = simulate({ files: { 'card.png': png('mine') } });
        let listings = 0;
        world.onList = () => (++listings > wholeListings ? jsonAnswer(206, []) : null);
        await runImport(world);

        assert.equal(listings, wholeListings + 1);
        assert.deepEqual(world.uploads, []);
        assert.deepEqual(world.files.get('card.png'), png('mine'));
        assert.equal(world.messagesOf('error').length, 1);
    }
});

test('a listing that fails during the import stops it and the message counts the pictures already saved', async () => {
    const world = simulate({ gallery: { every: galleryOf(4) } });
    world.onList = () => (world.writes.length === 2 ? jsonAnswer(500, {}) : null);
    await runImport(world);

    assert.deepEqual(world.names(), ['card.png', 'gallery_01.png']);
    assert.equal(world.uploads.length, 2);
    assert.equal(world.messages.length, 1);
    assert.match(world.messagesOf('error')[0], /could not be listed.* 2 pictures/);
});

test('a listing answer that is not a list stops the import before any upload', async () => {
    const world = simulate({ files: { 'card.png': png('mine') } });
    world.onList = () => jsonAnswer(200, { error: 'nope' });
    await runImport(world);

    assert.deepEqual(world.uploads, []);
    assert.equal(world.messagesOf('error').length, 1);
});

test('a listing with an entry that is no name is a failed listing, at the start, before a save and at the end', async () => {
    const noNames = ['', null, 7, { name: 'card.png' }];
    // The entry stands alone, and then behind a good name.
    for (const answer of noNames.flatMap(entry => [[entry], ['other.png', entry]])) {
        for (const wholeListings of [0, 1, 2]) {
            const world = simulate({ files: { 'card.png': png('mine') } });
            let listings = 0;
            world.onList = () => (++listings > wholeListings ? jsonAnswer(200, answer) : null);
            // The import lists the folder a last time only when an upload failed.
            world.failUpload = () => ({ status: 500 });
            await runImport(world);

            assert.equal(listings, wholeListings + 1);
            assert.equal(world.uploads.length, wholeListings === 2 ? 1 : 0);
            assert.deepEqual(world.files, new Map([['card.png', png('mine')]]));
            assert.equal(world.messages.length, 1);
            assert.match(world.messagesOf('error')[0], /could not be listed.* 0 pictures/);
        }
    }
});

test('an empty gallery folder is not a failure', async () => {
    const world = simulate();
    await runImport(world);

    assert.deepEqual(world.names(), ['card.png']);
    assert.deepEqual(world.messages, [{ kind: 'info', text: '1 added' }]);
});

test('an existing file that cannot be read is reported and never written over', async () => {
    for (const status of [500, 206]) {
        const world = simulate({ files: { 'card.png': png('mine'), 'old.png': png('mine too') } });
        world.onRead = () => new Response(png('mine').slice(0, 4), { status });
        await runImport(world);

        assert.equal(world.messagesOf('warning').length, 1);
        assert.match(world.messagesOf('warning')[0], /\b2 files?\b.*could not be read/);
        for (const name of ['card.png', 'old.png']) assert.ok(world.log.some(({ text }) => text.includes(name)), name);
        assert.deepEqual(world.files.get('card.png'), png('mine'));
        assert.equal(world.copiesOf(png(cardAddress())), 1);
    }
});

// --- Chub's gallery list ---

test('a Chub gallery answer without a list gives a warning and the card pictures are still imported', async () => {
    const answers = [
        () => jsonAnswer(200, { error: 'nope' }),
        () => jsonAnswer(206, { nodes: galleryEntries(0, 3) }),
    ];
    for (const answer of answers) {
        const world = simulate({ gallery: { every: answer } });
        await runImport(world);

        assert.deepEqual(hostsAsked(world), [FIRST_HOST, SECOND_HOST]);
        assert.equal(world.messagesOf('warning').length, 1);
        assert.match(world.messagesOf('warning')[0], /gallery list may be incomplete/);
        assert.deepEqual(world.names(), ['card.png']);
    }
});

test('a gallery entry without a picture address does not end the reading and is reported', async () => {
    const whole = galleryOf(130);
    const world = simulate({ gallery: { every: page => (page === 1 ? whole(1).with(3, {}) : whole(page)) } });
    await runImport(world);

    assert.equal(world.names('gallery').length, 129);
    assert.equal(world.messagesOf('warning').length, 1);
    assert.match(world.messagesOf('warning')[0], /\b1 entry\b.*no picture address/);
});

test('the warning about entries without a picture address gives the higher count of the two hosts', async () => {
    const withoutAddress = (count, total) => galleryEntries(0, total).fill({}, 0, count);
    // The first host fails after its first page, and the second host reaches the end of its list.
    for (const [first, second] of [[3, 1], [1, 3]]) {
        const world = simulate({
            gallery: {
                [FIRST_HOST]: page => (page === 1 ? withoutAddress(first, 24) : jsonAnswer(500, {})),
                [SECOND_HOST]: () => withoutAddress(second, 10),
            },
        });
        await runImport(world);

        assert.deepEqual(hostsAsked(world), [FIRST_HOST, FIRST_HOST, SECOND_HOST]);
        const warnings = world.messagesOf('warning').filter(text => text.includes('no picture address'));
        assert.equal(warnings.length, 1);
        assert.match(warnings[0], /^3 entries\b/);
    }
});

test('a failure on a later page keeps the pages already read and is reported', async () => {
    const world = simulate({ gallery: { every: page => (page === 3 ? jsonAnswer(500, {}) : galleryOf(130)(page)) } });
    await runImport(world);

    assert.equal(world.names('gallery').length, 48);
    assert.deepEqual(pagesAsked(world), [1, 2, 3, 1, 2, 3]);
    assert.equal(world.messagesOf('warning').length, 1);
    assert.match(world.messagesOf('warning')[0], /500/);
});

test('a full page without a new address ends the reading of that host and is reported', async () => {
    for (const laterPage of [galleryEntries(0, 24), Array.from({ length: 24 }, () => ({}))]) {
        const world = simulate({ gallery: { every: page => (page === 1 ? galleryEntries(0, 24) : laterPage) } });
        await runImport(world);

        assert.equal(world.names('gallery').length, 24);
        assert.deepEqual(pagesAsked(world), [1, 2, 1, 2]);
        assert.match(world.messagesOf('warning')[0], /gallery list may be incomplete.*no new address/);
    }
});

test('addresses that only the first host gave are kept when the second host gives a shorter list', async () => {
    const world = simulate({
        gallery: { [FIRST_HOST]: page => (page < 3 ? galleryOf(130)(page) : jsonAnswer(500, {})), [SECOND_HOST]: galleryOf(10) },
    });
    await runImport(world);

    assert.equal(world.names('gallery').length, 48);
    assert.equal(world.messagesOf('warning').length, 1);
    assert.match(world.messagesOf('warning')[0], /gallery list may be incomplete/);
});

test('the reading of the gallery list stops at the page limit and keeps what was read', async () => {
    assert.equal(lib.GALLERY_LIMITS.maxPages, 100);
    lib.GALLERY_LIMITS.maxPages = 3;
    try {
        const world = simulate({ gallery: { every: galleryOf(10000) } });
        await runImport(world);

        assert.deepEqual(pagesAsked(world), [1, 2, 3, 1, 2, 3]);
        assert.equal(world.names('gallery').length, 72);
        assert.equal(world.messagesOf('warning').length, 1);
        assert.match(world.messagesOf('warning')[0], /gallery list may be incomplete.*3 pages/);
    } finally {
        lib.GALLERY_LIMITS.maxPages = 100;
    }
});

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

    // No answer at all, neither directly nor through the proxy.
    const unanswered = simulate();
    unanswered.onWeb = (address) => {
        if (address.includes('/api/gallery/project/')) throw new TypeError('Failed to fetch');
    };
    await runImport(unanswered);

    assert.deepEqual(hostsAsked(unanswered), [FIRST_HOST, FIRST_HOST, SECOND_HOST, SECOND_HOST]);
    assert.deepEqual(unanswered.galleryRequests().map(({ via }) => via), ['direct', 'proxy', 'direct', 'proxy']);
    assert.equal(unanswered.messagesOf('warning').length, 1);
    assert.match(unanswered.messagesOf('warning')[0], /gallery list.*Failed to fetch/);
    assert.deepEqual(unanswered.names(), ['card.png']);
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
