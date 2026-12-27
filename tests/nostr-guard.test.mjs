/* Tests for assets/nostr-guard.js, and for the pages that rely on it.
   Run: node tests/nostr-guard.test.mjs

   Every page pastes event fields into HTML strings, so an event whose id or
   pubkey is not 64 hex characters is an injection, not a glitch. The worst case
   was the event INSIDE a repost: relays treat a kind 6 content as an opaque
   string, so a signed repost could carry `{"id":"');alert(1);//"}` past every
   relay check. No network here: signature checking is exercised through an
   injected verifier, and the real one is shown to fail closed. */
import { createRequire } from 'node:module';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
const guard = require('../assets/nostr-guard.js');
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

let pass = 0, fail = 0;
const out = [];
function ok(name, cond) { if (cond) { pass++; out.push('  ok   ' + name); } else { fail++; out.push('  FAIL ' + name); } }
function eq(name, got, want) {
    const g = JSON.stringify(got), w = JSON.stringify(want);
    if (g === w) { pass++; out.push('  ok   ' + name); }
    else { fail++; out.push('  FAIL ' + name + '\n         got  ' + g + '\n         want ' + w); }
}

const ME = 'a'.repeat(64);
const OTHER = 'b'.repeat(64);
const ev = (over) => Object.assign({
    id: 'c'.repeat(64), pubkey: ME, sig: 'd'.repeat(128), kind: 1,
    created_at: 1800000000, content: 'hi', tags: [['p', OTHER]]
}, over || {});

// ------------------------------------------------------------------ isEvent
console.log('--- isEvent ---');
eq('a well-formed event passes', guard.isEvent(ev()), true);
eq('an id with markup is refused', guard.isEvent(ev({ id: "');alert(1);//" })), false);
eq('a pubkey that breaks out of an attribute is refused', guard.isEvent(ev({ pubkey: '"><img src=x onerror=alert(1)>' })), false);
eq('an uppercase id is refused (one id, one spelling)', guard.isEvent(ev({ id: 'C'.repeat(64) })), false);
eq('a short id is refused', guard.isEvent(ev({ id: 'c'.repeat(63) })), false);
eq('a missing sig is refused', guard.isEvent(ev({ sig: undefined })), false);
eq('a short sig is refused', guard.isEvent(ev({ sig: 'd'.repeat(64) })), false);
eq('a string kind is refused', guard.isEvent(ev({ kind: '1' })), false);
eq('a fractional kind is refused', guard.isEvent(ev({ kind: 1.5 })), false);
eq('a kind above 65535 is refused', guard.isEvent(ev({ kind: 70000 })), false);
eq('a string created_at is refused', guard.isEvent(ev({ created_at: '1800000000' })), false);
eq('non-string content is refused', guard.isEvent(ev({ content: { x: 1 } })), false);
eq('tags must be an array', guard.isEvent(ev({ tags: 'p' })), false);
eq('every tag must be an array', guard.isEvent(ev({ tags: ['p'] })), false);
eq('tag values must be strings', guard.isEvent(ev({ tags: [['p', 5]]})), false);
eq('an empty tag list is fine', guard.isEvent(ev({ tags: [] })), true);
eq('null is refused', guard.isEvent(null), false);

// ------------------------------------------------------------- repostTarget
console.log('--- repostTarget ---');
{
    const inner = ev({ id: 'e'.repeat(64), pubkey: OTHER });
    eq('a kind 6 with a valid inner event yields it', guard.repostTarget(ev({ kind: 6, content: JSON.stringify(inner) })), inner);
    eq('kind 16 works the same', guard.repostTarget(ev({ kind: 16, content: JSON.stringify(inner) })), inner);
    const evil = { id: "');alert(1);//", pubkey: '"><img src=x onerror=alert(1)>', kind: 1, tags: [], content: 'x', created_at: 1, sig: 'd'.repeat(128) };
    eq('the injection payload inside a repost is refused', guard.repostTarget(ev({ kind: 6, content: JSON.stringify(evil) })), null);
    eq('broken JSON yields nothing', guard.repostTarget(ev({ kind: 6, content: '{oops' })), null);
    eq('an empty repost yields nothing', guard.repostTarget(ev({ kind: 6, content: '' })), null);
    eq('a kind 1 is not a repost', guard.repostTarget(ev({ kind: 1, content: JSON.stringify(inner) })), null);
}

