/* The shape of a whole conversation: the chain above a note and the tree of
   replies below it, for NIP-10 replies and NIP-22 comments alike. */
(function (global) {
    'use strict';

    var HEX64 = /^[0-9a-f]{64}$/;
    var MAX_ANCESTORS = 25;
    var MAX_DEPTH = 12;

    function hex(s) { return typeof s === 'string' && HEX64.test(s) ? s : null; }

    function comment(ev) {
        var C = global.NostrComment;
        return C && C.isComment(ev) ? C.parse(ev) : null;
    }

    function parentRef(ev) {
        if (!ev) return null;
        var c = comment(ev);
        if (c) return hex(c.parent.id) && c.parent.id !== ev.id ? { id: c.parent.id, relay: c.parent.relay || null } : null;
        var ref = global.NostrNote.replyRef(ev);
        return ref && ref.id !== ev.id ? { id: ref.id, relay: ref.relay } : null;
    }

    function rootRef(ev) {
        if (!ev) return null;
        var c = comment(ev);
        if (c) return hex(c.root.id) ? { id: c.root.id, relay: c.root.relay || null } : null;
        var t = global.NostrNote.threadRootTag(ev);
        return t ? { id: t[1], relay: t[2] || null } : null;
    }

    /* Extra filters that bring in the replies below the direct ones. */
    function descendantFilters(ev) {
        var root = rootRef(ev);
        var rootId = root ? root.id : ev.id;
        var filters = [];
        if (rootId !== ev.id) filters.push({ kinds: [1, 1111], '#e': [rootId], limit: 500 });
        filters.push({ kinds: [1111], '#E': [rootId], limit: 300 });
        return filters;
    }

    /* Walk up from `ev`. Resolves { chain: [oldest..parent], missing: id|null }.
       When a link in the middle is gone, the root is still shown above the gap. */
    function ancestors(ev, load) {
        var chain = [];
        var visited = {};
        visited[ev.id] = true;
        var root = rootRef(ev);
        function step(cur) {
            var ref = parentRef(cur);
            if (!ref || visited[ref.id]) return Promise.resolve({ chain: chain, missing: null });
            if (chain.length >= MAX_ANCESTORS) return Promise.resolve({ chain: chain, missing: ref.id, gapAt: 0 });
            visited[ref.id] = true;
            return Promise.resolve(load(ref.id, ref.relay)).then(function (parent) {
                if (parent) { chain.unshift(parent); return step(parent); }
                if (!root || visited[root.id]) return { chain: chain, missing: ref.id, gapAt: 0 };
                return Promise.resolve(load(root.id, root.relay)).then(function (top) {
                    if (top) chain.unshift(top);
                    return { chain: chain, missing: ref.id, gapAt: top ? 1 : 0 };
                });
            });
        }
        return step(ev);
    }

    /* Replies can arrive before their parent. They wait here until it does. */
    function createTree(focusId) {
        var depth = {};
        var waiting = {};
        depth[focusId] = 0;
        return {
            /* { parent, depth } when `ev` can be placed now, else null. */
            place: function (ev) {
                if (!ev || depth[ev.id] !== undefined) return null;
                var ref = parentRef(ev);
                if (!ref) return null;
                if (depth[ref.id] === undefined) {
                    var q = waiting[ref.id] || (waiting[ref.id] = {});
                    q[ev.id] = ev;
                    return null;
                }
                if (depth[ref.id] >= MAX_DEPTH) return null;
                depth[ev.id] = depth[ref.id] + 1;
                return { parent: ref.id, depth: depth[ev.id] };
            },
            release: function (id) {
                var q = waiting[id] || {};
                delete waiting[id];
                return Object.keys(q).map(function (k) { return q[k]; });
            },
            forget: function (id) { delete depth[id]; },
            has: function (id) { return depth[id] !== undefined; }
        };
    }

    /* Insert a child wrapper into `holder`, oldest first. */
    function insertByTime(holder, node) {
        var t = Number(node.getAttribute('data-time'));
        for (var i = 0; i < holder.children.length; i++) {
            if (Number(holder.children[i].getAttribute('data-time')) > t) { holder.insertBefore(node, holder.children[i]); return; }
        }
        holder.appendChild(node);
    }

    function mount(doc, container, card, ev, spot) {
        var holder = container;
        if (spot.depth > 1) {
            var parent = doc.getElementById('branch-' + spot.parent);
            if (parent) holder = parent.lastElementChild;
        }
        var branch = doc.createElement('div');
        branch.id = 'branch-' + ev.id;
        branch.setAttribute('data-time', String(ev.created_at));
        var kids = doc.createElement('div');
        kids.className = spot.depth < 4 ? 'ph-branch-kids' : 'ph-branch-kids flat';
        branch.appendChild(card);
        branch.appendChild(kids);
        insertByTime(holder, branch);
    }

    var CSS = '.ph-branch-kids:not(:empty){margin-left:10px;padding-left:12px;border-left:1px dashed var(--t-green-dim);}'
        + '.ph-branch-kids.flat:not(:empty){margin-left:0;padding-left:0;border-left:none;}'
        + '.ph-ancestors:not(:empty){margin:0 0 16px 10px;padding-left:14px;border-left:2px solid var(--t-green-dim);}'
        + '.ph-ancestors .t-quote-card{margin-top:0;margin-bottom:10px;}'
        + '.ph-ancestor-gap{display:block;padding:8px 12px;margin-bottom:10px;font-size:.85em;opacity:.7;border-left:3px solid var(--t-green-dim);color:inherit;}'
        + '@media (max-width:600px){.ph-branch-kids:not(:empty){margin-left:2px;padding-left:6px;}}';

    var api = {
        parentRef: parentRef, rootRef: rootRef, descendantFilters: descendantFilters,
        ancestors: ancestors, createTree: createTree, mount: mount, MAX_DEPTH: MAX_DEPTH
    };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    global.NostrThread = api;
    if (global.document) {
        var s = global.document.createElement('style');
        s.textContent = CSS;
        (global.document.head || global.document.documentElement).appendChild(s);
    }
})(typeof window !== 'undefined' ? window : globalThis);
