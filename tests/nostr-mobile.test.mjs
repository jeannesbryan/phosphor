/* Tests for relay reconnect, held posts, the phone layout, slow-network
   caching, the vendored nostr-tools and the web app manifest.
   Run: node tests/nostr-mobile.test.mjs */
import { readFileSync, readdirSync, existsSync } from 'node:fs';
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
const guard = load('guard'), rc = load('reconnect'), gate = load('feed-gate'), mob = load('mobile');
const outbox = load('outbox'), paginate = load('paginate'), session = load('session');
const sw = require('../sw.js');
guard.setVerifier(() => true);

// ---------------------------------------------------------------- reconnect
eq('first retry after 2s', rc.backoff(0, 0.5), 2000);
eq('backoff doubles', rc.backoff(2, 0.5), 8000);
eq('backoff is capped', rc.backoff(20, 0.5), 60000);
eq('random suffix dropped', rc.family('feed-following-0.1234'), 'feed-following');
eq('base36 suffix dropped', rc.family('my-bookmarks-a1b2c3'), 'my-bookmarks');
eq('fixed ids kept', ['feed-custom', 'article-replies', 'main-post', 'phhub-abc123'].map(rc.family), ['feed-custom', 'article-replies', 'main-post', 'phhub-abc123']);

function clock() {
    let t = 0, id = 0; const q = new Map();
    return {
        now: () => t,
        setTimeout: (f, ms) => { q.set(++id, { f, at: t + ms }); return id; },
        clearTimeout: (i) => q.delete(i),
        size: () => q.size,
        tick(ms) {
            const end = t + ms;
            for (;;) {
                const next = [...q].filter(([, v]) => v.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
                if (!next) break;
                q.delete(next[0]); t = next[1].at; next[1].f();
            }
            t = end;
        }
    };
}
function net(extra = {}) {
    const c = clock(), socks = [];
    class WS {
        constructor(url) { this.url = url; this.readyState = 0; this.sent = []; socks.push(this); }
        send(d) { if (this.readyState !== 1) throw new Error('closed'); this.sent.push(JSON.parse(d)); }
        close() { this.drop(); }
        open() { this.readyState = 1; this.onopen && this.onopen({}); }
        drop() { this.readyState = 3; this.onclose && this.onclose({}); }
        recv(f) { this.onmessage && this.onmessage({ data: JSON.stringify(f) }); }
        ids() { return this.sent.filter(f => f[0] === 'REQ').map(f => f[1]); }
    }
    const reg = rc.createRegistry(Object.assign({ WebSocket: WS }, c, extra));
    return { c, socks, reg, last: () => socks[socks.length - 1] };
}
const req = (s, id) => s.send(JSON.stringify(['REQ', id, { kinds: [1] }]));
{
    const N = net();
    const s = N.reg.open('wss://a.example.com');
    let opens = 0, closes = 0, heard = 0, again = 0;
    s.onopen = () => req(s, 'feed-global-0.' + (++opens));
    s.onclose = () => closes++;
    s.addEventListener('message', () => heard++);
    N.reg.onReconnect(() => again++);
    N.last().open();
    ['feed-custom', 'phhub-live1', 'gone', 'metrics-fb-0.5', 'feed-older-abc', 'edit-fetch', 'refused'].forEach(id => req(s, id));
    s.send(JSON.stringify(['CLOSE', 'gone']));
    N.last().recv(['CLOSED', 'refused', 'error: no']);
    eq('listeners hear frames', heard, 1);
    N.last().drop();
    eq('page sees the drop', [closes, s.readyState], [1, 3]);
    N.c.tick(3000);
    eq('a new socket is dialled', [N.socks.length, s.readyState], [2, 0]);
    N.last().open();
    eq('subscriptions come back once', N.last().ids(), ['feed-global-0.2', 'feed-custom', 'phhub-live1']);
    eq('reconnect announced', again, 1);

    req(s, 'main-post');
    N.last().sent = [];
    eq('refresh counts open sockets', N.reg.refresh(), 1);
    eq('refresh asks again', N.last().ids(), ['feed-global-0.2', 'feed-custom', 'phhub-live1']);

    N.reg.wake(true);
    const probe = N.last().sent.pop()[1];
    N.last().recv(['EOSE', probe]);
    N.c.tick(6000);
    ok('a live socket survives the probe', N.socks.length === 2 && heard === 1);
    N.reg.wake(true);
    N.c.tick(6000);
    eq('a silent socket is replaced', N.socks.length, 3);
    N.last().open();
    s.close();
    N.reg.wake(true); N.c.tick(600000);
    eq('closed by the page stays closed', [N.socks.length, N.reg.count()], [3, 0]);
}
{
    const N = net();
    N.reg.open('wss://dead.example.com');
    for (let i = 0; i < 12; i++) { if (N.last().readyState === 0) N.last().drop(); N.c.tick(120000); }
    eq('retries stop after six', N.socks.length, 7);
    N.reg.wake(false);
    eq('waking up tries again', N.socks.length, 8);
    let usable = false;
    const M = net({ usable: () => usable });
    M.reg.open('wss://a.example.com'); M.last().drop(); M.c.tick(5000);
    eq('no retries while hidden', M.socks.length, 1);
}

// ---------------------------------------------------------------- feed gate
function feed(limit) {
    const F = { cards: [], reading: false, tab: null };
    const t = (i) => (i.repost || i.ev).created_at;
    F.g = gate.createGate({
        limit, step: 2,
        inView: (i) => !F.tab || i.ev.pubkey === F.tab,
        draw: (i) => { F.cards.push(i); F.cards.sort((a, b) => t(b) - t(a)); },
        evict: () => F.cards.pop(),
        view: () => ({ count: F.cards.length, newest: F.cards[0] ? t(F.cards[0]) : 0, oldest: F.cards.length ? t(F.cards[F.cards.length - 1]) : 0, reading: F.reading })
    });
    F.times = () => F.cards.map(t);
    return F;
}
const it = (n, o = {}) => Object.assign({ ev: { id: 'e' + n, pubkey: 'a', created_at: n } }, o);
{
    const F = feed(0);
    eq('drawn at the top', F.g.offer(it(10)), 'draw');
    F.reading = true;
    eq('newer post held while reading', F.g.offer(it(20)), 'hold');
    eq('held once', F.g.offer(it(20)), 'known');
    eq('older post drawn below', F.g.offer(it(5)), 'draw');
    eq('own post drawn at once', F.g.offer(it(30, { own: true })), 'draw');
    eq('cached post drawn at once', F.g.offer(it(40, { cached: true })), 'draw');
    eq('a new repost of an old note is held', F.g.offer(it(1, { repost: { id: 'r1', pubkey: 'b', created_at: 50 } })), 'hold');
    F.g.drop('e1');
    eq('deleting drops the held repost', F.g.heldCount(), 1);
    F.g.release();
    eq('release draws in order', F.times(), [40, 30, 20, 10, 5]);
    F.g.offer(it(60)); F.g.reset();
    ok('switching feeds releases held posts', F.times()[0] === 60 && F.g.heldCount() === 0);
    eq('pill', [gate.pillLabel(1), gate.pillLabel(3), gate.pillLabel(500)], ['[ ↑ 1 new post ]', '[ ↑ 3 new posts ]', '[ ↑ 99+ new posts ]']);
}
{
    const F = feed(3);
    [5, 6, 7, 4, 8].forEach(n => F.g.offer(it(n)));
    eq('only the newest are drawn', F.times(), [8, 7, 6]);
    eq('the rest wait', F.g.waitingCount(), 2);
    eq('more draws the next ones', [F.g.more(), F.times()], [2, [8, 7, 6, 5, 4]]);
    const G = feed(3); G.tab = 'b';
    eq('other feeds wait', G.g.offer(it(1)), 'wait');
    G.tab = null; G.g.reset();
    eq('and appear on switching', G.times(), [1]);
}

// ---------------------------------------------------------------- phone rules
ok('every phone query needs a touch screen', mob.QUERY.split(',').every(q => q.includes('(pointer: coarse)')));
eq('no relay budget on a laptop', [mob.isMobile(), mob.relayBudget()], [false, 0]);
eq('secondary actions fold', [
    mob.secondaryLabel({ onclick: "toggleBookmark('x')", text: '[s] save' }),
    mob.secondaryLabel({ onclick: "toggleBookmark('x')", text: '[s] saved' }),
    mob.secondaryLabel({ onclick: "openQuoteModal('x')", text: '[q] quote' }),
    mob.secondaryLabel({ text: '[relays]' }),
    mob.secondaryLabel({ href: 'compose.html?d=1' })
], ['Bookmark', 'Remove bookmark', 'Quote', 'Relays holding this', 'Edit']);
eq('primary actions stay', ['likeEvent(1)', 'repostEvent(1)', 'openReplyThread(1)', 'openQuoteModal(1)'].map(o => mob.secondaryLabel({ onclick: o, text: '[reply]' })), [null, null, null, null]);
eq('share stays on the card', mob.secondaryLabel({ onclick: "shareNote('x')", text: '[share]' }), null);
eq('folded actions are grouped', ['Bookmark', 'Copy link', 'Mute account', 'View raw event'].map(mob.secondaryGroup), ['Note', 'Copy', 'Account', 'Details']);
eq('a left swipe advances the tab', mob.swipeTab(['following', 'global', 'search'], 'following', -80), 'global');
eq('a short swipe keeps the tab', mob.swipeTab(['following', 'global', 'search'], 'following', -20), 'following');
eq('the last tab stays put', mob.swipeTab(['following', 'global', 'search'], 'search', -80), 'search');
eq('page names', ['/', '/index.html', '/thread', '/thread.html'].map(mob.pageName), ['index', 'index', 'thread', 'thread']);
eq('badge', ['[NOTIFICATIONS (3)]', '[NOTIFICATIONS (99+)]', '[NOTIFICATIONS]'].map(mob.badgeCount), ['3', '99+', '']);
eq('back fallback', [
    mob.canGoBack({ navCanGoBack: false, length: 5 }),
    mob.canGoBack({ length: 1 }),
    mob.canGoBack({ length: 3, referrer: 'https://other.example/', origin: 'https://p.example' }),
    mob.canGoBack({ length: 3, referrer: 'https://p.example/x', origin: 'https://p.example' })
], [false, false, false, true]);
eq('paging states', ['', '[ asking relays for older notes... ]', paginate.formatNote(5, 'note', 'notes', null),
    paginate.formatNote(5, 'note', 'notes', { allFinish: true }), paginate.formatNote(0, 'note', 'notes', null, '[ no relay had anything older ]')].map(mob.pagingState),
    ['idle', 'busy', 'more', 'done', 'stop']);
{
    const m = new Map();
    const st = { getItem: k => m.has(k) ? m.get(k) : null, setItem: (k, v) => m.set(k, v), removeItem: k => m.delete(k) };
    const k = mob.draftKey('a'.repeat(64), 'post');
    ok('logout clears drafts', session.LOGOUT_PREFIXES.some(p => k.startsWith(p)));
    mob.writeDraft(st, k, 'hello', 1000);
    eq('draft restored', mob.readDraft(st, k, 2000), 'hello');
    eq('old draft expires', [mob.readDraft(st, k, 1000 + 15 * 86400000), m.size], ['', 0]);
    mob.writeDraft(st, k, 'nsec1' + 'q'.repeat(58));
    eq('secret keys are never stored', m.size, 0);
    mob.writeDraft(st, k, 'x'); mob.writeDraft(st, k, '  ');
    eq('emptying clears', m.size, 0);
    m.set(k, '{bad');
    eq('corrupt draft ignored', mob.readDraft(st, k), '');
}
{
    const c = clock(); let open = 0; const log = [];
    const B = mob.createBackStack({ isOpen: () => open > 0, push: () => log.push('push'), back: () => log.push('back'), later: c.setTimeout, leaving: () => false, closeTop: () => { open--; log.push('close'); } });
    open = 1; B.sync(); open = 0; B.sync(); open = 1; B.sync(); c.tick(100);
    eq('handing over keeps one entry', log, ['push']);
    open = 0; B.sync(); c.tick(100); B.popped();
    eq('closing removes the entry', log, ['push', 'back']);
    log.length = 0;
    open = 2; B.sync(); B.popped(); B.popped();
    eq('back closes one overlay at a time', log, ['push', 'close', 'push', 'close']);
}

// ---------------------------------------------------------------- relay budget
{
    const R = (x) => 'wss://' + x + '.example.com';
    const lists = [[R('a'), R('b')], [R('a'), R('c')], [R('d')], [R('mine')]];
    const one = outbox.pickCoveringRelays(lists, [R('mine')], 2);
    ok('budget covers every author first', one.length === 2 && one.includes(R('a')) && one.includes(R('d')));
    eq('no room, no relays', outbox.pickCoveringRelays(lists, [], 0), []);
    eq('wallet relays skipped', outbox.pickCoveringRelays([['wss://nwc.example.com']], [], 3), []);
}

// ---------------------------------------------------------------- slow network
{
    const never = new Promise(() => {});
    eq('fast network wins', await sw.raceNetwork(Promise.resolve('net'), () => 'cache', 50), 'net');
    eq('slow network uses cache', await sw.raceNetwork(never, () => 'cache', 10), 'cache');
    eq('slow without cache keeps waiting', await sw.raceNetwork(new Promise(r => setTimeout(() => r('net'), 40)), () => null, 10), 'net');
    eq('failed network uses cache', await sw.raceNetwork(Promise.reject(new Error('x')), () => 'cache', 50), 'cache');
    ok('clean and .html URLs share a copy', sw.pageKeys('https://p.example/thread?id=1').includes('/thread.html') && sw.pageKeys('https://p.example/?compose=1').includes('/'));
    ok('/og never times out', !sw.canTimeOut({ url: 'https://p.example/og?url=x', mode: 'cors' }));
}

// ---------------------------------------------------------------- vendored tools
{
    const esm = (f) => import('data:text/javascript;base64,' + readFileSync(join(root, 'assets/vendor', f)).toString('base64'));
    const T = await esm('nostr-tools-2.24.1.esm.js'), N49 = await esm('nostr-tools-nip49-2.24.1.esm.js');
    const sk = T.generateSecretKey(), pk = T.getPublicKey(sk);
    const e = JSON.parse(JSON.stringify(T.finalizeEvent({ kind: 1, created_at: 1, tags: [], content: 'x' }, sk)));
    ok('signatures verify', !T.verifyEvent(Object.assign({}, e, { content: 'y' })) && T.verifyEvent(e));
    eq('nip19', T.nip19.decode(T.nip19.noteEncode(e.id)).data, e.id);
    ok('zaps available', typeof T.nip57.getZapEndpoint === 'function' && typeof T.nip57.makeZapRequest === 'function');
    const key = T.nip44.getConversationKey(sk, pk);
    eq('nip44', T.nip44.decrypt(T.nip44.encrypt('hi', key), key), 'hi');
    eq('nip04', await T.nip04.decrypt(sk, pk, await T.nip04.encrypt(sk, pk, 'hi')), 'hi');
    eq('nip49', T.getPublicKey(N49.decrypt(N49.encrypt(sk, 'pw', 4), 'pw')), pk);
}

// ---------------------------------------------------------------- manifest
{
    const man = JSON.parse(read('assets/site.webmanifest'));
    eq('manifest start', [man.start_url, man.scope], ['/', '/']);
    ok('maskable icons', man.icons.filter(i => i.purpose === 'maskable').length === 2);
    ok('icons exist', man.icons.every(i => existsSync(join(root, i.src))));
    ok('shortcuts lead somewhere', man.shortcuts.every(s => { const p = new URL(s.url, 'https://p.example').pathname; return p === '/' || existsSync(join(root, p)); }));
}

// ---------------------------------------------------------------- wiring
for (const f of readdirSync(join(root, 'assets')).filter(f => f.endsWith('.js'))) {
    if (/jsdelivr|esm\.sh|unpkg\.com/.test(read('assets/' + f))) ok(f + ' has no CDN import', false);
}
for (const p of readdirSync(root).filter(f => f.endsWith('.html'))) {
    const s = read(p);
    const at = s.indexOf('nostr-reconnect.js');
    ok(p + ' loads reconnect before relays', at > 0 && at < s.indexOf('nostr-relay.js'));
    ok(p + ' loads the phone module', s.includes('nostr-mobile.js'));
    ok(p + ' draws under the notch', s.includes('viewport-fit=cover'));
    ok(p + ' has no CDN nostr-tools', !/cdn\.jsdelivr\.net\/npm\/nostr-tools/.test(s));
    ok(p + ' offers updates', s.includes('PhosphorMobile.offerUpdate()'));
    ok(p + ' keeps no bare page socket', !/let socket = new WebSocket\(url\)/.test(s));
}
ok('index loads the feed gate', read('index.html').includes('nostr-feed-gate.js'));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
