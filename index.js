import {
    extractRawImageUrls,
    nodeFromLocalCard,
    galleryImageUrlsFromResponse,
    galleryEntryCount,
    GALLERY_LIMITS,
    galleryFolderOnDisk,
    galleryFileAddress,
    contentExtension,
    generateFilename,
    resolveCollision,
    needsConversion,
    appendHashMarker,
    filenamesContainMarker,
    filenamesContainPoster,
    POSTER_SUFFIX,
    VIDEO_EXTENSIONS,
} from './lib.js';
import { convertAvif } from './avif.js';

const CHUB_GALLERY_APIS = [
    'https://gateway.chub.ai/api/gallery/project',
    'https://api.chub.ai/api/gallery/project',
];
const CHUB_GALLERY_PAGE_SIZE = 24;

// SillyTavern's MEDIA_REQUEST_TYPE bitflags: IMAGE 0b001 | VIDEO 0b010.
// Converted clips are .webm, so the listing must include video or dedup can never see them.
const MEDIA_TYPE_IMAGE_AND_VIDEO = 3;

// HTTP status of an answer that holds only a part of what was asked for. The
// import never asks for a part, so such an answer is a failed one.
const PARTIAL_CONTENT = 206;

function stContext() {
    return SillyTavern.getContext();
}

class CorsProxyDisabledError extends Error {
    constructor() {
        super('CORS proxy is disabled. Set enableCorsProxy: true in config.yaml and restart SillyTavern.');
        this.name = 'CorsProxyDisabledError';
    }
}

/**
 * The gallery folder could not be listed. Without the listing an import can
 * neither find duplicates nor avoid a name that is taken, so it stops.
 */
class GalleryListingError extends Error {
    constructor(cause) {
        super(`The gallery folder could not be listed (${cause}), so the import stopped.`);
        this.name = 'GalleryListingError';
    }
}

function counted(count, one, many) {
    return `${count} ${count === 1 ? one : many}`;
}

async function corsFetch(url, directHeaders = {}) {
    // A real browser request can pass Chub's Cloudflare checks where the
    // server-side CORS proxy is rejected as automated traffic. Only fall back
    // to the proxy when the browser cannot read the response (usually CORS).
    try {
        const directResponse = await fetch(url, { headers: directHeaders });
        if (!directResponse.ok) {
            throw new Error(`Fetch failed (${directResponse.status}): ${url}`);
        }
        return directResponse;
    } catch (directError) {
        // An HTTP response was readable, so this was not a CORS failure and a
        // proxy retry would only hide the real status.
        if (directError.message?.startsWith('Fetch failed (')) throw directError;
    }

    const response = await fetch(`/proxy/${encodeURIComponent(url)}`, {
        headers: { ...stContext().getRequestHeaders(), ...directHeaders },
    });
    if (response.status === 404) {
        const text = await response.text();
        if (text.includes('CORS proxy is disabled')) {
            throw new CorsProxyDisabledError();
        }
    }
    if (!response.ok) {
        throw new Error(`Fetch failed (${response.status}): ${url}`);
    }
    return response;
}

/**
 * Reads the list of a project's gallery pictures from Chub's hosts.
 *
 * Only a page with fewer entries than a full one confirms the end of the list.
 * After any other end the next host is read as well. Every address that a page
 * gave is kept, because it is a picture of the card whatever happened later.
 *
 * @returns {Promise<{urls: string[], entriesWithoutAddress: number, incomplete: string|null}>}
 *     `incomplete` says why the list may lack pictures, or is null.
 */
