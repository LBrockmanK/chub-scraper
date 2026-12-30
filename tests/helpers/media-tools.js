/**
 * Stand-ins for the browser's media tools, which Node does not have: ImageDecoder, VideoEncoder,
 * VideoFrame, createImageBitmap, OffscreenCanvas and the canvas element of a page.
 */

const NAMES = ['ImageDecoder', 'VideoEncoder', 'VideoFrame', 'createImageBitmap', 'OffscreenCanvas'];

/** The bytes that the stand-in OffscreenCanvas gives for every still picture. */
export const STILL_BYTES = new TextEncoder().encode('synthetic still picture from the canvas');

/** The bytes that the stand-in canvas element gives for every still picture. */
export const ELEMENT_STILL_BYTES = new TextEncoder().encode('synthetic still picture from a canvas element');

/** An answer for a waiting step that never comes. */
export const NEVER = () => new Promise(() => {});

/** The page that installMediaTools made for the canvas element, and the one that was there before. */
let ownPage = null;

/**
 * @param {object} [options]
 * @param {number} [options.frames] Frames of an animated picture.
 * @param {number} [options.width]
 * @param {number} [options.height]
 * @param {number} [options.durationUs] Duration of each frame in microseconds.
 * @param {(bytes: Uint8Array) => boolean} [options.isAnimated]
 * @param {boolean} [options.videoTools] False for a browser without ImageDecoder and VideoEncoder.
 * @param {boolean} [options.decodesAvif] False for an ImageDecoder that refuses AVIF.
 * @param {boolean} [options.encoderFails] True for an encoder that throws at the first frame.
 * @param {boolean} [options.stillFails] True for a createImageBitmap that rejects.
 * @param {'whole'|'missing'|'no-2d-context'|'no-convertToBlob'} [options.offscreen] What the browser has
 *        of OffscreenCanvas.
 * @param {boolean} [options.canvasElement] True for a page that can make a canvas element. A page that
 *        is there already keeps everything else that it does.
 * @param {object} [options.answers] Replaces the answer of a waiting step: support, tracks, decode, probe,
 *        flush, bitmap, convertToBlob or toBlob. Each gets a function that gives the usual answer, and
 *        decode gets the frame index as well.
 * @param {(encoder: object, count: number) => void} [options.onEncode] Runs after each encoded frame. It
 *        may set encoder.encodeQueueSize or call encoder.fail(error).
 * @returns What the stand-ins recorded.
 */
export function installMediaTools({
    frames = 5, width = 64, height = 64, durationUs = 31000, isAnimated = () => true,
    videoTools = true, decodesAvif = true, encoderFails = false, stillFails = false,
    offscreen = 'whole', canvasElement = false, answers = {}, onEncode = () => {},
} = {}) {
    removeMediaTools();
    const seen = {
        decodes: 0, imagesClosed: 0, decodersClosed: 0, encoders: [], configs: [], encoded: 0,
        encodedAboveQueue: 0, bitmapsClosed: 0, offscreenBlobs: 0, canvases: [],
    };
    const answerOf = (step, usual, ...args) => (answers[step] ?? (answer => answer()))(usual, ...args);

    globalThis.createImageBitmap = () => answerOf('bitmap', async () => {
        if (stillFails) throw new Error('The source image could not be decoded');
        return { width, height, close() { seen.bitmapsClosed++; } };
    });

    if (offscreen !== 'missing') {
        globalThis.OffscreenCanvas = class {
            getContext() { return offscreen === 'no-2d-context' ? null : { drawImage() {} }; }
        };
        if (offscreen !== 'no-convertToBlob') {
            globalThis.OffscreenCanvas.prototype.convertToBlob = ({ type }) => {
                seen.offscreenBlobs++;
                return answerOf('convertToBlob', async () => new Blob([STILL_BYTES], { type }));
            };
        }
    }

    if (canvasElement) {
        const before = globalThis.document;
        // What the page does not do itself, it takes from the page that was there.
        const page = Object.create(before ?? Object.prototype);
        page.createElement = (tag) => {
            if (tag !== 'canvas') {
                if (before) return before.createElement(tag);
                throw new Error(`no stand-in for the element ${tag}`);
            }
            const element = {
                width: 300,
                height: 150,
                drawn: null,
                getContext: () => ({ drawImage(bitmap) { element.drawn = bitmap; } }),
                toBlob(callback, type) {
                    answerOf('toBlob', () => callback(new Blob([ELEMENT_STILL_BYTES], { type })));
                },
            };
            seen.canvases.push(element);
            return element;
        };
        globalThis.document = page;
        ownPage = { page, before };
    }

    if (!videoTools) return seen;

    globalThis.VideoFrame = class {
        constructor(_image, { timestamp, duration }) { Object.assign(this, { timestamp, duration }); }
        close() {}
    };
    globalThis.ImageDecoder = class {
        static isTypeSupported() { return answerOf('support', async () => decodesAvif); }

        constructor({ data }) {
            const animated = isAnimated(new Uint8Array(data));
            this.tracks = {
                ready: answerOf('tracks', async () => {}),
                selectedTrack: { animated, frameCount: animated ? frames : 1 },
            };
        }

        decode({ frameIndex }) {
            seen.decodes++;
            return answerOf('decode', async () => ({
                image: {
                    displayWidth: width,
                    displayHeight: height,
                    duration: durationUs,
                    close() { seen.imagesClosed++; },
                },
            }), frameIndex);
        }

        close() { seen.decodersClosed++; }
    };
    globalThis.VideoEncoder = class {
        static isConfigSupported() { return answerOf('probe', async () => ({ supported: true })); }

        constructor({ output, error }) {
            Object.assign(this, { output, error, state: 'unconfigured', encodeQueueSize: 0 });
            seen.encoders.push(this);
        }

        configure(config) {
            seen.configs.push(config);
            this.state = 'configured';
        }

        encode(frame, { keyFrame }) {
            if (encoderFails) throw new Error('The encoder failed');
            seen.encoded++;
            if (this.encodeQueueSize > 16) seen.encodedAboveQueue++;
            this.output({
                byteLength: 8,
                timestamp: frame.timestamp,
                type: keyFrame ? 'key' : 'delta',
                copyTo: target => target.fill(1),
            });
            onEncode(this, seen.encoded);
        }

        /** What a real encoder does when it breaks: it closes and reports the error. */
        fail(err) {
            this.state = 'closed';
            this.error(err);
        }

        flush() { return answerOf('flush', async () => {}); }
        close() { this.state = 'closed'; }
    };
    return seen;
}

/** Back to plain Node, which has none of these tools. */
export function removeMediaTools() {
    for (const name of NAMES) delete globalThis[name];
    // A page that someone else has installed since stays.
    if (ownPage && globalThis.document === ownPage.page) {
        if (ownPage.before === undefined) delete globalThis.document;
        else globalThis.document = ownPage.before;
    }
    ownPage = null;
}
