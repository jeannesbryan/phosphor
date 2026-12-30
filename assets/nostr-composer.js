/* Composer extras the file picker never had: drop a file onto the box,
   see a preview of what was uploaded, and write alt text for NIP-92.

   Uploads still go through BlossomAuth. This module only collects the files,
   shows what came back, and writes the alt into the imeta registry before
   the note is signed. */
(function (global) {
    'use strict';

    var PAIRS = [
        { field: 'postContentInput', button: 'uploadMediaBtn' },
        { field: 'quoteContentInput', button: 'uploadQuoteMediaBtn' },
        { field: 'replyContentInput', button: null },
        { field: 'editContentInput', button: null }
    ];

    var previews = {};

    function filesFrom(list) {
        return Array.prototype.slice.call(list || []).filter(function (f) {
            return f && /^image\/|^video\//.test(f.type || '');
        });
    }

    function hostFor(field) {
        var id = 'ph-preview-' + field.id;
        var host = global.document.getElementById(id);
        if (host) return host;
        host = global.document.createElement('div');
        host.id = id;
        host.className = 'ph-media-preview';
        field.parentNode.insertBefore(host, field.nextSibling);
        return host;
    }

    function paint(field) {
        var host = hostFor(field);
        var items = previews[field.id] || [];
        host.textContent = '';
        items.forEach(function (item, i) {
            var row = global.document.createElement('div');
            row.className = 'ph-media-preview-item';
            if (item.local && /^image\//.test(item.type || '')) {
                var img = global.document.createElement('img');
                img.src = item.local;
                img.alt = item.alt || '';
                row.appendChild(img);
            } else {
                var tag = global.document.createElement('span');
                tag.className = 'fs-small';
                tag.textContent = item.name || 'media';
                row.appendChild(tag);
            }
            var alt = global.document.createElement('input');
            alt.type = 'text';
            alt.className = 't-input';
            alt.placeholder = 'Alt text (optional)';
            alt.value = item.alt || '';
            alt.addEventListener('input', function () {
                item.alt = alt.value.trim();
                if (item.url && global.NostrImeta) {
                    global.NostrImeta.remember([{
                        url: item.url,
                        m: item.type,
                        x: item.hash,
                        size: item.size,
                        dim: item.dim,
                        alt: item.alt
                    }]);
                }
            });
            var drop = global.document.createElement('button');
            drop.type = 'button';
            drop.className = 't-btn t-btn-sm danger';
            drop.textContent = '[x]';
            drop.addEventListener('click', function () {
                if (item.url) {
                    field.value = field.value.split(item.url).join('').replace(/\n{3,}/g, '\n\n').trim();
                }
                if (item.local) try { URL.revokeObjectURL(item.local); } catch (e) {}
                items.splice(i, 1);
                paint(field);
            });
            row.appendChild(alt);
            row.appendChild(drop);
            host.appendChild(row);
        });
        host.hidden = !items.length;
    }

    function rememberUpload(field, file, meta) {
        if (!previews[field.id]) previews[field.id] = [];
        var local = null;
        try { local = URL.createObjectURL(file); } catch (e) { local = null; }
        previews[field.id].push({
            name: file.name,
            type: file.type,
            size: file.size,
            local: local,
            url: meta && meta.url,
            hash: meta && meta.x,
            dim: meta && meta.dim,
            alt: ''
        });
        paint(field);
    }

    function upload(files, field, button) {
        var list = filesFrom(files);
        if (!list.length) return;
        if (typeof global.handleMediaUpload === 'function') {
            return global.handleMediaUpload(list, button, field);
        }
    }

    function bindField(field, button) {
        if (!field || field.__phComposer) return;
        field.__phComposer = true;
        field.addEventListener('dragover', function (e) {
            if (!e.dataTransfer) return;
            e.preventDefault();
            field.classList.add('ph-drop');
        });
        field.addEventListener('dragleave', function () { field.classList.remove('ph-drop'); });
        field.addEventListener('drop', function (e) {
            field.classList.remove('ph-drop');
            var list = e.dataTransfer && e.dataTransfer.files;
            if (!list || !list.length) return;
            e.preventDefault();
            upload(list, field, button);
        });
    }

    function install() {
        if (!global.document) return;
        if (global.NostrHub && global.NostrHub.style) {
            global.NostrHub.style(
                '.ph-media-preview{display:flex;flex-direction:column;gap:8px;margin:8px 0;}'
                + '.ph-media-preview-item{display:flex;gap:8px;align-items:center;flex-wrap:wrap;}'
                + '.ph-media-preview-item img{width:56px;height:56px;object-fit:cover;border:1px solid var(--t-green-dim);}'
                + '.ph-media-preview-item .t-input{flex:1;min-width:140px;margin:0;}'
                + 'textarea.ph-drop{outline:1px dashed var(--t-green);}'
            );
        }
        PAIRS.forEach(function (pair) {
            var field = global.document.getElementById(pair.field);
            var button = pair.button ? global.document.getElementById(pair.button) : null;
            bindField(field, button);
        });
        if (global.BlossomAuth && typeof global.BlossomAuth.uploadSelectedFiles === 'function' && !global.BlossomAuth.__phPreview) {
            var orig = global.BlossomAuth.uploadSelectedFiles;
            global.BlossomAuth.__phPreview = true;
            global.BlossomAuth.uploadSelectedFiles = function (files, btn, textarea, config) {
                return orig.call(global.BlossomAuth, files, btn, textarea, config).then(function (result) {
                    if (textarea && result && result.meta) {
                        var list = Array.prototype.slice.call(files || []);
                        result.meta.forEach(function (meta, i) {
                            if (list[i]) rememberUpload(textarea, list[i], meta);
                        });
                    }
                    return result;
                });
            };
        }
    }

    var api = { filesFrom: filesFrom, install: install };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    global.NostrComposer = api;
    if (global.document) {
        if (global.NostrHub && global.NostrHub.ready) global.NostrHub.ready(install);
        else if (global.document.readyState === 'loading') global.document.addEventListener('DOMContentLoaded', install);
        else install();
    }
})(typeof window !== 'undefined' ? window : globalThis);
