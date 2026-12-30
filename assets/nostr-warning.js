/* NIP-36 content warnings with the author's own reason.

   The timeline already hides a warned note and prints the reason. This module
   lets the composer write that reason, and applies the same hide-then-reveal
   on the other pages that draw notes. */
(function (global) {
    'use strict';

    var MAX_REASON = 80;

    function escapeHtml(str) {
        if (global.NostrCard && typeof global.NostrCard.escapeHtml === 'function') {
            return global.NostrCard.escapeHtml(str);
        }
        return String(str == null ? '' : str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function warningOf(ev) {
        if (global.NostrCard && typeof global.NostrCard.contentWarning === 'function') {
            return global.NostrCard.contentWarning(ev);
        }
        var isNSFW = false;
        var reason = 'NSFW';
        var tags = (ev && ev.tags) || [];
        for (var i = 0; i < tags.length; i++) {
            var t = tags[i];
            if (Array.isArray(t) && t[0] === 'content-warning') {
                isNSFW = true;
                if (t[1]) reason = t[1];
            }
        }
        return { isNSFW: isNSFW, reason: reason };
    }

    function cleanReason(text) {
        var r = String(text == null ? '' : text).replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim();
        if (!r) return 'NSFW';
        if (r.length > MAX_REASON) r = r.slice(0, MAX_REASON);
        return r;
    }

    function warningTag(on, reason) {
        if (!on) return null;
        return ['content-warning', cleanReason(reason)];
    }

    function attachTags(tags, on, reason) {
        var next = Array.isArray(tags) ? tags.filter(function (t) {
            return !(Array.isArray(t) && t[0] === 'content-warning');
        }) : [];
        var tag = warningTag(on, reason);
        if (tag) next.push(tag);
        return next;
    }

    function controlsIn(root) {
        if (!root || !root.querySelector) return null;
        var toggle = root.querySelector('.ph-cw-toggle') || root.querySelector('#nsfwToggle');
        var reason = root.querySelector('.ph-cw-reason') || root.querySelector('#cwReason');
        if (!toggle) return null;
        return { toggle: toggle, reason: reason };
    }

    function attach(ev, root) {
        if (!ev) return ev;
        var box = controlsIn(root || (global.document && global.document.getElementById('composerCard')) || global.document);
        if (!box) return ev;
        ev.tags = attachTags(ev.tags, !!box.toggle.checked, box.reason ? box.reason.value : '');
        return ev;
    }

    function reset(root) {
        var box = controlsIn(root);
        if (!box) return;
        box.toggle.checked = false;
        if (box.reason) {
            box.reason.value = '';
            box.reason.classList.add('hidden');
        }
    }

    function syncReason(box) {
        if (!box || !box.reason) return;
        box.reason.classList.toggle('hidden', !box.toggle.checked);
    }

    function wireBox(box) {
        if (!box || box.toggle.getAttribute('data-cw-wired')) return;
        box.toggle.setAttribute('data-cw-wired', '1');
        box.toggle.addEventListener('change', function () { syncReason(box); });
        syncReason(box);
    }

    function makeControls() {
        var wrap = global.document.createElement('div');
        wrap.className = 'ph-cw mt-2';
        wrap.innerHTML = '<label class="t-checkbox-label m-0" title="Hide this note until the reader opens it">'
            + '<input type="checkbox" class="ph-cw-toggle">'
            + '<span class="t-checkmark"></span> CONTENT_WARNING'
            + '</label>'
            + '<input type="text" class="t-input ph-cw-reason hidden" maxlength="' + MAX_REASON + '" placeholder="Reason readers will see, e.g. spoilers">';
        return wrap;
    }

    function installInto(host, before) {
        if (!host || host.querySelector('.ph-cw') || host.querySelector('#nsfwToggle')) return;
        var wrap = makeControls();
        if (before && before.parentNode === host) host.insertBefore(wrap, before);
        else host.appendChild(wrap);
        wireBox(controlsIn(wrap));
    }

    function install() {
        var doc = global.document;
        if (!doc) return;

        var composer = doc.getElementById('composerCard');
        if (composer) {
            var existing = doc.getElementById('nsfwToggle');
            if (existing && !doc.getElementById('cwReason')) {
                var reason = doc.createElement('input');
                reason.type = 'text';
                reason.id = 'cwReason';
                reason.className = 't-input hidden';
                reason.maxLength = MAX_REASON;
                reason.placeholder = 'Reason readers will see, e.g. spoilers';
                var row = existing.closest('.d-flex') || existing.parentNode.parentNode;
                if (row && row.parentNode) row.parentNode.insertBefore(reason, row.nextSibling);
            }
            wireBox(controlsIn(composer));
        }

        var reply = doc.getElementById('replyComposer');
        if (reply) {
            var replyHost = reply.querySelector('[style*="flex: 1"]') || reply;
            var replyBtnRow = reply.querySelector('.d-flex.justify-content-end') || reply.querySelector('#sendReplyBtn');
            installInto(replyHost, replyBtnRow && replyBtnRow.parentNode === replyHost ? replyBtnRow : null);
        }

        var quote = doc.getElementById('quoteModal');
        if (quote) {
            var quoteHost = quote.querySelector('.t-modal-content') || quote;
            var quoteArea = doc.getElementById('quoteContentInput');
            installInto(quoteHost, quoteArea && quoteArea.nextSibling);
            if (!quote.getAttribute('data-cw-watch')) {
                quote.setAttribute('data-cw-watch', '1');
                var seen = quote.style.display;
                setInterval(function () {
                    if (quote.style.display === 'flex' && seen !== 'flex') reset(quote);
                    seen = quote.style.display;
                }, 250);
            }
        }

        var editor = doc.getElementById('editorContainer');
        if (editor && doc.getElementById('articleContent')) {
            var publishRow = editor.querySelector('.d-flex.justify-content-end');
            installInto(editor, publishRow);
        }
    }

    function conceal(root, ev) {
        if (!root || !ev) return;
        var warning = warningOf(ev);
        if (!warning.isNSFW) return;
        if (root.querySelector && (root.querySelector('.ph-cw-badge') || (root.innerHTML && root.innerHTML.indexOf('CONTENT_WARNING') !== -1))) {
            return;
        }

        var badge = global.document.createElement('div');
        badge.className = 't-badge text-success mb-2 ph-cw-badge';
        badge.textContent = '> CONTENT_WARNING: ' + warning.reason;

        var header = root.querySelector('.t-feed-header') || root.querySelector('h1') || root.querySelector('.d-flex.align-items-center');
        if (header && header.parentNode) header.parentNode.insertBefore(badge, header.nextSibling);
        else root.insertBefore(badge, root.firstChild);

        var nodes = root.querySelectorAll('.t-feed-content, .t-media-item, .t-media-grid, .yt-embed, .article-body, pre.t-code, .fs-4, h1');
        Array.prototype.forEach.call(nodes, function (el) {
            if (el.closest && el.closest('.t-quote-holder')) return;
            el.classList.add('t-spoiler');
        });
    }

    var api = {
        cleanReason: cleanReason,
        warningTag: warningTag,
        attachTags: attachTags,
        attach: attach,
        reset: reset,
        conceal: conceal,
        install: install,
        warningOf: warningOf,
        escapeHtml: escapeHtml
    };

    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    global.NostrWarning = api;
    if (global.document) {
        if (global.document.readyState === 'loading') global.document.addEventListener('DOMContentLoaded', install);
        else install();
    }
})(typeof window !== 'undefined' ? window : globalThis);