// ------------------------------------------------------------- repostRef
console.log('--- repostRef ---');
{
    const TARGET = '65fe349c32d8f74f124ec68414567e73842989dd81d3aa557f9bf81b7e22b406';
    const AUTHOR = '086083335e0d126412986916e3b5f18e28fbdb864e32ba0aa850c8874009259d';
    const empty = ev({
        kind: 6, content: '',
        tags: [['e', TARGET, 'wss://relay.momostr.pink/', AUTHOR], ['p', AUTHOR]]
    });
    eq('an empty kind 6 still names the original id', guard.repostRef(empty).id, TARGET);
    eq('the relay hint is kept', guard.repostRef(empty).relay, 'wss://relay.momostr.pink/');
    eq('the original author comes from the p tag', guard.repostRef(empty).author, AUTHOR);
    eq('a repost without an e tag has no ref', guard.repostRef(ev({ kind: 6, content: '', tags: [['p', AUTHOR]] })), null);
    eq('a kind 1 is not a repost ref', guard.repostRef(ev({ kind: 1 })), null);
    eq('an e tag that is not hex is refused', guard.repostRef(ev({ kind: 6, tags: [['e', 'not-an-id']] })), null);
}

// ------------------------------------------------------------ NIP-09
console.log('--- deletableIds ---');
{
    const mine = ev({ id: '1'.repeat(64), pubkey: ME });
    const theirs = ev({ id: '2'.repeat(64), pubkey: OTHER });
    const held = { [mine.id]: mine, [theirs.id]: theirs };
    const del = (pubkey, ids) => ev({ kind: 5, pubkey, tags: ids.map(i => ['e', i]) });
    eq('an author may delete their own event', guard.deletableIds(del(ME, [mine.id]), id => held[id]), [mine.id]);
    eq('nobody else may', guard.deletableIds(del(OTHER, [mine.id]), id => held[id]), []);
    eq('a mixed request removes only the signer\'s own events',
        guard.deletableIds(del(OTHER, [mine.id, theirs.id]), id => held[id]), [theirs.id]);
    eq('an id we do not hold is left alone', guard.deletableIds(del(ME, ['3'.repeat(64)]), id => held[id]), []);
    eq('a malformed id is ignored', guard.deletableIds(del(ME, ["');x"]), id => held[id]), []);
    eq('duplicates collapse', guard.deletableIds(del(ME, [mine.id, mine.id]), id => held[id]), [mine.id]);
    eq('a non-kind-5 event deletes nothing', guard.deletableIds(ev({ kind: 1, tags: [['e', mine.id]] }), id => held[id]), []);
}

