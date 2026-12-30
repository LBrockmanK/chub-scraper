const SITE_CHROME_PATTERNS = [
    'chub.ai/logo',
    'chub.ai/favicon',
    '/static/',
    'google-analytics',
    'googletagmanager',
];

export function isSiteChrome(url) {
    return SITE_CHROME_PATTERNS.some(pat => url.includes(pat));
}

export function extractImagesFromHtml(html, fieldName) {
    const results = [];
    const seen = new Set();

    function add(url, source) {
        if (!url || seen.has(url) || isSiteChrome(url)) return;
        seen.add(url);
        results.push({ url, source });
    }

    for (const m of html.matchAll(/<img[^>]+src=["']([^"']+)["']/gi)) {
        add(m[1], fieldName);
    }
    for (const m of html.matchAll(/url\(["']?(https?:\/\/[^"')\s]+)["']?\)/gi)) {
        add(m[1], fieldName);
    }
    for (const m of html.matchAll(/!\[[^\]]*\]\((https?:\/\/[^)\s]+)\)/g)) {
        add(m[1], fieldName);
    }
    for (const m of html.matchAll(/https?:\/\/[^\s"'<>]+\.(?:png|jpg|jpeg|gif|webp|bmp|svg|avif)(?=[?#\s"'<>)]|$)/gi)) {
        add(m[0], fieldName);
    }

    return results;
}

const CHUB_AVATAR_BASE = 'https://avatars.charhub.io/avatars';

/**
 * Builds the node shape extractRawImageUrls reads from the card SillyTavern keeps locally.
 * Chub's API refuses character requests from scripts, so the card text comes from the
 * local copy. The card image comes from Chub's image server, which still serves scripts;
 * it is the same file the API's max_res_url named, so earlier downloads still dedup.
 * The local card has no gallery list, so gallery images are not covered here.
 * @param {object} cardData The character's `data` object (character card v2/v3).
 * @returns {object|null} A node for extractRawImageUrls, or null without a Chub origin.
 */
export function nodeFromLocalCard(cardData) {
    const chub = cardData?.extensions?.chub;
    const fullPath = chub?.full_path;
    if (!fullPath) return null;
    return {
        max_res_url: `${CHUB_AVATAR_BASE}/${fullPath}/chara_card_v2.png`,
        // The creator notes. SillyTavern's Chub import fills creator_notes from
        // definition.description; they are scanned under the 'description' source
        // so filenames match earlier runs.
        description: cardData.creator_notes || '',
        extensions: { chub },
        definition: {
            first_mes: cardData.first_mes || '',
            alternate_greetings: cardData.alternate_greetings || [],
            character_book: cardData.character_book,
        },
    };
}

/**
 * Reads image URLs from a Chub gallery response. Chub has returned both a
 * top-level `nodes` list and a `data.nodes` list from its gallery endpoints.
 * Keep the response parsing independent from the request so it can be tested
 * without talking to Chub.
 * @param {object} response Parsed gallery response.
 * @returns {string[]} Gallery image URLs.
 */
export function galleryImageUrlsFromResponse(response) {
    const nodes = Array.isArray(response?.nodes)
        ? response.nodes
        : Array.isArray(response?.data?.nodes) ? response.data.nodes : [];

    return nodes
        .map(node => node?.primary_image_path)
        .filter(url => typeof url === 'string' && url.length > 0);
}

export function extractRawImageUrls(node, galleryImageUrls = []) {
    const images = [];
    const seen = new Set();

    function add(url, source) {
        if (!url || seen.has(url) || isSiteChrome(url)) return;
        seen.add(url);
        images.push({ url, source });
    }

    if (node.max_res_url) {
        add(node.max_res_url, 'card');
    } else {
        add(node.avatar_url, 'avatar');
    }

    const chubExt = node.extensions?.chub;
    if (chubExt?.background_image) {
        add(chubExt.background_image, 'background');
    }

    for (const url of galleryImageUrls) {
        add(url, 'gallery');
    }

    const description = node.description || '';
    if (description) {
        for (const img of extractImagesFromHtml(description, 'description')) {
            add(img.url, img.source);
        }
    }

    const definition = node.definition || {};
    const firstMsg = definition.first_message || definition.first_mes || '';
    if (firstMsg) {
        for (const img of extractImagesFromHtml(firstMsg, 'first_message')) {
            add(img.url, img.source);
        }
    }

    const greetings = definition.alternate_greetings || [];
    for (let i = 0; i < greetings.length; i++) {
        if (!greetings[i]) continue;
        for (const img of extractImagesFromHtml(greetings[i], `greeting_${i + 1}`)) {
            add(img.url, img.source);
        }
    }

    const lorebook = definition.character_book || definition.embedded_lorebook;
    const entries = lorebook?.entries || [];
    for (let i = 0; i < entries.length; i++) {
        const content = entries[i]?.content;
        if (!content) continue;
        for (const img of extractImagesFromHtml(content, `world_info_${i + 1}`)) {
            add(img.url, img.source);
        }
    }

    const defChubExt = definition.extensions?.chub;
    if (defChubExt?.background_image) {
        add(defChubExt.background_image, 'background');
    }

    return images;
}

const MIME_TO_EXT = {
    'image/webp': '.webp',
    'image/png': '.png',
    'image/jpeg': '.jpg',
    'image/gif': '.gif',
    'image/bmp': '.bmp',
    'image/svg+xml': '.svg',
    'image/avif': '.avif',
};

const IMAGE_EXTENSIONS = new Set(Object.values(MIME_TO_EXT));

const EXT_ALIASES = { '.jpeg': '.jpg' };

/**
 * True when the bytes start with an ISO-BMFF `ftyp` box that lists an AVIF brand,
 * as its major brand or among its compatible brands. Nothing outside the box is read.
 */
function isAvifFtyp(bytes) {
    const text = (at) => String.fromCharCode(...bytes.subarray(at, at + 4));
    if (bytes.length < 12 || text(4) !== 'ftyp') return false;

    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let size = view.getUint32(0);
    let header = 8;
    if (size === 1) {
        // The size stands in the next eight bytes as a 64-bit number.
        if (bytes.length < 16) return false;
        size = Number(view.getBigUint64(8));
        header = 16;
    } else if (size === 0) {
        size = bytes.length; // the box runs to the end of the file
    }
    const end = Math.min(size, bytes.length);

    // Major brand, then four bytes of minor version (not a brand), then compatible brands.
    for (let at = header; at + 4 <= end; at += at === header ? 8 : 4) {
        const brand = text(at);
        if (brand === 'avif' || brand === 'avis') return true;
    }
    return false;
}

function extFromMagicBytes(buffer) {
    if (!buffer || buffer.byteLength < 12) return null;
    const bytes = new Uint8Array(buffer);
    // First, because the box's size field can start with another format's signature.
    if (isAvifFtyp(bytes)) return '.avif';
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47) return '.png';
    if (bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF) return '.jpg';
    if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return '.gif';
    if (bytes[0] === 0x42 && bytes[1] === 0x4D) return '.bmp';
    if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
        bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return '.webp';
    return null;
}

