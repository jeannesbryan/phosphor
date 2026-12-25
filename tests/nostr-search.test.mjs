/* Tests for assets/nostr-search.js + NIP-50 wiring in index.html & relay.html.
   Run: node tests/nostr-search.test.mjs */
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';

const require = createRequire(import.meta.url);
const root = new URL('../', import.meta.url);

globalThis.window = globalThis;
const guard = require('../assets/nostr-guard.js');
const sets = require('../assets/nostr-sets.js');
const util = require('../assets/nostr-util.js');
const card = require('../assets/nostr-card.js');
const outbox = require('../assets/nostr-outbox.js');
globalThis.NostrGuard = guard;
globalThis.NostrSets = sets;
globalThis.NostrUtil = util;
globalThis.NostrCard = card;
globalThis.NostrOutbox = outbox;
globalThis.NostrPulseEvent = { isExpired: () => false, describe: () => ({ isPulse: false, hasExpiration: false, label: '' }) };
globalThis.NostrMediaEvent = { isMedia: () => false, eventType: () => 'note', mediaHtml: () => '', title: () => '', caption: () => '', badge: () => '' };
globalThis.NostrNote = {
    shouldHideNote: () => false,
    renderContentText: (t) => String(t),
    isReply: () => false,
    upgradeLinks: () => {},
    mountQuotes: () => {},
    fetchEventById: () => Promise.resolve(null)
};
globalThis.NostrEmbed = { upgrade: () => {}, assembleMedia: (t) => ({ html: '', text: t }) };
globalThis.NostrProfile = {
    makeProfile: (meta, pk) => ({
        name: meta.display_name || meta.name || ('Node_' + pk.slice(0, 4).toUpperCase()),
        handle: '@' + pk.slice(0, 8),
        nip05: meta.nip05 || '',
        picture: meta.picture || null
    }),
    displayProfile: (info, pk) => info || { name: 'Node_' + pk.slice(0, 4).toUpperCase(), handle: '@' + pk.slice(0, 8), picture: null }
};

const search = require('../assets/nostr-search.js');
const feedCard = require('../assets/nostr-feed-card.js');

let passed = 0;
let failed = 0;
function check(name, cond) {
    if (cond) { passed++; }
    else { failed++; console.error('FAIL:', name); }
}

const PK_A = 'a'.repeat(64);
const PK_B = 'b'.repeat(64);
const SIG = 'f'.repeat(128);
function mkEv(idChar, kind, pubkey, content, tags = [], created_at = 1700000000, sig = SIG) {
    return {
        id: idChar.repeat(64),
        pubkey,
        kind,
        created_at,
        tags,
        content,
        sig
    };
}

// ---------- 1. parseQuery ----------
check('empty query flagged empty', search.parseQuery('   ').empty === true);
const q1 = search.parseQuery('best nostr "outbox model" language:en nsfw:false domain:nostr.com time:12:00');
check('quoted phrase kept intact in lowercase', q1.terms.includes('outbox model'));
check('plain terms lowercased', q1.terms.includes('best') && q1.terms.includes('nostr'));
check('NIP-50 extensions extracted', q1.extensions.language === 'en' && q1.extensions.nsfw === 'false' && q1.extensions.domain === 'nostr.com');
check('unknown colon token kept as search term', q1.terms.includes('time:12:00'));
check('clean string preserves extensions for relay REQ', q1.clean.includes('language:en') && q1.clean.includes('"outbox model"'));

const longRaw = 'x'.repeat(400);
check('overlong query capped to MAX_QUERY_LENGTH', search.parseQuery(longRaw).clean.length === search.MAX_QUERY_LENGTH);

// ---------- 2. buildFilters ----------
check('empty query builds zero filters', search.buildFilters('   ').length === 0);
const fAll = search.buildFilters('bitcoin', { scope: 'all', limit: 40 });
check('all scope splits kind 0 and content kinds so neither crowds out the other',
    fAll.length === 2 && fAll[0].kinds[0] === 0 && fAll[0].limit === 12 && fAll[1].kinds.includes(1) && fAll[1].kinds.includes(30023) && fAll[1].search === 'bitcoin');
const fArt = search.buildFilters('nip-65', { scope: 'articles', limit: 25 });
check('articles scope targets kind 30023', fArt.length === 1 && fArt[0].kinds.length === 1 && fArt[0].kinds[0] === 30023 && fArt[0].limit === 25);
const fProf = search.buildFilters('fiatjaf', { scope: 'profiles', limit: 500 });
check('profiles scope caps limit at 100', fProf.length === 1 && fProf[0].kinds[0] === 0 && fProf[0].limit === 100);

