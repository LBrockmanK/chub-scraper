/**
 * What an import does with each picture: the download, the format, the conversion and the upload.
 * index.js runs unchanged in a simulated browser.
 */

import { test, afterEach } from 'node:test';
import { strict as assert } from 'node:assert';
import * as avifModule from '../avif.js';
import {
    simulate, runImport, assertNothingWrittenOver, chubCard, bobWith, png, avif, textBytes, cardAddress,
    galleryOf, galleryPicture, markerOf, jsonAnswer, REQUEST_HEADERS,
} from './helpers/simulated-sillytavern.js';
import { installMediaTools, removeMediaTools, STILL_BYTES } from './helpers/media-tools.js';

const PICTURE = 'https://pictures.test/portrait.png';
const SECOND_ADDRESS = 'https://pictures.test/second.png';
const CLIP = 'https://pictures.test/clip.avif';

const uploadedNames = world => world.uploads.map(({ name, format }) => `${name}.${format}`);

afterEach(() => {
    removeMediaTools();
    assertNothingWrittenOver();
});

/** Imports a picture from two addresses. The first gives the bad answer, the second the whole picture. */
async function importWithBadFirstAnswer(badAnswer) {
    const whole = png('whole');
    const world = simulate({
        characters: bobWith(PICTURE, SECOND_ADDRESS),
        web: { [PICTURE]: badAnswer, [SECOND_ADDRESS]: { bytes: whole, type: 'image/png' } },
    });
    await runImport(world);

    assert.deepEqual(world.messagesOf('info'), ['2 added, 1 failed']);
    assert.equal(world.names().length, 2);
    assert.equal(world.copiesOf(whole), 1);
    return world;
}

test('a picture under /static/ on another host is imported', async () => {
    const address = 'https://pictures.test/static/portrait.png';
    const world = simulate({ characters: bobWith(address) });
    await runImport(world);

    assert.equal(world.copiesOf(png(address)), 1);
});

// --- The format of a download ---

test('content of unknown type is not uploaded and counts as failed', async () => {
    for (const [address, type] of [['https://pictures.test/page', 'text/html'], ['https://pictures.test/style.css', 'text/css']]) {
        const world = simulate({ characters: bobWith(address), web: { [address]: { bytes: textBytes('this is no picture'), type } } });
        await runImport(world);

        assert.deepEqual(uploadedNames(world), ['card.png']);
        assert.deepEqual(world.messages, [{ kind: 'info', text: '1 added, 1 failed' }]);
        assert.ok(world.log.some(({ text }) => text.includes(address)));
    }
});

test('an error page at a picture address is not uploaded, and the same picture is saved from another address', async () => {
    for (const [type, text] of [
        ['text/html', '<html>this request was blocked</html>'],
        ['application/json', '{"error":"this request was blocked"}'],
        ['text/plain', 'Access denied'],
    ]) {
        const world = await importWithBadFirstAnswer({ bytes: textBytes(text), type });
        assert.deepEqual(uploadedNames(world), ['card.png', 'first_message_01.png']);
    }
});

test('a picture whose bytes are AVIF is converted when it is declared as text/html at a .png address', async () => {
    const source = avif('not animated');
    const world = simulate({ characters: bobWith(PICTURE), web: { [PICTURE]: { bytes: source, type: 'text/html' } } });
    installMediaTools({ isAnimated: () => false });
    const page = await runImport(world);

    assert.equal(world.copiesOf(source), 0);
    assert.deepEqual(world.files.get(`first_message_01_${await markerOf(source)}.png`), STILL_BYTES);
    await page.click();
    assert.equal(world.uploads.length, 2);
    assert.equal(world.messages.at(-1).text, '2 skipped');
});

test('a picture that is declared as text/html and is a PNG is still saved', async () => {
    const address = 'https://pictures.test/portrait';
    const world = simulate({ characters: bobWith(address), web: { [address]: { bytes: png('real'), type: 'text/html' } } });
    await runImport(world);

    assert.deepEqual(world.files.get('first_message_01.png'), png('real'));
});

