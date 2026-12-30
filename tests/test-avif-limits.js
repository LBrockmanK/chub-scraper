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

    // After a video path that the 60 second limit ended.
    avif.AVIF_LIMITS.deadlineMs = 300;
    seen = installMediaTools({ answers: { tracks: NEVER, bitmap: NEVER } });
    await assert.rejects(convert(), /time limit reached while decoding the still picture/);
    assert.equal(seen.decodersClosed, 1);

    // The limit counts from the start of the still step, not from the start of the conversion.
    avif.AVIF_LIMITS.stillDeadlineMs = 200;
    installMediaTools({ answers: { tracks: NEVER, bitmap: after(20) } });
    assertStill(await convert(), 'encode-failed', true);
});

// ---------------------------------------------------------------- the 60 second limit

/** Lets a test's conversion end in `ms` milliseconds. afterEach sets the usual limit back. */
const limitVideoPath = ms => { avif.AVIF_LIMITS.deadlineMs = ms; };

test('the time limit ends a conversion in the test for AVIF support', async () => {
    limitVideoPath(100);
    installMediaTools({ answers: { support: NEVER } });

    assertStill(await convert(), 'encode-failed', true);
});

test('the time limit ends a conversion in the wait for the track list, and the decoder is closed', async () => {
    limitVideoPath(100);
    let seen = installMediaTools({ answers: { tracks: NEVER } });
    assertStill(await convert(), 'encode-failed', true);
    assert.equal(seen.decodersClosed, 1);

    // One limit for the whole path: two waits that each fit in it do not.
    seen = installMediaTools({ answers: { support: after(60), tracks: after(60) } });
    assertStill(await convert(), 'encode-failed', true);
    assert.equal(seen.decodes, 0);
});

test('the time limit ends a conversion while one frame is being decoded', async () => {
    limitVideoPath(100);
    installMediaTools({ answers: { decode: (answer, frame) => (frame === 2 ? NEVER() : answer()) } });

    assertStill(await convert(), 'encode-failed', true);
});

test('the time limit ends a conversion in the final flush', async () => {
    limitVideoPath(100);
    installMediaTools({ answers: { flush: NEVER } });

    assertStill(await convert(), 'encode-failed', true);
});

test('a codec probe that never returns is ended by the time limit, and the next clip probes again', async () => {
    // An instance of its own, which no earlier test has left a remembered probe in.
    const fresh = await import('../avif.js?codec-probe');
    const usual = fresh.AVIF_LIMITS.deadlineMs;
    fresh.AVIF_LIMITS.deadlineMs = 100;
    installMediaTools({ answers: { probe: NEVER } });
    assertStill(await convert(fresh), 'encode-failed', true);

    fresh.AVIF_LIMITS.deadlineMs = usual;
    installMediaTools();
    assert.equal((await convert(fresh)).kind, 'video');
});

test('a conversion whose flush ends after the time limit is not built into a video', async () => {
    const clock = Date.now;
    let late = 0;
    installMediaTools({
        answers: {
            flush: answer => {
                late = avif.AVIF_LIMITS.deadlineMs + 1;
                return answer();
            },
        },
    });
    Date.now = () => clock() + late;
    try {
        assertStill(await convert(), 'encode-failed', true);
    } finally {
        Date.now = clock;
    }
});

test('a frame that arrives after the time limit is closed and not encoded', async () => {
    // The third frame arrives after the limit has ended the wait for it.
    limitVideoPath(200);
    let arrival;
    let seen = installMediaTools({
        answers: {
            decode: (answer, frame) => (frame === 2 ? (arrival = sleep(400).then(answer)) : answer()),
        },
    });
    assertStill(await convert(), 'encode-failed', true);
    await arrival;
    assert.equal(seen.encoded, 2);
    assert.equal(seen.imagesClosed, 3);

    // The third frame arrives at once, but the clock has passed the limit. A browser
    // delays the timers of a hidden tab, so the clock decides as well.
    limitVideoPath(usualLimits.deadlineMs);
    const clock = Date.now;
    let late = 0;
    seen = installMediaTools({
        answers: {
            decode: (answer, frame) => {
                if (frame === 2) late = usualLimits.deadlineMs + 1;
                return answer();
            },
        },
    });
    Date.now = () => clock() + late;
    try {
        assertStill(await convert(), 'encode-failed', true);
    } finally {
        Date.now = clock;
    }
    assert.equal(seen.encoded, 2);
    assert.equal(seen.imagesClosed, 3);
});

test('the encoder and the decoder are closed when the time limit ends a conversion', async () => {
    limitVideoPath(200);
    for (const answers of [
        { decode: (answer, frame) => (frame === 2 ? NEVER() : answer()) },
        { flush: NEVER },
    ]) {
        const seen = installMediaTools({ answers });

        assertStill(await convert(), 'encode-failed', true);

        assert.deepEqual(seen.encoders.map(encoder => encoder.state), ['closed']);
        assert.equal(seen.decodersClosed, 1);
    }
});

// ---------------------------------------------------------------- the encoder's queue

test('no frame is handed to the encoder while its queue is above 16', async () => {
    limitVideoPath(2000);
    const waits = [];
    let encoder;
    const seen = installMediaTools({
        frames: 8,
        onEncode: (current, count) => {
            encoder = current;
            if (count !== 3 && count !== 6) return;
            current.encodeQueueSize = 20;
            // Still above 16 over many pauses, then exactly 16, which is not above it.
            waits.push(sleep(30)
                .then(() => { current.encodeQueueSize = 17; })
                .then(() => sleep(30))
                .then(() => { current.encodeQueueSize = 16; }));
        },
    });
    try {
        const result = await convert();

        assert.equal(seen.encodedAboveQueue, 0);
        assert.equal(result.kind, 'video');
        assert.equal(seen.encoded, 8);
        assert.equal(waits.length, 2);
    } finally {
        if (encoder) encoder.encodeQueueSize = 0;
        await Promise.all(waits);
    }
});

test('an encoder error during the wait for the queue ends the conversion with a still picture', async () => {
    limitVideoPath(5000);
    let encoder;
    const seen = installMediaTools({
        onEncode: (current, count) => {
            encoder = current;
            if (count !== 3) return;
            current.encodeQueueSize = 20;
            // Set before the conversion's own pause, so it happens during that pause.
            setTimeout(() => current.fail(new Error('The encoder broke while it was busy')), 0);
        },
    });
    try {
        const result = await convert();

        assertStill(result, 'encode-failed', true);
        assert.match(result.error.message, /broke while it was busy/);
        assert.equal(seen.encoded, 3);
    } finally {
        // Ends the wait of a conversion that missed the error.
        if (encoder) encoder.encodeQueueSize = 0;
    }
});

test('a queue that never empties is ended by the time limit', async () => {
    limitVideoPath(200);
    let encoder;
    const seen = installMediaTools({
        onEncode: (current, count) => {
            encoder = current;
            if (count === 3) current.encodeQueueSize = 20;
        },
    });
    try {
        assertStill(await convert(), 'encode-failed', true);

        assert.equal(seen.encoded, 3);
        assert.equal(encoder.state, 'closed');
    } finally {
        // Ends the wait of a conversion that has no limit on it.
        if (encoder) encoder.encodeQueueSize = 0;
    }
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
