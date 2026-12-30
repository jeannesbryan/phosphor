/* NIP-65 Relay List Metadata (kind 10002) — Full Outbox / Inbox Model.

   Before this module, Phosphor only used kind 10002 to restore the logged-in
   user's own relay list into localStorage, ignoring the `read` / `write` markers
   and never consulting OTHER people's kind 10002 lists.

   NIP-65 defines three rules:
   1. Reading events FROM an author -> query the author's WRITE (outbox) relays.
   2. Reading events ABOUT a user (mentions / replies) -> query their READ (inbox) relays.
   3. Publishing an event -> send to the author's WRITE relays AND to the READ
      (inbox) relays of tagged `p` recipients, and spread kind 10002 to indexers.

   Security rules enforced here:
   - Stranger kind 10002 events are untrusted network input: URLs go through
     `NostrGuard.safeRelayUrl(url, { allowLocal: false })` (public `wss://` only,
     never `ws://localhost` or private LAN hosts) and signatures are verified
     before caching.
   - Extra sockets per author / fanout are capped (default 4, matching NIP-65's
     "2-4 relays per category" guidance) so a bloated kind 10002 with 200 `r`
     tags cannot exhaust browser sockets.
   - One-shot discovery and fanout sockets send `CLOSE` and close immediately
     once done.
*/
(function (global) {
    'use strict';

    var KIND_RELAY_LIST = 10002;
    var DEFAULT_MAX_EXTRA = 4;
    var DEFAULT_MAX_FANOUT = 6;
    var DEFAULT_MAX_RECIPIENTS = 4;
    var DEFAULT_DISCOVERY_RELAYS = [
        'wss://purplepag.es',
        'wss://relay.nostr.net'
    ];
    var HEX64 = /^[0-9a-f]{64}$/;

    function isHex64(s) {
        return typeof s === 'string' && HEX64.test(s);
    }

    /* Canonicalize a relay URL so `wss://nos.lol/` and `wss://nos.lol` match. */
    function normalizeRelayUrl(raw, opts) {
        opts = opts || {};
        var guard = global.NostrGuard;
        var safe = null;
        if (guard && typeof guard.safeRelayUrl === 'function') {
            safe = guard.safeRelayUrl(raw, { allowLocal: !!opts.allowLocal });
        } else if (typeof raw === 'string') {
            var trimmed = raw.trim();
            if (trimmed && !/["'<>\\\s`]/.test(trimmed)) {
                try {
                    var u = new URL(trimmed);
                    if (u.protocol === 'wss:' && !u.username && !u.password && u.hostname.indexOf('.') !== -1) {
                        safe = trimmed;
                    }
                } catch (e) { safe = null; }
            }
        }
        if (!safe) return null;
        try {
            var parsed = new URL(safe);
            var origin = parsed.protocol + '//' + parsed.host.toLowerCase();
            var path = parsed.pathname === '/' ? '' : parsed.pathname.replace(/\/+$/, '');
            return origin + path + parsed.search;
        } catch (e) {
            return safe.replace(/\/+$/, '');
        }
    }

    /* Parse a kind 10002 event into `{ entries, read, write, all }`.
       Unmarked `["r", url]` means BOTH read and write per NIP-65. */
    function parseRelayList(ev, opts) {
        opts = opts || {};
        var empty = { entries: [], read: [], write: [], all: [] };
        if (!ev || ev.kind !== KIND_RELAY_LIST || !Array.isArray(ev.tags)) return empty;

        var byUrl = {};
        var order = [];
        for (var i = 0; i < ev.tags.length; i++) {
            var t = ev.tags[i];
            if (!Array.isArray(t) || t[0] !== 'r' || typeof t[1] !== 'string') continue;
            var url = normalizeRelayUrl(t[1], { allowLocal: !!opts.allowLocal });
            if (!url) continue;
            var marker = typeof t[2] === 'string' ? t[2].trim().toLowerCase() : '';
            var mode;
            if (marker === '') mode = 'both';
            else if (marker === 'read') mode = 'read';
            else if (marker === 'write') mode = 'write';
            else continue; // ignore unknown marker per forward-compatibility

            if (!byUrl[url]) {
                byUrl[url] = mode;
                order.push(url);
            } else if (byUrl[url] !== mode) {
                byUrl[url] = 'both';
            }
        }

        var entries = [];
        var read = [];
        var write = [];
        order.forEach(function (url) {
            var m = byUrl[url];
            entries.push({ url: url, mode: m });
            if (m === 'both' || m === 'read') read.push(url);
            if (m === 'both' || m === 'write') write.push(url);
        });
        return { entries: entries, read: read, write: write, all: order.slice() };
    }

    /* Build an unsigned kind 10002 event template from `[{ url, mode }]`. */
    function buildRelayListEvent(entries, opts) {
        opts = opts || {};
        var tags = [];
        var seen = {};
        (Array.isArray(entries) ? entries : []).forEach(function (item) {
            if (!item || typeof item.url !== 'string') return;
            var url = normalizeRelayUrl(item.url, { allowLocal: opts.allowLocal !== false });
            if (!url || seen[url]) return;
            seen[url] = true;
            var m = typeof item.mode === 'string' ? item.mode.trim().toLowerCase() : 'both';
            if (m === 'read') tags.push(['r', url, 'read']);
            else if (m === 'write') tags.push(['r', url, 'write']);
            else tags.push(['r', url]);
        });
        var nowSec = Math.floor((opts.now || Date.now()) / 1000);
        var prevAt = opts.prevCreatedAt ? Number(opts.prevCreatedAt) || 0 : 0;
        var tpl = {
            kind: KIND_RELAY_LIST,
            created_at: Math.max(nowSec, prevAt + 1),
            tags: tags,
            content: ''
        };
        if (isHex64(opts.pubkey)) tpl.pubkey = opts.pubkey;
        return tpl;
    }

    /* Select up to `maxExtra` public relays from a parsed list (or raw 10002 event)
       for `direction` ('write' | 'read' | 'all') that are not already in `existingUrls`. */
    function pickExtraRelays(listOrEv, direction, existingUrls, maxExtra) {
        var parsed = (listOrEv && Array.isArray(listOrEv.write) && Array.isArray(listOrEv.read))
            ? listOrEv
            : parseRelayList(listOrEv, { allowLocal: false });
        var cap = (typeof maxExtra === 'number' && maxExtra >= 0) ? maxExtra : DEFAULT_MAX_EXTRA;
        if (cap === 0) return [];

        var have = {};
        (Array.isArray(existingUrls) ? existingUrls : []).forEach(function (u) {
            var n = normalizeRelayUrl(u, { allowLocal: true }) || (typeof u === 'string' ? u.trim().replace(/\/+$/, '') : '');
            if (n) have[n] = true;
        });

        var pool = direction === 'read' ? parsed.read : (direction === 'all' ? parsed.all : parsed.write);
        var out = [];
        for (var i = 0; i < pool.length && out.length < cap; i++) {
            var u = normalizeRelayUrl(pool[i], { allowLocal: false });
            if (u && !have[u]) {
                have[u] = true;
                out.push(u);
            }
        }
        return out;
    }

    /* The fewest extra relays that reach the most authors. `lists` holds one
       array of relay URLs per author. Authors nobody reaches yet come first,
       then each author gets a second relay while the budget lasts. */
    function pickCoveringRelays(lists, existingUrls, budget) {
        var have = {};
        (existingUrls || []).forEach(function (u) {
            var n = normalizeRelayUrl(u, { allowLocal: true });
            if (n) have[n] = true;
        });
        var authors = (lists || []).map(function (l) {
            var out = [];
            (l || []).forEach(function (u) {
                var n = normalizeRelayUrl(u, { allowLocal: false });
                if (n && out.indexOf(n) === -1 && !/^wss?:\/\/nwc\./.test(n)) out.push(n);
            });
            return out;
        }).filter(function (l) { return l.length; });
        var picked = [];
        var reach = function (l) { return l.filter(function (u) { return have[u]; }).length; };
        [1, 2].forEach(function (want) {
            while (picked.length < budget) {
                var score = {}, best = null;
                authors.forEach(function (l) {
                    if (reach(l) >= want) return;
                    l.forEach(function (u) {
                        if (have[u]) return;
                        /* Fewer alternatives make a relay more urgent. */
                        score[u] = (score[u] || 0) + 1 + 1 / l.length;
                        if (!best || score[u] > score[best]) best = u;
                    });
                });
                if (!best) break;
                have[best] = true;
                picked.push(best);
            }
        });
        return picked;
    }

    /* Unique valid 64-hex `p` recipients on an event, excluding the author. */
    function extractRecipientPubkeys(ev, maxRecipients) {
        var cap = typeof maxRecipients === 'number' ? maxRecipients : DEFAULT_MAX_RECIPIENTS;
        if (!ev || !Array.isArray(ev.tags) || cap <= 0) return [];
        var author = typeof ev.pubkey === 'string' ? ev.pubkey : '';
        var out = [];
        for (var i = 0; i < ev.tags.length && out.length < cap; i++) {
            var t = ev.tags[i];
            if (Array.isArray(t) && t[0] === 'p' && isHex64(t[1]) && t[1] !== author && out.indexOf(t[1]) === -1) {
                out.push(t[1]);
            }
        }
        return out;
    }

    function isNewerEvent(candidate, current) {
        if (global.NostrSets && typeof global.NostrSets.isNewer === 'function') {
            return global.NostrSets.isNewer(candidate, current);
        }
        if (!candidate) return false;
        if (!current) return true;
        var a = Number(candidate.created_at), b = Number(current.created_at);
        if (a !== b) return a > b;
        return String(candidate.id) < String(current.id);
    }

    function verifyEventIfPossible(ev) {
        var guard = global.NostrGuard;
        if (!guard) return Promise.resolve(true);
        if (typeof guard.isEvent === 'function' && !guard.isEvent(ev)) return Promise.resolve(false);
        if (typeof guard.verify === 'function') return guard.verify(ev);
        return Promise.resolve(true);
    }

    /* Stateful NIP-65 router for a page: caches verified kind 10002 lists, looks up
       missing ones on open sockets + discovery indexers, opens outbox/inbox relays
       for reading, and fans out published events to recipient inbox relays. */
    function createOutbox(opts) {
        opts = opts || {};
        var WS = opts.WebSocket || global.WebSocket;
        var getSockets = opts.getSockets || function () { return []; };
        var discoveryRelays = Array.isArray(opts.discoveryRelays)
            ? opts.discoveryRelays.slice()
            : DEFAULT_DISCOVERY_RELAYS.slice();
        var lookupTimeoutMs = typeof opts.lookupTimeoutMs === 'number' ? opts.lookupTimeoutMs : 2800;
        var fanoutTimeoutMs = typeof opts.fanoutTimeoutMs === 'number' ? opts.fanoutTimeoutMs : 4000;
        var maxExtra = typeof opts.maxExtra === 'number' ? opts.maxExtra : DEFAULT_MAX_EXTRA;
        var maxFanout = typeof opts.maxFanout === 'number' ? opts.maxFanout : DEFAULT_MAX_FANOUT;

        var rawEvents = {};   // pubkey -> newest verified kind 10002 event
        var parsedMap = {};   // pubkey -> parsed { entries, read, write, all }
        var inflight = {};    // pubkey -> Promise
        var openedUrls = {};  // normalized url -> true (outbox sockets opened on this page)

        function absorb(ev, absorbOpts) {
            absorbOpts = absorbOpts || {};
            if (!ev || ev.kind !== KIND_RELAY_LIST || !isHex64(ev.pubkey)) return Promise.resolve(null);
            if (!isNewerEvent(ev, rawEvents[ev.pubkey])) return Promise.resolve(parsedMap[ev.pubkey] || null);
            return verifyEventIfPossible(ev).then(function (ok) {
                if (!ok) return parsedMap[ev.pubkey] || null;
                if (!isNewerEvent(ev, rawEvents[ev.pubkey])) return parsedMap[ev.pubkey] || null;
                var parsed = parseRelayList(ev, { allowLocal: !!absorbOpts.allowLocal });
                if (!parsed.all.length) return parsedMap[ev.pubkey] || null;
                rawEvents[ev.pubkey] = ev;
                parsedMap[ev.pubkey] = parsed;
                return parsed;
            });
        }

        function lookup(pubkey, lookupOpts) {
            lookupOpts = lookupOpts || {};
            if (!isHex64(pubkey)) return Promise.resolve(null);
            if (parsedMap[pubkey] && !lookupOpts.force) return Promise.resolve(parsedMap[pubkey]);
            if (inflight[pubkey]) return inflight[pubkey];
            if (typeof WS !== 'function') return Promise.resolve(parsedMap[pubkey] || null);

            var p = new Promise(function (resolve) {
                var sub = 'nip65-' + pubkey.slice(0, 8) + '-' + Math.random().toString(36).slice(2, 7);
                var req = JSON.stringify(['REQ', sub, { kinds: [KIND_RELAY_LIST], authors: [pubkey], limit: 1 }]);
                var tempSockets = [];
                var listeners = [];
                var pendingVerify = 0;
                var totalSources = 0;
                var endedSources = 0;
                var done = false;

                function finish() {
                    if (done) return;
                    done = true;
                    clearTimeout(timer);
                    listeners.forEach(function (l) {
                        try { l.sock.removeEventListener('message', l.fn); } catch (e) {}
                        try { l.sock.send(JSON.stringify(['CLOSE', sub])); } catch (e) {}
                    });
                    tempSockets.forEach(function (s) {
                        try { s.close(); } catch (e) {}
                    });
                    delete inflight[pubkey];
                    resolve(parsedMap[pubkey] || null);
                }

                function maybeFinish() {
                    if (endedSources >= totalSources && pendingVerify === 0) finish();
                }

                var timer = setTimeout(finish, lookupOpts.timeoutMs || lookupTimeoutMs);

                function handleFrame(raw, onEoseCloseSocket) {
                    var msg;
                    try { msg = JSON.parse(raw); } catch (e) { return false; }
                    if (!Array.isArray(msg) || msg[1] !== sub) return false;
                    if (msg[0] === 'EVENT' && msg[2] && msg[2].kind === KIND_RELAY_LIST && msg[2].pubkey === pubkey) {
                        pendingVerify++;
                        absorb(msg[2], { allowLocal: !!lookupOpts.allowLocal }).then(function () {
                            pendingVerify--;
                            maybeFinish();
                        });
                    } else if (msg[0] === 'EOSE' || msg[0] === 'CLOSED') {
                        if (onEoseCloseSocket) {
                            try { onEoseCloseSocket.send(JSON.stringify(['CLOSE', sub])); onEoseCloseSocket.close(); } catch (e) {}
                        }
                        return true;
                    }
                    return false;
                }

                // 1) Ask existing open sockets
                var existing = (getSockets() || []).filter(function (s) { return s && s.readyState === 1; });
                var usedUrls = {};
                existing.forEach(function (sock) {
                    var norm = normalizeRelayUrl(sock.url || '', { allowLocal: true });
                    if (norm) usedUrls[norm] = true;
                    if (typeof sock.addEventListener !== 'function') return;
                    totalSources++;
                    var ended = false;
                    var fn = function (e) {
                        if (ended) return;
                        if (handleFrame(e.data, null)) {
                            ended = true;
                            endedSources++;
                            maybeFinish();
                        }
                    };
                    try {
                        sock.addEventListener('message', fn);
                        listeners.push({ sock: sock, fn: fn });
                        sock.send(req);
                    } catch (e) {
                        ended = true;
                        endedSources++;
                    }
                });

                // 2) Ask NIP-65 discovery indexers not already open
                discoveryRelays.forEach(function (rawUrl) {
                    var url = normalizeRelayUrl(rawUrl, { allowLocal: false });
                    if (!url || usedUrls[url]) return;
                    usedUrls[url] = true;
                    var ws;
                    try { ws = new WS(url); } catch (e) { return; }
                    totalSources++;
                    tempSockets.push(ws);
                    var ended = false;
                    ws.onopen = function () {
                        try { ws.send(req); } catch (e) {}
                    };
                    ws.onmessage = function (e) {
                        if (ended) return;
                        if (handleFrame(e.data, ws)) {
                            ended = true;
                            endedSources++;
                            maybeFinish();
                        }
                    };
                    ws.onerror = function () {};
                    ws.onclose = function () {
                        if (ended) return;
                        ended = true;
                        endedSources++;
                        maybeFinish();
                    };
                });

                if (totalSources === 0) finish();
            });

            inflight[pubkey] = p;
            return p;
        }

        /* One REQ for many authors' kind 10002 lists. Used by the following
           feed: looking each followed pubkey up on its own opened a discovery
           socket per person. */
        function lookupMany(pubkeys, lookupOpts) {
            lookupOpts = lookupOpts || {};
            var list = [];
            var seen = {};
            (Array.isArray(pubkeys) ? pubkeys : []).forEach(function (pk) {
                if (!isHex64(pk) || seen[pk]) return;
                seen[pk] = true;
                list.push(pk);
            });
            if (!list.length) return Promise.resolve({});
            var missing = list.filter(function (pk) { return lookupOpts.force || !parsedMap[pk]; });
            if (!missing.length) {
                var cached = {};
                list.forEach(function (pk) { cached[pk] = parsedMap[pk] || null; });
                return Promise.resolve(cached);
            }
            if (typeof WS !== 'function') {
                var offline = {};
                list.forEach(function (pk) { offline[pk] = parsedMap[pk] || null; });
                return Promise.resolve(offline);
            }

            return new Promise(function (resolve) {
                var sub = 'nip65-many-' + Math.random().toString(36).slice(2, 8);
                var req = JSON.stringify(['REQ', sub, { kinds: [KIND_RELAY_LIST], authors: missing }]);
                var tempSockets = [];
                var listeners = [];
                var pendingVerify = 0;
                var totalSources = 0;
                var endedSources = 0;
                var done = false;

                function finish() {
                    if (done) return;
                    done = true;
                    clearTimeout(timer);
                    listeners.forEach(function (l) {
                        try { l.sock.removeEventListener('message', l.fn); } catch (e) {}
                        try { l.sock.send(JSON.stringify(['CLOSE', sub])); } catch (e) {}
                    });
                    tempSockets.forEach(function (s) {
                        try { s.close(); } catch (e) {}
                    });
                    var out = {};
                    list.forEach(function (pk) { out[pk] = parsedMap[pk] || null; });
                    resolve(out);
                }

                function maybeFinish() {
                    if (endedSources >= totalSources && pendingVerify === 0) finish();
                }

                var timer = setTimeout(finish, lookupOpts.timeoutMs || lookupTimeoutMs);

                function handleFrame(raw, onEoseCloseSocket) {
                    var msg;
                    try { msg = JSON.parse(raw); } catch (e) { return false; }
                    if (!Array.isArray(msg) || msg[1] !== sub) return false;
                    if (msg[0] === 'EVENT' && msg[2] && msg[2].kind === KIND_RELAY_LIST && seen[msg[2].pubkey]) {
                        pendingVerify++;
                        absorb(msg[2], { allowLocal: !!lookupOpts.allowLocal }).then(function () {
                            pendingVerify--;
                            maybeFinish();
                        });
                    } else if (msg[0] === 'EOSE' || msg[0] === 'CLOSED') {
                        if (onEoseCloseSocket) {
                            try { onEoseCloseSocket.send(JSON.stringify(['CLOSE', sub])); onEoseCloseSocket.close(); } catch (e) {}
                        }
                        return true;
                    }
                    return false;
                }

                var existing = (getSockets() || []).filter(function (s) { return s && s.readyState === 1; });
                var usedUrls = {};
                existing.forEach(function (sock) {
                    var norm = normalizeRelayUrl(sock.url || '', { allowLocal: true });
                    if (norm) usedUrls[norm] = true;
                    if (typeof sock.addEventListener !== 'function') return;
                    totalSources++;
                    var ended = false;
                    var fn = function (e) {
                        if (ended) return;
                        if (handleFrame(e.data, null)) {
                            ended = true;
                            endedSources++;
                            maybeFinish();
                        }
                    };
                    try {
                        sock.addEventListener('message', fn);
                        listeners.push({ sock: sock, fn: fn });
                        sock.send(req);
                    } catch (e) {
                        ended = true;
                        endedSources++;
                    }
                });

                discoveryRelays.forEach(function (rawUrl) {
                    var url = normalizeRelayUrl(rawUrl, { allowLocal: false });
                    if (!url || usedUrls[url]) return;
                    usedUrls[url] = true;
                    var ws;
                    try { ws = new WS(url); } catch (e) { return; }
                    totalSources++;
                    tempSockets.push(ws);
                    var ended = false;
                    ws.onopen = function () {
                        try { ws.send(req); } catch (e) {}
                    };
                    ws.onmessage = function (e) {
                        if (ended) return;
                        if (handleFrame(e.data, ws)) {
                            ended = true;
                            endedSources++;
                            maybeFinish();
                        }
                    };
                    ws.onerror = function () {};
                    ws.onclose = function () {
                        if (ended) return;
                        ended = true;
                        endedSources++;
                        maybeFinish();
                    };
                });

                if (totalSources === 0) finish();
            });
        }

        /* Discover & open up to `maxExtra` outbox/inbox relays for `pubkey` that are
           not already in `existingUrls`, calling `onOpen(socket, url)` on each. */
        function expandRelays(pubkey, expandOpts) {
            expandOpts = expandOpts || {};
            var direction = expandOpts.direction || 'write';
            var existing = (expandOpts.existingUrls || []).concat(Object.keys(openedUrls));
            return lookup(pubkey, expandOpts).then(function (parsed) {
                if (!parsed) return [];
                var extras = pickExtraRelays(parsed, direction, existing, expandOpts.maxExtra != null ? expandOpts.maxExtra : maxExtra);
                var created = [];
                extras.forEach(function (url) {
                    if (openedUrls[url]) return;
                    openedUrls[url] = true;
                    if (typeof expandOpts.connect === 'function') {
                        var s = expandOpts.connect(url);
                        if (s) created.push({ url: url, socket: s });
                        else delete openedUrls[url];
                    } else if (typeof WS === 'function') {
                        try {
                            var ws = new WS(url);
                            if (typeof expandOpts.onMessage === 'function') ws.onmessage = expandOpts.onMessage;
                            ws.onopen = function () {
                                if (typeof expandOpts.onOpen === 'function') expandOpts.onOpen(ws, url);
                            };
                            ws.onerror = function () {};
                            created.push({ url: url, socket: ws });
                        } catch (e) { delete openedUrls[url]; }
                    } else {
                        delete openedUrls[url];
                    }
                });
                return created;
            });
        }

        /* Open write relays for every followed author, with one shared socket
           cap. A following feed that only asked the user's own relays missed
           notes that live solely on an author's outbox, measured 2026-12-27
           with Yonle: kind 10002 listed only wss://relay.momostr.pink. */
        function expandAuthors(pubkeys, expandOpts) {
            expandOpts = expandOpts || {};
            var list = [];
            var seen = {};
            (Array.isArray(pubkeys) ? pubkeys : []).forEach(function (pk) {
                if (!isHex64(pk) || seen[pk]) return;
                seen[pk] = true;
                list.push(pk);
            });
            if (!list.length) return Promise.resolve([]);
            var maxTotal = typeof expandOpts.maxTotal === 'number' ? expandOpts.maxTotal : 32;
            var openedAtStart = Object.keys(openedUrls).length;
            return lookupMany(list, expandOpts).then(function () {
                var created = [];
                var budget = global.PhosphorMobile && global.PhosphorMobile.relayBudget ? global.PhosphorMobile.relayBudget() : 0;
                if (budget && typeof expandOpts.connect === 'function') {
                    var dir = expandOpts.direction === 'read' ? 'read' : expandOpts.direction === 'all' ? 'all' : 'write';
                    var lists = list.map(function (pk) { return parsedMap[pk] ? parsedMap[pk][dir] : []; });
                    var room = Math.max(0, budget - Object.keys(openedUrls).length);
                    pickCoveringRelays(lists, (expandOpts.existingUrls || []).concat(Object.keys(openedUrls)), room).forEach(function (url) {
                        openedUrls[url] = true;
                        var s = expandOpts.connect(url);
                        if (s) created.push({ url: url, socket: s });
                        else delete openedUrls[url];
                    });
                    return created;
                }
                var chain = Promise.resolve();
                list.forEach(function (pk) {
                    chain = chain.then(function () {
                        if ((Object.keys(openedUrls).length - openedAtStart) >= maxTotal) return [];
                        return expandRelays(pk, expandOpts).then(function (got) {
                            created = created.concat(got || []);
                            return got;
                        });
                    });
                });
                return chain.then(function () { return created; });
            });
        }

        /* Deliver a signed event to:
           - any of the author's own `write` relays not already in `alreadyUrls`
           - the `read` (inbox) relays of `p`-tagged recipients
           - discovery indexers when `signedEvent.kind === 10002` (NIP-65 Discoverability)
           Opens temporary sockets, waits for OK (bounded by `fanoutTimeoutMs`), and closes them. */
        function fanout(signedEvent, fanOpts) {
            fanOpts = fanOpts || {};
            if (!signedEvent || !signedEvent.id || typeof WS !== 'function') {
                return Promise.resolve({ relays: [], accepted: [], rejected: [] });
            }
            var already = {};
            (fanOpts.alreadyUrls || []).forEach(function (u) {
                var n = normalizeRelayUrl(u, { allowLocal: true });
                if (n) already[n] = true;
            });
            (getSockets() || []).forEach(function (s) {
                if (s && s.readyState === 1 && s.url) {
                    var n = normalizeRelayUrl(s.url, { allowLocal: true });
                    if (n) already[n] = true;
                }
            });

            var recipients = extractRecipientPubkeys(signedEvent, fanOpts.maxRecipients);
            var lookups = recipients.map(function (pk) { return lookup(pk); });

            return Promise.all(lookups).then(function (lists) {
                var targets = [];
                function addTarget(rawUrl) {
                    if (targets.length >= maxFanout) return;
                    var u = normalizeRelayUrl(rawUrl, { allowLocal: false });
                    if (!u || already[u] || targets.indexOf(u) !== -1) return;
                    targets.push(u);
                }

                // NIP-65 Discoverability: spread kind 10002 to public indexers
                if (signedEvent.kind === KIND_RELAY_LIST) {
                    discoveryRelays.forEach(addTarget);
                }

                // Author's own write relays if known
                var ownParsed = isHex64(signedEvent.pubkey) ? parsedMap[signedEvent.pubkey] : null;
                if (ownParsed) ownParsed.write.forEach(addTarget);

                // Each tagged recipient's read (inbox) relays (max 2 per recipient so one user doesn't starve others)
                lists.forEach(function (parsed) {
                    if (!parsed) return;
                    var perRecipient = pickExtraRelays(parsed, 'read', Object.keys(already).concat(targets), 2);
                    perRecipient.forEach(addTarget);
                });

                if (!targets.length) return { relays: [], accepted: [], rejected: [] };

                return new Promise(function (resolve) {
                    var accepted = [];
                    var rejected = [];
                    var sockets = [];
                    var remaining = targets.length;
                    var settled = false;

                    function finish() {
                        if (settled) return;
                        settled = true;
                        clearTimeout(timer);
                        sockets.forEach(function (s) { try { s.close(); } catch (e) {} });
                        resolve({ relays: targets, accepted: accepted, rejected: rejected });
                    }

                    var timer = setTimeout(finish, fanOpts.timeoutMs || fanoutTimeoutMs);

                    targets.forEach(function (url) {
                        var ws;
                        try { ws = new WS(url); } catch (e) {
                            rejected.push({ url: url, reason: 'connect-failed' });
                            if (--remaining === 0) finish();
                            return;
                        }
                        sockets.push(ws);
                        var doneOne = false;
                        function markDone() {
                            if (doneOne) return;
                            doneOne = true;
                            try { ws.close(); } catch (e) {}
                            if (--remaining === 0) finish();
                        }
                        ws.onopen = function () {
                            try { ws.send(JSON.stringify(['EVENT', signedEvent])); }
                            catch (e) { rejected.push({ url: url, reason: 'send-failed' }); markDone(); }
                        };
                        ws.onmessage = function (e) {
                            var frame;
                            try { frame = JSON.parse(e.data); } catch (err) { return; }
                            if (Array.isArray(frame) && frame[0] === 'OK' && frame[1] === signedEvent.id) {
                                if (frame[2] === true) accepted.push(url);
                                else rejected.push({ url: url, reason: String(frame[3] || '') });
                                markDone();
                            }
                        };
                        ws.onerror = function () {};
                        ws.onclose = function () { markDone(); };
                    });
                });
            });
        }

        return {
            absorb: absorb,
            lookup: lookup,
            lookupMany: lookupMany,
            expandRelays: expandRelays,
            expandAuthors: expandAuthors,
            fanout: fanout,
            getCached: function (pubkey) { return parsedMap[pubkey] || null; },
            getRawEvent: function (pubkey) { return rawEvents[pubkey] || null; },
            extraUrls: function () { return Object.keys(openedUrls); }
        };
    }

    /* Render the Relay Status + NIP-65 kind 10002 editor into `container` using
       safe DOM APIs (zero raw HTML interpolation). */
    function renderRelayModal(container, opts) {
        if (!container || typeof container.ownerDocument === 'undefined') return;
        opts = opts || {};
        var doc = container.ownerDocument;
        var baseRelays = Array.isArray(opts.relays) ? opts.relays : [];
        var extraRelays = Array.isArray(opts.extraRelays) ? opts.extraRelays : [];
        var statusMap = opts.statusMap || {};
        container.textContent = '';

        function addStatusRow(url, tagLabel) {
            var row = doc.createElement('div');
            row.className = 'd-flex justify-content-between align-items-center t-border-bottom py-2 fs-small gap-2';
            var left = doc.createElement('span');
            left.style.wordBreak = 'break-all';
            left.textContent = url + (tagLabel ? ' ' + tagLabel : '');
            var badge = doc.createElement('span');
            var online = statusMap[url] === true;
            badge.className = online ? 'text-success' : 'text-danger';
            badge.textContent = online ? '[ONLINE]' : '[OFFLINE]';
            row.appendChild(left);
            row.appendChild(badge);
            container.appendChild(row);
        }

        baseRelays.forEach(function (u) { addStatusRow(u, ''); });
        extraRelays.forEach(function (u) {
            if (baseRelays.indexOf(u) === -1) addStatusRow(u, '[OUTBOX]');
        });

        if (!opts.userPubkey || !opts.canEdit) return;

        var rawEv = opts.outbox ? opts.outbox.getRawEvent(opts.userPubkey) : null;
        var parsed = opts.outbox ? opts.outbox.getCached(opts.userPubkey) : null;
        var entries = (parsed && parsed.entries.length)
            ? parsed.entries.map(function (e) { return { url: e.url, mode: e.mode }; })
            : baseRelays.map(function (u) { return { url: u, mode: 'both' }; });

        var section = doc.createElement('div');
        section.className = 'mt-3 pt-3';
        section.style.borderTop = '1px dashed var(--t-green)';

        var hdr = doc.createElement('div');
        hdr.className = 'fs-small font-bold text-success mb-2';
        hdr.textContent = '> NIP-65_RELAY_LIST (KIND 10002)';
        section.appendChild(hdr);

        var listBox = doc.createElement('div');
        listBox.className = 'mb-2';
        section.appendChild(listBox);

        function redrawEntries() {
            listBox.textContent = '';
            entries.forEach(function (entry, idx) {
                var r = doc.createElement('div');
                r.className = 'd-flex justify-content-between align-items-center py-1 fs-small gap-2 flex-wrap';
                var uSpan = doc.createElement('span');
                uSpan.style.wordBreak = 'break-all';
                uSpan.style.flex = '1';
                uSpan.textContent = entry.url;

                var controls = doc.createElement('div');
                controls.className = 'd-flex gap-2 align-items-center';

                var modeBtn = doc.createElement('button');
                modeBtn.type = 'button';
                modeBtn.className = 't-btn t-btn-sm ghost';
                modeBtn.textContent = '[' + entry.mode.toUpperCase() + ']';
                modeBtn.title = 'Cycle NIP-65 relay mode: BOTH -> WRITE -> READ';
                modeBtn.onclick = function () {
                    var order = ['both', 'write', 'read'];
                    entry.mode = order[(order.indexOf(entry.mode) + 1) % order.length];
                    redrawEntries();
                };

                var delBtn = doc.createElement('button');
                delBtn.type = 'button';
                delBtn.className = 't-btn t-btn-sm danger';
                delBtn.textContent = '[x]';
                delBtn.onclick = function () {
                    entries.splice(idx, 1);
                    redrawEntries();
                };

                controls.appendChild(modeBtn);
                controls.appendChild(delBtn);
                r.appendChild(uSpan);
                r.appendChild(controls);
                listBox.appendChild(r);
            });
        }
        redrawEntries();

        var addRow = doc.createElement('div');
        addRow.className = 'd-flex gap-2 mt-2 flex-wrap';
        var input = doc.createElement('input');
        input.type = 'text';
        input.className = 't-input';
        input.style.flex = '1';
        input.style.marginBottom = '0';
        input.placeholder = 'wss://relay.example.com';
        var addBtn = doc.createElement('button');
        addBtn.type = 'button';
        addBtn.className = 't-btn t-btn-sm';
        addBtn.textContent = '[+ ADD]';
        addBtn.onclick = function () {
            var clean = normalizeRelayUrl(input.value, { allowLocal: true });
            if (!clean) { if (global.alert) global.alert('> ERROR: Enter a valid wss:// relay URL.'); return; }
            if (!entries.some(function (e) { return e.url === clean; })) {
                entries.push({ url: clean, mode: 'both' });
                input.value = '';
                redrawEntries();
            }
        };
        addRow.appendChild(input);
        addRow.appendChild(addBtn);
        section.appendChild(addRow);

        var note = doc.createElement('div');
        note.className = 'fs-small text-muted mt-2';
        note.textContent = 'Tip: NIP-65 recommends 2–4 relays. Tap [BOTH] to toggle WRITE / READ.';
        section.appendChild(note);

        var saveBtn = doc.createElement('button');
        saveBtn.type = 'button';
        saveBtn.className = 't-btn t-btn-sm w-100 mt-2';
        saveBtn.textContent = '> BROADCAST_KIND_10002';
        saveBtn.onclick = function () {
            if (!entries.length) { if (global.alert) global.alert('> ERROR: Keep at least one relay in your NIP-65 list.'); return; }
            if (typeof opts.sign !== 'function') { if (global.alert) global.alert('> ERROR: Unlock or connect a signer first.'); return; }
            var tpl = buildRelayListEvent(entries, {
                pubkey: opts.userPubkey,
                prevCreatedAt: rawEv ? rawEv.created_at : 0
            });
            saveBtn.disabled = true;
            saveBtn.textContent = '> SIGNING...';
            Promise.resolve().then(function () { return opts.sign(tpl); }).then(function (signed) {
                if (!signed) throw new Error('Signing cancelled');
                var pubPromise = (global.NostrRelay && typeof global.NostrRelay.publish === 'function')
                    ? global.NostrRelay.publish(opts.sockets || [], signed)
                    : Promise.resolve({ accepted: [] });
                var fanPromise = opts.outbox ? opts.outbox.fanout(signed, { alreadyUrls: baseRelays }) : Promise.resolve({ accepted: [] });
                return Promise.all([pubPromise, fanPromise]).then(function (res) {
                    if (opts.outbox) opts.outbox.absorb(signed, { allowLocal: true });
                    if (opts.storage && global.NostrGuard && typeof global.NostrGuard.applyNetworkPrefs === 'function') {
                        global.NostrGuard.applyNetworkPrefs(signed, opts.userPubkey, opts.storage);
                    }
                    var count = (res[0].accepted ? res[0].accepted.length : 0) + (res[1].accepted ? res[1].accepted.length : 0);
                    saveBtn.textContent = '> BROADCAST_KIND_10002';
                    saveBtn.disabled = false;
                    if (global.alert) global.alert('> NIP-65 RELAY LIST PUBLISHED (' + count + ' relays acknowledged). Reload to reconnect using the updated topology.');
                });
            }).catch(function () {
                saveBtn.textContent = '> BROADCAST_KIND_10002';
                saveBtn.disabled = false;
                if (global.alert) global.alert('> ERROR: Failed to sign or publish kind 10002.');
            });
        };
        section.appendChild(saveBtn);
        container.appendChild(section);
        renderBlossomEditor(container, opts);
    }

    /* Kind 10063 media servers, edited next to the relay list. */
    function renderBlossomEditor(container, opts) {
        if (!container || !opts || !opts.userPubkey || !opts.canEdit) return;
        var doc = container.ownerDocument;
        var stored = [];
        try {
            var raw = opts.storage && opts.storage.getItem('phosphor_user_blossom');
            stored = global.NostrGuard ? global.NostrGuard.userList(raw, [], 'blossom') : [];
        } catch (e) { stored = []; }
        var servers = stored.slice();

        var section = doc.createElement('div');
        section.className = 'mt-3 pt-3';
        section.style.borderTop = '1px dashed var(--t-green)';
        var hdr = doc.createElement('div');
        hdr.className = 'fs-small font-bold text-success mb-2';
        hdr.textContent = '> BLOSSOM_MEDIA_SERVERS (KIND 10063)';
        section.appendChild(hdr);
        var listBox = doc.createElement('div');
        section.appendChild(listBox);

        function redraw() {
            listBox.textContent = '';
            servers.forEach(function (url, idx) {
                var r = doc.createElement('div');
                r.className = 'd-flex justify-content-between align-items-center py-1 fs-small gap-2';
                var span = doc.createElement('span');
                span.style.wordBreak = 'break-all';
                span.textContent = url;
                var del = doc.createElement('button');
                del.type = 'button';
                del.className = 't-btn t-btn-sm danger';
                del.textContent = '[x]';
                del.onclick = function () { servers.splice(idx, 1); redraw(); };
                r.appendChild(span);
                r.appendChild(del);
                listBox.appendChild(r);
            });
        }
        redraw();

        var addRow = doc.createElement('div');
        addRow.className = 'd-flex gap-2 mt-2 flex-wrap';
        var input = doc.createElement('input');
        input.type = 'text';
        input.className = 't-input';
        input.style.flex = '1';
        input.placeholder = 'https://blossom.example.com';
        var addBtn = doc.createElement('button');
        addBtn.type = 'button';
        addBtn.className = 't-btn t-btn-sm';
        addBtn.textContent = '[+ ADD]';
        addBtn.onclick = function () {
            var clean = global.NostrGuard ? global.NostrGuard.safeBlossomServer(input.value) : null;
            if (!clean) { if (global.alert) global.alert('> ERROR: Enter a valid https:// Blossom server.'); return; }
            if (servers.indexOf(clean) === -1) { servers.push(clean); input.value = ''; redraw(); }
        };
        addRow.appendChild(input);
        addRow.appendChild(addBtn);
        section.appendChild(addRow);

        var saveBtn = doc.createElement('button');
        saveBtn.type = 'button';
        saveBtn.className = 't-btn t-btn-sm w-100 mt-2';
        saveBtn.textContent = '> BROADCAST_KIND_10063';
        saveBtn.onclick = function () {
            if (!servers.length) { if (global.alert) global.alert('> ERROR: Keep at least one Blossom server.'); return; }
            if (typeof opts.sign !== 'function') { if (global.alert) global.alert('> ERROR: Unlock or connect a signer first.'); return; }
            var prevAt = 0;
            try { prevAt = parseInt(opts.storage.getItem('phosphor_user_blossom_at') || '0', 10) || 0; } catch (e) {}
            var tpl = {
                kind: 10063,
                created_at: Math.max(Math.floor(Date.now() / 1000), prevAt + 1),
                tags: servers.map(function (s) { return ['server', /^https?:/i.test(s) ? s : 'https://' + s]; }),
                content: '',
                pubkey: opts.userPubkey
            };
            saveBtn.disabled = true;
            Promise.resolve(opts.sign(tpl)).then(function (signed) {
                var pub = (global.NostrRelay && global.NostrRelay.publish)
                    ? global.NostrRelay.publish(opts.sockets || [], signed)
                    : Promise.resolve({ accepted: [] });
                return pub.then(function (r) {
                    saveBtn.disabled = false;
                    var accepted = (r.accepted && r.accepted.length) || 0;
                    if (!accepted) {
                        if (global.alert) global.alert('> ERROR: No relay stored the Blossom list.');
                        return;
                    }
                    if (opts.storage && global.NostrGuard) global.NostrGuard.applyNetworkPrefs(signed, opts.userPubkey, opts.storage);
                    if (global.alert) global.alert('> BLOSSOM LIST PUBLISHED (' + accepted + ' relays acknowledged).');
                });
            }).catch(function () {
                saveBtn.disabled = false;
                if (global.alert) global.alert('> ERROR: Failed to sign or publish kind 10063.');
            });
        };
        section.appendChild(saveBtn);
        container.appendChild(section);
    }

    var api = {
        KIND_RELAY_LIST: KIND_RELAY_LIST,
        DEFAULT_MAX_EXTRA: DEFAULT_MAX_EXTRA,
        DEFAULT_MAX_FANOUT: DEFAULT_MAX_FANOUT,
        DEFAULT_MAX_RECIPIENTS: DEFAULT_MAX_RECIPIENTS,
        DEFAULT_DISCOVERY_RELAYS: DEFAULT_DISCOVERY_RELAYS,
        normalizeRelayUrl: normalizeRelayUrl,
        parseRelayList: parseRelayList,
        buildRelayListEvent: buildRelayListEvent,
        pickExtraRelays: pickExtraRelays,
        pickCoveringRelays: pickCoveringRelays,
        extractRecipientPubkeys: extractRecipientPubkeys,
        createOutbox: createOutbox,
        renderRelayModal: renderRelayModal,
        renderBlossomEditor: renderBlossomEditor
    };

    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    global.NostrOutbox = api;
})(typeof window !== 'undefined' ? window : globalThis);
