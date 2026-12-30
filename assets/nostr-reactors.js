/* Who liked, reposted, or zapped a note.

   The counts on a card stay as they are. Tapping the number opens this list.
   Tapping [+] / [t] / [⚡] still likes, reposts, or zaps. */
(function (global) {
    'use strict';

    var HEX64 = /^[0-9a-f]{64}$/;

    function tag(tags, name) {
        if (!Array.isArray(tags)) return null;
        for (var i = 0; i < tags.length; i++) {
            if (Array.isArray(tags[i]) && tags[i][0] === name && typeof tags[i][1] === 'string') return tags[i][1];
        }
        return null;
    }

    function isLikeContent(content) {
        if (global.NostrLike && typeof global.NostrLike.isLikeContent === 'function') {
            return global.NostrLike.isLikeContent(content);
        }
        var c = String(content == null ? '' : content).replace(/[\uFE0E\uFE0F]/g, '').trim();
        return c === '' || c === '+' || c === '\u2764' || c === '\u2665';
    }

    function targetOf(ev) {
        if (!ev || !Array.isArray(ev.tags)) return '';
        var last = '';
        ev.tags.forEach(function (t) {
            if (Array.isArray(t) && t[0] === 'e' && typeof t[1] === 'string') last = t[1];
        });
        return last;
    }

    function zapSender(ev) {
        var desc = tag(ev && ev.tags, 'description');
        if (!desc) return '';
        try {
            var zr = JSON.parse(desc);
            return zr && HEX64.test(zr.pubkey || '') ? zr.pubkey : '';
        } catch (e) { return ''; }
    }

    function zapSats(ev) {
        if (global.NostrGuard && typeof global.NostrGuard.zapSats === 'function') return global.NostrGuard.zapSats(ev);
        return 0;
    }

    /* Turn relay events into unique people for one note. */
    function collect(events, noteId, kind) {
        var deleted = {};
        var people = {};
        (Array.isArray(events) ? events : []).forEach(function (ev) {
            if (!ev || !HEX64.test(ev.pubkey || '')) return;
            if (ev.kind === 5 && Array.isArray(ev.tags)) {
                ev.tags.forEach(function (t) {
                    if (Array.isArray(t) && t[0] === 'e' && t[1]) deleted[t[1] + ':' + ev.pubkey] = true;
                });
            }
        });
        (Array.isArray(events) ? events : []).forEach(function (ev) {
            if (!ev) return;
            if (kind === 'likes') {
                if (ev.kind !== 7 || !isLikeContent(ev.content)) return;
                if (targetOf(ev) !== noteId) return;
                if (deleted[ev.id + ':' + ev.pubkey]) return;
                people[ev.pubkey] = { pubkey: ev.pubkey, sats: 0 };
            } else if (kind === 'reposts') {
                if (ev.kind !== 6 && ev.kind !== 16) return;
                if (targetOf(ev) !== noteId && tag(ev.tags, 'e') !== noteId) return;
                people[ev.pubkey] = { pubkey: ev.pubkey, sats: 0 };
            } else if (kind === 'zaps') {
                if (ev.kind !== 9735) return;
                if (targetOf(ev) !== noteId && tag(ev.tags, 'e') !== noteId) return;
                var sender = zapSender(ev);
                if (!sender) return;
                var sats = zapSats(ev);
                if (!people[sender]) people[sender] = { pubkey: sender, sats: 0 };
                people[sender].sats += sats;
            }
        });
        return Object.keys(people).map(function (k) { return people[k]; });
    }

    function kindFromId(id) {
        if (id.indexOf('metric-likes-') === 0) return { kind: 'likes', id: id.slice(13) };
        if (id.indexOf('metric-reposts-') === 0) return { kind: 'reposts', id: id.slice(15) };
        if (id.indexOf('metric-zaps-') === 0) return { kind: 'zaps', id: id.slice(12) };
        return null;
    }

    function titleFor(kind) {
        if (kind === 'likes') return '> LIKED_BY';
        if (kind === 'reposts') return '> REPOSTED_BY';
        return '> ZAPPED_BY';
    }

    function nameOf(pubkey) {
        var person = global.NostrHub && global.NostrHub.people && global.NostrHub.people.get(pubkey);
        if (person && person.name) return person.name;
        return pubkey.slice(0, 8);
    }

    function profileHref(pubkey) {
        if (global.NostrPointer && global.NostrPointer.profileUrl) return global.NostrPointer.profileUrl(pubkey);
        return 'profile.html?pubkey=' + pubkey;
    }

    function openList(noteId, kind) {
        var doc = global.document;
        var modal = doc.getElementById('reactorsModal');
        if (!modal) {
            modal = doc.createElement('div');
            modal.id = 'reactorsModal';
            modal.className = 't-modal';
            modal.innerHTML = '<div class="t-modal-content" style="max-width:450px;">'
                + '<div class="t-card-header" id="reactorsTitle">> LIKED_BY</div>'
                + '<div id="reactorsBody" class="fs-small">[ asking relays... ]</div>'
                + '<div class="text-right mt-3"><button type="button" class="t-btn t-btn-sm" id="reactorsClose">[CLOSE]</button></div>'
                + '</div>';
            doc.body.appendChild(modal);
            modal.addEventListener('click', function (e) { if (e.target === modal) modal.style.display = 'none'; });
            doc.getElementById('reactorsClose').addEventListener('click', function () { modal.style.display = 'none'; });
        }
        doc.getElementById('reactorsTitle').textContent = titleFor(kind);
        var body = doc.getElementById('reactorsBody');
        body.textContent = '[ asking relays... ]';
        modal.style.display = 'flex';

        var hub = global.NostrHub;
        var kinds = kind === 'likes' ? [7, 5] : kind === 'reposts' ? [6, 16] : [9735];
        var wait = hub && hub.waitForSockets ? hub.waitForSockets(5000) : Promise.resolve([]);
        wait.then(function (open) {
            if (!hub || !hub.query || !open.length) return { events: [] };
            return hub.query(open, [{ '#e': [noteId], kinds: kinds, limit: 500 }], { timeoutMs: 6000 });
        }).then(function (res) {
            var rows = collect(res && res.events, noteId, kind);
            rows.forEach(function (row) {
                if (hub && hub.people) hub.people.want(row.pubkey);
            });
            if (!rows.length) {
                body.textContent = '[ nobody yet ]';
                return;
            }
            body.textContent = '';
            rows.forEach(function (row) {
                var a = doc.createElement('a');
                a.href = profileHref(row.pubkey);
                a.className = 'd-block py-1';
                a.style.color = 'inherit';
                a.style.textDecoration = 'none';
                a.textContent = nameOf(row.pubkey) + (kind === 'zaps' && row.sats ? ' · ' + row.sats + ' sats' : '');
                body.appendChild(a);
            });
            setTimeout(function () {
                Array.prototype.forEach.call(body.querySelectorAll('a'), function (a, i) {
                    var row = rows[i];
                    if (!row) return;
                    a.textContent = nameOf(row.pubkey) + (kind === 'zaps' && row.sats ? ' · ' + row.sats + ' sats' : '');
                });
            }, 1200);
        }).catch(function () {
            body.textContent = '[ could not load the list ]';
        });
    }

    function install() {
        if (!global.document) return;
        global.document.addEventListener('click', function (e) {
            var span = e.target && e.target.closest ? e.target.closest('span[id^="metric-"]') : null;
            if (!span) return;
            var parsed = kindFromId(span.id || '');
            if (!parsed || !HEX64.test(parsed.id)) return;
            e.preventDefault();
            e.stopPropagation();
            openList(parsed.id, parsed.kind);
        }, true);
        if (!global.document.getElementById('phReactorsCss')) {
            var style = global.document.createElement('style');
            style.id = 'phReactorsCss';
            style.textContent = 'span[id^="metric-likes-"],span[id^="metric-reposts-"],span[id^="metric-zaps-"]{cursor:pointer;text-decoration:underline;text-underline-offset:2px;}';
            (global.document.head || global.document.documentElement).appendChild(style);
        }
    }

    var api = { collect: collect, zapSender: zapSender, isLikeContent: isLikeContent, kindFromId: kindFromId, install: install };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    global.NostrReactors = api;
    if (global.document) {
        if (global.NostrHub && global.NostrHub.ready) global.NostrHub.ready(install);
        else if (global.document.readyState === 'loading') global.document.addEventListener('DOMContentLoaded', install);
        else install();
    }
})(typeof window !== 'undefined' ? window : globalThis);
