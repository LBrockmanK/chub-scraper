/**
 * The browser check of the AVIF conversion, run in a simulated browser on synthetic clips.
 *
 * The clips have 130 frames. The conversion asks for a keyframe every 64 frames and the writer opens
 * a cluster at each one, so the written file has three clusters of 64, 64 and 2 blocks.
 */

import { test, afterEach } from 'node:test';
import { strict as assert } from 'node:assert';
import { verifyAvifConversion } from './browser/verify-avif.js';
import { convertAvif } from '../avif.js';
import { childrenOf, findAll } from './helpers/ebml-reader.js';
import { removeMediaTools } from './helpers/media-tools.js';
import { installRecordingTools } from './helpers/recording-media-tools.js';

const BASE = 'https://clips.invalid';
const FRAMES = 130;
const FRAME_DURATION_US = 31000;
const DURATION_MS = FRAMES * FRAME_DURATION_US / 1000;
const SIZE = 64;

const testCase = (file, expectFrames = FRAMES) => ({
    file, expectFrames, expectWidth: SIZE, expectHeight: SIZE, expectDurationMs: DURATION_MS,
});

/** A clip's bytes are its file name, and those of a name that starts with "still" are not animated. */
const isAnimated = bytes => !new TextDecoder().decode(bytes).startsWith('still');

const realFetch = globalThis.fetch;
// A conversion that ends in a still picture writes a warning with its error.
console.warn = () => {};

afterEach(() => {
    removeMediaTools();
    delete globalThis.document;
    globalThis.fetch = realFetch;
});

/**
 * A video element that loads at once and reports the clip's duration and size.
 *
 * As a real player does, it reports the requested time as soon as a jump is asked for, and the jump
 * ends later, with `seeked`. With `delaysSeek`, the jump does not end by itself: `delaysSeek` is
 * called once the jump was asked for, with the function that ends it. A slow player calls that
 * function late, and a stalled one never does. With `clampsSeek`, the player cannot seek in the clip:
 * the jump ends at the start.
 */
function videoElement({ delaysSeek = end => end(), clampsSeek } = {}) {
    let time = 0;
    const video = {
        duration: DURATION_MS / 1000,
        videoWidth: SIZE,
        videoHeight: SIZE,
        set src(_address) { queueMicrotask(() => video.onloadedmetadata()); },
        get currentTime() { return time; },
        set currentTime(value) {
            time = value;
            queueMicrotask(() => delaysSeek(() => {
                if (clampsSeek) time = 0;
                video.onseeked();
            }));
        },
    };
    return video;
}

/** A canvas element on which every pixel is grey. */
const canvasElement = () => ({
    getContext: () => ({
        drawImage() {},
        getImageData: (_x, _y, width, height) => ({ data: new Uint8ClampedArray(width * height * 4).fill(128) }),
    }),
});

/**
 * Installs the browser that the verifier needs.
 *
 * @param {object} [options] Those of installRecordingTools, those of videoElement, and `missing`,
 *        a file name that the server answers with the status 404.
 * @returns The addresses that were asked for.
 */
function installBrowser({ missing, delaysSeek, clampsSeek, ...tools } = {}) {
    installRecordingTools({
        frames: FRAMES, width: SIZE, height: SIZE, durationUs: FRAME_DURATION_US, isAnimated, ...tools,
    });
    globalThis.document = {
        createElement: tag => (tag === 'video' ? videoElement({ delaysSeek, clampsSeek }) : canvasElement()),
    };
    const asked = [];
    globalThis.fetch = async (address) => {
        asked.push(String(address));
        const file = decodeURIComponent(String(address).split('/').at(-1));
        const ok = file !== missing;
        return { ok, status: ok ? 200 : 404, arrayBuffer: async () => new TextEncoder().encode(file).buffer };
    };
    return asked;
}

const startsWithFrames = failure => failure.startsWith('frames');

function assertFailsOnFrameCount(report, counted) {
    assert.equal(report.pass, false);
    const [{ failures, frames }] = report.results;
    assert.equal(failures.length, 1, failures.join('; '));
    assert.equal(startsWithFrames(failures[0]), true, failures[0]);
    assert.equal(frames, counted);
}

