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
import {
    assertNothingWrittenOver, simulate, bobWith, avif as avifBytes,
} from './helpers/simulated-sillytavern.js';

globalThis.fetch = async () => { throw new Error('the conversion sends no request'); };
// A conversion that ends in a still picture writes a warning with its error.
console.warn = () => {};

const usualLimits = { ...avif.AVIF_LIMITS };

/** The conversions that `convert` started in the running test. */
const started = [];

afterEach(() => {
    started.length = 0;
    removeMediaTools();
    Object.assign(avif.AVIF_LIMITS, usualLimits);
    assertNothingWrittenOver();
});

const realTimeout = setTimeout;
const sleep = ms => new Promise(resolve => realTimeout(resolve, ms));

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

function convert(module = avif, onProgress = undefined) {
    const conversion = module.convertAvif(new ArrayBuffer(8), onProgress);
    started.push(conversion);
    return within(conversion);
}

/**
 * Waits until every conversion of the running test has ended. It never throws, so that a `finally` can
 * call it without hiding the failure of the test.
 */
const settled = () => within(Promise.allSettled(started)).catch(() => {});

function assertStill(result, reason, retryable) {
    assert.deepEqual(
        { kind: result.kind, ext: result.ext, reason: result.reason, retryable: result.retryable },
        { kind: 'still', ext: '.png', reason, retryable },
    );
}

/** The still picture of a conversion that the time limit ended while it waited in `step`. */
function assertTimedOut(result, step) {
    assertStill(result, 'encode-failed', true);
    assert.equal(result.error.message, `AVIF time limit reached ${step}`);
    assert.deepEqual(new Uint8Array(result.buffer), STILL_BYTES);
}

/**
 * Runs `run` with a clock that it can move ahead, as time passes while a browser delays the timers
 * of a hidden tab: no timer fires earlier for it.
 */
async function withClock(run) {
    const clock = Date.now;
    let ahead = 0;
    Date.now = () => clock() + ahead;
    try {
        return await run(ms => { ahead += ms; });
    } finally {
        Date.now = clock;
    }
}

/**
 * Runs `run` with a clock that stands still until `run` moves it, so that an answer can arrive at
 * exactly a limit. Every timer fires a second late, as in a hidden tab.
 */
async function withStoppedClock(run) {
    const clock = Date.now;
    let now = clock();
    Date.now = () => now;
    globalThis.setTimeout = (callback, ms, ...args) => realTimeout(callback, ms + 1000, ...args);
    try {
        return await run(ms => { now += ms; });
    } finally {
        Date.now = clock;
        globalThis.setTimeout = realTimeout;
    }
}

/**
 * Runs `run` while every timer without a delay is held, as a hidden tab delays the encoder's pause.
 * `run` gets the list of the held timers. Then the timers run, and the conversions end.
 */
async function withHeldTimers(run) {
    const timer = globalThis.setTimeout;
    const held = [];
    globalThis.setTimeout = (callback, ms, ...args) => (ms === 0 ? held.push(callback) : timer(callback, ms, ...args));
    try {
        return await run(held);
    } finally {
        globalThis.setTimeout = timer;
        held.forEach(callback => callback());
        await settled();
    }
}

/** Runs `run` with an instance of the module of its own, which no other test has used. */
async function withOwnInstance(name, run) {
    const module = await import(`../avif.js?${name}`);
    try {
        await run(module);
    } finally {
        Object.assign(module.AVIF_LIMITS, usualLimits);
    }
}

/** Past either limit of a conversion that started just now. */
const PAST_VIDEO_LIMIT = usualLimits.deadlineMs + 1;
const PAST_STILL_LIMIT = usualLimits.stillDeadlineMs + 1;

