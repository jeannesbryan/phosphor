/* Relay sockets that come back after a drop.

   A phone kills WebSockets whenever the app sits in the background or the
   network changes, and a laptop does the same over sleep. Pages hold on to
   their socket objects, so this hands them a stand-in with the same surface
   and replaces the real socket underneath.

   On reconnect the page's own `onopen` runs again, which sends its current
   subscriptions. Live subscriptions opened later (a custom feed, the unread
   badge, replies to an article) are remembered and sent again. */
(function (global) {
    'use strict';

    var BASE_MS = 2000;
    var MAX_MS = 60000;
    var MAX_TRIES = 6;          // automatic retries before waiting for a wake-up
    var STABLE_MS = 10000;      // a connection this old resets the backoff
    var PROBE_AFTER_MS = 20000; // hidden this long: check that sockets still answer
    var PROBE_MS = 5000;
    var MAX_SUBS = 40;

    /* One-shot lookups and paging are not worth sending again. */
    var ONE_SHOT = /^(prof-lookup-|metrics-|zaps-|nip65-|qn-|notif-target-|edit-fetch$)|-older-/;

    function backoff(attempt, jitter) {
        var ms = Math.min(MAX_MS, BASE_MS * Math.pow(2, Math.max(0, attempt)));
        return Math.round(ms * (0.8 + 0.4 * (typeof jitter === 'number' ? jitter : Math.random())));
    }

    /* Pages append Math.random() to subscription ids, so the family is the id
       without that suffix. */
    function family(id) {
        id = String(id);
        if (id.indexOf('phhub-') === 0 || id.indexOf('my-bkmrk-') === 0) return id;
        return id.replace(/-(?:0\.\d+|[a-z0-9]{5,})$/, function (m) {
            return /^-(?:following|global|custom|replies|reports|bookmarks|prefs|contacts|status|relays|followers)$/.test(m) ? m : '';
        });
    }

    function createRegistry(env) {
        env = env || {};
        var now = env.now || Date.now;
        var later = env.setTimeout || function (f, ms) { return setTimeout(f, ms); };
        var cancel = env.clearTimeout || function (t) { clearTimeout(t); };
        var usable = env.usable || function () { return true; };
        var all = [];
        var listeners = [];

        function open(url) {
            var WS = env.WebSocket || global.WebSocket;
            var real = new WS(url);
            var handlers = {};
            var subs = {};       // family -> { id, data }
            var order = [];
            var opened = false, everOpened = false, closedByPage = false;
            var attempt = 0, timer = null, openedAt = 0, probe = null;

            var sock = {
                url: real.url || url,
                onopen: null, onmessage: null, onerror: null, onclose: null,
                addEventListener: function (type, fn) { (handlers[type] = handlers[type] || []).push(fn); },
                removeEventListener: function (type, fn) { handlers[type] = (handlers[type] || []).filter(function (f) { return f !== fn; }); },
                send: function (data) { real.send(data); remember(data); },
                close: function () {
                    closedByPage = true;
                    stopTimer();
                    all = all.filter(function (e) { return e !== entry; });
                    real.close();
                }
            };
            Object.defineProperty(sock, 'readyState', { get: function () { return real.readyState; } });

            function emit(type, ev) {
                var h = sock['on' + type];
                try { if (typeof h === 'function') h.call(sock, ev); }
                finally {
                    (handlers[type] || []).slice().forEach(function (fn) { try { fn.call(sock, ev); } catch (e) {} });
                }
            }

            function remember(data) {
                if (typeof data !== 'string' || (data.indexOf('["REQ"') !== 0 && data.indexOf('["CLOSE"') !== 0)) return;
                var f; try { f = JSON.parse(data); } catch (e) { return; }
                var id = String(f[1]);
                if (ONE_SHOT.test(id)) return;
                var key = family(id);
                if (f[0] === 'CLOSE') { if (subs[key] && subs[key].id === id) forget(key); return; }
                forget(key);
                subs[key] = { id: id, data: data };
                order.push(key);
                if (order.length > MAX_SUBS) forget(order[0]);
            }
            function forget(key) {
                if (!subs[key]) return;
                delete subs[key];
                order = order.filter(function (k) { return k !== key; });
            }

            function stopTimer() { if (timer) { cancel(timer); timer = null; } }
            function stopProbe() { if (probe) { cancel(probe.timer); probe = null; } }

            function schedule() {
                stopTimer();
                if (closedByPage || attempt >= MAX_TRIES) return;
                timer = later(function () { timer = null; if (usable()) retry(); }, backoff(attempt++));
            }

            function retry() {
                stopTimer();
                if (closedByPage || real.readyState < 2) return;
                try { real = new WS(url); } catch (e) { schedule(); return; }
                wire(real);
            }

            function dropped(ev) {
                stopProbe();
                if (opened && now() - openedAt >= STABLE_MS) attempt = 0;
                opened = false;
                emit('close', ev);
                schedule();
            }

            /* Give up on a socket that looks open but no longer answers. */
            function kill() {
                var dead = real;
                dead.onopen = dead.onmessage = dead.onerror = dead.onclose = null;
                try { dead.close(); } catch (e) {}
                real = { readyState: 3, send: function () {}, close: function () {} };
                attempt = 0;
                dropped({ type: 'close' });
                retry();
            }

            function wire(ws) {
                ws.onopen = function (ev) {
                    var again = everOpened;
                    opened = everOpened = true;
                    openedAt = now();
                    var before = order.map(function (k) { return { key: k, sub: subs[k] }; });
                    if (again) { subs = {}; order = []; }
                    emit('open', ev);
                    if (!again) return;
                    before.forEach(function (b) {
                        if (subs[b.key]) return;
                        try { sock.send(b.sub.data); } catch (e) {}
                    });
                    listeners.forEach(function (fn) { try { fn(sock); } catch (e) {} });
                };
                ws.onmessage = function (ev) {
                    var d = ev && ev.data;
                    if (probe) {
                        var mine = typeof d === 'string' && d.indexOf(probe.id) !== -1;
                        var id = probe.id;
                        stopProbe();
                        try { ws.send(JSON.stringify(['CLOSE', id])); } catch (e) {}
                        if (mine) return;
                    }
                    if (typeof d === 'string' && d.indexOf('["CLOSED"') === 0) {
                        try {
                            var f = JSON.parse(d), key = family(f[1]);
                            if (subs[key] && subs[key].id === f[1] && !/^auth-required:/i.test(String(f[2] || ''))) forget(key);
                        } catch (e) {}
                    }
                    emit('message', ev);
                };
                ws.onerror = function (ev) { emit('error', ev); };
                ws.onclose = function (ev) { dropped(ev); };
            }
            wire(real);

            var entry = {
                sock: sock,
                wake: function (check) {
                    if (closedByPage) return;
                    if (real.readyState >= 2) { attempt = 0; retry(); return; }
                    if (!check || real.readyState !== 1 || probe) return;
                    var id = 'phprobe-' + Math.random().toString(36).slice(2, 10);
                    probe = { id: id, timer: later(function () { probe = null; kill(); }, PROBE_MS) };
                    try { real.send(JSON.stringify(['REQ', id, { ids: [new Array(65).join('0')], limit: 1 }])); }
                    catch (e) { stopProbe(); kill(); }
                },
                /* Ask again for everything this socket is subscribed to. */
                refresh: function () {
                    if (real.readyState !== 1) return 0;
                    order.forEach(function (k) {
                        /* The open post itself never changes, and drawing it again restarts its video. */
                        if (k === 'main-post') return;
                        try { real.send(subs[k].data); } catch (e) {}
                    });
                    return 1;
                }
            };
            all.push(entry);
            return sock;
        }

        return {
            open: open,
            wake: function (check) { all.forEach(function (e) { e.wake(check); }); },
            refresh: function () {
                var n = 0;
                all.forEach(function (e) { e.wake(false); n += e.refresh(); });
                return n;
            },
            onReconnect: function (fn) { listeners.push(fn); },
            count: function () { return all.length; }
        };
    }

    var shared = null;
    function registry() {
        if (shared) return shared;
        var doc = global.document;
        shared = createRegistry({
            usable: function () { return doc.visibilityState !== 'hidden' && global.navigator.onLine !== false; }
        });
        var hiddenAt = 0;
        doc.addEventListener('visibilitychange', function () {
            if (doc.visibilityState === 'hidden') { hiddenAt = now(); return; }
            shared.wake(hiddenAt && now() - hiddenAt > PROBE_AFTER_MS);
            hiddenAt = 0;
        });
        global.addEventListener('online', function () { shared.wake(true); });
        global.addEventListener('pageshow', function (e) { if (e.persisted) shared.wake(true); });
        return shared;
        function now() { return Date.now(); }
    }

    var api = {
        backoff: backoff, family: family, createRegistry: createRegistry,
        open: function (url) { return global.document ? registry().open(url) : new global.WebSocket(url); },
        refresh: function () { return shared ? shared.refresh() : 0; },
        onReconnect: function (fn) { if (global.document) registry().onReconnect(fn); }
    };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    global.NostrReconnect = api;
})(typeof window !== 'undefined' ? window : globalThis);