// ---------- 3. matchesQuery ----------
const noteHit = mkEv('1', 1, PK_A, 'Learning about the Outbox Model on Nostr today!');
const noteMiss = mkEv('2', 1, PK_A, 'Completely unrelated gardening update');
const nsfwNote = mkEv('3', 1, PK_A, 'Outbox Model post', [['content-warning', 'NSFW']]);
const artHit = mkEv('4', 30023, PK_A, 'Body text', [['d', 'guide'], ['title', 'Understanding NIP-50 Search']]);
const profGood = mkEv('5', 0, PK_A, JSON.stringify({ name: 'alice', nip05: 'alice@sub.nostr.com', about: 'Protocol dev' }));
const profSpoof = mkEv('6', 0, PK_B, JSON.stringify({ name: 'alice', nip05: 'alice@evilnostr.com', about: 'Protocol dev' }));

check('matchesQuery matches phrase in content', search.matchesQuery(noteHit, '"outbox model"') === true);
check('matchesQuery rejects unrelated note', search.matchesQuery(noteMiss, '"outbox model"') === false);
check('matchesQuery enforces nsfw:false against content-warning', search.matchesQuery(nsfwNote, '"outbox model" nsfw:false') === false);
check('matchesQuery searches article title tag', search.matchesQuery(artHit, 'nip-50 search') === true);
check('matchesQuery verifies domain: against nip05 domain/subdomain', search.matchesQuery(profGood, 'alice domain:nostr.com') === true);
check('matchesQuery rejects domain suffix spoofing (evilnostr.com != nostr.com)', search.matchesQuery(profSpoof, 'alice domain:nostr.com') === false);
check('extensionsOnly allows stem/semantic match while still blocking nsfw:false',
    search.matchesQuery(noteMiss, 'gardening-synonym nsfw:false', { extensionsOnly: true }) === true &&
    search.matchesQuery(nsfwNote, 'anything nsfw:false', { extensionsOnly: true }) === false);

// ---------- 4. discoverSearchRelays ----------
search.clearNip11Cache();
let nip11Calls = 0;
const disc = await search.discoverSearchRelays(
    ['wss://no-search.example', 'wss://my-search.example/', 'ws://127.0.0.1:7777'],
    {
        fetchInfo: async (url) => {
            nip11Calls++;
            if (url === 'wss://my-search.example') return { nips: [1, 11, 50] };
            if (url === 'ws://127.0.0.1:7777') return { nips: [50] };
            return { nips: [1, 11] };
        },
        fallbackRelays: ['wss://relay.nostr.band', 'ws://192.168.1.5:8080']
    }
);
check('discoverSearchRelays keeps NIP-50 user relays (including user local relay)',
    disc.userMatched.includes('wss://my-search.example') && disc.userMatched.includes('ws://127.0.0.1:7777'));
check('discoverSearchRelays excludes non-NIP-50 user relay', !disc.relays.includes('wss://no-search.example'));
check('discoverSearchRelays appends public fallback and rejects ws/LAN fallback',
    disc.relays.includes('wss://relay.nostr.band') && !disc.relays.includes('ws://192.168.1.5:8080'));

const prevCalls = nip11Calls;
await search.discoverSearchRelays(['wss://my-search.example'], {
    fetchInfo: async () => { nip11Calls++; return { nips: [50] }; },
    fallbackRelays: []
});
check('discoverSearchRelays caches NIP-11 probe per relay URL', nip11Calls === prevCalls);

// ---------- 5. runSearch: score order, signature verification, dedup, NIP-67 EOSE + CLOSE ----------
const origVerify = guard.verify;
guard.verify = async (ev) => ev.sig !== '0'.repeat(128);

const sentFrames = [];
let closedCount = 0;
let serverScript = {};

class FakeWS {
    constructor(url) {
        this.url = url;
        this.readyState = 0;
        queueMicrotask(() => {
            if (this.readyState === 3) return;
            this.readyState = 1;
            if (this.onopen) this.onopen();
        });
    }
    send(raw) {
        const msg = JSON.parse(raw);
        sentFrames.push({ url: this.url, msg });
        if (msg[0] === 'REQ' && serverScript[this.url]) {
            const sub = msg[1];
            queueMicrotask(() => serverScript[this.url](this, sub));
        }
    }
    close() {
        if (this.readyState !== 3) {
            this.readyState = 3;
            closedCount++;
        }
    }
}

