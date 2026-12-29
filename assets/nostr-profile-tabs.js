/* Which profile tab a post belongs to, and whether that author follows you. */
(function (global) {
    'use strict';

    var TABS = ['notes', 'replies', 'media', 'articles'];
    var MEDIA_KINDS = [20, 21, 22, 34235, 34236];
    var MEDIA_URL = /https?:\/\/[^\s]+?\.(?:png|jpe?g|gif|webp|avif|mp4|webm|mov)(?:[?#]|\s|$)/i;

    function isMediaKind(ev) { return MEDIA_KINDS.indexOf(ev.kind) !== -1; }

    function hasMedia(ev) {
        if (!ev) return false;
        if (isMediaKind(ev)) return true;
        if (ev.kind !== 1) return false;
        if ((ev.tags || []).some(function (t) { return Array.isArray(t) && t[0] === 'imeta'; })) return true;
        return MEDIA_URL.test(String(ev.content || ''));
    }

    /* `inner` is the reposted note when `ev` is a repost. */
    function inTab(ev, tab, inner) {
        if (!ev) return false;
        var repost = ev.kind === 6 || ev.kind === 16;
        var shown = repost ? inner : ev;
        if (!shown) return false;
        var reply = shown.kind === 1 && global.NostrNote.isReply(shown);
        if (tab === 'replies') return !repost && reply;
        if (tab === 'media') return !repost && !reply && hasMedia(shown);
        if (tab === 'articles') return shown.kind === 30023;
        return !reply && shown.kind !== 30023;
    }

    /* A narrower request for tabs whose posts are often older than the newest 100. */
    function extraKinds(tab) {
        if (tab === 'articles') return [30023];
        if (tab === 'media') return MEDIA_KINDS.slice();
        return null;
    }

    function followsYou(followingList, viewer, author) {
        return !!viewer && !!author && viewer !== author && (followingList || []).indexOf(viewer) !== -1;
    }

    var api = { TABS: TABS, hasMedia: hasMedia, inTab: inTab, extraKinds: extraKinds, followsYou: followsYou };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    global.NostrProfileTabs = api;
})(typeof window !== 'undefined' ? window : globalThis);
