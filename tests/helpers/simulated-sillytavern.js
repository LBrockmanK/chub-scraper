/**
 * A simulated browser, SillyTavern, Chub and web for the tests that drive index.js.
 *
 * It opens no network connection and writes no file. Every picture is synthetic bytes.
 *
 * The simulated SillyTavern follows the source of SillyTavern 1.19.1:
 * - src/endpoints/images.js: the listing answers with the names of the folder's media files; the
 *   upload refuses an empty picture and a format outside MEDIA_EXTENSIONS, and writes over a file
 *   of the same name. Both pass the names through the sanitize-filename package.
 * - src/users.js createRouteHandler: the file route decodes the address a second time, after
 *   Express has decoded it once, and does not pass it through sanitize-filename.
 * - Windows: two names that differ only in letter case are one file.
 *
 * The simulated lock tool follows the Web Locks API: one holder for each name; a request with
 * `ifAvailable` that cannot be granted calls back with null; the lock is released when the
 * callback's promise settles. Node has a lock tool of its own under `navigator.locks`, so a page
 * always gets a `navigator` of its own here.
 */

import { strict as assert } from 'node:assert';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const INDEX_ADDRESS = pathToFileURL(path.join(import.meta.dirname, '..', '..', 'index.js')).href;

// MEDIA_EXTENSIONS in src/constants.js.
const UPLOAD_FORMATS = ['bmp', 'png', 'jpg', 'webp', 'jpeg', 'jfif', 'gif', 'mp4', 'avi', 'mov', 'wmv', 'flv',
    'webm', '3gp', 'mkv', 'mpg', 'mp3', 'wav', 'ogg', 'flac', 'aac', 'm4a', 'aiff'];

/** The video formats that the listing gives. Written out here, so that no test takes them from lib.js. */
export const LISTED_VIDEO_FORMATS = ['mp4', 'avi', 'mov', 'wmv', 'flv', 'webm', '3gp', 'mkv', 'mpg', 'mpeg', 'm4v', 'ts', 'ogv',
    'qt', '3g2', 'asf', 'f4v', 'mks', 'mk3d', 'm1v', 'm2v'];

// The listing filters by kind of media through type bits, not by MEDIA_EXTENSIONS. It therefore
// gives video files that the upload refuses.
const LISTED_KINDS = [
    { bit: 1, formats: ['png', 'jpg', 'jpeg', 'jfif', 'gif', 'webp', 'bmp', 'svg', 'avif'] },
    { bit: 2, formats: LISTED_VIDEO_FORMATS },
    { bit: 4, formats: ['mp3', 'wav', 'ogg', 'flac', 'aac', 'm4a', 'aiff'] },
];

export const REQUEST_HEADERS = { 'Content-Type': 'application/json', 'X-CSRF-Token': 'synthetic' };

// --- Synthetic data ---

export function textBytes(text) {
    return new TextEncoder().encode(text);
}

/** Bytes that start like a PNG file and differ for each label. */
export function png(label) {
    return new Uint8Array([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, ...textBytes(` synthetic picture ${label}`)]);
}

/** Bytes that start like an AVIF file and differ for each label. */
export function avif(label) {
    return new Uint8Array([0, 0, 0, 0x1C, ...textBytes(`ftypavif synthetic picture ${label}`)]);
}

/** The address of the card picture that index.js builds for a card with this Chub path. */
export function cardAddress(fullPath = 'maker/bob') {
    return `https://avatars.charhub.io/avatars/${fullPath}/chara_card_v2.png`;
}

/** The `data` object of a character that came from Chub. */
export function chubCard({ fullPath = 'maker/bob', id = 7, background, ...fields } = {}) {
    const chub = { full_path: fullPath, id };
    if (background) chub.background_image = background;
    return { ...fields, extensions: { chub } };
}

/** One character named Bob whose first message shows the pictures at these addresses. */
export function bobWith(...addresses) {
    return [{ name: 'Bob', card: chubCard({ first_mes: addresses.map(address => `<img src="${address}">`).join(' ') }) }];
}

/** Entries number `from` up to, not including, `to` of a Chub gallery list. */
export function galleryEntries(from, to) {
    return Array.from({ length: Math.max(0, to - from) }, (_, i) => ({ primary_image_path: galleryPicture(from + i) }));
}