/** The usual answer of a step, which moves the clock `ms` ahead as it arrives. */
const lateOnClock = (advance, ms) => answer => answer().then((value) => {
    advance(ms);
    return value;
});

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

    // The stand-ins remove only the page that they made.
    removeMediaTools();
    assert.equal(globalThis.document, undefined);
    const theirs = { name: 'a page that someone else installed' };
    try {
        globalThis.document = theirs;
        installMediaTools({ canvasElement: true });
        assert.notEqual(globalThis.document, theirs);
        removeMediaTools();
        assert.equal(globalThis.document, theirs);

        delete globalThis.document;
        installMediaTools({ canvasElement: true });
        globalThis.document = theirs;
        removeMediaTools();
        assert.equal(globalThis.document, theirs);
    } finally {
        delete globalThis.document;
    }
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

    const decoding = /time limit reached while decoding the still picture/;
    const drawing = /time limit reached while drawing the still picture/;

    installMediaTools({ videoTools: false, answers: { bitmap: NEVER } });
    await assert.rejects(convert(), decoding);

    let seen = installMediaTools({ videoTools: false, answers: { convertToBlob: NEVER } });
    await assert.rejects(convert(), drawing);
    assert.equal(seen.bitmapsClosed, 1);

    seen = installMediaTools({
        videoTools: false, offscreen: 'missing', canvasElement: true, answers: { toBlob: NEVER },
    });
    await assert.rejects(convert(), drawing);
    assert.equal(seen.bitmapsClosed, 1);

    // A bitmap that arrives after the limit is closed.
    let late;
    seen = installMediaTools({
        videoTools: false,
        answers: { bitmap: answer => (late = sleep(200).then(answer)) },
    });
    await assert.rejects(convert(), decoding);
    await late;
    assert.equal(seen.bitmapsClosed, 1);

    // The limit covers the whole step: two waits that each fit in it do not.
    installMediaTools({ videoTools: false, answers: { bitmap: after(60), convertToBlob: after(60) } });
    await assert.rejects(convert(), drawing);

    // What arrives after the limit on the clock, before the timer has run, is too late as well.
    avif.AVIF_LIMITS.stillDeadlineMs = usualLimits.stillDeadlineMs;
    await withClock(async (advance) => {
        const late = lateOnClock(advance, PAST_STILL_LIMIT);

        seen = installMediaTools({ videoTools: false, answers: { bitmap: late } });
        await assert.rejects(convert(), decoding);
        assert.equal(seen.bitmapsClosed, 1);
        assert.equal(seen.offscreenBlobs, 0);

        seen = installMediaTools({ videoTools: false, answers: { convertToBlob: late } });
        await assert.rejects(convert(), drawing);
        assert.equal(seen.bitmapsClosed, 1);

        seen = installMediaTools({
            videoTools: false,
            offscreen: 'missing',
            canvasElement: true,
            answers: {
                toBlob: answer => queueMicrotask(() => {
                    advance(PAST_STILL_LIMIT);
                    answer();
                }),
            },
        });
        await assert.rejects(convert(), drawing);
        assert.equal(seen.bitmapsClosed, 1);
    });

    // After a video path that the 60 second limit ended.
    avif.AVIF_LIMITS.stillDeadlineMs = 100;
    avif.AVIF_LIMITS.deadlineMs = 300;
    seen = installMediaTools({ answers: { tracks: NEVER, bitmap: NEVER } });
    await assert.rejects(convert(), /time limit reached while decoding the still picture/);
    assert.equal(seen.decodersClosed, 1);

    // The limit counts from the start of the still step, not from the start of the conversion.
    avif.AVIF_LIMITS.stillDeadlineMs = 200;
    installMediaTools({ answers: { tracks: NEVER, bitmap: after(20) } });
    assertTimedOut(await convert(), 'in the wait for the track list');
});

// ---------------------------------------------------------------- the 60 second limit

/** Lets a test's conversion end in `ms` milliseconds. afterEach sets the usual limit back. */
const limitVideoPath = ms => { avif.AVIF_LIMITS.deadlineMs = ms; };

test('the time limit ends a conversion in the test for AVIF support', async () => {
    limitVideoPath(100);
    installMediaTools({ answers: { support: NEVER } });

    assertTimedOut(await convert(), 'in the test for AVIF support');

    // A "no" that arrives after the limit on the clock, before the timer has run.
    limitVideoPath(usualLimits.deadlineMs);
    await withClock(async (advance) => {
        const late = lateOnClock(advance, PAST_VIDEO_LIMIT);
        installMediaTools({ decodesAvif: false, answers: { support: late } });

        assertTimedOut(await convert(), 'in the test for AVIF support');
    });
});