async function fetchGalleryFromChub(projectId, onProgress) {
    const { maxPages } = GALLERY_LIMITS;
    const urls = new Set();
    let entriesWithoutAddress = 0;
    let incomplete = null;

    for (const apiBase of CHUB_GALLERY_APIS) {
        const hostUrls = new Set();
        let hostWithoutAddress = 0;
        let openEnd = null;

        try {
            for (let page = 1; ; page++) {
                onProgress(`Fetching Chub gallery (page ${page})...`);
                const query = new URLSearchParams({
                    nsfw: 'true',
                    page: String(page),
                    limit: String(CHUB_GALLERY_PAGE_SIZE),
                });
                const url = `${apiBase}/${encodeURIComponent(projectId)}?${query}`;
                const resp = await corsFetch(url, { Accept: 'application/json' });
                if (resp.status === PARTIAL_CONTENT) throw new Error(`Only a part of page ${page} was sent`);
                const data = await resp.json();
                const entryCount = galleryEntryCount(data);
                if (entryCount === null) throw new Error(`The answer for page ${page} holds no list`);

                const pageUrls = galleryImageUrlsFromResponse(data);
                hostWithoutAddress += entryCount - pageUrls.length;
                const readBefore = hostUrls.size;
                for (const imageUrl of pageUrls) {
                    hostUrls.add(imageUrl);
                    urls.add(imageUrl);
                }

                if (entryCount < CHUB_GALLERY_PAGE_SIZE) break;
                if (hostUrls.size === readBefore) {
                    openEnd = `page ${page} gave no new address`;
                    break;
                }
                if (page >= maxPages) {
                    openEnd = `the reading stops after ${maxPages} pages`;
                    break;
                }
            }
        } catch (err) {
            if (err instanceof CorsProxyDisabledError) throw err;
            console.warn(`[Chub Gallery] Could not read the whole gallery list of project ${projectId}:`, err);
            openEnd = err.message || String(err);
        }

        entriesWithoutAddress = Math.max(entriesWithoutAddress, hostWithoutAddress);
        if (openEnd === null) {
            incomplete = urls.size > hostUrls.size ? 'Chub\'s two servers gave different lists' : null;
            break;
        }
        incomplete = openEnd;
    }

    return { urls: [...urls], entriesWithoutAddress, incomplete };
}

async function hashContent(arrayBuffer) {
    const hashBuffer = await crypto.subtle.digest('SHA-256', arrayBuffer);
    return Array.from(new Uint8Array(hashBuffer))
        .map(b => b.toString(16).padStart(2, '0'))
        .join('');
}

/** The names of the files in the gallery folder. An empty folder is an empty list; anything else throws. */
async function listGalleryFolder(galleryFolder) {
    try {
        const resp = await fetch('/api/images/list', {
            method: 'POST',
            headers: stContext().getRequestHeaders(),
            body: JSON.stringify({ folder: galleryFolder, type: MEDIA_TYPE_IMAGE_AND_VIDEO }),
        });
        if (!resp.ok || resp.status === PARTIAL_CONTENT) throw new Error(`status ${resp.status}`);
        const names = await resp.json();
        // An entry that is no name would hide a file whose name is taken.
        if (!Array.isArray(names) || !names.every(name => typeof name === 'string' && name !== '')) {
            throw new Error('the answer is not a list of names');
        }
        return names;
    } catch (err) {
        throw new GalleryListingError(err.message || String(err));
    }
}

/** What an import knows about the gallery folder while it runs. */
function newFolderRecord() {
    return {
        /** Name of each file to its content hash, or to null where the hash is not known. */
        fileHashes: new Map(),
        /** Names of files that could not be read. */
        unreadable: new Set(),
        /** Hash of the original bytes of each picture that this import saved, to its file name. */
        batchHashes: new Map(),
        /** Names of uploads that failed. SillyTavern may have left a part of a file under such a name. */
        failedUploads: new Set(),
        /** The same names in lower case, for the test whether a file has one of them. */
        failedUploadKeys: new Set(),
    };
}

/**
 * Lists the gallery folder and brings the record of it up to date: a name that is
 * gone is dropped with its hash, and a file that the import has not seen before is
 * read and hashed.
 */
