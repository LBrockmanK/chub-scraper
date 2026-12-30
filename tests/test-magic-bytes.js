import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';
import { contentExtension, guessExtension, VIDEO_EXTENSIONS } from '../lib.js';

const ascii = (text) => Array.from(text, c => c.charCodeAt(0));

const uint32 = (n) => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];

const toBuffer = (bytes) => new Uint8Array(bytes).buffer;

/** Brands after the box header: major brand, minor version (not a brand), compatible brands. */
const brands = (major, compatible = []) => [...ascii(major), ...uint32(0), ...ascii(compatible.join(''))];

/** An ISO-BMFF ftyp box as synthetic bytes. `size` overrides the size field. */
function ftyp(major, compatible = [], { size } = {}) {
    const body = brands(major, compatible);
    return [...uint32(size ?? 8 + body.length), ...ascii('ftyp'), ...body];
}

/** The size-1 form: the box size follows the type as a 64-bit number. */
function ftypLarge(major, compatible) {
    const body = brands(major, compatible);
    return [...uint32(1), ...ascii('ftyp'), ...uint32(0), ...uint32(16 + body.length), ...body];
}

/** Guesses from the bytes alone: no content type, and an address without an extension. */
const fromBytes = (bytes) => guessExtension('https://example.com/blob', '', toBuffer(bytes));