// ------------------------------------------------------------- NIP-57
console.log('--- zaps ---');
{
    /* bolt11 human-readable part only; the data part just has to be bech32. */
    const inv = (hrpAmount) => 'lnbc' + hrpAmount + '1pjqqqqqpp5qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqs';
    eq('1000 sats as 10u', guard.bolt11Msats(inv('10u')), 1000000);
    eq('21 sats as 210n', guard.bolt11Msats(inv('210n')), 21000);
    eq('one millibitcoin', guard.bolt11Msats(inv('1m')), 100000000);
    eq('sub-msat pico amounts are refused', guard.bolt11Msats(inv('1p')), null);
    eq('10 pico is one msat', guard.bolt11Msats(inv('10p')), 1);
    eq('an amountless invoice gives null', guard.bolt11Msats('lnbc1pjqqqqqpp5qqqq'), null);
    eq('garbage gives null', guard.bolt11Msats('not an invoice'), null);
    eq('a testnet invoice parses too', guard.bolt11Msats('lntb10u1pjqqqq'), 1000000);

    const receipt = (amount, bolt11) => ev({ kind: 9735, tags: [
        ...(bolt11 ? [['bolt11', bolt11]] : []),
        ['description', JSON.stringify({ kind: 9734, tags: amount === undefined ? [] : [['amount', amount]] })]
    ] });
    eq('invoice and request agree: counted', guard.zapSats(receipt('1000000', inv('10u'))), 1000);
    eq('they disagree: the receipt counts as nothing', guard.zapSats(receipt('99000000000', inv('10u'))), 0);
    eq('an invoice alone is enough', guard.zapSats(receipt(undefined, inv('10u'))), 1000);
    eq('a request amount alone is the fallback', guard.zapSats(receipt('21000')), 21);
    eq('a junk amount is 0, not NaN', guard.zapSats(receipt('abc')), 0);
    eq('a negative amount is 0', guard.zapSats(receipt('-5000')), 0);
    eq('an absurd amount is 0', guard.zapSats(receipt('9'.repeat(21))), 0);
    eq('a sub-sat zap still shows as 1', guard.zapSats(receipt('500')), 1);
    eq('broken description JSON is 0', guard.zapSats(ev({ kind: 9735, tags: [['description', '{oops']] })), 0);
    eq('a non-receipt is 0', guard.zapSats(ev({ kind: 1 })), 0);
    let total = 0; [receipt('abc'), receipt('21000'), receipt('xyz')].forEach(r => { total += guard.zapSats(r); });
    eq('a running total survives bad receipts', total, 21);
}

// ------------------------------------------------------------------- verify
console.log('--- verify ---');
{
    guard.setVerifier((e) => e.sig === 'f'.repeat(128));
    eq('a signature the verifier accepts passes', await guard.verify(ev({ sig: 'f'.repeat(128) })), true);
    eq('a signature the verifier rejects fails', await guard.verify(ev()), false);
    eq('a malformed event never reaches the verifier', await guard.verify(ev({ id: 'x' })), false);
    guard.setVerifier(() => { throw new Error('boom'); });
    eq('a verifier that throws counts as invalid', await guard.verify(ev()), false);
    guard.setVerifier(() => 'yes');
    eq('only a strict true counts', await guard.verify(ev()), false);
    /* With no verifier injected the module tries to import nostr-tools from the
       CDN. Node cannot import an https URL, which is exactly the "cannot load"
       case: the answer must be false, not true and not a rejection. */
    guard.setVerifier(null);
    let threw = false, got;
    try { got = await guard.verify(ev()); } catch (e) { threw = true; }
    eq('with no verifier available the event is not trusted', got, false);
    eq('and verify does not reject', threw, false);
}

// --------------------------------------------------------------------- URLs
console.log('--- safeHttpUrl ---');
eq('https passes', guard.safeHttpUrl('https://img.example/a.png'), 'https://img.example/a.png');
eq('http passes', guard.safeHttpUrl('http://img.example/a.png'), 'http://img.example/a.png');
eq('javascript: is refused', guard.safeHttpUrl('javascript:alert(1)'), null);
eq('JavaScript: in mixed case is refused', guard.safeHttpUrl('JaVaScRiPt:alert(1)'), null);
eq('data: is refused', guard.safeHttpUrl('data:text/html,<script>'), null);
eq('a double quote is refused', guard.safeHttpUrl('https://x.example/"onerror="a'), null);
eq('a single quote is refused', guard.safeHttpUrl("https://x.example/');alert(1)//"), null);
eq('angle brackets are refused', guard.safeHttpUrl('https://x.example/<b>'), null);
eq('whitespace inside is refused', guard.safeHttpUrl('https://x.example/a b'), null);
eq('a non-string is refused', guard.safeHttpUrl(42), null);
eq('surrounding spaces are trimmed', guard.safeHttpUrl('  https://x.example/a  '), 'https://x.example/a');

