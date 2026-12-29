/* Tests for assets/nostr-note.js
   Run: node tests/nostr-note.test.mjs
   Pure — no browser, no network. The test data is three REAL notes that bos
   reported on 2026-10-04, exactly as they came from the relay. */
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const note = require('../assets/nostr-note.js');

let pass = 0, fail = 0;
const results = [];
function ok(name, cond) { if (cond) { pass++; results.push('  ok   ' + name); } else { fail++; results.push('  FAIL ' + name); } }
function eq(name, got, want) {
    const g = JSON.stringify(got), w = JSON.stringify(want);
    if (g === w) { pass++; results.push('  ok   ' + name); }
    else { fail++; results.push(`  FAIL ${name}\n         got: ${g}\n         want: ${w}`); }
}

// ===================== real data from the relay (2026-10-04) =====================

// The reply "Yes 100%" — it showed in the timeline even though it should not.
const REPLY = {
    id: '884b51a879b8541f7dc766bf53ad3e943e9b96008697e752c7fc4d509b66ac64',
    pubkey: '78ce6faa72264387284e647ba6938995735ec8c7d5c5a65737e55130f026307d',
    kind: 1,
    content: 'Yes 100%',
    tags: [
        ['e', '4a63646d83035656a88bdc2a9f90b2c48e3cff5a4fce7f8fb8d5a039f4c9a157', 'wss://relay.damus.io/', 'root', '78ce6faa72264387284e647ba6938995735ec8c7d5c5a65737e55130f026307d'],
        ['e', '000006882e3d422be9529a22001b1e1999780d4ac8e5150f9712553e172b546a', 'wss://relay.primal.net/', 'reply', 'bc4b52cda9a2c8a17d1d03754475aa752ccc74da9041b3da7b844b0e47ed8389'],
        ['p', '78ce6faa72264387284e647ba6938995735ec8c7d5c5a65737e55130f026307d', 'wss://relay.damus.io/'],
        ['client', 'Amethyst']
    ]
};

// A quote — its quote marker is in the "q" tag, not "e".
const QUOTE = {
    id: '00000083b134049c3d847ccb90287985c76909c5a238592e910ed374c9bf5f0f',
    pubkey: '460c25e682fda7832b52d1f22d3d22b3176d972f60dcdc3212ed8c92ef85065c',
    kind: 1,
    content: 'ZapStore will have 3 re-writes before iOS allows a non-Apple App Store.\nnostr:nevent1qqsy5cmydkpsx4jk4z9ac25ljzevfr3uladylnnl37udtgpe7ny6z4cpz4mhxue69uhhyetvv9ujuerpd46hxtnfduhsygrceeh65u3xgwrjsnny0wnf8zv4wd0v3374ckn9wdl92yc0qf3s05psgqqqqqqs99p39m',
    tags: [
        ['p', '78ce6faa72264387284e647ba6938995735ec8c7d5c5a65737e55130f026307d', 'wss://relay.damus.io/'],
        ['q', '4a63646d83035656a88bdc2a9f90b2c48e3cff5a4fce7f8fb8d5a039f4c9a157', 'wss://relay.damus.io/', '78ce6faa72264387284e647ba6938995735ec8c7d5c5a65737e55130f026307d'],
        ['zap', '78ce6faa72264387284e647ba6938995735ec8c7d5c5a65737e55130f026307d', 'wss://relay.damus.io/', '0.9'],
        ['client', 'Amethyst']
    ]
};

// A note with a GitHub link — it only has a "p" tag, no "e".
const GITHUB_POST = {
    id: '6a039dfccc328781de65e00e3a1334039bfdfd67c0fb0839bd35aa9efa1be376',
    pubkey: '7999814161743f22',
    kind: 1,
    content: 'We build everything completely in the open.\n\nhttps://github.com/Conduit-BTC/conduit-mono/blob/main/docs/OPEN_MARKETS.md\n',
    tags: [['p', '9d92077c5e35af76f7b1cd84738000b7bafb43d20b0a26c18fe29fa838d27146'], ['client', 'Ditto']]
};

console.log('--- 1. NIP-10: detecting replies ---');
eq('a real reply (e tag marked reply) is detected', note.isReply(REPLY), true);
eq('an ordinary note (no e tag) is not a reply', note.isReply(GITHUB_POST), false);
eq('a quote (q tag, no e) is not a reply', note.isReply(QUOTE), false);
eq('a note without tags does not error', note.isReply({ content: 'x' }), false);
eq('null tags does not error', note.isReply({ tags: null }), false);
eq('a null event does not error', note.isReply(null), false);

// An "e" tag marked root only -> still a reply (it points at the parent).
eq('a root marker alone is still a reply',
    note.isReply({ tags: [['e', 'a'.repeat(64), 'wss://r', 'root']] }), true);
// Old style with no marker at all -> it points at the parent, so a reply.
eq('an e tag with no marker (old style) -> a reply',
    note.isReply({ tags: [['e', 'a'.repeat(64)]] }), true);
// Every "e" tag marked mention -> just a mention, not a reply.
eq('e tags marked mention only -> NOT a reply',
    note.isReply({ tags: [['e', 'a'.repeat(64), 'wss://r', 'mention']] }), false);
// Mixed: one mention + one reply -> still a reply.
eq('mixed mention + reply -> a reply',
    note.isReply({ tags: [['e', 'a'.repeat(64), 'wss://r', 'mention'], ['e', 'b'.repeat(64), 'wss://r', 'reply']] }), true);
// An "e" tag without an id must be ignored, not treated as a reply.
eq('an e tag without an id is ignored', note.isReply({ tags: [['e']] }), false);
// A note linking to a REPO (not a note) must not cause a wrong guess.
eq('only a p tag -> not a reply', note.isReply({ tags: [['p', 'c'.repeat(64)]] }), false);

console.log('--- 2. NIP-18: quote targets ---');
const targets = note.quoteTargets(QUOTE);
eq('a real quote: one target', targets.length, 1);
eq('the target id is correct', targets[0].id, '4a63646d83035656a88bdc2a9f90b2c48e3cff5a4fce7f8fb8d5a039f4c9a157');
eq('the target relay is read', targets[0].relay, 'wss://relay.damus.io/');
eq('the target pubkey is read', targets[0].pubkey, '78ce6faa72264387284e647ba6938995735ec8c7d5c5a65737e55130f026307d');
eq('a reply without a q tag -> no target', note.quoteTargets(REPLY).length, 0);
eq('without tags -> no target', note.quoteTargets({}).length, 0);
eq('a q tag id that is not 64-hex -> rejected',
    note.quoteTargets({ tags: [['q', 'not-hex']] }).length, 0);