export function guessExtension(url, contentType, buffer) {
    if (contentType) {
        const mime = contentType.split(';')[0].trim().toLowerCase();
        if (MIME_TO_EXT[mime]) return MIME_TO_EXT[mime];
    }
    if (url) {
        try {
            const pathname = new URL(url).pathname;
            const raw = pathname.substring(pathname.lastIndexOf('.')).toLowerCase();
            const ext = EXT_ALIASES[raw] || raw;
            if (IMAGE_EXTENSIONS.has(ext)) return ext;
        } catch { /* invalid URL */ }
    }
    return extFromMagicBytes(buffer) || '.bin';
}

const SINGULAR_SOURCES = new Set(['avatar', 'card', 'background']);

export function generateFilename(source, sourceCounters, ext) {
    if (SINGULAR_SOURCES.has(source)) {
        return `${source}${ext}`;
    }
    const count = (sourceCounters.get(source) || 0) + 1;
    sourceCounters.set(source, count);
    return `${source}_${String(count).padStart(2, '0')}${ext}`;
}

export function resolveCollision(filename, existingNames, contentHash) {
    if (!existingNames.has(filename)) return filename;
    const dotIdx = filename.lastIndexOf('.');
    const base = filename.substring(0, dotIdx);
    const ext = filename.substring(dotIdx);
    return `${base}_${contentHash.substring(0, 8)}${ext}`;
}

