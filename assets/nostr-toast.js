/* Non-blocking notices in place of window.alert().

   Every page and several shared modules report through alert(), which freezes
   the tab until it is dismissed. Replacing that one function here turns all of
   them into terminal-style toasts without touching 200 call sites, and a page
   that fails to load this module still has the native alert.

   confirm() and prompt() are left alone: their callers need the answer before
   they continue. */
(function (global) {
    'use strict';

    var CARRY_KEY = 'phosphor_toast_carry';
    var MAX_VISIBLE = 4;

    function normalize(message) {
        var text = String(message === undefined || message === null ? '' : message).trim();
        text = text.replace(/\n{2,}/g, '\n');
        if (!text) return '';
        return text.charAt(0) === '>' ? text : '> ' + text;
    }

    function kindOf(text) {
        var head = String(text || '').replace(/^>\s*/, '').slice(0, 40).toUpperCase();
        if (/^(ERROR|FAILED|FAIL)\b/.test(head)) return 'danger';
        if (/^(WAIT|WARNING|WARN)\b/.test(head)) return 'warning';
        if (/SUCCESS|ZAP SENT|PUBLISHED|COPIED/.test(head)) return 'normal';
        return 'info';
    }

    /* A bolt11 invoice that could not be copied is the only way to pay, so it
       stays until the reader closes it. */
    function isSticky(text) {
        return /\bln(?:bc|tb|bcrt|tbs)[0-9a-z]{20,}/i.test(String(text || ''));
    }

    function durationOf(text) {
        if (isSticky(text)) return 0;
        var base = kindOf(text) === 'danger' ? 6000 : 3500;
        return Math.min(10000, base + Math.max(0, String(text).length - 60) * 40);
    }

    var CSS = '.ph-toasts{position:fixed;right:16px;bottom:16px;z-index:100001;display:flex;flex-direction:column;gap:8px;'
        + 'width:min(420px,calc(100vw - 32px));pointer-events:none;}'
        + '.ph-toast{display:flex;gap:10px;align-items:flex-start;padding:10px 12px;background:var(--bg-surface,#0a0a0a);'
        + 'border:1px solid var(--t-green,#00ff41);color:var(--t-green,#00ff41);font-family:var(--t-font,monospace);font-size:13px;'
        + 'line-height:1.45;box-shadow:0 0 15px rgba(0,0,0,.6);pointer-events:auto;animation:phToastIn .2s ease-out;}'
        + '.ph-toast.danger{border-color:var(--t-red,#ff003c);color:var(--t-red,#ff003c);}'
        + '.ph-toast.warning{border-color:var(--t-yellow,#ffcc00);color:var(--t-yellow,#ffcc00);}'
        + '.ph-toast.info{border-color:var(--t-cyan,#00d9ff);color:var(--t-cyan,#00d9ff);}'
        + '.ph-toast-text{flex:1;min-width:0;white-space:pre-wrap;overflow-wrap:anywhere;user-select:text;max-height:40vh;overflow-y:auto;}'
        + '.ph-toast-close{background:none;border:none;color:inherit;font:inherit;cursor:pointer;padding:0 2px;}'
        + '@keyframes phToastIn{from{transform:translateY(8px);opacity:0}to{transform:none;opacity:1}}'
        + '@media print{.ph-toasts{display:none}}';

    var host = null;
    var live = [];

    function ensureHost(doc) {
        if (host && host.parentNode) return host;
        var style = doc.createElement('style');
        style.textContent = CSS;
        (doc.head || doc.documentElement).appendChild(style);
        host = doc.createElement('div');
        host.className = 'ph-toasts';
        host.setAttribute('aria-live', 'polite');
        doc.body.appendChild(host);
        return host;
    }

    function dismiss(entry) {
        if (entry.timer) clearTimeout(entry.timer);
        if (entry.el.parentNode) entry.el.parentNode.removeChild(entry.el);
        live = live.filter(function (e) { return e !== entry; });
    }

    function arm(entry) {
        if (entry.timer) clearTimeout(entry.timer);
        var ms = durationOf(entry.text);
        entry.timer = ms ? setTimeout(function () { dismiss(entry); }, ms) : null;
    }

    function show(message) {
        var text = normalize(message);
        var doc = global.document;
        if (!text || !doc) return null;
        if (!doc.body) {
            doc.addEventListener('DOMContentLoaded', function () { show(text); });
            return null;
        }
        var same = live.filter(function (e) { return e.text === text; })[0];
        if (same) { same.at = Date.now(); arm(same); return same.el; }

        var box = ensureHost(doc);
        var kind = kindOf(text);
        var el = doc.createElement('div');
        el.className = 'ph-toast ' + kind;
        el.setAttribute('role', kind === 'danger' ? 'alert' : 'status');
        var body = doc.createElement('div');
        body.className = 'ph-toast-text';
        body.textContent = text;
        var close = doc.createElement('button');
        close.type = 'button';
        close.className = 'ph-toast-close';
        close.textContent = '[x]';
        close.setAttribute('aria-label', 'Dismiss');
        el.appendChild(body);
        el.appendChild(close);
        box.appendChild(el);

        var entry = { el: el, text: text, at: Date.now(), timer: null };
        close.addEventListener('click', function () { dismiss(entry); });
        el.addEventListener('mouseenter', function () { if (entry.timer) clearTimeout(entry.timer); });
        el.addEventListener('mouseleave', function () { arm(entry); });
        live.push(entry);
        while (live.length > MAX_VISIBLE) dismiss(live[0]);
        arm(entry);
        return el;
    }

    /* compose.html and activity.html announce success and navigate in the same
       breath. A notice younger than a moment is carried to the next page. */
    function install() {
        if (!global.document || typeof global.alert !== 'function' || global.__phToastInstalled) return;
        global.__phToastInstalled = true;
        global.alert = function (message) { show(message); };
        global.addEventListener('pagehide', function () {
            var fresh = live.filter(function (e) { return Date.now() - e.at < 1500 && !isSticky(e.text); })
                .map(function (e) { return e.text; });
            if (!fresh.length) return;
            try { global.sessionStorage.setItem(CARRY_KEY, JSON.stringify({ at: Date.now(), items: fresh })); } catch (e) {}
        });
        try {
            var raw = global.sessionStorage.getItem(CARRY_KEY);
            if (raw) {
                global.sessionStorage.removeItem(CARRY_KEY);
                var carried = JSON.parse(raw);
                if (carried && Date.now() - carried.at < 10000 && Array.isArray(carried.items)) carried.items.forEach(show);
            }
        } catch (e) {}
    }

    var api = { show: show, normalize: normalize, kindOf: kindOf, isSticky: isSticky, durationOf: durationOf };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    global.PhosphorToast = api;
    install();
})(typeof window !== 'undefined' ? window : globalThis);
