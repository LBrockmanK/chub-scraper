/**
 * What an import saves, and under which names: duplicates, taken names, imports at the same time and
 * uploads that fail. index.js runs unchanged in a simulated browser.
 */

import { test, afterEach } from 'node:test';
import { strict as assert } from 'node:assert';
import {
    simulate, runImport, assertNothingWrittenOver, chubCard, png, avif, textBytes, cardAddress, markerOf,
    galleryOf, galleryPicture, jsonAnswer, simulatedLockTool, failingLockTool,
} from './helpers/simulated-sillytavern.js';
import { installMediaTools, removeMediaTools, STILL_BYTES } from './helpers/media-tools.js';

const CARD_PICTURE = png(cardAddress());

/** One character named Bob whose first message shows the pictures at these addresses. */
const bobWith = (...addresses) => [{ name: 'Bob', card: chubCard({ first_mes: addresses.map(address => `<img src="${address}">`).join(' ') }) }];

/** `failUpload` for a world: the first upload of a picture of the first message fails. */
function failFirstMessageOnce(failure) {
    let failed = false;
    return ({ filename }) => {
        if (failed || !filename.startsWith('first_message')) return null;
        failed = true;
        return failure;
    };
}

afterEach(() => {
    removeMediaTools();
    assertNothingWrittenOver();
});

// --- Names that are taken ---

test('no file is written over when the plain and the suffixed name are both taken', async () => {
    const suffixed = `card_${await markerOf(CARD_PICTURE)}.png`;
    const world = simulate({ files: { 'card.png': png('one'), [suffixed]: png('two') } });
    await runImport(world);

    assert.deepEqual(world.files.get('card.png'), png('one'));
    assert.deepEqual(world.files.get(suffixed), png('two'));
    assert.deepEqual(world.files.get(suffixed.replace('.png', '_2.png')), CARD_PICTURE);
});

test('no file is written over when a name differs only in letter case', async () => {
    const world = simulate({ files: { 'CARD.PNG': png('mine') } });
    await runImport(world);

    assert.deepEqual(world.files.get('CARD.PNG'), png('mine'));
    assert.deepEqual(world.files.get(`card_${await markerOf(CARD_PICTURE)}.png`), CARD_PICTURE);
});

// --- Imports at the same time ---

test('two gallery windows that import at once save each picture once', async () => {
    const world = simulate({ characters: bobWith('https://pictures.test/a.png') });
    const page = await world.openPage();
    const second = page.openSecondWindow();
    await Promise.all([page.click(), second.click()]);

    assert.deepEqual(world.names(), ['card.png', 'first_message_01.png']);
    assert.equal(world.uploads.length, 2);
    assert.equal(world.messages.filter(({ text }) => text.includes('already running')).length, 1);
});

test('a second import of the same folder is refused while the first runs, and allowed after it', async () => {
    // Two characters whose folder names are one folder on disk.
    const world = simulate({ characters: [{ name: 'Bob', card: chubCard() }, { name: 'BOB?', card: chubCard() }] });
    const page = await world.openPage();
    const second = page.openSecondWindow();
    const first = page.click();
    await page.click();
    assert.equal(world.messages.length, 1);
    assert.match(world.messages[0].text, /already running/);
    world.selected = 1;
    await second.click();
    assert.equal(world.messages.length, 2);
    assert.match(world.messages[1].text, /already running/);
    await first;
    assert.equal(world.uploads.length, 1);
    assert.equal(world.messages[2].text, '1 added');

    // An import that ended in an error frees the folder too.
    world.selected = 0;
    world.onList = () => jsonAnswer(500, {});
    await page.click();
    assert.equal(world.messagesOf('error').length, 1);
    world.onList = null;
    await second.click();
    assert.equal(world.messages.at(-1).text, '1 skipped');
});

test('two pages of one browser that import at once save each picture once', async () => {
    const locks = simulatedLockTool();
    const world = simulate({ characters: bobWith('https://pictures.test/a.png'), locks });
    const [first, second] = [await world.openPage(), await world.openPage()];
    await Promise.all([first.click(), second.click()]);

    assert.deepEqual([locks.granted, locks.refused], [1, 1]);
    assert.deepEqual(world.names(), ['card.png', 'first_message_01.png']);
    assert.equal(world.uploads.length, 2);
    assert.equal(world.messages.filter(({ text }) => text.includes('already running')).length, 1);

    await second.click();
    assert.equal(locks.granted, 2);
    assert.equal(world.uploads.length, 2);
    assert.equal(world.messages.at(-1).text, '2 skipped');
});

