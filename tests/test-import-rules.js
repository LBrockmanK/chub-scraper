/** The rules of lib.js that an import follows. */

import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import * as lib from '../lib.js';
import { png, avif, textBytes } from './helpers/simulated-sillytavern.js';

const HASH = '1ab2c3d4e5f60718';
const MARKER = '1ab2c3d4';

// --- The site filter ---

test('a picture under /static/ on a host that is not Chub\'s is not site chrome', () => {
    for (const address of [
        'https://example.test/static/portrait.png',
        'https://notchub.ai/static/portrait.png',
        'https://chub.ai.example.test/logo/portrait.png',
    ]) assert.equal(lib.isSiteChrome(address), false, address);
});

test('Chub\'s own logo, favicon and /static/ addresses are site chrome', () => {
    for (const address of [
        'https://chub.ai/logo/main.png',
        'https://chub.ai/favicon.ico',
        'https://chub.ai/static/banner.png',
        'https://www.chub.ai/assets/static/banner.png',
    ]) assert.equal(lib.isSiteChrome(address), true, address);
});

test('an address that only mentions chub.ai in its path or query is not site chrome', () => {
    for (const address of [
        'https://example.test/chub.ai/logo.png',
        'https://example.test/portrait.png?from=chub.ai/favicon',
        'https://example.test/portrait.png?from=/static/',
    ]) assert.equal(lib.isSiteChrome(address), false, address);
});

test('a relative address is judged as an address on chub.ai', () => {
    assert.equal(lib.isSiteChrome('/static/banner.png'), true);
    assert.equal(lib.isSiteChrome('/pictures/portrait.png'), false);
});

test('an analytics host is site chrome and a look-alike host is not', () => {
    for (const address of [
        'https://google-analytics.com/collect.gif',
        'https://www.google-analytics.com/collect.gif',
        'https://www.googletagmanager.com/pixel.png',
    ]) assert.equal(lib.isSiteChrome(address), true, address);
    for (const address of [
        'https://not-google-analytics.com/portrait.png',
        'https://googletagmanager.com.example.test/portrait.png',
        'https://example.test/google-analytics/portrait.png',
    ]) assert.equal(lib.isSiteChrome(address), false, address);
});

// --- Chub's gallery answers ---

test('a gallery answer without a list has no entry count', () => {
    for (const answer of [null, undefined, {}, { error: 'nope' }, { nodes: 'nope' }, { data: { nodes: {} } }, []]) {
        assert.equal(lib.galleryEntryCount(answer), null, JSON.stringify(answer));
    }
});

test('the entry count includes entries without a picture address', () => {
    const nodes = [{ primary_image_path: 'https://pictures.test/a.png' }, {}, null, { primary_image_path: '' }];
    assert.equal(lib.galleryEntryCount({ nodes }), 4);
    assert.equal(lib.galleryEntryCount({ data: { nodes } }), 4);
    assert.equal(lib.galleryEntryCount({ nodes: [] }), 0);
});

// --- The name of a saved file ---

test('resolveCollision never returns a name that is taken', () => {
    const taken = new Set(['card.png']);
    const given = [];
    for (let i = 0; i < 4; i++) {
        given.push(lib.resolveCollision('card.png', taken, HASH));
        taken.add(given.at(-1));
    }
    assert.deepEqual(given, ['card_1ab2c3d4.png', 'card_1ab2c3d4_2.png', 'card_1ab2c3d4_3.png', 'card_1ab2c3d4_4.png']);
});

test('resolveCollision treats names that differ only in letter case as taken', () => {
    assert.equal(lib.resolveCollision('card.png', new Set(['CARD.PNG']), HASH), 'card_1ab2c3d4.png');
    assert.equal(lib.resolveCollision('card.png', new Set(['Card.png', 'card_1AB2C3D4.png']), HASH), 'card_1ab2c3d4_2.png');
});

test('resolveCollision puts its number before the marker and before the poster ending', () => {
    const video = `gallery_01_${MARKER}.webm`;
    assert.equal(lib.resolveCollision(video, new Set(), HASH, `_${MARKER}`), video);
    const secondVideo = lib.resolveCollision(video, new Set([video]), HASH, `_${MARKER}`);
    assert.equal(secondVideo, `gallery_01_2_${MARKER}.webm`);
    assert.equal(lib.resolveCollision(video, new Set([video, secondVideo]), HASH, `_${MARKER}`), `gallery_01_3_${MARKER}.webm`);
    assert.equal(lib.filenamesContainMarker(new Set([secondVideo]), MARKER), true);

    const poster = `gallery_01_${MARKER}_poster.png`;
    const secondPoster = lib.resolveCollision(poster, new Set([poster]), HASH, `_${MARKER}_poster`);
    assert.equal(secondPoster, `gallery_01_2_${MARKER}_poster.png`);
    assert.equal(lib.filenamesContainPoster(new Set([secondPoster]), MARKER), true);
    assert.equal(lib.filenamesContainMarker(new Set([secondPoster]), MARKER), false);
});

