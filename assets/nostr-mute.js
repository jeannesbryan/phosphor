/* NIP-51 mute list: pubkeys, words, hashtags and threads.

   Kind 10000 was already read on the profile page, but only the `p` tags were
   kept, and nothing on the timeline consulted the list. A muted account could
   still fill the feed. This module is the one definition of "does this event
   match my mute list", so every page can hide the same things.

   Private items in `.content` stay unread: Phosphor does not yet decrypt
   NIP-44 list payloads, and inventing a mute from ciphertext would hide the
   wrong notes.
*/
(function (global) {
    'use strict';

    var HEX64 = /^[0-9a-f]{64}$/;

    function empty() {
        return { pubkeys: [], words: [], hashtags: [], threads: [], event: null };
    }

    function uniq(list) {
        var seen = {};
        var out = [];
        (list || []).forEach(function (v) {
            if (!v || seen[v]) return;
            seen[v] = true;
            out.push(v);
        });
        return out;
    }

    function parse(ev) {
        var state = empty();
        if (!ev || ev.kind !== 10000) return state;
        state.event = ev;
        var tags = Array.isArray(ev.tags) ? ev.tags : [];
        for (var i = 0; i < tags.length; i++) {
            var t = tags[i];
            if (!Array.isArray(t) || typeof t[1] !== 'string' || !t[1]) continue;
            if (t[0] === 'p' && HEX64.test(t[1])) state.pubkeys.push(t[1]);
            else if (t[0] === 'word') state.words.push(String(t[1]).toLowerCase());
            else if (t[0] === 't') state.hashtags.push(String(t[1]).toLowerCase().replace(/^#/, ''));
            else if (t[0] === 'e' && HEX64.test(t[1])) state.threads.push(t[1]);
        }
        state.pubkeys = uniq(state.pubkeys);
        state.words = uniq(state.words);
        state.hashtags = uniq(state.hashtags);
        state.threads = uniq(state.threads);
        return state;
    }

    function eventHashtags(ev) {
        var out = [];
        var tags = (ev && Array.isArray(ev.tags)) ? ev.tags : [];
        for (var i = 0; i < tags.length; i++) {
            var t = tags[i];
            if (Array.isArray(t) && t[0] === 't' && typeof t[1] === 'string' && t[1]) {
                out.push(t[1].toLowerCase().replace(/^#/, ''));
            }
        }
        var content = ev && typeof ev.content === 'string' ? ev.content : '';
        content.replace(/#([A-Za-z0-9_]+)/g, function (_, tag) {
            out.push(tag.toLowerCase());
            return _;
        });
        return uniq(out);
    }

    function threadIds(ev) {
        var out = [];
        if (ev && typeof ev.id === 'string') out.push(ev.id);
        var tags = (ev && Array.isArray(ev.tags)) ? ev.tags : [];
        for (var i = 0; i < tags.length; i++) {
            var t = tags[i];
            if (Array.isArray(t) && t[0] === 'e' && typeof t[1] === 'string') out.push(t[1]);
        }
        return out;
    }

    function shouldHide(ev, state) {
        if (!ev || !state) return false;
        if (state.pubkeys && state.pubkeys.indexOf(ev.pubkey) !== -1) return true;
        var content = typeof ev.content === 'string' ? ev.content.toLowerCase() : '';
        var words = state.words || [];
        for (var i = 0; i < words.length; i++) {
            if (words[i] && content.indexOf(words[i]) !== -1) return true;
        }
        var tags = eventHashtags(ev);
        var mutedTags = state.hashtags || [];
        for (var j = 0; j < mutedTags.length; j++) {
            if (tags.indexOf(mutedTags[j]) !== -1) return true;
        }
        var threads = state.threads || [];
        var ids = threadIds(ev);
        for (var k = 0; k < threads.length; k++) {
            if (ids.indexOf(threads[k]) !== -1) return true;
        }
        return false;
    }

    function createStore() {
        var current = empty();
        return {
            absorb: function (ev, userPubkey) {
                if (!ev || ev.kind !== 10000 || !userPubkey || ev.pubkey !== userPubkey) {
                    return { accepted: false, changed: false, state: current };
                }
                if (current.event && global.NostrSets && !NostrSets.isNewer(ev, current.event)) {
                    return { accepted: false, changed: false, state: current };
                }
                if (current.event && !global.NostrSets) {
                    var a = Number(ev.created_at) || 0;
                    var b = Number(current.event.created_at) || 0;
                    if (a < b || (a === b && String(ev.id) > String(current.event.id))) {
                        return { accepted: false, changed: false, state: current };
                    }
                }
                current = parse(ev);
                return { accepted: true, changed: true, state: current };
            },
            state: function () { return current; },
            shouldHide: function (ev) { return shouldHide(ev, current); },
            reset: function () { current = empty(); }
        };
    }

    function hideRendered(doc, cache, prefixes) {
        if (!doc || !cache) return 0;
        prefixes = prefixes || ['post-', 'search-post-', 'reply-'];
        var removed = 0;
        Object.keys(cache).forEach(function (id) {
            var ev = cache[id];
            if (!session.shouldHide(ev)) return;
            prefixes.forEach(function (prefix) {
                var el = doc.getElementById(prefix + id);
                if (el) { el.remove(); removed++; }
            });
        });
        return removed;
    }

    var session = createStore();

    var api = {
        parse: parse,
        shouldHide: shouldHide,
        createStore: createStore,
        hideRendered: hideRendered,
        session: session
    };

    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    global.NostrMute = api;
})(typeof window !== 'undefined' ? window : globalThis);