test('the time limit ends a conversion in the wait for the track list, and the decoder is closed', async () => {
    limitVideoPath(100);
    let seen = installMediaTools({ answers: { tracks: NEVER } });
    assertTimedOut(await convert(), 'in the wait for the track list');
    assert.equal(seen.decodersClosed, 1);

    // One limit for the whole path: two waits that each fit in it do not.
    seen = installMediaTools({ answers: { support: after(60), tracks: after(60) } });
    assertTimedOut(await convert(), 'in the wait for the track list');
    assert.equal(seen.decodes, 0);

    // A list without animation that arrives after the limit on the clock, before the timer has run.
    limitVideoPath(usualLimits.deadlineMs);
    await withClock(async (advance) => {
        const late = lateOnClock(advance, PAST_VIDEO_LIMIT);
        seen = installMediaTools({ isAnimated: () => false, answers: { tracks: late } });

        assertTimedOut(await convert(), 'in the wait for the track list');
        assert.equal(seen.decodersClosed, 1);
    });
});

test('the time limit ends a conversion while one frame is being decoded', async () => {
    limitVideoPath(100);
    installMediaTools({ answers: { decode: (answer, frame) => (frame === 2 ? NEVER() : answer()) } });

    assertTimedOut(await convert(), 'while decoding frame 2');
});

test('the time limit ends a conversion in the final flush', async () => {
    limitVideoPath(100);
    installMediaTools({ answers: { flush: NEVER } });

    assertTimedOut(await convert(), 'in the final flush');
});

test('a codec probe that never returns is ended by the time limit, and the next clip probes again', async () => {
    let probes = 0;
    const counted = answer => { probes++; return answer(); };
    await withOwnInstance('codec-probe', async (fresh) => {
        fresh.AVIF_LIMITS.deadlineMs = 100;
        installMediaTools({ answers: { probe: () => { probes++; return NEVER(); } } });
        assertTimedOut(await convert(fresh), 'in the codec probe');
        assert.equal(probes, 1);

        // Long enough for a probe that answers, and short enough for a regression that still waits.
        fresh.AVIF_LIMITS.deadlineMs = 1000;
        installMediaTools({ answers: { probe: counted } });
        assert.equal((await convert(fresh)).kind, 'video');
        assert.equal(probes, 2);
    });

    // A probe that succeeds after the limit on the clock, before the timer has run.
    await withOwnInstance('late-codec-probe', async (other) => {
        probes = 0;
        await withClock(async (advance) => {
            const late = lateOnClock(advance, PAST_VIDEO_LIMIT);
            const seen = installMediaTools({ answers: { probe: answer => late(() => counted(answer)) } });

            assertTimedOut(await convert(other), 'in the codec probe');
            assert.equal(seen.encoders.length, 0);
            assert.equal(seen.encoded, 0);
            assert.equal(probes, 1);
        });
        installMediaTools({ answers: { probe: counted } });
        assert.equal((await convert(other)).kind, 'video');
        assert.equal(probes, 2);
    });
});

/**
 * A codec probe whose every question waits until the test answers it. `settle` answers every open
 * question with "supported", and every later one at once, and waits until the conversions have ended.
 * No conversion then outlives a test that failed.
 */
function heldProbe() {
    const questions = [];
    let released = false;
    const probe = () => new Promise((resolve) => {
        const answer = supported => resolve({ supported });
        if (released) answer(true);
        else questions.push(answer);
    });
    const settle = async () => {
        released = true;
        questions.forEach(answer => answer(true));
        await settled();
    };
    return { questions, probe, settle };
}

/**
 * Starts the conversions A and B, which wait for one codec probe, A with the shorter limit, and lets
 * the limit end A. The limit of the conversions that the test starts next is a second.
 */
