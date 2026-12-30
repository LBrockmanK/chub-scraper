/**
 * The conversion of an AVIF picture at its limits: the still picture, the time limits, the encoder's
 * queue, the frame rate and the pixel limit.
 */

import { test, afterEach } from 'node:test';
import { strict as assert } from 'node:assert';
import * as avif from '../avif.js';
import {
    installMediaTools, removeMediaTools, NEVER, STILL_BYTES, ELEMENT_STILL_BYTES,
} from './helpers/media-tools.js';

globalThis.fetch = async () => { throw new Error('the conversion sends no request'); };
// A conversion that ends in a still picture writes a warning with its error.
console.warn = () => {};

const usualLimits = { ...avif.AVIF_LIMITS };

afterEach(() => {
    removeMediaTools();
    Object.assign(avif.AVIF_LIMITS, usualLimits);
});

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** Answers as usual, `ms` milliseconds late. */
const after = ms => answer => sleep(ms).then(answer);

/** Fails a test whose conversion never ends, and keeps the process alive until then. */
function within(promise, ms = 3000) {
    let timer;
    const limit = new Promise((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`no result after ${ms} ms`)), ms);
    });
    return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}

const convert = (module = avif) => within(module.convertAvif(new ArrayBuffer(8)));

function assertStill(result, reason, retryable) {
    assert.deepEqual(
        { kind: result.kind, ext: result.ext, reason: result.reason, retryable: result.retryable },
        { kind: 'still', ext: '.png', reason, retryable },
    );
}

/** The still picture of a canvas element, drawn from the bitmap at the bitmap's size. */
function assertFromCanvasElement(result, seen) {
    assert.deepEqual(new Uint8Array(result.buffer), ELEMENT_STILL_BYTES);
    assert.equal(seen.canvases.length, 1);
    const [{ width, height, drawn }] = seen.canvases;
    assert.deepEqual([width, height, drawn.width, drawn.height], [48, 32, 48, 32]);
    assert.equal(seen.bitmapsClosed, 1);
}

// ---------------------------------------------------------------- the still picture

test('a still picture is saved when OffscreenCanvas is missing', async () => {
    const seen = installMediaTools({ offscreen: 'missing', canvasElement: true, width: 48, height: 32 });

    const result = await convert();

    assertStill(result, 'no-webcodecs', true);
    assertFromCanvasElement(result, seen);
});

test('a canvas element is used when OffscreenCanvas has no 2D context', async () => {
    const seen = installMediaTools({
        videoTools: false, offscreen: 'no-2d-context', canvasElement: true, width: 48, height: 32,
    });

    const result = await convert();

    assertFromCanvasElement(result, seen);
    assert.equal(seen.offscreenBlobs, 0);
});

test('a canvas element is used when OffscreenCanvas has no convertToBlob', async () => {
    const seen = installMediaTools({
        videoTools: false, offscreen: 'no-convertToBlob', canvasElement: true, width: 48, height: 32,
    });

    const result = await convert();

    assertFromCanvasElement(result, seen);
});

test('a failure of the still picture itself is thrown to the caller', async () => {
    installMediaTools({ videoTools: false, stillFails: true });
    await assert.rejects(convert(), /could not be decoded/);

    const seen = installMediaTools({
        videoTools: false,
        answers: { convertToBlob: async () => { throw new Error('the canvas gave no picture'); } },
    });
    await assert.rejects(convert(), /gave no picture/);
    assert.equal(seen.bitmapsClosed, 1);
});

test('a still picture that never arrives is ended by the time limit of the still step', async () => {
    assert.equal(avif.AVIF_LIMITS.stillDeadlineMs, 30000);
    avif.AVIF_LIMITS.stillDeadlineMs = 100;

    installMediaTools({ videoTools: false, answers: { bitmap: NEVER } });
    await assert.rejects(convert(), /time limit/);

    let seen = installMediaTools({ videoTools: false, answers: { convertToBlob: NEVER } });
    await assert.rejects(convert(), /time limit/);
    assert.equal(seen.bitmapsClosed, 1);

    seen = installMediaTools({
        videoTools: false, offscreen: 'missing', canvasElement: true, answers: { toBlob: NEVER },
    });
    await assert.rejects(convert(), /time limit/);
    assert.equal(seen.bitmapsClosed, 1);

    // A bitmap that arrives after the limit is closed.
    let late;
    seen = installMediaTools({
        videoTools: false,
        answers: { bitmap: answer => (late = sleep(200).then(answer)) },
    });
    await assert.rejects(convert(), /time limit/);
    await late;
    assert.equal(seen.bitmapsClosed, 1);

    // The limit covers the whole step: two waits that each fit in it do not.
    installMediaTools({ videoTools: false, answers: { bitmap: after(60), convertToBlob: after(60) } });
    await assert.rejects(convert(), /time limit/);
});

// ---------------------------------------------------------------- the frame rate and the size

test('frames longer than two seconds give a frame rate of at least 1', async () => {
    const seen = installMediaTools({ frames: 2, width: 4096, height: 4096, durationUs: 3000000 });

    const result = await convert();

    assert.equal(result.kind, 'video');
    assert.equal(seen.configs[0].framerate, 1);
    // 4096 * 4096 pixels * 1 frame a second * 0.1 bits
    assert.equal(seen.configs[0].bitrate, 1677722);
});

test('a picture one pixel over the size limit before trimming is a final still', async () => {
    for (const [width, height] of [[4097, 4096], [4096, 4097]]) {
        const seen = installMediaTools({ width, height });

        const result = await convert();

        assertStill(result, 'too-large', false);
        assert.equal(seen.decodes, 1);
        assert.equal(seen.encoded, 0);
    }
});

test('a picture exactly at the size limit is converted', async () => {
    installMediaTools({ frames: 2, width: 4096, height: 4096 });

    const result = await convert();

    assert.equal(result.kind, 'video');
});