console.log('--- safeRelayUrl ---');
eq('a public wss relay passes', guard.safeRelayUrl('wss://relay.damus.io'), 'wss://relay.damus.io');
eq('plain ws is refused', guard.safeRelayUrl('ws://relay.example.com'), null);
eq('https is not a relay', guard.safeRelayUrl('https://relay.example.com'), null);
eq('wss to localhost is refused for strangers', guard.safeRelayUrl('wss://localhost:7777'), null);
eq('a LAN IPv4 literal is refused', guard.safeRelayUrl('wss://192.168.1.1'), null);
eq('a public IPv4 literal is refused too', guard.safeRelayUrl('wss://8.8.8.8'), null);
eq('an IPv6 literal is refused', guard.safeRelayUrl('wss://[::1]:7777'), null);
eq('a single-label host is refused', guard.safeRelayUrl('wss://router'), null);
eq('a .local host is refused', guard.safeRelayUrl('wss://nas.local'), null);
eq('credentials in the URL are refused', guard.safeRelayUrl('wss://u:p@relay.example.com'), null);
eq('garbage is refused', guard.safeRelayUrl('wsfoo'), null);
eq('the user may point at a local dev relay over ws', guard.safeRelayUrl('ws://localhost:7777', { allowLocal: true }), 'ws://localhost:7777');
eq('but not at a remote host over ws', guard.safeRelayUrl('ws://relay.example.com', { allowLocal: true }), null);

console.log('--- safeBlossomServer ---');
eq('a bare host from config.json passes', guard.safeBlossomServer('blossom.primal.net'), 'blossom.primal.net');
eq('an https URL from a 10063 event passes', guard.safeBlossomServer('https://blossom.example.com'), 'https://blossom.example.com');
eq('plain http is refused (uploads carry a signed auth header)', guard.safeBlossomServer('http://blossom.example.com'), null);
eq('javascript: is refused', guard.safeBlossomServer('javascript:alert(1)'), null);
eq('a bare host with a path is refused', guard.safeBlossomServer('evil.example/x'), null);

// --------------------------------------------------------- network prefs
console.log('--- network prefs ---');
function store(init) {
    const m = new Map(Object.entries(init || {}));
    return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), _m: m };
}
const relayList = (over) => ev(Object.assign({ kind: 10002, tags: [['r', 'wss://a.example.com'], ['r', 'wss://b.example.com', 'read'], ['r', 'javascript:alert(1)'], ['r', 'wss://a.example.com']] }, over || {}));
eq('relay addresses are cleaned and de-duplicated', guard.prefsFromEvent(relayList()), ['wss://a.example.com', 'wss://b.example.com']);
eq('blossom servers are read from server/url/r tags',
    guard.prefsFromEvent(ev({ kind: 10063, tags: [['server', 'https://s.example.com'], ['url', 'javascript:x'], ['r', 'blossom.example.org']] })),
    ['https://s.example.com', 'blossom.example.org']);
eq('another kind yields nothing', guard.prefsFromEvent(ev({ kind: 1 })), []);
{
    guard.setVerifier(() => true);
    const s = store();
    eq('a signed list from the user is stored', await guard.applyNetworkPrefs(relayList(), ME, s), true);
    eq('with only the valid addresses', JSON.parse(s.getItem('phosphor_user_relays')), ['wss://a.example.com', 'wss://b.example.com']);
    eq('and its timestamp', s.getItem('phosphor_user_relays_at'), '1800000000');
    eq('an older list does not roll it back', await guard.applyNetworkPrefs(relayList({ created_at: 1700000000, tags: [['r', 'wss://old.example.com']] }), ME, s), false);
    eq('the stored list is unchanged', JSON.parse(s.getItem('phosphor_user_relays')), ['wss://a.example.com', 'wss://b.example.com']);
    eq('a newer list replaces it', await guard.applyNetworkPrefs(relayList({ created_at: 1900000000, tags: [['r', 'wss://new.example.com']] }), ME, s), true);
    eq('the newer list is what is stored', JSON.parse(s.getItem('phosphor_user_relays')), ['wss://new.example.com']);
    eq('someone else\'s list is ignored', await guard.applyNetworkPrefs(relayList({ pubkey: OTHER, created_at: 2000000000 }), ME, s), false);
    eq('a list with no usable address is ignored', await guard.applyNetworkPrefs(relayList({ created_at: 2000000000, tags: [['r', 'javascript:x']] }), ME, s), false);
    guard.setVerifier(() => false);
    eq('an unsigned or forged list is ignored', await guard.applyNetworkPrefs(relayList({ created_at: 2100000000, tags: [['r', 'wss://attacker.example.com']] }), ME, s), false);
    eq('so the attacker relay never lands in storage', s.getItem('phosphor_user_relays').indexOf('attacker') === -1, true);
    guard.setVerifier(() => true);
    const b = store();
    await guard.applyNetworkPrefs(ev({ kind: 10063, tags: [['server', 'https://s.example.com']] }), ME, b);
    eq('a blossom list goes to its own key', JSON.parse(b.getItem('phosphor_user_blossom')), ['https://s.example.com']);
}