async function abandonSharedProbe(module, { questions, probe }) {
    const seen = installMediaTools({ answers: { probe } });
    module.AVIF_LIMITS.deadlineMs = 100;
    const a = convert(module);
    module.AVIF_LIMITS.deadlineMs = 600;
    const b = convert(module);
    module.AVIF_LIMITS.deadlineMs = 1000;

    assertTimedOut(await a, 'in the codec probe');
    assert.equal(questions.length, 1);
    return { b, seen };
}

test('a conversion that gives up on a codec probe leaves a newer probe in place', async () => {
    await withOwnInstance('newer-probe', async (fresh) => {
        const held = heldProbe();
        const { questions } = held;
        try {
            const { b } = await abandonSharedProbe(fresh, held);

            // C probes again, and B gives up on the first probe while that second one still runs.
            const c = convert(fresh);
            await sleep(20);
            assert.equal(questions.length, 2);
            assertTimedOut(await b, 'in the codec probe');

            // D waits for the probe of C and asks nothing itself.
            const d = convert(fresh);
            await sleep(20);
            assert.equal(questions.length, 2);
            questions[1](true);
            assert.equal((await c).kind, 'video');
            assert.equal((await d).kind, 'video');
        } finally {
            await held.settle();
        }
    });
});

test('a codec that was found stays when an abandoned probe answers that there is none', async () => {
    await withOwnInstance('found-codec', async (fresh) => {
        const held = heldProbe();
        const { questions } = held;
        try {
            const { b, seen } = await abandonSharedProbe(fresh, held);

            const c = convert(fresh);
            await sleep(20);
            questions[1](true);
            assert.equal((await c).kind, 'video');

            // The first probe now refuses both of its candidates, within the limit of B.
            questions[0](false);
            await sleep(20);
            questions[2](false);
            const refused = await b;
            assertStill(refused, 'encode-failed', true);
            assert.match(refused.error.message, /No supported video encoder codec/);

            // D uses the codec that C found and asks nothing.
            fresh.AVIF_LIMITS.deadlineMs = 100;
            assert.equal((await convert(fresh)).kind, 'video');
            assert.equal(questions.length, 3);
            assert.equal(seen.configs.at(-1).codec, 'vp09.00.10.08');
        } finally {
            await held.settle();
        }
    });
});

test('an abandoned probe that answers that there is none leaves a newer running probe in place', async () => {
    await withOwnInstance('late-none', async (fresh) => {
        const held = heldProbe();
        const { questions, probe } = held;
        try {
            installMediaTools({ answers: { probe } });
            fresh.AVIF_LIMITS.deadlineMs = 100;
            assertTimedOut(await convert(fresh), 'in the codec probe');

            // C starts a probe of its own and waits for it.
            fresh.AVIF_LIMITS.deadlineMs = 1000;
            const c = convert(fresh);
            await sleep(20);
            assert.equal(questions.length, 2);

            // The probe of A now refuses both of its candidates.
            questions[0](false);
            await sleep(20);
            questions[2](false);
            await sleep(20);

            // D waits for the probe of C and asks nothing itself.
            const d = convert(fresh);
            await sleep(20);
            assert.equal(questions.length, 3);
            questions[1](true);
            assert.equal((await c).kind, 'video');
            assert.equal((await d).kind, 'video');
        } finally {
            await held.settle();
        }
    });
});

test('after a probe that gave no answer or found no codec, the next clip probes again', async () => {
    await withOwnInstance('probe-again', async (fresh) => {
        const held = heldProbe();
        const { questions, probe } = held;
        try {
            installMediaTools({ answers: { probe } });
            fresh.AVIF_LIMITS.deadlineMs = 100;
            assertTimedOut(await convert(fresh), 'in the codec probe');

            // Nothing else ran. The next clip does not wait for the probe of the one before.
            fresh.AVIF_LIMITS.deadlineMs = 1000;
            const next = convert(fresh);
            await sleep(20);
            assert.equal(questions.length, 2);

            // It finds no codec, within the limit.
            questions[1](false);
            await sleep(20);
            questions[2](false);
            assert.match((await next).error.message, /No supported video encoder codec/);

            const last = convert(fresh);
            await sleep(20);
            assert.equal(questions.length, 4);
            questions[3](true);
            assert.equal((await last).kind, 'video');
        } finally {
            await held.settle();
        }
    });
});

