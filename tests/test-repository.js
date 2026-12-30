import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = new URL('../', import.meta.url);
const read = (name) => readFileSync(new URL(name, ROOT), 'utf8');

/** The text under a second-level README heading, up to the next one. */
function readmeSection(title) {
    const section = read('README.md')
        .split(/^## /m)
        .slice(1)
        .find(part => part.split('\n', 1)[0].trim() === title);
    assert.ok(section, `README.md has no "${title}" section`);
    return section.slice(section.indexOf('\n') + 1);
}

describe('repository', () => {
    it('every file the manifest names exists', () => {
        const manifest = JSON.parse(read('manifest.json'));
        const named = [manifest.js, manifest.css].filter(Boolean);
        assert.ok(named.length > 0, 'the manifest names no file');
        for (const file of named) {
            assert.ok(existsSync(fileURLToPath(new URL(file, ROOT))), `${file} is named by the manifest and missing`);
        }
    });

    it('the README describes the manifest and every module at the repository root', () => {
        const items = readmeSection('Files').split(/^- /m).slice(1);
        const modules = readdirSync(ROOT).filter(name => name.endsWith('.js'));
        assert.ok(modules.length > 0, 'no module found at the repository root');
        for (const name of ['manifest.json', ...modules]) {
            const item = items.find(text => text.startsWith(`\`${name}\``));
            assert.ok(item, `the Files section has no item for ${name}`);
            const words = item.slice(name.length + 2).match(/[A-Za-z]+/g) ?? [];
            assert.ok(words.length >= 5, `the item for ${name} does not describe it`);
        }
    });

    it('the install section of the README gives the repository address', () => {
        const install = readmeSection('Install');
        const addresses = (install.match(/https:\/\/[^\s`<>()]+/g) ?? []).map(url => url.replace(/[.,;:]+$/, ''));
        assert.ok(addresses.some(url => url.endsWith('/chub-scraper')), 'no https address of the repository');
        assert.ok(install.includes('manifest.json'), 'the section does not name manifest.json');
    });

    it('the use section of the README quotes the tooltip of the button', () => {
        const tooltip = 'Fetch images from Chub.ai';
        assert.ok(readmeSection('Use').includes(tooltip), 'the README does not quote the tooltip');
        assert.ok(read('index.js').includes(tooltip), 'index.js no longer holds the quoted tooltip');
    });

    it('the README names the CORS proxy setting and the test command', () => {
        assert.ok(readmeSection('CORS proxy').includes('enableCorsProxy'), 'the README does not name the setting');
        assert.ok(read('index.js').includes('enableCorsProxy'), 'index.js no longer names the setting');
        assert.ok(readmeSection('Tests').includes('node --test'), 'the README does not give the test command');
    });
});