test('a character selected before the lock is granted does not change the import', async () => {
    const [bobs, alices] = ['https://pictures.test/bob.png', 'https://pictures.test/alice.png'];
    const locks = simulatedLockTool();
    const world = simulate({
        locks,
        characters: [...bobWith(bobs), { name: 'Alice', card: chubCard({ fullPath: 'maker/alice', id: 8, first_mes: alices }) }],
        folders: { Alice: {} },
    });
    locks.beforeGrant = () => { world.selected = 1; };
    await runImport(world);

    assert.equal(locks.granted, 1);
    assert.deepEqual(world.files, new Map([['card.png', CARD_PICTURE], ['first_message_01.png', png(bobs)]]));
    assert.equal(world.folder('Alice').size, 0);
    assert.deepEqual(world.requestsTo(alices), []);
});

test('the lock is released when the import ends, also when it ends in an error', async () => {
    const locks = simulatedLockTool();
    const world = simulate({ locks });
    const heldDuring = [];
    world.onList = () => { heldDuring.push(locks.held.size); };
    world.failUpload = () => { heldDuring.push(locks.held.size); };
    const page = await runImport(world);
    assert.ok(heldDuring.length >= 3);
    assert.ok(heldDuring.every(held => held === 1), 'the lock is held from the first listing to the last upload');
    assert.deepEqual([locks.granted, locks.held.size], [1, 0]);

    world.onList = () => jsonAnswer(500, {});
    await page.click();
    assert.equal(world.messagesOf('error').length, 1);
    assert.deepEqual([locks.granted, locks.held.size], [2, 0]);
});

test('a file that another writer saves during the import is not written over', async () => {
    const world = simulate({ gallery: { every: galleryOf(2) } });
    world.onWeb = (address) => {
        if (address === galleryPicture(0)) world.files.set('gallery_01.png', png('another writer'));
    };
    await runImport(world);

    assert.deepEqual(world.files.get('gallery_01.png'), png('another writer'));
    assert.equal(world.copiesOf(png(galleryPicture(0))), 1);
    assert.equal(world.copiesOf(png(galleryPicture(1))), 1);
});

test('a picture that another import saved meanwhile is not saved a second time', async () => {
    const world = simulate({ gallery: { every: galleryOf(2) } });
    world.onWeb = (address) => {
        if (address === galleryPicture(0)) world.files.set('from_the_other_import.png', png(address));
    };
    await runImport(world);

    assert.equal(world.copiesOf(png(galleryPicture(0))), 1);
    assert.deepEqual(world.messagesOf('info'), ['2 added, 1 skipped']);
});

test('a picture whose only copy was removed during the import is saved again', async () => {
    const [address, again] = ['https://pictures.test/a.png', 'https://pictures.test/b.png'];
    // The copy that was there at the start.
    const world = simulate({ characters: bobWith(address), files: { 'old.png': png(address) } });
    world.onWeb = (asked) => {
        if (asked === cardAddress()) world.files.delete('old.png');
    };
    await runImport(world);
    assert.deepEqual(world.names(), ['card.png', 'first_message_01.png']);

    // The copy that this import saved. The removal shows at the listing before the next save.
    const other = 'https://pictures.test/other.png';
    const picture = { bytes: png('shared'), type: 'image/png' };
    const second = simulate({ characters: bobWith(address, other, again), web: { [address]: picture, [again]: picture } });
    second.onWeb = (asked) => {
        if (asked === other) second.files.delete('first_message_01.png');
    };
    await runImport(second);
    assert.equal(second.copiesOf(picture.bytes), 1);
    assert.deepEqual(second.messagesOf('info'), ['4 added']);
});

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

// --- Copies that are already in the folder ---

async function existingCopyIsFound({ name = 'Bob', folder, file = 'old.png' }) {
    const world = simulate({ characters: [{ name, folder, card: chubCard() }], files: { [file]: CARD_PICTURE } });
    await runImport(world);

    assert.deepEqual(world.uploads, []);
    assert.deepEqual(world.messages, [{ kind: 'info', text: '1 skipped' }]);
}

test('an existing copy is found when the folder name holds #', () => existingCopyIsFound({ name: 'Bob #2' }));

test('an existing copy is found when SillyTavern removes characters from the folder name', () => existingCopyIsFound({ name: 'Re:Zero Bob?' }));

test('an existing copy is found when the file name holds %', () => existingCopyIsFound({ file: '100%.png' }));

test('an existing copy is found when the configured folder name is longer than 255 bytes', () => existingCopyIsFound({ folder: '\u3042'.repeat(100) }));

test('a folder whose name holds % is not read from the folder that its name decodes to', async () => {
    const world = simulate({
        characters: [{ name: 'Folder%20A', card: chubCard() }],
        files: { 'old.png': png('another picture') },
        folders: { 'Folder A': { 'old.png': CARD_PICTURE } },
    });
    await runImport(world);

    assert.deepEqual(world.files.get('card.png'), CARD_PICTURE);
    assert.deepEqual(world.names(), ['old.png', 'card.png']);
    assert.deepEqual(world.messages, [{ kind: 'info', text: '1 added' }]);
});