test('an SVG address is uploaded, refused and counted as failed', async () => {
    const address = 'https://pictures.test/badge.svg';
    for (const type of ['image/svg+xml', 'text/plain']) {
        const world = simulate({ characters: bobWith(address), web: { [address]: { bytes: textBytes('<svg/>'), type } } });
        await runImport(world);

        assert.deepEqual(uploadedNames(world), ['card.png', 'first_message_01.svg']);
        assert.deepEqual(world.names(), ['card.png']);
        assert.deepEqual(world.messagesOf('info'), ['1 added, 1 failed']);
    }
});

// --- The browser first, then the proxy ---

test('a picture the browser cannot read directly is fetched through the proxy', async () => {
    const world = simulate({ characters: bobWith(PICTURE) });
    world.onWeb = (address, via) => {
        if (via === 'direct' && address === PICTURE) throw new TypeError('Failed to fetch');
    };
    await runImport(world);

    assert.deepEqual(world.requestsTo(PICTURE).map(({ via }) => via), ['direct', 'proxy']);
    assert.equal(world.copiesOf(png(PICTURE)), 1);
});

test('a picture host that answers with an error is not asked again through the proxy', async () => {
    const world = simulate({ characters: bobWith(PICTURE), web: { [PICTURE]: { status: 403 } } });
    await runImport(world);

    assert.deepEqual(world.requestsTo(PICTURE).map(({ via }) => via), ['direct']);
    assert.deepEqual(world.messagesOf('info'), ['1 added, 1 failed']);
});

test('with the proxy off the import stops and names the setting', async () => {
    const world = simulate({ corsProxy: false });
    world.onWeb = () => { throw new TypeError('Failed to fetch'); };
    await runImport(world);

    assert.deepEqual(world.uploads, []);
    assert.equal(world.messagesOf('error').length, 1);
    assert.match(world.messagesOf('error')[0], /enableCorsProxy/);
});

// --- Incomplete downloads ---

test('a download that breaks off is not uploaded, and the same picture is saved from another address', async () => {
    const world = await importWithBadFirstAnswer({ bytes: png('whole'), type: 'image/png', breaksOff: true });

    assert.equal(world.uploads.length, 2);
});

test('a picture answer with the status 206 is not uploaded, and the same picture is saved from another address', async () => {
    for (const bytes of [png('whole').slice(0, 12), png('whole')]) {
        const world = await importWithBadFirstAnswer({ status: 206, bytes, type: 'image/png' });

        assert.deepEqual(uploadedNames(world), ['card.png', 'first_message_01.png']);
        assert.ok(world.log.some(({ text }) => text.includes(PICTURE)));
    }
});

test('an empty download is not saved, and the same picture is saved from another address', async () => {
    const world = await importWithBadFirstAnswer({ type: 'image/png' });

    assert.equal(world.copiesOf(new Uint8Array()), 0);
});

test('an empty download counts as failed and is not uploaded when an empty file is already in the folder', async () => {
    const world = simulate({
        characters: bobWith(PICTURE, SECOND_ADDRESS),
        files: { 'empty.png': new Uint8Array() },
        web: { [PICTURE]: { type: 'image/png' }, [SECOND_ADDRESS]: { bytes: png('whole'), type: 'image/png' } },
    });
    await runImport(world);

    assert.deepEqual(world.messagesOf('info'), ['2 added, 1 failed']);
    assert.deepEqual(uploadedNames(world), ['card.png', 'first_message_01.png']);
    assert.equal(world.copiesOf(new Uint8Array()), 1);
    assert.equal(world.copiesOf(png('whole')), 1);
});

// --- The conversion ---

test('a clip whose encoder fails is saved as a poster and converted by a later import', async () => {
    const source = avif('clip');
    const marker = await markerOf(source);
    const world = simulate({ characters: bobWith(CLIP), web: { [CLIP]: { bytes: source, type: 'image/avif' } } });
    installMediaTools({ encoderFails: true });
    const page = await runImport(world);
    const poster = `first_message_01_${marker}_poster.png`;
    assert.deepEqual(world.names(), ['card.png', poster]);
    assert.equal(world.messagesOf('warning').length, 1);

    installMediaTools();
    await page.click();
    assert.deepEqual(world.names(), ['card.png', poster, `first_message_01_${marker}.webm`]);
    assert.deepEqual(world.files.get(poster), STILL_BYTES);
});

