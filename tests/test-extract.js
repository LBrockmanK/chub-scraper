import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';
import {
    isSiteChrome,
    extractImagesFromHtml,
    extractRawImageUrls,
    nodeFromLocalCard,
    galleryImageUrlsFromResponse,
} from '../lib.js';

describe('isSiteChrome', () => {
    it('filters chub logo URLs', () => {
        assert.equal(isSiteChrome('https://chub.ai/logo/main.png'), true);
    });

    it('filters analytics URLs', () => {
        assert.equal(isSiteChrome('https://google-analytics.com/collect'), true);
    });

    it('passes character image URLs', () => {
        assert.equal(isSiteChrome('https://files.catbox.moe/abc123.png'), false);
    });
});

describe('extractImagesFromHtml', () => {
    it('extracts img tag src', () => {
        const html = '<p>Hello</p><img src="https://example.com/pic.png">';
        const result = extractImagesFromHtml(html, 'description');
        assert.equal(result.length, 1);
        assert.equal(result[0].url, 'https://example.com/pic.png');
        assert.equal(result[0].source, 'description');
    });

    it('extracts CSS background-image', () => {
        const html = "<div style=\"background-image: url('https://example.com/bg.jpg')\"></div>";
        const result = extractImagesFromHtml(html, 'description');
        assert.equal(result.length, 1);
        assert.equal(result[0].url, 'https://example.com/bg.jpg');
    });

    it('extracts markdown images', () => {
        const html = '![alt text](https://example.com/md.png)';
        const result = extractImagesFromHtml(html, 'first_message');
        assert.equal(result.length, 1);
        assert.equal(result[0].url, 'https://example.com/md.png');
        assert.equal(result[0].source, 'first_message');
    });

    it('extracts bare image URLs', () => {
        const html = 'Check out https://example.com/bare.webp for more';
        const result = extractImagesFromHtml(html, 'description');
        assert.equal(result.length, 1);
        assert.equal(result[0].url, 'https://example.com/bare.webp');
    });

    it('deduplicates URLs within same field', () => {
        const html = '<img src="https://example.com/a.png"><img src="https://example.com/a.png">';
        const result = extractImagesFromHtml(html, 'description');
        assert.equal(result.length, 1);
    });

    it('filters site chrome URLs', () => {
        const html = '<img src="https://chub.ai/logo/main.png"><img src="https://example.com/real.png">';
        const result = extractImagesFromHtml(html, 'description');
        assert.equal(result.length, 1);
        assert.equal(result[0].url, 'https://example.com/real.png');
    });

    it('handles multiple images with identical filenames from different hosts', () => {
        const html = '<img src="https://host1.com/image.png"><img src="https://host2.com/image.png">';
        const result = extractImagesFromHtml(html, 'description');
        assert.equal(result.length, 2);
    });

    it('handles CSS url with no quotes', () => {
        const html = '<div style="background-image: url(https://example.com/nq.jpg)"></div>';
        const result = extractImagesFromHtml(html, 'description');
        assert.equal(result.length, 1);
        assert.equal(result[0].url, 'https://example.com/nq.jpg');
    });

    it('does not truncate URLs with image extension mid-path', () => {
        const html = '<img src="https://media.datacat.run/media/file.webp/a1b49d2a004cabe">';
        const result = extractImagesFromHtml(html, 'description');
        assert.equal(result.length, 1);
        assert.equal(result[0].url, 'https://media.datacat.run/media/file.webp/a1b49d2a004cabe');
    });

    it('still matches bare URLs with extension at end of path', () => {
        const html = 'Check https://example.com/photo.webp and https://example.com/img.png?w=500 ok';
        const result = extractImagesFromHtml(html, 'description');
        assert.equal(result.length, 2);
    });

    it('returns empty array for text with no images', () => {
        const result = extractImagesFromHtml('Just plain text here', 'description');
        assert.equal(result.length, 0);
    });
});

