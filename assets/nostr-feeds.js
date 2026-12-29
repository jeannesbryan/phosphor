/* Custom feeds from NIP-51 lists: follow sets (kind 30000) and followed
   hashtags (kind 10015).

   Only public items are read. Encrypted private items in `.content` are kept
   untouched on every edit, so nothing another client stored there is lost. */
(function (global) {
    'use strict';

    var KIND_SET = 30000;
    var KIND_INTERESTS = 10015;
    var HEX64 = /^[0-9a-f]{64}$/;
    var NOTE_KINDS = [1, 20, 21, 22, 34235, 34236, 1301, 30023];

    function tag(ev, name) {
        var t = ((ev && ev.tags) || []).filter(function (x) { return Array.isArray(x) && x[0] === name; })[0];
        return t && typeof t[1] === 'string' ? t[1] : null;
    }

    function values(ev, name, clean) {
        var out = [];
        ((ev && ev.tags) || []).forEach(function (t) {
            if (!Array.isArray(t) || t[0] !== name) return;
            var v = clean(t[1]);
            if (v && out.indexOf(v) === -1) out.push(v);
        });
        return out;
    }

    function cleanTag(v) {
        var s = String(v || '').trim().replace(/^#/, '').toLowerCase();
        return /^[\p{L}\p{N}_\-]{1,64}$/u.test(s) ? s : null;
    }

    function cleanPk(v) { return typeof v === 'string' && HEX64.test(v) ? v : null; }

    function parseSet(ev) {
        if (!ev || ev.kind !== KIND_SET) return null;
        var d = tag(ev, 'd') || '';
        return {
            key: 'set:' + d, type: 'set', d: d, event: ev,
            title: (tag(ev, 'title') || tag(ev, 'name') || d || 'Untitled').slice(0, 60),
            members: values(ev, 'p', cleanPk),
            hasPrivate: !!(ev.content && ev.content.trim())
        };
    }

    function interests(ev) { return ev && ev.kind === KIND_INTERESTS ? values(ev, 't', cleanTag) : []; }

    function filterFor(feed) {
        if (!feed) return null;
        if (feed.type === 'set') return feed.members.length ? { kinds: NOTE_KINDS.concat([6, 16]), authors: feed.members.slice(0, 1000) } : null;
        return feed.tags.length ? { kinds: NOTE_KINDS.slice(), '#t': feed.tags.slice(0, 200) } : null;
    }

    function matches(feed, ev) {
        if (!feed || !ev) return false;
        if (feed.type === 'set') return feed.members.indexOf(ev.pubkey) !== -1;
        return values(ev, 't', cleanTag).some(function (t) { return feed.tags.indexOf(t) !== -1; });
    }

    function newer(a, b) {
        if (!b) return true;
        return a.created_at !== b.created_at ? a.created_at > b.created_at : String(a.id) < String(b.id);
    }

    function stamp(prev) { return Math.max(Math.floor(Date.now() / 1000), prev ? prev.created_at + 1 : 0); }

    function slug(title) {
        var s = String(title || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
        return (s || 'set') + '-' + Math.random().toString(36).slice(2, 7);
    }

    function editSet(prev, me, change) {
        var tags = prev ? prev.tags.map(function (t) { return t.slice(); }) : [['d', slug(change.title)], ['title', String(change.title).trim().slice(0, 60)]];
        if (change.remove) tags = tags.filter(function (t) { return !(t[0] === 'p' && t[1] === change.remove); });
        if (change.add && cleanPk(change.add) && !tags.some(function (t) { return t[0] === 'p' && t[1] === change.add; })) tags.push(['p', change.add]);
        return { kind: KIND_SET, pubkey: me, created_at: stamp(prev), tags: tags, content: prev ? prev.content : '' };
    }

    function editInterests(prev, me, value, add) {
        var v = cleanTag(value);
        if (!v) return null;
        var tags = (prev ? prev.tags : []).filter(function (t) { return !(t[0] === 't' && cleanTag(t[1]) === v); }).map(function (t) { return t.slice(); });
        if (add) tags.push(['t', v]);
        return { kind: KIND_INTERESTS, pubkey: me, created_at: stamp(prev), tags: tags, content: prev ? prev.content : '' };
    }

    function deletionFor(ev, me) {
        return { kind: 5, pubkey: me, created_at: stamp(ev), content: '', tags: [['e', ev.id], ['a', KIND_SET + ':' + me + ':' + (tag(ev, 'd') || '')], ['k', String(KIND_SET)]] };
    }

    function createStore(me) {
        var sets = {};
        var deleted = {};
        var list = null;
        var loaded = false;
        var listeners = [];
        var changed = function () { listeners.forEach(function (fn) { fn(); }); };

        function absorb(ev) {
            if (!ev || ev.pubkey !== me) return false;
            if (ev.kind === KIND_INTERESTS && newer(ev, list)) { list = ev; return true; }
            if (ev.kind === KIND_SET) {
                var d = tag(ev, 'd') || '';
                if (deleted[d] && ev.created_at <= deleted[d]) return false;
                if (newer(ev, sets[d])) { sets[d] = ev; return true; }
            }
            return false;
        }

        function load() {
            var hub = global.NostrHub;
            return hub.ownRelays().then(function (own) { return hub.waitForSockets(8000, own); }).then(function (open) {
                return hub.query(open, [{ kinds: [KIND_SET, KIND_INTERESTS], authors: [me], limit: 200 }], { timeoutMs: 6000 });
            }).then(function (r) {
                var mine = r.events.filter(function (e) { return e.pubkey === me; });
                return Promise.all(mine.map(function (e) { return global.NostrGuard.verify(e); })).then(function (oks) {
                    mine.forEach(function (e, i) { if (oks[i]) absorb(e); });
                    /* Overwriting a list nobody confirmed is how lists get wiped. */
                    loaded = r.answered > 0 && oks.every(Boolean);
                    changed();
                    return loaded;
                });
            });
        }

        function publish(tpl) {
            if (!loaded) return Promise.reject(new Error('Your lists have not loaded from the relays yet.'));
            if (!global.nostr || !global.nostr.signEvent) return Promise.reject(new Error('Not logged in!'));
            var hub = global.NostrHub;
            return Promise.resolve(global.nostr.signEvent(tpl)).then(function (signed) {
                return hub.ownRelays().then(function (own) {
                    return global.NostrRelay.publish(hub.openSockets(own).map(function (e) { return e.socket; }), signed, { timeoutMs: 6000 });
                }).then(function (r) {
                    if (!r.accepted.length) throw new Error('No relay accepted the change.');
                    absorb(signed);
                    changed();
                    return signed;
                });
            });
        }

        return {
            me: me, load: load, absorb: absorb, publish: publish,
            ready: function () { return loaded; },
            onChange: function (fn) { listeners.push(fn); },
            interestsEvent: function () { return list; },
            tags: function () { return interests(list); },
            setEvent: function (d) { return sets[d] || null; },
            feeds: function () {
                var out = Object.keys(sets).map(function (d) { return parseSet(sets[d]); })
                    .sort(function (a, b) { return a.title.localeCompare(b.title); });
                var t = interests(list);
                if (t.length) out.unshift({ key: 'tags', type: 'tags', title: '#FOLLOWED', tags: t });
                t.forEach(function (x) { out.push({ key: 'tag:' + x, type: 'tags', title: '#' + x, tags: [x] }); });
                return out;
            },
            removeSet: function (d) {
                var ev = sets[d];
                if (!ev) return Promise.resolve();
                return publish(deletionFor(ev, me)).then(function (del) { deleted[d] = del.created_at; delete sets[d]; changed(); });
            }
        };
    }

    function fail(err) { global.alert('> ERROR: ' + ((err && err.message) || 'Could not save the list.')); }

    function parseAccount(text) {
        var s = String(text || '').trim().replace(/^nostr:/, '');
        if (cleanPk(s.toLowerCase())) return s.toLowerCase();
        var d = global.NostrNote.nip19Decode(s);
        return d && (d.type === 'npub' || d.type === 'nprofile') ? d.pubkey : null;
    }

    /* ------------------------------------------------------------ timeline UI */
    function mountPanel(opts) {
        var hub = global.NostrHub;
        var el = hub.el, btn = hub.button;
        hub.style('.ph-feed-row{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:10px;}'
            + '.ph-feed-row .t-input{flex:1;min-width:160px;margin:0;width:auto;}'
            + '.ph-member{display:flex;justify-content:space-between;align-items:center;gap:8px;padding:4px 0;font-size:13px;border-bottom:1px dashed var(--t-green-dim);}'
            + '.ph-members{max-height:260px;overflow-y:auto;margin-bottom:10px;}');
        var root = opts.root;
        var store = createStore(opts.pubkey);
        var bar = el('div', 'ph-feed-row');
        var editor = el('div', 'border-dashed p-3 mb-3 bg-surface');
        var status = el('div', 'fs-small text-muted mb-3');
        editor.hidden = true;
        [bar, editor, status].forEach(function (n) { root.appendChild(n); });
        var activeKey = null, editing = false, loading = true, busy = false;

        function input(ph) { var i = el('input', 't-input'); i.type = 'text'; i.placeholder = ph; i.setAttribute('aria-label', ph); return i; }
        function row() { var r = el('div', 'ph-feed-row'); Array.prototype.forEach.call(arguments, function (n) { r.appendChild(n); }); return r; }
        function onEnter(i, fn) { i.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); fn(); } }); }
        function active() { return store.feeds().filter(function (f) { return f.key === activeKey; })[0] || null; }

        function save(work, after) {
            if (busy) return;
            busy = true;
            editor.style.opacity = '.6';
            Promise.resolve().then(work).then(function (r) { if (after) after(r); }, fail).then(function () {
                busy = false; editor.style.opacity = ''; draw();
            });
        }

        function select(key) {
            activeKey = key;
            draw();
            var f = active();
            opts.onSelect(f, filterFor(f));
        }

        function drawEditor() {
            editor.textContent = '';
            editor.hidden = !editing;
            if (!editing) return;
            if (!store.ready()) { editor.appendChild(el('div', 'fs-small text-muted', loading ? '[ Loading your lists... ]' : '[ Lists could not be loaded, so editing is off. ]')); return; }

            var f = active();
            if (f && f.type === 'set') {
                editor.appendChild(el('div', 'font-bold mb-2', '> EDIT SET: ' + f.title));
                if (f.hasPrivate) editor.appendChild(el('div', 'fs-small text-muted mb-2', 'This set also has encrypted private members. They are kept, but not shown here.'));
                var members = el('div', 'ph-members');
                f.members.forEach(function (pk) {
                    hub.people.want(pk);
                    var p = hub.people.get(pk);
                    var m = el('div', 'ph-member');
                    var a = el('a', '', p ? p.name : '@' + pk.slice(0, 8));
                    a.href = 'profile.html?pubkey=' + pk;
                    a.setAttribute('data-member', pk);
                    m.appendChild(a);
                    m.appendChild(btn('[remove]', function () { save(function () { return store.publish(editSet(store.setEvent(f.d), store.me, { remove: pk })); }); }, 't-feed-btn text-danger'));
                    members.appendChild(m);
                });
                if (!f.members.length) members.appendChild(el('div', 'fs-small text-muted', 'No members yet.'));
                editor.appendChild(members);

                var who = input('Add by name, npub or hex');
                var hits = el('div', 'mb-2');
                var add = function (pk) { save(function () { return store.publish(editSet(store.setEvent(f.d), store.me, { add: pk })); }); };
                var search = function () {
                    var pk = parseAccount(who.value);
                    if (pk) return add(pk);
                    hits.textContent = '';
                    var found = global.NostrMention.rank(hub.people.all(), who.value.trim().replace(/^@/, ''), hub.following(), 6)
                        .filter(function (p) { return f.members.indexOf(p.pubkey) === -1; });
                    if (!who.value.trim()) return;
                    if (!found.length) hits.appendChild(el('div', 'fs-small text-muted', 'No known account matches. Paste an npub.'));
                    found.forEach(function (p) { hits.appendChild(btn('[+ ' + p.name + ']', function () { add(p.pubkey); }, 't-feed-btn text-success')); });
                };
                who.addEventListener('input', function () { if (!parseAccount(who.value)) search(); else hits.textContent = ''; });
                onEnter(who, search);
                editor.appendChild(row(who, btn('[ADD]', search)));
                editor.appendChild(hits);
                editor.appendChild(row(btn('[DELETE SET]', function () {
                    if (global.confirm('> Delete the set "' + f.title + '"?')) save(function () { return store.removeSet(f.d); });
                }, 't-btn t-btn-sm danger')));
            }

            editor.appendChild(el('div', 'font-bold mb-2 mt-3', '> NEW FOLLOW SET'));
            var name = input('Set name, e.g. Friends');
            name.maxLength = 60;
            var create = function () {
                if (!name.value.trim()) return global.alert('> ERROR: Give the set a name.');
                save(function () { return store.publish(editSet(null, store.me, { title: name.value })); }, function (ev) { select(parseSet(ev).key); });
            };
            onEnter(name, create);
            editor.appendChild(row(name, btn('[CREATE]', create)));

            editor.appendChild(el('div', 'font-bold mb-2 mt-3', '> FOLLOWED HASHTAGS'));
            var chips = el('div', 'ph-feed-row');
            store.tags().forEach(function (t) {
                var c = btn('#' + t + ' ×', function () { save(function () { return store.publish(editInterests(store.interestsEvent(), store.me, t, false)); }); }, 't-btn t-btn-sm ghost');
                c.title = 'Unfollow #' + t;
                chips.appendChild(c);
            });
            editor.appendChild(chips);
            var tg = input('hashtag');
            var follow = function () {
                var tpl = editInterests(store.interestsEvent(), store.me, tg.value, true);
                if (!tpl) return global.alert('> ERROR: Enter a valid hashtag.');
                save(function () { return store.publish(tpl); });
            };
            onEnter(tg, follow);
            editor.appendChild(row(tg, btn('[FOLLOW]', follow)));
            editor.appendChild(el('div', 'fs-small text-muted', 'Sets and followed hashtags are public lists (NIP-51).'));
        }

        function draw() {
            var feeds = store.feeds();
            bar.textContent = '';
            feeds.forEach(function (f) {
                bar.appendChild(btn('[' + f.title + ']', function () { select(f.key); }, 't-btn t-btn-sm' + (f.key === activeKey ? '' : ' ghost')));
            });
            bar.appendChild(btn(editing ? '[DONE]' : '[MANAGE]', function () {
                editing = !editing;
                if (editing) hub.following().slice(0, 400).forEach(hub.people.want);
                draw();
            }, 't-btn t-btn-sm ghost'));
            var f = active();
            status.textContent = loading ? '[ Loading your feeds... ]'
                : !store.ready() && !feeds.length ? '[ Could not load your feeds from the relays ]'
                : !feeds.length ? '[ No custom feeds yet. Use MANAGE to create a follow set or follow a hashtag. ]'
                : f && !filterFor(f) ? '[ This set has no public members yet ]' : '';
            drawEditor();
        }

        hub.people.onChange(function (p) {
            editor.querySelectorAll('[data-member="' + p.pubkey + '"]').forEach(function (a) { a.textContent = p.name; });
        });
        store.onChange(function () {
            if (loading) return;
            var feeds = store.feeds();
            if (!active()) activeKey = feeds.length ? feeds[0].key : null;
            var f = active();
            opts.onSelect(f, filterFor(f));
        });
        draw();
        store.load().catch(function () {}).then(function () {
            loading = false;
            var feeds = store.feeds();
            if (!feeds.length && store.ready()) editing = true;
            select(feeds.length ? feeds[0].key : null);
        });
        return { current: active };
    }

    /* Follow toggle on hashtag.html. */
    function mountHashtagToggle(holder, value, pubkey) {
        var hub = global.NostrHub;
        var store = createStore(pubkey);
        var b = hub.button('[...]', function () {
            var on = store.tags().indexOf(value) !== -1;
            b.disabled = true;
            store.publish(editInterests(store.interestsEvent(), pubkey, value, !on)).then(null, fail).then(draw);
        });
        function draw() {
            var on = store.tags().indexOf(value) !== -1;
            b.disabled = !store.ready();
            b.textContent = !store.ready() ? '[UNAVAILABLE]' : on ? '[UNFOLLOW]' : '[FOLLOW]';
        }
        b.disabled = true;
        holder.appendChild(b);
        store.load().catch(function () {}).then(draw);
    }

    var api = {
        parseSet: parseSet, interests: interests, cleanTag: cleanTag, filterFor: filterFor, matches: matches,
        editSet: editSet, editInterests: editInterests, deletionFor: deletionFor, createStore: createStore,
        parseAccount: parseAccount, mountPanel: mountPanel, mountHashtagToggle: mountHashtagToggle
    };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    global.NostrFeeds = api;
})(typeof window !== 'undefined' ? window : globalThis);
