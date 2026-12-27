/* Tests for assets/nostr-sets.js, and for the bookmark page that uses it.
   Run: node tests/nostr-sets.test.mjs

   The bug these guard against was measured in a browser: injecting a newer
   liked-songs set made bookmark.html show "Bookmark list is empty" while the real
   bookmark set was still on the relay and untouched. */
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
const sets = require('../assets/nostr-sets.js');
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

let pass = 0, fail = 0;
const out = [];
function ok(name, cond) { if (cond) { pass++; out.push('  ok   ' + name); } else { fail++; out.push('  FAIL ' + name); } }
function eq(name, got, want) {
    const g = JSON.stringify(got), w = JSON.stringify(want);
    if (g === w) { pass++; out.push('  ok   ' + name); }
    else { fail++; out.push('  FAIL ' + name + '\n         got  ' + g + '\n         want ' + w); }
}
const setEv = (d, createdAt, etags) => ({
    kind: 30003, pubkey: 'p', created_at: createdAt, content: '',
    tags: (d === undefined ? [] : [['d', d]]).concat((etags || []).map(id => ['e', id]))
});

// --------------------------------------------------------------- setName
eq('the bookmark set is named', sets.setName(setEv('bookmark', 1)), 'bookmark');
eq('the liked-songs set is named', sets.setName(setEv('liked-songs', 1)), 'liked-songs');
eq('the liked-albums set is named', sets.setName(setEv('liked-albums', 1)), 'liked-albums');
/* Missing d must not be treated as "not a set": older clients omit it, and refusing
   those would hide a real list. The wrong failure is the one that loses data. */
eq('a missing d tag defaults to bookmark', sets.setName(setEv(undefined, 1)), 'bookmark');
eq('an empty d tag defaults to bookmark', sets.setName(setEv('', 1)), 'bookmark');
eq('a whitespace d tag defaults to bookmark', sets.setName(setEv('   ', 1)), 'bookmark');
eq('the d tag is trimmed', sets.setName(setEv('  bookmark  ', 1)), 'bookmark');
eq('a non-set kind has no set name', sets.setName({ kind: 1, tags: [['d', 'x']] }), null);
eq('null is not a set', sets.setName(null), null);
eq('an event with no tags array is bookmark', sets.setName({ kind: 30003 }), 'bookmark');
eq('a malformed tag is skipped', sets.setName({ kind: 30003, tags: ['junk', ['d', 'liked-songs']] }), 'liked-songs');

// ------------------------------------------------------------- belongsTo
ok('the bookmark set belongs to bookmark', sets.belongsTo(setEv('bookmark', 1), 'bookmark'));
ok('liked-songs does NOT belong to bookmark', !sets.belongsTo(setEv('liked-songs', 1), 'bookmark'));
ok('belongsTo defaults to bookmark', sets.belongsTo(setEv('bookmark', 1)));
ok('a different kind never belongs', !sets.belongsTo({ kind: 1, tags: [['d', 'bookmark']] }, 'bookmark'));

// -------------------------------------------------------------- newestOf
{
    /* THE BUG, stated as a test: a newer event from another set must not win. */
    const events = [
        setEv('bookmark', 100, ['a'.repeat(64)]),
        setEv('liked-songs', 200, []),          // newer, different set, no e-tags
        setEv('liked-albums', 150, [])
    ];
    const chosen = sets.newestOf(events, 'bookmark');
    ok('the bookmark set wins even though another set is newer', chosen !== null);
    eq('and it is the bookmark one', sets.setName(chosen), 'bookmark');
    eq('with its bookmarked id intact', sets.bookmarkedIds(chosen), ['a'.repeat(64)]);
}
{
    // between two events of the SAME set, the newest wins
    const events = [setEv('bookmark', 100, ['a'.repeat(64)]), setEv('bookmark', 300, ['b'.repeat(64)])];
    eq('the newest of the same set wins', sets.bookmarkedIds(sets.newestOf(events, 'bookmark')), ['b'.repeat(64)]);
}
{
    const events = [setEv('liked-songs', 500, [])];
    eq('no bookmark set at all yields null', sets.newestOf(events, 'bookmark'), null);
}
eq('an empty list yields null', sets.newestOf([], 'bookmark'), null);
eq('null yields null', sets.newestOf(null, 'bookmark'), null);