test('the marker test and the poster test ignore letter case', () => {
    const video = new Set(['GALLERY_01_1AB2C3D4.WEBM']);
    const poster = new Set(['GALLERY_01_1AB2C3D4_POSTER.PNG']);
    assert.equal(lib.filenamesContainMarker(video, MARKER), true);
    assert.equal(lib.filenamesContainPoster(poster, MARKER), true);
    assert.equal(lib.filenamesContainMarker(poster, MARKER), false);
    assert.equal(lib.filenamesContainPoster(video, MARKER), false);
});

// --- The files of the gallery folder ---

test('the folder name is mirrored as SillyTavern 1.19.1 stores it', () => {
    for (const [name, stored] of [
        ['Bob', 'Bob'],
        ['Re:Zero', 'ReZero'],
        ['a/b?c<d>e\\f*g|h"i', 'abcdefghi'],
        ['tab\there\u0085', 'tabhere'],
        ['...', ''],
        ['CON', ''],
        ['com1.txt', ''],
        ['console', 'console'],
        ['Dr. Bob. . ', 'Dr. Bob'],
        ['Bob #2 100%', 'Bob #2 100%'],
    ]) assert.equal(lib.galleryFolderOnDisk(name), stored, JSON.stringify(name));
});

test('the folder name is cut at 255 bytes without splitting a character', () => {
    assert.equal(lib.galleryFolderOnDisk('\u3042'.repeat(100)), '\u3042'.repeat(85));
    assert.equal(lib.galleryFolderOnDisk('a'.repeat(300)), 'a'.repeat(255));
    // Four bytes each: 63 of them are 252 bytes, and the next one would end at 256.
    assert.equal(lib.galleryFolderOnDisk('\u{1F600}'.repeat(64)), '\u{1F600}'.repeat(63));
});

test('a part of the read address that holds % is encoded twice and any other part once', () => {
    assert.equal(lib.galleryFileAddress('Bob #2', 'old one.png'), 'user/images/Bob%20%232/old%20one.png');
    assert.equal(lib.galleryFileAddress('Re:Zero', '100%.png'), 'user/images/ReZero/100%2525.png');
    assert.equal(lib.galleryFileAddress('Folder%20A', 'old.png'), 'user/images/Folder%252520A/old.png');

    const decodedTwice = folder => decodeURIComponent(decodeURIComponent(lib.galleryFileAddress(folder, 'old.png')));
    assert.equal(decodedTwice('Folder%20A'), 'user/images/Folder%20A/old.png');
    assert.equal(decodedTwice('Folder A'), 'user/images/Folder A/old.png');
});

// --- The format of a download ---

test('an answer that is declared as no picture and has no leading bytes of a picture is content of unknown type', () => {
    const page = textBytes('<html>this request was blocked</html>').buffer;
    for (const [address, type] of [
        ['https://pictures.test/a.png', 'text/html'],
        ['https://pictures.test/a.png', 'Text/HTML; charset=utf-8'],
        ['https://pictures.test/a.png', 'application/json'],
        ['https://pictures.test/a.png', 'text/plain'],
        ['https://pictures.test/a.svg', 'text/html'],
        ['https://pictures.test/a.svg', 'application/json'],
    ]) assert.equal(lib.contentExtension(address, type, page), '.bin', `${address} as ${type}`);
    for (const [address, type, extension] of [
        ['https://pictures.test/a', 'image/svg+xml', '.svg'],
        ['https://pictures.test/a.svg', 'text/plain', '.svg'],
        ['https://pictures.test/a.png', '', '.png'],
        ['https://pictures.test/a.png', 'image/x-rare', '.png'],
    ]) assert.equal(lib.contentExtension(address, type, page), extension, `${address} as ${type}`);
});

test('the leading bytes decide the format of an answer that is declared as no picture', () => {
    const [aPng, anAvif] = [png('a').buffer, avif('a').buffer];
    assert.equal(lib.contentExtension('https://pictures.test/a.png', 'text/html', anAvif), '.avif');
    assert.equal(lib.contentExtension('https://pictures.test/a', 'text/html', aPng), '.png');
    // The declared picture type and the address decide where they did before.
    assert.equal(lib.contentExtension('https://pictures.test/a', 'image/jpeg', aPng), '.jpg');
    assert.equal(lib.contentExtension('https://pictures.test/a.jpg', '', aPng), '.jpg');
});

// --- SillyTavern's list of file types ---

test('the copied list equals MEDIA_EXTENSIONS of SillyTavern 1.19.1', () => {
    assert.deepEqual([...lib.ST_MEDIA_EXTENSIONS].sort(), [
        '.3gp', '.aac', '.aiff', '.avi', '.bmp', '.flac', '.flv', '.gif', '.jfif', '.jpeg', '.jpg', '.m4a',
        '.mkv', '.mov', '.mp3', '.mp4', '.mpg', '.ogg', '.png', '.wav', '.webm', '.webp', '.wmv',
    ]);
});