test('a codec that one conversion got in time stays when another got it too late', async () => {
    await withOwnInstance('in-time-and-late', async (fresh) => {
        const held = heldProbe();
        const { questions, probe } = held;
        try {
            await withStoppedClock(async (advance) => {
                installMediaTools({ answers: { probe } });
                fresh.AVIF_LIMITS.deadlineMs = 1000;
                const short = convert(fresh);
                fresh.AVIF_LIMITS.deadlineMs = 5000;
                const long = convert(fresh);
                await sleep(20);
                assert.equal(questions.length, 1);

                advance(1000);
                questions[0](true);
                assertTimedOut(await short, 'in the codec probe');
                assert.equal((await long).kind, 'video');

                const next = convert(fresh);
                await sleep(20);
                assert.equal(questions.length, 1);
                assert.equal((await next).kind, 'video');
            });
        } finally {
            await held.settle();
        }
    });
});

// ---------------------------------------------------------------- exactly at a limit

test('a track list that arrives exactly at the time limit is too late, and one just before it counts', async () => {
    await withStoppedClock(async (advance) => {
        const limit = usualLimits.deadlineMs;
        let seen = installMediaTools({
            isAnimated: () => false, answers: { tracks: lateOnClock(advance, limit) },
        });
        assertTimedOut(await convert(), 'in the wait for the track list');
        assert.equal(seen.decodersClosed, 1);

        seen = installMediaTools({
            isAnimated: () => false, answers: { tracks: lateOnClock(advance, limit - 1) },
        });
        assertStill(await convert(), 'not-animated', false);
    });
});

test('a still picture that arrives exactly at its limit is too late, and one just before it counts', async () => {
    await withStoppedClock(async (advance) => {
        const limit = usualLimits.stillDeadlineMs;
        for (const [name, step] of [['bitmap', 'decoding'], ['convertToBlob', 'drawing']]) {
            let seen = installMediaTools({
                videoTools: false, answers: { [name]: lateOnClock(advance, limit) },
            });
            await assert.rejects(convert(), new RegExp(`time limit reached while ${step} the still picture`));
            assert.equal(seen.bitmapsClosed, 1);

            seen = installMediaTools({
                videoTools: false, answers: { [name]: lateOnClock(advance, limit - 1) },
            });
            assert.deepEqual(new Uint8Array((await convert()).buffer), STILL_BYTES);
            assert.equal(seen.bitmapsClosed, 1);
        }
    });
});

test('a codec probe that answers exactly at the time limit is too late, and one just before it counts', async () => {
    let probes = 0;
    const counted = answer => { probes++; return answer(); };
    await withStoppedClock(async (advance) => {
        const answering = ms => answer => lateOnClock(advance, ms)(() => counted(answer));

        await withOwnInstance('probe-at-limit', async (fresh) => {
            const seen = installMediaTools({ answers: { probe: answering(usualLimits.deadlineMs) } });
            assertTimedOut(await convert(fresh), 'in the codec probe');
            assert.equal(seen.encoders.length, 0);

            // The codec was not remembered.
            installMediaTools({ answers: { probe: counted } });
            assert.equal((await convert(fresh)).kind, 'video');
            assert.equal(probes, 2);
        });

        await withOwnInstance('probe-before-limit', async (fresh) => {
            probes = 0;
            installMediaTools({ answers: { probe: answering(usualLimits.deadlineMs - 1) } });
            assert.equal((await convert(fresh)).kind, 'video');
            assert.equal((await convert(fresh)).kind, 'video');
            assert.equal(probes, 1);
        });
    });
});

test('a file is not built when the clock is exactly at the time limit, and is built just before it', async () => {
    await withStoppedClock(async (advance) => {
        // The clock moves in the report of the progress that directly precedes the build.
        const convertMovingAtTheEnd = ms => within(avif.convertAvif(new ArrayBuffer(8), (frame, total) => {
            if (frame === total) advance(ms);
        }));

        installMediaTools();
        assertTimedOut(await convertMovingAtTheEnd(usualLimits.deadlineMs), 'before the file was built');

        installMediaTools();
        assert.equal((await convertMovingAtTheEnd(usualLimits.deadlineMs - 1)).kind, 'video');
    });
});

