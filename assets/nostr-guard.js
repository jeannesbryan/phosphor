/* What an incoming event must look like before any page touches it.

   Every page builds its cards by pasting event fields into HTML strings:
   `href="profile.html?pubkey=${ev.pubkey}"`, `onclick="likeEvent('${ev.id}')"`,
   `class="avatar-${ev.pubkey}"`. That is only safe while id and pubkey really
   are 64 lowercase hex characters. Relays usually enforce that for the events
   they store, but nobody enforces it for:

   - the event a kind 6/16 repost carries as JSON in its `content` (a relay
     treats that as an opaque string, so `{"id":"');alert(1);//"}` sails through)
   - a relay the user did not choose (relay.html?domain=…, a `q` tag relay hint)
   - a relay that is simply buggy

   So the shape check runs on every EVENT frame, and the cryptographic check
   (`verify`) runs wherever an event is trusted beyond being displayed: the
   inner event of a repost, and anything that is written to localStorage.

   Signature checking needs nostr-tools, which the pages already import from the
   same pinned URL for signing. It is loaded lazily, once. If it cannot be
   loaded, verify() answers false: an unverifiable event is not trusted.
*/
(function (global) {
    'use strict';

    var TOOLS_URL = 'https://cdn.jsdelivr.net/npm/nostr-tools@2.24.1/+esm';
    var HEX64 = /^[0-9a-f]{64}$/;
    var HEX128 = /^[0-9a-f]{128}$/;

    function isHex64(s) { return typeof s === 'string' && HEX64.test(s); }

    /* NIP-01 shape. Lowercase hex only: that is what the spec serialises, and
       accepting uppercase would let the same id exist twice in a cache. */
    function isEvent(ev) {
        if (!ev || typeof ev !== 'object') return false;
        if (!isHex64(ev.id) || !isHex64(ev.pubkey)) return false;
        if (typeof ev.sig !== 'string' || !HEX128.test(ev.sig)) return false;
        if (typeof ev.kind !== 'number' || !isFinite(ev.kind) || Math.floor(ev.kind) !== ev.kind || ev.kind < 0 || ev.kind > 65535) return false;
        if (typeof ev.created_at !== 'number' || !isFinite(ev.created_at) || ev.created_at < 0) return false;
        if (typeof ev.content !== 'string') return false;
        if (!Array.isArray(ev.tags)) return false;
        for (var i = 0; i < ev.tags.length; i++) {
            var t = ev.tags[i];
            if (!Array.isArray(t)) return false;
            for (var j = 0; j < t.length; j++) if (typeof t[j] !== 'string') return false;
        }
        return true;
    }

    /* The event inside a kind 6/16 repost. Returns the parsed event only when it
       has the right shape; the caller still has to verify() it, because the
       relay that stored the repost never looked inside. */
    function repostTarget(ev) {
        if (!ev || (ev.kind !== 6 && ev.kind !== 16) || typeof ev.content !== 'string' || !ev.content) return null;
        var inner;
        try { inner = JSON.parse(ev.content); } catch (e) { return null; }
        return isEvent(inner) ? inner : null;
    }

    /* Where to look when a kind 6/16 carries no embedded event. NIP-18 allows
       an empty content; the original id lives in the `e` tag, with an optional
       relay hint. Measured 2026-12-06: one real repost had empty content, and
       the note it named was on none of Phosphor's relays — only on the hint. */
    function repostRef(ev) {
        if (!ev || (ev.kind !== 6 && ev.kind !== 16) || !Array.isArray(ev.tags)) return null;
        var eTag = null, pTag = null;
        for (var i = 0; i < ev.tags.length; i++) {
            var t = ev.tags[i];
            if (!eTag && Array.isArray(t) && t[0] === 'e' && isHex64(t[1])) eTag = t;
            if (!pTag && Array.isArray(t) && t[0] === 'p' && isHex64(t[1])) pTag = t;
        }
        if (!eTag) return null;
        return {
            id: eTag[1],
            relay: (typeof eTag[2] === 'string' && eTag[2]) ? eTag[2] : null,
            author: pTag ? pTag[1] : null
        };
    }

    /* NIP-09: a kind 5 only removes events by the SAME author. Anyone can sign a
       kind 5 naming any id, so `lookup(id)` must return the event we hold and
       its pubkey decides. Ids we do not hold are left alone. */
    function deletableIds(del, lookup) {
        if (!del || del.kind !== 5 || !isHex64(del.pubkey) || !Array.isArray(del.tags) || typeof lookup !== 'function') return [];
        var out = [];
        del.tags.forEach(function (t) {
            if (!Array.isArray(t) || t[0] !== 'e' || !isHex64(t[1]) || out.indexOf(t[1]) !== -1) return;
            var held = lookup(t[1]);
            if (held && held.pubkey === del.pubkey) out.push(t[1]);
        });
        return out;
    }

    // ------------------------------------------------------------------ zaps
    /* Millisats of a bolt11 invoice from its human-readable part
       (lnbc<amount><multiplier>1...), or null when it carries no amount. */
    function bolt11Msats(pr) {
        if (typeof pr !== 'string') return null;
        var m = /^ln(?:bc|tb|bcrt|tbs)(\d+)([munp]?)1[02-9ac-hj-np-z]+$/.exec(pr.toLowerCase());
        if (!m) return null;
        var n = Number(m[1]);
        if (!Number.isSafeInteger(n) || n <= 0) return null;
        var perUnit = { '': 1e11, m: 1e8, u: 1e5, n: 100, p: 0.1 }[m[2]];
        var msats = n * perUnit;
        if (!Number.isFinite(msats) || msats < 1 || msats % 1 !== 0) return null;
        return msats;
    }

    /* Sats of a NIP-57 receipt (kind 9735). The invoice is what was paid; the
       zap request's `amount` is only what the sender asked for. When both are
       present they must agree (NIP-57), otherwise the receipt counts as 0.
       Anything unparseable is 0, never NaN, so one bad receipt cannot poison a
       running total. */
    var MAX_ZAP_MSATS = 21e6 * 1e11;
    function zapSats(ev) {
        if (!ev || ev.kind !== 9735 || !Array.isArray(ev.tags)) return 0;
        var tag = function (tags, name) {
            for (var i = 0; i < tags.length; i++) if (Array.isArray(tags[i]) && tags[i][0] === name && typeof tags[i][1] === 'string') return tags[i][1];
            return null;
        };
        var invoice = bolt11Msats(tag(ev.tags, 'bolt11'));
        var asked = null;
        var desc = tag(ev.tags, 'description');
        if (desc) {
            try {
                var zr = JSON.parse(desc);
                var raw = zr && Array.isArray(zr.tags) ? tag(zr.tags, 'amount') : null;
                if (raw !== null && /^\d{1,21}$/.test(raw)) asked = Number(raw);
            } catch (e) {}
        }
        if (invoice !== null && asked !== null && invoice !== asked) return 0;
        var msats = invoice !== null ? invoice : asked;
        if (msats === null || !Number.isFinite(msats) || msats < 1 || msats > MAX_ZAP_MSATS) return 0;
        return Math.max(1, Math.round(msats / 1000));
    }

    // ------------------------------------------------------------ signatures
    var verifier = null;
    var loading = null;

    function loadVerifier() {
        if (verifier) return Promise.resolve(verifier);
        if (!loading) {
            loading = Promise.resolve().then(function () { return import(TOOLS_URL); })
                .then(function (m) {
                    verifier = (m && typeof m.verifyEvent === 'function') ? m.verifyEvent : null;
                    if (!verifier) loading = null;
                    return verifier;
                })
                .catch(function () { loading = null; return null; });
        }
        return loading;
    }

    /* Resolves true only for a well-formed event whose id and signature check
       out. Never rejects. */
    function verify(ev) {
        if (!isEvent(ev)) return Promise.resolve(false);
        return loadVerifier().then(function (fn) {
            if (!fn) return false;
            try { return fn(ev) === true; } catch (e) { return false; }
        });
    }

    /* Tests (and a page that already holds nostr-tools) can supply the check. */
    function setVerifier(fn) {
        verifier = typeof fn === 'function' ? fn : null;
        loading = null;
    }

    // ------------------------------------------------------------------ URLs
    /* A URL that came from someone else's event and is about to become an href
       or src. Characters that could end the attribute are refused outright, and
       the scheme must be http(s): `javascript:` contains none of the dangerous
       characters, which is exactly why a character check alone is not enough. */
    function safeHttpUrl(raw) {
        if (typeof raw !== 'string') return null;
        var s = raw.trim();
        if (!s || /["'<>\\\s`]/.test(s)) return null;
        var u;
        try { u = new URL(s); } catch (e) { return null; }
        if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
        return s;
    }

    function isLocalHost(host) {
        var h = String(host || '').toLowerCase().replace(/^\[|\]$/g, '');
        if (h === 'localhost' || h.slice(-10) === '.localhost') return true;
        if (/^127\./.test(h) || h === '::1' || h === '0.0.0.0') return true;
        return false;
    }

    function isPrivateHost(host) {
        var h = String(host || '').toLowerCase().replace(/^\[|\]$/g, '');
        if (isLocalHost(h)) return true;
        if (h.indexOf('.') === -1 && h.indexOf(':') === -1) return true;          // single label
        if (/^\d+\.\d+\.\d+\.\d+$/.test(h)) return true;                          // any IPv4 literal
        if (h.indexOf(':') !== -1) return true;                                    // any IPv6 literal
        if (/\.(local|internal|lan|home|corp)$/.test(h)) return true;
        return false;
    }

    /* A relay address. wss:// always; ws:// only for a relay on this machine,
       and only when the caller allows local relays at all.

       opts.allowLocal  the user's own configuration may point at a dev relay
                        (ws://localhost:7777). Addresses that arrive in other
                        people's events or in a page URL must not, or any note
                        could make every reader's browser probe their LAN. */
    function safeRelayUrl(raw, opts) {
        opts = opts || {};
        if (typeof raw !== 'string') return null;
        var s = raw.trim();
        if (!s || /["'<>\\\s`]/.test(s)) return null;
        var u;
        try { u = new URL(s); } catch (e) { return null; }
        if (u.username || u.password) return null;
        var local = isLocalHost(u.hostname);
        if (u.protocol === 'wss:') {
            if (!opts.allowLocal && isPrivateHost(u.hostname)) return null;
            return s;
        }
        if (u.protocol === 'ws:' && opts.allowLocal && local) return s;
        return null;
    }

    /* A Blossom server, in either of the two shapes the project has used: a
       bare host from config.json ("blossom.primal.net") or a full https URL
       from a BUD-03 kind 10063 event. */
    function safeBlossomServer(raw) {
        if (typeof raw !== 'string') return null;
        var s = raw.trim();
        if (!s) return null;
        if (s.indexOf('://') === -1) {
            return /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+(?::\d{1,5})?$/i.test(s) ? s : null;
        }
        var url = safeHttpUrl(s);
        if (!url || !/^https:/i.test(url)) return null;
        return url;
    }

    // --------------------------------------------- the user's network prefs
    var PREFS = {
        10002: { key: 'phosphor_user_relays', stamp: 'phosphor_user_relays_at', tags: ['r'],
            clean: function (u) { return safeRelayUrl(u, { allowLocal: true }); } },
        10063: { key: 'phosphor_user_blossom', stamp: 'phosphor_user_blossom_at', tags: ['server', 'url', 'r'],
            clean: safeBlossomServer }
    };

    /* The addresses a kind 10002 / 10063 event names, cleaned and de-duplicated.
       Pure, so it can be tested without storage or signatures. */
    function prefsFromEvent(ev) {
        var spec = ev && PREFS[ev.kind];
        if (!spec || !Array.isArray(ev.tags)) return [];
        var out = [];
        ev.tags.forEach(function (t) {
            if (!Array.isArray(t) || spec.tags.indexOf(t[0]) === -1) return;
            var v = spec.clean(t[1]);
            if (v && out.indexOf(v) === -1) out.push(v);
        });
        return out;
    }

    /* Write the user's relay list (10002) or Blossom list (10063) to storage.

       These lists decide where every later session connects and where signed
       uploads go, so a forged one is a takeover, not a glitch. Before this, any
       relay could send an unsigned kind 10002 carrying the user's pubkey and
       the next page load would talk only to the attacker. Now the event must:
       belong to the user, be signed, name at least one valid address, and be
       newer than the list already stored (a slow relay holding last month's
       list must not roll it back).

       Resolves true when storage was updated. */
    function applyNetworkPrefs(ev, userPubkey, storage) {
        var spec = ev && PREFS[ev.kind];
        if (!spec || !storage || !userPubkey || ev.pubkey !== userPubkey) return Promise.resolve(false);
        var list = prefsFromEvent(ev);
        if (!list.length) return Promise.resolve(false);
        return verify(ev).then(function (ok) {
            if (!ok) return false;
            var stored = parseInt(storage.getItem(spec.stamp), 10);
            if (isFinite(stored) && ev.created_at <= stored) return false;
            storage.setItem(spec.key, JSON.stringify(list));
            storage.setItem(spec.stamp, String(ev.created_at));
            return true;
        });
    }

    /* Read a stored list back, dropping anything that would not pass today's
       rules (older versions stored whatever the event said). Falls back when
       nothing usable is left. type: 'relay' or 'blossom'. */
    function userList(raw, fallback, type) {
        var clean = type === 'blossom' ? safeBlossomServer : function (u) { return safeRelayUrl(u, { allowLocal: true }); };
        var list = [];
        try { list = JSON.parse(raw); } catch (e) { list = []; }
        if (!Array.isArray(list)) list = [];
        var out = [];
        list.forEach(function (u) { var v = clean(u); if (v && out.indexOf(v) === -1) out.push(v); });
        return out.length ? out : (Array.isArray(fallback) ? fallback.slice() : []);
    }

    var api = {
        TOOLS_URL: TOOLS_URL,
        isHex64: isHex64,
        isEvent: isEvent,
        repostTarget: repostTarget,
        repostRef: repostRef,
        deletableIds: deletableIds,
        bolt11Msats: bolt11Msats,
        zapSats: zapSats,
        verify: verify,
        setVerifier: setVerifier,
        safeHttpUrl: safeHttpUrl,
        safeRelayUrl: safeRelayUrl,
        safeBlossomServer: safeBlossomServer,
        prefsFromEvent: prefsFromEvent,
        applyNetworkPrefs: applyNetworkPrefs,
        userList: userList,
        PREF_KEYS: ['phosphor_user_relays', 'phosphor_user_relays_at', 'phosphor_user_blossom', 'phosphor_user_blossom_at']
    };

    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    global.NostrGuard = api;
})(typeof window !== 'undefined' ? window : globalThis);