eq('a q tag id that is too short -> rejected',
    note.quoteTargets({ tags: [['q', 'a'.repeat(63)]] }).length, 0);
eq('two q tags -> two targets',
    note.quoteTargets({ tags: [['q', 'a'.repeat(64)], ['q', 'b'.repeat(64)]] }).length, 2);
eq('an uppercase id is normalised to lowercase',
    note.quoteTargets({ tags: [['q', 'A'.repeat(64)]] })[0].id, 'a'.repeat(64));

console.log('--- 3. GitHub links: parsing ---');
const gh = note.githubRepo('https://github.com/Conduit-BTC/conduit-mono/blob/main/docs/OPEN_MARKETS.md');
eq('a real file link: owner', gh.owner, 'Conduit-BTC');
eq('a real file link: repo', gh.repo, 'conduit-mono');
eq('a real file link: path', gh.path, 'blob/main/docs/OPEN_MARKETS.md');
eq('the dashboard url is cleaned', gh.url, 'https://github.com/Conduit-BTC/conduit-mono');

const plain = note.githubRepo('https://github.com/honojs/hono');
eq('a plain repo link: owner', plain.owner, 'honojs');
eq('a plain repo link: repo', plain.repo, 'hono');
eq('a plain repo link: empty path', plain.path, '');
eq('the .git suffix is dropped', note.githubRepo('https://github.com/honojs/hono.git').repo, 'hono');
eq('www is accepted', note.githubRepo('https://www.github.com/honojs/hono').repo, 'hono');

eq('github.com without a repo -> null', note.githubRepo('https://github.com/honojs'), null);
eq('the settings page is not a repo', note.githubRepo('https://github.com/settings/profile'), null);
eq('the topics page is not a repo', note.githubRepo('https://github.com/topics/javascript'), null);
eq('a fake host is rejected', note.githubRepo('https://github.com.evil.example/honojs/hono'), null);
eq('the gist subdomain is rejected', note.githubRepo('https://gist.github.com/user/abc123'), null);
eq('another domain is rejected', note.githubRepo('https://gitlab.com/honojs/hono'), null);
eq('a non-url is rejected', note.githubRepo('not a url'), null);
eq('a non-string is rejected', note.githubRepo(null), null);
eq('a javascript: scheme is rejected', note.githubRepo('javascript:alert(1)'), null);
eq('a file: scheme is rejected', note.githubRepo('file:///etc/passwd'), null);

console.log('--- 4. star counts ---');
eq('below 1000 as-is', note.formatCount(0), '0');
eq('999 as-is', note.formatCount(999), '999');
eq('1000 becomes 1k', note.formatCount(1000), '1k');
eq('1234 becomes 1.2k', note.formatCount(1234), '1.2k');
eq('12345 becomes 12.3k', note.formatCount(12345), '12.3k');
eq('not rounded up', note.formatCount(1999), '1.9k');

console.log('--- 5. repo card: rendering ---');
const card = note.repoCardHtml(
    { owner: 'Conduit-BTC', repo: 'conduit-mono', path: 'blob/main/docs/OPEN_MARKETS.md', url: 'https://github.com/Conduit-BTC/conduit-mono' },
    { full_name: 'Conduit-BTC/conduit-mono', description: 'A Bitcoin <script> relay', stargazers_count: 1234, language: 'Rust', owner_avatar: 'https://avatars.githubusercontent.com/u/1?v=4' }
);
ok('the card has an outbound link', card.includes('href="https://github.com/Conduit-BTC/conduit-mono"'));
ok('the outbound link is safe (noopener)', card.includes('rel="noopener noreferrer"'));
ok('the repo name shows', card.includes('Conduit-BTC/conduit-mono'));
ok('the description shows', card.includes('A Bitcoin'));
ok('the stars show', card.includes('\u2605 1.2k'));
ok('the language shows', card.includes('Rust'));
ok('the file path shows', card.includes('blob/main/docs/OPEN_MARKETS.md'));
ok('a description with <script> is escaped', !note.repoCardHtml(
    { owner: 'a', repo: 'b', path: '', url: 'https://github.com/a/b' },
    { full_name: 'a/b', description: '<script>alert(1)</script>', stargazers_count: 1, language: '', owner_avatar: '' }
).includes('<script>alert'));
ok('without a description there is no description block', !note.repoCardHtml(
    { owner: 'a', repo: 'b', path: '', url: 'https://github.com/a/b' },
    { full_name: 'a/b', description: '', stargazers_count: null, language: '', owner_avatar: '' }
).includes('gh-card-desc'));
eq('empty data -> no markup', note.repoCardHtml(null, null), '');

console.log('--- 6. quote card ---');
const qc = note.quoteCardHtml(REPLY);
ok('the quote card carries the note content', qc.includes('Yes 100%'));
ok('the author- class is used (so the profile fills in automatically)', qc.includes('class="author-78ce6faa'));
ok('the avatar- class is used', qc.includes('class="avatar-78ce6faa'));
ok('content with <script> is escaped', !note.quoteCardHtml({ pubkey: 'a'.repeat(64), content: '<script>alert(1)</script>' }).includes('<script>alert'));
eq('a null event -> no markup', note.quoteCardHtml(null), '');

const longText = 'x'.repeat(400);
const ql = note.quoteCardHtml({ pubkey: 'a'.repeat(64), content: longText });
ok('long content is truncated', ql.includes('\u2026'));
ok('long content stays under the limit + marker', ql.length < 400 + 400);

const withImg = note.quoteCardHtml({ pubkey: 'a'.repeat(64), content: 'see https://example.com/foto.png here' });
eq('the first image is detected', note.firstImageUrl({ content: 'see https://example.com/foto.png here' }), 'https://example.com/foto.png');
eq('without an image -> null', note.firstImageUrl({ content: 'no image' }), null);
ok('the image is used in the quote card', withImg.includes('t-quote-media'));

console.log('--- 7. mounting quote cards (no relay) ---');
const holder = { children: [], appendChild(el) { this.children.push(el); } };

// Without a real document, appendQuoteCard stops safely (null), but the number
// of targets used can still be checked.
eq('a note without a q tag -> 0 targets mounted', note.mountQuotes(holder, REPLY, {}), 0);

// With a get() returning a cached note, the synchronous path is used.
let cache = { [targets[0].id]: QUOTE };
const before = holder.children.length;
note.mountQuotes(holder, QUOTE, { get: (id) => cache[id] || null });
eq('the holder is unchanged without document (safe in Node)', holder.children.length, before);
eq('get is called with the correct target id', (() => {
    let seen = null;
    note.mountQuotes(holder, QUOTE, { get: (id) => { seen = id; return null; }, load: () => Promise.resolve(null) });
    return seen;
})(), targets[0].id);

