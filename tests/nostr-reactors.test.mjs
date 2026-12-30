/* Tests for assets/nostr-reactors.js
   Run: node tests/nostr-reactors.test.mjs */
import { createRequire } from 'node:module';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const reactors = require('../assets/nostr-reactors.js');
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

let pass = 0, fail = 0;
function ok(name, cond) { if (cond) pass++; else { fail++; console.log('  FAIL ' + name); } }
function eq(name, a, b) { const same = JSON.stringify(a) === JSON.stringify(b); ok(name + (same ? '' : ` -> ${JSON.stringify(a)}`), same); }

const NOTE = 'aa'.repeat(32);
const ALICE = '11'.repeat(32);
const BOB = '22'.repeat(32);
const RELAY = '33'.repeat(32);

eq('a like count id is recognised', reactors.kindFromId('metric-likes-' + NOTE), { kind: 'likes', id: NOTE });
eq('a zap count id is recognised', reactors.kindFromId('metric-zaps-' + NOTE), { kind: 'zaps', id: NOTE });
eq('a reply count is left alone', reactors.kindFromId('metric-replies-' + NOTE), null);

{
    const events = [
        { id: 'l1', kind: 7, pubkey: ALICE, content: '+', tags: [['e', NOTE]] },
        { id: 'l2', kind: 7, pubkey: BOB, content: '-', tags: [['e', NOTE]] },
        { id: 'l3', kind: 7, pubkey: BOB, content: '+', tags: [['e', NOTE]] },
        { id: 'd1', kind: 5, pubkey: BOB, tags: [['e', 'l3']] }
    ];
    eq('likes keep unique people and drop dislikes and deleted likes',
        reactors.collect(events, NOTE, 'likes').map(p => p.pubkey), [ALICE]);
}
{
    const events = [
        { id: 'r1', kind: 6, pubkey: ALICE, tags: [['e', NOTE]] },
        { id: 'r2', kind: 6, pubkey: ALICE, tags: [['e', NOTE]] },
        { id: 'r3', kind: 16, pubkey: BOB, tags: [['e', NOTE]] }
    ];
    eq('reposts are unique by author',
        reactors.collect(events, NOTE, 'reposts').map(p => p.pubkey).sort(), [ALICE, BOB].sort());
}
{
    const zap = {
        id: 'z1', kind: 9735, pubkey: RELAY, tags: [
            ['e', NOTE],
            ['description', JSON.stringify({ pubkey: ALICE, tags: [['amount', '21000']] })],
            ['bolt11', 'lnbc210n1pjqxyz']
        ]
    };
    eq('a zap is attributed to the sender, not the relay', reactors.zapSender(zap), ALICE);
    const rows = reactors.collect([zap], NOTE, 'zaps');
    eq('the zap list names the sender', rows.map(p => p.pubkey), [ALICE]);
}

for (const name of readdirSync(root).filter(f => f.endsWith('.html'))) {
    const src = readFileSync(join(root, name), 'utf8');
    if (src.indexOf('nostr-actions.js') === -1) continue;
    ok(name + ' loads the reactors module', src.indexOf('nostr-reactors.js') !== -1);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
