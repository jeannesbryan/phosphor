/* NIP-51 lists & sets, plus NIP-67 EOSE completeness hints on list gates.

   History of two real bugs this module fixes:

   1. Set collision (kind 30003): kind 30003 is ADDRESSABLE, so its `d` tag names
      the set (bookmark, liked-songs, liked-albums). bookmark.html originally ignored
      `d`, so a newer liked-songs set with no e-tags wiped the screen to "empty".
   2. Cross-client bookmarks (kind 10003 vs 30003): NIP-51 defines kind 10003 as the
      uncategorized global bookmark list (used by Damus, Amethyst, Primal, Habla) and
      kind 30003 as named bookmark sets. Phosphor originally wrote to 30003/bookmark,
      making bookmarks invisible in other clients and vice versa.

   Migration rule (zero data loss, zero zombie bookmarks):
   - Read BOTH kind 10003 and legacy kind 30003 (`d=bookmark`).
   - Write new edits to kind 10003 (no `d` tag), keeping all other tags (`a`, `t`, `r`,
     relay hints) and encrypted `.content` intact, with `created_at` strictly past both
     previous events.
   - When only 30003 exists, display it and seed the first 10003 edit from it.
   - When both exist and 30003 is newer (written by an older Phosphor tab), merge both.
   - When 10003 is newer, 10003 is authoritative so unbookmarked items in stale 30003
     events on relays never resurrect.
*/
(function (global) {
    'use strict';

    var KIND_BOOKMARKS = 10003;
    var KIND_BOOKMARK_SET = 30003;
    var KIND_PINS = 10001;
    var KIND_MUTE = 10000;
    var DEFAULT_SET = 'bookmark';
    var HEX64 = /^[0-9a-f]{64}$/;

    /* The set name a kind 30003 event belongs to, or null when not a set. */
    function setName(ev) {
        if (!ev || ev.kind !== KIND_BOOKMARK_SET) return null;
        var tags = Array.isArray(ev.tags) ? ev.tags : [];
        for (var i = 0; i < tags.length; i++) {
            var t = tags[i];
            if (Array.isArray(t) && t[0] === 'd') {
                var v = typeof t[1] === 'string' ? t[1].trim() : '';
                return v || DEFAULT_SET;
            }
        }
        return DEFAULT_SET;
    }

    function belongsTo(ev, wanted) {
        var name = setName(ev);
        if (name === null) return false;
        return name === (wanted || DEFAULT_SET);
    }

    /* True for either the standard NIP-51 bookmark list (kind 10003) or Phosphor's
       legacy bookmark set (kind 30003 with d="bookmark" or omitted). */
    function isBookmarkList(ev) {
        if (!ev) return false;
        if (ev.kind === KIND_BOOKMARKS) return true;
        return belongsTo(ev, DEFAULT_SET);
    }

    /* The newest event for a given 30003 set. */
    function newestOf(events, wanted) {
        var best = null;
        (events || []).forEach(function (ev) {
            if (!belongsTo(ev, wanted)) return;
            if (!best || Number(ev.created_at) > Number(best.created_at)) best = ev;
        });
        return best;
    }

    /* Every set name present in a set of events, for a picker later. */
    function names(events) {
        var seen = {};
        (events || []).forEach(function (ev) {
            var n = setName(ev);
            if (n) seen[n] = true;
        });
        return Object.keys(seen).sort();
    }

    /* The e-tags of one event, which is the bookmarked note/event id list. */
    function bookmarkedIds(ev) {
        var out = [];
        var tags = (ev && Array.isArray(ev.tags)) ? ev.tags : [];
        for (var i = 0; i < tags.length; i++) {
            var t = tags[i];
            if (Array.isArray(t) && t[0] === 'e' && typeof t[1] === 'string' && t[1]) out.push(t[1]);
        }
        return out;
    }

    /* NIP-51 pin list: kind 10001, `e` tags of the notes shown on a profile. */
    function pinnedIds(ev) {
        if (!ev || ev.kind !== KIND_PINS) return [];
        return bookmarkedIds(ev);
    }

    /* NIP-51 `a` tags on bookmark lists (`30023:<pubkey>:<d>`), used by long-form
       clients (Habla, Yakihonne, Damus) to bookmark replaceable articles. */
    function bookmarkedAddresses(ev) {
        var out = [];
        var seen = {};
        var tags = (ev && Array.isArray(ev.tags)) ? ev.tags : [];
        for (var i = 0; i < tags.length; i++) {
            var t = tags[i];
            if (!Array.isArray(t) || t[0] !== 'a' || typeof t[1] !== 'string') continue;
            var raw = t[1];
            if (seen[raw]) continue;
            var first = raw.indexOf(':');
            var second = first === -1 ? -1 : raw.indexOf(':', first + 1);
            if (first === -1 || second === -1) continue;
            var kind = parseInt(raw.slice(0, first), 10);
            var pubkey = raw.slice(first + 1, second);
            var d = raw.slice(second + 1);
            if (kind !== 30023 || !HEX64.test(pubkey) || !d) continue;
            seen[raw] = true;
            out.push({ kind: kind, pubkey: pubkey, d: d, raw: raw });
        }
        return out;
    }

    /* NIP-01 replaceable rule: the newer created_at wins; on a tie the LOWER id
       wins. Pages used `>=`, so whichever copy arrived last took over. */
    function isNewer(candidate, current) {
        if (!candidate) return false;
        if (!current) return true;
        var a = Number(candidate.created_at), b = Number(current.created_at);
        if (a !== b) return a > b;
        return String(candidate.id) < String(current.id);
    }

    function cloneTagsWithoutD(tags) {
        var out = [];
        (Array.isArray(tags) ? tags : []).forEach(function (t) {
            if (!Array.isArray(t) || t[0] === 'd') return;
            out.push(t.slice());
        });
        return out;
    }

    /* Combine standard kind 10003 and legacy kind 30003/bookmark into one effective
       kind 10003 view. Strips `d` so a migrated 10003 never carries an addressable tag. */
    function mergeBookmarkLists(ev10003, ev30003) {
        if (!ev10003 && !ev30003) return null;
        if (ev10003 && !ev30003) {
            return {
                kind: KIND_BOOKMARKS,
                id: ev10003.id || '',
                created_at: Number(ev10003.created_at) || 0,
                content: typeof ev10003.content === 'string' ? ev10003.content : '',
                tags: cloneTagsWithoutD(ev10003.tags)
            };
        }
        if (!ev10003 && ev30003) {
            return {
                kind: KIND_BOOKMARKS,
                id: ev30003.id || '',
                created_at: Number(ev30003.created_at) || 0,
                content: typeof ev30003.content === 'string' ? ev30003.content : '',
                tags: cloneTagsWithoutD(ev30003.tags)
            };
        }
        /* Both exist: if 10003 is newer (or wins tie), 10003 is authoritative so
           items removed after migration do not come back from stale 30003 events.
           Only when 30003 is strictly newer (edited in an older Phosphor build) do
           we union missing entries on top of 10003. */
        if (!isNewer(ev30003, ev10003)) {
            return {
                kind: KIND_BOOKMARKS,
                id: ev10003.id || '',
                created_at: Math.max(Number(ev10003.created_at) || 0, Number(ev30003.created_at) || 0),
                content: typeof ev10003.content === 'string' ? ev10003.content : '',
                tags: cloneTagsWithoutD(ev10003.tags)
            };
        }
        var merged = cloneTagsWithoutD(ev10003.tags);
        var seen = {};
        merged.forEach(function (t) { if (t.length >= 2) seen[t[0] + '\u0000' + t[1]] = true; });
        cloneTagsWithoutD(ev30003.tags).forEach(function (t) {
            if (t.length < 2) return;
            var key = t[0] + '\u0000' + t[1];
            if (!seen[key]) { seen[key] = true; merged.push(t); }
        });
        return {
            kind: KIND_BOOKMARKS,
            id: ev10003.id || ev30003.id || '',
            created_at: Math.max(Number(ev10003.created_at) || 0, Number(ev30003.created_at) || 0),
            content: (typeof ev10003.content === 'string' && ev10003.content)
                ? ev10003.content
                : (typeof ev30003.content === 'string' ? ev30003.content : ''),
            tags: merged
        };
    }

    /* The next version of a list (kind 3, 10000, 10003, 30003...) with one item added
       or removed. Every other tag of the previous version is kept as it was
       (relay hints, petnames, `t`/`word`/`a` entries a page does not show), and
       so is `content`: NIP-51 private items live there encrypted (NIP-44/NIP-04).

         opts = { kind, d, tag, value, add, now }
       `d` (addressable lists) replaces any `d` tag of the previous version.
       `add` true adds, false removes; omitted toggles. */
    function editList(prev, opts) {
        opts = opts || {};
        var prevTags = (prev && Array.isArray(prev.tags)) ? prev.tags : [];
        var present = prevTags.some(function (t) { return Array.isArray(t) && t[0] === opts.tag && t[1] === opts.value; });
        var add = typeof opts.add === 'boolean' ? opts.add : !present;
        var tags = [];
        var hasD = typeof opts.d === 'string';
        if (hasD) tags.push(['d', opts.d]);
        prevTags.forEach(function (t) {
            if (!Array.isArray(t)) return;
            if (hasD && t[0] === 'd') return;
            if (opts.kind === KIND_BOOKMARKS && t[0] === 'd') return;
            if (t[0] === opts.tag && t[1] === opts.value) return;
            tags.push(t.slice());
        });
        if (add) tags.push([opts.tag, opts.value]);
        var nowSec = Math.floor((opts.now || Date.now()) / 1000);
        var prevAt = prev ? Number(prev.created_at) || 0 : 0;
        return {
            kind: opts.kind,
            created_at: Math.max(nowSec, prevAt + 1),
            tags: tags,
            content: (prev && typeof prev.content === 'string') ? prev.content : '',
            added: add
        };
    }

    /* Per-page bookmark holder tracking both NIP-51 kind 10003 and legacy 30003/bookmark. */
    function createBookmarkStore() {
        var ev10003 = null;
        var ev30003 = null;
        var lastKey = '';

        function signatureOf(eff) {
            if (!eff) return '';
            return eff.tags.map(function (t) { return t[0] + ':' + (t[1] || ''); }).join('|') + '#' + eff.content;
        }

        function current() {
            return mergeBookmarkLists(ev10003, ev30003);
        }

        return {
            absorb: function (ev, userPubkey) {
                if (!ev || !userPubkey || ev.pubkey !== userPubkey || !isBookmarkList(ev)) {
                    return { accepted: false, changed: false, sameStamp: false };
                }
                if (ev.kind === KIND_BOOKMARKS) {
                    var same10003 = !!(ev10003 && Number(ev.created_at) === Number(ev10003.created_at));
                    if (!isNewer(ev, ev10003)) return { accepted: false, changed: false, sameStamp: same10003 };
                    ev10003 = ev;
                } else {
                    var same30003 = !!(ev30003 && Number(ev.created_at) === Number(ev30003.created_at));
                    if (!isNewer(ev, ev30003)) return { accepted: false, changed: false, sameStamp: same30003 };
                    ev30003 = ev;
                }
                var eff = current();
                var nextKey = signatureOf(eff);
                var changed = nextKey !== lastKey || (eff !== null && lastKey === '');
                lastKey = nextKey;
                return {
                    accepted: true,
                    changed: changed,
                    sameStamp: false,
                    ids: bookmarkedIds(eff),
                    addresses: bookmarkedAddresses(eff),
                    current: eff
                };
            },
            edit: function (opts) {
                opts = opts || {};
                var base = current();
                var maxPrev = Math.max(
                    ev10003 ? Number(ev10003.created_at) || 0 : 0,
                    ev30003 ? Number(ev30003.created_at) || 0 : 0
                );
                if (base && maxPrev > base.created_at) base.created_at = maxPrev;
                return editList(base, {
                    kind: KIND_BOOKMARKS,
                    tag: opts.tag || 'e',
                    value: opts.value,
                    add: opts.add,
                    now: opts.now
                });
            },
            commit: function (signedEvent) {
                if (signedEvent && signedEvent.kind === KIND_BOOKMARKS) {
                    ev10003 = signedEvent;
                    lastKey = signatureOf(current());
                }
            },
            current: current,
            ids: function () { return bookmarkedIds(current()); },
            addresses: function () { return bookmarkedAddresses(current()); },
            reset: function () { ev10003 = null; ev30003 = null; lastKey = ''; }
        };
    }

    /* NIP-67: optional 3rd element on EOSE `["EOSE", subId, ["finish"|"more"|"auth"]]`.
       Unknown hint strings MUST be ignored without error. */
    function parseEoseHints(hints) {
        var out = { finish: false, more: false, auth: false, present: Array.isArray(hints) };
        if (!out.present) return out;
        for (var i = 0; i < hints.length; i++) {
            if (hints[i] === 'finish') out.finish = true;
            else if (hints[i] === 'more') out.more = true;
            else if (hints[i] === 'auth') out.auth = true;
        }
        return out;
    }

    /* Has the user's own list been read from at least one relay?

       NIP-67 integration:
       - `["EOSE", sub, ["auth", ...]]` means the relay withheld stored events until
         NIP-42 AUTH completes. Opening the gate on an auth-gated empty EOSE would let
         the user overwrite a protected list, so we mark `authPending` instead of
         `loaded` until either an unauthenticated/post-AUTH EOSE arrives or `mark()`
         is called (still bounded by `fallbackMs` so nothing deadlocks).
       - `["EOSE", sub, ["finish"]]` records definitive completeness (`isComplete`). */
    var SUB_LISTS = [
        ['my-bookmarks', ['bookmarks']], ['my-bkmrk', ['bookmarks']],
        ['my-contacts', ['contacts']], ['my-mute', ['mutes']],
        ['my-pins', ['pins']], ['target-pins', ['pins']],
        ['my-data', ['bookmarks', 'contacts', 'mutes']]
    ];
    function createGate(opts) {
        opts = opts || {};
        var now = opts.now || function () { return Date.now(); };
        var started = now();
        var fallbackMs = typeof opts.fallbackMs === 'number' ? opts.fallbackMs : 15000;
        var loaded = {};
        var complete = {};
        var authPending = {};
        return {
            mark: function (name) { loaded[name] = true; authPending[name] = false; },
            eose: function (subId, hints) {
                var id = String(subId || '');
                var h = parseEoseHints(hints);
                SUB_LISTS.forEach(function (entry) {
                    if (id.indexOf(entry[0]) !== 0) return;
                    entry[1].forEach(function (n) {
                        if (h.auth && !loaded[n]) {
                            authPending[n] = true;
                            return;
                        }
                        loaded[n] = true;
                        authPending[n] = false;
                        if (h.finish) complete[n] = true;
                    });
                });
            },
            ready: function (name) { return loaded[name] === true || (now() - started) >= fallbackMs; },
            isComplete: function (name) { return complete[name] === true; },
            needsAuth: function (name) { return loaded[name] !== true && authPending[name] === true; },
            restart: function () { started = now(); loaded = {}; complete = {}; authPending = {}; }
        };
    }

    var api = {
        KIND_BOOKMARKS: KIND_BOOKMARKS,
        KIND_BOOKMARK_SET: KIND_BOOKMARK_SET,
        KIND_PINS: KIND_PINS,
        KIND_MUTE: KIND_MUTE,
        pinnedIds: pinnedIds,
        DEFAULT_SET: DEFAULT_SET,
        setName: setName,
        belongsTo: belongsTo,
        isBookmarkList: isBookmarkList,
        newestOf: newestOf,
        names: names,
        bookmarkedIds: bookmarkedIds,
        bookmarkedAddresses: bookmarkedAddresses,
        isNewer: isNewer,
        mergeBookmarkLists: mergeBookmarkLists,
        editList: editList,
        createBookmarkStore: createBookmarkStore,
        parseEoseHints: parseEoseHints,
        createGate: createGate,
        gate: createGate()
    };

    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    global.NostrSets = api;
})(typeof window !== 'undefined' ? window : globalThis);
