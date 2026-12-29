/* Notification rules: what kind a notification is, who sent a zap, how likes
   on one note fold together, and the unread count in the navigation. */
(function (global) {
    'use strict';

    var HEX64 = /^[0-9a-f]{64}$/;
    var KINDS = [1, 1111, 6, 7, 16, 9735, 20, 21, 22, 34235, 34236];
    var SEEN_PREFIX = 'phosphor_notif_seen:';

    function tagValue(ev, name) {
        var tags = (ev && ev.tags) || [];
        for (var i = 0; i < tags.length; i++) if (Array.isArray(tags[i]) && tags[i][0] === name) return tags[i][1];
        return null;
    }

    function typeOf(ev) {
        if (!ev) return null;
        if (ev.kind === 7) return 'likes';
        if (ev.kind === 6 || ev.kind === 16) return 'reposts';
        if (ev.kind === 9735) return 'zaps';
        return KINDS.indexOf(ev.kind) !== -1 ? 'mentions' : null;
    }

    function targets(ev, me) {
        return !!me && (ev.tags || []).some(function (t) { return Array.isArray(t) && t[0] === 'p' && t[1] === me; });
    }

    /* The receipt is signed by the wallet; the sender is inside `description`. */
    function parseZap(ev) {
        if (!ev || ev.kind !== 9735 || !global.NostrGuard) return null;
        var sats = global.NostrGuard.zapSats(ev);
        if (!sats) return null;
        var req;
        try { req = JSON.parse(tagValue(ev, 'description')); } catch (e) { return null; }
        if (!global.NostrGuard.isEvent(req) || req.kind !== 9734) return null;
        var recipient = tagValue(ev, 'p');
        if (!recipient || tagValue(req, 'p') !== recipient) return null;
        var target = tagValue(ev, 'e');
        return {
            sender: req.pubkey, recipient: recipient, sats: sats, request: req,
            comment: req.content.trim().slice(0, 500),
            target: HEX64.test(target || '') ? target : ''
        };
    }

    function actorOf(ev) {
        if (ev.kind !== 9735) return ev.pubkey;
        var z = parseZap(ev);
        return z ? z.sender : null;
    }

    function counts(ev, me) {
        if (!typeOf(ev) || !targets(ev, me)) return false;
        var actor = actorOf(ev);
        if (!actor || actor === me) return false;
        if (global.NostrMute && global.NostrMute.session.shouldHide(ev.kind === 9735 ? { id: ev.id, pubkey: actor, tags: ev.tags, content: '' } : ev)) return false;
        return true;
    }

    /* NIP-25: the last `e` tag is the liked note. */
    function likeTarget(ev) {
        var tags = (ev && ev.tags) || [];
        for (var i = tags.length - 1; i >= 0; i--) {
            if (Array.isArray(tags[i]) && tags[i][0] === 'e') return HEX64.test(tags[i][1] || '') ? tags[i][1] : '';
        }
        return '';
    }

    /* One group per liked note, one entry per person, newest first. */
    function createGroups() {
        var groups = {};
        return {
            add: function (key, ev) {
                var g = groups[key] || (groups[key] = { key: key, events: [], cardId: null });
                if (g.events.some(function (e) { return e.id === ev.id; })) return null;
                var prev = g.events.filter(function (e) { return e.pubkey === ev.pubkey; })[0];
                if (prev && prev.created_at >= ev.created_at) return null;
                g.events = g.events.filter(function (e) { return e !== prev; });
                g.events.push(ev);
                g.events.sort(function (a, b) { return b.created_at - a.created_at; });
                return g;
            },
            get: function (key) { return groups[key] || null; }
        };
    }

    /* The words between and after the (at most two) names shown. */
    function groupPhrase(n, verb) {
        var rest = Math.max(0, n - 2);
        return {
            shown: Math.min(n, 2),
            joiner: n === 2 ? ' and ' : ', ',
            tail: (rest ? ' and ' + rest + (rest === 1 ? ' other' : ' others') : '') + ' ' + verb
        };
    }

    function readSeen(storage, me) {
        var v = parseInt(storage.getItem(SEEN_PREFIX + me), 10);
        return isFinite(v) && v > 0 ? v : 0;
    }

    function markSeen(storage, me, at) {
        var now = Math.floor(Date.now() / 1000);
        var v = Math.min(Math.max(readSeen(storage, me), at || now), now + 60);
        try { storage.setItem(SEEN_PREFIX + me, String(v)); } catch (e) {}
        return v;
    }

    function badgeLabel(n) {
        return n > 0 ? '[NOTIFICATIONS (' + (n > 99 ? '99+' : n) + ')]' : '[NOTIFICATIONS]';
    }

    function startBadge() {
        var hub = global.NostrHub;
        var link = global.document.getElementById('navNotifBtn');
        if (!link || /\/notifications(\.html)?$/.test(global.location.pathname)) return;
        var active = null, stop = null;

        function sync() {
            var me = hub.me();
            if (me === active) return;
            if (stop) stop();
            stop = null;
            active = me;
            link.textContent = badgeLabel(0);
            if (!me) return;
            var storage = global.localStorage;
            /* The first visit starts counting from now. */
            var since = readSeen(storage, me) || markSeen(storage, me);
            var unread = {};
            hub.ownRelays().then(function (relays) {
                if (active !== me) return;
                stop = hub.subscribe([
                    { kinds: KINDS, '#p': [me], since: since + 1, limit: 100 },
                    { kinds: [10000], authors: [me], limit: 1 }
                ], function (ev) {
                    if (ev.kind === 10000) {
                        if (global.NostrMute && global.NostrMute.session.absorb(ev, me).changed) paint();
                        return;
                    }
                    if (ev.created_at <= since || unread[ev.id] || !counts(ev, me)) return;
                    unread[ev.id] = ev;
                    paint();
                }, relays);
            });
            function paint() {
                if (active !== me) return;
                var n = Object.keys(unread).filter(function (id) { return counts(unread[id], me); }).length;
                link.textContent = badgeLabel(n);
                link.style.fontWeight = n ? 'bold' : '';
            }
        }
        sync();
        setInterval(sync, 2000);
    }

    var api = {
        KINDS: KINDS, typeOf: typeOf, targets: targets, parseZap: parseZap, actorOf: actorOf, counts: counts,
        likeTarget: likeTarget, createGroups: createGroups, groupPhrase: groupPhrase, readSeen: readSeen, markSeen: markSeen, badgeLabel: badgeLabel
    };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    global.NostrNotify = api;
    if (global.document && global.NostrHub) global.NostrHub.ready(startBadge);
})(typeof window !== 'undefined' ? window : globalThis);