test('a poster in another letter case is found, and no second poster is saved', async () => {
    const clip = 'https://pictures.test/clip.avif';
    const source = avif('clip');
    const poster = `FIRST_MESSAGE_01_${(await markerOf(source)).toUpperCase()}_POSTER.PNG`;
    const world = simulate({
        characters: bobWith(clip), files: { [poster]: png('earlier') }, web: { [clip]: { bytes: source, type: 'image/avif' } },
    });
    installMediaTools({ videoTools: false });
    await runImport(world);

    assert.deepEqual(world.names(), [poster, 'card.png']);
    assert.deepEqual(world.files.get(poster), png('earlier'));
    assert.deepEqual(world.messages, [{ kind: 'info', text: '1 added, 1 skipped' }]);
});

test('a finished conversion in another letter case is found, and the clip is not converted again', async () => {
    const clip = 'https://pictures.test/clip.avif';
    const source = avif('clip');
    const finished = `FIRST_MESSAGE_01_${(await markerOf(source)).toUpperCase()}.WEBM`;
    const world = simulate({
        characters: bobWith(clip), files: { [finished]: textBytes('earlier') }, web: { [clip]: { bytes: source, type: 'image/avif' } },
    });
    let conversions = 0;
    installMediaTools({ isAnimated: () => { conversions++; return true; } });
    await runImport(world);

    assert.equal(conversions, 0);
    assert.deepEqual(world.names(), [finished, 'card.png']);
    assert.deepEqual(world.messages, [{ kind: 'info', text: '1 added, 1 skipped' }]);
});

// --- Uploads that fail ---

test('after a failed upload the same picture is saved from its second address', async () => {
    const [first, second] = ['https://pictures.test/a.png', 'https://pictures.test/b.png'];
    const picture = { bytes: png('shared'), type: 'image/png' };
    const world = simulate({ characters: bobWith(first, second), web: { [first]: picture, [second]: picture } });
    world.failUpload = failFirstMessageOnce({ status: 500 });
    await runImport(world);

    assert.equal(world.copiesOf(picture.bytes), 1);
    // The failed upload left no file, so no message says that one may be incomplete.
    assert.deepEqual(world.messages, [{ kind: 'info', text: '2 added, 1 failed' }]);
});

test('a part of a file that a failed upload left does not count as the finished picture, and a warning names it', async () => {
    const [first, second] = ['https://pictures.test/a.avif', 'https://pictures.test/b.avif'];
    const source = { bytes: avif('not animated'), type: 'image/avif' };
    const part = `first_message_01_${await markerOf(source.bytes)}.png`;
    const world = simulate({ characters: bobWith(first, second), web: { [first]: source, [second]: source } });
    world.failUpload = failFirstMessageOnce({ status: 500, partBytes: 4 });
    installMediaTools({ isAnimated: () => false });
    await runImport(world);

    assert.deepEqual(world.files.get(part), STILL_BYTES.slice(0, 4));
    assert.deepEqual(world.files.get(part.replace('_01_', '_02_')), STILL_BYTES);
    assert.deepEqual(world.messagesOf('info'), ['2 added (1 as still frames), 1 failed']);
    assert.equal(world.messagesOf('warning').length, 1);
    assert.ok(world.messagesOf('warning')[0].includes(part));
    assert.match(world.messagesOf('warning')[0], /may be incomplete/);
    assert.ok(world.log.some(({ text }) => text.includes(part)));
    assert.deepEqual(world.requests.filter(({ url }) => url.includes(part)), [], 'the part is not read');
});

test('a failed upload followed by a failed listing names the file as not checked', async () => {
    const [clip, after] = ['https://pictures.test/a.avif', 'https://pictures.test/after.png'];
    const source = { bytes: avif('not animated'), type: 'image/avif' };
    const part = `first_message_01_${await markerOf(source.bytes)}.png`;
    // The listing before the next save fails; the last listing fails; the proxy is off for the next picture.
    for (const { addresses, stop, reason } of [
        { addresses: [clip, after], stop: 'listing', reason: /could not be listed/ },
        { addresses: [clip], stop: 'listing', reason: /could not be listed/ },
        { addresses: [clip, after], stop: 'proxy', reason: /enableCorsProxy/ },
    ]) {
        const world = simulate({ characters: bobWith(...addresses), web: { [clip]: source }, corsProxy: stop !== 'proxy' });
        world.failUpload = failFirstMessageOnce({ status: 500, partBytes: 4 });
        world.onList = () => (stop === 'listing' && world.files.has(part) ? jsonAnswer(500, {}) : null);
        world.onWeb = (address) => {
            if (stop === 'proxy' && address === after) throw new TypeError('Failed to fetch');
        };
        installMediaTools({ isAnimated: () => false });
        await runImport(world);

        assert.deepEqual(world.names(), ['card.png', part]);
        assert.equal(world.messages.length, 1);
        const [message] = world.messagesOf('error');
        assert.match(message, reason);
        assert.match(message, /not checked/);
        assert.ok(message.includes(part), message);
        assert.ok(world.log.some(({ kind, text }) => kind === 'warn' && text.includes(part)));
    }
});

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
