/* NIP-46 remote signing.

   The Bunker tab used to treat the URI as a login by itself: it stored the
   remote-signer pubkey from `bunker://<pubkey>` and never opened a socket.
   NIP-46 is explicit that the URI pubkey is the remote signer, which MAY
   differ from the user pubkey, and that the client MUST call get_public_key
   after connect. Until that call, every later signEvent failed because no
   signer had been installed.

   This module:
   - parses a bunker:// URI (remote-signer pubkey, relays, optional secret)
   - generates a disposable client keypair
   - talks kind 24133 over the URI relays, NIP-44 first and NIP-04 as fallback
   - installs window.nostr so the rest of Phosphor can keep calling signEvent

   Crypto, sockets and clocks are injected so the protocol can be tested
   without a bunker, a relay, or a CDN.
*/
(function (global) {
    'use strict';

    var KIND = 24133;
    var HEX64 = /^[0-9a-f]{64}$/;
    var TOOLS_URL = '/assets/vendor/nostr-tools-2.24.1.esm.js';
    var CLIENT_META = {
        name: 'Phosphor',
        url: 'https://phosphor-nostr.pages.dev'
    };

    function hexFromBytes(bytes) {
        var s = '';
        for (var i = 0; i < bytes.length; i++) s += (bytes[i] < 16 ? '0' : '') + bytes[i].toString(16);
        return s;
    }

    function bytesFromHex(hex) {
        if (typeof hex !== 'string' || !HEX64.test(hex)) return null;
        var out = new Uint8Array(32);
        for (var i = 0; i < 32; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
        return out;
    }

    function randomId() {
        var bytes = new Uint8Array(8);
        if (global.crypto && crypto.getRandomValues) crypto.getRandomValues(bytes);
        else for (var i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
        return hexFromBytes(bytes);
    }

    function isRelayUrl(u) {
        return typeof u === 'string' && /^wss?:\/\/[^\s]+$/i.test(u.trim());
    }

    /* bunker://<remote-signer-pubkey>?relay=wss://...&secret=...
       The host is the remote signer, never assumed to be the user. */
    function randomSecret() {
        var bytes = new Uint8Array(8);
        if (global.crypto && crypto.getRandomValues) crypto.getRandomValues(bytes);
        else for (var i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
        return hexFromBytes(bytes);
    }

    /* nostrconnect://<client-pubkey>?relay=...&secret=...&name=Phosphor
       The client starts the connection; the signer answers. */
    function buildNostrConnectUri(opts) {
        opts = opts || {};
        var pk = String(opts.clientPubkey || '').toLowerCase();
        if (!HEX64.test(pk)) return { ok: false, reason: 'pubkey' };
        var relays = (opts.relays || []).filter(isRelayUrl);
        if (!relays.length) return { ok: false, reason: 'relay' };
        var secret = opts.secret || randomSecret();
        var params = [];
        relays.forEach(function (r) { params.push('relay=' + encodeURIComponent(r)); });
        params.push('secret=' + encodeURIComponent(secret));
        params.push('name=' + encodeURIComponent(opts.name || CLIENT_META.name));
        params.push('url=' + encodeURIComponent(opts.url || CLIENT_META.url));
        params.push('perms=' + encodeURIComponent(opts.perms || 'sign_event,get_public_key,nip44_encrypt,nip44_decrypt'));
        return { ok: true, uri: 'nostrconnect://' + pk + '?' + params.join('&'), secret: secret, relays: relays, clientPubkey: pk };
    }

    function bunkerUriFrom(remotePubkey, relays) {
        var params = (relays || []).map(function (r) { return 'relay=' + encodeURIComponent(r); });
        return 'bunker://' + remotePubkey + (params.length ? '?' + params.join('&') : '');
    }

    function parseBunkerUri(input) {
        var raw = typeof input === 'string' ? input.trim() : '';
        if (raw.indexOf('bunker://') !== 0) return { ok: false, reason: 'scheme' };
        var url;
        try { url = new URL(raw); } catch (e) { return { ok: false, reason: 'parse' }; }
        var remote = String(url.hostname || url.pathname.replace(/^\/\//, '') || '').toLowerCase();
        if (!HEX64.test(remote)) return { ok: false, reason: 'pubkey' };
        var relays = [];
        url.searchParams.getAll('relay').forEach(function (r) {
            var u = String(r || '').trim();
            if (isRelayUrl(u) && relays.indexOf(u) === -1) relays.push(u);
        });
        if (!relays.length) return { ok: false, reason: 'relay' };
        var secret = url.searchParams.get('secret');
        return {
            ok: true,
            uri: raw,
            remotePubkey: remote,
            relays: relays,
            secret: secret ? String(secret) : ''
        };
    }

    function defaultLoadTools() {
        return import(TOOLS_URL);
    }

    function conversationKey(tools, sk, pubkey) {
        if (tools.nip44 && tools.nip44.v2 && typeof tools.nip44.v2.utils.getConversationKey === 'function') {
            return tools.nip44.v2.utils.getConversationKey(sk, pubkey);
        }
        if (tools.nip44 && typeof tools.nip44.getConversationKey === 'function') {
            return tools.nip44.getConversationKey(sk, pubkey);
        }
        throw new Error('nip44-unavailable');
    }

    function nip44Encrypt(tools, sk, pubkey, plain) {
        var key = conversationKey(tools, sk, pubkey);
        if (tools.nip44.v2 && typeof tools.nip44.v2.encrypt === 'function') return tools.nip44.v2.encrypt(plain, key);
        return tools.nip44.encrypt(plain, key);
    }

    function nip44Decrypt(tools, sk, pubkey, cipher) {
        var key = conversationKey(tools, sk, pubkey);
        if (tools.nip44.v2 && typeof tools.nip44.v2.decrypt === 'function') return tools.nip44.v2.decrypt(cipher, key);
        return tools.nip44.decrypt(cipher, key);
    }

    function decryptContent(tools, sk, remotePubkey, content) {
        try {
            return { ok: true, plain: nip44Decrypt(tools, sk, remotePubkey, content), scheme: 'nip44' };
        } catch (e) {
            if (typeof content === 'string' && content.indexOf('?iv=') !== -1 && tools.nip04) {
                try {
                    return { ok: true, plain: tools.nip04.decrypt(sk, remotePubkey, content), scheme: 'nip04' };
                } catch (e2) { /* fall through */ }
            }
            return { ok: false };
        }
    }

    function encryptContent(tools, sk, remotePubkey, plain, scheme) {
        if (scheme === 'nip04' && tools.nip04) return tools.nip04.encrypt(sk, remotePubkey, plain);
        return nip44Encrypt(tools, sk, remotePubkey, plain);
    }

    function createClient(opts) {
        opts = opts || {};
        var parsed = opts.parsed;
        var tools = opts.tools;
        var clientSk = opts.clientSk;
        var clientPk = opts.clientPk;
        var openSocket = opts.openSocket || function (url) { return new WebSocket(url); };
        var now = opts.now || function () { return Math.floor(Date.now() / 1000); };
        var timeoutMs = typeof opts.timeoutMs === 'number' ? opts.timeoutMs : 25000;
        var onAuthUrl = opts.onAuthUrl || function (href) {
            if (global.open) global.open(href, '_blank', 'noopener,noreferrer');
        };
        var sockets = [];
        var pending = {};
        var scheme = 'nip44';
        var closed = false;
        var subId = 'nip46-' + randomId();

        function publish(event) {
            var frame = JSON.stringify(['EVENT', event]);
            sockets.forEach(function (sock) {
                try {
                    if (sock && sock.readyState === 1) sock.send(frame);
                } catch (e) { /* a dead relay is not a failed request */ }
            });
        }

        function handleEvent(ev) {
            if (!ev || ev.kind !== KIND || ev.pubkey !== parsed.remotePubkey) return;
            var tags = Array.isArray(ev.tags) ? ev.tags : [];
            var addressed = tags.some(function (t) { return Array.isArray(t) && t[0] === 'p' && t[1] === clientPk; });
            if (!addressed) return;
            var dec = decryptContent(tools, clientSk, parsed.remotePubkey, ev.content);
            if (!dec.ok) return;
            if (dec.scheme === 'nip04') scheme = 'nip04';
            var msg;
            try { msg = JSON.parse(dec.plain); } catch (e) { return; }
            if (!msg || typeof msg.id !== 'string' || !pending[msg.id]) return;
            if (msg.result === 'auth_url' && typeof msg.error === 'string') {
                try { onAuthUrl(msg.error); } catch (e) { /* the wait continues */ }
                return;
            }
            var waiter = pending[msg.id];
            delete pending[msg.id];
            if (msg.error) waiter.reject(new Error(String(msg.error)));
            else waiter.resolve(msg.result);
        }

        function attach(sock) {
            sock.onmessage = function (event) {
                var data;
                try { data = JSON.parse(event.data); } catch (e) { return; }
                if (data && data[0] === 'EVENT' && data[2]) handleEvent(data[2]);
            };
            var sendSub = function () {
                try {
                    sock.send(JSON.stringify(['REQ', subId, { kinds: [KIND], '#p': [clientPk] }]));
                } catch (e) { /* retry on the next open */ }
            };
            if (sock.readyState === 1) sendSub();
            else sock.onopen = sendSub;
        }

        function connectSockets() {
            parsed.relays.forEach(function (url) {
                var sock = openSocket(url);
                sockets.push(sock);
                attach(sock);
            });
        }

        function request(method, params) {
            return new Promise(function (resolve, reject) {
                if (closed) { reject(new Error('closed')); return; }
                var id = randomId();
                var timer = setTimeout(function () {
                    if (!pending[id]) return;
                    delete pending[id];
                    reject(new Error('timeout'));
                }, timeoutMs);
                pending[id] = {
                    resolve: function (v) { clearTimeout(timer); resolve(v); },
                    reject: function (e) { clearTimeout(timer); reject(e); }
                };
                var payload = JSON.stringify({ id: id, method: method, params: params || [] });
                var unsigned = {
                    kind: KIND,
                    created_at: now(),
                    tags: [['p', parsed.remotePubkey]],
                    content: encryptContent(tools, clientSk, parsed.remotePubkey, payload, scheme),
                    pubkey: clientPk
                };
                var signed = tools.finalizeEvent(unsigned, clientSk);
                publish(signed);
            });
        }

        function waitForOpen() {
            return new Promise(function (resolve, reject) {
                var started = Date.now();
                (function poll() {
                    if (sockets.some(function (s) { return s && s.readyState === 1; })) { resolve(); return; }
                    if (Date.now() - started > timeoutMs) { reject(new Error('relay')); return; }
                    setTimeout(poll, 40);
                })();
            });
        }

        return {
            clientPk: clientPk,
            remotePubkey: parsed.remotePubkey,
            relays: parsed.relays.slice(),
            connect: function () {
                connectSockets();
                return waitForOpen().then(function () {
                    var params = [parsed.remotePubkey];
                    if (parsed.secret) params.push(parsed.secret);
                    else params.push('');
                    params.push('');
                    params.push(JSON.stringify(CLIENT_META));
                    return request('connect', params);
                }).then(function (result) {
                    if (parsed.secret && result !== 'ack' && result !== parsed.secret) {
                        throw new Error('secret');
                    }
                    return request('get_public_key', []);
                }).then(function (userPubkey) {
                    userPubkey = String(userPubkey || '').toLowerCase();
                    if (!HEX64.test(userPubkey)) throw new Error('user-pubkey');
                    request('switch_relays', []).then(function (next) {
                        if (!Array.isArray(next) || !next.length) return;
                        var relays = next.filter(isRelayUrl);
                        if (relays.length) parsed.relays = relays;
                    }).catch(function () { /* optional */ });
                    return userPubkey;
                });
            },
            restore: function () {
                connectSockets();
                return waitForOpen().then(function () {
                    return request('get_public_key', []);
                }).then(function (userPubkey) {
                    userPubkey = String(userPubkey || '').toLowerCase();
                    if (!HEX64.test(userPubkey)) throw new Error('user-pubkey');
                    return userPubkey;
                });
            },
            signEvent: function (template) {
                var body = {
                    kind: template.kind,
                    created_at: template.created_at,
                    tags: template.tags || [],
                    content: template.content || '',
                    pubkey: template.pubkey
                };
                return request('sign_event', [JSON.stringify(body)]).then(function (raw) {
                    var signed = typeof raw === 'string' ? JSON.parse(raw) : raw;
                    if (!signed || !signed.id || !signed.sig) throw new Error('sign');
                    return signed;
                });
            },
            close: function () {
                closed = true;
                Object.keys(pending).forEach(function (id) {
                    pending[id].reject(new Error('closed'));
                    delete pending[id];
                });
                sockets.forEach(function (sock) {
                    try { sock.close(); } catch (e) { /* already closed */ }
                });
                sockets = [];
            }
        };
    }

    function installSigner(userPubkey, client) {
        if (!userPubkey || !client) return false;
        global.nostr = {
            getPublicKey: function () { return Promise.resolve(userPubkey); },
            signEvent: function (eventTemplate) { return client.signEvent(eventTemplate); }
        };
        global.__phosphorBunker = client;
        return true;
    }

    function generateClientKey(tools) {
        var sk = tools.generateSecretKey();
        return { sk: sk, pk: tools.getPublicKey(sk), hex: hexFromBytes(sk) };
    }

    /* Login: connect, learn the user pubkey, persist the client key. */
    function login(uri, opts) {
        opts = opts || {};
        var parsed = parseBunkerUri(uri);
        if (!parsed.ok) return Promise.resolve({ ok: false, reason: parsed.reason });
        var load = opts.loadTools || defaultLoadTools;
        return Promise.resolve().then(load).then(function (tools) {
            var key = opts.clientKey || generateClientKey(tools);
            var client = createClient({
                parsed: parsed,
                tools: tools,
                clientSk: key.sk,
                clientPk: key.pk,
                openSocket: opts.openSocket,
                timeoutMs: opts.timeoutMs,
                onAuthUrl: opts.onAuthUrl,
                now: opts.now
            });
            return client.connect().then(function (userPubkey) {
                installSigner(userPubkey, client);
                return {
                    ok: true,
                    pubkey: userPubkey,
                    clientSkHex: key.hex,
                    uri: parsed.uri,
                    client: client
                };
            }).catch(function (err) {
                client.close();
                return { ok: false, reason: String(err && err.message || err) };
            });
        }).catch(function (err) {
            return { ok: false, reason: String(err && err.message || err) };
        });
    }

    /* Client-initiated NIP-46: show a nostrconnect URI, wait for the signer's
       connect response, then learn the user pubkey the same way bunker login does. */
    function loginNostrConnect(opts) {
        opts = opts || {};
        var load = opts.loadTools || defaultLoadTools;
        var relays = (opts.relays || []).filter(isRelayUrl);
        if (!relays.length) return Promise.resolve({ ok: false, reason: 'relay' });
        var timeoutMs = typeof opts.timeoutMs === 'number' ? opts.timeoutMs : 120000;
        return Promise.resolve().then(load).then(function (tools) {
            var key = opts.clientKey || generateClientKey(tools);
            var built = buildNostrConnectUri({
                clientPubkey: key.pk,
                relays: relays,
                secret: opts.secret,
                name: opts.name,
                url: opts.url,
                perms: opts.perms
            });
            if (!built.ok) return { ok: false, reason: built.reason };
            if (typeof opts.onUri === 'function') opts.onUri(built.uri);
            var openSocket = opts.openSocket || function (url) { return new WebSocket(url); };
            var sockets = [];
            var closed = false;
            function closeAll() {
                closed = true;
                sockets.forEach(function (sock) { try { sock.close(); } catch (e) {} });
            }
            return new Promise(function (resolve) {
                var timer = setTimeout(function () {
                    closeAll();
                    resolve({ ok: false, reason: 'timeout' });
                }, timeoutMs);
                function onFrame(event) {
                    if (closed) return;
                    var data;
                    try { data = JSON.parse(event.data); } catch (e) { return; }
                    if (!data || data[0] !== 'EVENT' || !data[2]) return;
                    var ev = data[2];
                    if (ev.kind !== KIND || !HEX64.test(String(ev.pubkey || ''))) return;
                    var tags = Array.isArray(ev.tags) ? ev.tags : [];
                    var addressed = tags.some(function (t) { return Array.isArray(t) && t[0] === 'p' && t[1] === key.pk; });
                    if (!addressed) return;
                    var dec = decryptContent(tools, key.sk, ev.pubkey, ev.content);
                    if (!dec.ok) return;
                    var msg;
                    try { msg = JSON.parse(dec.plain); } catch (e) { return; }
                    if (!msg || msg.result !== built.secret) return;
                    clearTimeout(timer);
                    closeAll();
                    var uri = bunkerUriFrom(ev.pubkey, built.relays);
                    restore({
                        uri: uri,
                        clientSkHex: key.hex,
                        loadTools: function () { return Promise.resolve(tools); },
                        openSocket: opts.openSocket,
                        timeoutMs: opts.requestTimeoutMs || 25000,
                        onAuthUrl: opts.onAuthUrl
                    }).then(function (result) {
                        if (!result.ok) { resolve(result); return; }
                        resolve({
                            ok: true,
                            pubkey: result.pubkey,
                            clientSkHex: key.hex,
                            uri: uri,
                            client: result.client
                        });
                    });
                }
                built.relays.forEach(function (url) {
                    var sock = openSocket(url);
                    sockets.push(sock);
                    sock.onmessage = onFrame;
                    var sub = function () {
                        try { sock.send(JSON.stringify(['REQ', 'nip46-nc-' + randomId(), { kinds: [KIND], '#p': [key.pk] }])); }
                        catch (e) {}
                    };
                    if (sock.readyState === 1) sub();
                    else sock.onopen = sub;
                });
            });
        }).catch(function (err) {
            return { ok: false, reason: String(err && err.message || err) };
        });
    }

    function restore(opts) {
        opts = opts || {};
        var parsed = parseBunkerUri(opts.uri);
        var sk = bytesFromHex(opts.clientSkHex);
        if (!parsed.ok || !sk) return Promise.resolve({ ok: false, reason: 'missing' });
        var load = opts.loadTools || defaultLoadTools;
        return Promise.resolve().then(load).then(function (tools) {
            var client = createClient({
                parsed: parsed,
                tools: tools,
                clientSk: sk,
                clientPk: tools.getPublicKey(sk),
                openSocket: opts.openSocket,
                timeoutMs: opts.timeoutMs,
                onAuthUrl: opts.onAuthUrl,
                now: opts.now
            });
            return client.restore().then(function (userPubkey) {
                if (opts.expectedPubkey && userPubkey !== opts.expectedPubkey) {
                    client.close();
                    return { ok: false, reason: 'pubkey-mismatch' };
                }
                installSigner(userPubkey, client);
                return { ok: true, pubkey: userPubkey, client: client };
            }).catch(function (err) {
                client.close();
                return { ok: false, reason: String(err && err.message || err) };
            });
        }).catch(function (err) {
            return { ok: false, reason: String(err && err.message || err) };
        });
    }

    var api = {
        KIND: KIND,
        parseBunkerUri: parseBunkerUri,
        buildNostrConnectUri: buildNostrConnectUri,
        bunkerUriFrom: bunkerUriFrom,
        createClient: createClient,
        login: login,
        loginNostrConnect: loginNostrConnect,
        restore: restore,
        installSigner: installSigner,
        hexFromBytes: hexFromBytes,
        bytesFromHex: bytesFromHex
    };

    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    global.NostrBunker = api;
})(typeof window !== 'undefined' ? window : globalThis);