console.log('--- userList ---');
eq('a stored list is read back', guard.userList('["wss://a.example.com"]', ['wss://f.example.com'], 'relay'), ['wss://a.example.com']);
eq('bad entries from an older version are dropped', guard.userList('["javascript:x","wss://a.example.com",null]', [], 'relay'), ['wss://a.example.com']);
eq('nothing usable falls back to config', guard.userList('["javascript:x"]', ['wss://f.example.com'], 'relay'), ['wss://f.example.com']);
eq('broken JSON falls back', guard.userList('{oops', ['wss://f.example.com'], 'relay'), ['wss://f.example.com']);
eq('null falls back', guard.userList(null, ['wss://f.example.com'], 'relay'), ['wss://f.example.com']);
eq('blossom entries use the blossom rule', guard.userList('["blossom.example.com","http://x.example.com"]', [], 'blossom'), ['blossom.example.com']);
eq('the user\'s own local relay survives', guard.userList('["ws://localhost:7777"]', [], 'relay'), ['ws://localhost:7777']);

// ------------------------------------------------------------- page wiring
console.log('--- pages ---');
const PAGES = readdirSync(root).filter(f => f.endsWith('.html'));
const read = (f) => readFileSync(join(root, f), 'utf8');
const pages = Object.fromEntries(PAGES.map(p => [p, read(p)]));
const ASSETS = readdirSync(join(root, 'assets')).filter(f => f.endsWith('.js'));
const assets = Object.fromEntries(ASSETS.map(a => [a, read('assets/' + a)]));

