# Vendored libraries

Phosphor has no `package.json`, no npm install, and no CDN. Third-party
libraries are copied into `assets/vendor/` and served from this repo. A
dependency update is a local file replacement, plus the references listed
below.

Do not point a page at unpkg, jsDelivr, esm.sh, or any other CDN. The
service worker and the offline shell only know same-origin files.

## Current copies

| Library | Version | File | Used for |
|---|---|---|---|
| nostr-tools | 2.24.1 | `assets/vendor/nostr-tools-2.24.1.esm.js` | keys, signatures, NIP-19, session restore |
| nostr-tools NIP-49 | 2.24.1 | `assets/vendor/nostr-tools-nip49-2.24.1.esm.js` | encrypt and decrypt `ncryptsec` |
| marked | 18.4.4 | `assets/vendor/marked-18.4.4.umd.js` | article Markdown |
| DOMPurify | 3.5.2 | `assets/vendor/purify-3.5.2.min.js` | sanitize article HTML |
| qrcode-generator | 1.4.4 | `assets/vendor/qrcode-generator-1.4.4.js` | `nostrconnect://` QR |

Keep the matching license file next to each library:

- `assets/vendor/LICENSE-nostr-tools`
- `assets/vendor/LICENSE-marked`
- `assets/vendor/LICENSE-dompurify`
- `assets/vendor/LICENSE-qrcode-generator`

The Terminal Framework is first-party, not a vendored third-party copy. It
lives in `assets/terminal.css` and `assets/terminal.js`. Every page loads
the CSS. `compose.html` also loads the JS.

## How to update a library

1. Download the new release as the same kind of file Phosphor already
   uses: ESM for `nostr-tools`, UMD for marked, the minified browser
   build for DOMPurify, the plain script for qrcode-generator.
2. Prefer keeping the current filename if the public API did not change.
   Then only the file contents change.
3. If the filename must change because the version is in the name, update
   every reference in the lists below. Search the repo for the old
   filename before finishing.
4. Replace the license file if the upstream license text changed.
5. Bump `CACHE_NAME` in `sw.js` (`phosphor-shell-v17` becomes
   `phosphor-shell-v18`, and so on). Static assets are cache-first, so a
   returning visitor otherwise keeps the old library.
6. If a page loads the file with a `?v=` query, bump that query too.
7. Update the version numbers in this file.
8. Run the suite:

```
for f in tests/*.test.mjs; do node "$f" | tail -1; done
```

`tests/sw.test.mjs` fails if a vendored `.js` file is missing from
`PRECACHE`, or if a `PRECACHE` path does not exist on disk.
`tests/nostr-article.test.mjs` fails if `notes.html` stops loading the
local marked and DOMPurify builds.

## References to update when a filename changes

### nostr-tools 2.24.1

- `assets/nostr-login.js`
- `assets/nostr-session.js`
- `assets/nostr-bunker.js`
- `assets/nostr-guard.js`
- `sw.js`
- `tests/nostr-mobile.test.mjs`
- dynamic `import('/assets/vendor/nostr-tools-2.24.1.esm.js')` in
  `index.html`, `profile.html`, `thread.html`, `notes.html`,
  `bookmark.html`, `notifications.html`, `relay.html`

### nostr-tools NIP-49 2.24.1

- `assets/nostr-login.js`
- `sw.js`
- `tests/nostr-mobile.test.mjs`

Keep the NIP-49 build on the same nostr-tools version as the main build.

### marked 18.4.4 and DOMPurify 3.5.2

- `notes.html`
- `sw.js`
- `tests/nostr-article.test.mjs`

`assets/nostr-article.js` reads the globals `marked` and `DOMPurify`. It
does not hard-code the filenames.

### qrcode-generator 1.4.4

- `index.html`, `compose.html`, `notifications.html`, `notes.html`,
  `profile.html`, `thread.html`, `bookmark.html`, `relay.html`,
  `activity.html`, `hashtag.html`
- `sw.js`

Those script tags currently use `?v=20261230b`. Bump the query when the
file contents change, even if the filename stays the same.

## Service worker

`sw.js` precaches every vendored `.js` file by its bare path, without the
`?v=` query. After any vendor change:

1. Put the new filename in `PRECACHE` if the name changed.
2. Remove the old filename from `PRECACHE`.
3. Raise `CACHE_NAME`.

A new page or a new file under `assets/` also belongs in `PRECACHE`.