// load() fails -> nothing is mounted, no error.
let loadCalled = 0;
note.mountQuotes(holder, QUOTE, { load: () => { loadCalled++; return Promise.resolve(null); } });
eq('load is called once per target', loadCalled, 1);

// onEvent/after are not called when the note is not found.
let afterCalled = 0;
note.mountQuotes(holder, QUOTE, { load: () => Promise.resolve(null), after: () => { afterCalled++; } });
await new Promise(r => setTimeout(r, 10));
eq('after is not called on failure', afterCalled, 0);

console.log('--- 8. fetch a note by id (guard) ---');
eq('a non-hex id -> null without opening a socket', await note.fetchEventById('not-an-id'), null);
eq('a null id -> null', await note.fetchEventById(null), null);
note.setRelays([]);
eq('an empty relay list -> null', await note.fetchEventById('a'.repeat(64)), null);
note.setRelays('not an array');
eq('a relay list that is not an array -> null', await note.fetchEventById('a'.repeat(64)), null);

// ============ 9. machine notes (JSON presence/telemetry) ============
// REAL samples from bos's relay, 2026-10-11.
console.log('--- 9. machine notes ---');
const MACHINE = [
    { kind: 1, content: '{"type":"presence","payload":"online"}', tags: [["t", "type"]] },
    { kind: 1, content: '{"v":1,"online":true,"ts":1791657534}', tags: [["t", "presence"]] },
    { kind: 1, content: '{"type":"PresenceHeartbeat","senderKey":"74cc6f02","senderName":"test999","timestamp":1791657554377}', tags: [["t", "t"]] },
    { kind: 1, content: '  {"type":"presence"}  ', tags: [["t", "presence"]] }, // whitespace + machine tag
];
for (const ev of MACHINE) ok('machine: ' + ev.content.slice(0, 40), note.isMachineNote(ev) === true);

// A Gaspool sport activity is ALSO JSON — it MUST keep showing.
const SPORT = {
    kind: 1, content: '{"sport":"cycling","title":"Jumat Gaul","distance":28.6,"duration":"01:41:04"}',
    tags: [["t", "activity"]]
};
ok('a Gaspool activity is NOT treated as machine', note.isMachineNote(SPORT) === false);

// Things that clearly are not machine.
ok('ordinary writing is not machine', note.isMachineNote({ kind: 1, content: 'Hello world', tags: [] }) === false);
ok('JSON that is not an object (an array) is not machine', note.isMachineNote({ kind: 1, content: '[1,2,3]', tags: [] }) === false);
ok('a single-key JSON without tags is not machine', note.isMachineNote({ kind: 1, content: '{"foo":"bar"}', tags: [] }) === false);
ok('text starting with { but not JSON is not machine', note.isMachineNote({ kind: 1, content: '{ hello }', tags: [] }) === false);
ok('another kind is not machine', note.isMachineNote({ kind: 7, content: '{"type":"presence","payload":"online"}', tags: [] }) === false);
ok('an empty note is not machine', note.isMachineNote({ kind: 1, content: '', tags: [] }) === false);
ok('without a content field it is safe', note.isMachineNote({ kind: 1, tags: [] }) === false);
ok('a null event is safe', note.isMachineNote(null) === false);

// ======== 9b. SECOND-WAVE machine samples (bos report 2026-10-11) ========
console.log('--- 9b. machine notes, second wave ---');
const MACHINE2 = [
    // payamresan: unexpected keys, "d" tag = presence
    { kind: 1, content: '{"id":"p1791659484990230","n":"Abolfazll","t":"","ts":1791659484990,"ty":"p"}', tags: [['t', 'payamresan-general'], ['d', 'presence']] },
    // a proxy list broadcast
    { kind: 1, content: '{"proxies": [], "updated": 1791659463}', tags: [] },
];
for (const ev of MACHINE2) ok('machine2: ' + ev.content.slice(0, 42), note.isMachineNote(ev) === true);
// guard: a Gaspool activity still shows even with many keys
ok('machine2: a Gaspool activity still shows',
    note.isMachineNote({ kind: 1, content: '{"sport":"cycling","distance":28.6,"duration":6064,"title":"Jumat Gaul"}', tags: [] }) === false);

// ============ 9c. empty notes ============
console.log('--- 9c. empty notes ---');
ok('empty 20000 without tags = empty', note.isEmptyNote({ kind: 20000, content: '', tags: [] }) === true);
ok('kind 1 with whitespace-only content = empty', note.isEmptyNote({ kind: 1, content: '   \n  ', tags: [] }) === true);
ok('kind 1 with imeta is not empty', note.isEmptyNote({ kind: 1, content: '', tags: [['imeta', 'url https://x/y.jpg']] }) === false);
ok('kind 1 with text is not empty', note.isEmptyNote({ kind: 1, content: 'hello', tags: [] }) === false);
ok('kind 3 (following) is not our concern', note.isEmptyNote({ kind: 3, content: '', tags: [] }) === false);
ok('shouldHideNote combines both',
    note.shouldHideNote({ kind: 20000, content: '', tags: [] }) === true &&
    note.shouldHideNote({ kind: 1, content: '{"type":"presence","payload":"online"}', tags: [] }) === true &&
    note.shouldHideNote({ kind: 1, content: 'plain writing', tags: [] }) === false);

// ============ 9d. level-one replies (NIP-10) ============
console.log('--- 9d. level-one replies ---');
const ROOT = 'r'.repeat(64), MID = 'm'.repeat(64), OTHER = 'o'.repeat(64);
// Amethyst/primal style: root + reply markers
const L1mark = { kind: 1, tags: [['e', ROOT, '', 'root']] };
const L1mark2 = { kind: 1, tags: [['e', ROOT, '', 'root'], ['p', 'x'], ['e', ROOT, '', 'reply']] };
const L2mark = { kind: 1, tags: [['e', ROOT, '', 'root'], ['e', MID, '', 'reply']] };
eq('root only -> parent = root', note.replyParent(L1mark), ROOT);
eq('root+reply to root -> parent = root', note.replyParent(L1mark2), ROOT);
eq('root+reply to the middle -> parent = middle', note.replyParent(L2mark), MID);
ok('a direct L1: yes', note.isDirectReply(L1mark, ROOT) === true);
ok('L1 (root+reply to root): yes', note.isDirectReply(L1mark2, ROOT) === true);
ok('L2 (a reply to a reply): NOT', note.isDirectReply(L2mark, ROOT) === false);
// old style with no markers
eq('old style, one e tag -> that is the parent', note.replyParent({ kind: 1, tags: [['e', ROOT]] }), ROOT);
eq('old style, many e tags -> the last one is the parent', note.replyParent({ kind: 1, tags: [['e', ROOT], ['e', MID]] }), MID);
ok('old style reply-to-a-reply is not L1',
    note.isDirectReply({ kind: 1, tags: [['e', ROOT], ['e', MID]] }, ROOT) === false);