// ----------------------------------------------------------------- names
eq('every set name is listed', sets.names([
    setEv('bookmark', 1), setEv('liked-songs', 2), setEv('liked-albums', 3)
]), ['bookmark', 'liked-albums', 'liked-songs']);
eq('duplicates collapse', sets.names([setEv('bookmark', 1), setEv('bookmark', 2)]), ['bookmark']);
eq('no sets means no names', sets.names([]), []);
eq('non-set events are ignored', sets.names([{ kind: 1, tags: [] }]), []);

// --------------------------------------------------------- bookmarkedIds
eq('e-tags become the id list', sets.bookmarkedIds(setEv('bookmark', 1, ['x', 'y'])), ['x', 'y']);
eq('a set with no e-tags is empty', sets.bookmarkedIds(setEv('liked-songs', 1)), []);
eq('empty id strings are skipped', sets.bookmarkedIds({ kind: 30003, tags: [['e', ''], ['e', 'ok']] }), ['ok']);
eq('null yields an empty list', sets.bookmarkedIds(null), []);

// --------------------------------------------------- bookmark.html is wired
{
    const src = readFileSync(join(root, 'bookmark.html'), 'utf8');
    ok('the page loads the sets module',
        /<script src="\/assets\/nostr-sets\.js\?v=[^"]+"><\/script>/.test(src));
    /* The guard itself: isBookmarkList accepts kind 10003 and kind 30003/bookmark,
       while rejecting liked-songs and other 30003 sets. */
    ok('the page filters incoming bookmark events through NostrSets.isBookmarkList',
        /NostrSets\.isBookmarkList\(ev\)/.test(src));
    ok('the page absorbs bookmark lists through myBookmarkStore',
        /myBookmarkStore\.absorb\(ev,\s*currentUserPubkey\)/.test(src));
}

// ---------------------------------------------------------------- isNewer
{
    const a = { id: 'b'.repeat(64), created_at: 100 };
    ok('anything beats nothing', sets.isNewer(a, null));
    ok('nothing never wins', !sets.isNewer(null, a));
    ok('a later created_at wins', sets.isNewer({ id: 'c'.repeat(64), created_at: 101 }, a));
    ok('an earlier one loses', !sets.isNewer({ id: '0'.repeat(64), created_at: 99 }, a));
    ok('on a tie the lower id wins (NIP-01)', sets.isNewer({ id: 'a'.repeat(64), created_at: 100 }, a));
    ok('on a tie the higher id loses, whatever arrived last', !sets.isNewer({ id: 'c'.repeat(64), created_at: 100 }, a));
    ok('the same event is not newer than itself', !sets.isNewer(a, a));
}

