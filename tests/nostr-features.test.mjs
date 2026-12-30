/* Tests for toasts, mentions, content tags, seen-on relays, full threads,
   profile tabs, notifications, the feed cache and custom feeds.
   Run: node tests/nostr-features.test.mjs */
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => readFileSync(join(root, f), 'utf8');

let pass = 0, fail = 0;
function ok(name, cond) { if (cond) pass++; else { fail++; console.log('  FAIL ' + name); } }
function eq(name, a, b) { const same = JSON.stringify(a) === JSON.stringify(b); ok(name + (same ? '' : ` -> ${JSON.stringify(a)}`), same); }

const load = (n) => require('../assets/nostr-' + n + '.js');
const guard = load('guard'), note = load('note'); load('comment'); load('mute');
const toast = load('toast'), hub = load('hub'), mention = load('mention'), seen = load('seen');
const thread = load('thread'), tabs = load('profile-tabs'), notify = load('notify'), cache = load('cache'), feeds = load('feeds');
guard.setVerifier(() => true);

const H = (c) => c.repeat(64);
let n = 0;
const ev = (o = {}) => Object.assign({ id: (++n).toString(16).padStart(64, '0'), pubkey: H('a'), sig: 'f'.repeat(128), kind: 1, created_at: 1000, content: 'hi', tags: [] }, o);
const ME = H('a'), BOB = H('b'), EVE = H('c');

// toasts
eq('error is red', toast.kindOf('> ERROR: x'), 'danger');
eq('wait is yellow', toast.kindOf('> WAIT: x'), 'warning');
eq('success is green', toast.kindOf('> QUOTE SUCCESS: x'), 'normal');
eq('prompt prefix added', toast.normalize('hello'), '> hello');
eq('an uncopied invoice stays', toast.durationOf('> ZAP INVOICE:\nlnbc10u1pjqqqqqpp5qqqqqqqqqqqqqqqqqq'), 0);

// hub
{
    const sent = [];
    const s = { readyState: 1, url: 'wss://r.example.com/', send: (m) => sent.push(JSON.parse(m)) };
    hub.attach(s, 'wss://r.example.com');
    eq('own relay filter', hub.openSockets(['wss://r.example.com/']).length, 1);
    const q = hub.query(hub.openSockets(), [{ kinds: [1] }]);
    const id = sent[0][1];
    ok('hub frame consumed', hub.observe(['EVENT', id, ev()], s, s.url));
    ok('page frame passes', !hub.observe(['EVENT', 'feed', ev()], s, s.url));
    hub.observe(['EOSE', id], s, s.url);
    const r = await q;
    eq('query result', [r.events.length, r.answered], [1, 1]);
    hub.observe(['EVENT', 'x', ev({ kind: 0, pubkey: BOB, content: '{"display_name":"<Bob>"}' })], s, s.url);
    eq('profile learned', hub.people.get(BOB).name, '<Bob>');
}

// mentions and tags
{
    const npub = note.npubEncode(BOB);
    eq('npub round trip', note.nip19Decode(npub).pubkey, BOB);
    const html = note.renderContentText('hey nostr:' + npub, { tags: [] });
    ok('mention shows escaped name', html.includes('>@&lt;Bob&gt;</a>'));
    ok('preview shows name', note.quoteCardHtml(ev({ content: 'nostr:' + npub })).includes('@&lt;Bob&gt;'));
    eq('content tags', note.contentTags(`#Nostr #nostr https://x.com/#no https://njump.me/${note.npubEncode(EVE)} nostr:${npub}`), [['t', 'nostr'], ['p', BOB]]);
    eq('no duplicate p', note.withContentTags({ kind: 1, tags: [['p', BOB, '']], content: 'nostr:' + npub }).tags, [['p', BOB, '']]);
    const old = ev({ tags: [['t', 'old'], ['t', 'kept'], ['client', 'X']], content: '#old' });
    eq('edit refreshes tags', note.withContentTags({ kind: 1, tags: old.tags, content: '#new' }, old).tags, [['t', 'kept'], ['client', 'X'], ['t', 'new']]);
    eq('chips skip inline tags', note.hashtagChips(ev({ tags: [['t', 'a']], content: '#a' })), '');
    eq('query at caret', mention.queryAt('hi @bo', 6), { query: 'bo', start: 3, end: 6 });
    eq('email is not a mention', mention.queryAt('a@bo', 4), null);
    const list = [{ pubkey: EVE, name: 'Bob' }, { pubkey: BOB, name: 'Bobby Tables' }];
    eq('followed first', mention.rank(list, 'bob', [BOB]).map(p => p.pubkey), [BOB, EVE]);
    eq('empty query only followed', mention.rank(list, '', [BOB]).length, 1);
    const tok = mention.tokenFor(list[1]);
    eq('token', tok, 'bobby_tables');
    ok('collision gets its own token', mention.tokenFor({ pubkey: EVE, name: 'Bobby Tables' }) !== tok);
    eq('expand', mention.expand('hi @bobby_tables, @nobody'), `hi nostr:${npub}, @nobody`);
    eq('expanded mention is tagged', note.withContentTags({ kind: 1, tags: [], content: '@bobby_tables' }).tags, [['p', BOB]]);
}