// High-relevance older note arrives BEFORE low-relevance newer note; order must stay [olderHighScore, newerLowScore]!
const highScoreOld = mkEv('7', 1, PK_A, 'Exact nostr outbox reference', [], 1700000100);
const lowScoreNew = mkEv('8', 1, PK_B, 'Passing mention of nostr', [], 1700009999);
const forgedNote = mkEv('9', 1, PK_B, 'Forged search hit nostr', [], 1700010000, '0'.repeat(128));
const artOld = mkEv('a', 30023, PK_A, 'v1 nostr', [['d', 'spec']], 1700000200);
const artNew = mkEv('b', 30023, PK_A, 'v2 nostr', [['d', 'spec']], 1700000500);
const profOld = mkEv('c', 0, PK_A, JSON.stringify({ name: 'Alice Old' }), [], 1700000100);
const profNew = mkEv('d', 0, PK_A, JSON.stringify({ name: 'Alice New' }), [], 1700000600);

serverScript = {
    'wss://relay.nostr.band': (ws, sub) => {
        ws.onmessage({ data: JSON.stringify(['EVENT', sub, profOld]) });
        ws.onmessage({ data: JSON.stringify(['EVENT', sub, highScoreOld]) });
        ws.onmessage({ data: JSON.stringify(['EVENT', sub, forgedNote]) });
        ws.onmessage({ data: JSON.stringify(['EVENT', sub, artOld]) });
        ws.onmessage({ data: JSON.stringify(['EOSE', sub, ['finish']]) });
    },
    'wss://search.nos.today': (ws, sub) => {
        ws.onmessage({ data: JSON.stringify(['EVENT', sub, profNew]) });
        ws.onmessage({ data: JSON.stringify(['EVENT', sub, highScoreOld]) }); // duplicate id
        ws.onmessage({ data: JSON.stringify(['EVENT', sub, lowScoreNew]) });
        ws.onmessage({ data: JSON.stringify(['EVENT', sub, artNew]) });       // newer addressable 30023
        ws.onmessage({ data: JSON.stringify(['EOSE', sub, ['finish']]) });
    }
};

const receivedEvents = [];
const replacedIds = [];
const receivedProfiles = [];
const summary = await new Promise((resolve) => {
    search.runSearch({
        query: 'nostr',
        scope: 'all',
        relays: ['wss://relay.nostr.band', 'wss://search.nos.today'],
        WebSocket: FakeWS,
        onProfile: (ev, meta) => receivedProfiles.push({ ev, meta }),
        onEvent: (ev, meta) => {
            receivedEvents.push(ev);
            if (meta.replacedId) replacedIds.push(meta.replacedId);
        },
        onDone: resolve
    });
});

check('forged signature event dropped from external search relay', !receivedEvents.some(e => e.id === forgedNote.id));
check('NIP-50 score arrival order preserved (older high-score stays ahead of newer low-score)',
    receivedEvents[0].id === highScoreOld.id && receivedEvents.findIndex(e => e.id === lowScoreNew.id) > 0);
check('duplicate event id across relays emitted only once',
    receivedEvents.filter(e => e.id === highScoreOld.id).length === 1);
check('newer 30023 article replaces older version and reports replacedId',
    replacedIds.includes(artOld.id) && summary.notes === 3);
check('kind 0 deduplicated by pubkey with updated flag on newer metadata',
    summary.profiles === 1 && receivedProfiles.length === 2 && receivedProfiles[1].meta.updated === true);
check('NIP-67 finish hints mark search summary complete', summary.complete === true && summary.relaysAnswered === 2);
check('CLOSE sent and one-shot sockets closed on EOSE',
    sentFrames.filter(f => f.msg[0] === 'CLOSE').length >= 2 && closedCount === 2);

