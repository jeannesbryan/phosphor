/* Which relays hold an event, and sending that same signed event again.

   Relays are recorded as events arrive. Opening the panel also asks every
   connected relay for that id, because a relay that holds the event may simply
   not have delivered it within the feed's limit. */
(function (global) {
    'use strict';

    var seen = {};
    var count = 0;
    var MAX = 20000;

    function canonical(url) { return String(url || '').trim().replace(/\/+$/, '').toLowerCase(); }

    function record(id, url) {
        var u = canonical(url);
        if (!id || !/^wss?:\/\//.test(u)) return;
        if (!seen[id]) {
            if (count >= MAX) { seen = {}; count = 0; }
            seen[id] = [];
            count++;
        }
        if (seen[id].indexOf(u) === -1) seen[id].push(u);
    }

    function relaysFor(id) { return (seen[id] || []).slice(); }

    /* NIP-70: a protected event may only be published by its author. */
    function isProtected(ev) {
        return !!(ev && Array.isArray(ev.tags) && ev.tags.some(function (t) { return Array.isArray(t) && t[0] === '-'; }));
    }

    /* Only the seven NIP-01 fields, so nothing a page attached is sent along. */
    function bare(ev) {
        return { id: ev.id, pubkey: ev.pubkey, created_at: ev.created_at, kind: ev.kind, tags: ev.tags, content: ev.content, sig: ev.sig };
    }

    function summarize(result) {
        var held = result.accepted.slice();
        var refused = [];
        result.rejected.forEach(function (r) {
            if (/^duplicate:/i.test(r.reason)) held.push(r.url); else refused.push(r);
        });
        return { held: held, refused: refused, silent: result.silent.slice() };
    }

    function rebroadcast(ev, sockets) {
        var guard = global.NostrGuard;
        if (isProtected(ev)) return Promise.resolve({ error: 'This is a protected event (NIP-70); only its author may publish it.' });
        var clean = bare(ev);
        return guard.verify(clean).then(function (ok) {
            if (!ok) return { error: 'The signature of this event could not be verified.' };
            return global.NostrRelay.publish(sockets, bare(ev), { timeoutMs: 8000 }).then(function (r) {
                if (!r.sent) return { error: 'None of your relays is connected.' };
                var s = summarize(r);
                s.held.forEach(function (u) { record(ev.id, u); });
                return s;
            });
        });
    }

    // ------------------------------------------------------------ browser
    var modal = null;
    var current = null;

    function host(u) { return canonical(u).replace(/^wss:\/\//, ''); }

    function build() {
        var hub = global.NostrHub;
        hub.style('.ph-seen-row{display:flex;justify-content:space-between;gap:10px;padding:6px 0;border-bottom:1px dashed var(--t-green-dim);font-size:13px;}'
            + '.ph-seen-row span:first-child{overflow-wrap:anywhere;min-width:0;}.ph-seen-row span:last-child{text-align:right;}'
            + '.ph-seen-list{max-height:45vh;overflow-y:auto;margin-bottom:12px;}');
        modal = hub.el('div', 't-modal');
        modal.id = 'seenModal';
        var body = hub.el('div', 't-modal-content');
        body.style.maxWidth = '560px';
        body.appendChild(hub.el('div', 't-card-header', '> SEEN_ON_RELAYS'));
        var list = hub.el('div', 'ph-seen-list');
        var note = hub.el('div', 'fs-small text-muted mb-3');
        note.setAttribute('role', 'status');
        var actions = hub.el('div', 'd-flex justify-content-end flex-wrap gap-2');
        var again = hub.button('[REBROADCAST]', send);
        again.title = 'Send this same signed event to your relays';
        actions.appendChild(again);
        actions.appendChild(hub.button('[CLOSE]', close, 't-btn t-btn-sm danger'));
        [list, note, actions].forEach(function (n) { body.appendChild(n); });
        modal.appendChild(body);
        modal.addEventListener('click', function (e) { if (e.target === modal) close(); });
        global.document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && current) close(); });
        global.document.body.appendChild(modal);
        modal.parts = { list: list, note: note, again: again };
    }

    function close() { if (modal) modal.style.display = 'none'; current = null; }

    function draw() {
        if (!current) return;
        var hub = global.NostrHub;
        var held = relaysFor(current.ev.id);
        var rows = held.slice();
        current.checked.forEach(function (u) { if (rows.indexOf(u) === -1) rows.push(u); });
        modal.parts.list.textContent = '';
        rows.forEach(function (u) {
            var row = hub.el('div', 'ph-seen-row');
            row.appendChild(hub.el('span', '', host(u)));
            var has = held.indexOf(u) !== -1;
            var label = has ? '[STORED]' : current.refused[u] ? '[REFUSED: ' + current.refused[u].slice(0, 60) + ']'
                : current.probing ? '[...]' : '[NOT FOUND]';
            row.appendChild(hub.el('span', has ? 'text-success' : current.refused[u] ? 'text-danger' : 'text-muted', label));
            modal.parts.list.appendChild(row);
        });
        if (!rows.length) modal.parts.list.appendChild(hub.el('div', 'fs-small text-muted', '[ No relay information yet ]'));
    }

    function open(ev) {
        var hub = global.NostrHub;
        if (!ev || !ev.id) return;
        if (!modal) build();
        var entries = hub.openSockets().slice(0, 40);
        var view = current = { ev: ev, checked: entries.map(function (e) { return canonical(e.url); }), refused: {}, probing: entries.length > 0 };
        modal.parts.again.disabled = isProtected(ev);
        modal.parts.note.textContent = view.probing ? '[ Checking connected relays... ]' : '[ No relay connected ]';
        modal.style.display = 'flex';
        draw();
        hub.query(entries, [{ ids: [ev.id], limit: 1 }], {
            timeoutMs: 5000,
            onEach: function (found, url) { if (found.id === ev.id) { record(ev.id, url); if (current === view) draw(); } }
        }).then(function () {
            view.probing = false;
            if (current !== view) return;
            draw();
            var n = relaysFor(ev.id).length;
            modal.parts.note.textContent = isProtected(ev)
                ? '[ Protected event (NIP-70): rebroadcast is disabled ]'
                : '[ Seen on ' + n + ' relay' + (n === 1 ? '' : 's') + '. REBROADCAST sends this same signed event to your relays. ]';
        });
    }

    function send() {
        var view = current;
        if (!view) return;
        var hub = global.NostrHub;
        modal.parts.again.disabled = true;
        modal.parts.note.textContent = '[ Rebroadcasting... ]';
        hub.ownRelays().then(function (own) {
            return rebroadcast(view.ev, hub.openSockets(own).map(function (e) { return e.socket; }));
        }).then(function (r) {
            if (r.error) global.alert('> ERROR: ' + r.error);
            else {
                r.refused.forEach(function (x) { view.refused[canonical(x.url)] = x.reason || 'refused'; });
                global.alert((r.held.length ? '> SUCCESS: ' : '> ERROR: ') + 'Event is on ' + r.held.length + ' of your relay' + (r.held.length === 1 ? '' : 's')
                    + (r.refused.length ? ', ' + r.refused.length + ' refused' : '') + (r.silent.length ? ', ' + r.silent.length + ' silent' : '') + '.');
            }
            if (current !== view) return;
            modal.parts.again.disabled = false;
            modal.parts.note.textContent = r.error ? '[ ' + r.error + ' ]' : '[ Rebroadcast finished ]';
            draw();
        });
    }

    function eventFor(id) {
        try { if (typeof eventsCache !== 'undefined' && eventsCache[id]) return eventsCache[id]; } catch (e) {}
        if (typeof global.findUserEvent === 'function') return global.findUserEvent(id);
        return null;
    }

    /* Every card with a [raw] button gets a [relays] button beside it. */
    function decorate(root) {
        if (!root || !root.querySelectorAll) return;
        root.querySelectorAll('button[onclick^="openRawModal("]').forEach(function (raw) {
            if (raw.hasAttribute('data-seen')) return;
            var m = /^openRawModal\('([0-9a-f]{64})'\)$/.exec(raw.getAttribute('onclick') || '');
            if (!m) return;
            raw.setAttribute('data-seen', '1');
            var b = global.NostrHub.button('[relays]', function (e) { e.stopPropagation(); open(eventFor(m[1])); }, 't-feed-btn text-success');
            b.title = 'Relays holding this event';
            raw.parentNode.insertBefore(b, raw.nextSibling);
        });
    }

    function install() {
        decorate(global.document);
        new global.MutationObserver(function (records) {
            for (var i = 0; i < records.length; i++) {
                var added = records[i].addedNodes;
                for (var j = 0; j < added.length; j++) if (added[j].nodeType === 1) decorate(added[j]);
            }
        }).observe(global.document.body, { childList: true, subtree: true });
    }

    var api = { record: record, relaysFor: relaysFor, isProtected: isProtected, bare: bare, summarize: summarize, rebroadcast: rebroadcast, open: open };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    global.NostrSeen = api;
    if (global.document && global.NostrHub) {
        global.NostrHub.watch(function (ev, url) { if (ev.kind !== 0 && ev.kind !== 3 && ev.kind !== 10002) record(ev.id, url); });
        global.NostrHub.ready(install);
    }
})(typeof window !== 'undefined' ? window : globalThis);
