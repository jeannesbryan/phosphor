/* Open Graph HTML for a shared Phosphor profile, note, or article.

   Crawlers do not run the page scripts, so a shared link used to show the
   same generic Phosphor card. This Pages Function fetches the event from
   public relays and rewrites the meta tags. If the relays are silent, the
   original page is returned unchanged.
*/

const RELAYS = [
    'wss://relay.damus.io',
    'wss://nos.lol',
    'wss://relay.primal.net',
    'wss://purplepag.es'
];
const TIMEOUT_MS = 4000;
const HEX64 = /^[0-9a-f]{64}$/;
const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const GENERATOR = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];

function polymod(values) {
    let chk = 1;
    for (let i = 0; i < values.length; i++) {
        const top = chk >>> 25;
        chk = ((chk & 0x1ffffff) << 5) ^ values[i];
        for (let j = 0; j < 5; j++) if ((top >>> j) & 1) chk ^= GENERATOR[j];
    }
    return chk >>> 0;
}

function hrpExpand(hrp) {
    const out = [];
    for (let i = 0; i < hrp.length; i++) out.push(hrp.charCodeAt(i) >>> 5);
    out.push(0);
    for (let i = 0; i < hrp.length; i++) out.push(hrp.charCodeAt(i) & 31);
    return out;
}

function convertBits(data, from, to) {
    let acc = 0, bits = 0;
    const out = [];
    for (let i = 0; i < data.length; i++) {
        acc = (acc << from) | data[i];
        bits += from;
        while (bits >= to) {
            bits -= to;
            out.push((acc >>> bits) & ((1 << to) - 1));
        }
    }
    return out;
}

function bech32Decode(str) {
    if (typeof str !== 'string' || str.length < 8 || str.length > 2000) return null;
    if (str !== str.toLowerCase() && str !== str.toUpperCase()) return null;
    const lower = str.toLowerCase();
    const pos = lower.lastIndexOf('1');
    if (pos < 1 || pos + 7 > lower.length) return null;
    const hrp = lower.slice(0, pos);
    const data = [];
    for (let i = pos + 1; i < lower.length; i++) {
        const v = CHARSET.indexOf(lower.charAt(i));
        if (v === -1) return null;
        data.push(v);
    }
    if (polymod(hrpExpand(hrp).concat(data)) !== 1) return null;
    const bytes = convertBits(data.slice(0, -6), 5, 8);
    let hex = '';
    for (let i = 0; i < bytes.length; i++) hex += (bytes[i] < 16 ? '0' : '') + bytes[i].toString(16);
    return { hrp, bytes, hex };
}

function tlvId(bytes) {
    let i = 0;
    while (i + 2 <= bytes.length) {
        const type = bytes[i], len = bytes[i + 1];
        if (i + 2 + len > bytes.length) return null;
        if (type === 0 && len === 32) {
            let hex = '';
            for (let j = 0; j < 32; j++) hex += (bytes[i + 2 + j] < 16 ? '0' : '') + bytes[i + 2 + j].toString(16);
            return hex;
        }
        i += 2 + len;
    }
    return null;
}

export function resolvePointer(raw) {
    const s = String(raw || '').trim().replace(/^nostr:/, '');
    if (HEX64.test(s)) return { hex: s.toLowerCase() };
    const d = bech32Decode(s);
    if (!d) return null;
    if ((d.hrp === 'npub' || d.hrp === 'note') && d.bytes.length === 32) return { hex: d.hex, hrp: d.hrp };
    if (d.hrp === 'nprofile' || d.hrp === 'nevent') {
        const id = tlvId(d.bytes);
        return id ? { hex: id, hrp: d.hrp } : null;
    }
    return null;
}

