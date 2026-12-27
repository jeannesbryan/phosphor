/* Tests for assets/nostr-outbox.js (NIP-65 Relay List Metadata & Outbox/Inbox model).
   Run: node tests/nostr-outbox.test.mjs
   Pure: no browser, no network. */
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
const guard = require('../assets/nostr-guard.js');
const sets = require('../assets/nostr-sets.js');
globalThis.NostrGuard = guard;
globalThis.NostrSets = sets;

const outbox = require('../assets/nostr-outbox.js');
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

let pass = 0, fail = 0;
const out = [];
function ok(name, cond) { if (cond) { pass++; out.push('  ok   ' + name); } else { fail++; out.push('  FAIL ' + name); } }
function eq(name, got, want) {
    const g = JSON.stringify(got), w = JSON.stringify(want);
    if (g === w) { pass++; out.push('  ok   ' + name); }
    else { fail++; out.push('  FAIL ' + name + '\n         got  ' + g + '\n         want ' + w); }
}

const PK_ALICE = 'a'.repeat(64);
const PK_BOB   = 'b'.repeat(64);
const PK_CAROL = 'c'.repeat(64);
const SIG      = 'd'.repeat(128);

function make10002(pubkey, createdAt, tags, idChar = '1') {
    return {
        id: idChar.repeat(64),
        pubkey,
        created_at: createdAt,
        kind: 10002,
        tags,
        content: '',
        sig: SIG
    };
}

// -------------------------------------------------- 1. parseRelayList & URLs
{
    eq('trailing slash on bare origin is canonicalized',
        outbox.normalizeRelayUrl('wss://Relay.Damus.io/'), 'wss://relay.damus.io');
    eq('path on relay URL is preserved without trailing slash',
        outbox.normalizeRelayUrl('wss://relay.example.com/nostr/'), 'wss://relay.example.com/nostr');
    eq('private LAN or localhost is rejected for stranger events',
        outbox.normalizeRelayUrl('ws://localhost:7777', { allowLocal: false }), null);
    eq('localhost dev relay is allowed for the user\'s own config',
        outbox.normalizeRelayUrl('ws://localhost:7777/', { allowLocal: true }), 'ws://localhost:7777');

    const ev = make10002(PK_ALICE, 100, [
        ['r', 'wss://both.example.com/'],
        ['r', 'wss://write.example.com', 'write'],
        ['r', 'wss://read.example.com', 'read'],
        ['r', 'ws://192.168.1.1:7777'],
        ['r', 'javascript:alert(1)'],
        ['r', 'wss://split.example.com', 'read'],
        ['r', 'wss://split.example.com/', 'write'],
        ['r', 'wss://weird.example.com', 'unknown-marker']
    ]);
    const parsed = outbox.parseRelayList(ev);
    eq('write list has unmarked + write + upgraded both', parsed.write, [
        'wss://both.example.com',
        'wss://write.example.com',
        'wss://split.example.com'
    ]);
    eq('read list has unmarked + read + upgraded both', parsed.read, [
        'wss://both.example.com',
        'wss://read.example.com',
        'wss://split.example.com'
    ]);
    ok('unsafe and unknown-marker entries are dropped',
        !parsed.all.some(u => u.includes('192.168') || u.includes('weird')));
}

// -------------------------------------------------- 2. buildRelayListEvent
{
    const tpl = outbox.buildRelayListEvent([
        { url: 'wss://a.example.com/', mode: 'both' },
        { url: 'wss://b.example.com', mode: 'write' },
        { url: 'wss://c.example.com', mode: 'read' },
        { url: 'wss://a.example.com', mode: 'read' } // duplicate ignored
    ], { pubkey: PK_ALICE, prevCreatedAt: 5000, now: 5000 * 1000 });

    eq('kind is 10002', tpl.kind, 10002);
    eq('content is empty string per NIP-65', tpl.content, '');
    eq('created_at advances past prevCreatedAt', tpl.created_at, 5001);
    eq('tags follow NIP-65 marker spec', tpl.tags, [
        ['r', 'wss://a.example.com'],
        ['r', 'wss://b.example.com', 'write'],
        ['r', 'wss://c.example.com', 'read']
    ]);
}

