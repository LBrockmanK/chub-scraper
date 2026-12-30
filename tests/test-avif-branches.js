/**
 * The branches of the AVIF conversion that pick a codec or end in a still picture.
 *
 * The conversion remembers a codec it found, so each test loads an instance of avif.js of its own.
 */

import { test, afterEach } from 'node:test';
import { strict as assert } from 'node:assert';
import { childrenOf, find, readStr } from './helpers/ebml-reader.js';
import { removeMediaTools } from './helpers/media-tools.js';
import { installRecordingTools } from './helpers/recording-media-tools.js';

globalThis.fetch = async () => { throw new Error('the conversion sends no request'); };
// A conversion that ends in a still picture writes a warning with its error.
console.warn = () => {};

afterEach(removeMediaTools);

const load = name => import(`../avif.js?${name}`);

const convert = module => module.convertAvif(new ArrayBuffer(8));

/** The codec name that the file holds for its video track. */
function writtenCodec(buffer) {
    const segment = childrenOf(new Uint8Array(buffer)).find(c => c.id === '18538067');
    const track = find(find(segment.data, '1654ae6b').data, 'ae');
    return readStr(find(track.data, '86').data);
}

function assertVideo(result, seen, codec, codecId) {
    assert.equal(result.kind, 'video');
    assert.equal(seen.configs[0].codec, codec);
    assert.equal(writtenCodec(result.buffer), codecId);
}

function assertRetryableStill(result, reason) {
    assert.equal(result.kind, 'still');
    assert.equal(result.reason, reason);
    assert.equal(result.retryable, true);
}

const onlyVp8 = async ({ codec }) => ({ supported: codec === 'vp8' });

const throwsForVp9 = async ({ codec }) => {
    if (codec.startsWith('vp09')) throw new TypeError('synthetic unknown codec string');
    return { supported: true };
};

test('VP9 is used when the browser can encode it', async () => {
    const avif = await load('vp9');
    const seen = installRecordingTools();

    assertVideo(await convert(avif), seen, 'vp09.00.10.08', 'V_VP9');
});

test('VP8 is used when the browser cannot encode VP9', async () => {
    const avif = await load('vp8');
    const seen = installRecordingTools({ supports: onlyVp8 });

    assertVideo(await convert(avif), seen, 'vp8', 'V_VP8');
});

test('VP8 is used when the VP9 probe throws', async () => {
    const avif = await load('vp9-throws');
    const seen = installRecordingTools({ supports: throwsForVp9 });

    assertVideo(await convert(avif), seen, 'vp8', 'V_VP8');
});

test('the codec is probed again after a clip found none', async () => {
    const avif = await load('probe-after-none');
    let broken = true;
    // One entry for each probe call: whether the fault was still there.
    const probes = [];
    installRecordingTools({
        supports: async () => {
            probes.push(broken);
            if (broken) throw new Error('synthetic passing fault of the probe');
            return { supported: true };
        },
    });

    assertRetryableStill(await convert(avif), 'encode-failed');
    assert.equal(probes.includes(true), true, 'no probe ran for the first clip');
    broken = false;
    assert.equal((await convert(avif)).kind, 'video');
    assert.equal(probes.includes(false), true, 'no probe ran for the second clip');
});

test('a clip becomes a retryable still when the browser cannot decode AVIF', async () => {
    const avif = await load('no-decoding');
    const seen = installRecordingTools({ decodesAvif: false });

    assertRetryableStill(await convert(avif), 'avif-decode-unsupported');
    assert.equal(seen.decoders, 0);
});

test('the constructed frame is closed when the encoder throws', async () => {
    const avif = await load('encoder-throws');
    const seen = installRecordingTools({ encoderFails: true });

    const result = await convert(avif);

    assert.equal(seen.frames.length, 1);
    assert.equal(seen.frames[0].closed, true);
    assertRetryableStill(result, 'encode-failed');
});