// mention only
eq('mention only -> no parent', note.replyParent({ kind: 1, tags: [['e', MID, '', 'mention']] }), null);
ok('mention only is not L1', note.isDirectReply({ kind: 1, tags: [['e', MID, '', 'mention']] }, ROOT) === false);
ok('without an e tag it is not L1', note.isDirectReply({ kind: 1, tags: [['p', OTHER]] }, ROOT) === false);
ok('an empty rootId is not L1', note.isDirectReply(L1mark, '') === false);
ok('a null note is safe', note.replyParent(null) === null);

// REAL reply from 2026-12-13: parent f84b05a8… lived only on the hint relay.
const BALASAN = {
    id: '61c1a71801c027b625d43b9123c40aff7cdcc1b97e798b0c888e0c9c4ae2c72f',
    pubkey: '16bce6ed5b498e1f794a6d2f1b494e08f6f188a41733d4915eec6c2520b39ac7',
    kind: 1,
    created_at: 1797136459,
    tags: [
        ['e', 'f84b05a88509cb844620a1f9227a40eb431b7bc3fd68c15ee3dc48079456d8da', 'wss://relay.primal.net/', 'root', '3b4a00cdf880e2b47fa73316bcb1ec34e1951303f4e428412a8bddf3e0487acc'],
        ['p', '3b4a00cdf880e2b47fa73316bcb1ec34e1951303f4e428412a8bddf3e0487acc', 'wss://relay.damus.io/'],
        ['client', 'Amethyst']
    ],
    content: 'Life must go on 🚀'
};
eq('the 13 Dec reply names its parent', note.replyRef(BALASAN).id, 'f84b05a88509cb844620a1f9227a40eb431b7bc3fd68c15ee3dc48079456d8da');
eq('the parent relay hint is kept', note.replyRef(BALASAN).relay, 'wss://relay.primal.net/');
eq('the parent author comes from e[4]', note.replyRef(BALASAN).author, '3b4a00cdf880e2b47fa73316bcb1ec34e1951303f4e428412a8bddf3e0487acc');
eq('a reply to a reply uses the reply marker, not the root',
    note.replyRef({ kind: 1, tags: [
        ['e', 'f84b05a88509cb844620a1f9227a40eb431b7bc3fd68c15ee3dc48079456d8da', '', 'root', '3b4a00cdf880e2b47fa73316bcb1ec34e1951303f4e428412a8bddf3e0487acc'],
        ['e', BALASAN.id, '', 'reply', BALASAN.pubkey]
    ] }).id, BALASAN.id);
ok('an ordinary note has no reply ref', note.replyRef({ kind: 1, tags: [], content: 'hi' }) === null);
ok('the reply card labels the parent',
    note.replyCardHtml({ id: 'a'.repeat(64), pubkey: 'b'.repeat(64), content: 'Manusia, pasti punya masa lalu', tags: [] }).indexOf('> REPLYING TO') !== -1);
ok('the reply card still links to the parent thread',
    note.replyCardHtml({ id: 'a'.repeat(64), pubkey: 'b'.repeat(64), content: 'hi', tags: [] }).indexOf('thread.html?id=' + 'a'.repeat(64)) !== -1);

// ============ 10. NIP-19 -> in-page links + quote cards ============
// REAL data: bos's note 0000004893… quotes 5850f17f… through the "q" tag while
// also embedding nostr:nevent1… inside its content (Amethyst style).
console.log('--- 10. NIP-19 and quote cards ---');
const NEVENT = 'nevent1qqs9s58307yckh6tk2c6xvftmhkjmaad0asqfcp4cv7gpjmg0fw4atspz9mhxue69uhkummnw3ezuamfdejj7q3qgcxzte5zlkncx26j68ez60fzkvtkm9e0vrwdcvsjakxf9mu9qewqxpqqqqqqzwgzuaz';
const NOTE1 = 'note1tpg0zluf3d05hv435vcjhh0d9hm66lmqqnsrtseusr9ks7jat6hqsp6f3f';
const NPUB = 'npub1gcxzte5zlkncx26j68ez60fzkvtkm9e0vrwdcvsjakxf9mu9qewqlfnj5z';
const QUOTED_ID = '5850f17f898b5f4bb2b1a3312bdded2df7ad7f6004e035c33c80cb687a5d5eae';
const MAIN_ID = '0000004893b8e8f09e316e721dff65a1b087e4bb949c86e470429473213c0c63';
const MAIN_PK = '460c25e682fda7832b52d1f22d3d22b3176d972f60dcdc3212ed8c92ef85065c';
const MAIN_EV = {
    id: MAIN_ID, kind: 1, pubkey: MAIN_PK, created_at: 1,
    content: 'I should have done this desktop version a long time ago. Agents have so much trouble testing.\nnostr:' + NEVENT,
    tags: [['p', MAIN_PK, 'wss://vitor.nostr1.com/'], ['q', QUOTED_ID, 'wss://nostr.wine/', MAIN_PK], ['client', 'Amethyst']]
};

const dN = note.nip19Decode(NEVENT);
ok('nevent: the id is correct', dN && dN.id === QUOTED_ID);
eq('nevent: relays are read', dN && dN.relays, ['wss://nostr.wine/']);
ok('nevent: the author is read', dN && dN.author === MAIN_PK);
eq('nevent: the kind is read', dN && dN.kind, 1);
ok('note1: the id is correct', note.nip19Decode(NOTE1).id === QUOTED_ID);
ok('npub: the pubkey is correct', note.nip19Decode(NPUB).pubkey === MAIN_PK);
ok('broken bech32 -> null', note.nip19Decode('nevent1qqsqqqqqqqqqqqqqqqqqqqqqqqqqqqq') === null);
ok('not nip19 -> null', note.nip19Decode('hello world') === null);
ok('mixed case -> null', note.nip19Decode('NeVent1qqs9s58307') === null);
ok('not text -> null', note.nip19Decode(null) === null);