test('a browser without the video tools saves a poster and the message says so', async () => {
    const world = simulate({ characters: bobWith(CLIP), web: { [CLIP]: { bytes: avif('clip'), type: 'image/avif' } } });
    installMediaTools({ videoTools: false });
    await runImport(world);

    assert.equal(world.names('first_message').length, 1);
    assert.deepEqual(world.messagesOf('info'), ['2 added (1 poster only)']);
    assert.match(world.messagesOf('warning')[0], /1 animated clip.*no-webcodecs/);
});

test('a picture whose still frame fails counts as failed and the import goes on', async () => {
    const world = simulate({ characters: bobWith(CLIP, PICTURE), web: { [CLIP]: { bytes: avif('clip'), type: 'image/avif' } } });
    installMediaTools({ videoTools: false, stillFails: true });
    await runImport(world);

    assert.deepEqual(world.messagesOf('info'), ['2 added, 1 failed']);
    assert.equal(world.copiesOf(png(PICTURE)), 1);
});

async function logNamesPictureAndReason(mediaTools, reason) {
    const world = simulate({ characters: bobWith(CLIP), web: { [CLIP]: { bytes: avif('clip'), type: 'image/avif' } } });
    installMediaTools(mediaTools);
    await runImport(world);

    assert.equal(world.names('first_message').length, 1);
    const lines = world.log.filter(({ kind, text }) => kind === 'warn' && text.includes(CLIP) && text.includes(reason));
    assert.equal(lines.length, 1);
}

test('the log names the picture and the reason when the browser lacks the video tools',
    () => logNamesPictureAndReason({ videoTools: false }, 'no-webcodecs'));

test('the log names the picture and the reason when the browser cannot decode AVIF',
    () => logNamesPictureAndReason({ decodesAvif: false }, 'avif-decode-unsupported'));

/** The warning lines that name the clip. */
const clipWarnings = world => world.log.filter(({ kind, text }) => kind === 'warn' && text.includes(CLIP));

test('the log names a clip that is skipped because its poster is already in the folder', async () => {
    const world = simulate({ characters: bobWith(CLIP), web: { [CLIP]: { bytes: avif('clip'), type: 'image/avif' } } });
    installMediaTools({ videoTools: false });
    const page = await runImport(world);
    assert.equal(clipWarnings(world).length, 1);

    await page.click();
    assert.deepEqual(world.messagesOf('info'), ['2 added (1 poster only)', '2 skipped']);
    assert.equal(clipWarnings(world).length, 2);
    assert.match(clipWarnings(world)[1].text, /no-webcodecs/);
    assert.equal(world.messagesOf('warning').length, 1);
});

test('the log does not speak of a still picture when a finished conversion was found or the upload failed', async () => {
    const source = avif('clip');
    const finished = `from_the_other_import_${await markerOf(source)}.webm`;
    const clipOnly = { characters: bobWith(CLIP), web: { [CLIP]: { bytes: source, type: 'image/avif' } } };
    installMediaTools({ videoTools: false });

    const found = simulate(clipOnly);
    found.onWeb = (address) => {
        if (address === CLIP) found.files.set(finished, textBytes('from the other import'));
    };
    await runImport(found);
    assert.deepEqual(found.messages, [{ kind: 'info', text: '1 added, 1 skipped' }]);
    assertReasonOnly(found);

    const refused = simulate(clipOnly);
    refused.failUpload = ({ filename }) => (filename === 'card' ? null : { status: 500 });
    await runImport(refused);
    assert.deepEqual(refused.messages, [{ kind: 'info', text: '1 added, 1 failed' }]);
    assertReasonOnly(refused);
});

/** One warning names the clip. It gives the reason and does not speak of a still picture. */
function assertReasonOnly(world) {
    const [line, ...further] = clipWarnings(world);
    assert.deepEqual(further, []);
    assert.match(line?.text ?? '', /no-webcodecs/);
    assert.doesNotMatch(line.text, /still|poster/i);
}