async function getExistingGalleryHashes(galleryFolder, record) {
    const { fileHashes, unreadable, batchHashes, failedUploadKeys } = record;
    const listed = new Set(await listGalleryFolder(galleryFolder));

    for (const file of [...fileHashes.keys()]) {
        if (listed.has(file)) continue;
        fileHashes.delete(file);
        unreadable.delete(file);
    }
    for (const [hash, file] of [...batchHashes]) {
        if (!listed.has(file)) batchHashes.delete(hash);
    }

    for (const file of listed) {
        if (fileHashes.has(file)) continue;
        fileHashes.set(file, null);
        // What a failed upload left is no finished picture, so its hash says nothing.
        if (failedUploadKeys.has(file.toLowerCase())) continue;
        // Content-hash dedup only ever compares against files downloaded from Chub, and this
        // extension never downloads video (URL regex and MIME map only cover still formats), so
        // a video file's hash can never match anything. Skip the fetch-and-hash for it entirely —
        // its filename (added above) is all the marker-based dedup path needs.
        const dot = file.lastIndexOf('.');
        const ext = dot === -1 ? '' : file.slice(dot).toLowerCase();
        if (VIDEO_EXTENSIONS.has(ext)) continue;
        try {
            const imgResp = await fetch(galleryFileAddress(galleryFolder, file));
            if (!imgResp.ok || imgResp.status === PARTIAL_CONTENT) throw new Error(`status ${imgResp.status}`);
            const buffer = await imgResp.arrayBuffer();
            fileHashes.set(file, await hashContent(buffer));
        } catch (err) {
            // Its name stays known, so it is never written over.
            console.warn(`[Chub Gallery] Could not read the existing file ${file}, so duplicates of it cannot be found:`, err);
            unreadable.add(file);
        }
    }
}

async function downloadImage(url) {
    const resp = await corsFetch(url);
    if (resp.status === PARTIAL_CONTENT) throw new Error(`Only a part of the picture was sent: ${url}`);
    const contentType = resp.headers.get('content-type') || '';
    const buffer = await resp.arrayBuffer();
    // Refused before it is hashed, so that an empty file in the folder is never taken for a copy of it.
    if (buffer.byteLength === 0) throw new Error(`The answer is empty: ${url}`);
    return { buffer, contentType };
}

async function uploadToGallery(base64Data, format, galleryFolder, filename) {
    const resp = await fetch('/api/images/upload', {
        method: 'POST',
        headers: stContext().getRequestHeaders(),
        body: JSON.stringify({
            image: base64Data,
            format: format,
            ch_name: galleryFolder,
            filename: filename,
        }),
    });
    if (!resp.ok) {
        throw new Error(`Upload failed (${resp.status}): ${filename}`);
    }
    return resp;
}

function arrayBufferToBase64(buffer) {
    const bytes = new Uint8Array(buffer);
    let binary = '';
    for (let i = 0; i < bytes.length; i++) {
        binary += String.fromCharCode(bytes[i]);
    }
    return btoa(binary);
}

// Chub's character endpoint refuses some scripted requests, so card text comes
// from SillyTavern's local copy. The gallery remains available through Chub's
// dedicated API host and is keyed by the project id stored in that local card.
async function fetchAndImportImages(characterId, galleryFolder, onProgress) {
    onProgress('Reading the local card...');

    const context = stContext();
    // A lazily loaded character holds only a summary until it is unshallowed.
    await context.unshallowCharacter?.(characterId);
    const node = nodeFromLocalCard(context.characters?.[characterId]?.data);
    if (!node) {
        throw new Error('This character has no Chub origin in its card data.');
    }

    // Keep importing the card and embedded images when Chub's gallery list could
    // not be read whole; the result says what may be missing.
    const projectId = node.extensions?.chub?.id;
    const gallery = projectId
        ? await fetchGalleryFromChub(projectId, onProgress)
        : { urls: [], entriesWithoutAddress: 0, incomplete: null };

    const result = {
        added: 0, skipped: 0, failed: 0, converted: 0, stills: 0, posters: 0,
        posterReasons: new Set(),
        total: 0,
        galleryIncomplete: gallery.incomplete,
        entriesWithoutAddress: gallery.entriesWithoutAddress,
        unreadableFiles: 0,
        incompleteFiles: [],
    };
    const imageEntries = extractRawImageUrls(node, gallery.urls);
    result.total = imageEntries.length;
    if (imageEntries.length === 0) return result;

    const record = newFolderRecord();
    try {
        await importPictures(imageEntries, galleryFolder, record, result, onProgress);
    } catch (err) {
        if (err instanceof GalleryListingError) {
            err.message += ` ${counted(result.added, 'picture was', 'pictures were')} saved before that.`;
        }
        if (record.failedUploads.size > 0) {
            const names = [...record.failedUploads];
            for (const name of names) {
                console.warn(`[Chub Gallery] The upload of ${name} failed. The file was not checked and may be incomplete.`);
            }
            err.message += ' These files come from failed uploads, may be incomplete and were not checked: '
                + `${names.join(', ')}.`;
        }
        throw err;
    }
    return result;
}

