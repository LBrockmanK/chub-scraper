import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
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
            const path = fileURLToPath(new URL(file, ROOT));
            assert.ok(existsSync(path) && statSync(path).isFile(), `${file} is named by the manifest and is not a file`);
        }
    });

    it('the README describes the manifest and every module at the repository root', () => {
        // An item ends at its first blank line: a later paragraph is not its description.
        const items = readmeSection('Files').split(/^- /m).slice(1).map(item => item.split(/\n\s*\n/)[0]);
        const modules = readdirSync(ROOT).filter(name => name.endsWith('.js'));
        assert.ok(modules.length > 0, 'no module found at the repository root');
        for (const name of ['manifest.json', ...modules]) {
            const item = items.find(text => text.startsWith(`\`${name}\``));
            assert.ok(item, `the Files section has no item for ${name}`);
            // Split at white space, so a file name such as `avif.js` is one word.
            const words = item.slice(name.length + 2).split(/\s+/).filter(word => /[A-Za-z]/.test(word));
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
        // Each text index.js writes to the button's tooltip, except the disabled state's.
        const assignments = /(classList\.add\((['"])disabled\2\);\s*)?btn\.title\s*=\s*(['"`])(.*?)\3;/g;
        const idle = [...read('index.js').matchAll(assignments)]
            .filter(match => !match[1])
            .map(match => match[4]);
        assert.equal(idle.length, 2, 'index.js no longer assigns the idle tooltip twice');
        const use = readmeSection('Use');
        for (const tooltip of idle) {
            assert.ok(use.includes(`"${tooltip}"`), `the README does not quote the tooltip "${tooltip}"`);
        }
    });

    it('the README names the CORS proxy setting and the test command', () => {
        assert.ok(readmeSection('CORS proxy').includes('enableCorsProxy'), 'the README does not name the setting');
        assert.ok(read('index.js').includes('enableCorsProxy'), 'index.js no longer names the setting');
        assert.ok(readmeSection('Tests').includes('`node --test`'), 'the README does not give the test command');
    });
});