test('the log gives the reason when the upload of the still picture fails or the folder cannot be listed before it', async () => {
    const clipOnly = { characters: bobWith(CLIP), web: { [CLIP]: { bytes: avif('clip'), type: 'image/avif' } } };
    installMediaTools({ videoTools: false });

    const refused = simulate(clipOnly);
    refused.failUpload = ({ filename }) => (filename === 'card' ? null : { status: 500 });
    await runImport(refused);
    assert.deepEqual(refused.messages, [{ kind: 'info', text: '1 added, 1 failed' }]);
    assertReasonOnly(refused);

    // The listing fails from the download of the clip on, so the next one is the one before the save.
    const unlisted = simulate(clipOnly);
    let clipAsked = false;
    unlisted.onWeb = (address) => {
        if (address === CLIP) clipAsked = true;
    };
    unlisted.onList = () => (clipAsked ? jsonAnswer(500, { error: 'Unable to retrieve files' }) : null);
    await runImport(unlisted);
    assert.equal(unlisted.uploads.length, 1);
    assert.equal(unlisted.messagesOf('error').length, 1);
    assertReasonOnly(unlisted);

    // The hash of the still picture fails after the conversion.
    const unhashed = simulate(clipOnly);
    const digest = crypto.subtle.digest;
    crypto.subtle.digest = async (algorithm, data) => {
        if (Buffer.from(data).equals(Buffer.from(STILL_BYTES))) throw new Error('The hash failed');
        return digest.call(crypto.subtle, algorithm, data);
    };
    try {
        await runImport(unhashed);
    } finally {
        crypto.subtle.digest = digest;
    }
    assert.deepEqual(unhashed.messages, [{ kind: 'info', text: '1 added, 1 failed' }]);
    assertReasonOnly(unhashed);

    // One clip at two addresses. The first attempt makes no video and its poster is refused.
    // The second attempt of the same import saves the video.
    const secondAddress = 'https://pictures.test/second.avif';
    const answer = { bytes: avif('clip'), type: 'image/avif' };
    const twice = simulate({
        characters: bobWith(CLIP, secondAddress),
        web: { [CLIP]: answer, [secondAddress]: answer },
    });
    installMediaTools({ encoderFails: true });
    twice.onWeb = (address) => {
        if (address === secondAddress) installMediaTools();
    };
    twice.failUpload = ({ filename }) => (filename.endsWith('_poster') ? { status: 500 } : null);
    await runImport(twice);
    const [attempt, ...more] = clipWarnings(twice);
    assert.deepEqual(more, []);
    assert.match(attempt?.text ?? '', /This attempt .*\(encode-failed\)/);
    assert.doesNotMatch(attempt.text, /import/i);
    assert.equal([...twice.files.keys()].filter(name => name.endsWith('.webm')).length, 1);

    // The control: a still picture that is the final answer gets no such line.
    installMediaTools({ isAnimated: () => false });
    const final = simulate(clipOnly);
    await runImport(final);
    assert.deepEqual(final.messages, [{ kind: 'info', text: '2 added (1 as still frames)' }]);
    assert.deepEqual(clipWarnings(final), []);
});

test('the message about posters gives only the reasons of posters that were saved', async () => {
    const secondClip = 'https://pictures.test/second.avif';
    const world = simulate({
        characters: bobWith(CLIP, secondClip),
        web: { [CLIP]: { bytes: avif('clip'), type: 'image/avif' }, [secondClip]: { bytes: avif('second'), type: 'image/avif' } },
    });
    // The two clips become posters for two reasons, and the upload of the first one fails.
    installMediaTools({ videoTools: false });
    world.onWeb = (address) => {
        if (address === secondClip) installMediaTools({ decodesAvif: false });
    };
    world.failUpload = ({ filename }) => (filename.startsWith('first_message_01') ? { status: 500 } : null);
    await runImport(world);

    assert.deepEqual(world.messagesOf('info'), ['2 added (1 poster only), 1 failed']);
    assert.equal(world.messagesOf('warning').length, 1);
    assert.match(world.messagesOf('warning')[0], /^1 animated clip.*\(avif-decode-unsupported\)/);
});

// --- A whole card ---