describe('extractRawImageUrls', () => {
    it('prefers max_res_url over avatar_url', () => {
        const node = {
            avatar_url: 'https://example.com/avatar.png',
            max_res_url: 'https://example.com/card.jpg',
        };
        const result = extractRawImageUrls(node);
        assert.equal(result.length, 1);
        assert.equal(result[0].source, 'card');
        assert.equal(result[0].url, 'https://example.com/card.jpg');
    });

    it('falls back to avatar_url when max_res_url is missing', () => {
        const node = {
            avatar_url: 'https://example.com/avatar.png',
        };
        const result = extractRawImageUrls(node);
        assert.equal(result.length, 1);
        assert.equal(result[0].source, 'avatar');
    });

    it('extracts background from extensions.chub', () => {
        const node = {
            extensions: { chub: { background_image: 'https://example.com/bg.png' } },
        };
        const result = extractRawImageUrls(node);
        assert.equal(result.length, 1);
        assert.equal(result[0].source, 'background');
    });

    it('extracts background from definition.extensions.chub', () => {
        const node = {
            definition: {
                extensions: { chub: { background_image: 'https://example.com/defbg.png' } },
            },
        };
        const result = extractRawImageUrls(node);
        assert.equal(result.length, 1);
        assert.equal(result[0].source, 'background');
    });

    it('extracts gallery URLs passed as parameter', () => {
        const node = {};
        const gallery = ['https://example.com/g1.png', 'https://example.com/g2.png'];
        const result = extractRawImageUrls(node, gallery);
        assert.equal(result.length, 2);
        assert.equal(result[0].source, 'gallery');
        assert.equal(result[1].source, 'gallery');
    });

    it('extracts embedded images from description', () => {
        const node = {
            description: '<img src="https://example.com/desc.png">',
        };
        const result = extractRawImageUrls(node);
        assert.equal(result.length, 1);
        assert.equal(result[0].source, 'description');
    });

    it('extracts from first_message and alternate_greetings', () => {
        const node = {
            definition: {
                first_message: '<img src="https://example.com/fm.png">',
                alternate_greetings: [
                    '<img src="https://example.com/ag1.png">',
                    '<img src="https://example.com/ag2.png">',
                ],
            },
        };
        const result = extractRawImageUrls(node);
        assert.equal(result.length, 3);
        assert.equal(result[0].source, 'first_message');
        assert.equal(result[1].source, 'greeting_1');
        assert.equal(result[2].source, 'greeting_2');
    });

    it('deduplicates across all sources', () => {
        const node = {
            avatar_url: 'https://example.com/same.png',
            max_res_url: 'https://example.com/same.png',
            description: '<img src="https://example.com/same.png">',
        };
        const result = extractRawImageUrls(node);
        assert.equal(result.length, 1);
    });

    it('handles missing/empty fields gracefully', () => {
        const node = {};
        const result = extractRawImageUrls(node);
        assert.equal(result.length, 0);
    });

    it('handles null definition gracefully', () => {
        const node = { definition: null };
        const result = extractRawImageUrls(node);
        assert.equal(result.length, 0);
    });

    it('extracts images from character book entries', () => {
        const node = {
            definition: {
                character_book: {
                    entries: [
                        { content: '<img src="https://example.com/wi1.png">' },
                        { content: 'No images here' },
                        { content: '![lore](https://example.com/wi3.jpg)' },
                    ],
                },
            },
        };
        const result = extractRawImageUrls(node);
        assert.equal(result.length, 2);
        assert.equal(result[0].url, 'https://example.com/wi1.png');
        assert.equal(result[0].source, 'world_info_1');
        assert.equal(result[1].url, 'https://example.com/wi3.jpg');
        assert.equal(result[1].source, 'world_info_3');
    });

    it('extracts images from embedded_lorebook entries', () => {
        const node = {
            definition: {
                embedded_lorebook: {
                    entries: [
                        { content: '![pic](https://example.com/lb.png)' },
                    ],
                },
            },
        };
        const result = extractRawImageUrls(node);
        assert.equal(result.length, 1);
        assert.equal(result[0].url, 'https://example.com/lb.png');
        assert.equal(result[0].source, 'world_info_1');
    });

    it('prefers character_book over embedded_lorebook', () => {
        const node = {
            definition: {
                character_book: {
                    entries: [
                        { content: '<img src="https://example.com/cb.png">' },
                    ],
                },
                embedded_lorebook: {
                    entries: [
                        { content: '<img src="https://example.com/lb.png">' },
                    ],
                },
            },
        };
        const result = extractRawImageUrls(node);
        assert.equal(result.length, 1);
        assert.equal(result[0].url, 'https://example.com/cb.png');
    });

    it('handles missing character book gracefully', () => {
        const node = { definition: { character_book: null, embedded_lorebook: null } };
        const result = extractRawImageUrls(node);
        assert.equal(result.length, 0);
    });

    it('skips empty alternate greetings', () => {
        const node = {
            definition: {
                alternate_greetings: ['', null, '<img src="https://example.com/g3.png">'],
            },
        };
        const result = extractRawImageUrls(node);
        assert.equal(result.length, 1);
        assert.equal(result[0].source, 'greeting_3');
    });
});