/** Imports the pictures one after the other and counts what happened to them in `result`. */
async function importPictures(imageEntries, galleryFolder, record, result, onProgress) {
    onProgress(`Found ${imageEntries.length} image(s). Checking existing gallery...`);
    await getExistingGalleryHashes(galleryFolder, record);

    const { fileHashes, batchHashes, failedUploads, failedUploadKeys } = record;
    const finishedNames = () => new Set([...fileHashes.keys()].filter(name => !failedUploadKeys.has(name.toLowerCase())));
    const sourceCounters = new Map();

    for (let i = 0; i < imageEntries.length; i++) {
        const entry = imageEntries[i];
        onProgress(`Importing ${i + 1}/${imageEntries.length}...`);

        try {
            const { buffer, contentType } = await downloadImage(entry.url);
            const contentHash = await hashContent(buffer);
            const sourceExt = contentExtension(entry.url, contentType, buffer);
            if (sourceExt === '.bin') {
                throw new Error(`The answer is no known picture (declared as ${contentType || 'nothing'}): ${entry.url}`);
            }
            const marker = contentHash.substring(0, 8);
            const convert = needsConversion(sourceExt);

            // Converted files can never hash-match their source on disk, so they
            // dedup on the hash marker carried in the filename instead.
            const alreadyPresent = () => batchHashes.has(contentHash) || (convert
                ? filenamesContainMarker(finishedNames(), marker)
                : [...fileHashes.values()].includes(contentHash));

            if (alreadyPresent()) {
                result.skipped++;
                continue;
            }

            let uploadBuffer = buffer;
            let uploadExt = sourceExt;
            // Hash of the bytes that the saved file will hold. A video's is never
            // compared, as in getExistingGalleryHashes.
            let uploadHash = contentHash;
            let convertedKind = null;
            let isPoster = false;
            let posterReason = null;
            if (convert) {
                const conversion = await convertAvif(buffer, (frame, total) => {
                    onProgress(`Converting ${i + 1}/${imageEntries.length} (frame ${frame}/${total})...`);
                });
                uploadBuffer = conversion.buffer;
                uploadExt = conversion.ext;
                convertedKind = conversion.kind;
                uploadHash = convertedKind === 'video' ? null : await hashContent(uploadBuffer);
                // A retryable still is a degradation, not an answer. It gets a poster
                // marker so it never satisfies dedup, letting a later run in a capable
                // browser convert the clip properly.
                isPoster = conversion.retryable === true;
                posterReason = conversion.reason;
            }
            // Only for a poster that is in the folder, whether saved now or earlier.
            const logPoster = () => console.warn(`[Chub Gallery] Only a still picture for now (${posterReason}), a later import can improve it: ${entry.url}`);

            // SillyTavern's upload writes over a file of the same name, so the
            // folder is listed again directly before the upload. The dedup test and
            // the name then rest on what is there now.
            await getExistingGalleryHashes(galleryFolder, record);
            if (alreadyPresent()) {
                result.skipped++;
                continue;
            }
            // At most one poster per source clip — otherwise a browser that can
            // never convert would add a fresh one on every import.
            if (isPoster && filenamesContainPoster(finishedNames(), marker)) {
                logPoster();
                result.skipped++;
                continue;
            }

            let filename = generateFilename(entry.source, sourceCounters, uploadExt);
            let ending = '';
            if (convert) {
                const fullMarker = isPoster ? `${marker}${POSTER_SUFFIX}` : marker;
                filename = appendHashMarker(filename, fullMarker);
                ending = `_${fullMarker}`;
            }
            const takenNames = new Set([...fileHashes.keys(), ...failedUploads]);
            filename = resolveCollision(filename, takenNames, contentHash, ending);

            const nameWithoutExt = filename.substring(0, filename.lastIndexOf('.'));
            const formatWithoutDot = uploadExt.substring(1);
            const base64 = arrayBufferToBase64(uploadBuffer);

            try {
                await uploadToGallery(base64, formatWithoutDot, galleryFolder, nameWithoutExt);
            } catch (err) {
                failedUploads.add(filename);
                failedUploadKeys.add(filename.toLowerCase());
                throw err;
            }
            // Recorded only now, so that a picture whose upload failed is tried
            // again when a later address serves the same bytes.
            fileHashes.set(filename, uploadHash);
            batchHashes.set(contentHash, filename);
            result.added++;
            if (convertedKind === 'video') {
                result.converted++;
            } else if (isPoster) {
                result.posters++;
                result.posterReasons.add(posterReason);
                logPoster();
            } else if (convertedKind === 'still') {
                result.stills++;
            }
        } catch (err) {
            if (err instanceof CorsProxyDisabledError || err instanceof GalleryListingError) throw err;
            console.error(`[Chub Gallery] Failed: ${entry.url}`, err);
            result.failed++;
        }
    }

    result.unreadableFiles = record.unreadable.size;
    if (failedUploads.size > 0) {
        // A refused upload usually leaves nothing. Only a file that is there can be incomplete.
        const listed = new Set((await listGalleryFolder(galleryFolder)).map(name => name.toLowerCase()));
        result.incompleteFiles = [...failedUploads].filter(name => listed.has(name.toLowerCase()));
        for (const name of result.incompleteFiles) {
            console.warn(`[Chub Gallery] The upload of ${name} failed, and the file it left may be incomplete.`);
        }
    }
}

