/* Mentions: names on rendered @mentions, and account suggestions while typing
   `@` in a composer.

   Picking a suggestion leaves a readable `@name` in the textarea. It becomes
   `nostr:npub1…` only when the note is built (NostrNote.withContentTags). */
(function (global) {
    'use strict';

    var FIELDS = ['postContentInput', 'replyContentInput', 'quoteContentInput', 'editContentInput', 'articleContent'];
    var SEARCH_RELAYS = ['wss://search.nos.today', 'wss://relay.nostr.band'];
    var chosen = {};   // token (without @) -> pubkey

    /* The `@query` right before the caret, or null. */
    function queryAt(text, caret) {
        var before = String(text || '').slice(0, caret);
        var m = /(^|[\s(\[{"'])@([\p{L}\p{N}_.\-]{0,40})$/u.exec(before);
        if (!m) return null;
        return { query: m[2], start: caret - m[2].length - 1, end: caret };
    }

    function rank(list, query, followed, limit) {
        var q = String(query || '').toLowerCase();
        var fol = {};
        (followed || []).forEach(function (pk) { fol[pk] = true; });
        var scored = [];
        (list || []).forEach(function (p) {
            if (!p || !p.name) return;
            var fields = [p.name, p.username, p.nip05].filter(Boolean).map(function (s) { return String(s).toLowerCase(); });
            var score = -1;
            if (!q) score = fol[p.pubkey] ? 1 : -1;
            else fields.forEach(function (f) {
                var flat = f.replace(/\s+/g, '');
                var s = (f === q || flat === q) ? 4 : (f.indexOf(q) === 0 || flat.indexOf(q) === 0) ? 3
                    : f.split(/[\s_.\-@]+/).some(function (w) { return w.indexOf(q) === 0; }) ? 2
                    : flat.indexOf(q) !== -1 ? 1 : -1;
                if (s > score) score = s;
            });
            if (score < 0) return;
            scored.push({ p: p, s: score + (fol[p.pubkey] ? 10 : 0) });
        });
        scored.sort(function (a, b) { return b.s - a.s || a.p.name.localeCompare(b.p.name); });
        return scored.slice(0, limit || 6).map(function (x) { return x.p; });
    }

    function tokenFor(person) {
        var base = String(person.username || person.name || '').toLowerCase()
            .replace(/\s+/g, '_').replace(/[^\p{L}\p{N}_\-]/gu, '').slice(0, 24) || 'user';
        var token = base;
        if (chosen[token] && chosen[token] !== person.pubkey) token = base + '_' + person.pubkey.slice(0, 6);
        chosen[token] = person.pubkey;
        return token;
    }

    function expand(text) {
        if (typeof text !== 'string' || !global.NostrNote) return text;
        return text.replace(/(^|[^\p{L}\p{N}_.\/@])@([\p{L}\p{N}_\-]+)/gu, function (all, lead, token) {
            if (!Object.prototype.hasOwnProperty.call(chosen, token)) return all;
            return lead + 'nostr:' + global.NostrNote.npubEncode(chosen[token]);
        });
    }

    function insert(text, at, token) {
        var piece = '@' + token + ' ';
        return { text: text.slice(0, at.start) + piece + text.slice(at.end), caret: at.start + piece.length };
    }

    // ------------------------------------------------------------ browser
    function paint(p) {
        global.document.querySelectorAll('[data-mention="' + p.pubkey + '"]').forEach(function (n) { n.textContent = '@' + p.name; });
    }

    function install() {
        var hub = global.NostrHub;
        hub.people.onChange(paint);
        hub.people.load();
        var fields = FIELDS.map(function (id) { return global.document.getElementById(id); }).filter(Boolean);
        if (!fields.length) return;

        hub.style('.ph-suggest{position:absolute;z-index:10050;background:var(--bg-surface);border:1px solid var(--t-green);'
            + 'max-height:280px;overflow-y:auto;box-shadow:0 6px 18px rgba(0,0,0,.7);}'
            + '.ph-suggest-item{display:flex;gap:10px;align-items:center;width:100%;padding:7px 10px;background:none;border:none;'
            + 'color:var(--t-green);font:inherit;font-size:13px;text-align:left;cursor:pointer;}'
            + '.ph-suggest-item.active{background:rgba(var(--t-accent-rgb),.18);}'
            + '.ph-suggest-pic{width:26px;height:26px;flex:0 0 26px;object-fit:cover;border:1px solid var(--t-green-dim);'
            + 'display:flex;align-items:center;justify-content:center;font-size:11px;}'
            + '.ph-suggest-main{min-width:0;display:flex;flex-direction:column;}'
            + '.ph-suggest-main span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}'
            + '.ph-suggest-sub{opacity:.65;font-size:11px;}');

        var box = hub.el('div', 'ph-suggest');
        box.setAttribute('role', 'listbox');
        box.hidden = true;
        global.document.body.appendChild(box);
        var state = { field: null, at: null, items: [], index: 0 };
        var searchTimer = null;
        var searched = {};
        var warmed = false;

        function hide() { box.hidden = true; state.field = null; state.at = null; state.items = []; }

        function pick(i) {
            var p = state.items[i];
            if (!p || !state.field) return;
            var field = state.field;
            var next = insert(field.value, state.at, tokenFor(p));
            field.value = next.text;
            hide();
            field.focus();
            field.setSelectionRange(next.caret, next.caret);
        }

        function draw() {
            box.textContent = '';
            var fol = hub.following();
            state.items.forEach(function (p, i) {
                var row = hub.button('', function () { pick(i); }, 'ph-suggest-item' + (i === state.index ? ' active' : ''));
                row.setAttribute('role', 'option');
                row.setAttribute('aria-selected', i === state.index ? 'true' : 'false');
                row.addEventListener('mousedown', function (e) { e.preventDefault(); });
                var pic;
                if (p.picture) { pic = hub.el('img', 'ph-suggest-pic'); pic.src = p.picture; pic.alt = ''; pic.loading = 'lazy'; }
                else pic = hub.el('span', 'ph-suggest-pic', p.name.slice(0, 1).toUpperCase());
                var main = hub.el('span', 'ph-suggest-main');
                main.appendChild(hub.el('span', '', p.name));
                main.appendChild(hub.el('span', 'ph-suggest-sub',
                    (p.nip05 || '@' + p.pubkey.slice(0, 8)) + (fol.indexOf(p.pubkey) !== -1 ? ' · following' : '')));
                row.appendChild(pic);
                row.appendChild(main);
                box.appendChild(row);
            });
            var r = state.field.getBoundingClientRect();
            box.style.left = (r.left + global.scrollX) + 'px';
            box.style.top = (r.bottom + global.scrollY + 2) + 'px';
            box.style.width = Math.min(Math.max(r.width, 240), 420, global.innerWidth - r.left - 8) + 'px';
            box.hidden = false;
            var active = box.children[state.index];
            if (active && active.scrollIntoView) active.scrollIntoView({ block: 'nearest' });
        }

        function refresh() {
            if (!state.field || !state.at) return;
            var prev = state.moved ? state.items[state.index] : null;
            var muted = global.NostrMute ? global.NostrMute.session.state().pubkeys : [];
            var pool = hub.people.all().filter(function (p) { return muted.indexOf(p.pubkey) === -1; });
            state.items = rank(pool, state.at.query, hub.following(), 6);
            if (!state.items.length) { box.hidden = true; return; }
            var keep = prev ? state.items.findIndex(function (p) { return p.pubkey === prev.pubkey; }) : -1;
            state.index = keep > 0 ? keep : 0;
            draw();
        }

        function search(q) {
            clearTimeout(searchTimer);
            var key = q.toLowerCase();
            if (key.length < 3 || searched[key]) return;
            searchTimer = setTimeout(function () {
                searched[key] = true;
                hub.queryUrls(SEARCH_RELAYS, [{ kinds: [0], search: key, limit: 8 }], {
                    timeoutMs: 5000,
                    onEvent: function (ev) {
                        if (ev.kind !== 0) return;
                        global.NostrGuard.verify(ev).then(function (ok) { if (ok && hub.people.absorb(ev)) refresh(); });
                    }
                });
            }, 400);
        }

        function update(field) {
            var at = queryAt(field.value, field.selectionStart);
            if (!at) { hide(); return; }
            if (!warmed) { warmed = true; hub.following().slice(0, 400).forEach(hub.people.want); }
            state.field = field;
            state.at = at;
            state.items = [];
            state.index = 0;
            state.moved = false;
            refresh();
            search(at.query);
        }

        var redraw = null;
        hub.people.onChange(function () {
            if (!state.field || redraw) return;
            redraw = setTimeout(function () { redraw = null; refresh(); }, 100);
        });

        fields.forEach(function (field) {
            field.addEventListener('input', function () { update(field); });
            field.addEventListener('blur', function () { setTimeout(function () { if (state.field === field) hide(); }, 150); });
            field.addEventListener('keydown', function (e) {
                if (box.hidden || state.field !== field) return;
                var n = state.items.length;
                if (e.key === 'ArrowDown') state.index = (state.index + 1) % n;
                else if (e.key === 'ArrowUp') state.index = (state.index - 1 + n) % n;
                else if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); e.stopPropagation(); pick(state.index); return; }
                else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); hide(); return; }
                else return;
                e.preventDefault();
                state.moved = true;
                draw();
            }, true);
        });
    }

    var api = { queryAt: queryAt, rank: rank, tokenFor: tokenFor, expand: expand, insert: insert };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    global.NostrMention = api;
    if (global.document && global.NostrHub) global.NostrHub.ready(install);
})(typeof window !== 'undefined' ? window : globalThis);
