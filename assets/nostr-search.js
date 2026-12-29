/* NIP-50 Search Capability — multi-relay network search + single-relay search.

   Implements https://github.com/nostr-protocol/nips/blob/master/50.md:
   - Discovers which of the user's configured relays advertise NIP-50 (`50` in
     NIP-11 `supported_nips`), and supplements them with purpose-built public
     NIP-50 search relays so search works even when none of the user's timeline
     relays index full text.
   - Preserves the relay's relevance ranking (NIP-50 specifies results are
     returned in descending score order, NOT `.created_at`).
   - Provides `matchesQuery(ev, query)` client-side verification for relays that
     do not advertise NIP-50 (so a non-NIP-50 relay ignoring `"search"` cannot
     flood results with unrelated notes) and enforces `nsfw:false` / `domain:`
     extensions consistently.
   - Verifies event shape & Schnorr signatures on external search relays, honors
     NIP-67 EOSE hints, and sends `CLOSE` + closes one-shot sockets on `EOSE`.
*/
(function (global) {
    'use strict';

    var MAX_QUERY_LENGTH = 240;
    var DEFAULT_TIMEOUT_MS = 6500;
    var DEFAULT_LIMIT = 40;
    var DEFAULT_SEARCH_RELAYS = [
        'wss://relay.nostr.band',
        'wss://search.nos.today',
        'wss://nostr.wine'
    ];

    var SCOPES = {
        all: [0, 1, 30023, 20, 21, 22],
        notes: [1, 20, 21, 22],
        articles: [30023],
        profiles: [0]
    };

    var KNOWN_EXTENSIONS = {
        include: true,
        domain: true,
        language: true,
        sentiment: true,
        nsfw: true
    };

    var nip11Cache = {}; // wsUrl -> boolean (supports NIP-50)

    function cleanRelayUrl(raw, allowLocal) {
        if (global.NostrOutbox && typeof global.NostrOutbox.normalizeRelayUrl === 'function') {
            return global.NostrOutbox.normalizeRelayUrl(raw, { allowLocal: !!allowLocal });
        }
        if (global.NostrGuard && typeof global.NostrGuard.safeRelayUrl === 'function') {
            var s = global.NostrGuard.safeRelayUrl(raw, { allowLocal: !!allowLocal });
            return s ? s.replace(/\/+$/, '') : null;
        }
        if (typeof raw !== 'string') return null;
        var t = raw.trim().replace(/\/+$/, '');
        return /^wss:\/\/[a-z0-9.-]+\.[a-z]{2,}(?:\/.*)?$/i.test(t) ? t : null;
    }

    /* Parse a human query + NIP-50 `key:value` extensions and `"quoted phrases"`. */
    function parseQuery(raw) {
        var str = typeof raw === 'string' ? raw.trim() : '';
        if (str.length > MAX_QUERY_LENGTH) str = str.slice(0, MAX_QUERY_LENGTH).trim();
        str = str.replace(/\s+/g, ' ');
        if (!str) return { clean: '', terms: [], extensions: {}, empty: true };

        var extensions = {};
        var terms = [];
        var tokenRe = /"([^"]+)"|(\S+)/g;
        var m;
        while ((m = tokenRe.exec(str)) !== null) {
            if (m[1] !== undefined) {
                var phrase = m[1].trim().toLowerCase();
                if (phrase) terms.push(phrase);
                continue;
            }
            var tok = m[2];
            var colon = tok.indexOf(':');
            if (colon > 0 && colon < tok.length - 1) {
                var key = tok.slice(0, colon).toLowerCase();
                var val = tok.slice(colon + 1).toLowerCase();
                if (KNOWN_EXTENSIONS[key]) {
                    extensions[key] = val;
                    continue;
                }
            }
            terms.push(tok.toLowerCase());
        }

        return {
            clean: str,
            terms: terms,
            extensions: extensions,
            empty: false
        };
    }

    /* Build NIP-50 `REQ` filter array for the chosen scope (`all`, `notes`,
       `articles`, `profiles`). Returns `[]` for an empty query. */
    function buildFilters(rawQuery, opts) {
        opts = opts || {};
        var parsed = (rawQuery && typeof rawQuery === 'object' && typeof rawQuery.clean === 'string')
            ? rawQuery
            : parseQuery(rawQuery);
        if (parsed.empty) return [];

        var scope = typeof opts.scope === 'string' && SCOPES[opts.scope] ? opts.scope : 'all';
        var limit = typeof opts.limit === 'number' && opts.limit > 0 ? Math.min(100, Math.floor(opts.limit)) : DEFAULT_LIMIT;

        /* NIP-50 explicitly allows multiple search filters in one REQ: splitting
           profiles (kind 0) and content kinds in `all` mode stops 40 notes from
           crowding out matching profiles or vice versa. */
        if (scope === 'all') {
            return [
                { kinds: [0], search: parsed.clean, limit: Math.min(12, limit) },
                { kinds: [1, 30023, 20, 21, 22], search: parsed.clean, limit: limit }
            ];
        }
        return [
            { kinds: SCOPES[scope].slice(), search: parsed.clean, limit: limit }
        ];
    }

    function searchableTextOf(ev) {
        if (!ev || typeof ev !== 'object') return '';
        var parts = [];
        if (ev.kind === 0) {
            try {
                var meta = JSON.parse(ev.content || '{}');
                if (meta && typeof meta === 'object') {
                    ['name', 'display_name', 'nip05', 'about', 'lud16', 'website'].forEach(function (k) {
                        if (typeof meta[k] === 'string' && meta[k]) parts.push(meta[k]);
                    });
                }
            } catch (e) {
                if (typeof ev.content === 'string') parts.push(ev.content);
            }
        } else {
            if (typeof ev.content === 'string') parts.push(ev.content);
        }
        if (Array.isArray(ev.tags)) {
            for (var i = 0; i < ev.tags.length; i++) {
                var t = ev.tags[i];
                if (!Array.isArray(t) || typeof t[1] !== 'string') continue;
                if (t[0] === 'title' || t[0] === 'summary' || t[0] === 'd' || t[0] === 't' || t[0] === 'alt') {
                    parts.push(t[1]);
                }
            }
        }
        return parts.join('\n').toLowerCase();
    }

    function hasContentWarning(ev) {
        if (!ev || !Array.isArray(ev.tags)) return false;
        for (var i = 0; i < ev.tags.length; i++) {
            if (Array.isArray(ev.tags[i]) && (ev.tags[i][0] === 'content-warning' || (ev.tags[i][0] === 't' && String(ev.tags[i][1] || '').toLowerCase() === 'nsfw'))) {
                return true;
            }
        }
        return false;
    }

    /* Client-side precision check (NIP-50: filter extraneous responses from
       relays that ignore `"search"`, and enforce `nsfw:false` / `domain:`). */
    function matchesQuery(ev, queryOrParsed, opts) {
        opts = opts || {};
        if (!ev || typeof ev !== 'object') return false;
        var parsed = (queryOrParsed && typeof queryOrParsed === 'object' && Array.isArray(queryOrParsed.terms))
            ? queryOrParsed
            : parseQuery(queryOrParsed);
        if (parsed.empty) return false;

        if (parsed.extensions.nsfw === 'false' && hasContentWarning(ev)) return false;

        if (parsed.extensions.domain && ev.kind === 0) {
            try {
                var meta = JSON.parse(ev.content || '{}');
                var nip05 = meta && typeof meta.nip05 === 'string' ? meta.nip05.toLowerCase() : '';
                var at = nip05.indexOf('@');
                var dom = at === -1 ? '' : nip05.slice(at + 1);
                var want = parsed.extensions.domain;
                if (dom !== want && dom.slice(-(want.length + 1)) !== '.' + want) return false;
            } catch (e) { return false; }
        }

        if (opts.extensionsOnly) return true;
        if (!parsed.terms.length) return true;

        var hay = searchableTextOf(ev);
        for (var i = 0; i < parsed.terms.length; i++) {
            if (hay.indexOf(parsed.terms[i]) === -1) return false;
        }
        return true;
    }

    /* Probe `userRelays` via NIP-11 (`supported_nips` contains 50) and merge with
       `fallbackRelays` so NIP-50 search always reaches search-capable indexers. */
    function discoverSearchRelays(userRelays, opts) {
        opts = opts || {};
        var fetchInfoFn = opts.fetchInfo
            || (global.NostrRelayInfo && typeof global.NostrRelayInfo.fetchInfo === 'function'
                ? global.NostrRelayInfo.fetchInfo
                : null);
        var fallbacks = Array.isArray(opts.fallbackRelays) ? opts.fallbackRelays : DEFAULT_SEARCH_RELAYS;

        var candidates = [];
        (Array.isArray(userRelays) ? userRelays : []).forEach(function (u) {
            var c = cleanRelayUrl(u, true);
            if (c && candidates.indexOf(c) === -1) candidates.push(c);
        });

        var checks = candidates.map(function (url) {
            if (Object.prototype.hasOwnProperty.call(nip11Cache, url)) {
                return Promise.resolve({ url: url, supported: nip11Cache[url] });
            }
            if (!fetchInfoFn) return Promise.resolve({ url: url, supported: false });
            return Promise.resolve().then(function () { return fetchInfoFn(url); }).then(function (sum) {
                var ok = !!(sum && Array.isArray(sum.nips) && sum.nips.indexOf(50) !== -1);
                nip11Cache[url] = ok;
                return { url: url, supported: ok };
            }).catch(function () {
                nip11Cache[url] = false;
                return { url: url, supported: false };
            });
        });

        return Promise.all(checks).then(function (results) {
            var userMatched = [];
            var relays = [];
            results.forEach(function (r) {
                if (r.supported && relays.indexOf(r.url) === -1) {
                    userMatched.push(r.url);
                    relays.push(r.url);
                }
            });
            var fallbackUsed = [];
            fallbacks.forEach(function (f) {
                var clean = cleanRelayUrl(f, false);
                if (clean && relays.indexOf(clean) === -1) {
                    relays.push(clean);
                    fallbackUsed.push(clean);
                }
            });
            return {
                relays: relays,
                userMatched: userMatched,
                fallbackUsed: fallbackUsed
            };
        });
    }

    function isNewer(a, b) {
        if (global.NostrSets && typeof global.NostrSets.isNewer === 'function') return global.NostrSets.isNewer(a, b);
        if (!b) return true;
        if (Number(a.created_at) !== Number(b.created_at)) return Number(a.created_at) > Number(b.created_at);
        return String(a.id) < String(b.id);
    }

    function articleKeyOf(ev) {
        if (!ev || ev.kind !== 30023 || !Array.isArray(ev.tags)) return null;
        for (var i = 0; i < ev.tags.length; i++) {
            if (Array.isArray(ev.tags[i]) && ev.tags[i][0] === 'd' && typeof ev.tags[i][1] === 'string') {
                return '30023:' + ev.pubkey + ':' + ev.tags[i][1];
            }
        }
        return '30023:' + ev.pubkey + ':';
    }

    /* Execute a one-shot NIP-50 search across `opts.relays`, preserving relay
       score order and closing every socket cleanly on EOSE or `cancel()`. */
    function runSearch(opts) {
        opts = opts || {};
        var WS = opts.WebSocket || global.WebSocket;
        var parsed = parseQuery(opts.query);
        var filters = buildFilters(parsed, { scope: opts.scope, limit: opts.limit });
        var relays = [];
        (Array.isArray(opts.relays) ? opts.relays : []).forEach(function (u) {
            var c = cleanRelayUrl(u, !!opts.allowLocal);
            if (c && relays.indexOf(c) === -1) relays.push(c);
        });

        var trustedSet = {};
        (Array.isArray(opts.trustedRelays) ? opts.trustedRelays : []).forEach(function (u) {
            var c = cleanRelayUrl(u, true);
            if (c) trustedSet[c] = true;
        });

        var unverifiedNip50Set = {};
        (Array.isArray(opts.unverifiedNip50Relays) ? opts.unverifiedNip50Relays : []).forEach(function (u) {
            var c = cleanRelayUrl(u, true);
            if (c) unverifiedNip50Set[c] = true;
        });

        if (parsed.empty || !filters.length || !relays.length || typeof WS !== 'function') {
            if (typeof opts.onDone === 'function') {
                opts.onDone({ profiles: 0, notes: 0, relaysQueried: 0, relaysAnswered: 0, complete: true, cancelled: false });
            }
            return { cancel: function () {} };
        }

        var sub = 'nip50-' + Math.random().toString(36).slice(2, 9);
        var reqMsg = JSON.stringify(['REQ', sub].concat(filters));
        var timeoutMs = typeof opts.timeoutMs === 'number' ? opts.timeoutMs : DEFAULT_TIMEOUT_MS;
        var guard = global.NostrGuard;

        var sockets = [];
        var seenIds = {};
        var profilesByPk = {};
        var articlesByKey = {};
        var profileCount = 0;
        var noteCount = 0;
        var endedCount = 0;
        var finishHints = 0;
        var pendingVerify = 0;
        var finished = false;
        var cancelled = false;

        function finalize() {
            if (finished) return;
            finished = true;
            clearTimeout(timer);
            sockets.forEach(function (s) {
                try {
                    if (s.readyState === 1) s.send(JSON.stringify(['CLOSE', sub]));
                    s.close();
                } catch (e) {}
            });
            if (!cancelled && typeof opts.onDone === 'function') {
                opts.onDone({
                    profiles: profileCount,
                    notes: noteCount,
                    relaysQueried: sockets.length,
                    relaysAnswered: endedCount,
                    complete: endedCount > 0 && finishHints === endedCount,
                    cancelled: false
                });
            }
        }

        function maybeFinalize() {
            if (endedCount >= sockets.length && pendingVerify === 0) finalize();
        }

        var timer = setTimeout(finalize, timeoutMs);

        function acceptEvent(ev, relayUrl) {
            if (finished || cancelled) return;
            if (seenIds[ev.id]) return;

            var requireClientMatch = opts.strictMatch === true || !!unverifiedNip50Set[relayUrl];
            if (!matchesQuery(ev, parsed, { extensionsOnly: !requireClientMatch })) return;

            if (ev.kind === 0) {
                var prevProf = profilesByPk[ev.pubkey];
                if (prevProf && !isNewer(ev, prevProf)) return;
                var isNewProfile = !prevProf;
                profilesByPk[ev.pubkey] = ev;
                seenIds[ev.id] = true;
                if (isNewProfile) profileCount++;
                if (typeof opts.onProfile === 'function') opts.onProfile(ev, { updated: !isNewProfile, relay: relayUrl });
                return;
            }

            if (global.NostrPulseEvent && typeof global.NostrPulseEvent.isExpired === 'function' && global.NostrPulseEvent.isExpired(ev)) return;
            if (global.NostrNote && typeof global.NostrNote.shouldHideNote === 'function' && global.NostrNote.shouldHideNote(ev)) return;

            var addrKey = articleKeyOf(ev);
            if (addrKey) {
                var prevArt = articlesByKey[addrKey];
                if (prevArt && !isNewer(ev, prevArt)) return;
                articlesByKey[addrKey] = ev;
                seenIds[ev.id] = true;
                if (!prevArt) noteCount++;
                if (typeof opts.onEvent === 'function') opts.onEvent(ev, { replacedId: prevArt ? prevArt.id : null, relay: relayUrl });
                return;
            }

            seenIds[ev.id] = true;
            noteCount++;
            if (typeof opts.onEvent === 'function') opts.onEvent(ev, { replacedId: null, relay: relayUrl });
        }

        relays.forEach(function (url) {
            var ws;
            try { ws = new WS(url); } catch (e) { return; }
            sockets.push(ws);
            var ended = false;

            function markEnded(hints) {
                if (ended) return;
                ended = true;
                endedCount++;
                if (Array.isArray(hints) && hints.indexOf('finish') !== -1) finishHints++;
                try {
                    if (ws.readyState === 1 || ws.readyState === undefined) ws.send(JSON.stringify(['CLOSE', sub]));
                    ws.close();
                } catch (e) {}
                if (typeof opts.onStatus === 'function') {
                    opts.onStatus({ relaysAnswered: endedCount, relaysQueried: sockets.length, profiles: profileCount, notes: noteCount });
                }
                maybeFinalize();
            }

            ws.onopen = function () {
                if (finished) { try { ws.close(); } catch (e) {} return; }
                try { ws.send(reqMsg); } catch (e) { markEnded(null); }
            };
            ws.onmessage = function (e) {
                if (finished) return;
                var msg;
                try { msg = JSON.parse(e.data); } catch (err) { return; }
                if (!Array.isArray(msg) || msg[1] !== sub) return;
                if (msg[0] === 'EVENT' && msg[2]) {
                    var ev = msg[2];
                    if (guard && typeof guard.isEvent === 'function' && !guard.isEvent(ev)) return;
                    /* External search indexers are third-party relays, so verify Schnorr
                       signatures on any relay outside the user's own trusted set. */
                    if (guard && typeof guard.verify === 'function' && !trustedSet[url]) {
                        pendingVerify++;
                        guard.verify(ev).then(function (ok) {
                            pendingVerify--;
                            if (ok) acceptEvent(ev, url);
                            maybeFinalize();
                        });
                    } else {
                        acceptEvent(ev, url);
                    }
                } else if (msg[0] === 'EOSE' || msg[0] === 'CLOSED') {
                    markEnded(msg[2]);
                }
            };
            ws.onerror = function () {};
            ws.onclose = function () { markEnded(null); };
        });

        if (!sockets.length) finalize();

        return {
            cancel: function () {
                cancelled = true;
                finalize();
            }
        };
    }

    /* Render a matching kind-0 profile card into `container` using safe DOM APIs. */
    function renderProfileResult(container, ev, opts) {
        if (!container || !ev || !ev.pubkey || typeof container.ownerDocument === 'undefined') return null;
        opts = opts || {};
        var doc = container.ownerDocument;
        var existing = doc.getElementById('search-prof-' + ev.pubkey);
        var meta = {};
        try { meta = JSON.parse(ev.content || '{}') || {}; } catch (e) { meta = {}; }

        var prof = (global.NostrProfile && typeof global.NostrProfile.makeProfile === 'function')
            ? global.NostrProfile.makeProfile(meta, ev.pubkey)
            : {
                name: meta.display_name || meta.name || ('Node_' + ev.pubkey.slice(0, 4).toUpperCase()),
                handle: '@' + ev.pubkey.slice(0, 8),
                nip05: meta.nip05 || '',
                picture: meta.picture || null
            };

        var card = existing || doc.createElement('div');
        card.id = 'search-prof-' + ev.pubkey;
        card.className = 't-feed-card mb-2 align-items-center';
        card.textContent = '';

        var av = doc.createElement('a');
        av.href = 'profile.html?pubkey=' + ev.pubkey;
        av.className = 't-avatar';
        av.style.textDecoration = 'none';
        av.style.color = 'inherit';
        av.style.flexShrink = '0';
        var safePic = (prof.picture && global.NostrGuard && typeof global.NostrGuard.safeHttpUrl === 'function')
            ? global.NostrGuard.safeHttpUrl(String(prof.picture))
            : null;
        if (safePic) {
            var img = doc.createElement('img');
            img.loading = 'lazy';
            img.src = safePic;
            img.alt = 'Avatar';
            av.appendChild(img);
        } else {
            av.textContent = '[' + ev.pubkey.slice(0, 4).toUpperCase() + ']';
        }

        var main = doc.createElement('div');
        main.className = 't-feed-main';
        main.style.minWidth = '0';
        main.style.flex = '1';

        var top = doc.createElement('div');
        top.className = 'd-flex justify-content-between align-items-center flex-wrap gap-2';

        var titleWrap = doc.createElement('div');
        var nameLink = doc.createElement('a');
        nameLink.href = 'profile.html?pubkey=' + ev.pubkey;
        nameLink.className = 't-feed-author text-success font-bold';
        nameLink.textContent = prof.name;
        var handleSpan = doc.createElement('span');
        handleSpan.className = 't-feed-meta ml-2';
        handleSpan.textContent = ' ' + prof.handle;
        if (prof.nip05 && global.NostrNip05 && typeof global.NostrNip05.applyTo === 'function') {
            global.NostrNip05.applyTo(handleSpan, prof.nip05, ev.pubkey);
        }
        titleWrap.appendChild(nameLink);
        titleWrap.appendChild(handleSpan);

        var openBtn = doc.createElement('a');
        openBtn.href = 'profile.html?pubkey=' + ev.pubkey;
        openBtn.className = 't-btn t-btn-sm ghost';
        openBtn.style.textDecoration = 'none';
        openBtn.textContent = '[PROFILE]';

        top.appendChild(titleWrap);
        top.appendChild(openBtn);
        main.appendChild(top);

        if (typeof meta.about === 'string' && meta.about.trim()) {
            var bio = doc.createElement('div');
            bio.className = 'fs-small opacity-75 mt-1';
            bio.style.wordBreak = 'break-word';
            var snippet = meta.about.trim();
            bio.textContent = snippet.length > 180 ? snippet.slice(0, 180) + '…' : snippet;
            main.appendChild(bio);
        }

        card.appendChild(av);
        card.appendChild(main);
        if (!existing) container.appendChild(card);
        return card;
    }

    function clearNip11Cache() {
        nip11Cache = {};
    }

    var api = {
        MAX_QUERY_LENGTH: MAX_QUERY_LENGTH,
        DEFAULT_SEARCH_RELAYS: DEFAULT_SEARCH_RELAYS,
        SCOPES: SCOPES,
        parseQuery: parseQuery,
        buildFilters: buildFilters,
        matchesQuery: matchesQuery,
        discoverSearchRelays: discoverSearchRelays,
        runSearch: runSearch,
        renderProfileResult: renderProfileResult,
        clearNip11Cache: clearNip11Cache
    };

    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    global.NostrSearch = api;
})(typeof window !== 'undefined' ? window : globalThis);