// Non-NIP-50 relay (`unverifiedNip50Relays`) ignoring `"search"` and dumping unrelated notes:
serverScript = {
    'wss://dumb-relay.example': (ws, sub) => {
        ws.onmessage({ data: JSON.stringify(['EVENT', sub, noteMiss]) });
        ws.onmessage({ data: JSON.stringify(['EVENT', sub, noteHit]) });
        ws.onmessage({ data: JSON.stringify(['EOSE', sub]) });
    }
};
const strictHits = [];
await new Promise((resolve) => {
    search.runSearch({
        query: '"outbox model"',
        scope: 'notes',
        relays: ['wss://dumb-relay.example'],
        unverifiedNip50Relays: ['wss://dumb-relay.example'],
        WebSocket: FakeWS,
        onEvent: (ev) => strictHits.push(ev),
        onDone: resolve
    });
});
check('unverifiedNip50Relays applies client-side precision filter to drop unrelated relay responses',
    strictHits.length === 1 && strictHits[0].id === noteHit.id);

guard.verify = origVerify;

// ---------- 6. renderProfileResult + nostr-feed-card idPrefix & preserveOrder ----------
function makeFakeDoc() {
    const byId = {};
    function mkEl(tag) {
        return {
            tagName: tag.toUpperCase(),
            id: '',
            className: '',
            textContent: '',
            innerHTML: '',
            href: '',
            src: '',
            alt: '',
            style: {},
            dataset: {},
            children: [],
            ownerDocument: doc,
            appendChild(child) {
                this.children.push(child);
                if (child.id) byId[child.id] = child;
                return child;
            },
            insertBefore(child, ref) {
                const idx = this.children.indexOf(ref);
                if (idx === -1) this.children.push(child);
                else this.children.splice(idx, 0, child);
                if (child.id) byId[child.id] = child;
                return child;
            },
            querySelector() { return null; },
            querySelectorAll() { return []; }
        };
    }
    const doc = {
        createElement: mkEl,
        getElementById: (id) => byId[id] || null
    };
    return doc;
}

const doc = makeFakeDoc();
const profBox = doc.createElement('div');
const unsafeProf = mkEv('e', 0, PK_B, JSON.stringify({ name: '<script>x</script>', picture: 'javascript:alert(1)', about: 'Bio text' }));
const pCard = search.renderProfileResult(profBox, unsafeProf);
check('renderProfileResult mounts card with search-prof-<pk> id', pCard && pCard.id === 'search-prof-' + PK_B && profBox.children.length === 1);
check('renderProfileResult refuses javascript: avatar URL and falls back to initials', pCard.children[0].children.length === 0 && pCard.children[0].textContent === '[BBBB]');

const timelineBox = doc.createElement('div');
const searchBox = doc.createElement('div');
const baseCtx = {
    profileCache: {},
    eventsCache: {},
    myBookmarks: new Set(),
    myFollowing: new Set(),
    pubkey: null,
    initMetrics: () => {},
    requestMetrics: () => {},
    injectZapControls: () => {},
    requestProfileInfo: () => {},
    updateMetricsUI: () => {},
    document: doc
};
feedCard.renderFeedCard(highScoreOld, null, Object.assign({}, baseCtx, { container: timelineBox }));
feedCard.renderFeedCard(highScoreOld, null, Object.assign({}, baseCtx, { container: searchBox, idPrefix: 'search-post-', preserveOrder: true }));
feedCard.renderFeedCard(lowScoreNew, null, Object.assign({}, baseCtx, { container: searchBox, idPrefix: 'search-post-', preserveOrder: true }));
check('idPrefix allows rendering an event already present in timeline into searchResultsContainer',
    timelineBox.children.length === 1 && searchBox.children.length === 2);
check('preserveOrder keeps NIP-50 score order instead of sorting newer created_at to top',
    searchBox.children[0].id === 'search-post-' + highScoreOld.id &&
    searchBox.children[1].id === 'search-post-' + lowScoreNew.id);

// ---------- 7. HTML wiring assertions ----------
const indexSrc = readFileSync(new URL('index.html', root), 'utf8');
const relaySrc = readFileSync(new URL('relay.html', root), 'utf8');
check('index.html loads nostr-search.js and renders SEARCH tab',
    indexSrc.includes('/assets/nostr-search.js') && indexSrc.includes('id="tabSearch"') && indexSrc.includes('executeNetworkSearch()') && indexSrc.includes('preserveOrder: true'));
check('relay.html loads nostr-search.js and wires single-relay search with client filter fallback',
    relaySrc.includes('/assets/nostr-search.js') && relaySrc.includes('id="relaySearchInput"') && relaySrc.includes('executeRelaySearch()') && relaySrc.includes('unverifiedNip50Relays'));

console.log(`nostr-search: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
