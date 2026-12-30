/* Card actions that used to live only on the profile page: mute an author
   or a thread, delete your own note, and share a note or profile.

   Buttons are added to every .t-feed-actions row, so each page does not need
   its own copy. On a phone they fold into [...] with the other secondary
   actions. */
(function (global) {
    'use strict';

    var HEX64 = /^[0-9a-f]{64}$/;

    function me() {
        try { return global.localStorage.getItem('phosphor_pubkey'); } catch (e) { return null; }
    }

    function sockets() {
        if (global.NostrHub && global.NostrHub.openSockets) {
            return global.NostrHub.openSockets().map(function (e) { return e.socket; });
        }
        return [];
    }

    function cardId(row) {
        var card = row.closest('.t-feed-card, .t-card, [id^="post-"], [id^="reply-"], [id^="branch-"]');
        if (!card) return null;
        var id = card.id || '';
        var m = /^(?:post-|reply-|branch-|search-post-|notif-)?([0-9a-f]{64})$/.exec(id);
        if (m) return m[1];
        var link = row.querySelector('a[href*="thread.html?id="]');
        if (link) {
            var q = /[?&]id=([0-9a-f]{64})/.exec(link.getAttribute('href') || '');
            if (q) return q[1];
        }
        var like = row.querySelector('[onclick*="likeEvent("]');
        if (like) {
            var n = /likeEvent\('([0-9a-f]{64})'\)/.exec(like.getAttribute('onclick') || '');
            if (n) return n[1];
        }
        return null;
    }

    function cardAuthor(row, id) {
        var card = row.closest('.t-feed-card, .t-card') || row.parentNode;
        if (card && card.dataset && HEX64.test(card.dataset.author || '')) return card.dataset.author;
        var a = card && card.querySelector('a[href*="profile.html?pubkey="]');
        if (a) {
            var href = a.getAttribute('href') || '';
            var q = /[?&]pubkey=([^&]+)/.exec(href);
            if (q && global.NostrPointer) return global.NostrPointer.pubkeyOf(decodeURIComponent(q[1]));
            if (q && HEX64.test(q[1])) return q[1];
        }
        return null;
    }

    function publish(signed, verb) {
        if (!global.NostrRelay || typeof global.NostrRelay.broadcast !== 'function') {
            return Promise.resolve({ ok: false });
        }
        return global.NostrRelay.broadcast(sockets(), signed, { verb: verb, timeoutMs: 8000 });
    }

    function mute(tag, value, add) {
        var pubkey = me();
        if (!pubkey || !global.nostr || !global.NostrSets) {
            if (global.alert) global.alert('> ERROR: Not logged in!');
            return Promise.resolve();
        }
        var prev = global.NostrMute && global.NostrMute.session.state().event;
        var next = global.NostrSets.editList(prev, { kind: 10000, tag: tag, value: value, add: add });
        var raw = { kind: 10000, created_at: next.created_at, tags: next.tags, content: next.content, pubkey: pubkey };
        return Promise.resolve(global.nostr.signEvent(raw)).then(function (signed) {
            if (global.NostrMute) global.NostrMute.session.absorb(signed, pubkey);
            return publish(signed, 'Mute list').then(function (r) {
                if (r && r.ok && global.NostrMute) {
                    global.NostrMute.hideRendered(global.document, {}, ['post-', 'search-post-', 'reply-', 'branch-']);
                    var card = global.document.getElementById('post-' + value) || global.document.getElementById('reply-' + value);
                    if (card && tag === 'e') card.remove();
                    if (tag === 'p') {
                        global.document.querySelectorAll('[data-author="' + value + '"]').forEach(function (el) { el.remove(); });
                    }
                }
                return r;
            });
        }).catch(function () {
            if (global.alert) global.alert('> ERROR: Failed to update the mute list.');
        });
    }

    function deleteNote(id) {
        var pubkey = me();
        if (!pubkey || !global.nostr) {
            if (global.alert) global.alert('> ERROR: Not logged in!');
            return;
        }
        if (!global.confirm('> Delete this note from the relays?')) return;
        var raw = { kind: 5, created_at: Math.floor(Date.now() / 1000), tags: [['e', id]], content: 'Deleted by user', pubkey: pubkey };
        Promise.resolve(global.nostr.signEvent(raw)).then(function (signed) {
            return publish(signed, 'Deletion').then(function (r) {
                if (!r || !r.ok) return;
                ['post-', 'reply-', 'branch-', 'search-post-'].forEach(function (p) {
                    var el = global.document.getElementById(p + id);
                    if (el) el.remove();
                });
            });
        }).catch(function () {
            if (global.alert) global.alert('> ERROR: Failed to delete the note.');
        });
    }

    function share(opts) {
        var url = opts.url;
        var title = opts.title || 'Phosphor';
        var text = opts.text || '';
        if (global.navigator && typeof global.navigator.share === 'function') {
            return global.navigator.share({ title: title, text: text, url: url }).catch(function () {});
        }
        if (global.navigator && global.navigator.clipboard) {
            return global.navigator.clipboard.writeText(url).then(function () {
                if (global.alert) global.alert('> SUCCESS: Link copied to clipboard!\n\n' + url);
            });
        }
        if (global.alert) global.alert(url);
    }

    function shareNote(id, author) {
        var url = global.NostrPointer ? global.NostrPointer.threadUrl(id, author) : (global.location.origin + '/thread.html?id=' + id);
        return share({ url: url, title: 'Phosphor note', text: '' });
    }

    function button(label, title, onclick) {
        var b = global.document.createElement('button');
        b.type = 'button';
        b.className = 't-feed-btn text-success';
        b.title = title;
        b.textContent = label;
        b.setAttribute('onclick', onclick);
        return b;
    }

    function decorate(row) {
        if (!row || row.__phActions) return;
        var id = cardId(row);
        if (!id) return;
        row.__phActions = true;
        var author = cardAuthor(row, id);
        var mine = me();
        if (!row.querySelector('[data-ph-share]')) {
            var shareBtn = button('[share]', 'Share this note', 'shareNote(\'' + id + '\'' + (author ? ',\'' + author + '\'' : '') + ')');
            shareBtn.setAttribute('data-ph-share', '1');
            row.appendChild(shareBtn);
        }
        if (mine && author && author !== mine && !row.querySelector('[data-ph-mute]')) {
            var muteBtn = button('[mute]', 'Mute this account', 'muteFromCard(\'' + author + '\')');
            muteBtn.setAttribute('data-ph-mute', '1');
            row.appendChild(muteBtn);
            var threadBtn = button('[mute thread]', 'Mute this thread', 'muteThreadFromCard(\'' + id + '\')');
            threadBtn.setAttribute('data-ph-mute', '1');
            row.appendChild(threadBtn);
        }
        if (mine && author === mine && !row.querySelector('[data-ph-delete]')) {
            var del = button('[delete]', 'Delete this note', 'deleteNote(\'' + id + '\')');
            del.setAttribute('data-ph-delete', '1');
            del.classList.add('edit-btn', 'edit-btn-' + mine);
            row.appendChild(del);
        }
    }

    function scan(root) {
        (root || global.document).querySelectorAll('.t-feed-actions').forEach(decorate);
    }

    function install() {
        if (!global.document) return;
        global.shareNote = shareNote;
        global.muteFromCard = function (pubkey) { mute('p', pubkey, true); };
        global.muteThreadFromCard = function (id) { mute('e', id, true); };
        global.deleteNote = deleteNote;
        global.shareProfile = function (hex) {
            var url = global.NostrPointer ? global.NostrPointer.profileUrl(hex) : global.location.href;
            return share({ url: url, title: 'Phosphor profile' });
        };
        scan(global.document);
        new global.MutationObserver(function (rs) {
            rs.forEach(function (r) {
                Array.prototype.forEach.call(r.addedNodes, function (n) {
                    if (n.nodeType !== 1) return;
                    if (n.classList && n.classList.contains('t-feed-actions')) decorate(n);
                    else if (n.querySelectorAll) scan(n);
                });
            });
        }).observe(global.document.body, { childList: true, subtree: true });
        takeSharedText();
    }

    function takeSharedText() {
        var params;
        try { params = new URLSearchParams(global.location.search); } catch (e) { return; }
        if (params.get('share') !== '1' && !params.get('text') && !params.get('url') && !params.get('title')) return;
        var bits = [params.get('title'), params.get('text'), params.get('url')].filter(Boolean);
        if (!bits.length) return;
        var field = global.document.getElementById('postContentInput');
        if (!field) return;
        if (!field.value) field.value = bits.join('\n');
        var card = global.document.getElementById('composerCard');
        if (card) card.classList.remove('hidden');
        try { field.focus(); } catch (e) {}
    }

    var api = { cardId: cardId, decorate: decorate, install: install };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    global.NostrActions = api;
    if (global.document) {
        if (global.NostrHub && global.NostrHub.ready) global.NostrHub.ready(install);
        else if (global.document.readyState === 'loading') global.document.addEventListener('DOMContentLoaded', install);
        else install();
    }
})(typeof window !== 'undefined' ? window : globalThis);