function escapeHtml(s) {
    return String(s || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function clip(s, n) {
    const t = String(s || '').replace(/\s+/g, ' ').trim();
    return t.length > n ? t.slice(0, n - 1) + '…' : t;
}

function queryRelay(url, filter) {
    return new Promise((resolve) => {
        let settled = false;
        const done = (ev) => {
            if (settled) return;
            settled = true;
            try { ws.close(); } catch (e) {}
            resolve(ev);
        };
        let ws;
        try { ws = new WebSocket(url); } catch (e) { resolve(null); return; }
        const timer = setTimeout(() => done(null), TIMEOUT_MS);
        ws.addEventListener('open', () => {
            try { ws.send(JSON.stringify(['REQ', 'og', filter])); } catch (e) { done(null); }
        });
        ws.addEventListener('message', (event) => {
            let data;
            try { data = JSON.parse(event.data); } catch (e) { return; }
            if (data && data[0] === 'EVENT' && data[2]) {
                clearTimeout(timer);
                done(data[2]);
            } else if (data && data[0] === 'EOSE') {
                clearTimeout(timer);
                done(null);
            }
        });
        ws.addEventListener('error', () => { clearTimeout(timer); done(null); });
    });
}

async function firstEvent(filter) {
    const jobs = RELAYS.map((url) => queryRelay(url, filter));
    const found = await Promise.race([
        Promise.all(jobs).then((list) => list.find(Boolean) || null),
        new Promise((resolve) => setTimeout(() => resolve(null), TIMEOUT_MS + 200))
    ]);
    return found;
}

function rewrite(html, meta) {
    const title = escapeHtml(meta.title);
    const desc = escapeHtml(meta.description);
    const image = escapeHtml(meta.image || 'https://phosphor-nostr.pages.dev/og-image.png');
    return html
        .replace(/<title>[^<]*<\/title>/i, '<title>' + title + '</title>')
        .replace(/<meta property="og:title" content="[^"]*"/i, '<meta property="og:title" content="' + title + '"')
        .replace(/<meta property="og:description" content="[^"]*"/i, '<meta property="og:description" content="' + desc + '"')
        .replace(/<meta property="og:image" content="[^"]*"/i, '<meta property="og:image" content="' + image + '"')
        .replace(/<meta name="twitter:title" content="[^"]*"/i, '<meta name="twitter:title" content="' + title + '"')
        .replace(/<meta name="twitter:description" content="[^"]*"/i, '<meta name="twitter:description" content="' + desc + '"')
        .replace(/<meta name="twitter:image" content="[^"]*"/i, '<meta name="twitter:image" content="' + image + '"');
}

export async function previewFor(url) {
    const path = url.pathname.replace(/\/+$/, '') || '/';
    if (path.endsWith('profile.html') || path.endsWith('/profile')) {
        const ptr = resolvePointer(url.searchParams.get('pubkey') || '');
        if (!ptr) return null;
        const ev = await firstEvent({ kinds: [0], authors: [ptr.hex], limit: 1 });
        if (!ev) return null;
        let meta = {};
        try { meta = JSON.parse(ev.content) || {}; } catch (e) { meta = {}; }
        const name = meta.display_name || meta.name || 'Nostr profile';
        return {
            title: name + ' · Phosphor',
            description: clip(meta.about || ('Profile of ' + name), 200),
            image: /^https:\/\//i.test(meta.picture || '') ? meta.picture : ''
        };
    }
    if (path.endsWith('thread.html') || path.endsWith('/thread')) {
        const ptr = resolvePointer(url.searchParams.get('id') || '');
        if (!ptr) return null;
        const ev = await firstEvent({ ids: [ptr.hex], limit: 1 });
        if (!ev) return null;
        return {
            title: 'Note · Phosphor',
            description: clip(ev.content || 'A Nostr note', 200),
            image: ''
        };
    }
    if (path.endsWith('notes.html') || path.endsWith('/notes')) {
        const d = url.searchParams.get('d') || '';
        const author = resolvePointer(url.searchParams.get('author') || '');
        if (!d || !author) return null;
        const ev = await firstEvent({ kinds: [30023], authors: [author.hex], '#d': [d], limit: 1 });
        if (!ev) return null;
        let title = 'Article';
        let image = '';
        (ev.tags || []).forEach((t) => {
            if (t[0] === 'title' && t[1]) title = t[1];
            if (t[0] === 'image' && /^https:\/\//i.test(t[1] || '')) image = t[1];
        });
        return { title: title + ' · Phosphor', description: clip(ev.content || title, 200), image };
    }
    return null;
}

export async function onRequest(context) {
    const res = await context.next();
    const type = String(res.headers.get('content-type') || '');
    if (!/text\/html/i.test(type)) return res;
    try {
        const meta = await previewFor(new URL(context.request.url));
        if (!meta) return res;
        const html = rewrite(await res.text(), meta);
        const headers = new Headers(res.headers);
        headers.set('content-type', 'text/html; charset=utf-8');
        return new Response(html, { status: res.status, headers });
    } catch (e) {
        return res;
    }
}