describe('guessExtension reading an ftyp box', () => {
    it('an AVIF that lists avif only among its compatible brands is named .avif', () => {
        assert.equal(fromBytes(ftyp('mif1', ['avif', 'miaf'])), '.avif');
        // A size field whose first two bytes are the BMP signature "BM".
        assert.equal(fromBytes(ftyp('mif1', ['avif'], { size: 0x424d0000 })), '.avif');
    });

    it('an AVIF sequence that lists avis only among its compatible brands is named .avif', () => {
        assert.equal(fromBytes(ftyp('msf1', ['avis', 'miaf'])), '.avif');
    });

    it('a major brand outside a box whose size field says 8 is not read', () => {
        assert.notEqual(fromBytes(ftyp('avif', [], { size: 8 })), '.avif');
    });

    it('the last of 200 compatible brands is read', () => {
        const compatible = [...Array(199).fill('miaf'), 'avif'];
        assert.equal(fromBytes(ftyp('mif1', compatible)), '.avif');
    });

    it('a size field of 0 reads the box to the end of the bytes', () => {
        assert.equal(fromBytes(ftyp('mif1', ['miaf', 'avif'], { size: 0 })), '.avif');
    });

    it('a size field of 1 reads the 64-bit size that follows', () => {
        assert.equal(fromBytes(ftypLarge('mif1', ['miaf', 'avif'])), '.avif');
        // The major brand of an extended box counts, with no AVIF compatible brand.
        assert.equal(fromBytes(ftypLarge('avif', ['mif1'])), '.avif');
        // The 64-bit size ends the box before an entry that follows it.
        assert.notEqual(fromBytes([...ftypLarge('mif1', ['miaf']), ...ascii('avif')]), '.avif');
        const sizeOne = (high, low, rest) => [...uint32(1), ...ascii('ftyp'), ...high, ...low, ...rest];
        // A high word that is not zero, over a low word that is.
        assert.equal(fromBytes(sizeOne(uint32(1), uint32(0), brands('mif1', ['avif']))), '.avif');
        // "avif" text inside the size field itself is not a brand.
        assert.notEqual(fromBytes(sizeOne(ascii('avif'), uint32(0), brands('mif1', ['miaf']))), '.avif');
        // "avif" as the minor version of an extended box is not a brand.
        const minor = [...ascii('mif1'), ...ascii('avif'), ...ascii('miaf')];
        assert.notEqual(fromBytes(sizeOne(uint32(0), uint32(16 + minor.length), minor)), '.avif');
    });

    it('an AVIF whose major brand is avif or avis is named .avif', () => {
        assert.equal(fromBytes(ftyp('avif', ['mif1', 'miaf'])), '.avif');
        assert.equal(fromBytes(ftyp('avis', ['msf1', 'miaf'])), '.avif');
    });

    it('a HEIC file is not named .avif', () => {
        assert.notEqual(fromBytes(ftyp('heic', ['mif1', 'heic'])), '.avif');
        assert.notEqual(fromBytes(ftyp('mif1', ['heic'])), '.avif');
    });

    it('a compatible brand beyond the end of the ftyp box is not read', () => {
        const box = ftyp('mif1');
        assert.notEqual(fromBytes([...box, ...ascii('avif')]), '.avif');
        // The declared size ends two bytes into an entry whose four bytes are all there.
        assert.notEqual(fromBytes(ftyp('mif1', ['avif'], { size: 18 })), '.avif');
    });

    it('brand text that is not aligned to a four-byte entry is not read', () => {
        assert.notEqual(fromBytes(ftyp('mif1', ['xxav', 'ifxx'])), '.avif');
        // The four bytes after the major brand are the minor version, not a brand.
        const box = [...uint32(20), ...ascii('ftyp'), ...ascii('mif1'), ...ascii('avif'), ...ascii('miaf')];
        assert.notEqual(fromBytes(box), '.avif');
    });

    it('a truncated ftyp box is read without an error', () => {
        const whole = ftyp('mif1', ['miaf', 'avif']);
        // Every cut that leaves the last brand incomplete.
        for (let length = 0; length < whole.length; length++) {
            assert.notEqual(fromBytes(whole.slice(0, length)), '.avif', `cut at ${length}`);
        }
        const large = ftypLarge('mif1', ['miaf', 'avif']);
        for (let length = 0; length < large.length; length++) {
            assert.notEqual(fromBytes(large.slice(0, length)), '.avif', `64-bit size, cut at ${length}`);
        }
        // Cut after the major brand, while the size field still gives the full length.
        assert.equal(fromBytes(ftyp('avif', ['mif1', 'miaf']).slice(0, 12)), '.avif');
    });

    it('MP4 bytes are not named .avif', () => {
        assert.notEqual(fromBytes(ftyp('isom', ['isom', 'mp42', 'avc1'])), '.avif');
        // Another box type with an avif brand in the same places.
        const free = [...uint32(20), ...ascii('free'), ...brands('avif', ['avif'])];
        assert.notEqual(fromBytes(free), '.avif');
        // "ftyp" as the major brand does not make another box an ftyp box.
        const namedFtyp = [...uint32(20), ...ascii('free'), ...brands('ftyp', ['avif'])];
        assert.notEqual(fromBytes(namedFtyp), '.avif');
        // The box type is case-sensitive.
        const capitals = [...uint32(20), ...ascii('FTYP'), ...brands('avif', ['avif'])];
        assert.notEqual(fromBytes(capitals), '.avif');
    });

    it('the content type and the address still come before the bytes', () => {
        const avif = toBuffer(ftyp('avif', ['mif1']));
        assert.notEqual(guessExtension('https://example.com/blob', 'image/png', avif), '.avif');
        assert.notEqual(guessExtension('https://example.com/photo.jpg', '', avif), '.avif');
        // Content type and address disagree: the content type wins.
        assert.notEqual(guessExtension('https://example.com/photo.avif', 'image/png', avif), '.avif');
        assert.equal(guessExtension('https://example.com/photo.png', 'image/avif', avif), '.avif');
        // With no content type, an .avif address wins over PNG bytes.
        const png = toBuffer([0x89, ...ascii('PNG'), 0x0d, 0x0a, 0x1a, 0x0a, ...uint32(13)]);
        assert.equal(guessExtension('https://example.com/photo.avif', '', png), '.avif');
    });
});

describe('guessExtension and video files', () => {
    it('no download is given a video file name', () => {
        const mp4 = toBuffer(ftyp('isom', ['isom', 'mp42']));
        const webm = toBuffer([0x1a, 0x45, 0xdf, 0xa3, ...uint32(0), ...ascii('webm')]);
        const videoAddresses = [...VIDEO_EXTENSIONS].map(ext => `https://example.com/clip${ext}`);
        const downloads = [
            ['https://example.com/blob', 'video/mp4', mp4],
            ['https://example.com/blob', 'video/webm', webm],
            ...videoAddresses.map(url => [url, '', toBuffer([])]),
            ['https://example.com/blob', '', mp4],
            ['https://example.com/blob', '', webm],
            ['https://example.com/photo.png', 'video/webm', webm],
        ];

        // The import names a download through contentExtension, which has rules of its own.
        for (const namer of [guessExtension, contentExtension]) {
            for (const [url, contentType, buffer] of downloads) {
                const ext = namer(url, contentType, buffer);
                assert.equal(
                    VIDEO_EXTENSIONS.has(ext), false, `${namer.name}: ${url} as '${contentType}' is named ${ext}`,
                );
            }
        }
    });
});