// --------------------------------------------------------------- editList
{
    const ID = 'a'.repeat(64), OLD = 'b'.repeat(64);
    const prev = {
        kind: 30003, created_at: 1000,
        content: 'nip04-encrypted-private-items?iv=xyz',
        tags: [['d', 'bookmark'], ['e', OLD, 'wss://r'], ['t', 'nostr'], ['a', '30023:pk:slug'], ['word', 'spam'], ['d', 'stray']]
    };
    const added = sets.editList(prev, { kind: 30003, d: 'bookmark', tag: 'e', value: ID, add: true, now: 5000 * 1000 });
    eq('the encrypted private part is kept', added.content, prev.content);
    eq('exactly one d tag, first', added.tags.filter(t => t[0] === 'd'), [['d', 'bookmark']]);
    eq('and it comes first', added.tags[0], ['d', 'bookmark']);
    ok('the other entries survive with their extra fields',
        added.tags.some(t => t[0] === 'e' && t[1] === OLD && t[2] === 'wss://r')
        && added.tags.some(t => t[0] === 't') && added.tags.some(t => t[0] === 'a') && added.tags.some(t => t[0] === 'word'));
    ok('the new id is added', added.tags.some(t => t[0] === 'e' && t[1] === ID));
    eq('it reports what it did', added.added, true);
    eq('created_at is now', added.created_at, 5000);

    const removed = sets.editList({ ...prev, tags: added.tags }, { kind: 30003, d: 'bookmark', tag: 'e', value: ID, add: false, now: 5000 * 1000 });
    ok('removing drops only that id', !removed.tags.some(t => t[0] === 'e' && t[1] === ID) && removed.tags.some(t => t[1] === OLD));
    eq('removing keeps the content too', removed.content, prev.content);

    const toggled = sets.editList(prev, { kind: 30003, d: 'bookmark', tag: 'e', value: OLD, now: 5000 * 1000 });
    eq('with no add flag it toggles an existing entry off', toggled.added, false);

    const sameSecond = sets.editList({ ...prev, created_at: 5000 }, { kind: 30003, d: 'bookmark', tag: 'e', value: ID, add: true, now: 5000 * 1000 });
    eq('a second edit in the same second still moves created_at forward', sameSecond.created_at, 5001);

    const fresh = sets.editList(null, { kind: 30003, d: 'bookmark', tag: 'e', value: ID, add: true, now: 1000 });
    eq('from nothing: d plus the item', fresh.tags, [['d', 'bookmark'], ['e', ID]]);
    eq('from nothing: empty content', fresh.content, '');

    const contacts = { kind: 3, created_at: 1, content: '{"wss://r":{"read":true}}', tags: [['p', OLD, 'wss://r', 'alice']] };
    const follow = sets.editList(contacts, { kind: 3, tag: 'p', value: ID, add: true });
    ok('a kind 3 keeps relay hints and petnames', follow.tags.some(t => t[1] === OLD && t[3] === 'alice'));
    eq('a kind 3 keeps its content', follow.content, contacts.content);
    ok('a kind 3 gets no d tag', !follow.tags.some(t => t[0] === 'd'));
}

// ------------------------------------------------------------------ gate
{
    let t = 0;
    const g = sets.createGate({ now: () => t, fallbackMs: 1000 });
    ok('nothing is ready before any relay answered', !g.ready('bookmarks') && !g.ready('contacts'));
    g.eose('posts-123');
    ok('an unrelated EOSE opens nothing', !g.ready('bookmarks'));
    g.eose('my-bookmarks-0.123');
    ok('the bookmark EOSE opens bookmarks', g.ready('bookmarks'));
    ok('but not contacts', !g.ready('contacts'));
    g.eose('my-bkmrk-wss://r');
    g.eose('my-mute-x');
    ok('the mute EOSE opens mutes', g.ready('mutes'));
    const g2 = sets.createGate({ now: () => t, fallbackMs: 1000 });
    g2.eose('my-data');
    ok('index.html\'s combined sub opens bookmarks and contacts', g2.ready('bookmarks') && g2.ready('contacts'));
    const g3 = sets.createGate({ now: () => t, fallbackMs: 1000 });
    t = 999; ok('still closed just before the fallback', !g3.ready('contacts'));
    t = 1000; ok('opens at the fallback when no relay answers', g3.ready('contacts'));

    // NIP-67 EOSE completeness & auth hints
    t = 0;
    const g4 = sets.createGate({ now: () => t, fallbackMs: 1000 });
    g4.eose('my-bookmarks-1', ['auth', 'finish']);
    ok('NIP-67 ["auth"] hint holds the gate so an auth-gated list is not overwritten', !g4.ready('bookmarks'));
    ok('and reports needsAuth while waiting', g4.needsAuth('bookmarks'));
    g4.eose('my-bookmarks-2', ['finish']);
    ok('a clean ["finish"] EOSE from another relay opens the gate', g4.ready('bookmarks'));
    ok('needsAuth clears once a clean list response arrives', !g4.needsAuth('bookmarks'));
    ok('isComplete records the NIP-67 ["finish"] hint', g4.isComplete('bookmarks'));

    const g5 = sets.createGate({ now: () => t, fallbackMs: 1000 });
    g5.eose('my-contacts-1', ['unknown-future-hint']);
    ok('NIP-67 unknown hint values are ignored without error and open normally', g5.ready('contacts') && !g5.isComplete('contacts'));
}

