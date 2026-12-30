/**
 * What an import saves, and under which names: duplicates, taken names, imports at the same time and
 * uploads that fail. index.js runs unchanged in a simulated browser.
 */

import { test, afterEach } from 'node:test';
import { strict as assert } from 'node:assert';
import {
    simulate, runImport, assertNothingWrittenOver, chubCard, bobWith, png, avif, textBytes, cardAddress, markerOf,
    galleryOf, galleryPicture, jsonAnswer, simulatedLockTool, failingLockTool, LISTED_VIDEO_FORMATS,
} from './helpers/simulated-sillytavern.js';
import { installMediaTools, removeMediaTools, STILL_BYTES } from './helpers/media-tools.js';

const CARD_PICTURE = png(cardAddress());

/** `failUpload` for a world: the first upload of a picture of the first message fails. */
function failFirstMessageOnce(failure) {
    let failed = false;
    return ({ filename }) => {
        if (failed || !filename.startsWith('first_message')) return null;
        failed = true;
        return failure;
    };
}

/** Runs an import and calls `beforeText` with the bytes each time the text for an upload is made. */
async function runImportWatchingTexts(world, beforeText) {
    const makeText = globalThis.btoa;
    globalThis.btoa = (binary) => {
        beforeText(new Uint8Array(Buffer.from(binary, 'latin1')));
        return makeText(binary);
    };
    try {
        await runImport(world);
    } finally {
        globalThis.btoa = makeText;
    }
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

test('imports into two folders run at the same time', async () => {
    const locks = simulatedLockTool();
    const world = simulate({
        locks,
        characters: [{ name: 'Bob', card: chubCard() }, { name: 'Alice', card: chubCard({ fullPath: 'maker/alice', id: 8 }) }],
        folders: { Alice: {} },
    });
    let mostHeld = 0;
    world.onList = () => { mostHeld = Math.max(mostHeld, locks.held.size); };
    const page = await world.openPage();
    const secondWindow = page.openSecondWindow();
    const bobs = page.click();
    world.selected = 1;
    await Promise.all([bobs, secondWindow.click()]);

    assert.deepEqual([locks.granted, locks.refused, mostHeld], [2, 0, 2]);
    assert.deepEqual(world.files, new Map([['card.png', CARD_PICTURE]]));
    assert.deepEqual(world.folder('Alice'), new Map([['card.png', png(cardAddress('maker/alice'))]]));
    assert.deepEqual(world.messagesOf('info'), ['1 added', '1 added']);
});

test('an import that finds the lock held sends no request, and can start once the lock is free', async () => {
    const locks = simulatedLockTool();
    // Two characters with different names whose configured gallery folders are written differently
    // and are one folder on disk.
    const characters = [{ name: 'Bob', folder: 'Shared', card: chubCard() }, { name: 'Alice', folder: 'SHARED?', card: chubCard() }];
    const world = simulate({ locks, characters });
    // A first import shows the name of the folder's lock.
    let lockName;
    world.onList = () => { [lockName] = locks.held; };
    const page = await runImport(world);
    const sentBefore = world.requests.length;

    locks.held.add(lockName);
    for (const [selected, refusals] of [[0, 1], [1, 2]]) {
        world.selected = selected;
        await page.click();
        assert.equal(locks.refused, refusals);
        assert.deepEqual(world.requests.slice(sentBefore), []);
        assert.equal(world.messages.filter(({ text }) => text.includes('already running')).length, refusals);
    }

    locks.held.delete(lockName);
    await page.click();
    assert.equal(locks.granted, 2);
    assert.equal(world.messages.at(-1).text, '1 skipped');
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

test('a finished conversion that another import saved meanwhile is not saved a second time', async () => {
    const clip = 'https://pictures.test/clip.avif';
    const source = avif('clip');
    const finished = `from_the_other_import_${await markerOf(source)}.webm`;
    const world = simulate({ characters: bobWith(clip), web: { [clip]: { bytes: source, type: 'image/avif' } } });
    world.onWeb = (address) => {
        if (address === clip) world.files.set(finished, textBytes('from the other import'));
    };
    installMediaTools();
    await runImport(world);

    assert.deepEqual(world.uploads.map(({ name }) => name), ['card']);
    assert.deepEqual(world.names(), ['card.png', finished]);
    assert.deepEqual(world.messages, [{ kind: 'info', text: '1 added, 1 skipped' }]);
});

test('the text for an upload is made after the listing before the save, and only for a picture that is saved', async () => {
    const world = simulate({ gallery: { every: galleryOf(2) } });
    // The card picture turns out to be there at the listing before its save.
    world.onWeb = (address) => {
        if (address === cardAddress()) world.files.set('from_the_other_import.png', CARD_PICTURE);
    };
    const madeAfter = [];
    await runImportWatchingTexts(world, () => { madeAfter.push(world.requests.length); });

    assert.equal(world.uploads.length, 2);
    // The requests directly before and directly after each text was made.
    assert.deepEqual(madeAfter.map(sent => [world.requests[sent - 1].url, world.requests[sent].url]), [
        ['/api/images/list', '/api/images/upload'],
        ['/api/images/list', '/api/images/upload'],
    ]);
});

test('the file name is chosen before the text for the upload is made', async () => {
    const [first, second] = ['https://pictures.test/a.png', 'https://pictures.test/b.png'];
    const world = simulate({ characters: bobWith(first, second) });
    await runImportWatchingTexts(world, (bytes) => {
        if (Buffer.compare(bytes, png(first)) === 0) throw new Error('The text could not be made');
    });

    // The first picture had taken the number 1 when its text failed.
    assert.deepEqual(world.files, new Map([['card.png', CARD_PICTURE], ['first_message_02.png', png(second)]]));
    assert.deepEqual(world.messages, [{ kind: 'info', text: '2 added, 1 failed' }]);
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

test('every kind of video file in the folder is listed, and none is read', async () => {
    const clips = LISTED_VIDEO_FORMATS.map((format, i) => ({ format, address: `https://pictures.test/${i}.avif`, bytes: avif(`clip ${i}`) }));
    const files = {};
    for (const { format, bytes } of clips) files[`clip_${await markerOf(bytes)}.${format}`] = textBytes('earlier');
    const world = simulate({
        characters: bobWith(...clips.map(({ address }) => address)),
        files,
        web: Object.fromEntries(clips.map(({ address, bytes }) => [address, { bytes, type: 'image/avif' }])),
    });
    installMediaTools();
    await runImport(world);

    // A clip is skipped only when the listing gave its finished file.
    assert.deepEqual(world.uploads.map(({ name }) => name), ['card']);
    assert.deepEqual(world.messages, [{ kind: 'info', text: `1 added, ${clips.length} skipped` }]);
    assert.deepEqual(world.requests.filter(({ url }) => url.startsWith('user/images/')), []);
});

// --- Uploads that fail ---

test('the work of comparing names does not grow with the cube of the number of failed uploads', async () => {
    async function comparisons(count) {
        const clips = Array.from({ length: count }, (_, i) => `https://pictures.test/${i}.avif`);
        const world = simulate({
            characters: bobWith(...clips),
            files: Object.fromEntries(clips.map((_, i) => [`old_${i}.webm`, textBytes('earlier')])),
            web: Object.fromEntries(clips.map(address => [address, { bytes: avif(address), type: 'image/avif' }])),
        });
        world.failUpload = ({ filename }) => (filename === 'card' ? null : { status: 500 });
        installMediaTools({ isAnimated: () => false });

        const { toLowerCase } = String.prototype;
        let calls = 0;
        String.prototype.toLowerCase = function () {
            calls++;
            return toLowerCase.call(this);
        };
        try {
            await runImport(world);
        } finally {
            String.prototype.toLowerCase = toLowerCase;
        }
        assert.deepEqual(world.messagesOf('info'), [`1 added, ${count} failed`]);
        return calls;
    }

    // Twice the pictures are four times the pairs of a picture and a file, and eight times the
    // work when each pair is also compared with every failed upload.
    const growth = await comparisons(80) / await comparisons(40);
    assert.ok(growth < 5, `the work grew by ${growth}`);
});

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

test('a picture with the bytes of a still picture that this import saved is not saved a second time', async () => {
    const [clip, same] = ['https://pictures.test/clip.avif', 'https://pictures.test/same.png'];
    // A final still picture, and then a poster.
    for (const [mediaTools, detail] of [[{ isAnimated: () => false }, '1 as still frames'], [{ videoTools: false }, '1 poster only']]) {
        const world = simulate({
            characters: bobWith(clip, same),
            web: { [clip]: { bytes: avif('clip'), type: 'image/avif' }, [same]: { bytes: STILL_BYTES, type: 'image/png' } },
        });
        installMediaTools(mediaTools);
        await runImport(world);

        assert.equal(world.copiesOf(STILL_BYTES), 1);
        assert.deepEqual(world.messagesOf('info'), [`2 added (${detail}), 1 skipped`]);
    }
});

test('a clip found at two addresses becomes one poster, and its still picture is made once', async () => {
    const [first, second] = ['https://pictures.test/a.avif', 'https://pictures.test/b.avif'];
    const clip = { bytes: avif('clip'), type: 'image/avif' };
    const world = simulate({ characters: bobWith(first, second), web: { [first]: clip, [second]: clip } });
    installMediaTools({ videoTools: false });
    const { createImageBitmap } = globalThis;
    let stillPictures = 0;
    globalThis.createImageBitmap = (source) => {
        stillPictures++;
        return createImageBitmap(source);
    };
    await runImport(world);

    assert.equal(stillPictures, 1);
    assert.deepEqual(world.names(), ['card.png', `first_message_01_${await markerOf(clip.bytes)}_poster.png`]);
    assert.deepEqual(world.messagesOf('info'), ['2 added (1 poster only), 1 skipped']);
});

test('a second import of the same card saves nothing', async () => {
    const world = simulate({ characters: bobWith('https://pictures.test/a.png') });
    const page = await runImport(world);
    assert.deepEqual(world.names(), ['card.png', 'first_message_01.png']);

    await page.click();
    assert.equal(world.uploads.length, 2);
    assert.deepEqual(world.messagesOf('info'), ['2 added', '2 skipped']);
});