// Gallery folders that an import of this page is working on. Two gallery windows
// share it, so it cannot belong to one button.
const importsRunning = new Set();

/**
 * Runs an import under the browser's lock for its folder, which every page of one
 * browser shares.
 * @returns {Promise<boolean>} False when another page holds the lock; the import did not run.
 */
async function runUnderFolderLock(folderKey, runImport) {
    let answered = false;
    try {
        // Missing in an older browser and on a page that is not secure.
        if (globalThis.navigator?.locks) {
            return await navigator.locks.request(`chub-gallery-scraper:${folderKey}`, { ifAvailable: true }, async (lock) => {
                answered = true;
                if (!lock) return false;
                await runImport();
                return true;
            });
        }
    } catch (err) {
        if (answered) throw err;
        console.warn('[Chub Gallery] The browser\'s lock tool failed, so only this page is guarded:', err);
    }
    await runImport();
    return true;
}

// --- UI ---

function getChubFullPath() {
    const context = stContext();
    const char = context.characters?.[context.characterId];
    return char?.data?.extensions?.chub?.full_path || '';
}

function getGalleryFolder() {
    const context = stContext();
    const char = context.characters?.[context.characterId];
    if (!char) return '';
    const folders = context.extensionSettings?.gallery?.folders || {};
    return folders[char.avatar] || char.name || '';
}

function closeGallery() {
    const closeBtn = document.querySelector('#gallery .dragClose');
    if (closeBtn) closeBtn.click();
}

