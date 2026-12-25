/* Pagination for the timeline, upgraded with NIP-67 EOSE Completeness Hints.

   index.html asked for `"limit": 40` and never sent `until`, so anything older
   than the newest 40 notes was unreachable from Phosphor.

   The rules live here, as pure functions + a multi-relay EOSE tracker:
   - `until` is INCLUSIVE in Nostr, so duplicates are removed by id instead of
     bumping the timestamp (several notes can share a created_at).
   - NIP-67 extends `["EOSE", <sub_id>, <hints>]` with `"finish"`, `"more"`, and
     `"auth"`:
       * `"finish"`: relay sent every stored event matching the filter — no extra
         empty round-trip needed when total count equals the cap.
       * `"more"`: relay capped its response below client `limit` — more stored
         events exist even though fewer than `limit` arrived.
       * `"auth"`: relay may hold more stored events once NIP-42 AUTH completes.
       * Unknown hint strings are ignored without error; 2-element EOSE falls back
         to the legacy heuristic.
*/
(function (global) {
    'use strict';

    function idOf(ev) {
        return ev && typeof ev.id === 'string' ? ev.id : null;
    }

    function createdAtOf(ev) {
        var n = Number(ev && ev.created_at);
        return isFinite(n) ? n : null;
    }

    /* The oldest timestamp in a set, or null for an empty set. */
    function oldestCreatedAt(events) {
        var oldest = null;
        (events || []).forEach(function (ev) {
            var t = createdAtOf(ev);
            if (t === null) return;
            if (oldest === null || t < oldest) oldest = t;
        });
        return oldest;
    }

    function newestCreatedAt(events) {
        var newest = null;
        (events || []).forEach(function (ev) {
            var t = createdAtOf(ev);
            if (t === null) return;
            if (newest === null || t > newest) newest = t;
        });
        return newest;
    }

    /* Merge without duplicates, newest first. Order is stable for equal
       timestamps: whichever arrived first keeps its place. */
    function mergePage(existing, incoming) {
        var seen = {};
        var out = [];
        function add(ev) {
            var id = idOf(ev);
            if (!id || seen[id]) return false;
            seen[id] = true;
            out.push(ev);
            return true;
        }
        (existing || []).forEach(add);
        var added = 0;
        (incoming || []).forEach(function (ev) { if (add(ev)) added++; });
        out.sort(function (a, b) {
            var ta = createdAtOf(a), tb = createdAtOf(b);
            if (ta === null) return 1;
            if (tb === null) return -1;
            return tb - ta;
        });
        return { events: out, added: added };
    }

    /* The filter for the next page: same shape, `until` set to the oldest note we
       already hold. Returns null when there is nothing to page from. */
    function nextFilter(baseFilter, heldEvents, pageSize) {
        if (!baseFilter || typeof baseFilter !== 'object') return null;
        var oldest = oldestCreatedAt(heldEvents);
        if (oldest === null) return null;
        var f = {};
        for (var k in baseFilter) if (Object.prototype.hasOwnProperty.call(baseFilter, k)) f[k] = baseFilter[k];
        f.until = oldest;
        if (typeof pageSize === 'number' && pageSize > 0) f.limit = pageSize;
        delete f.since;
        return f;
    }

    /* Legacy heuristic when a relay does not emit NIP-67 hints. */
    function looksFull(receivedCount, pageSize) {
        if (typeof pageSize !== 'number' || pageSize <= 0) return false;
        return receivedCount >= pageSize;
    }

    /* Parse NIP-67 hint array (or full EOSE frame). Unknown strings are ignored. */
    function parseHints(rawHints) {
        var out = { finish: false, more: false, auth: false, hinted: Array.isArray(rawHints) };
        if (!out.hinted) return out;
        for (var i = 0; i < rawHints.length; i++) {
            var h = rawHints[i];
            if (h === 'finish') out.finish = true;
            else if (h === 'more') out.more = true;
            else if (h === 'auth') out.auth = true;
        }
        return out;
    }

    function parseEose(frame) {
        if (!Array.isArray(frame) || frame[0] !== 'EOSE' || typeof frame[1] !== 'string') return null;
        var h = parseHints(frame[2]);
        return {
            subId: frame[1],
            finish: h.finish,
            more: h.more,
            auth: h.auth,
            hinted: h.hinted
        };
    }

    /* Everything the caller needs to decide whether to keep paging, with optional
       NIP-67 hints (`["finish"]`, `["more"]`, `["auth"]`, or parsed hint object). */
    function pageState(heldEvents, receivedEvents, pageSize, hints) {
        var merged = mergePage(heldEvents, receivedEvents);
        var full = looksFull((receivedEvents || []).length, pageSize);
        var progressed = merged.added > 0;
        var h = (hints && typeof hints === 'object' && !Array.isArray(hints))
            ? { finish: !!hints.finish, more: !!hints.more, auth: !!hints.auth, hinted: true }
            : parseHints(hints);
        var exhausted;
        if (h.finish && !h.more) exhausted = true;
        else if (h.more) exhausted = false;
        else exhausted = !progressed;

        var hasMore = h.more ? true : (h.finish ? false : (progressed && full));
        return {
            events: merged.events,
            added: merged.added,
            full: full,
            progressed: progressed,
            exhausted: exhausted,
            complete: !!(h.finish && !h.more),
            hasMore: hasMore,
            authHint: !!h.auth,
            oldest: oldestCreatedAt(merged.events)
        };
    }

    /* Wait for EOSE (or CLOSED / close / timeout) on `subId` across `sockets`,
       close the one-shot subscription cleanly on each relay as EOSE arrives, and
       summarize NIP-67 hints across all answering relays. */
    function awaitEose(sockets, subId, opts, onDone) {
        if (typeof opts === 'function') { onDone = opts; opts = {}; }
        opts = opts || {};
        var timeoutMs = typeof opts.timeoutMs === 'number' ? opts.timeoutMs : 4000;
        var list = Array.isArray(sockets) ? sockets.filter(Boolean) : [];
        var finishCount = 0, moreCount = 0, authCount = 0, answered = 0;
        var settled = false;
        var cleanups = [];

        function done(timedOut) {
            if (settled) return;
            settled = true;
            if (timer) clearTimeout(timer);
            cleanups.forEach(function (fn) { try { fn(); } catch (e) {} });
            var summary = {
                answered: answered,
                total: list.length,
                timedOut: !!timedOut,
                allFinish: answered > 0 && answered === list.length && finishCount === answered && moreCount === 0,
                anyFinish: finishCount > 0,
                anyMore: moreCount > 0,
                anyAuth: authCount > 0
            };
            if (typeof onDone === 'function') onDone(summary);
        }

        if (!list.length) {
            done(false);
            return { cancel: function () {} };
        }

        var remaining = list.length;
        var timer = setTimeout(function () { done(true); }, timeoutMs);

        list.forEach(function (sock) {
            if (!sock || typeof sock.addEventListener !== 'function') {
                if (--remaining === 0 && answered > 0) done(false);
                return;
            }
            var ended = false;
            function onMsg(ev) {
                if (ended) return;
                var frame;
                try { frame = JSON.parse(ev.data); } catch (e) { return; }
                if (!Array.isArray(frame) || frame[1] !== subId) return;
                if (frame[0] === 'EOSE') {
                    ended = true;
                    answered++;
                    var h = parseHints(frame[2]);
                    if (h.finish) finishCount++;
                    if (h.more) moreCount++;
                    if (h.auth) authCount++;
                    try { sock.send(JSON.stringify(['CLOSE', subId])); } catch (e) {}
                    if (--remaining === 0) done(false);
                } else if (frame[0] === 'CLOSED') {
                    ended = true;
                    if (typeof frame[2] === 'string' && frame[2].indexOf('auth-required:') === 0) authCount++;
                    if (--remaining === 0) done(false);
                }
            }
            function onClose() {
                if (ended) return;
                ended = true;
                if (--remaining === 0) done(false);
            }
            sock.addEventListener('message', onMsg);
            sock.addEventListener('close', onClose);
            cleanups.push(function () {
                sock.removeEventListener('message', onMsg);
                sock.removeEventListener('close', onClose);
            });
        });

        return { cancel: function () { done(false); } };
    }

    function formatNote(gained, singular, plural, summary, emptyText) {
        var noun = gained === 1 ? singular : plural;
        if (gained > 0) {
            if (summary && summary.allFinish && !summary.anyAuth) {
                return '[ ' + gained + ' older ' + noun + ' loaded · end of stored history ]';
            }
            return '[ ' + gained + ' older ' + noun + ' loaded ]';
        }
        if (summary && summary.anyAuth) {
            return '[ relay requires NIP-42 AUTH for older ' + plural + ' ]';
        }
        if (summary && summary.allFinish) {
            return '[ end of stored history (NIP-67) ]';
        }
        return emptyText || '[ no relay had anything older ]';
    }

    var api = {
        oldestCreatedAt: oldestCreatedAt,
        newestCreatedAt: newestCreatedAt,
        mergePage: mergePage,
        nextFilter: nextFilter,
        looksFull: looksFull,
        parseHints: parseHints,
        parseEose: parseEose,
        pageState: pageState,
        awaitEose: awaitEose,
        formatNote: formatNote
    };

    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    global.NostrPaginate = api;
})(typeof window !== 'undefined' ? window : globalThis);