/**
 * Extensions SillyTavern's MEDIA_EXTENSIONS allowlist accepts (src/constants.js).
 *
 * Only /api/images/upload gates on this list — it validates the `format` field
 * against it, so anything absent is rejected outright. Notably absent: avif, svg.
 *
 * /api/images/list does NOT use this list. It filters by mime category via a
 * `type` bitflag (see MEDIA_TYPE_IMAGE_AND_VIDEO in index.js), which is why a
 * listing must opt into video to see converted .webm files at all. Conflating
 * the two gates is how converted clips once became invisible to dedup.
 */
export const ST_MEDIA_EXTENSIONS = new Set([
    '.bmp', '.png', '.jpg', '.jpeg', '.jfif', '.gif', '.webp',
    '.mp4', '.avi', '.mov', '.wmv', '.flv', '.webm', '.3gp', '.mkv', '.mpg',
]);

/**
 * Video extensions worth skipping when hashing an existing gallery folder.
 *
 * This extension never downloads video — the URL regex and MIME map cover still
 * formats only — so a video file's content hash can never match anything fetched
 * from Chub. Hashing one is a wasted download plus digest, potentially of a very
 * large file.
 *
 * Scoped to what `/api/images/list` can actually return, NOT to ST_MEDIA_EXTENSIONS.
 * Those are different vocabularies: the upload endpoint gates on MEDIA_EXTENSIONS,
 * while the listing gates on mime category, and mime-db knows more video extensions
 * than ST's upload allowlist does. Conflating the two gates is what made converted
 * clips invisible to dedup once already — hence the extra entries below, which are
 * absent from MEDIA_EXTENSIONS but do resolve to video/* in a listing.
 *
 * A miss here costs wasted work, never a wrong dedup decision, so erring long is safe.
 */
export const VIDEO_EXTENSIONS = new Set([
    // present in ST's MEDIA_EXTENSIONS
    '.mp4', '.avi', '.mov', '.wmv', '.flv', '.webm', '.3gp', '.mkv', '.mpg',
    // absent there, but still video/* by mime lookup
    '.mpeg', '.m4v', '.ts', '.ogv', '.qt', '.3g2', '.asf', '.f4v', '.mks', '.mk3d',
    '.m1v', '.m2v',
]);

/** True for formats we both need to convert and know how to convert. */
export function needsConversion(ext) {
    return ext === '.avif';
}

/** Insert a content-hash marker before the extension. */
export function appendHashMarker(filename, marker) {
    const dotIdx = filename.lastIndexOf('.');
    const base = filename.substring(0, dotIdx);
    const ext = filename.substring(dotIdx);
    return `${base}_${marker}${ext}`;
}

/**
 * Cross-run dedup for converted images.
 *
 * A converted file's bytes never hash to its source's hash, so the source hash
 * rides along in the filename instead. The marker must end the stem (the part of
 * the filename before the final extension) — anything before an earlier dot in a
 * user-added file like `clip_a1b2c3d4.old.mp4` does not count as a match.
 */
export function filenamesContainMarker(filenames, marker) {
    const suffix = `_${marker}`;
    for (const name of filenames) {
        const dot = name.lastIndexOf('.');
        const stem = dot === -1 ? name : name.slice(0, dot);
        if (stem.endsWith(suffix)) return true;
    }
    return false;
}

/**
 * Appended to a *degraded* still's marker, e.g. `gallery_01_a1b2c3d4_poster.png`.
 *
 * The whole point is that this shifts the marker off the end of the stem, so
 * `filenamesContainMarker` does NOT match it. A poster therefore never satisfies
 * cross-run dedup, and a later run in a capable browser still converts the clip
 * properly instead of skipping it forever.
 */
export const POSTER_SUFFIX = '_poster';

/**
 * Whether a degraded poster already exists for this source.
 *
 * Checked so a browser that can never convert writes at most ONE poster per clip
 * rather than accumulating a new one on every import.
 */
export function filenamesContainPoster(filenames, marker) {
    const suffix = `_${marker}${POSTER_SUFFIX}`;
    for (const name of filenames) {
        const dot = name.lastIndexOf('.');
        const stem = dot === -1 ? name : name.slice(0, dot);
        if (stem.endsWith(suffix)) return true;
    }
    return false;
}