// ------------------------------------ NIP-51 kind 10003 migration & a-tags
{
    const PK = 'a'.repeat(64);
    const ID_A = '1'.repeat(64), ID_B = '2'.repeat(64), ID_C = '3'.repeat(64);
    ok('isBookmarkList accepts kind 10003', sets.isBookmarkList({ kind: 10003, tags: [] }));
    ok('isBookmarkList accepts legacy 30003/bookmark', sets.isBookmarkList(setEv('bookmark', 10, [ID_A])));
    ok('isBookmarkList rejects 30003/liked-songs', !sets.isBookmarkList(setEv('liked-songs', 10, [ID_A])));
    ok('isBookmarkList rejects kind 1', !sets.isBookmarkList({ kind: 1, tags: [] }));

    // bookmarkedAddresses (`a` tags for NIP-23 long-form articles, including colons in d-tag)
    const addrs = sets.bookmarkedAddresses({
        kind: 10003,
        tags: [
            ['a', `30023:${PK}:my:colon:slug`],
            ['a', `30023:${PK}:my:colon:slug`], // duplicate
            ['a', `30023:nothex:slug`],
            ['a', `30023:${PK}:`],
            ['a', `1:${PK}:slug`]
        ]
    });
    eq('valid 30023 a-tag is parsed and deduplicated (preserving colons in d)', addrs, [
        { kind: 30023, pubkey: PK, d: 'my:colon:slug', raw: `30023:${PK}:my:colon:slug` }
    ]);

    // Store migration: legacy 30003 -> edits produce kind 10003 with no d-tag
    const store = sets.createBookmarkStore();
    const legacy = {
        id: 'f'.repeat(64), kind: 30003, pubkey: PK, created_at: 100,
        content: 'nip44-private-blob',
        tags: [['d', 'bookmark'], ['e', ID_A, 'wss://r.example'], ['a', `30023:${PK}:post-1`], ['t', 'nostr']]
    };
    const r1 = store.absorb(legacy, PK);
    ok('legacy 30003 is absorbed when no 10003 exists', r1.accepted && r1.changed);
    eq('legacy e-tags are exposed', r1.ids, [ID_A]);
    eq('legacy a-tags are exposed', r1.addresses.length, 1);

    const mig = store.edit({ tag: 'e', value: ID_B, add: true, now: 200 * 1000 });
    eq('migrated edit writes kind 10003', mig.kind, 10003);
    ok('migrated 10003 carries NO d tag', !mig.tags.some(t => t[0] === 'd'));
    ok('migrated 10003 keeps legacy e, a, t tags and relay hints',
        mig.tags.some(t => t[0] === 'e' && t[1] === ID_A && t[2] === 'wss://r.example')
        && mig.tags.some(t => t[0] === 'a' && t[1] === `30023:${PK}:post-1`)
        && mig.tags.some(t => t[0] === 't' && t[1] === 'nostr')
        && mig.tags.some(t => t[0] === 'e' && t[1] === ID_B));
    eq('migrated 10003 keeps encrypted content', mig.content, 'nip44-private-blob');

    // Zombie prevention: once 10003 is newer (e.g. item A removed at t=300), an older 30003 arriving later must NOT bring A back
    const store2 = sets.createBookmarkStore();
    const newer10003 = { id: 'e'.repeat(64), kind: 10003, pubkey: PK, created_at: 300, content: '', tags: [['e', ID_B]] };
    store2.absorb(newer10003, PK);
    const staleRes = store2.absorb(legacy, PK); // legacy at t=100 has ID_A
    ok('older 30003 arriving after newer 10003 does not alter effective bookmarks', !staleRes.changed);
    eq('unbookmarked ID_A stays gone (no zombie bookmark)', store2.ids(), [ID_B]);

    // Reverse arrival order: legacy 30003 arrives first, then newer 10003 arrives
    const store3 = sets.createBookmarkStore();
    store3.absorb(legacy, PK);
    const upRes = store3.absorb(newer10003, PK);
    ok('newer 10003 arriving after legacy 30003 updates the view', upRes.changed);
    eq('authoritative 10003 replaces stale 30003 items', store3.ids(), [ID_B]);

    // Cross-client pre-migration: 10003 at t=100 [ID_C], then older Phosphor wrote 30003 at t=250 [ID_A]
    const store4 = sets.createBookmarkStore();
    store4.absorb({ id: 'd'.repeat(64), kind: 10003, pubkey: PK, created_at: 100, content: '', tags: [['e', ID_C]] }, PK);
    store4.absorb({ id: 'c'.repeat(64), kind: 30003, pubkey: PK, created_at: 250, content: '', tags: [['d', 'bookmark'], ['e', ID_A]] }, PK);
    eq('when 30003 is newer than 10003, both lists merge without loss', store4.ids(), [ID_C, ID_A]);
    const nextEdit = store4.edit({ tag: 'e', value: ID_A, add: false, now: 250 * 1000 });
    eq('edit advances created_at strictly past BOTH previous events', nextEdit.created_at, 251);
    eq('and removes the requested item cleanly', nextEdit.tags, [['e', ID_C]]);
}