eq('nevent -> the thread page', note.nip19PageUrl(NEVENT), 'thread.html?id=' + QUOTED_ID);
eq('note -> the thread page', note.nip19PageUrl(NOTE1), 'thread.html?id=' + QUOTED_ID);
eq('npub -> the profile page', note.nip19PageUrl(NPUB), 'profile.html?pubkey=' + MAIN_PK);
eq('an unknown id -> null', note.nip19PageUrl('nevent1qqsxx'), null);
eq('a kind 1 event -> thread', note.notePageUrl(MAIN_EV), 'thread.html?id=' + MAIN_ID);
ok('a kind 30023 article -> notes',
    /^notes\.html\?d=abc&author=/.test(note.notePageUrl({ id: 'x', kind: 30023, pubkey: MAIN_PK, tags: [['d', 'abc']] })));

// --- linkify: an id that is the quote target is dropped (no double display) ---
const linked = note.linkifyNostrUris(MAIN_EV.content, MAIN_EV);
ok('a duplicate nevent is dropped from the content', linked.indexOf('NOSTR') === -1);
ok('duplicate nevent: no nostr: href', linked.indexOf('nostr:') === -1);
ok('the original text stays intact', linked.indexOf('I should have done this desktop version') === 0);
ok('the leftover empty line is cleaned too', !/\n\s*$/.test(linked));

// --- linkify: other ids (not quote targets) become IN-PAGE links ---
const otherLinks = note.linkifyNostrUris(MAIN_EV.content, { tags: [['q', 'f'.repeat(64)]] });
ok('another nevent -> an in-page link', otherLinks.indexOf('href="thread.html?id=' + QUOTED_ID + '"') !== -1);
ok('another nevent is not a protocol link', otherLinks.indexOf('href="nostr:') === -1);
ok('another nevent: stopPropagation is attached', otherLinks.indexOf('event.stopPropagation()') !== -1);

const withNpub = note.linkifyNostrUris('hi nostr:' + NPUB, null);
ok('npub -> an in-page profile link', withNpub.indexOf('href="profile.html?pubkey=' + MAIN_PK + '"') !== -1);
ok('npub: the label is an @mention', withNpub.indexOf('>@' + MAIN_PK.slice(0, 8) + '</a>') !== -1);
ok('without an id: the text is unchanged', note.linkifyNostrUris('just plain text', MAIN_EV) === 'just plain text');
ok('non-string text is safe', note.linkifyNostrUris(null, MAIN_EV) === null);

// --- quote card: links to the QUOTED note, not the quoting one ---
const quotedEv = { id: QUOTED_ID, kind: 1, pubkey: MAIN_PK, created_at: 1, content: "It's finally getting ready. Full Amethyst running on the Desktop.", tags: [] };
const quoteCard = note.quoteCardHtml(quotedEv);
ok('the quote card is a link', quoteCard.indexOf('<a class="t-quote-card"') === 0);
ok('the quote card -> the quoted note id', quoteCard.indexOf('href="thread.html?id=' + QUOTED_ID + '"') !== -1);
ok('the quote card does NOT -> the quoting note id', quoteCard.indexOf(MAIN_ID) === -1);
ok('the card has the author- class', quoteCard.indexOf('class="author-' + MAIN_PK) !== -1);
ok('the card has the avatar- class', quoteCard.indexOf('class="avatar-' + MAIN_PK) !== -1);
ok('the card has the handle- class', quoteCard.indexOf('class="handle-' + MAIN_PK) !== -1);
ok('an article quote card -> notes',
    note.quoteCardHtml({ id: 'x', kind: 30023, pubkey: MAIN_PK, content: 'a', tags: [['d', 'art']] }).indexOf('notes.html?d=art') !== -1);

// ============ 11. note text rendering (one rule, ten call sites) ============
console.log('--- 11. renderContentText ---');
eq('plain text passes through', note.renderContentText('hello world', { tags: [] }), 'hello world');
ok('a hashtag becomes a link', note.renderContentText('hello #Nostr', { tags: [] }).indexOf('hashtag.html?t=nostr') !== -1);
ok('an apostrophe entity is not turned into hashtag #039',
    note.renderContentText("week's issue #nostr", { tags: [] }).indexOf('hashtag.html?t=039') === -1);
ok('the real hashtag beside an apostrophe still links',
    note.renderContentText("week's issue #nostr", { tags: [] }).indexOf('hashtag.html?t=nostr') !== -1);
ok('a declared custom emoji becomes an image',
    note.renderContentText('hi :soapbox:', { tags: [['emoji', 'soapbox', 'https://example.com/soap.png']] }).indexOf('t-custom-emoji') !== -1);
ok('an undeclared shortcode stays text',
    note.renderContentText('hi :soapbox:', { tags: [] }).indexOf(':soapbox:') !== -1);
ok('a javascript emoji url is refused',
    note.renderContentText('hi :x:', { tags: [['emoji', 'x', 'javascript:alert(1)']] }).indexOf('<img') === -1);
eq('the text is trimmed', note.renderContentText('  hi  ', { tags: [] }), 'hi');
eq('null is safe', note.renderContentText(null, { tags: [] }), '');
ok('a URL becomes a link', note.renderContentText('see https://a.example/x', { tags: [] }).indexOf('<a href="https://a.example/x"') !== -1);
ok('the URL link carries noopener', note.renderContentText('https://a.example/x', { tags: [] }).indexOf('rel="noopener noreferrer"') !== -1);
ok('markup in the text is escaped', note.renderContentText('<script>alert(1)</script>', { tags: [] }).indexOf('&lt;script&gt;') !== -1);
ok('quotes are escaped', note.renderContentText('a "b" \'c\'', { tags: [] }).indexOf('&quot;') !== -1);
ok('NIP-19 ids are resolved too',
    note.renderContentText('nostr:' + NPUB, null).indexOf('profile.html?pubkey=' + MAIN_PK) !== -1);
