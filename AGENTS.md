# Agent notes

Phosphor is a static Nostr client: HTML, CSS, and vanilla JavaScript. There
is no `package.json`, no bundler, and no CDN. Read [readme.md](readme.md)
for features and [VENDOR.md](VENDOR.md) before changing a vendored library.

## Layout

Laptop layout stays as it is, even in a narrow window. Phone layout applies
only when `assets/nostr-mobile.js` adds `ph-mobile` on `<html>`, using:

```
(pointer: coarse) and (max-width: 768px), (pointer: coarse) and (max-height: 500px)
```

Do not restyle the laptop timeline to look like the phone app.

## Shared modules

Put a rule that more than one page needs in `assets/`, then load that file
from the pages that use it. Do not paste the same logic back into each HTML
file.

When you add a file under `assets/`:

1. Load it from every page that needs it, with a `?v=` query.
2. Add it to `PRECACHE` in `sw.js`.
3. Raise `CACHE_NAME` in `sw.js`.

Static assets are cache-first. A returning visitor keeps the old file until
the cache name or the `?v=` query changes.

## Tests

No test framework and no network:

```
for f in tests/*.test.mjs; do node "$f" | tail -1; done
```

If a change adds or removes assertions, update the counts in `readme.md`.

Some numbers are pinned on purpose. Do not "clean them up" without changing
the test in the same commit:

- `index.html` still contains exactly three copies of
  `lastFeedFilter = { "kinds": [1, 6, ...`
- `index.html` still defines `function renderPost(ev, repostEv = null) {`
- `NostrNote.renderContentText(` stays at twelve call sites
- `NostrEmbed.assembleMedia(` stays at ten call sites
- every framework class used in HTML exists in `assets/terminal.css`
- every `.js` file under `assets/` and `assets/vendor/` is listed in
  `PRECACHE`

## Accounts, relays, and Blossom

A new account gets the default relays from `config.json`, including
`wss://strfry.jeannesbryan.my.id`.

`blossom.jeannesbryan.my.id` accepts uploads only from the operator key.
Every other account must use the public servers: `blossom.primal.net`,
`blossom.ditto.pub`, and `blossom.data.haus`. Upload tries the next server
when the first one refuses.

Never print an `nsec`, an `ncryptsec`, or a password.

## Hosting

`python3 -m http.server` is enough to open the client. Open Graph previews
and `/og` live in `functions/` and run only on Cloudflare Pages. A local
static server will not generate those previews.

The live site is `https://phosphor-nostr.pages.dev`.
