const ANALYTICS_DOMAINS = ['google-analytics.com', 'googletagmanager.com'];

function isOnDomain(host, domain) {
    return host === domain || host.endsWith(`.${domain}`);
}

/**
 * Whether an address belongs to Chub's own pages or to an analytics service, and
 * not to a card. The host decides, so that a picture on another host is never
 * taken for one of them. A relative address was written for Chub's pages, so it
 * is judged as an address on chub.ai.
 */
export function isSiteChrome(url) {
    let parsed;
    try {
        parsed = new URL(url, 'https://chub.ai/');
    } catch {
        return false;
    }
    const { hostname, pathname } = parsed;
    if (ANALYTICS_DOMAINS.some(domain => isOnDomain(hostname, domain))) return true;
    return isOnDomain(hostname, 'chub.ai')
        && (pathname.startsWith('/logo') || pathname.startsWith('/favicon') || pathname.includes('/static/'));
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

/**
 * The number of entries in a Chub gallery response, with those that have no
 * picture address, or null when the response holds no list at all.
 * @param {object} response Parsed gallery response.
 * @returns {number|null}
 */
export function galleryEntryCount(response) {
    if (Array.isArray(response?.nodes)) return response.nodes.length;
    if (Array.isArray(response?.data?.nodes)) return response.data.nodes.length;
    return null;
}

/** Bounds for the reading of Chub's gallery list, so that a list without an end cannot hold an import. */
export const GALLERY_LIMITS = {
    maxPages: 100,          // for each host
};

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

/**
 * The format of a download, or '.bin' for content of unknown type.
 *
 * An error page can stand at a picture's address. When an answer declares a type
 * that is no picture type, the address therefore says nothing about the content,
 * and only the leading bytes decide. An address that ends in .svg is the one
 * exception: an SVG has no leading bytes to read and is often served as plain
 * text, so it keeps its address unless the answer calls itself HTML or JSON.
 */
export function contentExtension(url, contentType, buffer) {
    const declared = (contentType || '').split(';')[0].trim().toLowerCase();
    const keptByAddress = guessExtension(url, '') === '.svg'
        && declared !== 'text/html' && declared !== 'application/json';
    if (declared && !declared.startsWith('image/') && !keptByAddress) {
        return guessExtension('', '', buffer);
    }
    return guessExtension(url, contentType, buffer);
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

/**
 * The first free name for a file. Two names that differ only in letter case are
 * one file on Windows, so such a name counts as taken.
 *
 * @param {string} filename The name to use when it is free.
 * @param {Set<string>} existingNames Names that are taken.
 * @param {string} contentHash Hash of the source bytes.
 * @param {string} [ending] The end of a converted file's stem: its marker, with the
 *     poster ending where there is one. The number goes before it, because the
 *     dedup tests read the marker at the end of the stem.
 */
export function resolveCollision(filename, existingNames, contentHash, ending = '') {
    const taken = new Set([...existingNames].map(name => name.toLowerCase()));
    const isFree = name => !taken.has(name.toLowerCase());
    if (isFree(filename)) return filename;

    const dotIdx = filename.lastIndexOf('.');
    const stem = filename.substring(0, dotIdx);
    const ext = filename.substring(dotIdx);
    let base = stem.substring(0, stem.length - ending.length);
    if (!ending) {
        base = `${stem}_${contentHash.substring(0, 8)}`;
        if (isFree(`${base}${ext}`)) return `${base}${ext}`;
    }
    for (let number = 2; ; number++) {
        const name = `${base}_${number}${ending}${ext}`;
        if (isFree(name)) return name;
    }
}

const MAX_NAME_BYTES = 255;

/**
 * A gallery folder's name as SillyTavern stores it. Its listing and its upload
 * pass the name through the package sanitize-filename; its file route does not,
 * so a read address needs the stored name.
 *
 * This copies sanitize-filename 1.6.3, which SillyTavern 1.19.1 uses: the five
 * replacements in their order, then a cut at 255 bytes of UTF-8 that splits no
 * character.
 */
export function galleryFolderOnDisk(name) {
    const sanitized = name
        .replace(/[/?<>\\:*|"]/g, '')
        .replace(/[\x00-\x1f\x80-\x9f]/g, '')
        .replace(/^\.+$/, '')
        .replace(/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i, '')
        .replace(/[. ]+$/, '');

    const encoder = new TextEncoder();
    let bytes = 0;
    let kept = '';
    for (const character of sanitized) {
        bytes += encoder.encode(character).length;
        if (bytes > MAX_NAME_BYTES) break;
        kept += character;
    }
    return kept;
}

/**
 * SillyTavern 1.19.1 decodes the address of a file twice. A part without '%'
 * reads the same after one decoding and after two, so only a part that holds
 * one is encoded a second time.
 */
function encodeAddressPart(part) {
    const encoded = encodeURIComponent(part);
    return part.includes('%') ? encodeURIComponent(encoded) : encoded;
}

/** The address at which SillyTavern serves a file of a gallery folder. */
export function galleryFileAddress(folder, file) {
    return `user/images/${encodeAddressPart(galleryFolderOnDisk(folder))}/${encodeAddressPart(file)}`;
}

/**
 * Extensions SillyTavern's MEDIA_EXTENSIONS allowlist accepts (src/constants.js),
 * copied from SillyTavern 1.19.1.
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
    '.mp3', '.wav', '.ogg', '.flac', '.aac', '.m4a', '.aiff',
]);

/**
 * Video extensions. A file of the gallery folder that has one of them in its name
 * is not read and hashed.
 *
 * The extension gives no download a video file name, whatever bytes the address
 * serves. The only files with a video name that the extension writes are its own
 * conversions, and a later run finds those by the marker in their name, never by
 * their content. No file with a video name in the folder is hashed, so a download
 * that has the same bytes as such a file, whatever that file's origin, is not
 * recognised as a duplicate by its hash. The extension accepts that case, so that
 * an import does not fetch and hash every video in the folder.
 *
 * Scoped to what `/api/images/list` can actually return, NOT to ST_MEDIA_EXTENSIONS.
 * Those are different vocabularies: the upload endpoint gates on MEDIA_EXTENSIONS,
 * while the listing gates on mime category, and mime-db knows more video extensions
 * than ST's upload allowlist does. The extra entries below are absent from
 * MEDIA_EXTENSIONS but do resolve to video/* in a listing.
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

/** Whether the stem of any of these filenames has this ending, in any letter case. */
function someStemEndsWith(filenames, ending) {
    const wanted = ending.toLowerCase();
    for (const name of filenames) {
        const dot = name.lastIndexOf('.');
        const stem = dot === -1 ? name : name.slice(0, dot);
        if (stem.toLowerCase().endsWith(wanted)) return true;
    }
    return false;
}

/**
 * Cross-run dedup for converted images.
 *
 * A converted file's bytes never hash to its source's hash, so the source hash
 * rides along in the filename instead. The marker must end the stem (the part of
 * the filename before the final extension) — anything before an earlier dot in a
 * user-added file like `clip_a1b2c3d4.old.mp4` does not count as a match. Letter
 * case does not matter, as in resolveCollision.
 */
export function filenamesContainMarker(filenames, marker) {
    return someStemEndsWith(filenames, `_${marker}`);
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
 * rather than accumulating a new one on every import. Letter case does not matter.
 */
export function filenamesContainPoster(filenames, marker) {
    return someStemEndsWith(filenames, `_${marker}${POSTER_SUFFIX}`);
}