eq('escapeHtml matches the pages', note.escapeHtml('<a>&"\''), '&lt;a&gt;&amp;&quot;&#039;');
/* A web link that contains a NIP-19 id. The id pass used to run over the
   finished <a> tag and splice a second tag into its href attribute. */
{
    const njump = 'https://njump.me/' + NPUB;
    const html = note.renderContentText('see ' + njump + ' ok', { tags: [] });
    ok('a URL with an npub inside stays one intact link', html.indexOf('<a href="' + njump + '"') !== -1);
    eq('exactly one anchor is produced for it', (html.match(/<a /g) || []).length, 1);
    ok('no tag is spliced into the href', !/href="[^"]*</.test(html));
    ok('the link text is still the full URL', html.indexOf('>' + njump + '</a>') !== -1);
    const both = note.renderContentText(njump + ' and nostr:' + NPUB, null);
    eq('a URL and a separate nostr: ref give two links', (both.match(/<a /g) || []).length, 2);
    ok('the separate ref still resolves to the profile page', both.indexOf('href="profile.html?pubkey=' + MAIN_PK) !== -1);
    ok('an & in a URL stays escaped inside the attribute',
        note.renderContentText('https://a.example/?a=1&b=2', { tags: [] }).indexOf('href="https://a.example/?a=1&amp;b=2"') !== -1);
    ok('a NUL in the content cannot fake a placeholder',
        note.renderContentText('x\u00000\u0000 https://a.example/', { tags: [] }).indexOf('\u0000') === -1);
}
/* A private key pasted into a note must stay inert text. */
{
    const NSEC_TXT = 'nsec1vl029mgpspedva04g90vltkh6fvh240zqtv9k0t9af8935ke9laqsnlfe5';
    const html = note.renderContentText('oops ' + NSEC_TXT, { tags: [] });
    ok('an nsec is not turned into a link', html.indexOf('<a') === -1);
    ok('an nsec with the nostr: prefix is not linked either', note.linkifyNostrUris('nostr:' + NSEC_TXT, null).indexOf('<a') === -1);
    ok('the nsec text stays visible', html.indexOf(NSEC_TXT) !== -1);
}

// ============ 11b. NIP-18 quote and NIP-10 reply building ============
console.log('--- 11b. buildQuote / buildReply ---');
{
    const ID = 'e'.repeat(64), AUTH = 'f'.repeat(64);
    const enc = note.neventEncode({ id: ID, relays: ['wss://r.example.com'], author: AUTH, kind: 1 });
    ok('neventEncode produces an nevent', /^nevent1[02-9ac-hj-np-z]+$/.test(enc));
    const back = note.nip19Decode(enc);
    eq('it round-trips the id', back && back.id, ID);
    eq('the relay hint', back && back.relays, ['wss://r.example.com']);
    eq('the author', back && back.author, AUTH);
    eq('and the kind', back && back.kind, 1);
    eq('a bad id gives null', note.neventEncode({ id: 'xyz' }), null);
    const bare = note.nip19Decode(note.neventEncode({ id: ID }));
    eq('an id-only nevent round-trips', bare && bare.id, ID);
    /* The real quote from the relay must survive our own encoder too. */
    const real = note.nip19Decode('nevent1qqsy5cmydkpsx4jk4z9ac25ljzevfr3uladylnnl37udtgpe7ny6z4cpz4mhxue69uhhyetvv9ujuerpd46hxtnfduhsygrceeh65u3xgwrjsnny0wnf8zv4wd0v3374ckn9wdl92yc0qf3s05psgqqqqqqs99p39m');
    eq('re-encoding a real nevent gives the same string',
        note.neventEncode({ id: real.id, relays: real.relays, author: real.author, kind: real.kind }),
        'nevent1qqsy5cmydkpsx4jk4z9ac25ljzevfr3uladylnnl37udtgpe7ny6z4cpz4mhxue69uhhyetvv9ujuerpd46hxtnfduhsygrceeh65u3xgwrjsnny0wnf8zv4wd0v3374ckn9wdl92yc0qf3s05psgqqqqqqs99p39m');

    const q = note.buildQuote({ id: ID, pubkey: AUTH, kind: 1 }, '  nice  ', ['javascript:x', 'wss://r.example.com']);
    eq('a quote carries a q tag with relay and author', q.tags[0], ['q', ID, 'wss://r.example.com', AUTH]);
    ok('a quote has no e tag (clients read that as a reply)', !q.tags.some(t => t[0] === 'e'));
    ok('the quoted author is notified', q.tags.some(t => t[0] === 'p' && t[1] === AUTH));
    ok('the text references an nevent, not a bare hex id', /^nice\n\nnostr:nevent1/.test(q.content) && q.content.indexOf('nostr:' + ID) === -1);
    eq('the reference decodes to the quoted id', note.nip19Decode(q.content.split('nostr:')[1]).id, ID);
    eq('the shared quote reader sees it', note.quoteTargets({ tags: q.tags }).map(t => t.id), [ID]);
    ok('a quote with no text is just the reference', /^nostr:nevent1/.test(note.buildQuote({ id: ID, pubkey: AUTH, kind: 1 }, '', []).content));
    eq('a target with a bad id gives null', note.buildQuote({ id: 'x' }, 'a', []), null);

    const ME = '1'.repeat(64), ROOT = '2'.repeat(64), MID = '3'.repeat(64), OTHER = '4'.repeat(64);
    const top = { id: ROOT, pubkey: AUTH, kind: 1, tags: [] };
    const r1 = note.buildReply(top, ['wss://r.example.com'], ME);
    eq('a reply to a top-level note marks it root', r1.tags[0], ['e', ROOT, 'wss://r.example.com', 'root', AUTH]);
    eq('and is kind 1', r1.kind, 1);
    ok('the author is tagged', r1.tags.some(t => t[0] === 'p' && t[1] === AUTH));
    ok('there is no empty p tag', !r1.tags.some(t => t[0] === 'p' && !t[1]));

    const nested = { id: MID, pubkey: OTHER, kind: 1, tags: [['e', ROOT, 'wss://x.example.com', 'root', AUTH], ['p', AUTH], ['p', ME]] };
    const r2 = note.buildReply(nested, [], ME);
    eq('a reply to a reply keeps the thread root', r2.tags[0], ['e', ROOT, 'wss://x.example.com', 'root', AUTH]);
    eq('and marks the parent as reply', r2.tags[1], ['e', MID, '', 'reply', OTHER]);
    eq('the parent author and the earlier participants are notified, not me',
        r2.tags.filter(t => t[0] === 'p').map(t => t[1]), [OTHER, AUTH]);
    eq('the page reader sees the parent as the direct parent', note.replyParent({ tags: r2.tags }), MID);
    ok('so it is a level-one reply on the parent\'s thread page', note.isDirectReply({ tags: r2.tags }, MID));
    ok('and not on the root page', !note.isDirectReply({ tags: r2.tags }, ROOT));

    const legacy = { id: MID, pubkey: OTHER, kind: 1, tags: [['e', ROOT], ['e', '5'.repeat(64)]] };
    eq('an old positional reply: the first e is the root', note.buildReply(legacy, [], ME).tags[0].slice(0, 4), ['e', ROOT, '', 'root']);
    eq('a parent that is not loaded gives null', note.buildReply(null, [], ME), null);

    globalThis.NostrComment = require('../assets/nostr-comment.js');
    const pic = { id: MID, pubkey: OTHER, kind: 20, tags: [] };
    const c1 = note.buildReply(pic, ['wss://r.example.com'], ME);
    eq('a reply to a picture is a NIP-22 comment', c1 && c1.kind, 1111);
    ok('with the root scope in uppercase', c1.tags.some(t => t[0] === 'E' && t[1] === MID) && c1.tags.some(t => t[0] === 'K' && t[1] === '20'));
    ok('and the thread page sees it as a direct comment', globalThis.NostrComment.isDirectComment({ kind: 1111, tags: c1.tags }, MID));
    const c2 = note.buildReply({ id: ROOT, pubkey: AUTH, kind: 1111, tags: c1.tags }, [], ME);
    ok('a reply to a comment keeps the original root', c2.tags.some(t => t[0] === 'E' && t[1] === MID));
    ok('and points its parent at the comment', c2.tags.some(t => t[0] === 'e' && t[1] === ROOT) && c2.tags.some(t => t[0] === 'k' && t[1] === '1111'));
    const art = note.buildReply({ id: MID, pubkey: OTHER, kind: 30023, tags: [['d', 'slug']] }, [], ME);
    ok('an article comment carries its address', art.tags.some(t => t[0] === 'A' && t[1] === '30023:' + OTHER + ':slug'));
    eq('a comment on an external URL cannot be answered here',
        note.buildReply({ id: ROOT, pubkey: AUTH, kind: 1111, tags: [['I', 'https://x'], ['K', 'web'], ['i', 'https://x'], ['k', 'web']] }, [], ME), null);
    delete globalThis.NostrComment;
}