export function galleryPicture(number) {
    return `https://pictures.test/gallery/${number}.png`;
}

/** A gallery host that serves `total` entries in pages of 24. */
export function galleryOf(total) {
    return page => galleryEntries((page - 1) * 24, Math.min(page * 24, total));
}

export async function sha256(bytes) {
    return Buffer.from(await crypto.subtle.digest('SHA-256', bytes)).toString('hex');
}

/** The first eight hex characters of the SHA-256 of a source, as a converted file's name carries them. */
export async function markerOf(bytes) {
    return (await sha256(bytes)).slice(0, 8);
}

export function jsonAnswer(status, body) {
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function answer({ status = 200, bytes = new Uint8Array(), type, breaksOff = false }) {
    let body = bytes;
    if (breaksOff) {
        body = new ReadableStream({
            start(controller) { controller.enqueue(bytes.slice(0, 4)); },
            pull(controller) { controller.error(new TypeError('terminated')); },
        });
    }
    return new Response(body, { status, headers: type ? { 'Content-Type': type } : {} });
}

// --- Names on the simulated disk ---

/** sanitize-filename 1.6.3: five replacements, then a cut at 255 bytes that splits no character. */
function nameOnDisk(name) {
    const cleaned = String(name)
        .replace(/[/?<>\\:*|"]/g, '')
        .replace(/[\x00-\x1f\x80-\x9f]/g, '')
        .replace(/^\.+$/, '')
        .replace(/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i, '')
        .replace(/[. ]+$/, '');
    let kept = '';
    for (const character of cleaned) {
        if (Buffer.byteLength(kept + character) > 255) break;
        kept += character;
    }
    return kept;
}

function sameNameIn(map, name) {
    return [...map.keys()].find(key => key.toLowerCase() === name.toLowerCase());
}

function formatOf(name) {
    return name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : '';
}

// --- The browser's lock tool ---

export function simulatedLockTool() {
    const tool = {
        held: new Set(),
        granted: 0,
        refused: 0,
        /** Runs after a request was made and before it is answered. */
        beforeGrant: null,
        async request(name, options, callback) {
            await null;
            tool.beforeGrant?.();
            if (tool.held.has(name)) {
                assert.equal(options.ifAvailable, true, 'the import must not wait for a lock that is held');
                tool.refused++;
                return callback(null);
            }
            tool.held.add(name);
            tool.granted++;
            try {
                return await callback({ name, mode: 'exclusive' });
            } finally {
                tool.held.delete(name);
            }
        },
    };
    return tool;
}

/** A lock tool whose request fails before the callback is called. */
export function failingLockTool() {
    return {
        async request() {
            throw new DOMException('The lock tool is not available', 'SecurityError');
        },
    };
}

// --- The page ---

class SimulatedClassList extends Set {
    add(...names) { names.forEach(name => super.add(name)); }
    remove(...names) { names.forEach(name => super.delete(name)); }
    contains(name) { return this.has(name); }
    replace(before, after) { super.delete(before); super.add(after); }
}

class SimulatedElement {
    constructor() {
        this.classList = new SimulatedClassList();
        this.children = [];
    }

    addEventListener(_type, listener) { this.listener = listener; }
    appendChild(child) { this.children.push(child); }

    querySelector(selector) {
        if (selector !== 'i') return null;
        this.icon ??= new SimulatedElement();
        return this.icon;
    }
}

function galleryWindow() {
    const element = new SimulatedElement();
    const controls = new SimulatedElement();
    element.id = 'gallery';
    element.querySelector = selector => (selector.startsWith('.dragTitle') ? controls : null);
    return { element, click: () => controls.children[0].listener() };
}

// --- The world ---

const worlds = [];
let pagesLoaded = 0;

/** For `afterEach`: no test may write over a file of the simulated gallery. */
export function assertNothingWrittenOver() {
    const overwritten = worlds.splice(0).flatMap(world => world.overwrites);
    assert.deepEqual(overwritten, [], 'a file of the gallery was written over');
}

/**
 * @param {object} options
 * @param {object[]} [options.characters] `{ name, card, folder }`; `folder` is the one that the
 *     gallery's own setting names for the character.
 * @param {object} [options.files] Name to bytes: what the first character's folder holds.
 * @param {object} [options.folders] Folder name on disk to such an object: further folders.
 * @param {object} [options.web] Address to `{ bytes, type, status, breaksOff }`. Every other
 *     address under `.test` and every card picture serves a PNG of its own.
 * @param {object} [options.gallery] Host name, or `every`, to a function of the page number that
 *     returns a list of entries or an answer. A host without one gives an empty list.
 * @param {object} [options.locks] The browser's lock tool. Without it the browser has none.
 * @param {boolean} [options.corsProxy] Whether SillyTavern's proxy is on.
 */
export function simulate({
    characters = [{ name: 'Bob', card: chubCard() }], files = {}, folders = {}, web = {}, gallery = {}, locks, corsProxy = true,
} = {}) {
    const disk = new Map(Object.entries(folders).map(([name, held]) => [name, new Map(Object.entries(held))]));
    const ownFolder = nameOnDisk(characters[0].folder ?? characters[0].name);
    disk.set(ownFolder, new Map(Object.entries(files)));

    const world = {
        /** The index of the selected character. A test can change it while an import runs. */
        selected: 0,
        /** Name to bytes: the first character's folder on disk. A test can change it at any time. */
        files: disk.get(ownFolder),
        locks,
        requests: [],
        uploads: [],
        writes: [],
        overwrites: [],
        messages: [],
        log: [],
        /**
         * Hooks. Each runs when its request arrives and may return an answer in place of the usual
         * one. `failUpload` may return `{ status, partBytes }`: the upload then fails after
         * that many bytes were written, or before any was.
         */
        onList: null,
        onRead: null,
        onWeb: null,
        failUpload: null,

        folder(name) { return disk.get(sameNameIn(disk, name)); },
        names(prefix = '') { return [...world.files.keys()].filter(name => name.startsWith(prefix)); },
        copiesOf(bytes) { return [...world.files.values()].filter(held => Buffer.compare(held, bytes) === 0).length; },
        messagesOf(kind) { return world.messages.filter(message => message.kind === kind).map(message => message.text); },
        requestsTo(address) { return world.requests.filter(request => request.address === address); },
        galleryRequests() { return world.requests.filter(request => request.address.includes('/api/gallery/project/')); },
        openPage,
    };
    worlds.push(world);

    function write(folderName, fileName, bytes) {
        if (!sameNameIn(disk, folderName) && folderName !== ownFolder) disk.set(folderName, new Map());
        const folder = world.folder(folderName);
        const taken = sameNameIn(folder, fileName);
        if (taken !== undefined) world.overwrites.push(`${folderName}/${taken}`);
        else world.writes.push(`${folderName}/${fileName}`);
        folder.set(taken ?? fileName, bytes);
    }

    function list(body) {
        if (!body.folder) return jsonAnswer(400, { error: 'No folder specified' });
        const names = [...(world.folder(nameOnDisk(body.folder)) ?? new Map()).keys()];
        const type = Number(body.type ?? 1);
        return jsonAnswer(200, names.filter(name => LISTED_KINDS
            .some(({ bit, formats }) => (type & bit) && formats.includes(formatOf(name)))));
    }

    function upload(body) {
        const bytes = new Uint8Array(Buffer.from(body.image ?? '', 'base64'));
        world.uploads.push({ folder: body.ch_name, name: body.filename, format: body.format, bytes });
        if (!body.image) return jsonAnswer(400, { error: 'No image data provided' });
        if (!UPLOAD_FORMATS.includes(body.format)) return jsonAnswer(400, { error: 'Invalid image format' });

        const folderName = nameOnDisk(body.ch_name);
        const fileName = nameOnDisk(`${body.filename.replace(/\.[^.]+$/, '')}.${body.format}`);
        const failure = world.failUpload?.(body);
        if (failure) {
            if (failure.partBytes) write(folderName, fileName, bytes.slice(0, failure.partBytes));
            return jsonAnswer(failure.status, { error: 'Failed to save the image' });
        }
        write(folderName, fileName, bytes);
        return jsonAnswer(200, { path: `user/images/${folderName}/${fileName}` });
    }

    function read(url) {
        let asked;
        try {
            asked = decodeURIComponent(url.slice('user/images/'.length).split(/[#?]/)[0]);
        } catch {
            return answer({ status: 400 });
        }
        try {
            asked = decodeURIComponent(asked);
        } catch {
            return answer({ status: 500 });
        }
        const slash = asked.indexOf('/');
        const folder = world.folder(asked.slice(0, slash));
        const name = folder && sameNameIn(folder, asked.slice(slash + 1));
        return name === undefined ? answer({ status: 404 }) : answer({ bytes: folder.get(name) });
    }

    function browse(address, via) {
        const hooked = world.onWeb?.(address, via);
        if (hooked) return hooked;
        const url = new URL(address);
        if (url.pathname.startsWith('/api/gallery/project/')) {
            const given = (gallery[url.hostname] ?? gallery.every ?? (() => []))(Number(url.searchParams.get('page')));
            return Array.isArray(given) ? jsonAnswer(200, { nodes: given }) : given;
        }
        if (web[address]) return answer(web[address]);
        if (url.hostname.endsWith('.test') || url.hostname === 'avatars.charhub.io') {
            return answer({ bytes: png(address), type: 'image/png' });
        }
        return answer({ status: 404 });
    }

    async function simulatedFetch(url, options = {}) {
        const proxied = url.startsWith('/proxy/');
        const local = !proxied && !/^https?:/.test(url);
        const address = proxied ? decodeURIComponent(url.slice('/proxy/'.length)) : url;
        const via = proxied ? 'proxy' : local ? 'local' : 'direct';
        const body = options.body ? JSON.parse(options.body) : undefined;
        world.requests.push({ url, address, via, body, headers: options.headers });
        // Every answer comes in a later turn of the event loop, as in a browser.
        await new Promise(resolve => setImmediate(resolve));

        if (url === '/api/images/list') return world.onList?.(body) ?? list(body);
        if (url === '/api/images/upload') return upload(body);
        if (local) return world.onRead?.(url) ?? read(url);
        if (proxied && !corsProxy) return answer({ status: 404, bytes: textBytes('CORS proxy is disabled') });
        return browse(address, via);
    }

    function installBrowser(firstWindow) {
        for (const kind of ['warn', 'error', 'info', 'debug']) {
            console[kind] = (...args) => world.log.push({
                kind, text: args.map(arg => (arg instanceof Error ? arg.message : String(arg))).join(' '),
            });
        }
        Object.defineProperty(globalThis, 'navigator', { value: locks ? { locks } : {}, configurable: true, writable: true });
        globalThis.fetch = simulatedFetch;
        globalThis.HTMLElement = SimulatedElement;
        globalThis.toastr = Object.fromEntries(['info', 'success', 'warning', 'error']
            .map(kind => [kind, text => { world.messages.push({ kind, text }); }]));
        globalThis.SillyTavern = {
            getContext: () => ({
                characterId: world.selected,
                characters: characters.map(({ name, card }, i) => ({ name, avatar: `${i}.png`, data: card })),
                extensionSettings: {
                    gallery: {
                        folders: Object.fromEntries(characters.flatMap(({ folder }, i) => (folder ? [[`${i}.png`, folder]] : []))),
                    },
                },
                getRequestHeaders: () => ({ ...REQUEST_HEADERS }),
            }),
        };
        globalThis.document = {
            body: new SimulatedElement(),
            createElement: () => new SimulatedElement(),
            getElementById: id => (id === 'gallery' ? firstWindow.element : null),
            querySelector: () => null,
        };
    }

    /** Loads a fresh instance of index.js. A second call is a second page of the same browser. */
    async function openPage() {
        const firstWindow = galleryWindow();
        let ready;
        let reportMutations;
        installBrowser(firstWindow);
        globalThis.jQuery = (start) => { ready = start(); };
        globalThis.MutationObserver = class {
            constructor(report) { reportMutations = report; }
            observe() {}
        };
        await import(`${INDEX_ADDRESS}?page=${++pagesLoaded}`);
        await ready;
        return {
            click: firstWindow.click,
            openSecondWindow() {
                const second = galleryWindow();
                reportMutations([{ addedNodes: [second.element] }]);
                return second;
            },
        };
    }

    return world;
}

/** Opens one page of the world and runs one import to its end. */
export async function runImport(world) {
    const page = await world.openPage();
    await page.click();
    return page;
}