for (const p of PAGES) {
    const src = pages[p];
    const guardAt = src.indexOf('<script src="/assets/nostr-guard.js');
    ok(p + ': loads the guard module', guardAt !== -1);
    ok(p + ': before the page script runs', guardAt !== -1 && guardAt < src.indexOf('<script>'));
    /* Every main EVENT handler checks the shape before anything else. */
    const handlers = src.split('let ev = data[2];').length - 1;
    const guarded = src.split('let ev = data[2]; if (window.NostrGuard && !NostrGuard.isEvent(ev)) return;').length - 1;
    eq(p + ': every EVENT handler checks the event shape', guarded, handlers);
    ok(p + ': no raw copy of the 10002 relay-list writer is left', src.indexOf("localStorage.setItem('phosphor_user_relays'") === -1);
    ok(p + ': no raw copy of the 10063 writer is left', src.indexOf("localStorage.setItem('phosphor_user_blossom'") === -1);
    ok(p + ': stored relay lists are re-validated on read', !/JSON\.parse\(saved(Relays|Blossom)\)/.test(src));
    ok(p + ': no URL is interpolated into openLightbox', !/openLightbox\('\$\{/.test(src));
    ok(p + ': no d tag is interpolated into handler code', !/'\$\{escapeHtml\(dTagValue\)\}'\)/.test(src));
    ok(p + ': the compose link URL-encodes the d tag', !/compose\.html\?d=\$\{escapeHtml/.test(src));
    ok(p + ': the repost counter has its parentheses', !/ev\.kind === 6 \|\| ev\.kind === 16 &&/.test(src));
    ok(p + ': no script is pulled from a CDN', !/<script src="https?:\/\//.test(src));
    if (/ev\.kind === 5\)/.test(src)) ok(p + ': deletions go through deletableIds', /NostrGuard\.deletableIds\(ev, /.test(src));
    ok(p + ': no hand-written zap amount parser is left', src.indexOf("parseInt(amtTag[1], 10)") === -1);
    if (src.indexOf('function zapSatsFromEvent') !== -1) ok(p + ': zap totals use NostrGuard.zapSats', src.indexOf('return window.NostrGuard ? NostrGuard.zapSats(ev) : 0;') !== -1);
    const invoices = src.split("if (!body.pr) throw new Error('No bolt11 invoice returned.');").length - 1;
    const checked = src.split('NostrGuard.bolt11Msats(body.pr) !== amountMsats').length - 1;
    eq(p + ': every invoice is checked against the requested amount', checked, invoices);
}
for (const a of ASSETS) {
    ok('assets/' + a + ': no URL is concatenated into openLightbox', !/openLightbox\('" \+/.test(assets[a]) && !/openLightbox\('\$\{/.test(assets[a]));
}

/* The repost paths verify the inner event before it is drawn. */
ok('index.html resolves a repost before rendering it',
    /NostrNote\.resolveRepost\(ev\)[\s\S]{0,600}renderPost\(innerEv, ev\)/.test(pages['index.html']));
ok('profile.html resolves a repost before it joins the feed',
    /NostrNote\.resolveRepost\(ev\)[\s\S]{0,300}acceptPost\(\)/.test(pages['profile.html']));
ok('relay.html resolves a repost before rendering it',
    /NostrNote\.resolveRepost\(ev\)[\s\S]{0,300}renderEvent\(ev\)/.test(pages['relay.html']));
ok('resolveRepost verifies an embedded inner event',
    /function resolveRepost\(ev\)[\s\S]{0,700}guard\.verify\(embedded\)/.test(read('assets/nostr-note.js')));
ok('resolveRepost fetches a missing original by id',
    /function resolveRepost\(ev\)[\s\S]{0,900}fetchEventById\(ref\.id/.test(read('assets/nostr-note.js')));
ok('relay.html takes a profile from the explored relay only when signed',
    /NostrGuard\.verify\(ev\)\.then\(ok => \{ if \(ok\) profileResolver\.absorb\(ev\); \}\)/.test(pages['relay.html']));

/* relay.html: the relay named in the URL is a stranger. */
{
    const src = pages['relay.html'];
    ok('relay.html validates a ws address from the URL', /NostrGuard\.safeRelayUrl\(targetDomain\)/.test(src));
    ok('relay.html validates every probed address', /\]\.filter\(u => window\.NostrGuard && NostrGuard\.safeRelayUrl\(u\)\)/.test(src));
    ok('relay.html keeps the user\'s own relays apart', /OWN_RELAYS = RELAYS\.slice\(\);/.test(src));
    ok('relay.html answers NIP-42 only on the user\'s own relays', /sign: OWN_RELAYS\.includes\(url\) \? /.test(src));
    ok('relay.html asks for the user\'s bookmarks only on their own relays', /currentUserPubkey && OWN_RELAYS\.includes\(url\)/.test(src));
    ok('relay.html reads likes only from the user\'s own relays', /relays: OWN_RELAYS,/.test(src));
    ok('the probe settles exactly once per attempt', /let settled = false;/.test(src) && /ws\.onopen = ws\.onerror = null/.test(src));
}

/* profile.html: the website field and the follow lists. */
{
    const src = pages['profile.html'];
    ok('profile.html checks the website scheme', /NostrGuard\.safeHttpUrl\(String\(profileData\.website\)\)/.test(src));
    ok('profile.html no longer assigns the raw website', src.indexOf('webLink.href = profileData.website') === -1);
    ok('the website link does not leak window.opener', /id="webLink" target="_blank" rel="noopener noreferrer"/.test(src));
    ok('followed pubkeys must be hex before they reach an href', /targetFollowingPubkeys = \[\]; ev\.tags\.forEach\(t => \{ if \(t\[0\] === "p" && window\.NostrGuard && NostrGuard\.isHex64\(t\[1\]\)/.test(src));
    ok('muted pubkeys too', /targetMutedPubkeys = \[\]; ev\.tags\.forEach\(t => \{ if \(t\[0\] === 'p' && window\.NostrGuard && NostrGuard\.isHex64\(t\[1\]\)/.test(src));
}

/* Small crashes and dead buttons found in the review. */
for (const p of PAGES) {
    const src = pages[p];
    if (/onclick="openRelayModal\(\)"/.test(src)) ok(p + ': openRelayModal is defined', /function openRelayModal\(\)/.test(src));
    if (/onclick="closeRelayModal\(\)"/.test(src)) ok(p + ': closeRelayModal is defined', /function closeRelayModal\(\)/.test(src));
    const um = /function updateMetricsUI\(id\) \{ let m = metricsCache\[id\];( if \(!m\) return;)?/.exec(src);
    if (um) ok(p + ': updateMetricsUI survives an id with no metrics yet', !!um[1] || /initMetrics\(id\)/.test(src.slice(um.index, um.index + 200)));
}
{
    const prof = pages['profile.html'];
    ok('profile.html: updatePostUI no longer reads an undefined profileCache', !/\|\| profileCache\[pubkey\]/.test(prof) && !/let profileCache/.test(prof) ? !/profileCache\[/.test(prof) : true);
    ok('profile.html: the cached nip05 is kept', /nip05: cached\.nip05 \|\| null/.test(prof));
    ok('profile.html: repost cards find the reposted note', /function findUserEvent\(id\)/.test(prof) && prof.indexOf('userEventsList.find(e => e.id === eventId)') === -1);
    for (const p of ['profile.html', 'relay.html']) {
        const src = pages[p];
        ok(p + ': a repost card initialises metrics for the reposted note', /NostrNote\.innerOfRepost\(ev\) : null;[^\n]*initMetrics\(targetEv\.id\)|NostrNote\.innerOfRepost\(ev\) : null; if \(!targetEv\) return;\s*\n[^\n]*\n\s*initMetrics\(targetEv\.id\)/.test(src));
        ok(p + ': imeta is read from the reposted note', src.indexOf('NostrImeta.parse(ev.tags)') === -1);
        ok(p + ': no raw JSON.parse of a repost is left in the renderer', src.indexOf('targetEv = JSON.parse(ev.content)') === -1);
    }
}

/* Zoom and one-shot sockets. */
for (const p of PAGES) {
    ok(p + ': the page can be zoomed', !/user-scalable=no|maximum-scale=1/.test(pages[p]));
}
ok('touch screens get 16px form fields instead of a zoom lock',
    /@media \(pointer: coarse\) \{\s*\.t-input, \.t-textarea, \.t-select[^}]*font-size: 16px;/.test(read('assets/terminal.css')));
ok('index.html closes its one-shot account socket at EOSE',
    /if \(d\[0\] === "EOSE"\) \{[\s\S]{0,300}sock\.send\(JSON\.stringify\(\["CLOSE", d\[1\]\]\)\); sock\.close\(\);/.test(pages['index.html']));
ok('thread.html closes its one-shot avatar socket at EOSE',
    /if \(d\[0\] === "EOSE"\) \{ try \{ sock\.send\(JSON\.stringify\(\["CLOSE", d\[1\]\]\)\); sock\.close\(\); \}/.test(pages['thread.html']));

/* Quote fetches follow relay hints written by strangers. */
{
    const src = assets['nostr-note.js'];
    ok('relay hints go through safeRelayUrl', /guard\.safeRelayUrl\(r\)/.test(src));
    ok('a fetched quote must pass the shape check', /guard\.isEvent\(found\)/.test(src));
    ok('and carry a valid signature', /guard\.verify\(found\)\.then/.test(src));
    ok('profile index frames are shape-checked', /global\.NostrGuard\.isEvent\(data\[2\]\)/.test(assets['nostr-profile.js']));
}

console.log(out.join('\n'));
console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
