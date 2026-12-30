/* Edit the logged-in user's kind 0 profile.

   The profile page could re-sign whatever metadata was already on the relays,
   but it could not change a name, a bio, or a picture. This editor keeps every
   unknown field from the previous kind 0, so a client-specific key is not
   wiped by a save. */
(function (global) {
    'use strict';

    var FIELDS = [
        { key: 'name', label: 'Name' },
        { key: 'display_name', label: 'Display name' },
        { key: 'about', label: 'Bio', area: true },
        { key: 'picture', label: 'Picture URL' },
        { key: 'banner', label: 'Banner URL' },
        { key: 'nip05', label: 'NIP-05' },
        { key: 'lud16', label: 'Lightning address' },
        { key: 'website', label: 'Website' }
    ];

    function parse(raw) {
        if (!raw) return {};
        if (typeof raw === 'object') return Object.assign({}, raw);
        try { return JSON.parse(raw) || {}; } catch (e) { return {}; }
    }

    function buildContent(prev, next) {
        var out = parse(prev);
        FIELDS.forEach(function (f) {
            var v = next[f.key];
            if (typeof v !== 'string') return;
            v = v.trim();
            if (v) out[f.key] = v;
            else delete out[f.key];
        });
        return out;
    }

    function open(opts) {
        opts = opts || {};
        var doc = global.document;
        var prev = parse(opts.raw);
        var modal = doc.getElementById('profileEditModal');
        if (!modal) {
            modal = doc.createElement('div');
            modal.id = 'profileEditModal';
            modal.className = 't-modal';
            modal.innerHTML = '<div class="t-modal-content"><div class="t-card-header">> EDIT_PROFILE</div><div id="profileEditFields"></div>'
                + '<div class="d-flex justify-content-end gap-2 mt-3"><button type="button" class="t-btn danger t-btn-sm" id="profileEditCancel">[CANCEL]</button>'
                + '<button type="button" class="t-btn t-btn-sm" id="profileEditSave">> SAVE_PROFILE</button></div></div>';
            doc.body.appendChild(modal);
        }
        var box = modal.querySelector('#profileEditFields');
        box.textContent = '';
        FIELDS.forEach(function (f) {
            var label = doc.createElement('label');
            label.className = 't-form-label';
            label.textContent = f.label;
            var input = doc.createElement(f.area ? 'textarea' : 'input');
            input.className = f.area ? 't-editor-textarea' : 't-input';
            input.id = 'profileEdit_' + f.key;
            input.value = prev[f.key] || '';
            if (f.area) input.rows = 3;
            box.appendChild(label);
            box.appendChild(input);
        });
        var picRow = doc.createElement('div');
        picRow.className = 'd-flex gap-2 flex-wrap mb-2';
        var picBtn = doc.createElement('button');
        picBtn.type = 'button';
        picBtn.className = 't-btn t-btn-sm';
        picBtn.textContent = '[UPLOAD PICTURE]';
        var banBtn = doc.createElement('button');
        banBtn.type = 'button';
        banBtn.className = 't-btn t-btn-sm';
        banBtn.textContent = '[UPLOAD BANNER]';
        var file = doc.createElement('input');
        file.type = 'file';
        file.accept = 'image/*';
        file.className = 'd-none';
        picRow.appendChild(picBtn);
        picRow.appendChild(banBtn);
        picRow.appendChild(file);
        box.appendChild(picRow);

        function uploadInto(fieldId) {
            file.onchange = function () {
                var chosen = file.files && file.files[0];
                file.value = '';
                if (!chosen || !global.BlossomAuth) return;
                var upload = global.BlossomAuth.uploadFileToServers || global.BlossomAuth.uploadFile;
                upload(chosen, {
                    servers: opts.servers || [],
                    fallbackServer: opts.fallbackServer,
                    uploadEndpoint: global.BlossomAuth.uploadEndpointFor((opts.servers || [])[0], opts.fallbackServer),
                    pubkey: opts.pubkey,
                    sign: opts.sign
                }).then(function (res) {
                    if (res && res.ok) doc.getElementById(fieldId).value = res.url;
                    else if (global.alert) global.alert('> ERROR: Picture upload failed.');
                }).catch(function () {
                    if (global.alert) global.alert('> ERROR: Could not reach the Blossom server.');
                });
            };
            file.click();
        }
        picBtn.onclick = function () { uploadInto('profileEdit_picture'); };
        banBtn.onclick = function () { uploadInto('profileEdit_banner'); };
        modal.querySelector('#profileEditCancel').onclick = function () { modal.style.display = 'none'; };
        modal.querySelector('#profileEditSave').onclick = function () { save(opts, prev, modal); };
        modal.style.display = 'flex';
    }

    function save(opts, prev, modal) {
        var next = {};
        FIELDS.forEach(function (f) {
            var el = global.document.getElementById('profileEdit_' + f.key);
            next[f.key] = el ? el.value : '';
        });
        if (next.website && global.NostrGuard && !global.NostrGuard.safeHttpUrl(next.website)) {
            if (global.alert) global.alert('> ERROR: Website must be an http(s) URL.');
            return;
        }
        var content = buildContent(prev, next);
        var raw = { kind: 0, created_at: Math.floor(Date.now() / 1000), tags: [], content: JSON.stringify(content), pubkey: opts.pubkey };
        var btn = modal.querySelector('#profileEditSave');
        btn.disabled = true;
        btn.textContent = '> SIGNING...';
        Promise.resolve(opts.sign(raw)).then(function (signed) {
            return global.NostrRelay.broadcast(opts.sockets || [], signed, { verb: 'Profile', timeoutMs: 8000 });
        }).then(function (r) {
            btn.disabled = false;
            btn.textContent = '> SAVE_PROFILE';
            if (r && r.ok) {
                modal.style.display = 'none';
                if (typeof opts.onSaved === 'function') opts.onSaved(content);
                else global.location.reload();
            }
        }).catch(function () {
            btn.disabled = false;
            btn.textContent = '> SAVE_PROFILE';
            if (global.alert) global.alert('> ERROR: Failed to sign or publish the profile.');
        });
    }

    function installButton() {
        var host = global.document.getElementById('broadcastProfileBtn');
        if (!host || global.document.getElementById('editProfileBtn')) return;
        var btn = global.document.createElement('button');
        btn.id = 'editProfileBtn';
        btn.className = 't-btn t-btn-sm hidden';
        btn.textContent = '[EDIT_PROFILE]';
        btn.title = 'Edit name, bio, picture and other profile fields';
        host.parentNode.insertBefore(btn, host);
        btn.addEventListener('click', function () {
            var pubkey = global.localStorage.getItem('phosphor_pubkey');
            if (!pubkey || !global.nostr) {
                if (global.alert) global.alert('> ERROR: Not logged in!');
                return;
            }
            open({
                raw: global.__phosphorProfileRaw || {},
                pubkey: pubkey,
                sockets: global.NostrHub ? global.NostrHub.openSockets().map(function (e) { return e.socket; }) : [],
                servers: (function () {
                    try {
                        var raw = global.localStorage.getItem('phosphor_user_blossom');
                        var list = global.NostrGuard ? global.NostrGuard.userList(raw, [], 'blossom') : [];
                        if (global.BlossomAuth && global.BlossomAuth.serversForUpload) {
                            return global.BlossomAuth.serversForUpload(list, pubkey, 'https://blossom.primal.net');
                        }
                        return list;
                    } catch (e) { return []; }
                })(),
                fallbackServer: 'https://blossom.primal.net',
                sign: function (ev) { return global.nostr.signEvent(ev); }
            });
        });
        var sync = function () {
            var mine = global.localStorage.getItem('phosphor_pubkey');
            var shown = global.NostrPointer
                ? global.NostrPointer.pubkeyOf(new URLSearchParams(global.location.search).get('pubkey') || mine)
                : (new URLSearchParams(global.location.search).get('pubkey') || mine);
            btn.classList.toggle('hidden', !(mine && shown === mine));
        };
        sync();
        setInterval(sync, 1500);
    }

    /* Cloudflare Pages serves profile.html as /profile. The button has to
       install on both addresses, or the live site never shows it. */
    function isProfilePage(path) {
        var name = String(path || '').split('#')[0].split('?')[0].replace(/\/+$/, '').split('/').pop();
        return name === 'profile' || name === 'profile.html';
    }

    var api = { parse: parse, buildContent: buildContent, open: open, FIELDS: FIELDS, isProfilePage: isProfilePage };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    global.NostrProfileEdit = api;
    if (global.document && isProfilePage(global.location && global.location.pathname)) {
        if (global.document.readyState === 'loading') global.document.addEventListener('DOMContentLoaded', installButton);
        else installButton();
    }
})(typeof window !== 'undefined' ? window : globalThis);