function injectButton(galleryElement) {
    if (galleryElement.querySelector('#chub_fetch_btn')) return;

    const controlsContainer = galleryElement.querySelector('.dragTitle .flex-container.alignItemsCenter');
    if (!controlsContainer) return;

    const btn = document.createElement('div');
    btn.id = 'chub_fetch_btn';
    btn.classList.add('menu_button', 'menu_button_icon', 'interactable');
    btn.title = 'Fetch images from Chub.ai';
    btn.innerHTML = '<i class="fa-solid fa-cloud-arrow-down fa-fw"></i>';

    const hasChub = !!getChubFullPath();
    if (!hasChub) {
        btn.classList.add('disabled');
        btn.title = 'No Chub origin detected for this character';
    }

    btn.addEventListener('click', async () => {
        // Read together and before the first wait: the user can select another
        // character while the import runs or waits for the lock.
        const { characterId } = stContext();
        const fullPath = getChubFullPath();
        const folder = getGalleryFolder();
        if (!fullPath || !folder) return;

        const folderKey = galleryFolderOnDisk(folder).toLowerCase();
        const reportRunning = () => toastr.info(
            'An import into this gallery folder is already running.', 'Chub Gallery Scraper',
        );
        if (importsRunning.has(folderKey)) {
            reportRunning();
            return;
        }
        if (btn.classList.contains('disabled')) return;

        importsRunning.add(folderKey);
        btn.classList.add('disabled');
        const icon = btn.querySelector('i');
        icon.classList.replace('fa-cloud-arrow-down', 'fa-spinner');
        icon.classList.add('fa-spin');
        try {
            let result;
            const ran = await runUnderFolderLock(folderKey, async () => {
                result = await fetchAndImportImages(characterId, folder, (msg) => {
                    btn.title = msg;
                });
            });
            if (!ran) {
                reportRunning();
                return;
            }

            const parts = [];
            if (result.added > 0) {
                const detail = [];
                if (result.converted > 0) detail.push(`${result.converted} converted`);
                if (result.stills > 0) detail.push(`${result.stills} as still frames`);
                if (result.posters > 0) detail.push(`${result.posters} poster only`);
                parts.push(detail.length > 0
                    ? `${result.added} added (${detail.join(', ')})`
                    : `${result.added} added`);
            }
            if (result.skipped > 0) parts.push(`${result.skipped} skipped`);
            if (result.failed > 0) parts.push(`${result.failed} failed`);
            if (result.total === 0) parts.push('No images in the card');

            toastr.info(parts.join(', '), 'Chub Gallery Scraper');

            if (result.galleryIncomplete) {
                toastr.warning(
                    `Chub's gallery list may be incomplete (${result.galleryIncomplete}). `
                    + 'Every picture that was found was still processed.',
                    'Chub Gallery Scraper',
                    { timeOut: 12000 },
                );
            }

            if (result.entriesWithoutAddress > 0) {
                toastr.warning(
                    `${counted(result.entriesWithoutAddress, 'entry', 'entries')} of Chub's gallery list `
                    + 'had no picture address and could not be imported.',
                    'Chub Gallery Scraper',
                    { timeOut: 12000 },
                );
            }

            if (result.unreadableFiles > 0) {
                toastr.warning(
                    `${counted(result.unreadableFiles, 'file', 'files')} in the gallery folder could not be read, `
                    + 'so duplicates of them cannot be found. The browser console names each file.',
                    'Chub Gallery Scraper',
                    { timeOut: 12000 },
                );
            }

            if (result.incompleteFiles.length > 0) {
                toastr.warning(
                    'A failed upload left a file that may be incomplete. '
                    + `Check it, and remove it if it is broken: ${result.incompleteFiles.join(', ')}`,
                    'Chub Gallery Scraper',
                    { timeOut: 12000 },
                );
            }

            // A degraded conversion must not read as plain success. Say what happened,
            // why, and that a retry can still fix it.
            if (result.posters > 0) {
                toastr.warning(
                    `${result.posters} animated clip(s) could not be converted to video `
                    + `(${[...result.posterReasons].join(', ')}) — imported as a still frame instead. `
                    + 'Re-run the import to try again; these are not marked as done.',
                    'Chub Gallery Scraper',
                    { timeOut: 12000 },
                );
            }

            if (result.added > 0) {
                closeGallery();
            }
        } catch (err) {
            console.error('[Chub Gallery] Error:', err);
            toastr.error(err.message, 'Chub Gallery Scraper');
        } finally {
            importsRunning.delete(folderKey);
            btn.classList.remove('disabled');
            icon.classList.remove('fa-spin');
            icon.classList.replace('fa-spinner', 'fa-cloud-arrow-down');
            btn.title = 'Fetch images from Chub.ai';
        }
    });

    controlsContainer.appendChild(btn);
}

jQuery(async () => {
    const observer = new MutationObserver((mutations) => {
        for (const mutation of mutations) {
            for (const node of mutation.addedNodes) {
                if (node instanceof HTMLElement && node.id === 'gallery') {
                    injectButton(node);
                }
            }
        }
    });

    observer.observe(document.getElementById('movingDivs') || document.body, {
        childList: true,
        subtree: false,
    });

    const existing = document.getElementById('gallery');
    if (existing) {
        injectButton(existing);
    }
});
