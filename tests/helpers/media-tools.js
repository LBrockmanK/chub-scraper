/**
 * Stand-ins for the browser's media tools, which Node does not have: ImageDecoder, VideoEncoder,
 * VideoFrame, createImageBitmap and OffscreenCanvas.
 */

const NAMES = ['ImageDecoder', 'VideoEncoder', 'VideoFrame', 'createImageBitmap', 'OffscreenCanvas'];

/** The bytes that the stand-in canvas gives for every still picture. */
export const STILL_BYTES = new TextEncoder().encode('synthetic still picture from the canvas');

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
 */
export function installMediaTools({
    frames = 5, width = 64, height = 64, durationUs = 31000, isAnimated = () => true,
    videoTools = true, decodesAvif = true, encoderFails = false, stillFails = false,
} = {}) {
    removeMediaTools();

    globalThis.createImageBitmap = async () => {
        if (stillFails) throw new Error('The source image could not be decoded');
        return { width, height, close() {} };
    };
    globalThis.OffscreenCanvas = class {
        getContext() { return { drawImage() {} }; }
        async convertToBlob({ type }) { return new Blob([STILL_BYTES], { type }); }
    };
    if (!videoTools) return;

    globalThis.VideoFrame = class {
        constructor(_image, { timestamp, duration }) { Object.assign(this, { timestamp, duration }); }
        close() {}
    };
    globalThis.ImageDecoder = class {
        static async isTypeSupported() { return decodesAvif; }

        constructor({ data }) {
            const animated = isAnimated(new Uint8Array(data));
            this.tracks = { ready: Promise.resolve(), selectedTrack: { animated, frameCount: animated ? frames : 1 } };
        }

        async decode() {
            return { image: { displayWidth: width, displayHeight: height, duration: durationUs, close() {} } };
        }

        close() {}
    };
    globalThis.VideoEncoder = class {
        static async isConfigSupported() { return { supported: true }; }

        constructor({ output }) {
            this.output = output;
            this.state = 'unconfigured';
            this.encodeQueueSize = 0;
        }

        configure() { this.state = 'configured'; }

        encode(frame, { keyFrame }) {
            if (encoderFails) throw new Error('The encoder failed');
            this.output({
                byteLength: 8,
                timestamp: frame.timestamp,
                type: keyFrame ? 'key' : 'delta',
                copyTo: target => target.fill(1),
            });
        }

        async flush() {}
        close() { this.state = 'closed'; }
    };
}

/** Back to plain Node, which has none of these tools. */
export function removeMediaTools() {
    for (const name of NAMES) delete globalThis[name];
}
