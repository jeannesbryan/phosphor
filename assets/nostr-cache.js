/* The newest timeline posts, kept in IndexedDB so the feed paints at once and
   can still be read offline.

   It lives in its own database: the pages open PhosphorDB at version 1, and
   raising that version would break every one of them. Entries are tied to the
   account that saw them and are dropped when that account is gone. */
(function (global) {
    'use strict';

    var DB = 'PhosphorFeedCache';
    var STORE = 'feeds';
    var LIMIT = 60;
    var MAX_BYTES = 40000;

    function bare(ev) {
        return { id: ev.id, pubkey: ev.pubkey, created_at: ev.created_at, kind: ev.kind, tags: ev.tags, content: ev.content, sig: ev.sig };
    }

    function usable(entry, now) {
        if (!entry || !entry.ev) return false;
        var g = global.NostrGuard;
        if (g && (!g.isEvent(entry.ev) || (entry.repost && !g.isEvent(entry.repost)))) return false;
        var at = (entry.repost || entry.ev).created_at;
        if (at > now + 600) return false;
        if (global.NostrPulseEvent && global.NostrPulseEvent.isExpired(entry.ev)) return false;
        return true;
    }

    function timeOf(entry) { return (entry.repost || entry.ev).created_at; }
    function idOf(entry) { return (entry.repost || entry.ev).id; }

    /* Merge and keep the newest `limit` entries. */
    function prune(entries, limit, now) {
        now = now || Math.floor(Date.now() / 1000);
        var seen = {};
        return (entries || []).filter(function (e) {
            if (!usable(e, now) || seen[idOf(e)]) return false;
            seen[idOf(e)] = true;
            return true;
        }).sort(function (a, b) { return timeOf(b) - timeOf(a); }).slice(0, limit || LIMIT);
    }

    function entryFor(ev, repost) {
        var e = { ev: bare(ev), repost: repost ? bare(repost) : null };
        return JSON.stringify(e).length > MAX_BYTES ? null : e;
    }

    var dbp = null;
    function open() {
        if (dbp) return dbp;
        dbp = new Promise(function (resolve) {
            try {
                var req = global.indexedDB.open(DB, 1);
                req.onupgradeneeded = function () { req.result.createObjectStore(STORE, { keyPath: 'key' }); };
                req.onsuccess = function () { resolve(req.result); };
                req.onerror = req.onblocked = function () { resolve(null); };
            } catch (e) { resolve(null); }
        });
        return dbp;
    }

    function tx(mode, fn) {
        return open().then(function (db) {
            if (!db) return null;
            return new Promise(function (resolve) {
                try {
                    var t = db.transaction(STORE, mode);
                    var req = fn(t.objectStore(STORE));
                    t.oncomplete = function () { resolve(req ? req.result : null); };
                    t.onerror = t.onabort = function () { resolve(null); };
                } catch (e) { resolve(null); }
            });
        });
    }

    function load(key, owner) {
        return tx('readwrite', function (store) {
            var all = store.getAll();
            all.onsuccess = function () {
                (all.result || []).forEach(function (r) { if (r.owner !== owner) store.delete(r.key); });
            };
            return store.get(key);
        }).then(function (rec) { return rec && rec.owner === owner ? prune(rec.entries) : []; });
    }

    /* One writer per feed; writes are batched. */
    function createFeed(key, owner) {
        var entries = [];
        var removed = {};
        var timer = null;
        var loaded = load(key, owner).then(function (list) {
            entries = prune(entries.concat(list).filter(function (e) { return !removed[e.ev.id] && !removed[idOf(e)]; }));
            return list;
        });
        function flush() {
            clearTimeout(timer); timer = null;
            return loaded.then(function () {
                return tx('readwrite', function (store) { return store.put({ key: key, owner: owner, entries: entries }); });
            });
        }
        function later() { if (!timer) timer = setTimeout(flush, 2000); }
        if (global.addEventListener) global.addEventListener('pagehide', function () { if (timer) flush(); });
        return {
            loaded: loaded,
            add: function (ev, repost) {
                var e = entryFor(ev, repost);
                if (!e) return;
                if (entries.length >= LIMIT && timeOf(e) <= timeOf(entries[entries.length - 1])) return;
                if (entries.some(function (x) { return idOf(x) === idOf(e); })) return;
                entries = prune(entries.concat([e]));
                later();
            },
            remove: function (id) {
                removed[id] = true;
                entries = entries.filter(function (e) { return e.ev.id !== id && idOf(e) !== id; });
                later();
            },
            flush: flush
        };
    }

    function clear() { return tx('readwrite', function (store) { return store.clear(); }); }

    var api = { prune: prune, entryFor: entryFor, createFeed: createFeed, clear: clear, LIMIT: LIMIT };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    global.NostrCache = api;
})(typeof window !== 'undefined' ? window : globalThis);