// ------------------------------------- 3. pickExtraRelays & recipient pubkeys
{
    const bloated = make10002(PK_BOB, 200, Array.from({ length: 25 }, (_, i) => ['r', `wss://r${i}.example.com`, 'write']));
    const extras = outbox.pickExtraRelays(bloated, 'write', ['wss://r0.example.com/', 'wss://r1.example.com'], 4);
    eq('pickExtraRelays skips existing (ignoring trailing slash) and caps at 4', extras, [
        'wss://r2.example.com',
        'wss://r3.example.com',
        'wss://r4.example.com',
        'wss://r5.example.com'
    ]);

    const recips = outbox.extractRecipientPubkeys({
        pubkey: PK_ALICE,
        tags: [
            ['p', PK_ALICE], // self excluded
            ['p', PK_BOB],
            ['p', PK_BOB],   // duplicate
            ['p', 'not-a-hex-pubkey'],
            ['p', PK_CAROL]
        ]
    });
    eq('extractRecipientPubkeys keeps unique valid non-self recipients', recips, [PK_BOB, PK_CAROL]);
}

// ------------------------- 4. createOutbox: verify, lookup, expand & fanout
{
    const openedSockets = [];
    const indexerEvents = {};
    const okRelays = new Set(['wss://inbox-bob.example.com', 'wss://purplepag.es', 'wss://relay.nostr.net']);

    class FakeWS {
        constructor(url) {
            this.url = url;
            this.readyState = 0;
            this.sent = [];
            this.closed = false;
            openedSockets.push(this);
            setTimeout(() => {
                if (this.closed) return;
                this.readyState = 1;
                if (this.onopen) this.onopen();
            }, 1);
        }
        send(raw) {
            this.sent.push(JSON.parse(raw));
            const frame = JSON.parse(raw);
            if (frame[0] === 'REQ') {
                const sub = frame[1];
                const authors = (frame[2] && frame[2].authors) || [];
                setTimeout(() => {
                    authors.forEach(pk => {
                        const ev = (indexerEvents[this.url] || {})[pk];
                        if (ev && this.onmessage) this.onmessage({ data: JSON.stringify(['EVENT', sub, ev]) });
                    });
                    if (this.onmessage) this.onmessage({ data: JSON.stringify(['EOSE', sub, ['finish']]) });
                }, 2);
            } else if (frame[0] === 'EVENT') {
                const ev = frame[1];
                setTimeout(() => {
                    if (this.onmessage) {
                        this.onmessage({ data: JSON.stringify(['OK', ev.id, okRelays.has(this.url), '']) });
                    }
                }, 2);
            }
        }
        close() {
            if (this.closed) return;
            this.closed = true;
            this.readyState = 3;
            if (this.onclose) this.onclose();
        }
    }

    // Forged signature is rejected
    guard.setVerifier(() => false);
    const routerBad = outbox.createOutbox({ WebSocket: FakeWS, discoveryRelays: ['wss://purplepag.es'] });
    const badRes = await routerBad.absorb(make10002(PK_ALICE, 100, [['r', 'wss://evil.example.com']]));
    eq('unverified 10002 event is rejected', badRes, null);

    // Valid signatures accepted, newer wins over older
    guard.setVerifier(() => true);
    const router = outbox.createOutbox({
        WebSocket: FakeWS,
        discoveryRelays: ['wss://purplepag.es'],
        lookupTimeoutMs: 500,
        fanoutTimeoutMs: 500
    });

    await router.absorb(make10002(PK_ALICE, 200, [['r', 'wss://alice-new.example.com', 'write']], '2'));
    await router.absorb(make10002(PK_ALICE, 100, [['r', 'wss://alice-old.example.com', 'write']], '3'));
    eq('older 10002 cannot roll back newer 10002', router.getCached(PK_ALICE).write, ['wss://alice-new.example.com']);

    // Lookup Bob's 10002 from discovery indexer + expand outbox write relays
    indexerEvents['wss://purplepag.es'] = {
        [PK_BOB]: make10002(PK_BOB, 300, [
            ['r', 'wss://outbox-bob.example.com', 'write'],
            ['r', 'wss://inbox-bob.example.com', 'read'],
            ['r', 'wss://already.example.com', 'write']
        ], '4')
    };
    openedSockets.length = 0;
    const expanded = await router.expandRelays(PK_BOB, {
        direction: 'write',
        existingUrls: ['wss://already.example.com/']
    });
    eq('expandRelays opens only missing write relays of target author',
        expanded.map(x => x.url), ['wss://outbox-bob.example.com']);
    const discSock = openedSockets.find(s => s.url === 'wss://purplepag.es');
    ok('one-shot discovery indexer socket sent CLOSE and closed on EOSE',
        discSock && discSock.closed && discSock.sent.some(f => f[0] === 'CLOSE'));

    // Fanout reply mentioning Bob -> delivers to Bob's READ (inbox) relay + Alice's own WRITE relay
    openedSockets.length = 0;
    const signedReply = {
        id: '9'.repeat(64),
        pubkey: PK_ALICE,
        created_at: 400,
        kind: 1,
        tags: [['p', PK_BOB], ['e', '8'.repeat(64), '', 'root']],
        content: 'hello bob',
        sig: SIG
    };
    const fanRes = await router.fanout(signedReply, { alreadyUrls: ['wss://alice-new.example.com'] });
    eq('fanout targets Bob\'s NIP-65 read (inbox) relay', fanRes.relays, ['wss://inbox-bob.example.com']);
    eq('fanout records relay OK acceptance', fanRes.accepted, ['wss://inbox-bob.example.com']);
    ok('all temporary fanout sockets are closed afterwards', openedSockets.every(s => s.closed));

    // Fanout kind 10002 -> spreads to discovery indexers (NIP-65 Discoverability)
    const signed10002 = make10002(PK_ALICE, 500, [['r', 'wss://alice-new.example.com']], '5');
    const spreadRes = await router.fanout(signed10002, { alreadyUrls: ['wss://alice-new.example.com'] });
    eq('kind 10002 is spread to discovery indexers per NIP-65', spreadRes.accepted, ['wss://purplepag.es']);

    await router.absorb(make10002(PK_CAROL, 310, [['r', 'wss://outbox-carol.example.com', 'write']], '6'));
    const opened = [];
    const many = await router.expandAuthors([PK_BOB, PK_CAROL], {
        direction: 'write',
        existingUrls: ['wss://already.example.com/'],
        connect: (url) => { opened.push(url); return { url }; }
    });
    eq('expandAuthors opens a followed author write relay that is not already connected',
        opened, ['wss://outbox-carol.example.com']);
    ok('expandAuthors returns the sockets it opened',
        many.some(x => x.url === 'wss://outbox-carol.example.com'));

    const locked = [];
    const retryRouter = outbox.createOutbox({ WebSocket: FakeWS, discoveryRelays: ['wss://purplepag.es'] });
    await retryRouter.absorb(make10002(PK_CAROL, 310, [['r', 'wss://retry-carol.example.com', 'write']], '7'));
    await retryRouter.expandRelays(PK_CAROL, {
        direction: 'write',
        existingUrls: [],
        connect: () => null
    });
    await retryRouter.expandRelays(PK_CAROL, {
        direction: 'write',
        existingUrls: [],
        connect: (url) => { locked.push(url); return { url }; }
    });
    eq('a refused connect does not lock that relay out of a later try',
        locked, ['wss://retry-carol.example.com']);

    guard.setVerifier(null);
}