test('a synthetic clip with the expected frame count passes', async () => {
    installBrowser();

    const report = await verifyAvifConversion(BASE, [testCase('clip.avif')]);

    assert.deepEqual(report.results[0].failures, []);
    assert.equal(report.pass, true);
    assert.equal(report.results[0].frames, FRAMES);
});

test('a synthetic clip with another frame count fails on the frame count', async () => {
    installBrowser();

    assertFailsOnFrameCount(await verifyAvifConversion(BASE, [testCase('clip.avif', FRAMES + 1)]), FRAMES);
});

test('a clip that lost a frame in the encoder fails on the frame count', async () => {
    installBrowser({ dropsOutput: FRAMES - 1 });

    // The conversion itself reports every frame, and the third cluster holds one block of its two.
    let progress;
    const converted = await convertAvif(new TextEncoder().encode('clip.avif').buffer, (frame, total) => {
        progress = [frame, total];
    });
    assert.deepEqual(progress, [FRAMES, FRAMES]);
    const segment = childrenOf(new Uint8Array(converted.buffer)).find(c => c.id === '18538067');
    assert.deepEqual(findAll(segment.data, '1f43b675').map(c => findAll(c.data, 'a3').length), [64, 64, 1]);

    assertFailsOnFrameCount(await verifyAvifConversion(BASE, [testCase('clip.avif')]), FRAMES - 1);
});

/** `fault` is the words of the failure text that tell one fault of a jump from the other. */
function assertFailsOnSeek(report, fault) {
    assert.equal(report.pass, false);
    const [{ failures }] = report.results;
    assert.equal(failures.length, 1, failures.join('; '));
    assert.equal(failures[0].startsWith('seek'), true, failures[0]);
    assert.equal(failures[0].includes(fault), true, failures[0]);
}

test('a player that never finishes the jump fails on the seek', async (t) => {
    // The clock moves only here, so the verifier's three seconds pass without a wait.
    t.mock.timers.enable({ apis: ['setTimeout'] });
    installBrowser({ delaysSeek: () => t.mock.timers.tick(3000) });

    assertFailsOnSeek(await verifyAvifConversion(BASE, [testCase('clip.avif')]), 'did not finish');
});

test('a player that finishes the jump just before the limit passes', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    installBrowser({
        delaysSeek: (end) => {
            t.mock.timers.tick(2999);
            end();
        },
    });

    const report = await verifyAvifConversion(BASE, [testCase('clip.avif')]);

    assert.deepEqual(report.results[0].failures, []);
    assert.equal(report.pass, true);
});

test('a player that jumps to another place fails on the seek', async () => {
    installBrowser({ clampsSeek: true });

    assertFailsOnSeek(await verifyAvifConversion(BASE, [testCase('clip.avif')]), 'ended at');
});

test('the verifier asks only the address it was given', async () => {
    const asked = installBrowser();

    await verifyAvifConversion(BASE, [testCase('first.avif'), testCase('second.avif')]);

    assert.deepEqual(asked, [`${BASE}/first.avif`, `${BASE}/second.avif`]);
});

test('a result that is not a video carries no frame count', async () => {
    installBrowser({ missing: 'gone.avif' });

    const report = await verifyAvifConversion(BASE, [testCase('still.avif'), testCase('gone.avif')]);

    assert.equal(report.results.length, 2);
    for (const result of report.results) {
        assert.equal(result.pass, false, result.file);
        assert.equal('frames' in result, false, result.file);
        assert.equal(result.failures.some(startsWithFrames), false, result.failures.join('; '));
    }

    // Each case failed for its own reason: one reached a still picture, the other was not served.
    const [still, gone] = report.results;
    assert.equal(still.file, 'still.avif');
    assert.equal(still.failures.includes("kind was 'still', expected 'video'"), true, still.failures.join('; '));
    assert.equal(gone.file, 'gone.avif');
    assert.deepEqual(gone.failures, ['Error: fetch failed: 404']);
});
