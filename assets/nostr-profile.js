/* Profile lookup that actually finishes, plus one definition of how a profile
   is shown.

   Two separate faults were measured on 2026-11-16, both making a real person
   appear as "Node_3B4A" instead of their name:

   1. The request was sent ONCE, only to sockets that happened to be OPEN at
      that instant. Measured on the live page: `prof-lookup-b6f2d38b` went out
      to strfry and damus only, while relay.primal.net (which does hold that
      profile) had not opened yet. Nothing retried it, and the page marked the
      pubkey "pending" forever, so the card kept the placeholder for the whole
      session. Same pubkey showed its name on one load and Node_XXXX on another,
      which is the signature of a race rather than missing data.
   2. Only the four timeline relays were asked. Probing nine relays for five
      pubkeys showed purpose-built profile indexes hold profiles the timeline
      relays do not: relay.nostr.net held all five, purplepag.es two, nostr.mom
      three.

   This module keeps the rules in one place so every page can stop copying them.
   It never blocks rendering and never invents a name: if a profile cannot be
   found, the honest fallback stays.
*/
(function (global) {
    'use strict';

    function escapeHtml(str) {
        return String(str === undefined || str === null ? '' : str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function fallbackName(pubkey) {
        return 'Node_' + String(pubkey || '').substring(0, 4).toUpperCase();
    }

    function fallbackHandle(pubkey) {
        return '@' + String(pubkey || '').substring(0, 8);
    }

    function fallbackProfile(pubkey) {
        return {
            name: fallbackName(pubkey),
            handleLine: escapeHtml(fallbackHandle(pubkey)),
            handle: fallbackHandle(pubkey),
            nip05: '',
            picture: null,
            resolved: false
        };
    }

    /* What a profile looks like on screen, defined once.

       The handle follows the page's existing convention: prefer the NIP-05 local
       part (so a name cannot be squatted by editing `name`), lowercase it, and
       show the domain next to it. handleLine goes into innerHTML on the pages,
       so it is escaped here; `name` is set via textContent and stays raw. */
    function makeProfile(meta, pubkey) {
        meta = meta || {};
        var nip05 = typeof meta.nip05 === 'string' ? meta.nip05 : '';
        var local = '', domain = '';
        if (nip05.indexOf('@') !== -1) {
            var parts = nip05.split('@');
            local = parts[0];
            domain = parts.slice(1).join('@');
        }
        var rawName = meta.name || meta.display_name || String(pubkey || '').substring(0, 8);
        var base = local
            ? '@' + String(local).toLowerCase()
            : '@' + String(rawName).toLowerCase().replace(/\s+/g, '');

        /* Two shapes on purpose, because the pages do not render the handle the
           same way and each was correct for its own page before this module:

           - `handle` is PLAIN text and includes the NIP-05 domain. The pages that
             put it in with textContent use this one; they need no escaping and
             would show a literal `&#39;` if we handed them escaped text.
           - `handleLine` is the same string HTML-ESCAPED, for the pages that set
             it with innerHTML.

           Both carry the domain, matching what every page did before. */
        var plain = domain ? base + ' ' + domain : base;
        var handleLine = domain ? escapeHtml(base) + ' ' + escapeHtml(domain) : escapeHtml(base);
        return {
            name: meta.display_name || meta.name || String(pubkey || '').substring(0, 6),
            handleLine: handleLine,
            handle: plain,
            nip05: nip05,
            picture: meta.picture || null,
            /* Carried through untouched: the zap buttons read these two, and a
               profile without them silently loses the ability to be zapped. */
            lud16: meta.lud16 || null,
            lud06: meta.lud06 || null,
            resolved: true
        };
    }

    /* A resolver that retries instead of firing once.

       Injected so the retry logic can be tested without a network or a browser:
       - getSockets()      returns the sockets to send on (main plus any profile ones)
       - openProfileRelays()  called once, on the deeper attempt, so the page can
                              lazily connect to profile indexes only when a lookup
                              actually fails. Keeps the normal load at 4 sockets.
       - onResolve(pubkey, profile)  handed the parsed profile
       - schedule/cancel   defaults to setTimeout/clearTimeout
       - retryPlan         ms delays after the first attempt
    */
    function createResolver(opts) {
        opts = opts || {};
        var getSockets = opts.getSockets || function () { return []; };
        var openProfileRelays = opts.openProfileRelays || null;
        var onResolve = opts.onResolve || function () {};
        var onGiveUp = opts.onGiveUp || function () {};
        var schedule = opts.schedule || function (fn, ms) { return setTimeout(fn, ms); };
        var cancel = opts.cancel || function (h) { if (h) clearTimeout(h); };
        var retryPlan = opts.retryPlan || [1200, 3000];
        var deepAttempt = opts.deepAttempt === undefined ? 2 : opts.deepAttempt;

        var state = {};       // pubkey -> { attempt, timers, done, deepAsked }
        var sends = 0;

        function openSockets() {
            var socks = getSockets() || [];
            var out = [];
            for (var i = 0; i < socks.length; i++) {
                var s = socks[i];
                if (s && s.readyState === 1) out.push(s);   // WebSocket.OPEN
            }
            return out;
        }

        function reqFor(pubkey) {
            return JSON.stringify(['REQ', 'prof-lookup-' + String(pubkey).substring(0, 8),
                { kinds: [0], authors: [pubkey], limit: 1 }]);
        }

        function sendNow(pubkey) {
            var socks = openSockets();
            if (!socks.length) return 0;
            var req = reqFor(pubkey);
            for (var i = 0; i < socks.length; i++) {
                try { socks[i].send(req); sends++; } catch (e) { /* one dead socket must not stop the rest */ }
            }
            return socks.length;
        }

        function finish(pubkey) {
            var st = state[pubkey];
            if (!st) return;
            st.done = true;
            for (var i = 0; i < st.timers.length; i++) cancel(st.timers[i]);
            st.timers = [];
        }

        function attempt(pubkey) {
            var st = state[pubkey];
            if (!st || st.done) return;
            st.attempt++;
            sendNow(pubkey);
            /* Profile indexes are connected only from the SECOND attempt (the
               default). The usual case resolves on the first, so a normal page
               load keeps its original four sockets instead of opening extra ones
               for every visitor. */
            if (st.attempt === deepAttempt && typeof openProfileRelays === 'function' && !st.deepAsked) {
                st.deepAsked = true;
                try { openProfileRelays(); } catch (e) {}
                /* The new sockets open asynchronously; flush() is called by the
                   page from onopen, which is where these pending requests land. */
            }
            if (st.attempt > retryPlan.length) {
                /* Deliberately NOT finish(): finish() sets done, and a done entry is
                   skipped by flush(), which would make the revive below dead code.
                   Giving up only means "no more timed retries"; a socket that opens
                   later can still revive it once. */
                st.gaveUp = true;
                for (var i = 0; i < st.timers.length; i++) cancel(st.timers[i]);
                st.timers = [];
                onGiveUp(pubkey);
            }
        }

        function lookup(pubkey) {
            if (!pubkey) return false;
            if (state[pubkey] && (state[pubkey].done || state[pubkey].gaveUp)) return false;
            if (state[pubkey]) return false;   // already in flight, never start twice
            var st = { attempt: 0, timers: [], done: false, deepAsked: false, gaveUp: false, revived: false };
            state[pubkey] = st;
            attempt(pubkey);
            for (var i = 0; i < retryPlan.length; i++) {
                (function (delay, pk) {
                    st.timers.push(schedule(function () { attempt(pk); }, delay));
                })(retryPlan[i], pubkey);
            }
            return true;
        }

        /* Called by the page when any socket opens: requests made before that
           socket existed are sent to it now. This is the fix for fault 1.

           A lookup that already gave up is revived ONCE here, because the reason
           it failed is often that the profile index sockets had not opened yet.
           Measured on index.html 2026-11-16: c6ff8f15 used up all three attempts
           at t=0/1200/3000ms while the two index sockets opened later, so it was
           marked gaveUp and flush() skipped it forever. The profile was on
           purplepag.es and relay.nostr.net all along. Reviving is bounded (once
           per pubkey) so a dead lookup cannot loop on every socket that opens. */
        function flush() {
            var n = 0;
            for (var pk in state) {
                var st = state[pk];
                if (st.done) continue;
                if (!st.gaveUp) { n += sendNow(pk); continue; }
                if (!st.revived) { st.revived = true; n += sendNow(pk); }
            }
            return n;
        }

        /* Feed every incoming event here. Returns true when the event resolved a
           profile we were waiting for. Anything malformed is ignored, never
           thrown: a bad kind 0 from one relay must not break the page. */
        function absorb(ev) {
            if (!ev || ev.kind !== 0 || !ev.pubkey) return false;
            var meta;
            try { meta = JSON.parse(ev.content); } catch (e) { return false; }
            if (!meta || typeof meta !== 'object') return false;
            var profile = makeProfile(meta, ev.pubkey);
            finish(ev.pubkey);
            onResolve(ev.pubkey, profile);
            return true;
        }

        function stats() {
            var pending = [], done = [], gaveUp = [];
            for (var pk in state) {
                if (state[pk].gaveUp) gaveUp.push(pk);
                else if (state[pk].done) done.push(pk);
                else pending.push(pk);
            }
            return { pending: pending, done: done, gaveUp: gaveUp, sends: sends };
        }

        return {
            lookup: lookup,
            flush: flush,
            absorb: absorb,
            stats: stats,
            isPending: function (pk) { return !!(state[pk] && !state[pk].done && !state[pk].gaveUp); }
        };
    }

    /* What to render for a pubkey whose profile may still be loading.

       `profileCache[pk] = { pending: true }` is a truthy object with no `name`, so
       the old idiom `cache[pk] || { name: ... }` took the pending object and
       printed the literal string "undefined" into the card. The retries added on
       2026-11-16 make a profile stay pending longer, which turned a rare glitch
       into a visible one on relay.html. This is the single place that decides. */
    function displayProfile(info, pubkey) {
        if (info && !info.pending && info.name) return info;
        var fb = fallbackProfile(pubkey);
        return {
            name: fb.name,
            handle: fb.handle,
            handleLine: fb.handleLine,
            nip05: '',
            picture: null,
            lud16: null,
            lud06: null,
            pending: false,
            resolved: false
        };
    }

    function unescapeHtml(str) {
        return String(str === undefined || str === null ? '' : str)
            .replace(/&lt;/g, '<')
            .replace(/&gt;/g, '>')
            .replace(/&quot;/g, '"')
            .replace(/&#39;/g, "'")
            .replace(/&amp;/g, '&');
    }

    /* Cached profile records were written by six different page versions over
       time: some stored a plain `handle`, others an escaped `handleLine`. Reading
       a record in the other shape is what makes a handle render as "undefined" or
       show a literal `&#39;` instead of an apostrophe. This returns BOTH shapes
       whichever one the record happens to have, so every page can keep reading
       the field it expects. */
    function normalizeCached(cached, pubkey) {
        if (!cached) return null;
        var plain = '';
        if (typeof cached.handle === 'string' && cached.handle) plain = cached.handle;
        else if (typeof cached.handleLine === 'string' && cached.handleLine) plain = cached.handleLine;
        plain = unescapeHtml(plain);
        return {
            name: cached.name || String(pubkey || '').substring(0, 6),
            handle: plain,
            handleLine: escapeHtml(plain),
            nip05: cached.nip05 || '',
            picture: cached.picture || null,
            lud16: cached.lud16 || null,
            lud06: cached.lud06 || null,
            resolved: true
        };
    }

    /* Open the profile index sockets. Lives here so the seven pages do not each
       carry their own copy of this wiring (that copying is what made the bug
       land in four places at once). Returns the sockets it made, so the caller
       can include them in getSockets() and have pending requests flushed to them.

       handlers.onOpen()  called once per socket as it opens
       handlers.onEvent(ev)  called for every EVENT frame; the caller decides
                             whether to feed it to absorb().
       A relay that cannot even be constructed is skipped: one bad entry in the
       config must not stop the rest. */
    function connectProfileRelays(relays, handlers) {
        var sockets = [];
        var onOpen = handlers && handlers.onOpen;
        var onEvent = handlers && handlers.onEvent;
        (relays || []).forEach(function (url) {
            if (!/^wss?:\/\//i.test(String(url || ''))) return;
            if (typeof global.WebSocket !== 'function') return;
            var sock;
            try { sock = new global.WebSocket(url); } catch (e) { return; }
            sockets.push(sock);
            sock.onopen = function () { if (onOpen) onOpen(); };
            sock.onmessage = function (event) {
                try {
                    var data = JSON.parse(event.data);
                    if (data[0] !== 'EVENT' || !data[2] || !onEvent) return;
                    if (global.NostrGuard && !global.NostrGuard.isEvent(data[2])) return;
                    onEvent(data[2]);
                } catch (e) { /* a malformed frame must not break the page */ }
            };
        });
        return sockets;
    }

    var api = {
        makeProfile: makeProfile,
        displayProfile: displayProfile,
        connectProfileRelays: connectProfileRelays,
        normalizeCached: normalizeCached,
        unescapeHtml: unescapeHtml,
        fallbackName: fallbackName,
        fallbackHandle: fallbackHandle,
        fallbackProfile: fallbackProfile,
        createResolver: createResolver,
        escapeHtml: escapeHtml,
        DEFAULT_PROFILE_RELAYS: ['wss://purplepag.es', 'wss://relay.nostr.net']
    };

    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    global.NostrProfile = api;
})(typeof window !== 'undefined' ? window : globalThis);
