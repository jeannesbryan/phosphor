/* Open Graph preview for a URL that appeared in a note.

   A browser cannot read theconversation.com from phosphor-nostr.pages.dev:
   the article answers without Access-Control-Allow-Origin, so fetch() fails
   and the note stays a bare link. Amethyst is a native app, so it can read
   the HTML. This Pages Function does that read on the server and returns
   only the preview fields.

   GET /og?url=https://example.com/article
*/

const MAX_HTML = 200000;
const TIMEOUT_MS = 8000;

function isPrivateHost(host) {
    const h = String(host || '').toLowerCase().replace(/^\[|\]$/g, '');
    if (!h || h === 'localhost' || h.endsWith('.localhost')) return true;
    if (h === '::1' || h === '0.0.0.0') return true;
    if (/^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h)) return true;
    if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(h)) return true;
    if (h.indexOf('.') === -1 && h.indexOf(':') === -1) return true;
    if (/^\d+\.\d+\.\d+\.\d+$/.test(h) || h.indexOf(':') !== -1) return true;
    if (/\.(local|internal|lan|home|corp)$/.test(h)) return true;
    return false;
}

function safeHttpsUrl(raw) {
    if (typeof raw !== 'string') return null;
    const s = raw.trim();
    if (!s || /["'<>\\\s`]/.test(s)) return null;
    let u;
    try { u = new URL(s); } catch (e) { return null; }
    if (u.protocol !== 'https:') return null;
    if (u.username || u.password) return null;
    if (isPrivateHost(u.hostname)) return null;
    return u;
}

function decodeEntities(s) {
    return String(s || '')
        .replace(/&amp;/g, '&')
        .replace(/&quot;/g, '"')
        .replace(/&#39;|&apos;/g, "'")
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&#(\d+);/g, (_, n) => {
            const c = Number(n);
            return c > 0 && c < 65536 ? String.fromCharCode(c) : '';
        });
}

function metaContent(html, keys) {
    for (const key of keys) {
        const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        /* Capture the opening quote and close on that same quote, so an
           apostrophe inside a double-quoted value (and a double quote inside
           a single-quoted value) is kept instead of ending the match. */
        const propFirst = new RegExp(
            '<meta\\b[^>]*?(?:property|name)\\s*=\\s*(["\'])' + escaped + '\\1[^>]*?content\\s*=\\s*(["\'])((?:(?!\\2)[\\s\\S])*)\\2',
            'i'
        );
        const contentFirst = new RegExp(
            '<meta\\b[^>]*?content\\s*=\\s*(["\'])((?:(?!\\1)[\\s\\S])*)\\1[^>]*?(?:property|name)\\s*=\\s*(["\'])' + escaped + '\\3',
            'i'
        );
        const propMatch = propFirst.exec(html);
        const contentMatch = propMatch ? null : contentFirst.exec(html);
        const raw = propMatch ? propMatch[3] : (contentMatch ? contentMatch[2] : '');
        if (raw && raw.trim()) return decodeEntities(raw.trim());
    }
    return '';
}

export function parseOpenGraph(html, pageUrl) {
    if (typeof html !== 'string' || !html) return null;
    const title = metaContent(html, ['og:title', 'twitter:title'])
        || ((/<title\b[^>]*>([^<]{1,300})<\/title>/i.exec(html) || [])[1] || '').trim();
    const description = metaContent(html, ['og:description', 'twitter:description', 'description']);
    let image = metaContent(html, ['og:image', 'og:image:url', 'twitter:image', 'twitter:image:src']);
    const site = metaContent(html, ['og:site_name']);
    if (image) {
        try { image = new URL(image, pageUrl).href; } catch (e) { image = ''; }
        if (image && !safeHttpsUrl(image)) image = '';
    }
    const cleanTitle = decodeEntities(title).replace(/\s+/g, ' ').trim();
    if (!cleanTitle && !description && !image) return null;
    return {
        url: pageUrl,
        title: cleanTitle.slice(0, 200),
        description: decodeEntities(description).replace(/\s+/g, ' ').trim().slice(0, 300),
        image: image || '',
        site: decodeEntities(site).replace(/\s+/g, ' ').trim().slice(0, 80)
    };
}

async function fetchHtml(startUrl) {
    let current = startUrl;
    for (let hop = 0; hop < 4; hop++) {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
        let res;
        try {
            res = await fetch(current.href, {
                method: 'GET',
                redirect: 'manual',
                signal: ctrl.signal,
                headers: {
                    'Accept': 'text/html,application/xhtml+xml',
                    'User-Agent': 'PhosphorOpenGraph/1.0 (+https://phosphor-nostr.pages.dev)'
                }
            });
        } finally {
            clearTimeout(timer);
        }
        if (res.status >= 300 && res.status < 400) {
            const loc = res.headers.get('location');
            if (!loc) return null;
            const next = safeHttpsUrl(new URL(loc, current.href).href);
            if (!next) return null;
            current = next;
            continue;
        }
        if (!res.ok) return null;
        const type = String(res.headers.get('content-type') || '');
        if (type && !/text\/html|application\/xhtml\+xml/i.test(type)) return null;
        const buf = await res.arrayBuffer();
        const slice = buf.byteLength > MAX_HTML ? buf.slice(0, MAX_HTML) : buf;
        return { url: current.href, html: new TextDecoder('utf-8').decode(slice) };
    }
    return null;
}

export async function onRequestGet(context) {
    const reqUrl = new URL(context.request.url);
    const target = safeHttpsUrl(reqUrl.searchParams.get('url') || '');
    const headers = {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'public, max-age=3600',
        'access-control-allow-origin': '*'
    };
    if (!target) {
        return new Response(JSON.stringify({ error: 'invalid-url' }), { status: 400, headers });
    }
    try {
        const page = await fetchHtml(target);
        const preview = page ? parseOpenGraph(page.html, page.url) : null;
        if (!preview) {
            return new Response(JSON.stringify({ error: 'no-preview' }), { status: 404, headers });
        }
        return new Response(JSON.stringify(preview), { status: 200, headers });
    } catch (e) {
        return new Response(JSON.stringify({ error: 'fetch-failed' }), { status: 502, headers });
    }
}
