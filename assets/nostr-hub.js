/* Shared access to the relay sockets a page already holds.

   Each page keeps its sockets and profile cache in private bindings. The
   features that work on every page (mention names, seen-on relays, the unread
   badge, custom feeds) reach them here instead: NostrAuth.wrapSocket reports
   every socket and frame, and subscriptions opened here are answered here and
   never reach the page's own handler. */
(function (global) {
    'use strict';

    var PREFIX = 'phhub-';
    var HEX64 = /^[0-9a-f]{64}$/;
    var sockets = [];
    var subs = {};
    var watchers = [];
    var openWatchers = [];
    var configPromise = null;

    function isHex(s) { return typeof s === 'string' && HEX64.test(s); }

    function canonical(url) {
        return String(url || '').trim().replace(/\/+$/, '').toLowerCase();
    }

    function me() {
        try { var pk = global.localStorage.getItem('phosphor_pubkey'); return isHex(pk) ? pk : null; } catch (e) { return null; }
    }

    function following() {
        try {
            var list = JSON.parse(global.localStorage.getItem('phosphor_following') || '[]');
            return Array.isArray(list) ? list.filter(isHex) : [];
        } catch (e) { return []; }
    }

    function config() {
        if (!configPromise) {
            configPromise = (typeof global.fetch === 'function' ? global.fetch('/config.json') : Promise.reject(new Error('no fetch')))
                .then(function (r) { return r.json(); })
                .catch(function () { return {}; });
        }
        return configPromise;
    }

    /* The user's own relays, the same list every page computes. */
    function ownRelays() {
        return config().then(function (cfg) {
            var fallback = Array.isArray(cfg.relays) ? cfg.relays : [];
            var saved = null;
            try { saved = global.localStorage.getItem('phosphor_user_relays'); } catch (e) {}
            return global.NostrGuard ? global.NostrGuard.userList(saved, fallback, 'relay') : fallback.slice();
        });
    }

    function subId() { return PREFIX + Math.random().toString(36).slice(2, 12); }

    function send(socket, frame) {
        try { socket.send(JSON.stringify(frame)); return true; } catch (e) { return false; }
    }

    function attach(socket, url) {
        if (!socket) return;
        var entry = { socket: socket, url: url || socket.url || '' };
        sockets.push(entry);
        var opened = function () {
            openWatchers.forEach(function (fn) { try { fn(entry); } catch (e) {} });
        };
        if (socket.readyState === 1) setTimeout(opened, 0);
        else if (typeof socket.addEventListener === 'function') socket.addEventListener('open', function () { setTimeout(opened, 0); });
    }

    function openSockets(onlyUrls) {
        var allow = onlyUrls ? onlyUrls.map(canonical) : null;
        var seen = {};
        return sockets.filter(function (e) {
            var key = canonical(e.url);
            if (!e.socket || e.socket.readyState !== 1 || seen[key]) return false;
            if (allow && allow.indexOf(key) === -1) return false;
            seen[key] = true;
            return true;
        });
    }

    /* Returns true when the frame belongs to a hub subscription. */
    function observe(frame, socket, url) {
        if (!Array.isArray(frame)) return false;
        var type = frame[0];
        if (type === 'EVENT' && frame[2]) {
            if (global.NostrGuard && !global.NostrGuard.isEvent(frame[2])) return typeof frame[1] === 'string' && frame[1].indexOf(PREFIX) === 0;
            if (frame[2].kind === 0) people.absorb(frame[2]);
            for (var i = 0; i < watchers.length; i++) { try { watchers[i](frame[2], url); } catch (e) {} }
        }
        if ((type === 'EVENT' || type === 'EOSE' || type === 'CLOSED') && typeof frame[1] === 'string' && frame[1].indexOf(PREFIX) === 0) {
            var handler = subs[frame[1]];
            if (handler) { try { handler(frame, socket, url); } catch (e) {} }
            return true;
        }
        return false;
    }

    function waitForSockets(ms, onlyUrls) {
        return new Promise(function (resolve) {
            var started = Date.now();
            (function poll() {
                var open = openSockets(onlyUrls);
                var pending = sockets.some(function (e) { return e.socket.readyState === 0; });
                var waited = Date.now() - started;
                if ((open.length && (!pending || waited > 1500)) || waited >= ms) return resolve(open);
                setTimeout(poll, 150);
            })();
        });
    }

    /* One-shot query over the given socket entries.
       Resolves { events, answered, asked }. `answered` counts clean EOSEs, so a
       caller about to overwrite a list knows whether anybody really replied. */
    function query(entries, filters, opts) {
        opts = opts || {};
        var list = (entries || []).slice();
        var out = { events: [], answered: 0, asked: list.length };
        if (!list.length) return Promise.resolve(out);
        return new Promise(function (resolve) {
            var id = subId();
            var left = list.length;
            var done = [];
            var seen = {};
            var finished = false;
            var finish = function () {
                if (finished) return;
                finished = true;
                clearTimeout(timer);
                delete subs[id];
                list.forEach(function (e) { if (done.indexOf(e.socket) === -1 && e.socket.readyState === 1) send(e.socket, ['CLOSE', id]); });
                resolve(out);
            };
            var timer = setTimeout(finish, opts.timeoutMs || 5000);
            var end = function (socket) {
                if (done.indexOf(socket) !== -1) return;
                done.push(socket);
                if (--left <= 0) finish();
            };
            subs[id] = function (frame, socket, url) {
                if (frame[0] === 'EVENT') {
                    var ev = frame[2];
                    if (opts.onEach) opts.onEach(ev, url);
                    if (!seen[ev.id]) { seen[ev.id] = true; out.events.push(ev); if (opts.onEvent) opts.onEvent(ev, url); }
                } else if (frame[0] === 'EOSE') {
                    if (!(Array.isArray(frame[2]) && frame[2].indexOf('auth') !== -1)) out.answered++;
                    send(socket, ['CLOSE', id]);
                    end(socket);
                } else end(socket);
            };
            list.forEach(function (e) {
                if (!send(e.socket, ['REQ', id].concat(filters))) end(e.socket);
            });
        });
    }

    /* One-shot query to relays the page is not connected to. */
    function queryUrls(urls, filters, opts) {
        opts = opts || {};
        var out = { events: [], answered: 0, asked: 0 };
        if (typeof global.WebSocket !== 'function' || !urls || !urls.length) return Promise.resolve(out);
        return new Promise(function (resolve) {
            var id = subId();
            var seen = {};
            var open = [];
            var left = 0;
            var finished = false;
            var finish = function () {
                if (finished) return;
                finished = true;
                clearTimeout(timer);
                open.forEach(function (ws) { try { ws.close(); } catch (e) {} });
                resolve(out);
            };
            var timer = setTimeout(finish, opts.timeoutMs || 6000);
            urls.forEach(function (url) {
                var ws;
                try { ws = new global.WebSocket(url); } catch (e) { return; }
                open.push(ws); left++; out.asked++;
                var ended = false;
                var end = function () { if (ended) return; ended = true; if (--left <= 0) finish(); };
                ws.onopen = function () { send(ws, ['REQ', id].concat(filters)); };
                ws.onerror = function () {};
                ws.onclose = end;
                ws.onmessage = function (m) {
                    var f; try { f = JSON.parse(m.data); } catch (e) { return; }
                    if (!Array.isArray(f) || f[1] !== id) return;
                    if (f[0] === 'EVENT' && f[2] && (!global.NostrGuard || global.NostrGuard.isEvent(f[2]))) {
                        if (opts.onEach) opts.onEach(f[2], url);
                        if (!seen[f[2].id]) { seen[f[2].id] = true; out.events.push(f[2]); if (opts.onEvent) opts.onEvent(f[2], url); }
                    } else if (f[0] === 'EOSE') { out.answered++; end(); }
                    else if (f[0] === 'CLOSED') end();
                };
            });
            if (!open.length) finish();
        });
    }

    /* A subscription that stays open and follows sockets as they connect. */
    function subscribe(filters, onEvent, onlyUrls) {
        var id = subId();
        var allow = onlyUrls ? onlyUrls.map(canonical) : null;
        var used = [];
        var closed = false;
        subs[id] = function (frame, socket, url) { if (frame[0] === 'EVENT') onEvent(frame[2], url); };
        var start = function (e) {
            if (closed || used.indexOf(e.socket) !== -1 || e.socket.readyState !== 1) return;
            if (allow && allow.indexOf(canonical(e.url)) === -1) return;
            if (send(e.socket, ['REQ', id].concat(filters))) used.push(e.socket);
        };
        openWatchers.push(start);
        openSockets().forEach(start);
        return function () {
            closed = true;
            delete subs[id];
            openWatchers = openWatchers.filter(function (f) { return f !== start; });
            used.forEach(function (s) { if (s.readyState === 1) send(s, ['CLOSE', id]); });
        };
    }

    // ------------------------------------------------------------ people
    function cleanName(v) {
        return typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0, 60) : '';
    }

    function personFrom(ev) {
        var meta;
        try { meta = JSON.parse(ev.content); } catch (e) { return null; }
        if (!meta || typeof meta !== 'object') return null;
        var name = cleanName(meta.display_name) || cleanName(meta.displayName) || cleanName(meta.name);
        if (!name) return null;
        return {
            pubkey: ev.pubkey, name: name, username: cleanName(meta.name),
            nip05: cleanName(meta.nip05), picture: safePicture(meta.picture), at: ev.created_at || 0
        };
    }

    function safePicture(u) {
        return (global.NostrGuard && typeof u === 'string') ? (global.NostrGuard.safeHttpUrl(u) || '') : '';
    }

    var people = (function () {
        var known = {};
        var listeners = [];
        var asked = {};
        var queue = [];
        var timer = null;
        var loading = null;

        function put(p) {
            if (!p || !isHex(p.pubkey)) return false;
            var cur = known[p.pubkey];
            if (cur && cur.at > p.at) return false;
            known[p.pubkey] = p;
            if (!cur || cur.name !== p.name) listeners.forEach(function (fn) { try { fn(p); } catch (e) {} });
            return true;
        }

        /* The pages' profile cache. Opened only when it already exists, so this
           can never create an empty database the pages would trip over. */
        function load() {
            if (loading) return loading;
            loading = new Promise(function (resolve) {
                var idb = global.indexedDB;
                if (!idb || typeof idb.databases !== 'function') return resolve();
                idb.databases().then(function (dbs) {
                    if (!dbs.some(function (d) { return d.name === 'PhosphorDB'; })) return resolve();
                    var req = idb.open('PhosphorDB');
                    req.onerror = function () { resolve(); };
                    req.onsuccess = function () {
                        var db = req.result;
                        db.onversionchange = function () { db.close(); };
                        try {
                            var all = db.transaction('profiles', 'readonly').objectStore('profiles').getAll();
                            all.onerror = function () { db.close(); resolve(); };
                            all.onsuccess = function () {
                                (all.result || []).forEach(function (r) {
                                    var name = cleanName(r && r.name);
                                    if (!name || !isHex(r.pubkey) || r.pubkey.indexOf(name) === 0 || known[r.pubkey]) return;
                                    put({ pubkey: r.pubkey, name: name, username: '', nip05: cleanName(r.nip05), picture: safePicture(r.picture), at: Number(r.created_at) || 0 });
                                });
                                db.close();
                                resolve();
                            };
                        } catch (e) { db.close(); resolve(); }
                    };
                }).catch(function () { resolve(); });
            });
            return loading;
        }

        function absorb(ev) { return ev && ev.kind === 0 ? put(personFrom(ev)) : false; }

        function flush() {
            timer = null;
            var batch = queue.splice(0, 200);
            if (queue.length) timer = setTimeout(flush, 300);
            if (!batch.length) return;
            var filter = [{ kinds: [0], authors: batch }];
            waitForSockets(5000).then(function (open) {
                return query(open.slice(0, 6), filter, { timeoutMs: 4000 });
            }).then(function () {
                var missing = batch.filter(function (pk) { return !known[pk]; });
                if (!missing.length) return;
                return config().then(function (cfg) {
                    var idx = Array.isArray(cfg.profile_relays) ? cfg.profile_relays
                        : (global.NostrProfile ? global.NostrProfile.DEFAULT_PROFILE_RELAYS : []);
                    return queryUrls(idx, [{ kinds: [0], authors: missing }], { onEvent: absorb });
                });
            }).catch(function () {});
        }

        function want(pk) {
            if (!isHex(pk) || known[pk] || asked[pk]) return;
            asked[pk] = true;
            load().then(function () {
                if (known[pk]) return;
                queue.push(pk);
                if (!timer) timer = setTimeout(flush, 250);
            });
        }

        return {
            get: function (pk) { return known[pk] || null; },
            all: function () { return Object.keys(known).map(function (k) { return known[k]; }); },
            absorb: absorb, put: put, load: load, want: want,
            onChange: function (fn) { listeners.push(fn); }
        };
    })();

    function el(tag, cls, text) {
        var node = global.document.createElement(tag);
        if (cls) node.className = cls;
        if (text !== undefined) node.textContent = text;
        return node;
    }

    function button(label, onClick, cls) {
        var b = el('button', cls || 't-btn t-btn-sm', label);
        b.type = 'button';
        b.addEventListener('click', onClick);
        return b;
    }

    function style(css) {
        var s = global.document.createElement('style');
        s.textContent = css;
        (global.document.head || global.document.documentElement).appendChild(s);
    }

    function ready(fn) {
        var doc = global.document;
        if (!doc) return;
        if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', fn);
        else fn();
    }

    var api = {
        isHex: isHex, canonical: canonical, me: me, following: following, config: config, ownRelays: ownRelays,
        attach: attach, observe: observe, openSockets: openSockets, waitForSockets: waitForSockets,
        query: query, queryUrls: queryUrls, subscribe: subscribe,
        watch: function (fn) { watchers.push(fn); },
        people: people, personFrom: personFrom,
        el: el, button: button, style: style, ready: ready
    };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    global.NostrHub = api;
})(typeof window !== 'undefined' ? window : globalThis);
