/* NIP-19 pointers in URLs, search, and share links.

   Profile and thread pages used to accept only 64-character hex. A pasted
   npub, note or nevent is the form other clients and people actually copy,
   so this module turns either form into the hex the rest of Phosphor already
   uses, and builds the share URL back out as npub / nevent. */
(function (global) {
    'use strict';

    var HEX64 = /^[0-9a-f]{64}$/i;

    function strip(raw) {
        var s = String(raw == null ? '' : raw).trim();
        if (s.indexOf('nostr:') === 0) s = s.slice(6);
        return s;
    }

    function decode(raw) {
        var s = strip(raw);
        if (!s) return null;
        if (HEX64.test(s)) return { type: 'hex', hex: s.toLowerCase() };
        if (global.NostrNote && typeof global.NostrNote.nip19Decode === 'function') {
            var d = global.NostrNote.nip19Decode(s);
            if (d) return d;
        }
        if (global.NostrNip27 && typeof global.NostrNip27.parseRef === 'function') {
            var ref = global.NostrNip27.parseRef('nostr:' + s);
            if (!ref) return null;
            if (ref.type === 'profile') return { type: 'npub', pubkey: ref.pubkey };
            if (ref.type === 'note') return { type: 'note', id: ref.id, author: ref.author, kind: ref.kind };
            if (ref.type === 'article') return { type: 'naddr', identifier: ref.identifier, author: ref.pubkey, kind: ref.kind };
        }
        return null;
    }

    function pubkeyOf(raw) {
        var d = decode(raw);
        if (!d) return null;
        if (d.type === 'hex') return d.hex;
        if (d.type === 'npub' || d.type === 'nprofile') return d.pubkey || null;
        return null;
    }

    function eventIdOf(raw) {
        var d = decode(raw);
        if (!d) return null;
        if (d.type === 'hex') return d.hex;
        if (d.type === 'note' || d.type === 'nevent') return d.id || null;
        return null;
    }

    function pageFor(raw) {
        var s = strip(raw);
        if (!s) return null;
        if (global.NostrNote && typeof global.NostrNote.nip19PageUrl === 'function' && !HEX64.test(s)) {
            var url = global.NostrNote.nip19PageUrl(s);
            if (url) return url;
        }
        var d = decode(s);
        if (!d) return null;
        if (d.type === 'npub' || d.type === 'nprofile') return 'profile.html?pubkey=' + encodeURIComponent(npubOf(d.pubkey) || d.pubkey);
        if (d.type === 'note' || d.type === 'nevent') {
            if (d.kind === 30023) return 'notes.html?id=' + encodeURIComponent(d.id);
            return 'thread.html?id=' + encodeURIComponent(neventOf(d.id, d.author, d.kind) || d.id);
        }
        if (d.type === 'naddr') {
            return 'notes.html?d=' + encodeURIComponent(d.identifier || '') + '&author=' + encodeURIComponent(npubOf(d.author) || d.author || '');
        }
        return null;
    }

    function npubOf(hex) {
        if (global.NostrNote && typeof global.NostrNote.npubEncode === 'function') return global.NostrNote.npubEncode(hex);
        return null;
    }

    function neventOf(id, author, kind) {
        if (global.NostrNote && typeof global.NostrNote.neventEncode === 'function') {
            return global.NostrNote.neventEncode({ id: id, author: author || null, kind: kind });
        }
        return null;
    }

    function originOf() {
        try { return global.location.origin + global.location.pathname.replace(/\/[^\/]*$/, '/'); }
        catch (e) { return ''; }
    }

    function profileUrl(hex) {
        var id = npubOf(hex) || hex;
        return originOf() + 'profile.html?pubkey=' + encodeURIComponent(id);
    }

    function threadUrl(id, author, kind) {
        var token = neventOf(id, author, kind) || id;
        return originOf() + 'thread.html?id=' + encodeURIComponent(token);
    }

    function articleUrl(dTag, author) {
        return originOf() + 'notes.html?d=' + encodeURIComponent(dTag || '') + '&author=' + encodeURIComponent(npubOf(author) || author || '');
    }

    var api = {
        strip: strip,
        decode: decode,
        pubkeyOf: pubkeyOf,
        eventIdOf: eventIdOf,
        pageFor: pageFor,
        npubOf: npubOf,
        neventOf: neventOf,
        profileUrl: profileUrl,
        threadUrl: threadUrl,
        articleUrl: articleUrl
    };

    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    global.NostrPointer = api;
})(typeof window !== 'undefined' ? window : globalThis);