test('a video whose building ends after the time limit is dropped for a still picture', async () => {
    await withStoppedClock(async (advance) => {
        const Encoder = globalThis.TextEncoder;
        // buildWebM makes a TextEncoder for the texts of the file. The clock moves there, during the
        // building. It is put in place in the report of the progress that directly precedes the build.
        const convertMovingWhileBuilding = async (ms) => {
            const seen = installMediaTools();
            let moved = false;
            try {
                const result = await within(avif.convertAvif(new ArrayBuffer(8), (frame, total) => {
                    if (frame !== total) return;
                    globalThis.TextEncoder = class extends Encoder {
                        constructor() {
                            super();
                            if (!moved) advance(ms);
                            moved = true;
                        }
                    };
                }));
                assert.equal(moved, true, 'the clock moved while the file was built');
                return { result, seen };
            } finally {
                globalThis.TextEncoder = Encoder;
            }
        };

        for (const ms of [usualLimits.deadlineMs, PAST_VIDEO_LIMIT]) {
            const { result, seen } = await convertMovingWhileBuilding(ms);

            assertTimedOut(result, 'while the file was built');
            assert.deepEqual(seen.encoders.map(({ state }) => state), ['closed']);
            assert.equal(seen.decodersClosed, 1);
        }

        const { result } = await convertMovingWhileBuilding(usualLimits.deadlineMs - 1);
        assert.equal(result.kind, 'video');
    });
});

/** Lets everything run that waits for no timer. */
const withoutTimers = () => new Promise(resolve => setImmediate(resolve));

test('a step that starts when the time limit is reached ends at once while the timers are held', async () => {
    const limit = usualLimits.deadlineMs;
    await withStoppedClock(advance => withHeldTimers(async (held) => {
        // Moves the clock to the limit in the report of the progress that directly precedes the step.
        const reachingLimitAt = last => (frame) => { if (frame === last) advance(limit); };
        // Moves it there inside the call that starts the step.
        const reachingLimit = () => { advance(limit); return NEVER(); };

        for (const { step, options, onProgress, queue = 0, encoders = 1, decoders = 1, module = avif } of [
            {
                step: "while the encoder's queue was full at frame 0", queue: 17, onProgress: reachingLimitAt(1),
            },
            {
                step: 'while decoding frame 1',
                options: { answers: { decode: (answer, frame) => (frame === 1 ? NEVER() : answer()) } },
                onProgress: reachingLimitAt(1),
            },
            {
                step: 'in the final flush',
                options: { frames: 17, answers: { flush: NEVER } },
                onProgress: reachingLimitAt(17),
            },
            {
                step: 'in the test for AVIF support', options: { answers: { support: reachingLimit } },
                encoders: 0, decoders: 0,
            },
            {
                step: 'in the wait for the track list', options: { answers: { tracks: reachingLimit } },
                encoders: 0,
            },
            {
                step: 'in the codec probe', options: { answers: { probe: reachingLimit } },
                encoders: 0, module: await import('../avif.js?probe-from-limit'),
            },
        ]) {
            held.length = 0;
            let encoder;
            const seen = installMediaTools({
                ...options, onEncode: (current) => { encoder = current; current.encodeQueueSize = queue; },
            });
            try {
                const conversion = convert(module, onProgress);
                await withoutTimers();
                const states = seen.encoders.map(({ state }) => state);
                const { decodersClosed } = seen;

                assertTimedOut(await conversion, step);
                assert.deepEqual(states, Array(encoders).fill('closed'), step);
                assert.equal(decodersClosed, decoders, step);
                // The pause has a timer of its own. No step has one for its limit.
                assert.equal(held.length, queue ? 1 : 0, step);
            } finally {
                // Ends the wait of a conversion that has no limit on its pause.
                if (encoder) encoder.encodeQueueSize = 0;
            }
        }

        // One millisecond before the limit, the steps still count.
        installMediaTools({ frames: 17 });
        const inTime = await convert(avif, (frame) => { if (frame === 1) advance(limit - 1); });
        assert.equal(inTime.kind, 'video');
    }));
});

