/* Relay connection bookkeeping, in one place.

   Every page opened its own sockets and kept its own `onlineCount`. Two faults
   came out of measuring instead of reading:

   1. `onlineCount` was only ever incremented. It was never decremented on error or
      close, so the status button could say "4/4 ONLINE" while a relay was down. The
      relay MODAL read relayStatusMap and was correct, so the two disagreed. The
      count is now derived from the map, so it cannot drift.
   2. Eight pages showed "[ RELAYS: 2/4 ONLINE ]" (with inner spaces) even though
      their own initial label is "[RELAYS: CONNECTING...]" (no inner spaces). The
      label changed style the moment it updated. index.html was the only page that
      stayed consistent.

   The module answers "which relays are up" and "what does the label say". It does
   NOT decide which subscriptions to send or how to render events: that is genuinely
   per page, and pretending otherwise is how the earlier bulk extraction would have
   gone wrong.
*/
(function (global) {
    'use strict';

    /* One format, matching the label the pages start with. */
    function relayLabel(online, total) {
        var t = typeof total === 'number' && isFinite(total) ? total : 0;
        var o = typeof online === 'number' && isFinite(online) ? online : 0;
        return '[RELAYS: ' + o + '/' + t + ' ONLINE]';
    }

    function connectingLabel() {
        return '[RELAYS: CONNECTING...]';
    }

    /* The status of a set of relays, with the count derived rather than counted.

       opts.button  element whose textContent is updated (optional)
       opts.total   how many relays the page is trying to reach
       opts.label   optional override for the text builder */
    function createPool(opts) {
        opts = opts || {};
        var button = opts.button || null;
        var total = typeof opts.total === 'number' ? opts.total : 0;
        var build = typeof opts.label === 'function' ? opts.label : relayLabel;
        /* Adopt the page's existing map when it has one, instead of replacing it.
           Reassignment would break any code already holding a reference to it, and
           the relay modal reads that map directly. */
        var status = (opts.status && typeof opts.status === 'object') ? opts.status : {};

        function onlineCount() {
            var n = 0;
            for (var k in status) {
                if (Object.prototype.hasOwnProperty.call(status, k) && status[k] === true) n++;
            }
            return n;
        }

        function render() {
            if (button && 'textContent' in button) {
                button.textContent = build(onlineCount(), total);
            }
        }

        function mark(url, isOnline) {
            if (!url) return;
            status[url] = !!isOnline;
            render();
        }

        return {
            status: status,
            total: function () { return total; },
            setTotal: function (n) { if (typeof n === 'number' && isFinite(n)) { total = n; render(); } },
            isOnline: function (url) { return status[url] === true; },
            onlineCount: onlineCount,
            markOnline: function (url) { mark(url, true); },
            markOffline: function (url) { mark(url, false); },
            render: render,
            label: function () { return build(onlineCount(), total); }
        };
    }

    /* Wire one socket: status, error/close, and NIP-42.

       opts.url        the relay
       opts.pool       a pool from createPool()
       opts.onOpen     called with the socket once it opens, for the page's own REQs
       opts.onMessage  the page's message handler
       opts.onAuthResult  forwarded to NostrAuth.wrapSocket
       opts.sign       the signer for NIP-42, or null

       Returns the socket, or null when a WebSocket cannot be made. A page must never
       crash because one relay URL is bad: the loop keeps going.
    */
    function connectRelay(opts) {
        opts = opts || {};
        if (!opts.url || typeof global.WebSocket !== 'function') return null;
        var socket;
        try {
            socket = global.NostrReconnect ? global.NostrReconnect.open(opts.url) : new global.WebSocket(opts.url);
        } catch (e) {
            if (opts.pool) opts.pool.markOffline(opts.url);
            return null;
        }

        if (opts.pool) opts.pool.markOffline(opts.url);

        socket.onopen = function () {
            if (opts.pool) opts.pool.markOnline(opts.url);
            if (typeof opts.onOpen === 'function') {
                try { opts.onOpen(socket); } catch (e) { /* the page's own failure */ }
            }
        };
        socket.onerror = function () { if (opts.pool) opts.pool.markOffline(opts.url); };
        socket.onclose = function () { if (opts.pool) opts.pool.markOffline(opts.url); };

        if (typeof opts.onMessage === 'function') socket.onmessage = opts.onMessage;

        /* NIP-42 after the page handler is installed, so the wrapper has something to
           wrap and still forwards every non-AUTH frame. */
        if (global.NostrAuth && typeof global.NostrAuth.wrapSocket === 'function') {
            try {
                global.NostrAuth.wrapSocket(socket, opts.url, {
                    sign: opts.sign || null,
                    onResult: typeof opts.onAuthResult === 'function' ? opts.onAuthResult : function () {}
                });
            } catch (e) { /* auth is an enhancement, never a reason to lose the relay */ }
        }

        return socket;
    }

    /* Send a signed event and wait for the relays' verdict (NIP-01 OK frames).

       "Written to a socket" is not "stored": a relay can refuse (rate limit,
       auth-required, blocked kind) or close before reading. Pages that cleared a
       draft on write lost the text whenever that happened. Resolves with
         { sent, accepted: [url], rejected: [{ url, reason }], silent: [url] }
       Listens with addEventListener so the page's onmessage is untouched. */
    function publish(sockets, signed, opts) {
        opts = opts || {};
        var timeoutMs = typeof opts.timeoutMs === 'number' ? opts.timeoutMs : 8000;
        var OPEN = 1;
        var open = (sockets || []).filter(function (s) { return s && s.readyState === OPEN && typeof s.send === 'function'; });
        var result = { sent: 0, accepted: [], rejected: [], silent: [] };
        if (!signed || !signed.id || !open.length) return Promise.resolve(result);

        return new Promise(function (resolve) {
            var pending = open.length;
            var done = false;
            var listeners = [];
            var finish = function () {
                if (done) return;
                done = true;
                clearTimeout(timer);
                listeners.forEach(function (l) { try { l.socket.removeEventListener('message', l.fn); } catch (e) {} });
                listeners.forEach(function (l) { if (!l.answered) result.silent.push(l.url); });
                resolve(result);
            };
            var timer = setTimeout(finish, timeoutMs);
            open.forEach(function (socket) {
                var entry = { socket: socket, url: socket.url || '', answered: false, fn: null };
                entry.fn = function (event) {
                    var frame;
                    try { frame = JSON.parse(event.data); } catch (e) { return; }
                    if (!Array.isArray(frame) || frame[0] !== 'OK' || frame[1] !== signed.id || entry.answered) return;
                    entry.answered = true;
                    if (frame[2] === true) result.accepted.push(entry.url);
                    else result.rejected.push({ url: entry.url, reason: String(frame[3] || '') });
                    if (--pending === 0) finish();
                };
                try {
                    socket.addEventListener('message', entry.fn);
                    listeners.push(entry);
                    socket.send(JSON.stringify(['EVENT', signed]));
                    result.sent++;
                } catch (e) {
                    entry.answered = true;
                    result.rejected.push({ url: entry.url, reason: 'send-failed' });
                    if (--pending === 0) finish();
                }
            });
        });
    }

    /* Turn a publish() result into the sentence the reader sees.
       "Written to 4 sockets" used to be reported as success even when every
       relay refused the event. */
    function describePublish(result, verb) {
        var accepted = result && Array.isArray(result.accepted) ? result.accepted.length : 0;
        var sent = result && typeof result.sent === 'number' ? result.sent : 0;
        var label = verb || 'Event';
        if (!sent) return { ok: false, message: '> ERROR: No relay was connected.' };
        if (!accepted) {
            var reason = result.rejected && result.rejected[0] && result.rejected[0].reason;
            return { ok: false, message: '> ERROR: No relay stored this ' + String(label).toLowerCase() + '.' + (reason ? ' ' + reason : '') };
        }
        return { ok: true, message: '> SUCCESS: ' + label + ' stored by ' + accepted + ' of ' + sent + ' relays.' };
    }

    /* Publish, optionally fan out, then tell the reader what the relays said. */
    function broadcast(sockets, signed, opts) {
        opts = opts || {};
        return publish(sockets, signed, opts).then(function (result) {
            if (typeof opts.fanout === 'function') {
                try { opts.fanout(signed); } catch (e) { /* fanout is extra reach, not the verdict */ }
            }
            var verdict = describePublish(result, opts.verb);
            result.ok = verdict.ok;
            result.message = verdict.message;
            if (opts.tell !== false && global.alert) global.alert(verdict.message);
            return result;
        });
    }

    /* Several events in order (an edit is a deletion plus a replacement).
       The verdict is the last event's, because that is the note the reader keeps. */
    function broadcastMany(sockets, events, opts) {
        opts = opts || {};
        var list = Array.isArray(events) ? events.filter(Boolean) : [];
        var chain = Promise.resolve({ sent: 0, accepted: [], rejected: [], silent: [], ok: false });
        list.forEach(function (signed, i) {
            chain = chain.then(function () {
                var last = i === list.length - 1;
                return broadcast(sockets, signed, {
                    timeoutMs: opts.timeoutMs,
                    verb: opts.verb,
                    fanout: last ? opts.fanout : null,
                    tell: last ? opts.tell : false
                });
            });
        });
        return chain;
    }

    var api = {
        relayLabel: relayLabel,
        connectingLabel: connectingLabel,
        createPool: createPool,
        connectRelay: connectRelay,
        publish: publish,
        describePublish: describePublish,
        broadcast: broadcast,
        broadcastMany: broadcastMany
    };

    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    global.NostrRelay = api;
})(typeof window !== 'undefined' ? window : globalThis);