// ============ 11c. fetchEventById: verified, and no idle sockets ============
console.log('--- 11c. fetchEventById ---');
{
    const ID = '9'.repeat(64);
    const made = [];
    /* script(url) -> what the relay answers to the REQ: an event, or nothing. */
    let script = () => null;
    class FakeWS {
        constructor(url) { this.url = url; this.sent = []; this.closed = false; made.push(this); setTimeout(() => this.onopen && this.onopen(), 0); }
        send(s) {
            this.sent.push(s);
            const f = JSON.parse(s);
            if (f[0] !== 'REQ') return;
            const ev = script(this.url);
            setTimeout(() => {
                if (ev) this.onmessage && this.onmessage({ data: JSON.stringify(['EVENT', f[1], ev]) });
                this.onmessage && this.onmessage({ data: JSON.stringify(['EOSE', f[1]]) });
            }, 1);
        }
        close() { if (this.closed) return; this.closed = true; setTimeout(() => this.onclose && this.onclose(), 0); }
    }
    const realWS = globalThis.WebSocket;
    globalThis.WebSocket = FakeWS;
    globalThis.NostrGuard = require('../assets/nostr-guard.js');
    note.setRelays(['wss://a.example.com', 'wss://b.example.com']);

    const t0 = Date.now();
    const none = await note.fetchEventById(ID, 5000);
    eq('a note no relay has resolves to null', none, null);
    ok('without waiting for the timeout once every relay sent EOSE', Date.now() - t0 < 1000);
    ok('every socket sent CLOSE and was closed', made.every(w => w.closed && w.sent.some(s => JSON.parse(s)[0] === 'CLOSE')));

    const good = { id: ID, pubkey: 'a'.repeat(64), sig: 'b'.repeat(128), kind: 1, created_at: 1, content: 'hi', tags: [] };
    NostrGuard.setVerifier(() => true);
    script = (url) => url === 'wss://b.example.com' ? good : null;
    eq('a signed note from one relay is returned', (await note.fetchEventById(ID, 5000) || {}).content, 'hi');

    NostrGuard.setVerifier(() => false);
    const t1 = Date.now();
    eq('a forged note is not returned', await note.fetchEventById(ID, 5000), null);
    ok('and the failed check does not leave the fetch hanging', Date.now() - t1 < 1000);

    script = () => Object.assign({}, good, { id: ID, pubkey: '"><img>' });
    NostrGuard.setVerifier(() => true);
    eq('a malformed note is not returned', await note.fetchEventById(ID, 5000), null);

    made.length = 0;
    script = () => null;
    await note.fetchEventById(ID, 300, ['ws://192.168.1.1', 'wss://router', 'wss://hint.example.com']);
    eq('only the safe relay hint is contacted', made.map(w => w.url).sort(), ['wss://a.example.com', 'wss://b.example.com', 'wss://hint.example.com']);

    note.setRelays([]);
    NostrGuard.setVerifier(null);
    delete globalThis.NostrGuard;
    globalThis.WebSocket = realWS;
}

// ============ 11d. resolveRepost: empty content still finds the original ============
console.log('--- 11d. resolveRepost ---');
{
    const TARGET = '65fe349c32d8f74f124ec68414567e73842989dd81d3aa557f9bf81b7e22b406';
    const AUTHOR = '086083335e0d126412986916e3b5f18e28fbdb864e32ba0aa850c8874009259d';
    const REPOST = {
        id: '3bcded757edfb885ca53547aefd6b82c4610815f582407a43d159a2c01093cba',
        pubkey: '16bce6ed5b498e1f794a6d2f1b494e08f6f188a41733d4915eec6c2520b39ac7',
        sig: 'c'.repeat(128), kind: 6, created_at: 1796533364, content: '',
        tags: [['e', TARGET, 'wss://relay.momostr.pink/', AUTHOR], ['p', AUTHOR]]
    };
    const ORIGINAL = {
        id: TARGET, pubkey: AUTHOR, sig: 'd'.repeat(128), kind: 1,
        created_at: 1796529099, content: 'National Anthem of USSR - Red Army Choir', tags: []
    };
    const made = [];
    class FakeWS {
        constructor(url) { this.url = url; this.sent = []; this.closed = false; made.push(this); setTimeout(() => this.onopen && this.onopen(), 0); }
        send(s) {
            this.sent.push(s);
            const f = JSON.parse(s);
            if (f[0] !== 'REQ') return;
            setTimeout(() => {
                if (this.url === 'wss://relay.momostr.pink/' && f[2] && f[2].ids && f[2].ids[0] === TARGET) {
                    this.onmessage && this.onmessage({ data: JSON.stringify(['EVENT', f[1], ORIGINAL]) });
                }
                this.onmessage && this.onmessage({ data: JSON.stringify(['EOSE', f[1]]) });
            }, 1);
        }
        close() { if (this.closed) return; this.closed = true; setTimeout(() => this.onclose && this.onclose(), 0); }
    }
    const realWS = globalThis.WebSocket;
    globalThis.WebSocket = FakeWS;
    globalThis.NostrGuard = require('../assets/nostr-guard.js');
    NostrGuard.setVerifier(() => true);
    note.setRelays(['wss://relay.damus.io']);

    eq('an empty repost is not treated as already resolved', note.innerOfRepost(REPOST), null);
    const found = await note.resolveRepost(REPOST);
    eq('the original note is fetched from the relay hint', found && found.content, ORIGINAL.content);
    eq('the resolved original is remembered for the card', note.innerOfRepost(REPOST) && note.innerOfRepost(REPOST).id, TARGET);
    ok('the hint relay was contacted', made.some(w => w.url === 'wss://relay.momostr.pink/'));

    const embeddedInner = Object.assign({}, ORIGINAL, { id: 'e'.repeat(64) });
    const embedded = Object.assign({}, REPOST, { id: 'f'.repeat(64), content: JSON.stringify(embeddedInner), tags: [] });
    eq('an embedded inner event still resolves without a fetch', (await note.resolveRepost(embedded) || {}).id, embeddedInner.id);

    NostrGuard.setVerifier(() => false);
    const forged = Object.assign({}, REPOST, { id: '1'.repeat(64) });
    eq('a forged original is refused', await note.resolveRepost(forged), null);

    note.setRelays([]);
    NostrGuard.setVerifier(null);
    delete globalThis.NostrGuard;
    globalThis.WebSocket = realWS;
}

