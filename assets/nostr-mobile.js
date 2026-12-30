/* Phone layout and PWA behaviour.

   Everything visual here applies only on a touch device with a small screen
   (class `ph-mobile` on <html>). A laptop, even with a narrow window, keeps
   the original layout. The few behaviours shared by both are note drafts, the
   fallback for [ BACK ], and the update and install prompts. */
(function (global) {
    'use strict';

    var QUERY = '(pointer: coarse) and (max-width: 768px), (pointer: coarse) and (max-height: 500px)';
    var RELAY_BUDGET = 14;
    var DRAFT_PREFIX = 'phosphor_draft_v1:';
    var DRAFT_MAX_AGE = 14 * 86400000;
    var PULL_AT = 70;

    // ------------------------------------------------------------ pure rules
    /* Secondary card actions go behind [...]. Returns the menu label or null. */
    function secondaryLabel(info) {
        var on = String(info.onclick || ''), href = String(info.href || ''), text = String(info.text || '').trim();
        if (/^toggleBookmark\(/.test(on)) return /saved/.test(text) ? 'Remove bookmark' : 'Bookmark';
        if (/^openQuoteModal\(/.test(on)) return /^\[q\]/.test(text) ? 'Quote' : null;
        if (/^openRawModal\(/.test(on)) return 'View raw event';
        if (text === '[relays]') return 'Relays holding this';
        if (/^openReportModal\(/.test(on)) return /reported/.test(text) ? 'Already reported' : 'Report';
        if (/^copy(Thread|Reply|Article|ArticleFeed)Link\(/.test(on)) return 'Copy link';
        if (/^copyNote\(/.test(on)) return 'Copy note address';
        if (/^copyNaddr\(/.test(on)) return 'Copy article address';
        if (/^openEditModal\(/.test(on) || /^compose\.html/.test(href)) return 'Edit';
        if (/^togglePin\(/.test(on)) return /unpin/.test(text) ? 'Unpin from profile' : 'Pin to profile';
        if (/^muteFromCard\(/.test(on)) return 'Mute account';
        if (/^muteThreadFromCard\(/.test(on)) return 'Mute thread';
        if (/^deleteNote\(/.test(on)) return 'Delete';
        return null;
    }

    function secondaryGroup(label) {
        if (label === 'Bookmark' || label === 'Remove bookmark' || label === 'Quote' || label === 'Edit'
            || label === 'Pin to profile' || label === 'Unpin from profile') return 'Note';
        if (label === 'Copy link' || label === 'Copy note address' || label === 'Copy article address') return 'Copy';
        if (label === 'Mute account' || label === 'Mute thread' || label === 'Delete'
            || label === 'Report' || label === 'Already reported') return 'Account';
        if (label === 'View raw event' || label === 'Relays holding this') return 'Details';
        return 'More';
    }

    function timelineTabs(doc) {
        var tabs = [];
        [['following', 'tabFollowing'], ['global', 'tabGlobal'], ['custom', 'tabFeeds'], ['search', 'tabSearch']].forEach(function (pair) {
            var btn = doc.getElementById(pair[1]);
            if (btn && !btn.classList.contains('hidden')) tabs.push(pair[0]);
        });
        return tabs;
    }

    function swipeTab(tabs, current, dx) {
        var i = tabs.indexOf(current);
        if (i < 0 || Math.abs(dx) < 56) return current;
        var next = dx < 0 ? i + 1 : i - 1;
        return tabs[next] || current;
    }

    function pageName(path) {
        var p = String(path || '').split('/').pop().replace(/\.html$/, '');
        return p || 'index';
    }

    function badgeCount(text) {
        var m = /\((\d+\+?)\)/.exec(String(text || ''));
        return m ? m[1] : '';
    }

    /* Can [ BACK ] go back inside the app? */
    function canGoBack(o) {
        if (typeof o.navCanGoBack === 'boolean') return o.navCanGoBack;
        if (!(o.length > 1)) return false;
        try { return new URL(o.referrer).origin === o.origin; } catch (e) { return false; }
    }

    /* What the note under a load-more button says about going on. */
    function pagingState(note) {
        var s = String(note || '');
        if (/asking/.test(s)) return 'busy';
        if (!s.trim()) return 'idle';
        if (/end of stored history/.test(s)) return 'done';
        if (/loaded/.test(s)) return 'more';
        return 'stop';
    }

    function draftKey(pubkey, scope) { return DRAFT_PREFIX + pubkey + ':note:' + scope; }

    function readDraft(storage, key, now) {
        try {
            var d = JSON.parse(storage.getItem(key) || 'null');
            if (!d || typeof d.text !== 'string') return '';
            if ((now || Date.now()) - (d.at || 0) > DRAFT_MAX_AGE) { storage.removeItem(key); return ''; }
            return d.text;
        } catch (e) { return ''; }
    }

    function writeDraft(storage, key, text, now) {
        try {
            /* A pasted secret key never goes to disk. */
            if (!String(text || '').trim() || /nsec1[02-9ac-hj-np-z]{20,}/i.test(text)) storage.removeItem(key);
            else storage.setItem(key, JSON.stringify({ text: String(text).slice(0, 20000), at: now || Date.now() }));
        } catch (e) {}
    }

    /* One history entry stands for "an overlay is open". */
    function createBackStack(env) {
        var pushed = false, popping = false, timer = null;
        function sync() {
            if (popping) return;
            var open = env.isOpen();
            if (open && !pushed) { pushed = true; env.push(); }
            else if (!open && pushed && !timer) {
                /* Wait a tick: one overlay often hands over to another. */
                timer = env.later(function () {
                    timer = null;
                    if (!pushed || env.isOpen() || env.leaving()) return;
                    pushed = false; popping = true;
                    env.back();
                }, 60);
            }
        }
        return {
            sync: sync,
            popped: function () {
                if (popping) { popping = false; sync(); return; }
                if (!pushed) return;
                pushed = false;
                env.closeTop();
                sync();
            }
        };
    }

    // ------------------------------------------------------------ browser
    var mq = global.matchMedia ? global.matchMedia(QUERY) : null;
    function isMobile() { return !!(mq && mq.matches); }
    if (global.document && global.document.documentElement) global.document.documentElement.classList.toggle('ph-mobile', isMobile());

    var installPrompt = null;
    var onInstallChange = function () {};
    if (global.document && global.addEventListener) {
        global.addEventListener('beforeinstallprompt', function (e) {
            e.preventDefault();
            installPrompt = e;
            onInstallChange();
        });
        global.addEventListener('appinstalled', function () { installPrompt = null; onInstallChange(); });
    }

    function el(tag, cls, text) {
        var n = global.document.createElement(tag);
        if (cls) n.className = cls;
        if (text !== undefined) n.textContent = text;
        return n;
    }
    function button(label, fn, cls) {
        var b = el('button', cls, label);
        b.type = 'button';
        b.addEventListener('click', fn);
        return b;
    }
    function css(text) { var s = el('style'); s.textContent = text; global.document.head.appendChild(s); }
    function $(id) { return global.document.getElementById(id); }
    function visible(id) { var n = $(id); return !!n && !n.classList.contains('hidden'); }
    function me() { try { return global.localStorage.getItem('phosphor_pubkey'); } catch (e) { return null; } }

    var M = '.ph-mobile ';
    var SHARED_CSS = '.ph-update{position:fixed;left:50%;transform:translateX(-50%);bottom:16px;z-index:100002;display:flex;gap:10px;align-items:center;'
        + 'padding:10px 12px;background:var(--bg-surface);border:1px solid var(--t-cyan);color:var(--t-cyan);font-size:13px;width:max-content;max-width:calc(100vw - 24px);}'
        + '.ph-install{margin-left:10px;}.ph-install[hidden]{display:none !important;}';

    var CSS = [
        M + 'body{padding-bottom:calc(72px + env(safe-area-inset-bottom));}',
        M + '.t-container{padding:12px 10px;}',
        M + 'header{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px !important;padding:calc(8px + env(safe-area-inset-top)) 0 10px;border-bottom:1px dashed var(--t-green-dim);position:sticky;top:0;z-index:920;background:var(--bg-base,#030303);}',
        M + '#timelineTabs{position:sticky;top:var(--ph-header-h,52px);z-index:919;background:var(--bg-base,#030303);}',
        M + '.ph-newpill{top:calc(12px + env(safe-area-inset-top));}',
        M + '.ph-ptr{top:env(safe-area-inset-top);}',
        M + '.t-lightbox-close{top:calc(16px + env(safe-area-inset-top));}',
        M + 'header>div{margin:0 !important;padding:0 !important;border:none !important;}',
        M + 'header .t-nav-brand{font-size:1.15rem !important;white-space:nowrap;}',
        M + '.ph-oldnav{display:none !important;}',
        M + '#relayStatusBtn{margin:0 !important;font-size:11px;}',
        M + '.t-editor-textarea{font-size:16px;}',
        M + '.ph-toasts{bottom:calc(72px + env(safe-area-inset-bottom));}',
        M + '.ph-update{bottom:calc(72px + env(safe-area-inset-bottom));}',
        M + '.t-modal{padding:10px;}',
        M + '.t-modal-content{padding:14px;max-height:92dvh;}',
        /* bottom navigation */
        '.ph-nav{position:fixed;left:0;right:0;bottom:0;z-index:950;display:flex;background:var(--bg-surface);border-top:1px solid var(--t-green-dim);padding-bottom:env(safe-area-inset-bottom);}',
        '.ph-nav>*{flex:1 1 0;min-width:0;height:56px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:1px;position:relative;'
            + 'background:none;border:none;border-top:2px solid transparent;margin-top:-1px;color:var(--t-muted);font:inherit;font-size:11px;text-decoration:none;cursor:pointer;}',
        '.ph-nav b{font-size:14px;line-height:1.4;}',
        '.ph-nav>.on{color:var(--t-green);border-top-color:var(--t-green);font-weight:bold;}',
        '.ph-nav>[hidden]{display:none;}',
        '.ph-badge{position:absolute;top:4px;left:calc(50% + 6px);background:var(--t-green);color:var(--bg-base);font-size:10px;font-weight:bold;padding:0 4px;line-height:15px;text-shadow:none;}',
        '.ph-badge:empty{display:none;}',
        '.ph-typing .ph-nav,.ph-typing .ph-fab{display:none;}',
        /* sheets */
        '.ph-sheet{position:fixed;inset:0;z-index:100010;background:rgba(0,0,0,.7);display:none;align-items:flex-end;}',
        '.ph-sheet-box{width:100%;max-height:80dvh;overflow-y:auto;background:var(--bg-surface);border-top:1px solid var(--t-green);padding:6px 0 calc(8px + env(safe-area-inset-bottom));}',
        '.ph-sheet-item{display:flex;align-items:center;gap:12px;width:100%;min-height:48px;padding:10px 18px;background:none;border:none;border-bottom:1px dashed rgba(var(--t-accent-rgb),.2);'
            + 'color:var(--t-green);font:inherit;font-size:15px;text-align:left;text-decoration:none;cursor:pointer;}',
        '.ph-sheet-item:last-child{border-bottom:none;}',
        '.ph-sheet-group{padding:10px 18px 4px;font-size:11px;letter-spacing:.08em;color:var(--t-muted);text-transform:uppercase;}',
        '.ph-sheet-item.danger{color:var(--t-red);}',
        '.ph-sheet-item small{min-width:64px;opacity:.6;font-size:12px;}',
        /* cards */
        M + '.t-feed-card{padding:12px 10px;}',
        M + '.t-feed-card .t-avatar:has(+.t-feed-main){width:36px !important;height:36px !important;font-size:.8em !important;}',
        M + '.t-feed-card .t-avatar+.t-feed-main{margin-left:10px;}',
        M + '.t-feed-card .gap-3:has(>.t-avatar+.t-feed-main){gap:0 !important;}',
        M + '#posts-container>.t-feed-card,' + M + '#feedContainer>.t-feed-card,' + M + '#notifs-container>.t-feed-card{content-visibility:auto;contain-intrinsic-size:auto 320px;}',
        M + '.ph-actions{gap:0 !important;justify-content:space-between !important;align-items:center;max-width:none;flex-wrap:wrap !important;width:auto !important;}',
        M + '.t-avatar+.t-feed-main>.ph-actions{margin-left:-46px;}',
        M + '.ph-actions>.t-feed-btn{min-height:44px;min-width:40px;padding:0 3px;display:inline-flex;align-items:center;justify-content:center;gap:4px;font-size:14px;white-space:nowrap;}',
        M + '.ph-actions>.t-feed-btn:hover{background:transparent !important;color:var(--t-green) !important;}',
        M + '.ph-actions>.ph-secondary{display:none !important;}',
        M + '.ph-actions.ph-few>.ph-more{margin-left:auto;}',
        M + '.ph-actions.ph-few{justify-content:flex-start !important;gap:8px !important;}',
        /* composer */
        '.ph-fab{position:fixed;right:16px;bottom:calc(72px + env(safe-area-inset-bottom));z-index:940;width:56px;height:56px;background:var(--t-green);color:var(--bg-base);'
            + 'border:none;font:inherit;font-size:26px;font-weight:bold;text-shadow:none;box-shadow:0 4px 18px rgba(0,0,0,.8);cursor:pointer;}',
        '.ph-fab[hidden]{display:none;}',
        '.ph-fab.draft::after{content:"";position:absolute;top:6px;right:6px;width:8px;height:8px;background:var(--t-red);}',
        M + '#composerCard:not(.ph-open){display:none !important;}',
        M + '#composerCard.ph-open{position:fixed;inset:0;z-index:960;margin:0 !important;overflow-y:auto;border:none !important;background:var(--bg-surface);padding:12px 14px 40px !important;}',
        M + '#composerCard #userAvatarBox{display:none;}',
        M + '#postContentInput{min-height:32dvh;}',
        '.ph-compose-bar{display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;font-weight:bold;}',
        M + '.ph-opts{display:none !important;}',
        '.ph-mobile.ph-has-reply body{padding-bottom:calc(168px + env(safe-area-inset-bottom));}',
        M + '#replyComposer:not(.hidden){position:fixed;left:0;right:0;bottom:calc(56px + env(safe-area-inset-bottom));z-index:945;margin:0 !important;border-left:none !important;border-right:none !important;border-bottom:none !important;background:var(--bg-surface);padding:8px 10px !important;max-height:42dvh;overflow-y:auto;}',
        '.ph-mobile.ph-typing #replyComposer:not(.hidden){bottom:0;padding-bottom:calc(8px + env(safe-area-inset-bottom)) !important;}',
        M + '#replyComposer .t-avatar{display:none;}',
        M + '#replyContentInput{min-height:44px;max-height:28dvh;margin-bottom:8px !important;font-size:16px;}',
        M + '#replyComposer .d-flex.justify-content-end{padding-top:8px !important;margin-top:0 !important;}',
        M + '#editorContainer{padding:12px !important;}',
        M + '#editorContainer [style*="min-width: 250px"]{min-width:0 !important;flex:1 1 100% !important;}',
        M + '#articleContent{min-height:42dvh;font-size:16px;}',
        M + '#editorContainer .t-btn{min-height:40px;}',
        M + '.ph-compose-dock{position:sticky;bottom:calc(56px + env(safe-area-inset-bottom));z-index:918;background:var(--bg-base,#030303);padding:10px 0 calc(8px + env(safe-area-inset-bottom));}',
        '.ph-mobile.ph-typing .ph-compose-dock{bottom:0;}',
        M + '.t-lightbox img{touch-action:none;transform-origin:center center;}',
        M + '.ph-lightbox-count{position:absolute;top:calc(18px + env(safe-area-inset-top));left:16px;color:var(--t-green);font-size:12px;}',
        /* pull to refresh */
        '.ph-ptr-on,.ph-ptr-on body{overscroll-behavior-y:contain;}',
        '.ph-ptr{position:fixed;top:0;left:50%;z-index:930;padding:8px 14px;background:var(--bg-surface);border:1px solid var(--t-green);font-size:12px;white-space:nowrap;pointer-events:none;transform:translate(-50%,-60px);}'
    ].join('');

    // ------------------------------------------------------------ shared
    function offerUpdate() {
        if (global.document.querySelector('.ph-update')) return;
        css(SHARED_CSS);
        var bar = el('div', 'ph-update');
        bar.setAttribute('role', 'status');
        bar.appendChild(el('span', '', '> New version available'));
        bar.appendChild(button('[RELOAD]', function () { global.location.reload(); }, 't-btn t-btn-sm'));
        var x = button('[x]', function () { bar.remove(); }, 't-btn t-btn-sm ghost');
        x.setAttribute('aria-label', 'Later');
        bar.appendChild(x);
        global.document.body.appendChild(bar);
    }

    function install() {
        if (!installPrompt) return;
        var p = installPrompt;
        installPrompt = null;
        onInstallChange();
        try { p.prompt(); } catch (e) {}
    }

    function goBack() {
        var nav = global.navigation;
        if (canGoBack({
            navCanGoBack: nav && typeof nav.canGoBack === 'boolean' ? nav.canGoBack : undefined,
            length: global.history.length, referrer: global.document.referrer, origin: global.location.origin
        })) global.history.back();
        else global.location.href = 'index.html';
    }

    function wireBackLinks() {
        global.document.querySelectorAll('[onclick^="history.back()"]').forEach(function (n) {
            n.onclick = function (e) { e.preventDefault(); goBack(); return false; };
        });
    }

    function wireDraft(field, scope, onChange) {
        if (!field) return;
        var key = null, last = '';
        function save() {
            if (!key || field.value === last) return;
            last = field.value;
            var text = global.NostrMention ? global.NostrMention.expand(last) : last;
            writeDraft(global.localStorage, key, text);
            if (onChange) onChange(last);
        }
        function tick() {
            var pk = me();
            var next = pk ? draftKey(pk, scope) : null;
            if (next !== key) {
                key = next;
                if (key && !field.value) {
                    field.value = readDraft(global.localStorage, key);
                    last = field.value;
                    if (onChange) onChange(last);
                    return;
                }
                last = '';
            }
            save();
        }
        field.addEventListener('input', tick);
        /* Pages clear the field and uploads fill it without an input event. */
        setInterval(tick, 1000);
        global.addEventListener('pagehide', save);
        global.document.addEventListener('visibilitychange', save);
        tick();
        return save;
    }

    // ------------------------------------------------------------ mobile
    var sheet = null, stack = null, leaving = false, overlays = [];

    function isShown(n) { return !!n.style.display && n.style.display !== 'none' || n.classList.contains('is-open') || n.classList.contains('active'); }
    function openOverlays() {
        return Array.prototype.filter.call(global.document.querySelectorAll('.t-modal,.t-lightbox,.ph-sheet,.ph-overlay'), isShown);
    }
    function closeOverlay(n) {
        if (n.phClose) return n.phClose();
        var btns = Array.prototype.filter.call(n.querySelectorAll('button'), function (b) { return /^\[\s*(CLOSE|CANCEL)\s*\]$/i.test(b.textContent.trim()); });
        if (btns.length) btns[btns.length - 1].click();
        if (isShown(n)) { n.style.display = 'none'; n.classList.remove('is-open', 'active'); }
    }

    function wireBackStack() {
        stack = createBackStack({
            isOpen: function () { return openOverlays().length > 0; },
            push: function () { global.history.pushState({ phOverlay: true }, ''); },
            back: function () { global.history.back(); },
            later: function (f, ms) { return setTimeout(f, ms); },
            leaving: function () { return leaving; },
            closeTop: function () {
                var open = openOverlays();
                var top = overlays.filter(function (n) { return open.indexOf(n) !== -1; }).pop() || open.pop();
                if (top) closeOverlay(top);
            }
        });
        var check = function () {
            var open = openOverlays();
            overlays = overlays.filter(function (n) { return open.indexOf(n) !== -1; });
            open.forEach(function (n) { if (overlays.indexOf(n) === -1) overlays.push(n); });
            stack.sync();
        };
        var mo = new global.MutationObserver(check);
        var watch = function (n) { if (n.nodeType === 1 && n.matches('.t-modal,.t-lightbox,.ph-sheet,.ph-overlay')) mo.observe(n, { attributes: true, attributeFilter: ['style', 'class'] }); };
        global.document.querySelectorAll('.t-modal,.t-lightbox,.ph-sheet,.ph-overlay').forEach(watch);
        new global.MutationObserver(function (rs) {
            rs.forEach(function (r) { Array.prototype.forEach.call(r.addedNodes, watch); });
            check();
        }).observe(global.document.body, { childList: true });
        global.addEventListener('popstate', function () { stack.popped(); });
        global.addEventListener('beforeunload', function () { leaving = true; setTimeout(function () { leaving = false; }, 3000); });
        /* A link inside an overlay replaces the overlay's history entry. */
        global.document.addEventListener('click', function (e) {
            var a = e.target.closest && e.target.closest('a[href]');
            if (!a || e.defaultPrevented || a.target === '_blank' || !a.closest('.t-modal,.ph-sheet,.ph-overlay')) return;
            var href = a.getAttribute('href');
            if (!href || href.charAt(0) === '#' || !global.history.state || !global.history.state.phOverlay) return;
            e.preventDefault();
            leaveTo(a.href);
        });
        if (global.history.state && global.history.state.phOverlay) global.history.replaceState(null, '');
        check();
    }

    function leaveTo(href) {
        leaving = true;
        setTimeout(function () { leaving = false; }, 3000);
        if (global.history.state && global.history.state.phOverlay) global.location.replace(href);
        else global.location.href = href;
    }

    function closeSheet() { if (sheet) sheet.style.display = 'none'; }
    function openSheet(items) {
        if (!sheet) {
            sheet = el('div', 'ph-sheet');
            sheet.setAttribute('role', 'dialog');
            sheet.setAttribute('aria-modal', 'true');
            sheet.phClose = closeSheet;
            sheet.addEventListener('click', function (e) { if (e.target === sheet) closeSheet(); });
            global.document.body.appendChild(sheet);
        }
        sheet.textContent = '';
        var box = el('div', 'ph-sheet-box');
        var lastGroup = '';
        items.forEach(function (it) {
            if (it.group && it.group !== lastGroup) {
                lastGroup = it.group;
                box.appendChild(el('div', 'ph-sheet-group', it.group));
            }
            var cls = 'ph-sheet-item' + (it.danger ? ' danger' : '');
            var row;
            if (it.href) { row = el('a', cls); row.href = it.href; }
            else row = button('', function () { closeSheet(); it.run(); }, cls);
            if (it.tag) row.appendChild(el('small', '', it.tag));
            row.appendChild(el('span', '', it.label));
            box.appendChild(row);
        });
        box.appendChild(button('Close', closeSheet, 'ph-sheet-item'));
        sheet.appendChild(box);
        sheet.style.display = 'flex';
    }

    function wireNav(page) {
        var login = $('navLoginBtn');
        if (!login) return;
        login.parentNode.classList.add('ph-oldnav');
        var nav = el('nav', 'ph-nav');
        nav.setAttribute('aria-label', 'Main');
        function item(tag, glyph, label, href) {
            var n = el(tag);
            if (href) n.href = href; else n.type = 'button';
            var g = el('b', '', glyph); g.setAttribute('aria-hidden', 'true');
            n.appendChild(g);
            n.appendChild(el('span', 'ph-nav-label', label));
            nav.appendChild(n);
            return n;
        }
        var onIndex = page === 'index' && typeof global.switchTimeline === 'function';
        var searching = function () { var t = $('tabSearch'); return !!t && t.classList.contains('active'); };
        var home = item('a', '>>', 'HOME', 'index.html');
        var find = item('a', '?/', 'SEARCH', 'index.html?tab=search');
        var bell = item('a', '(!)', 'ALERTS', 'notifications.html');
        var badge = el('span', 'ph-badge');
        bell.appendChild(badge);
        var prof = item('a', '@', 'ME', 'profile.html');
        var more = item('button', '≡', 'MENU');

        if (onIndex) {
            home.addEventListener('click', function (e) {
                e.preventDefault();
                if (searching()) global.switchTimeline(visible('tabFollowing') ? 'following' : 'global');
                global.scrollTo({ top: 0, behavior: 'smooth' });
            });
            find.addEventListener('click', function (e) { e.preventDefault(); global.switchTimeline('search'); global.scrollTo(0, 0); });
        }
        if (page === 'notifications') bell.addEventListener('click', function (e) { e.preventDefault(); global.scrollTo({ top: 0, behavior: 'smooth' }); });
        prof.addEventListener('click', function (e) {
            var via = visible('navLoginBtn') ? 'navLoginBtn' : visible('navUnlockBtn') ? 'navUnlockBtn' : null;
            if (via) { e.preventDefault(); $(via).click(); }
        });
        more.addEventListener('click', function () {
            var items = [];
            if (visible('navBookmarkBtn')) items.push({ label: 'Bookmarks', href: 'bookmark.html' });
            if (visible('logoutBtn')) {
                items.push({ label: 'Write an article', href: 'compose.html' });
                items.push({ label: 'Log an activity', href: 'activity.html' });
            }
            if ($('relayStatusBtn')) items.push({ label: 'Relays', run: function () { $('relayStatusBtn').click(); } });
            if (installPrompt) items.push({ label: 'Install app', run: install });
            if (visible('navLoginBtn')) items.push({ label: 'Log in', run: function () { login.click(); } });
            if (visible('navUnlockBtn')) items.push({ label: 'Unlock session', run: function () { $('navUnlockBtn').click(); } });
            if (visible('navBackupBtn')) items.push({ label: 'Backup keys', run: function () { $('navBackupBtn').click(); } });
            if (visible('logoutBtn')) items.push({ label: 'Log out', danger: true, run: function () { if (global.confirm('> Log out of Phosphor?')) $('logoutBtn').click(); } });
            openSheet(items);
        });

        function sync() {
            var signed = visible('navNotifBtn');
            bell.hidden = !signed;
            var c = signed ? badgeCount($('navNotifBtn').textContent) : '';
            badge.textContent = c;
            bell.setAttribute('aria-label', 'Notifications' + (c ? ', ' + c + ' unread' : ''));
            prof.lastChild.textContent = visible('navUnlockBtn') ? 'UNLOCK' : visible('navLoginBtn') ? 'LOGIN' : 'ME';
            var s = onIndex && searching();
            [[home, page === 'index' && !s], [find, s], [bell, page === 'notifications'], [prof, page === 'profile'], [more, page === 'bookmark']]
                .forEach(function (p) { p[0].classList.toggle('on', p[1]); if (p[1]) p[0].setAttribute('aria-current', 'page'); else p[0].removeAttribute('aria-current'); });
        }
        var mo = new global.MutationObserver(sync);
        mo.observe(login.parentNode, { attributes: true, attributeFilter: ['class'], childList: true, characterData: true, subtree: true });
        if ($('timelineTabs')) mo.observe($('timelineTabs'), { attributes: true, attributeFilter: ['class'], subtree: true });
        sync();
        global.document.body.appendChild(nav);

        /* Keep the bar off the on-screen keyboard. */
        var root = global.document.documentElement;
        global.document.addEventListener('focusin', function (e) {
            if (e.target.matches && e.target.matches('textarea,input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=file]):not([type=button])')) root.classList.add('ph-typing');
        });
        global.document.addEventListener('focusout', function () { root.classList.remove('ph-typing'); });
        /* Android's back gesture closes the keyboard but leaves the field focused. */
        var vv = global.visualViewport, tallest = 0, shrunk = false;
        if (vv) vv.addEventListener('resize', function () {
            var h = vv.height * (vv.scale || 1);
            if (h > tallest) tallest = h;
            if (h < tallest - 150) { shrunk = true; if (global.document.activeElement && global.document.activeElement.matches('textarea,input')) root.classList.add('ph-typing'); }
            else if (shrunk) { shrunk = false; root.classList.remove('ph-typing'); }
        });
        global.addEventListener('orientationchange', function () { tallest = 0; shrunk = false; });
    }

    function describe(b) { return { onclick: b.getAttribute('onclick'), href: b.getAttribute('href'), text: b.textContent }; }

    function foldActions(row) {
        var primary = 0, secondary = 0;
        Array.prototype.forEach.call(row.children, function (b) {
            if (b.classList.contains('ph-more')) return;
            if (secondaryLabel(describe(b))) { b.classList.add('ph-secondary'); secondary++; }
            else if (!/zapbtn-/.test(b.className)) primary++;
        });
        if (!secondary) return;
        row.classList.add('ph-actions');
        row.classList.toggle('ph-few', primary < 3);
        if (row.querySelector(':scope>.ph-more')) return;
        var more = button('[...]', function (e) {
            e.stopPropagation();
            var order = ['Note', 'Copy', 'Account', 'Details', 'More'];
            var items = Array.prototype.filter.call(row.querySelectorAll(':scope>.ph-secondary'), function (b) { return !b.classList.contains('hidden'); })
                .map(function (b) {
                    var label = secondaryLabel(describe(b));
                    var it = { label: label, tag: b.textContent.trim().split(' ')[0], danger: label === 'Report' || label === 'Delete', group: secondaryGroup(label) };
                    if (b.tagName === 'A') it.href = b.getAttribute('href');
                    else it.run = function () { b.click(); };
                    return it;
                });
            items.sort(function (a, b) { return order.indexOf(a.group) - order.indexOf(b.group); });
            openSheet(items);
        }, 't-feed-btn text-success ph-more');
        more.setAttribute('aria-label', 'More actions');
        row.appendChild(more);
    }

    function wireActions() {
        var scan = function (n) {
            if (n.nodeType !== 1) return;
            var row = n.closest && n.closest('.t-feed-actions');
            if (row) return foldActions(row);
            n.querySelectorAll('.t-feed-actions').forEach(foldActions);
        };
        scan(global.document.body);
        new global.MutationObserver(function (rs) {
            rs.forEach(function (r) { Array.prototype.forEach.call(r.addedNodes, scan); });
        }).observe(global.document.body, { childList: true, subtree: true });
    }

    function wireComposer() {
        var card = $('composerCard'), field = $('postContentInput');
        if (!card || !field) return null;
        var fab = button('+', open, 'ph-fab');
        fab.setAttribute('aria-label', 'Write a post');
        function open() {
            card.classList.add('ph-open');
            card.style.display = 'block';
            fab.hidden = true;
            field.focus();
        }
        function close() {
            field.blur();
            card.classList.remove('ph-open');
            card.style.display = '';
            sync();
        }
        function sync() { fab.hidden = card.classList.contains('hidden') || card.classList.contains('ph-open'); }
        card.classList.add('ph-overlay');
        card.phClose = close;
        var bar = el('div', 'ph-compose-bar');
        bar.appendChild(el('span', '', '> NEW_POST'));
        bar.appendChild(button('[CLOSE]', close, 't-btn t-btn-sm ghost'));
        card.insertBefore(bar, card.firstChild);

        var opts = card.lastElementChild;
        if (opts && opts.contains($('powSlider'))) {
            opts.classList.add('ph-opts');
            var toggle = button('[+ OPTIONS]', function () {
                var hidden = opts.classList.toggle('ph-opts');
                toggle.textContent = hidden ? '[+ OPTIONS]' : '[- OPTIONS]';
            }, 't-btn t-btn-sm ghost');
            toggle.style.marginTop = '14px';
            card.insertBefore(toggle, opts);
        }
        new global.MutationObserver(sync).observe(card, { attributes: true, attributeFilter: ['class'] });
        sync();
        global.document.body.appendChild(fab);
        if (new URLSearchParams(global.location.search).get('compose') === '1') {
            var tries = 0;
            var t = setInterval(function () {
                if (!card.classList.contains('hidden')) { clearInterval(t); open(); }
                else if (++tries > 40) clearInterval(t);
            }, 250);
        }
        return {
            close: close,
            mark: function (text) {
                fab.classList.toggle('draft', !!text.trim());
                fab.setAttribute('aria-label', text.trim() ? 'Continue draft' : 'Write a post');
            }
        };
    }

    function wireInfinite() {
        var btn = $('loadOlderBtn') || $('loadMoreBtn');
        var note = $('loadOlderNote') || $('loadMoreNote');
        if (!btn || !note) return;
        var empty = 0, lastCount = -1, lastAt = 0;
        var cards = function () { return global.document.querySelectorAll('.t-feed-card').length; };
        var check = function () {
            if (global.scrollY < 300 || !btn.offsetParent || btn.disabled) return;
            if (btn.getBoundingClientRect().top > global.innerHeight + 600) return;
            var st = pagingState(note.textContent);
            if (st === 'busy' || st === 'done' || st === 'stop' || Date.now() - lastAt < 800) return;
            var n = cards();
            empty = n === lastCount ? empty + 1 : 0;
            if (empty > 2) return;
            lastCount = n; lastAt = Date.now();
            btn.click();
        };
        global.addEventListener('scroll', check, { passive: true });
        new global.MutationObserver(function () { setTimeout(check, 900); }).observe(note, { childList: true, characterData: true, subtree: true });
        btn.addEventListener('click', function (e) { if (e.isTrusted) { empty = 0; lastCount = -1; } });
    }

    function wirePull(page) {
        if (['index', 'notifications', 'profile', 'hashtag', 'relay', 'bookmark', 'thread'].indexOf(page) === -1) return;
        global.document.documentElement.classList.add('ph-ptr-on');
        var tip = el('div', 'ph-ptr');
        tip.setAttribute('role', 'status');
        global.document.body.appendChild(tip);
        var startY = null, startX = 0, dist = 0, busy = false;
        var place = function (d) { tip.style.transform = 'translate(-50%,' + (d ? Math.min(d, 90) - 30 : -60) + 'px)'; };
        global.addEventListener('touchstart', function (e) {
            startY = null; dist = 0;
            if (busy || e.touches.length !== 1 || global.scrollY > 0 || openOverlays().length) return;
            if (e.target.closest && e.target.closest('input,textarea,select,video,pre,.ph-nav')) return;
            startY = e.touches[0].clientY; startX = e.touches[0].clientX;
        }, { passive: true });
        global.addEventListener('touchmove', function (e) {
            if (startY === null) return;
            var dy = e.touches[0].clientY - startY, dx = Math.abs(e.touches[0].clientX - startX);
            if (global.scrollY > 0 || (!dist && dx > Math.abs(dy))) { startY = null; dist = 0; place(0); return; }
            dist = Math.max(0, dy * 0.5);
            tip.textContent = dist >= PULL_AT ? '[ release to refresh ]' : '[ pull to refresh ]';
            place(dist);
        }, { passive: true });
        var end = function (e) {
            if (startY === null) return;
            startY = null;
            if (e.type === 'touchcancel' || dist < PULL_AT) { place(0); return; }
            busy = true;
            tip.textContent = '[ refreshing... ]';
            place(50);
            var n = global.NostrReconnect ? global.NostrReconnect.refresh() : 0;
            global.dispatchEvent(new CustomEvent('ph-refresh'));
            setTimeout(function () {
                tip.textContent = global.navigator.onLine === false ? '[ offline ]' : n ? '[ up to date ]' : '[ reconnecting... ]';
                setTimeout(function () { place(0); busy = false; }, 700);
            }, 1200);
        };
        global.addEventListener('touchend', end, { passive: true });
        global.addEventListener('touchcancel', end, { passive: true });
    }

    function stickChrome() {
        var header = global.document.querySelector('header');
        function measure() {
            var h = header ? Math.round(header.getBoundingClientRect().height) : 0;
            global.document.documentElement.style.setProperty('--ph-header-h', h + 'px');
        }
        measure();
        global.addEventListener('resize', measure);
        if (header && global.ResizeObserver) new global.ResizeObserver(measure).observe(header);
    }

    function wireReplyBar() {
        var box = $('replyComposer');
        if (!box) return;
        var root = global.document.documentElement;
        var sync = function () { root.classList.toggle('ph-has-reply', !box.classList.contains('hidden')); };
        new global.MutationObserver(sync).observe(box, { attributes: true, attributeFilter: ['class'] });
        sync();
        global.document.addEventListener('click', function (e) {
            var b = e.target.closest && e.target.closest('button');
            if (!b) return;
            if (String(b.getAttribute('onclick') || '').indexOf('replyContentInput') === -1) return;
            var field = $('replyContentInput');
            if (field) setTimeout(function () { try { field.focus(); } catch (err) {} }, 0);
        });
    }

    function wireComposeDock() {
        var pub = $('publishBtn');
        if (!pub) return;
        var row = pub.parentNode;
        if (row) row.classList.add('ph-compose-dock');
    }

    function buzz() {
        try { if (global.navigator && typeof global.navigator.vibrate === 'function') global.navigator.vibrate(12); } catch (e) {}
    }

    function wireHaptics() {
        global.document.addEventListener('click', function (e) {
            var b = e.target.closest && e.target.closest('button');
            if (!b) return;
            var on = String(b.getAttribute('onclick') || '');
            if (/^(likeEvent|repostEvent)\(/.test(on)) buzz();
        }, true);
    }

    function wireLongPress() {
        var timer = null, start = null, fired = false;
        function clear() { if (timer) { clearTimeout(timer); timer = null; } }
        global.document.addEventListener('touchstart', function (e) {
            fired = false;
            if (e.touches.length !== 1 || openOverlays().length) return;
            if (e.target.closest && e.target.closest('a,button,input,textarea,video,.ph-nav,.ph-fab')) return;
            var card = e.target.closest && e.target.closest('.t-feed-card');
            if (!card) return;
            start = { x: e.touches[0].clientX, y: e.touches[0].clientY, card: card };
            timer = setTimeout(function () {
                timer = null;
                var more = start && start.card.querySelector('.ph-more');
                if (!more) return;
                fired = true;
                buzz();
                more.click();
            }, 480);
        }, { passive: true });
        global.document.addEventListener('touchmove', function (e) {
            if (!start || !e.touches[0]) return;
            if (Math.abs(e.touches[0].clientX - start.x) > 10 || Math.abs(e.touches[0].clientY - start.y) > 10) clear();
        }, { passive: true });
        global.document.addEventListener('touchend', function (e) {
            clear();
            if (fired) { e.preventDefault(); fired = false; }
            start = null;
        });
        global.document.addEventListener('touchcancel', function () { clear(); start = null; fired = false; }, { passive: true });
    }

    function wireTabSwipe(page) {
        if (page !== 'index' || typeof global.switchTimeline !== 'function') return;
        var start = null;
        global.document.addEventListener('touchstart', function (e) {
            start = null;
            if (e.touches.length !== 1 || openOverlays().length) return;
            if (e.target.closest && e.target.closest('input,textarea,select,video,pre,.ph-nav,.t-media-item,.t-lightbox')) return;
            start = { x: e.touches[0].clientX, y: e.touches[0].clientY };
        }, { passive: true });
        global.document.addEventListener('touchend', function (e) {
            if (!start || !e.changedTouches[0]) return;
            var dx = e.changedTouches[0].clientX - start.x;
            var dy = e.changedTouches[0].clientY - start.y;
            start = null;
            if (Math.abs(dx) < 56 || Math.abs(dx) < Math.abs(dy) * 1.4) return;
            var tabs = timelineTabs(global.document);
            var current = 'following';
            if ($('tabSearch') && $('tabSearch').classList.contains('active')) current = 'search';
            else if ($('tabGlobal') && $('tabGlobal').classList.contains('active')) current = 'global';
            else if ($('tabFeeds') && $('tabFeeds').classList.contains('active')) current = 'custom';
            var next = swipeTab(tabs, current, dx);
            if (next !== current) global.switchTimeline(next);
        }, { passive: true });
    }

    function galleryRoot(img) {
        if (!img || !img.closest) return img && img.parentNode;
        if (img.closest('#profileAvatarBox, #profileBannerBox, #userAvatarBox')) return img.parentNode;
        return img.closest('.t-feed-card') || img.closest('.t-media-grid') || img.closest('#articleBody, #noteContent, article') || img.parentNode;
    }

    function gallerySrcs(cur) {
        var seen = {}, out = [], match = null;
        var all = global.document.querySelectorAll('.t-media-item img, #profileAvatarBox img, #profileBannerBox img, #userAvatarBox img');
        for (var i = 0; i < all.length; i++) {
            var img = all[i];
            var src = img.currentSrc || img.src;
            if (!match && cur && (src === cur || img.src === cur || img.getAttribute('src') === cur)) match = img;
        }
        var root = galleryRoot(match);
        var nodes = root ? root.querySelectorAll('.t-media-item img, img') : (match ? [match] : []);
        Array.prototype.forEach.call(nodes, function (img) {
            if (!img.closest || !(img.closest('.t-media-item') || img.closest('#profileAvatarBox, #profileBannerBox, #userAvatarBox'))) return;
            var src = img.currentSrc || img.src;
            if (!src || seen[src]) return;
            seen[src] = true;
            out.push(src);
        });
        if (!out.length && cur) out.push(cur);
        return out;
    }

    function wireLightbox() {
        var modal = $('lightboxModal'), img = $('lightboxImg');
        if (!modal || !img) return;
        var count = el('div', 'ph-lightbox-count');
        modal.appendChild(count);
        var srcs = [], idx = 0, scale = 1, tx = 0, ty = 0;
        var pinch0 = 0, scale0 = 1, start = null, ignoreClick = false;
        function apply() {
            img.style.transform = 'translate(' + tx + 'px,' + ty + 'px) scale(' + scale + ')';
        }
        function reset() { scale = 1; tx = 0; ty = 0; apply(); }
        function show(i) {
            if (!srcs.length) return;
            idx = (i + srcs.length) % srcs.length;
            img.src = srcs[idx];
            reset();
            count.textContent = srcs.length > 1 ? (idx + 1) + ' / ' + srcs.length : '';
        }
        function arm() {
            var cur = img.getAttribute('src') || img.src;
            srcs = gallerySrcs(cur);
            idx = Math.max(0, srcs.indexOf(cur));
            if (idx < 0) { srcs = [cur]; idx = 0; }
            reset();
            count.textContent = srcs.length > 1 ? (idx + 1) + ' / ' + srcs.length : '';
        }
        var orig = global.NostrUtil && global.NostrUtil.openLightbox;
        if (orig && !global.NostrUtil.__phLightbox) {
            global.NostrUtil.__phLightbox = true;
            global.NostrUtil.openLightbox = function (src, root) {
                var ok = orig(src, root);
                if (ok) arm();
                return ok;
            };
        }
        modal.addEventListener('click', function (e) {
            if (ignoreClick) { e.stopPropagation(); e.preventDefault(); ignoreClick = false; }
        }, true);
        modal.addEventListener('touchstart', function (e) {
            if (e.touches.length === 2) {
                var a = e.touches[0], b = e.touches[1];
                pinch0 = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
                scale0 = scale;
                start = null;
                return;
            }
            if (e.touches.length !== 1) return;
            start = { x: e.touches[0].clientX, y: e.touches[0].clientY, tx: tx, ty: ty };
        }, { passive: true });
        modal.addEventListener('touchmove', function (e) {
            if (e.touches.length === 2 && pinch0) {
                var a = e.touches[0], b = e.touches[1];
                var d = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
                scale = Math.max(1, Math.min(4, scale0 * (d / pinch0)));
                apply();
                e.preventDefault();
                return;
            }
            if (!start || e.touches.length !== 1) return;
            var dx = e.touches[0].clientX - start.x, dy = e.touches[0].clientY - start.y;
            if (scale > 1.05) { tx = start.tx + dx; ty = start.ty + dy; apply(); }
            else if (dy > 0) { ty = dy; apply(); }
            e.preventDefault();
        }, { passive: false });
        modal.addEventListener('touchend', function (e) {
            pinch0 = 0;
            if (!start || !e.changedTouches[0]) { start = null; return; }
            var dx = e.changedTouches[0].clientX - start.x;
            var dy = e.changedTouches[0].clientY - start.y;
            start = null;
            if (scale <= 1.05 && dy > 80 && Math.abs(dy) > Math.abs(dx)) {
                ignoreClick = true;
                modal.style.display = 'none';
                reset();
                return;
            }
            if (scale <= 1.05 && Math.abs(dx) > 56 && Math.abs(dx) > Math.abs(dy) && srcs.length > 1) {
                ignoreClick = true;
                show(idx + (dx < 0 ? 1 : -1));
                return;
            }
            if (scale <= 1.05) reset();
        });
    }

    function boot() {
        var page = pageName(global.location.pathname);
        css(SHARED_CSS);
        wireBackLinks();
        var onDraft = null;
        if (isMobile()) {
            css(CSS);
            stickChrome();
            wireNav(page);
            wireActions();
            onDraft = wireComposer();
            wireReplyBar();
            wireComposeDock();
            wireBackStack();
            wireInfinite();
            wirePull(page);
            wireHaptics();
            wireLongPress();
            wireTabSwipe(page);
            wireLightbox();
        } else if ($('relayStatusBtn')) {
            var b = button('[INSTALL APP]', install, 't-btn t-btn-sm ghost ph-install');
            b.style.marginBottom = '0.5rem';
            b.hidden = !installPrompt;
            onInstallChange = function () { b.hidden = !installPrompt; };
            $('relayStatusBtn').parentNode.appendChild(b);
            if ($('postContentInput') && new URLSearchParams(global.location.search).get('compose') === '1') setTimeout(function () { $('postContentInput').focus(); }, 800);
        }
        var post = wireDraft($('postContentInput'), 'post', onDraft && onDraft.mark);
        var reply = wireDraft($('replyContentInput'), page + global.location.search);
        global.addEventListener('ph-published', function () {
            if (post) post();
            if (reply) reply();
            if (onDraft) onDraft.close();
        });
    }

    var api = {
        QUERY: QUERY, isMobile: isMobile, relayBudget: function () { return isMobile() ? RELAY_BUDGET : 0; },
        secondaryLabel: secondaryLabel, secondaryGroup: secondaryGroup, timelineTabs: timelineTabs, swipeTab: swipeTab,
        pageName: pageName, badgeCount: badgeCount, canGoBack: canGoBack,
        pagingState: pagingState, draftKey: draftKey, readDraft: readDraft, writeDraft: writeDraft,
        createBackStack: createBackStack, offerUpdate: offerUpdate, goBack: goBack
    };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    global.PhosphorMobile = api;
    if (global.document && global.document.addEventListener) {
        if (global.document.readyState === 'loading') global.document.addEventListener('DOMContentLoaded', boot);
        else boot();
    }
})(typeof window !== 'undefined' ? window : globalThis);
