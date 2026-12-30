import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';
import { guessExtension } from '../lib.js';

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
    });

    it('brand text that is not aligned to a four-byte entry is not read', () => {
        assert.notEqual(fromBytes(ftyp('mif1', ['xxav', 'ifxx'])), '.avif');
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
    });

    it('MP4 bytes are not named .avif', () => {
        assert.notEqual(fromBytes(ftyp('isom', ['isom', 'mp42', 'avc1'])), '.avif');
    });

    it('the content type and the address still come before the bytes', () => {
        const avif = toBuffer(ftyp('avif', ['mif1']));
        assert.equal(guessExtension('https://example.com/blob', 'image/png', avif), '.png');
        assert.equal(guessExtension('https://example.com/photo.jpg', '', avif), '.jpg');
    });
});