test('a frame of a decoding that starts when the time limit is reached is closed once', async () => {
    await withStoppedClock(advance => withHeldTimers(async () => {
        const convertReachingLimit = () => convert(avif, (frame) => {
            if (frame === 1) advance(usualLimits.deadlineMs);
        });

        // The second frame arrives after the conversion has ended.
        let arrive;
        let seen = installMediaTools({
            answers: {
                decode: (answer, frame) => (frame === 1
                    ? new Promise((resolve) => { arrive = () => resolve(answer()); })
                    : answer()),
            },
        });
        assertTimedOut(await convertReachingLimit(), 'while decoding frame 1');
        assert.equal(seen.imagesClosed, 1);
        arrive();
        await withoutTimers();
        assert.equal(seen.imagesClosed, 2);
        assert.equal(seen.encoded, 1);

        // It is there at once, but the limit was reached before.
        seen = installMediaTools();
        assertTimedOut(await convertReachingLimit(), 'while decoding frame 1');
        assert.equal(seen.imagesClosed, 2);

        // It never arrives: a closed decoder refuses it. An unhandled rejection would fail this test.
        let refuse;
        installMediaTools({
            answers: {
                decode: (answer, frame) => (frame === 1
                    ? new Promise((_resolve, reject) => { refuse = reject; })
                    : answer()),
            },
        });
        assertTimedOut(await convertReachingLimit(), 'while decoding frame 1');
        refuse(new Error('The decoder was closed'));
        await withoutTimers();
    }));
});

test('a still picture whose step starts when its limit is reached fails at once', async () => {
    await withStoppedClock(advance => withHeldTimers(async (held) => {
        const reachingLimit = () => { advance(usualLimits.stillDeadlineMs); return NEVER(); };
        for (const [name, step, closed] of [['bitmap', 'decoding', 0], ['convertToBlob', 'drawing', 1]]) {
            const seen = installMediaTools({ videoTools: false, answers: { [name]: reachingLimit } });
            let ended = false;
            const conversion = convert().finally(() => { ended = true; });
            conversion.catch(() => {});
            await withoutTimers();
            const endedAtOnce = ended;

            await assert.rejects(conversion, new RegExp(`time limit reached while ${step} the still picture`));
            assert.equal(endedAtOnce, true);
            assert.equal(seen.bitmapsClosed, closed);
            assert.equal(held.length, 0);
        }

        // A bitmap that arrives after that is closed once.
        const seen = installMediaTools({
            videoTools: false,
            answers: { bitmap: (answer) => { advance(usualLimits.stillDeadlineMs); return answer(); } },
        });
        await assert.rejects(convert(), /time limit reached while decoding the still picture/);
        await withoutTimers();
        assert.equal(seen.bitmapsClosed, 1);
    }));
});

test('a conversion whose flush ends after the time limit is not built into a video', async () => {
    await withClock(async (advance) => {
        installMediaTools({ answers: { flush: lateOnClock(advance, PAST_VIDEO_LIMIT) } });

        assertTimedOut(await convert(), 'in the final flush');
    });

    // The limit passes after the flush, in the report of the progress before the file is built.
    await withClock(async (advance) => {
        installMediaTools();
        const result = await within(avif.convertAvif(new ArrayBuffer(8), (frame, total) => {
            if (frame === total) advance(PAST_VIDEO_LIMIT);
        }));

        assertTimedOut(result, 'before the file was built');
    });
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
    assertTimedOut(await convert(), 'while decoding frame 2');
    await arrival;
    assert.equal(seen.encoded, 2);
    assert.equal(seen.imagesClosed, 3);

    // The third frame arrives at once, but the clock has passed the limit. A browser
    // delays the timers of a hidden tab, so the clock decides as well.
    limitVideoPath(usualLimits.deadlineMs);
    await withClock(async (advance) => {
        const late = lateOnClock(advance, PAST_VIDEO_LIMIT);
        seen = installMediaTools({
            answers: { decode: (answer, frame) => (frame === 2 ? late(answer) : answer()) },
        });
        assertTimedOut(await convert(), 'while decoding frame 2');
    });
    assert.equal(seen.encoded, 2);
    assert.equal(seen.imagesClosed, 3);
});

