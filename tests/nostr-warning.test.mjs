/* Tests for assets/nostr-warning.js
   Run: node tests/nostr-warning.test.mjs */
import { createRequire } from 'node:module';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const warning = require('../assets/nostr-warning.js');
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

let pass = 0, fail = 0;
function ok(name, cond) { if (cond) pass++; else { fail++; console.log('  FAIL ' + name); } }
function eq(name, a, b) { const same = JSON.stringify(a) === JSON.stringify(b); ok(name + (same ? '' : ` -> ${JSON.stringify(a)}`), same); }

eq('an empty reason falls back to NSFW', warning.cleanReason(''), 'NSFW');
eq('whitespace is collapsed', warning.cleanReason('  plot   spoilers  '), 'plot spoilers');
eq('a long reason is cut', warning.cleanReason('x'.repeat(100)).length, 80);
eq('an unchecked box writes no tag', warning.warningTag(false, 'spoilers'), null);
eq('a checked box keeps the author reason', warning.warningTag(true, 'spoilers'), ['content-warning', 'spoilers']);
eq('a checked box with no reason writes NSFW', warning.warningTag(true, '  '), ['content-warning', 'NSFW']);

eq('attach replaces an old warning and keeps other tags',
    warning.attachTags([['client', 'Phosphor'], ['content-warning', 'NSFW']], true, 'flashing lights'),
    [['client', 'Phosphor'], ['content-warning', 'flashing lights']]);
eq('unchecking removes the warning tag',
    warning.attachTags([['content-warning', 'spoilers'], ['t', 'nostr']], false, 'spoilers'),
    [['t', 'nostr']]);

{
    const ev = { tags: [['content-warning', 'spoilers']] };
    eq('the reader sees the author reason', warning.warningOf(ev).reason, 'spoilers');
    ok('a warned note is marked', warning.warningOf(ev).isNSFW);
}

for (const name of readdirSync(root).filter(f => f.endsWith('.html'))) {
    const src = readFileSync(join(root, name), 'utf8');
    if (src.indexOf('nostr-actions.js') === -1) continue;
    ok(name + ' loads the warning module', src.indexOf('nostr-warning.js') !== -1);
}

const index = readFileSync(join(root, 'index.html'), 'utf8');
ok('the timeline composer can write a custom reason', index.indexOf('id="cwReason"') !== -1);
ok('publishing a note attaches the warning', /NostrWarning\.attach\(rawEvent/.test(index));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
