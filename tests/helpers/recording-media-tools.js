/**
 * The media tool stand-ins of media-tools.js, with four things more: the constructed frames and the
 * constructed decoders are recorded, the codec probe can be answered by codec, and the encoder can
 * drop one of its outputs.
 */

import { installMediaTools } from './media-tools.js';

/**
 * @param {object} [options] Those of installMediaTools, except `videoTools: false`, which leaves no
 *        media tools to record, and:
 * @param {(config: {codec: string}) => Promise<{supported: boolean}>} [options.supports] Answers the
 *        codec probe.
 * @param {number} [options.dropsOutput] The index of the encoded frame for which the encoder gives no
 *        output.
 * @returns What the stand-ins recorded, with `frames` and `decoders` as more entries.
 */
export function installRecordingTools({ supports, dropsOutput, ...options } = {}) {
    const seen = installMediaTools(options);
    seen.frames = [];
    seen.decoders = 0;

    const { VideoFrame: Frame, VideoEncoder: Encoder, ImageDecoder: Decoder } = globalThis;

    globalThis.VideoFrame = class extends Frame {
        constructor(image, init) {
            super(image, init);
            this.closed = false;
            seen.frames.push(this);
        }

        close() {
            this.closed = true;
            super.close();
        }
    };
    globalThis.ImageDecoder = class extends Decoder {
        constructor(init) {
            super(init);
            seen.decoders++;
        }
    };
    globalThis.VideoEncoder = class extends Encoder {
        static isConfigSupported(config) {
            return supports ? supports(config) : super.isConfigSupported(config);
        }

        constructor({ output, error }) {
            let index = 0;
            super({ output: (chunk) => { if (index++ !== dropsOutput) output(chunk); }, error });
        }
    };
    return seen;
}