// ============ 12. page wiring: ten call sites, and no copy left ============
console.log('--- 12. page wiring ---');
const { readFileSync } = await import('node:fs');
const { dirname, join } = await import('node:path');
const { fileURLToPath } = await import('node:url');
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const PAGES = ['index.html', 'profile.html', 'thread.html', 'notes.html',
               'notifications.html', 'bookmark.html', 'relay.html', 'hashtag.html'];
let calls = 0, copies = 0;
for (const p of PAGES) {
    let html = readFileSync(join(root, p), 'utf8');
    if (p === 'index.html') html += readFileSync(join(root, 'assets', 'nostr-feed-card.js'), 'utf8');   // card renderer moved there
    calls += (html.match(/renderContentText\(/g) || []).length;
    copies += (html.match(/contentText\.replace\(\/\(https/g) || []).length;
}
eq('twelve text pipelines use the shared rule', calls, 12);
/* The two SPORT branches (index, profile) do escape + linkify bare URLs but
   deliberately do NOT resolve NIP-19 ids, so they must never be wired to
   renderContentText. They now delegate to NostrCard.renderText instead, which is
   escape + linkify only and therefore equivalent: the copies are gone from the
   pages without gaining NIP-19 resolution. renderContentText count above is the
   guard that the ten real pipelines did not change. */
eq('the hand-written linkify copies are gone from the pages', copies, 0);
for (const p of PAGES) {
    const html = readFileSync(join(root, p), 'utf8');
    if (html.indexOf('sendQuoteBtn.addEventListener') === -1) continue;
    ok(p + ': quotes are built by NostrNote.buildQuote', /NostrNote\.buildQuote\(quoteTargetEvent, quoteText,/.test(html));
    ok(p + ': no hand-built quote with an e tag is left', html.indexOf('["e", quoteTargetEvent.id, "", "quote"]') === -1);
    ok(p + ': no bare nostr:<hex> reference is left', html.indexOf('nostr:${quoteTargetEvent.id}') === -1);
}
{
    const thread = readFileSync(join(root, 'thread.html'), 'utf8');
    ok('thread.html builds reply tags with NostrNote.buildReply', /NostrNote\.buildReply\(parentEvent, RELAYS, currentUserPubkey\)/.test(thread));
    ok('thread.html no longer marks the parent as root by hand', thread.indexOf('[["e", postId, "", "root"]') === -1);
}
ok('NostrCard.renderText does not resolve NIP-19 ids',
    !/nip19|npub1|note1/.test(readFileSync(join(root, 'assets', 'nostr-card.js'), 'utf8')));

{
    const html = [
        '<meta property="og:site_name" content="The Conversation" />',
        '<meta property="og:title" content="Gerobak kopi menyerbu jalanan: Sinyal buruk kualitas lapangan kerja Indonesia" />',
        '<meta property="og:description" content="Bisnis swasta harus diberikan iklim berusaha yang baik untuk berkembang." />',
        '<meta property="og:image" content="https://images.theconversation.com/files/778497/original/file.jpeg" />'
    ].join('');
    const preview = note.parseOpenGraph(html, 'https://theconversation.com/gerobak-kopi');
    eq('og:title is read', preview && preview.title,
        'Gerobak kopi menyerbu jalanan: Sinyal buruk kualitas lapangan kerja Indonesia');
    eq('og:site_name is read', preview && preview.site, 'The Conversation');
    ok('og:image is kept when it is https', preview && /^https:\/\/images\.theconversation\.com\//.test(preview.image));
    eq('og:description keeps an apostrophe inside double quotes',
        note.parseOpenGraph('<meta property="og:title" content="Jeannes Bryan"><meta property="og:description" content="Hi I\'m Jeannes Bryan">',
            'https://jeannesbryan.my.id/').description,
        "Hi I'm Jeannes Bryan");
    eq('og:description keeps a double quote inside single quotes',
        note.parseOpenGraph('<meta property="og:title" content="Quoted"><meta property=\'og:description\' content=\'He said "hello" today\'>',
            'https://example.com/').description,
        'He said "hello" today');
    eq('a news article URL is previewable',
        note.previewableUrl('https://theconversation.com/gerobak-kopi-menyerbu-jalanan-sinyal-buruk-kualitas-lapangan-kerja-indonesia-298682'),
        'https://theconversation.com/gerobak-kopi-menyerbu-jalanan-sinyal-buruk-kualitas-lapangan-kerja-indonesia-298682');
    eq('an image URL is not given an Open Graph card',
        note.previewableUrl('https://fedimedia.example/media/photo.png'), null);
    eq('a GitHub repo URL stays on the GitHub card',
        note.previewableUrl('https://github.com/honojs/hono'), null);
    eq('http URLs are refused', note.previewableUrl('http://theconversation.com/x'), null);
    const card = note.ogCardHtml(preview);
    ok('the card links to the article', card.indexOf('https://theconversation.com/gerobak-kopi') !== -1);
    ok('the card title is escaped', note.ogCardHtml({ url: 'https://example.com/', title: '<img src=x>', description: '', image: '', site: '' }).indexOf('<img src=x>') === -1);
}

console.log(results.join('\n'));
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