// -------------------------------------------------- 5. page wiring
for (const p of ['index.html', 'profile.html', 'thread.html', 'notes.html', 'compose.html']) {
    const src = readFileSync(join(root, p), 'utf8');
    ok(p + ': loads nostr-outbox.js', /<script src="\/assets\/nostr-outbox\.js\?v=[^"]+"><\/script>/.test(src));
    ok(p + ': initializes outboxRouter', /NostrOutbox\.createOutbox\(/.test(src));
    ok(p + ': renders NIP-65 modal through NostrOutbox.renderRelayModal', /NostrOutbox\.renderRelayModal\(/.test(src));
    ok(p + ': fans out published events to NIP-65 inbox/outbox relays', /outboxRouter\.fanout\(signedEvent/.test(src));
}
ok('profile.html expands target author write relays (outbox)',
    /expandTargetOutbox\(\)/.test(readFileSync(join(root, 'profile.html'), 'utf8')));
ok('thread.html expands thread author relays',
    /expandThreadAuthorRelays\(ev\.pubkey\)/.test(readFileSync(join(root, 'thread.html'), 'utf8')));
ok('notes.html expands article author relays',
    /expandArticleAuthorRelays\(/.test(readFileSync(join(root, 'notes.html'), 'utf8')));
ok('index.html reads followed authors from their write relays',
    /expandAuthors\(authors/.test(readFileSync(join(root, 'index.html'), 'utf8'))
    && /connectFollowingOutboxRelay/.test(readFileSync(join(root, 'index.html'), 'utf8')));
ok('notifications.html reads followed authors from their write relays',
    /expandAuthors\(authors/.test(readFileSync(join(root, 'notifications.html'), 'utf8'))
    && /connectNotifOutboxRelay/.test(readFileSync(join(root, 'notifications.html'), 'utf8')));
ok('thread.html reads followed authors from their write relays',
    /expandAuthors\(authors/.test(readFileSync(join(root, 'thread.html'), 'utf8')));

console.log(out.join('\n'));
console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
