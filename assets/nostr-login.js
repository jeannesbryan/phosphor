/* The five login flows, in one place.

   Five handlers (extension, bunker, nsec, ncryptsec, unlock) existed in all nine
   pages with up to six variants each. Measuring the differences turned up three real
   bugs, all of which survive only because the code is copied:

   1. Six pages did not check that a pasted key really is an nsec:
          let decoded = nostrTools.nip19.decode(input);
          skBytes = decoded.data;              // no type check
      An npub decodes to 32 bytes, the same length as a secret key, so it is accepted
      and getPublicKey() succeeds with a DIFFERENT identity than the reader asked
      for. Only index, profile and relay checked. Now every flow does.

   2. notifications.html's unlock button never set phosphor_pubkey. The session
      restore requires rawKey AND pubkey, and the locked state has already cleared
      the pubkey, so unlocking on that page could never install a signer. Measured
      with the real session module: it returned 'none' instead of 'restore'.

   3. notifications.html did not remove the legacy phosphor_privkey on a key login
      (3 places, where the other pages had 5). A stale key is a fallback in
      restoreLocalSession, so signing could use a different key than the stored
      pubkey and every event would be rejected by the relay.

   Everything here is plain logic with the storage, the signing tools and the reload
   injected, so all five flows are testable without a browser, a key or a CDN.
*/
(function (global) {
    'use strict';

    var TOOLS = '/assets/vendor/nostr-tools-2.24.1.esm.js';
    var NIP49 = '/assets/vendor/nostr-tools-nip49-2.24.1.esm.js';

    function hexFromBytes(bytes) {
        var s = '';
        for (var i = 0; i < bytes.length; i++) s += (bytes[i] < 16 ? '0' : '') + bytes[i].toString(16);
        return s;
    }

    /* Turn what was pasted into secret-key bytes.

       Accepts an nsec (and REFUSES any other bech32 prefix) or 64 hex characters.
       Returning a reason instead of throwing keeps the caller's message honest: the
       reader is told the key is the wrong kind, not "invalid format". */
    function parseSecretInput(input, nip19) {
        var raw = typeof input === 'string' ? input.trim() : '';
        if (!raw) return { ok: false, reason: 'empty' };

        if (raw.indexOf('nsec1') === 0) {
            if (!nip19 || typeof nip19.decode !== 'function') return { ok: false, reason: 'no-nip19' };
            var decoded;
            try { decoded = nip19.decode(raw); } catch (e) { return { ok: false, reason: 'bad-bech32' }; }
            /* THE guard. An npub is also 32 bytes and would otherwise be accepted. */
            if (!decoded || decoded.type !== 'nsec') return { ok: false, reason: 'not-an-nsec' };
            if (!decoded.data || decoded.data.length !== 32) return { ok: false, reason: 'bad-length' };
            return { ok: true, bytes: decoded.data };
        }

        /* Bare bech32 of another kind (npub1..., note1...) is a mistake worth naming. */
        if (/^(npub|note|nprofile|nevent|naddr)1/.test(raw)) return { ok: false, reason: 'not-an-nsec' };

        if (!/^[0-9a-fA-F]{64}$/.test(raw)) return { ok: false, reason: 'not-hex' };
        var bytes = new Uint8Array(32);
        for (var i = 0; i < 32; i++) bytes[i] = parseInt(raw.substr(i * 2, 2), 16);
        return { ok: true, bytes: bytes };
    }

    /* Write the key set for a flow and remove everything that does not belong to it.

       This is the fix for bug 3: the removal list is not optional and not repeated per
       page. `keep` names the storage keys this flow legitimately keeps. */
    var LEGACY_KEY = 'phosphor_privkey';
    var ALL_KEYS = ['phosphor_pubkey', 'phosphor_ncryptsec', 'phosphor_bunker_uri', 'phosphor_bunker_sk', LEGACY_KEY];
    var SESSION_KEYS = ['phosphor_privkey_temp'];

    function writeSession(storage, session, opts) {
        var write = opts.write || {};
        var keep = opts.keep || [];
        var dropSession = opts.dropSession === true;

        /* The temporary key is SESSION-scoped, so it must never be written to
           localStorage: that would leave a usable secret on disk after the tab
           closes, which is the whole thing sessionStorage exists to avoid. */
        Object.keys(write).forEach(function (k) {
            if (SESSION_KEYS.indexOf(k) !== -1) return;
            storage.setItem(k, write[k]);
        });
        SESSION_KEYS.forEach(function (k) {
            if (dropSession) { session.removeItem(k); return; }
            if (Object.prototype.hasOwnProperty.call(write, k)) { session.setItem(k, write[k]); return; }
            session.removeItem(k);
        });
        ALL_KEYS.forEach(function (k) {
            if (keep.indexOf(k) !== -1) return;
            if (Object.prototype.hasOwnProperty.call(write, k)) return;
            storage.removeItem(k);
        });
        if (!Object.prototype.hasOwnProperty.call(write, 'phosphor_new_account') && storage) {
            storage.removeItem('phosphor_new_account');
        }
    }

    var PUBLIC_BLOSSOM = ['blossom.primal.net', 'blossom.ditto.pub', 'blossom.data.haus'];
    var DEFAULT_RELAYS = ['wss://strfry.jeannesbryan.my.id', 'wss://relay.damus.io', 'wss://nos.lol', 'wss://relay.primal.net'];

    function publicBlossomList(list) {
        var src = Array.isArray(list) && list.length ? list : PUBLIC_BLOSSOM;
        var out = [];
        src.forEach(function (s) {
            var host = String(s || '').replace(/^https?:\/\//i, '').replace(/\/.*$/, '').toLowerCase();
            if (!host || host === 'blossom.jeannesbryan.my.id') return;
            if (out.indexOf(s) === -1) out.push(s);
        });
        return out.length ? out : PUBLIC_BLOSSOM.slice();
    }

    function writeNewAccountNetwork(storage, config) {
        config = config || {};
        var relays = Array.isArray(config.relays) && config.relays.length ? config.relays.slice() : DEFAULT_RELAYS.slice();
        var blossom = publicBlossomList(config.blossom_servers);
        try {
            storage.setItem('phosphor_user_relays', JSON.stringify(relays));
            storage.setItem('phosphor_user_blossom', JSON.stringify(blossom));
        } catch (e) {}
        return { relays: relays, blossom: blossom };
    }

    function announceNewAccount(opts) {
        opts = opts || {};
        var storage = opts.storage || global.localStorage;
        var pubkey = '';
        try { pubkey = storage.getItem('phosphor_pubkey') || ''; } catch (e) { return Promise.resolve({ ok: false }); }
        var pending = '';
        try { pending = storage.getItem('phosphor_new_account') || ''; } catch (e) {}
        if (!pubkey || pending !== pubkey) return Promise.resolve({ ok: false, reason: 'idle' });
        var nostr = opts.nostr || global.nostr;
        if (!nostr || typeof nostr.signEvent !== 'function') return Promise.resolve({ ok: false, reason: 'locked' });

        var relays = [];
        var blossom = [];
        try { relays = JSON.parse(storage.getItem('phosphor_user_relays') || '[]'); } catch (e) { relays = []; }
        try { blossom = JSON.parse(storage.getItem('phosphor_user_blossom') || '[]'); } catch (e) { blossom = []; }
        if (!relays.length) relays = DEFAULT_RELAYS.slice();
        blossom = publicBlossomList(blossom);

        var hub = opts.hub || global.NostrHub;
        var wait = hub && hub.waitForSockets ? hub.waitForSockets(8000) : Promise.resolve([]);
        return wait.then(function (entries) {
            var sockets = (entries || []).map(function (e) { return e.socket || e; }).filter(Boolean);
            if (!sockets.length) return { ok: false, reason: 'offline' };
            var now = Math.floor(Date.now() / 1000);
            var relayTpl = global.NostrOutbox && global.NostrOutbox.buildRelayListEvent
                ? global.NostrOutbox.buildRelayListEvent(relays.map(function (url) { return { url: url, mode: 'both' }; }), { pubkey: pubkey })
                : { kind: 10002, created_at: now, tags: relays.map(function (url) { return ['r', url]; }), content: '', pubkey: pubkey };
            var blossomTpl = {
                kind: 10063,
                created_at: now,
                tags: blossom.map(function (s) { return ['server', /^https?:/i.test(s) ? s : 'https://' + s]; }),
                content: '',
                pubkey: pubkey
            };
            return Promise.resolve(nostr.signEvent(relayTpl)).then(function (signedRelays) {
                return Promise.resolve(nostr.signEvent(blossomTpl)).then(function (signedBlossom) {
                    var publish = global.NostrRelay && global.NostrRelay.publish
                        ? function (ev) { return global.NostrRelay.publish(sockets, ev); }
                        : function () { return Promise.resolve({ accepted: [] }); };
                    return publish(signedRelays).then(function (relayRes) {
                        return publish(signedBlossom).then(function (blossomRes) {
                            var ok = relayRes && relayRes.accepted && relayRes.accepted.length
                                && blossomRes && blossomRes.accepted && blossomRes.accepted.length;
                            if (ok) {
                                try { storage.removeItem('phosphor_new_account'); } catch (e) {}
                                if (global.NostrGuard && global.NostrGuard.applyNetworkPrefs) {
                                    global.NostrGuard.applyNetworkPrefs(signedRelays, pubkey, storage);
                                    global.NostrGuard.applyNetworkPrefs(signedBlossom, pubkey, storage);
                                }
                            }
                            return { ok: !!ok, relays: relayRes, blossom: blossomRes };
                        });
                    });
                });
            });
        }).catch(function () { return { ok: false, reason: 'failed' }; });
    }

    function defaultLoadTools() {
        return Promise.all([import(TOOLS), import(NIP49)]).then(function (m) {
            return { nostrTools: m[0], nip49: m[1] };
        });
    }

    /* The five flows. Each resolves to { ok, pubkey, message } or { ok:false, message }.
       No DOM, no alert, no reload: those belong to the caller. */
    function createFlows(deps) {
        deps = deps || {};
        var storage = deps.storage;
        var session = deps.session;
        var loadTools = deps.loadTools || defaultLoadTools;
        var signer = deps.installSigner || function () { return true; };

        function fail(message) { return { ok: false, message: message }; }

        return {
            /* NIP-07: the extension already holds the key, we only learn the pubkey. */
            extension: function () {
                var ext = deps.getExtension ? deps.getExtension() : global.nostr;
                if (!ext || typeof ext.getPublicKey !== 'function') {
                    return Promise.resolve(fail('> WARNING: NIP-07 extension not found.'));
                }
                return Promise.resolve().then(function () { return ext.getPublicKey(); }).then(function (pubkey) {
                    if (!pubkey) return fail('> ERROR: The extension returned no public key.');
                    writeSession(storage, session, { write: { 'phosphor_pubkey': pubkey }, keep: ['phosphor_pubkey'], dropSession: true });
                    return { ok: true, pubkey: pubkey, message: '> CONNECTION SUCCESSFUL. RELOADING CONFIG...' };
                }).catch(function () {
                    return fail('> ERROR: Login failed.');
                });
            },

            /* NIP-46 bunker: connect, then ask get_public_key. The URI pubkey is
               the remote signer and is not stored as the user identity. */
            bunker: function (input) {
                var uri = typeof input === 'string' ? input.trim() : '';
                if (uri.indexOf('bunker://') !== 0) {
                    return Promise.resolve(fail('> ERROR: Invalid Bunker URI format. Must start with bunker://'));
                }
                var connect = deps.connectBunker
                    || (global.NostrBunker && typeof global.NostrBunker.login === 'function'
                        ? function (u) { return global.NostrBunker.login(u); }
                        : null);
                if (!connect) return Promise.resolve(fail('> ERROR: Bunker module is not loaded.'));
                return Promise.resolve().then(function () { return connect(uri); }).then(function (result) {
                    if (!result || !result.ok || !result.pubkey || !result.clientSkHex) {
                        var reason = result && result.reason;
                        if (reason === 'scheme' || reason === 'parse' || reason === 'pubkey' || reason === 'relay') {
                            return fail('> ERROR: Failed to parse Bunker URI.');
                        }
                        return fail('> ERROR: Bunker connection failed.');
                    }
                    writeSession(storage, session, {
                        write: {
                            'phosphor_pubkey': result.pubkey,
                            'phosphor_bunker_uri': result.uri || uri,
                            'phosphor_bunker_sk': result.clientSkHex || ''
                        },
                        keep: ['phosphor_pubkey', 'phosphor_bunker_uri', 'phosphor_bunker_sk'],
                        dropSession: true
                    });
                    return { ok: true, pubkey: result.pubkey, message: '> BUNKER CONNECTED.' };
                }).catch(function () {
                    return fail('> ERROR: Bunker connection failed.');
                });
            },

            /* Client-initiated NIP-46: Phosphor shows a nostrconnect URI and waits. */
            nostrconnect: function (relays, onUri) {
                var connect = deps.connectNostr
                    || (global.NostrBunker && typeof global.NostrBunker.loginNostrConnect === 'function'
                        ? function (opts) { return global.NostrBunker.loginNostrConnect(opts); }
                        : null);
                if (!connect) return Promise.resolve(fail('> ERROR: Bunker module is not loaded.'));
                return Promise.resolve().then(function () {
                    return connect({ relays: relays || [], onUri: onUri, timeoutMs: 120000 });
                }).then(function (result) {
                    if (!result || !result.ok || !result.pubkey || !result.clientSkHex) {
                        return fail('> ERROR: Signer connection failed.');
                    }
                    writeSession(storage, session, {
                        write: {
                            'phosphor_pubkey': result.pubkey,
                            'phosphor_bunker_uri': result.uri || '',
                            'phosphor_bunker_sk': result.clientSkHex || ''
                        },
                        keep: ['phosphor_pubkey', 'phosphor_bunker_uri', 'phosphor_bunker_sk'],
                        dropSession: true
                    });
                    return { ok: true, pubkey: result.pubkey, message: '> SIGNER CONNECTED.' };
                }).catch(function () {
                    return fail('> ERROR: Signer connection failed.');
                });
            },

            /* A pasted secret key, encrypted with a password before it is stored. */
            nsec: function (input, password) {
                if (!input || !password) return Promise.resolve(fail('> ERROR: Both NSEC and Password are required.'));
                return Promise.resolve().then(loadTools).then(function (m) {
                    var parsed = parseSecretInput(input, m.nostrTools && m.nostrTools.nip19);
                    if (!parsed.ok) {
                        return fail(parsed.reason === 'not-an-nsec'
                            ? '> ERROR: That is not a secret key. A public key (npub) cannot be used to log in.'
                            : '> ERROR: Invalid key format.');
                    }
                    var skBytes = parsed.bytes;
                    var pubkey = m.nostrTools.getPublicKey(skBytes);
                    var ncryptsec = m.nip49.encrypt(skBytes, password);
                    signer(pubkey, skBytes, m.nostrTools);
                    writeSession(storage, session, {
                        write: {
                            'phosphor_pubkey': pubkey,
                            'phosphor_ncryptsec': ncryptsec,
                            'phosphor_privkey_temp': hexFromBytes(skBytes)
                        },
                        keep: ['phosphor_pubkey', 'phosphor_ncryptsec'],
                        dropSession: false
                    });
                    return { ok: true, pubkey: pubkey, message: '> LOCAL SIGNER ENCRYPTED. RELOADING CONFIG...' };
                }).catch(function () {
                    return fail('> ERROR: Invalid key format or processing failed.');
                });
            },

            /* An already-encrypted key plus its password. */
            ncryptsec: function (input, password) {
                if (!input || !password) return Promise.resolve(fail('> ERROR: Key and password required.'));
                return Promise.resolve().then(loadTools).then(function (m) {
                    var skBytes = m.nip49.decrypt(input, password);
                    var pubkey = m.nostrTools.getPublicKey(skBytes);
                    signer(pubkey, skBytes, m.nostrTools);
                    writeSession(storage, session, {
                        write: {
                            'phosphor_pubkey': pubkey,
                            'phosphor_ncryptsec': input,
                            'phosphor_privkey_temp': hexFromBytes(skBytes)
                        },
                        keep: ['phosphor_pubkey', 'phosphor_ncryptsec'],
                        dropSession: false
                    });
                    return { ok: true, pubkey: pubkey, message: '> DECRYPTION SUCCESSFUL. RELOADING...' };
                }).catch(function () {
                    return fail('> ERROR: Decryption failed. Incorrect password?');
                });
            },

            /* Reopen a stored encrypted key for this session.

               Sets the pubkey as well as the temporary key. Bug 2 was exactly the
               omission of that line on one page: without it the restore cannot
               install a signer, so unlocking silently did nothing. */
            /* Make a new key on this device. Nothing is stored until the reader
               confirms they saved the backup. */
            prepareAccount: function (password, confirm) {
                if (!password) return Promise.resolve(fail('> ERROR: Password required.'));
                if (password.length < 8) return Promise.resolve(fail('> ERROR: Use at least 8 characters.'));
                if (confirm !== undefined && password !== confirm) return Promise.resolve(fail('> ERROR: The two passwords do not match.'));
                return Promise.resolve().then(loadTools).then(function (m) {
                    if (!m.nostrTools || typeof m.nostrTools.generateSecretKey !== 'function') {
                        return fail('> ERROR: Key tools failed to load.');
                    }
                    var skBytes = m.nostrTools.generateSecretKey();
                    var pubkey = m.nostrTools.getPublicKey(skBytes);
                    var nip19 = m.nostrTools.nip19;
                    return {
                        ok: true,
                        draft: {
                            skBytes: skBytes,
                            pubkey: pubkey,
                            nsec: nip19.nsecEncode(skBytes),
                            npub: nip19.npubEncode(pubkey),
                            ncryptsec: m.nip49.encrypt(skBytes, password)
                        }
                    };
                }).catch(function () {
                    return fail('> ERROR: Could not create a key.');
                });
            },

            /* Store the new key the same way an nsec login does, after backup. */
            commitAccount: function (draft, confirmed) {
                if (!confirmed) return Promise.resolve(fail('> ERROR: Save the nsec and ncryptsec before continuing.'));
                if (!draft || !draft.skBytes || !draft.pubkey || !draft.ncryptsec) {
                    return Promise.resolve(fail('> ERROR: Create the account again.'));
                }
                return Promise.resolve().then(loadTools).then(function (m) {
                    signer(draft.pubkey, draft.skBytes, m.nostrTools);
                    writeSession(storage, session, {
                        write: {
                            'phosphor_pubkey': draft.pubkey,
                            'phosphor_ncryptsec': draft.ncryptsec,
                            'phosphor_privkey_temp': hexFromBytes(draft.skBytes),
                            'phosphor_new_account': draft.pubkey
                        },
                        keep: ['phosphor_pubkey', 'phosphor_ncryptsec'],
                        dropSession: false
                    });
                    writeNewAccountNetwork(storage, deps.config);
                    return { ok: true, pubkey: draft.pubkey, message: '> ACCOUNT CREATED. SAVE THE BACKUP, THEN SET YOUR PROFILE.' };
                }).catch(function () {
                    return fail('> ERROR: Could not store the new account.');
                });
            },

            /* Show the stored key again after the reader proves the password.
               Nothing about the session changes: this is a backup, not a login. */
            revealBackup: function (password) {
                var stored = storage ? storage.getItem('phosphor_ncryptsec') : null;
                if (!password) return Promise.resolve(fail('> ERROR: Password required.'));
                if (!stored) return Promise.resolve(fail('> ERROR: This login has no key stored in Phosphor. Use the extension or signer that holds it.'));
                return Promise.resolve().then(loadTools).then(function (m) {
                    var skBytes = m.nip49.decrypt(stored, password);
                    var pubkey = m.nostrTools.getPublicKey(skBytes);
                    var nip19 = m.nostrTools.nip19;
                    return {
                        ok: true,
                        pubkey: pubkey,
                        npub: nip19.npubEncode(pubkey),
                        nsec: nip19.nsecEncode(skBytes),
                        ncryptsec: stored
                    };
                }).catch(function () {
                    return fail('> ERROR: Decryption failed. Incorrect password?');
                });
            },

            unlock: function (password) {
                var stored = storage ? storage.getItem('phosphor_ncryptsec') : null;
                if (!password) return Promise.resolve(fail('> ERROR: Password required.'));
                if (!stored) return Promise.resolve(fail('> ERROR: No encrypted key stored.'));
                return Promise.resolve().then(loadTools).then(function (m) {
                    var skBytes = m.nip49.decrypt(stored, password);
                    var pubkey = m.nostrTools.getPublicKey(skBytes);
                    signer(pubkey, skBytes, m.nostrTools);
                    writeSession(storage, session, {
                        write: {
                            'phosphor_pubkey': pubkey,
                            'phosphor_privkey_temp': hexFromBytes(skBytes)
                        },
                        keep: ['phosphor_pubkey', 'phosphor_ncryptsec'],
                        dropSession: false
                    });
                    return { ok: true, pubkey: pubkey, message: '> SESSION UNLOCKED.' };
                }).catch(function () {
                    return fail('> ERROR: Decryption failed. Incorrect password?');
                });
            }
        };
    }

    /* Attach all five buttons, with the same UI around each flow.

       One call per page instead of five copied handlers. A page provides only what
       it alone owns: how to read and write its `currentUserPubkey` binding, and an
       optional onSuccess for extra work it used to do before the reload.
       Buttons the page does not have are skipped. */
    function wireLoginUI(opts) {
        opts = opts || {};
        var doc = opts.document || global.document;
        if (!doc || typeof doc.getElementById !== 'function') return 0;
        var notify = opts.alert || function (m) { if (global.alert) global.alert(m); };
        var reload = opts.reload || function () { if (global.location) global.location.reload(); };
        var after = opts.delay || function (fn, ms) { setTimeout(fn, ms); };
        var setPubkey = opts.setPubkey || function () {};
        var onSuccess = opts.onSuccess;

        var flows = createFlows({
            storage: opts.storage || global.localStorage,
            session: opts.session || global.sessionStorage,
            loadTools: opts.loadTools,
            installSigner: opts.installSigner,
            getExtension: opts.getExtension,
            config: opts.config
        });

        function value(id) {
            var el = doc.getElementById(id);
            return el && typeof el.value === 'string' ? el.value.trim() : '';
        }
        function label(id, text) {
            var el = doc.getElementById(id);
            if (el) el.textContent = text;
        }
        function closeModal(id) {
            var el = doc.getElementById(id);
            if (el && el.style) el.style.display = 'none';
        }

        /* One shape for every flow: busy label, run, report, reload on success. */
        function run(buttonId, busyText, idleText, work) {
            var btn = doc.getElementById(buttonId);
            if (!btn) return;
            /* The promise is RETURNED from the listener: it costs nothing in a
               browser and makes the flow's completion observable, which is the only
               way a test can wait for it instead of guessing a timeout. */
            btn.addEventListener('click', function () {
                label(buttonId, busyText);
                return Promise.resolve().then(work).then(function (result) {
                    if (!result || !result.ok) {
                        notify((result && result.message) || '> ERROR: Login failed.');
                        return;
                    }
                    if (result.pubkey) setPubkey(result.pubkey);
                    if (typeof onSuccess === 'function') {
                        try { onSuccess(result); } catch (e) { /* the page's own failure */ }
                    }
                    closeModal('loginModal');
                    closeModal('unlockModal');
                    notify(result.message);
                    after(reload, 500);
                }).catch(function () {
                    notify('> ERROR: Login failed.');
                }).then(function () {
                    /* finally: the label must go back even when the flow failed. */
                    label(buttonId, idleText);
                });
            });
        }

        var wired = 0;
        function count(id) { if (doc.getElementById(id)) wired++; }

        function installNostrConnect(doc, flows, ui) {
            var view = doc.getElementById('viewBunker');
            if (!view || doc.getElementById('nostrConnectBtn')) return;
            var start = doc.createElement('button');
            start.type = 'button';
            start.id = 'nostrConnectBtn';
            start.className = 't-btn w-100 mt-3';
            start.textContent = '> CONNECT_WITH_SIGNER';
            var panel = doc.createElement('div');
            panel.id = 'nostrConnectPanel';
            panel.className = 'hidden mt-3';
            var status = doc.createElement('p');
            status.className = 'text-muted fs-small';
            status.textContent = 'Open this in Amber, or scan the QR from another device.';
            var qr = doc.createElement('div');
            qr.id = 'nostrConnectQr';
            qr.className = 'text-center mb-2';
            var uriBox = doc.createElement('textarea');
            uriBox.id = 'nostrConnectUri';
            uriBox.className = 't-editor-textarea';
            uriBox.rows = 3;
            uriBox.readOnly = true;
            var openBtn = doc.createElement('a');
            openBtn.id = 'nostrConnectOpen';
            openBtn.className = 't-btn w-100 mt-2';
            openBtn.textContent = '> OPEN_SIGNER';
            openBtn.setAttribute('rel', 'noopener');
            panel.appendChild(status);
            panel.appendChild(qr);
            panel.appendChild(uriBox);
            panel.appendChild(openBtn);
            view.appendChild(start);
            view.appendChild(panel);

            start.addEventListener('click', function () {
                start.textContent = '> WAITING_FOR_SIGNER...';
                var relays = [];
                try {
                    var cfg = global.__phosphorRelays;
                    if (Array.isArray(cfg)) relays = cfg.slice();
                } catch (e) {}
                if (!relays.length) relays = ['wss://relay.damus.io', 'wss://nos.lol'];
                flows.nostrconnect(relays, function (uri) {
                    panel.classList.remove('hidden');
                    uriBox.value = uri;
                    openBtn.href = uri;
                    qr.textContent = '';
                    if (typeof global.qrcode === 'function') {
                        try {
                            var code = global.qrcode(0, 'M');
                            code.addData(uri);
                            code.make();
                            qr.innerHTML = code.createSvgTag(3, 2);
                        } catch (e) { qr.textContent = ''; }
                    }
                }).then(function (result) {
                    if (!result || !result.ok) {
                        ui.notify((result && result.message) || '> ERROR: Signer connection failed.');
                        start.textContent = '> CONNECT_WITH_SIGNER';
                        return;
                    }
                    if (result.pubkey) ui.setPubkey(result.pubkey);
                    if (typeof ui.onSuccess === 'function') {
                        try { ui.onSuccess(result); } catch (e) {}
                    }
                    ui.closeModal('loginModal');
                    ui.notify(result.message);
                    ui.after(ui.reload, 500);
                }).catch(function () {
                    ui.notify('> ERROR: Signer connection failed.');
                    start.textContent = '> CONNECT_WITH_SIGNER';
                });
            });
        }

        run('extLoginBtn', '> AUTHORIZING...', '> AUTHORIZE_EXTENSION', function () { return flows.extension(); });
        count('extLoginBtn');

        run('bunkerLoginBtn', '> CONNECTING...', '> CONNECT_BUNKER', function () {
            return flows.bunker(value('bunkerInput'));
        });
        count('bunkerLoginBtn');

        installNostrConnect(doc, flows, {
            notify: notify,
            reload: reload,
            after: after,
            setPubkey: setPubkey,
            onSuccess: onSuccess,
            closeModal: closeModal
        });

        installBackup(doc, flows, {
            notify: notify,
            storage: opts.storage || global.localStorage
        });

        installCreateAccount(doc, flows, {
            notify: notify,
            reload: reload,
            after: after,
            setPubkey: setPubkey,
            onSuccess: onSuccess,
            closeModal: closeModal,
            storage: opts.storage || global.localStorage
        });

        (function retryAnnounce(left) {
            announceNewAccount({ storage: opts.storage || global.localStorage }).then(function (result) {
                if (result && result.ok) {
                    notify('> DEFAULT RELAYS AND MEDIA SERVERS PUBLISHED.');
                    return;
                }
                if (left > 0 && result && (result.reason === 'locked' || result.reason === 'offline')) {
                    after(function () { retryAnnounce(left - 1); }, 500);
                }
            });
        })(16);

        run('nsecLoginBtn', '> PROCESSING...', '> ENCRYPT & LOGIN', function () {
            return flows.nsec(value('nsecInput'), value('nsecPassword'));
        });
        count('nsecLoginBtn');

        run('ncryptsecLoginBtn', '> DECRYPTING...', '> DECRYPT & LOGIN', function () {
            return flows.ncryptsec(value('ncryptsecInput'), value('ncryptsecPassword'));
        });
        count('ncryptsecLoginBtn');

        run('unlockBtn', '> DECRYPTING...', '> DECRYPT', function () {
            return flows.unlock(value('unlockPassword'));
        });
        count('unlockBtn');

        return wired;
    }

    function installBackup(doc, flows, ui) {
        if (!doc || typeof doc.createElement !== 'function') return;
        var logout = doc.getElementById('logoutBtn');
        var unlock = doc.getElementById('navUnlockBtn');
        var host = (logout && logout.parentNode) || (unlock && unlock.parentNode);
        if (!host || doc.getElementById('navBackupBtn')) return;

        var link = doc.createElement('a');
        link.id = 'navBackupBtn';
        link.href = '#';
        link.className = 'hidden';
        link.style.textDecoration = 'none';
        link.style.color = 'inherit';
        link.textContent = '[BACKUP]';
        if (logout) host.insertBefore(link, logout);
        else host.appendChild(link);

        var modal = doc.getElementById('backupModal');
        if (!modal) {
            modal = doc.createElement('div');
            modal.id = 'backupModal';
            modal.className = 't-modal';
            modal.innerHTML = '<div class="t-modal-content" style="max-width:450px;">'
                + '<div class="t-card-header">> KEY_BACKUP</div>'
                + '<div id="backupAsk">'
                + '<p class="text-muted fs-small mb-3">Enter the password for this account to show the nsec and ncryptsec again.</p>'
                + '<input type="password" id="backupPassword" class="t-input" placeholder="Enter password...">'
                + '<button type="button" id="backupRevealBtn" class="t-btn w-100 mt-3">> SHOW_BACKUP</button>'
                + '</div>'
                + '<div id="backupShow" class="hidden">'
                + '<p class="text-muted fs-small mb-2">Save these somewhere safe. Anyone with the nsec can use this account.</p>'
                + '<label class="t-form-label">npub</label>'
                + '<textarea id="backupNpub" class="t-editor-textarea mb-2" rows="2" readonly></textarea>'
                + '<label class="t-form-label">nsec</label>'
                + '<textarea id="backupNsec" class="t-editor-textarea mb-2" rows="2" readonly></textarea>'
                + '<label class="t-form-label">ncryptsec</label>'
                + '<textarea id="backupNcryptsec" class="t-editor-textarea mb-2" rows="3" readonly></textarea>'
                + '</div>'
                + '<div class="text-right mt-3"><button type="button" class="t-btn danger t-btn-sm" id="backupCloseBtn">[CLOSE]</button></div>'
                + '</div>';
            doc.body.appendChild(modal);
        }

        function hideSecrets() {
            ['backupNsec', 'backupNcryptsec', 'backupNpub', 'backupPassword'].forEach(function (id) {
                var el = doc.getElementById(id);
                if (el) el.value = '';
            });
            var ask = doc.getElementById('backupAsk');
            var show = doc.getElementById('backupShow');
            if (ask) ask.classList.remove('hidden');
            if (show) show.classList.add('hidden');
        }
        function close() {
            hideSecrets();
            modal.style.display = 'none';
        }
        function sync() {
            var has = false;
            try { has = !!(ui.storage && ui.storage.getItem('phosphor_ncryptsec')); } catch (e) {}
            link.classList.toggle('hidden', !has);
        }

        link.addEventListener('click', function (e) {
            e.preventDefault();
            hideSecrets();
            modal.style.display = 'flex';
            var field = doc.getElementById('backupPassword');
            if (field) try { field.focus(); } catch (err) {}
        });
        doc.getElementById('backupCloseBtn').addEventListener('click', close);
        modal.addEventListener('click', function (e) { if (e.target === modal) close(); });
        doc.getElementById('backupRevealBtn').addEventListener('click', function () {
            var btn = doc.getElementById('backupRevealBtn');
            var password = (doc.getElementById('backupPassword') || {}).value || '';
            btn.textContent = '> CHECKING...';
            return flows.revealBackup(password).then(function (result) {
                btn.textContent = '> SHOW_BACKUP';
                if (!result || !result.ok) {
                    ui.notify((result && result.message) || '> ERROR: Could not open the backup.');
                    return;
                }
                doc.getElementById('backupNpub').value = result.npub;
                doc.getElementById('backupNsec').value = result.nsec;
                doc.getElementById('backupNcryptsec').value = result.ncryptsec;
                doc.getElementById('backupAsk').classList.add('hidden');
                doc.getElementById('backupShow').classList.remove('hidden');
                doc.getElementById('backupPassword').value = '';
            });
        });
        sync();
        setInterval(sync, 1500);
    }

    function installCreateAccount(doc, flows, ui) {
        if (!doc || typeof doc.createElement !== 'function' || typeof doc.querySelector !== 'function') return;
        var modal = doc.getElementById('loginModal');
        var row = modal && modal.querySelector('.d-flex.gap-2');
        if (!modal || !row || doc.getElementById('tabCreate')) return;

        var tab = doc.createElement('button');
        tab.type = 'button';
        tab.id = 'tabCreate';
        tab.className = 't-btn t-btn-sm ghost';
        tab.textContent = '[ CREATE ]';
        tab.addEventListener('click', function () {
            if (global.NostrSession) global.NostrSession.switchLoginTab('create', doc);
        });
        row.appendChild(tab);

        var view = doc.createElement('div');
        view.id = 'viewCreate';
        view.className = 'hidden';
        view.innerHTML = '<p class="text-muted fs-small mb-3">Create a new Nostr account on this device. You will get a private key that only you hold.</p>'
            + '<div id="createAccountForm">'
            + '<label class="t-form-label">password</label>'
            + '<input type="password" id="createPassword" class="t-input mb-2" placeholder="At least 8 characters">'
            + '<label class="t-form-label">confirm password</label>'
            + '<input type="password" id="createPasswordConfirm" class="t-input" placeholder="Repeat the password">'
            + '<button type="button" id="createAccountBtn" class="t-btn w-100 mt-3">> CREATE_ACCOUNT</button>'
            + '</div>'
            + '<div id="createAccountBackup" class="hidden">'
            + '<p class="text-muted fs-small mb-2">Save these now. If you lose the nsec, the account cannot be recovered.</p>'
            + '<label class="t-form-label">npub</label>'
            + '<textarea id="createNpub" class="t-editor-textarea mb-2" rows="2" readonly></textarea>'
            + '<label class="t-form-label">nsec</label>'
            + '<textarea id="createNsec" class="t-editor-textarea mb-2" rows="2" readonly></textarea>'
            + '<label class="t-form-label">ncryptsec</label>'
            + '<textarea id="createNcryptsec" class="t-editor-textarea mb-2" rows="3" readonly></textarea>'
            + '<label class="fs-small"><input type="checkbox" id="createSavedConfirm"> I saved the nsec and ncryptsec</label>'
            + '<button type="button" id="createAccountFinishBtn" class="t-btn w-100 mt-3">> I_SAVED_THE_BACKUP</button>'
            + '</div>';
        var cancel = modal.querySelector('.text-right');
        if (cancel && cancel.parentNode) cancel.parentNode.insertBefore(view, cancel);
        else modal.appendChild(view);

        var draft = null;
        var createBtn = doc.getElementById('createAccountBtn');
        var finishBtn = doc.getElementById('createAccountFinishBtn');
        createBtn.addEventListener('click', function () {
            createBtn.textContent = '> CREATING...';
            var password = (doc.getElementById('createPassword') || {}).value || '';
            var confirm = (doc.getElementById('createPasswordConfirm') || {}).value || '';
            return flows.prepareAccount(password, confirm).then(function (result) {
                createBtn.textContent = '> CREATE_ACCOUNT';
                if (!result || !result.ok) {
                    ui.notify((result && result.message) || '> ERROR: Could not create a key.');
                    return;
                }
                draft = result.draft;
                doc.getElementById('createNpub').value = draft.npub;
                doc.getElementById('createNsec').value = draft.nsec;
                doc.getElementById('createNcryptsec').value = draft.ncryptsec;
                doc.getElementById('createAccountForm').classList.add('hidden');
                doc.getElementById('createAccountBackup').classList.remove('hidden');
            });
        });
        finishBtn.addEventListener('click', function () {
            var box = doc.getElementById('createSavedConfirm');
            finishBtn.textContent = '> SAVING...';
            var loadConfig = ui.storage && typeof fetch === 'function'
                ? fetch('/config.json').then(function (r) { return r.json(); }).catch(function () { return {}; })
                : Promise.resolve({});
            return loadConfig.then(function (config) {
                return flows.commitAccount(draft, !!(box && box.checked)).then(function (result) {
                    if (result && result.ok) writeNewAccountNetwork(ui.storage, config);
                    return result;
                });
            }).then(function (result) {
                finishBtn.textContent = '> I_SAVED_THE_BACKUP';
                if (!result || !result.ok) {
                    ui.notify((result && result.message) || '> ERROR: Could not store the new account.');
                    return;
                }
                draft = null;
                if (result.pubkey) ui.setPubkey(result.pubkey);
                if (typeof ui.onSuccess === 'function') {
                    try { ui.onSuccess(result); } catch (e) {}
                }
                ui.closeModal('loginModal');
                ui.notify(result.message);
                ui.after(ui.reload, 500);
            });
        });
    }

    var api = {
        TOOLS_URL: TOOLS,
        NIP49_URL: NIP49,
        parseSecretInput: parseSecretInput,
        hexFromBytes: hexFromBytes,
        writeSession: writeSession,
        createFlows: createFlows,
        wireLoginUI: wireLoginUI,
        announceNewAccount: announceNewAccount,
        publicBlossomList: publicBlossomList,
        writeNewAccountNetwork: writeNewAccountNetwork,
        ALL_KEYS: ALL_KEYS
    };

    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    global.NostrLogin = api;
})(typeof window !== 'undefined' ? window : globalThis);