describe('nodeFromLocalCard', () => {
    const card = {
        creator_notes: '<img src="https://files.catbox.moe/notes.png">',
        first_mes: '![x](https://files.catbox.moe/first.png)',
        alternate_greetings: ['', '<img src="https://files.catbox.moe/alt2.webp">'],
        character_book: { entries: [{ content: 'https://files.catbox.moe/lore.gif' }] },
        extensions: {
            chub: {
                id: 8273660,
                full_path: 'someone/some-card-891f9325a5bc',
                background_image: 'https://files.catbox.moe/bg.jpg',
            },
        },
    };

    it('returns null without a Chub origin', () => {
        assert.equal(nodeFromLocalCard({ extensions: {} }), null);
        assert.equal(nodeFromLocalCard(undefined), null);
    });

    it('feeds every local field through extractRawImageUrls with the old source names', () => {
        const images = extractRawImageUrls(nodeFromLocalCard(card));
        assert.deepEqual(images, [
            { url: 'https://avatars.charhub.io/avatars/someone/some-card-891f9325a5bc/chara_card_v2.png', source: 'card' },
            { url: 'https://files.catbox.moe/bg.jpg', source: 'background' },
            { url: 'https://files.catbox.moe/notes.png', source: 'description' },
            { url: 'https://files.catbox.moe/first.png', source: 'first_message' },
            { url: 'https://files.catbox.moe/alt2.webp', source: 'greeting_2' },
            { url: 'https://files.catbox.moe/lore.gif', source: 'world_info_1' },
        ]);
    });

    it('tolerates a card with only a Chub origin', () => {
        const images = extractRawImageUrls(nodeFromLocalCard({ extensions: { chub: { full_path: 'a/b' } } }));
        assert.deepEqual(images, [{ url: 'https://avatars.charhub.io/avatars/a/b/chara_card_v2.png', source: 'card' }]);
    });
});

describe('galleryImageUrlsFromResponse', () => {
    it('extracts primary image paths from the current response shape', () => {
        assert.deepEqual(galleryImageUrlsFromResponse({
            nodes: [
                { primary_image_path: 'https://example.com/gallery-1.png' },
                { primary_image_path: 'https://example.com/gallery-2.webp' },
            ],
        }), [
            'https://example.com/gallery-1.png',
            'https://example.com/gallery-2.webp',
        ]);
    });

    it('accepts data.nodes and ignores malformed entries', () => {
        assert.deepEqual(galleryImageUrlsFromResponse({
            data: {
                nodes: [
                    null,
                    {},
                    { primary_image_path: '' },
                    { primary_image_path: 'https://example.com/gallery.png' },
                ],
            },
        }), ['https://example.com/gallery.png']);
    });

    it('returns an empty list for an invalid response', () => {
        assert.deepEqual(galleryImageUrlsFromResponse(undefined), []);
        assert.deepEqual(galleryImageUrlsFromResponse({ nodes: null }), []);
    });
});