// seen
{
    seen.record('x', 'wss://A.com/'); seen.record('x', 'wss://a.com');
    eq('relays deduped', seen.relaysFor('x'), ['wss://a.com']);
    ok('protected refused', !!(await seen.rebroadcast(ev({ tags: [['-']] }), [])).error);
    eq('duplicate counts as held', seen.summarize({ accepted: ['a'], rejected: [{ url: 'b', reason: 'duplicate: have' }, { url: 'c', reason: 'blocked' }], silent: [] }).held, ['a', 'b']);
    ok('extra fields stripped', !('foo' in seen.bare(Object.assign(ev(), { foo: 1 }))));
}

// thread
{
    const top = ev();
    const mid = ev({ tags: [['e', top.id, '', 'root']] });
    const leaf = ev({ tags: [['e', top.id, '', 'root'], ['e', mid.id, '', 'reply']] });
    const all = { [top.id]: top, [mid.id]: mid };
    eq('ancestors oldest first', (await thread.ancestors(leaf, id => all[id])).chain.map(e => e.id), [top.id, mid.id]);
    const gap = await thread.ancestors(leaf, id => id === top.id ? top : null);
    eq('gap keeps root', [gap.chain.length, gap.missing, gap.gapAt], [1, mid.id, 1]);
    const t = thread.createTree(top.id);
    eq('orphan waits', t.place(leaf), null);
    eq('direct', t.place(mid), { parent: top.id, depth: 1 });
    eq('released', t.release(mid.id).map(e => e.id), [leaf.id]);
    eq('nested', t.place(leaf).depth, 2);
    eq('no repeats', t.place(leaf), null);
    eq('nested page asks for the root', thread.descendantFilters(leaf)[0]['#e'], [top.id]);
    const c = ev({ kind: 1111, tags: [['E', top.id], ['K', '20'], ['e', mid.id], ['k', '1111']] });
    eq('comment parent', thread.parentRef(c).id, mid.id);
}

// profile tabs
{
    const which = (e, inner) => tabs.TABS.filter(t => tabs.inTab(e, t, inner));
    eq('note', which(ev()), ['notes']);
    eq('reply', which(ev({ tags: [['e', H('1'), '', 'root']] })), ['replies']);
    eq('image', which(ev({ content: 'look https://x.com/a.jpg' })), ['notes', 'media']);
    eq('picture kind', which(ev({ kind: 20 })), ['notes', 'media']);
    eq('article', which(ev({ kind: 30023 })), ['articles']);
    eq('repost', which(ev({ kind: 6 }), ev()), ['notes']);
    ok('follows you', tabs.followsYou([ME], ME, BOB));
    ok('not yourself', !tabs.followsYou([ME], ME, ME));
}