// --------------------------------------------------------- pages are wired
for (const p of ['index.html', 'profile.html', 'thread.html', 'notes.html', 'bookmark.html', 'relay.html']) {
    const src = readFileSync(join(root, p), 'utf8');
    ok(p + ': loads the sets module', /<script src="\/assets\/nostr-sets\.js\?v=[^"]+"><\/script>/.test(src));
    ok(p + ': feeds EOSE + NIP-67 hints to the gate', /NostrSets\.gate\.eose\((data|d)\[1\],\s*(data|d)\[2\]\)/.test(src));
    ok(p + ': requests both NIP-51 kind 10003 and legacy 30003', /kinds"?\s*:\s*\[[^\]]*\b10003\b[^\]]*\b30003\b/.test(src));
    ok(p + ': toggleBookmark waits for the list', /NostrSets\.gate\.ready\('bookmarks'\)/.test(src));
    ok(p + ': toggleBookmark publishes standard kind 10003 via myBookmarkStore',
        /myBookmarkStore\.edit\(/.test(src) && /kind:\s*NostrSets\.KIND_BOOKMARKS/.test(src));
    ok(p + ': no list is published with an empty content by hand', src.indexOf('kind: 30003, created_at: Math.floor(Date.now() / 1000), tags: tags, content: ""') === -1);
    ok(p + ': bookmark events are filtered via NostrSets.isBookmarkList', /NostrSets\.isBookmarkList\((ev|d\[2\])\)/.test(src));
}
{
    const prof = readFileSync(join(root, 'profile.html'), 'utf8');
    ok('profile.html: follow waits for the contact list', /NostrSets\.gate\.ready\('contacts'\)/.test(prof));
    ok('profile.html: mute waits for the mute list', /NostrSets\.gate\.ready\('mutes'\)/.test(prof));
    ok('profile.html: follow keeps the rest of the kind 3', /NostrSets\.editList\(myContactEvent, \{ kind: 3, tag: 'p'/.test(prof));
    ok('profile.html: mute keeps the rest of the kind 10000', /NostrSets\.editList\(myMuteEvent, \{ kind: 10000, tag: 'p'/.test(prof));
    ok('profile.html: an older contact list cannot replace a newer one', /NostrSets\.isNewer\(ev, myContactEvent\)/.test(prof));
    const idx = readFileSync(join(root, 'index.html'), 'utf8');
    ok('index.html: the contact list replaces the following set instead of growing it',
        /myFollowing\.clear\(\); next\.forEach\(pk => myFollowing\.add\(pk\)\)/.test(idx));
}

{
    const pin = { kind: 10001, pubkey: 'p', created_at: 1, tags: [['e', 'a'.repeat(64)], ['e', 'b'.repeat(64)], ['p', 'x']], content: '' };
    eq('pin list ids come from e tags', sets.pinnedIds(pin), ['a'.repeat(64), 'b'.repeat(64)]);
    eq('a non-pin event yields no pins', sets.pinnedIds({ kind: 1, tags: [['e', 'a'.repeat(64)]] }), []);
}

console.log(out.join('\n'));
console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