test('the encoder and the decoder are closed when the time limit ends a conversion', async () => {
    limitVideoPath(200);
    for (const [answers, step] of [
        [{ decode: (answer, frame) => (frame === 2 ? NEVER() : answer()) }, 'while decoding frame 2'],
        [{ flush: NEVER }, 'in the final flush'],
    ]) {
        const seen = installMediaTools({ answers });

        assertTimedOut(await convert(), step);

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

test('an encoder error ends the wait for the queue before the pause timer runs', async () => {
    limitVideoPath(5000);
    let encoder;
    const seen = installMediaTools({
        onEncode: (current, count) => {
            encoder = current;
            if (count !== 3) return;
            current.encodeQueueSize = 20;
            setTimeout(() => current.fail(new Error('The encoder broke while the tab was hidden')), 10);
        },
    });
    await withHeldTimers(async (held) => {
        try {
            const result = await convert();

            assert.equal(held.length, 1);
            assertStill(result, 'encode-failed', true);
            assert.match(result.error.message, /broke while the tab was hidden/);
            assert.equal(seen.decodersClosed, 1);
        } finally {
            // Ends the wait of a conversion that missed the error.
            if (encoder) encoder.encodeQueueSize = 0;
        }
    });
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
        assertTimedOut(await convert(), "while the encoder's queue was full at frame 2");

        assert.equal(seen.encoded, 3);
        assert.equal(encoder.state, 'closed');
    } finally {
        // Ends the wait of a conversion that has no limit on it.
        if (encoder) encoder.encodeQueueSize = 0;
    }
});

test("the time limit ends a pause for the encoder's queue whose timer does not run", async () => {
    limitVideoPath(100);
    let encoder;
    const seen = installMediaTools({
        onEncode: (current, count) => {
            encoder = current;
            if (count === 3) current.encodeQueueSize = 20;
        },
    });
    await withHeldTimers(async (held) => {
        try {
            const result = await convert();

            assert.equal(held.length, 1);
            assertTimedOut(result, "while the encoder's queue was full at frame 2");
            assert.equal(encoder.state, 'closed');
            assert.equal(seen.decodersClosed, 1);
        } finally {
            // Ends the wait of a conversion that has no limit on its pause.
            if (encoder) encoder.encodeQueueSize = 0;
        }
    });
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

// ---------------------------------------------------------------- a whole import

test('a whole import works in a browser without OffscreenCanvas', async () => {
    const clip = 'https://pictures.test/clip.avif';
    const world = simulate({
        characters: bobWith(clip), web: { [clip]: { bytes: avifBytes('clip'), type: 'image/avif' } },
    });
    const names = ['fetch', 'navigator', 'HTMLElement', 'toastr', 'SillyTavern', 'jQuery', 'MutationObserver'];
    const before = new Map(names.map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
    const consoleBefore = { ...console };
    try {
        const page = await world.openPage();
        installMediaTools({ offscreen: 'missing', canvasElement: true });
        await page.click();

        assert.equal(world.copiesOf(ELEMENT_STILL_BYTES), 1);
        assert.deepEqual(world.messagesOf('info'), ['2 added (1 poster only)']);
        assert.deepEqual(world.messagesOf('error'), []);
        assert.deepEqual(world.log.filter(({ kind }) => kind === 'error'), []);

        // Another gallery window gets a button of its own, which works.
        await page.openSecondWindow().click();
        assert.deepEqual(world.messagesOf('info'), ['2 added (1 poster only)', '2 skipped']);
    } finally {
        removeMediaTools();
        delete globalThis.document;
        Object.assign(console, consoleBefore);
        for (const [name, descriptor] of before) {
            if (descriptor) Object.defineProperty(globalThis, name, descriptor);
            else delete globalThis[name];
        }
    }
});
