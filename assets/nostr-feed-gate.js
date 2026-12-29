/* Decides whether a timeline post is drawn now or waits.

   - While the reader is scrolled down, posts newer than the top of the feed
     wait behind a "new posts" button, so the page does not move under them.
   - With a limit (phones), only the newest posts of the active feed are drawn.
     The rest wait and are drawn as the reader nears the end. */
(function (global) {
    'use strict';

    function timeOf(item) { return (item.repost || item.ev).created_at || 0; }
    function idOf(item) { return (item.repost || item.ev).id; }
    function newestFirst(a, b) { return timeOf(b) - timeOf(a); }

    /* opts.limit      max drawn posts of the active feed, 0 for no limit
       opts.step       how many more to draw per `more()`
       opts.inView(item)   does the item belong to the active feed
       opts.draw(item)
       opts.view()     { count, newest, oldest, reading } of the drawn posts
       opts.evict(lookup)  removes the oldest drawn post and returns its item */
    function createGate(opts) {
        var held = {};
        var waiting = {};
        var drawn = {};
        var items = {};
        var limit = opts.limit || 0;
        var base = limit;
        var step = opts.step || 30;

        function list(map) { return Object.keys(map).map(function (k) { return map[k]; }).sort(newestFirst); }
        function draw(item) { drawn[idOf(item)] = true; if (limit) items[idOf(item)] = item; opts.draw(item); }

        function offer(item) {
            var id = idOf(item);
            if (held[id] || waiting[id]) return 'known';
            if (drawn[id]) { opts.draw(item); return 'known'; }
            if (!opts.inView(item)) {
                if (limit) { waiting[id] = item; return 'wait'; }
                draw(item);
                return 'draw';
            }
            var v = opts.view();
            var t = timeOf(item);
            if (!item.own && !item.cached && v.reading && v.count && t > v.newest) { held[id] = item; return 'hold'; }
            if (limit && !item.own && v.count >= limit && t <= v.oldest) { waiting[id] = item; return 'wait'; }
            draw(item);
            /* Relays answer in any order, so newer posts push the oldest drawn
               ones back into the queue while the reader is still at the top. */
            if (limit && opts.evict && !v.reading) {
                for (var extra = v.count + 1 - limit; extra > 0; extra--) {
                    var old = opts.evict(function (oid) { return items[oid]; });
                    if (!old) break;
                    delete drawn[idOf(old)];
                    waiting[idOf(old)] = old;
                }
            }
            return 'draw';
        }

        /* Draw waiting posts of the active feed up to the limit. */
        function fill() {
            var room = limit ? limit - opts.view().count : Infinity;
            var n = 0;
            list(waiting).forEach(function (item) {
                if (n >= room || !opts.inView(item)) return;
                delete waiting[idOf(item)];
                draw(item);
                n++;
            });
            return n;
        }

        function release() {
            var items = list(held);
            held = {};
            items.forEach(function (item) {
                if (limit && !opts.inView(item)) waiting[idOf(item)] = item; else draw(item);
            });
            return items.length;
        }

        return {
            offer: offer, fill: fill, release: release,
            heldCount: function () { return list(held).filter(opts.inView).length; },
            waitingCount: function () { return list(waiting).filter(opts.inView).length; },
            more: function () { if (limit) limit = Math.max(limit, opts.view().count) + step; return fill(); },
            /* The reader switched feeds. */
            reset: function () {
                list(held).forEach(function (item) { waiting[idOf(item)] = item; });
                held = {};
                limit = base;
                return fill();
            },
            drop: function (id) {
                [held, waiting].forEach(function (map) {
                    Object.keys(map).forEach(function (k) { if (k === id || map[k].ev.id === id) delete map[k]; });
                });
            }
        };
    }

    function pillLabel(n) { return '[ ↑ ' + (n > 99 ? '99+' : n) + ' new post' + (n === 1 ? '' : 's') + ' ]'; }

    /* Browser wiring. `opts` as above without `view`; plus opts.container and
       opts.isShown(card). */
    function mount(opts) {
        var doc = global.document;
        var box = opts.container;
        var style = doc.createElement('style');
        style.textContent = '.ph-newpill{position:fixed;top:12px;left:50%;transform:translateX(-50%);z-index:900;'
            + 'background:var(--t-green,#00ff41);color:var(--bg-base,#000);border:1px solid var(--t-green,#00ff41);'
            + 'font:inherit;font-weight:bold;font-size:13px;padding:10px 16px;cursor:pointer;text-shadow:none;'
            + 'box-shadow:0 4px 16px rgba(0,0,0,.7);white-space:nowrap;}.ph-newpill[hidden]{display:none;}';
        doc.head.appendChild(style);
        var pill = doc.createElement('button');
        pill.type = 'button';
        pill.className = 'ph-newpill';
        pill.hidden = true;
        pill.setAttribute('aria-live', 'polite');
        doc.body.appendChild(pill);

        function reading() { return box.getBoundingClientRect().top < -200; }

        var gate = createGate({
            limit: opts.limit, step: opts.step, inView: opts.inView, draw: opts.draw,
            evict: function (lookup) {
                for (var i = box.children.length - 1; i >= 0; i--) {
                    var c = box.children[i];
                    if (!opts.isShown(c)) continue;
                    var item = lookup(c.id.replace('post-', ''));
                    if (!item || item.own) return null;
                    c.remove();
                    return item;
                }
                return null;
            },
            view: function () {
                var count = 0, newest = 0, oldest = 0, kids = box.children;
                for (var i = 0; i < kids.length; i++) {
                    if (!opts.isShown(kids[i])) continue;
                    var t = parseInt(kids[i].dataset.time, 10) || 0;
                    if (!count) newest = t;
                    oldest = t;
                    count++;
                }
                return { count: count, newest: newest, oldest: oldest, reading: count > 0 && reading() };
            }
        });

        function paint() {
            var n = gate.heldCount();
            pill.hidden = !n;
            if (n) pill.textContent = pillLabel(n);
        }
        function release() { gate.release(); paint(); }

        pill.addEventListener('click', function () {
            release();
            var top = box.getBoundingClientRect().top + global.scrollY - 70;
            global.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
        });
        global.addEventListener('ph-refresh', release);
        global.addEventListener('scroll', function () {
            if (!pill.hidden && box.getBoundingClientRect().top > -40) release();
        }, { passive: true });

        return {
            offer: function (item) { var r = gate.offer(item); if (r === 'hold') paint(); return r; },
            release: release,
            fill: gate.fill,
            more: gate.more,
            waitingCount: gate.waitingCount,
            reset: function () { gate.reset(); paint(); },
            drop: function (id) { gate.drop(id); paint(); }
        };
    }

    var api = { createGate: createGate, pillLabel: pillLabel, mount: mount };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    global.NostrFeedGate = api;
})(typeof window !== 'undefined' ? window : globalThis);
