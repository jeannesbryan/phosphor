/* Tests for assets/nostr-mute.js
   Run: node tests/nostr-mute.test.mjs */
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const mute = require('../assets/nostr-mute.js');

let pass = 0, fail = 0;
const out = [];
function ok(name, cond) { if (cond) { pass++; out.push('  ok   ' + name); } else { fail++; out.push('  FAIL ' + name); } }
function eq(name, got, want) {
    const g = JSON.stringify(got), w = JSON.stringify(want);
    if (g === w) { pass++; out.push('  ok   ' + name); }
    else { fail++; out.push('  FAIL ' + name + '\n         got  ' + g + '\n         want ' + w); }
}

const PK = 'aa'.repeat(32);
const OTHER = 'bb'.repeat(32);
const NOTE = 'cc'.repeat(32);

const list = {
    kind: 10000,
    pubkey: PK,
    created_at: 10,
    id: '11'.repeat(32),
    tags: [
        ['p', OTHER],
        ['word', 'SpamOffer'],
        ['t', 'Nasty'],
        ['e', NOTE]
    ],
    content: ''
};

{
    const state = mute.parse(list);
    eq('pubkeys are collected', state.pubkeys, [OTHER]);
    eq('words are lowercased', state.words, ['spamoffer']);
    eq('hashtags are lowercased', state.hashtags, ['nasty']);
    eq('threads are collected', state.threads, [NOTE]);
}

ok('a muted pubkey is hidden', mute.shouldHide({ pubkey: OTHER, content: 'hi', tags: [] }, mute.parse(list)));
ok('a muted word is hidden regardless of case', mute.shouldHide({ pubkey: PK, content: 'buy SPAMOFFER now', tags: [] }, mute.parse(list)));
ok('a muted hashtag in content is hidden', mute.shouldHide({ pubkey: PK, content: 'hello #nasty', tags: [] }, mute.parse(list)));
ok('a muted hashtag in a t tag is hidden', mute.shouldHide({ pubkey: PK, content: 'hello', tags: [['t', 'nasty']] }, mute.parse(list)));
ok('a muted thread reply is hidden', mute.shouldHide({ id: 'dd'.repeat(32), pubkey: PK, content: 're', tags: [['e', NOTE]] }, mute.parse(list)));
ok('an unrelated note stays visible', !mute.shouldHide({ pubkey: PK, content: 'hello nostr', tags: [['t', 'nostr']] }, mute.parse(list)));

{
    const store = mute.createStore();
    const first = store.absorb(list, PK);
    ok('the owner list is absorbed', first.accepted);
    const older = store.absorb(Object.assign({}, list, { created_at: 9, tags: [] }), PK);
    ok('an older list cannot replace a newer one', !older.accepted);
    ok('the muted pubkey is still hidden after the older event', store.shouldHide({ pubkey: OTHER, content: '', tags: [] }));
}

console.log(out.join('\n'));
console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