test('a complete card is imported with the expected names, types and bytes', async () => {
    const at = name => `https://pictures.test/${name}`;
    const animated = avif('animated');
    const plain = avif('not animated');
    const twice = { bytes: png('served by two addresses'), type: 'image/png' };
    const world = simulate({
        characters: [{
            name: 'Bob',
            card: chubCard({
                background: at('background.jpg'),
                creator_notes: `<img src="${at('notes.webp')}"> ![clip](${at('animated.avif')}) ${at('plain.avif')} ${at('twice-a.png')}`,
                // The address of the creator notes stands here a second time.
                first_mes: `${at('notes.webp')} <img src="${at('greeting.gif')}"> ${at('twice-b.png')}`,
                alternate_greetings: ['no picture here', `![second](${at('second-greeting.png')})`],
                character_book: { entries: [{ content: `url(${at('lore.bmp')})` }] },
            }),
        }],
        gallery: { every: galleryOf(26) },
        web: {
            [at('background.jpg')]: { bytes: png('background'), type: 'image/jpeg' },
            [at('notes.webp')]: { bytes: png('notes'), type: 'image/webp' },
            [at('animated.avif')]: { bytes: animated, type: 'image/avif' },
            [at('plain.avif')]: { bytes: plain, type: 'image/avif' },
            [at('greeting.gif')]: { bytes: png('greeting'), type: 'image/gif' },
            [at('second-greeting.png')]: { bytes: png('second greeting'), type: 'image/png' },
            [at('lore.bmp')]: { bytes: png('lore'), type: 'image/bmp' },
            [at('twice-a.png')]: twice,
            [at('twice-b.png')]: twice,
        },
    });
    installMediaTools({ isAnimated: bytes => Buffer.compare(bytes, animated) === 0 });
    const video = await avifModule.convertAvif(animated.slice().buffer);
    assert.equal(video.kind, 'video');

    const expected = new Map([
        ['card.png', png(cardAddress())],
        ['background.jpg', png('background')],
        ...Array.from({ length: 26 }, (_, i) => [`gallery_${String(i + 1).padStart(2, '0')}.png`, png(galleryPicture(i))]),
        ['description_01.webp', png('notes')],
        [`description_02_${await markerOf(animated)}.webm`, new Uint8Array(video.buffer)],
        [`description_03_${await markerOf(plain)}.png`, STILL_BYTES],
        ['description_04.png', twice.bytes],
        ['first_message_01.gif', png('greeting')],
        ['greeting_2_01.png', png('second greeting')],
        ['world_info_1_01.bmp', png('lore')],
    ]);

    const page = await runImport(world);
    assert.deepEqual(world.names().sort(), [...expected.keys()].sort());
    for (const [name, bytes] of expected) assert.deepEqual(new Uint8Array(world.files.get(name)), new Uint8Array(bytes), name);
    assert.deepEqual(world.messages, [{ kind: 'info', text: '35 added (1 converted, 1 as still frames), 1 skipped' }]);

    await page.click();
    assert.equal(world.uploads.length, 35);
    assert.deepEqual(world.messages.slice(1), [{ kind: 'info', text: '36 skipped' }]);
});

test('the upload and listing requests carry the folder, the type and SillyTavern\'s headers', async () => {
    for (const [folder, expected] of [[undefined, 'Bob'], ['Bob\'s pictures', 'Bob\'s pictures']]) {
        const world = simulate({ characters: [{ name: 'Bob', card: chubCard(), folder }] });
        await runImport(world);

        const listings = world.requestsTo('/api/images/list');
        assert.ok(listings.length > 0);
        for (const { body, headers } of listings) {
            assert.deepEqual(body, { folder: expected, type: 3 });
            assert.deepEqual(headers, REQUEST_HEADERS);
        }
        const [upload, ...further] = world.requestsTo('/api/images/upload');
        assert.deepEqual(further, []);
        assert.deepEqual(upload.body, {
            image: Buffer.from(png(cardAddress())).toString('base64'), format: 'png', ch_name: expected, filename: 'card',
        });
        assert.deepEqual(upload.headers, REQUEST_HEADERS);
    }
});