// notifications
{
    const req = ev({ kind: 9734, pubkey: BOB, content: 'gm', tags: [['p', ME], ['amount', '1000000']] });
    const zap = ev({ kind: 9735, pubkey: EVE, tags: [['p', ME], ['e', H('9')], ['bolt11', 'lnbc10u1pjqqqqqpp5qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqs'], ['description', JSON.stringify(req)]] });
    const z = notify.parseZap(zap);
    eq('zap parsed', [z.sender, z.sats, z.comment, z.target], [BOB, 1000, 'gm', H('9')]);
    ok('zap counts', notify.counts(zap, ME));
    ok('own like ignored', !notify.counts(ev({ kind: 7, tags: [['p', ME]] }), ME));
    eq('type', notify.typeOf(ev({ kind: 1111 })), 'mentions');
    const g = notify.createGroups();
    g.add('k', ev({ pubkey: BOB, created_at: 5 }));
    const grp = g.add('k', ev({ pubkey: EVE, created_at: 9 }));
    eq('newest liker first', grp.events[0].pubkey, EVE);
    eq('one per person', g.add('k', ev({ pubkey: BOB, created_at: 4 })), null);
    eq('like target is the last e tag', notify.likeTarget(ev({ tags: [['e', ME], ['e', BOB]] })), BOB);
    ok('grouping does not depend on nostr-like.js', read('notifications.html').includes('NostrNotify.likeTarget(ev)'));
    eq('phrase', notify.groupPhrase(7, 'liked your').tail, ' and 5 others liked your');
    eq('badge', notify.badgeLabel(120), '[NOTIFICATIONS (99+)]');
    const m = new Map(); const st = { getItem: k => m.get(k) || null, setItem: (k, v) => m.set(k, v) };
    notify.markSeen(st, ME, 500); notify.markSeen(st, ME, 400);
    eq('seen never goes back', notify.readSeen(st, ME), 500);
}

// cache
{
    const a = cache.entryFor(ev({ created_at: 10 })), b = cache.entryFor(ev({ created_at: 20 })), c = cache.entryFor(ev({ created_at: 30 }));
    eq('newest kept', cache.prune([a, b, c, c], 2, 100).map(e => e.ev.created_at), [30, 20]);
    eq('malformed dropped', cache.prune([{ ev: { id: 'x' } }], 5, 100), []);
    eq('huge dropped', cache.entryFor(ev({ content: 'x'.repeat(50000) })), null);
}

// feeds
{
    const set = ev({ kind: 30000, content: 'cipher', tags: [['d', 'f'], ['title', 'Friends'], ['p', BOB], ['p', 'bad'], ['x', 'y']] });
    const f = feeds.parseSet(set);
    eq('set parsed', [f.title, f.members, f.hasPrivate], ['Friends', [BOB], true]);
    ok('set matches', feeds.matches(f, ev({ pubkey: BOB })) && !feeds.matches(f, ev({ pubkey: EVE })));
    const next = feeds.editSet(set, ME, { add: EVE });
    ok('edit keeps private and unknown', next.content === 'cipher' && next.tags.some(t => t[0] === 'x') && next.tags.some(t => t[1] === EVE));
    eq('empty set has no filter', feeds.filterFor({ type: 'set', members: [] }), null);
    const ints = ev({ kind: 10015, tags: [['t', 'Nostr'], ['a', '30015:x:y']] });
    eq('interests', feeds.interests(ints), ['nostr']);
    eq('unfollow', feeds.editInterests(ints, ME, '#nostr', false).tags, [['a', '30015:x:y']]);
    eq('tag filter', feeds.filterFor({ type: 'tags', tags: ['nostr'] })['#t'], ['nostr']);
    eq('account from npub', feeds.parseAccount('nostr:' + note.npubEncode(BOB)), BOB);
    const store = feeds.createStore(ME);
    ok('foreign list ignored', !store.absorb(Object.assign({}, set, { pubkey: BOB })));
    let refused = false; await store.publish({}).catch(() => { refused = true; });
    ok('no writes before load', refused);
}

// wiring
for (const p of readdirSync(root).filter(f => f.endsWith('.html'))) {
    const s = read(p);
    ok(p + ' loads toasts and badge', s.includes('nostr-toast.js') && s.includes('nostr-hub.js') && s.includes('nostr-notify.js'));
    if (p === 'compose.html') ok(p + ' tags mentions on articles', s.includes('withContentTags(rawEvent)'));
    else eq(p + ' tags every new note', (s.match(/withContentTags\(rawEvent\)/g) || []).length, (s.match(/NostrImeta\.finalize\(/g) || []).length);
    if (s.includes('function openRawModal')) ok(p + ' loads seen-on', s.includes('nostr-seen.js'));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
