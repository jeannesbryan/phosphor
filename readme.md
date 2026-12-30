# Phosphor 📟

Phosphor is a Nostr web client built on the **KISS (Keep It Simple, Stupid)** principle, wrapped in a thick cyberpunk-terminal aesthetic. It is specifically designed for a lightweight, instant reading and interaction experience on the Nostr network without the bloat of modern interfaces.

This client UI is built entirely on top of the [Terminal Framework](https://github.com/jeannesbryan/terminal) created by [@jeannesbryan](https://github.com/jeannesbryan).

## 🚀 Key Features
*   **Minimalist Timeline:** Fetch Text Note feeds (NIP-01) in real-time without lag.
*   **Timeline Tabs & Full-Text Search (NIP-50):** Toggle seamlessly between a curated Following timeline (instantly filtered via lightweight CSS selectors based on your Kind 3 follow list), a live Global stream, and a dedicated **SEARCH** tab that queries NIP-50 search relays across notes, long-form articles, and profiles in descending relevance order (supporting `"exact phrases"`, `domain:`, `language:`, and `nsfw:false`). Single-relay search is also built into `relay.html`, with client-side precision filtering when the explored relay does not advertise NIP-50 in NIP-11.
*   **Aggressive Local Caching:** Utilizes IndexedDB to cache user profiles locally, drastically reducing redundant relay queries. The newest 60 posts of the following and global feeds are cached too (`assets/nostr-cache.js`), so the timeline appears at once and can still be read offline. Logging out clears that cache.
*   **Proof of Work (NIP-13):** Native support for adjusting computational difficulty (up to Level 16) directly from the composer to prevent network spam, utilizing an asynchronous event loop that doesn't freeze your browser.
*   **Notifications & Mentions:** Dedicated hub to monitor replies, comments, mentions, reposts, reactions and incoming zaps targeting your node. Likes on the same note are grouped, the list can be filtered by type, and the menu shows how many are unread.
*   **@Mentions & Automatic Tags:** Mentions render as `@name`. Typing `@` in a composer or in the article editor suggests accounts, followed ones first. Published notes get `t` tags for their hashtags and `p` tags for the people they mention.
*   **Standard Bookmarks (NIP-51):** Publishes bookmarks to standard replaceable `kind: 10003` (`e` tags for notes and `a` tags for `30023` long-form articles) for cross-client interoperability with Amethyst, Damus, Primal, and Coracle, while transparently reading and migrating legacy `kind: 30003` (`d="bookmark"`) sets without losing relay hints or NIP-44 encrypted `.content`.
*   **Versatile Authentication:** Supports NIP-07 browser extensions (nos2x, Alby), Secure Encrypted Keys (NIP-49 / ncryptsec), NIP-46 Remote Signers (`bunker://` paste, or a `nostrconnect://` QR / link that the signer opens), and Raw Private Keys (nsec/hex) using an internal client-side signer powered by `nostr-tools`. `[ CREATE ]` makes a new key on the device, encrypts it with a password, and shows the nsec and ncryptsec once so they can be saved. A new account starts with the default relays plus public Blossom servers, then publishes kind 10002 and kind 10063. `[ BACKUP ]` shows the nsec and ncryptsec again after the password is entered.
*   **Quoted Notes (NIP-18):** A note that quotes another one shows the quoted note as a compact card. The quoted note is fetched from the relay named in its `q` tag, which is often not one of your own relays.
*   **GitHub Link Cards:** A link to a repository or file on github.com renders a small card with the repo name, description, stars, language and file path. Cached locally for 6 hours; if the API is unreachable or rate-limited, the link simply stays a link.
*   **Open Graph Link Cards:** A news or article URL renders a card with the page title, site name, description and image. The browser cannot read those pages itself (they send no CORS header), so a Pages Function at `/og` fetches the HTML and returns only the preview fields. If the preview is missing, the original link stays.
*   **Clean Timeline (NIP-10):** Replies stay out of the timeline and live in threads. A thread page shows the earlier notes of the conversation above the opened note and its replies nested below. Quote posts are not affected — only notes that point at a parent with an `e` tag are held back. Reply counters still count every reply that arrives.
*   **Profile Tabs:** A profile feed is split into Notes, Replies, Media and Articles, and a `FOLLOWS YOU` badge marks authors who follow you. Each reply card draws the parent note above the reply text (`> REPLYING TO`), fetching the parent from the relay hint on the `e` tag when it is not on the connected relays. On your own profile, `[EDIT_PROFILE]` changes name, bio, picture, banner, NIP-05, Lightning address and website, and keeps any other kind 0 fields that were already there.
*   **Long Form Article (NIP-23):** Read and author Markdown articles directly from the Nostr network with a built-in clean editor.
*   **Dynamic Configuration:** Multi-relay lists and Blossom servers are easily managed externally via a `config.json` file.
*   **Event Deletion & Editing:** Full support for updating addressable Long-form content (`30000–39999` per NIP-01) and editing regular Notes via Event Deletion signals (NIP-09). `[delete]` on your own card publishes a kind 5 deletion and removes the card after a relay stores it.
*   **Rich Media Support & Multi-Upload:** Automatically detects and renders inline image URLs and video formats (mp4, webm, ogg), and turns a standalone YouTube link into a full-width click-to-load player — thumbnail first, no iframe, no third-party script, and no YouTube cookie until you press play. Links sitting mid-sentence are left as plain links. Supported on the timeline, profile, bookmarks, relay explorer, threads, notifications, and long-form articles. Supports uploading up to 4 media files simultaneously via Blossom servers, neatly rendered in a responsive grid. Files can also be dropped onto the composer; each upload shows a preview and an optional alt-text field that is written into the NIP-92 `imeta` tag. The rule set lives once in `assets/nostr-embed.js` and is shared by all pages; when an event describes its media (NIP-92) that description is used, and when it does not, rendering is exactly what it always was.
*   **Content Warning (NIP-36):** The composer can mark a note or article with a content warning and the author's own reason. Readers see that reason first; the note stays blurred until they click to open it. An empty reason falls back to NSFW.
*   **NIP-19 Entity Support:** Automatically parses Nostr links (naddr, npub, note, nevent) into interactive embeds. Search accepts a pasted npub, note or nevent and opens that profile or thread. Profile and thread URLs can use npub / nevent as well as hex. A shared link gets its own Open Graph title, description and image from a Pages Function that reads the profile or note from public relays.
*   **Media Metadata (NIP-92):** Uploaded files carry an `imeta` tag describing what the extension cannot — MIME type, sha256, size and image dimensions. Incoming notes are read the same way: the declared `alt` replaces the generic "Media" label (so screen readers say something useful), a dead host falls back to the mirrors named in the event, and a video shows its declared poster frame.
*   **Reporting (NIP-56):** Any note on the timeline or in a thread can be reported as kind 1984 with one of the spec's reasons (nudity, malware, profanity, illegal, spam, impersonation, other). A report is always an explicit action: nothing is filed without the user pressing send, and no reason is preselected. Phosphor does **not** hide or blur content because people filed reports — a report costs one event, so treating it as a moderation signal would hand a griefing tool to whoever is most motivated. Reports you filed are remembered (and read back from the relays) so the same item is not reported twice, on any device.
*   **Comments (NIP-22):** Thread pages also read kind 1111 comments, which scope themselves to a root item with uppercase tags (`E`/`K`/`P`/`A`) and to the item being answered with lowercase ones (`e`/`k`/`p`/`a`). They are labelled `COMMENT` so they are not confused with NIP-10 replies, and nest in the thread like any reply. Comments never appear in the main timeline or a profile feed, because they answer something rather than stand alone.
*   **Event Counts (NIP-45):** The reply, repost and like counters on every card come from the relay's `COUNT` verb instead of downloading the events behind them. Measured on ten ordinary notes, that took the metrics traffic from 176 KB to 43 KB — the rest is zap events, which still have to be read because a count cannot sum sats. Relays that do not implement `COUNT` are detected and fall back to the old query automatically, and counts from different relays are never summed (they are overlapping views of the same events); the highest is shown and marked with a tooltip when the relays disagree.
*   **Ephemeral Events (NIP-40):** Supports 24-hour expiring Pulse stories with live expiration timers.
*   **Client Tags parsing:** Identifies the client source used to broadcast an event (e.g., `via Jumble`, `via YakiHonne`, `via Phosphor`).
*   **Machine Telemetry Ready:** Seamlessly formats and highlights raw JSON payloads generated by bots or node telemetry tools on the network.
*   **Universal Repost (NIP-18):** Supports reposting standard notes (Kind 6) and Generic Repost (Kind 16) for articles. Empty-content reposts still appear: Phosphor reads the `e` tag, fetches the original from the hinted relay, and draws the card after the original verifies. Audio files (`.opus`, `.mp3`, and similar) play in the note instead of remaining a bare link.
*   **Quote & Threading:** Quote messages and open discussion threads easily using a clean modal interface. Includes a one-click auto-copy button to generate interactive Thread links. `[share]` uses the device share sheet when the browser has one, and copies the link otherwise. On a phone, sharing into Phosphor fills the composer.
*   **Zap Payments (NIP-57):** ⚡ Support for sending sats to authors via Nostr-native zaps. Preset amounts (100/1K/10K sats) appear on every post that carries a zap-enabled Lightning address (lud16/lud06) in the author's profile — and on the profile header itself for the viewed user. Signs kind-9734 requests via your NIP-07 signer and pays through WebLN, with a copy-invoice fallback when no wallet extension is present. Zero new dependencies — built on the `nostr-tools` already bundled in `assets/vendor/`.
*   **Live Zap Receipt Counters:** Every post card tallies incoming kind-9735 zap receipts through the shared metrics engine and renders a running `[⚡ sats]` total right next to the like/repost buttons — deduplicated across relays and isolated per post. Tapping the like, repost, or zap number opens the list of people behind it.
*   **Multi-Relay Connection:** Pull and broadcast data across multiple relays independently and simultaneously. A publish waits for the relay `OK` frames and reports how many relays stored the event; a write that no relay accepted is treated as a failure, and the draft stays.
*   **Targeted Relay Explorer:** Click on any verified NIP-05 domain on a user's profile to instantly open a dedicated timeline isolated to that specific node/instance.
*   **Mute / Block List (NIP-51):** Kind 10000 mute lists hide matching pubkeys, words, hashtags and threads on the timeline, profile, relay explorer, bookmarks, notifications, threads and hashtag pages. Words and hashtags can be added from your own profile. `[mute]` and `[mute thread]` on a card add that account or thread to the same list.
*   **Hashtag Feeds:** `#tags` in notes and `t` tags on articles link to `hashtag.html?t=…`, which asks relays for kind 1 notes and kind 30023 articles carrying that tag. `[FOLLOW]` there adds the tag to your kind 10015 interest list.
*   **Custom Feeds (NIP-51):** The FEEDS tab on the timeline shows follow sets (kind 30000) and followed hashtags (kind 10015), and can create and edit them. Only public entries are read; encrypted private entries are preserved on every edit.
*   **Seen on Relays:** `[relays]` on a card lists which relays hold that event. `[REBROADCAST]` verifies the signature and sends the same event to your own relays.
*   **Toasts:** Notices appear as non-blocking terminal-style toasts.
*   **Automatic Reconnect:** Dropped relay connections come back with backoff, and at once when the app returns to the foreground or the network returns. Live subscriptions are sent again, so missed posts arrive (`assets/nostr-reconnect.js`).
*   **New Posts Button:** While you read further down the timeline, newer posts wait behind an `[ ↑ N new posts ]` button (`assets/nostr-feed-gate.js`).
*   **Note Drafts:** Unsent notes and replies are saved on the device for 14 days. Logging out clears them.
*   **Installable App (PWA):** Manifest with maskable icons and shortcuts, an install button where the browser supports it, and a prompt to reload when a new version is ready. On a slow network the service worker serves the cached app after 3.5 seconds. `nostr-tools` is served locally and feed images load lazily.
*   **Phone Layout:** On touch devices with a small screen (`assets/nostr-mobile.js`) Phosphor shows bottom navigation, keeps reply, repost, like, zap and share on each card with the other actions under a grouped `[...]` sheet, and puts the composer behind a `+` button. The header and timeline tabs stay put while scrolling, a swipe moves between Following, Global, Feeds and Search, and a thread reply sits in a bar above the bottom navigation. Photos open full screen: swipe between them, pinch to zoom, swipe down to close. A long press on a card opens its actions, and like or repost gives a short vibration where the phone allows it. The article editor uses larger controls and keeps Publish reachable. The back gesture closes dialogs, scrolling loads older posts and pulling down refreshes. Phones also open up to 14 extra outbox relays, chosen to reach the most authors, and draw the timeline 40 posts at a time. Laptops keep the classic layout.
*   **Pinned Notes (NIP-51):** A profile shows the author's kind 10001 pin list above the feed. On your own profile, `[pin]` / `[unpin]` edits that list.
*   **Custom Emoji and User Status (NIP-30, NIP-38):** `:shortcode:` images declared by an event are rendered in note text and on profile names/bios. Kind 30315 statuses appear under the profile name; your own profile can set or clear a `general` status.
*   **Bunker Signing (NIP-46):** Pasting a `bunker://` URI now connects to the remote signer, calls `get_public_key`, and installs a signer so posts, likes, zaps and lists can be signed without copying the user secret into the browser.
*   **Outbox / Inbox Relay Routing (NIP-65):** Full NIP-65 gossip routing (`assets/nostr-outbox.js`): expands profile, thread, article, following-feed, and notification queries to the relevant `write` relays, fans out published notes, replies, quotes, and articles to tagged recipients' `read` (inbox) relays plus the author's own `write` relays, and includes an interactive `kind: 10002` (`BOTH` / `WRITE` / `READ`) relay list editor that broadcasts across active relays and discovery indexers (`purplepag.es`, `relay.nostr.net`). The same dialog edits the kind 10063 Blossom media-server list.
*   **EOSE Completeness Hints (NIP-67):** Honors `["EOSE", subId, ["finish" | "more" | "auth"]]` hints across pagination (`assets/nostr-paginate.js`) and replaceable list gates (`assets/nostr-sets.js`): closes one-shot paging subscriptions cleanly on EOSE, avoids extra empty page trips when every relay reports `finish`, and holds list edit gates when a relay reports `auth` so NIP-42 authentication can finish before a list is modified.
*   **Activity & Sport Telemetry Tracking:** Native rendering for outdoor fitness events (Kind 30311 & 33400). Automatically calculates Avg Pace or Avg Speed based on the activity type, acting as a decentralized, text-based alternative to Strava on the Nostr network.

## 🛠️ Installation & Usage
Since Phosphor runs 100% purely client-side (Vanilla HTML/CSS/JS), there is no dependency hell, compilation, or complex backend setup required.

1. Clone or download this repository.
2. Ensure the `config.json` files are in the same directory. *(Edit `config.json` to customize your default relays).*
3. You can run a local web server within the folder (e.g., `python -m http.server 5500`) or simply host it on static hosting providers like **Cloudflare Pages** or GitHub Pages.
4. Open your browser and navigate to the address.

Vendored libraries, and how to update them, are listed in [VENDOR.md](VENDOR.md).
Notes for later coding agents are in [AGENTS.md](AGENTS.md).

## 🔍 Profile lookup and the relay index trade-off

Names come from `kind 0` events. The four timeline relays do not hold most of them,
so the client asks two purpose-built profile indexes as well, and only when a name
is still missing after the first attempt: `purplepag.es` and `relay.nostr.net`.

That second one is a deliberate trade-off, measured rather than assumed. Over the
seven pubkeys that appear in a real notification feed:

| Index relays asked | Profiles found |
|---|---|
| `purplepag.es` only | 2 of 7 |
| `purplepag.es` + `relay.primal.net` | 3 of 7 |
| `purplepag.es` + `relay.nostr.net` | 7 of 7 |

So dropping `relay.nostr.net` would show four real people as `Node_XXXX`. The cost
is that it learns which pubkeys your client is looking at (the ones already in your
own notifications, not your whole follow list). A query only goes out when a name
would otherwise be missing, so a normal session with nothing new sends none.

If you would rather have the tighter default, set it in `config.json`:

```json
{ "profile_relays": ["wss://purplepag.es"] }
```

An empty array turns the feature off entirely. Nothing else needs changing.

## 🧪 Tests

No build step, no test framework — plain Node, no network:

```
for f in tests/*.test.mjs; do node "$f" | tail -1; done   # 42 files, 4041 assertions

node tests/nostr-guard.test.mjs         # 376 assertions
node tests/nostr-note.test.mjs          # 265 assertions
node tests/nostr-session.test.mjs       # 177 assertions
node tests/nostr-profile.test.mjs       # 206 assertions
node tests/nostr-media-event.test.mjs   # 157 assertions
node tests/nostr-sets.test.mjs          # 139 assertions
node tests/nostr-like.test.mjs          # 134 assertions
node tests/nostr-embed.test.mjs         # 135 assertions
node tests/nostr-imeta.test.mjs         # 122 assertions
node tests/nostr-mobile.test.mjs        # 137 assertions
node tests/nostr-pointer.test.mjs       # 37 assertions
node tests/nostr-count.test.mjs         # 118 assertions
node tests/nostr-report.test.mjs        # 117 assertions
node tests/nostr-auth.test.mjs          # 114 assertions
node tests/nostr-pulse-event.test.mjs   # 112 assertions
node tests/nostr-login.test.mjs         # 132 assertions
node tests/nostr-reactors.test.mjs      # 17 assertions
node tests/nostr-warning.test.mjs       # 22 assertions
node tests/blossom-auth.test.mjs        # 105 assertions
node tests/nostr-features.test.mjs      # 97 assertions
node tests/nostr-paginate.test.mjs      # 96 assertions
node tests/nostr-relay.test.mjs         # 94 assertions
node tests/nostr-comment.test.mjs       # 82 assertions
node tests/nostr-util.test.mjs          # 82 assertions
node tests/nostr-card.test.mjs          # 80 assertions
node tests/nostr-nip05.test.mjs         # 79 assertions
node tests/sw.test.mjs                  # 84 assertions
node tests/og-image.test.mjs            # 78 assertions
node tests/og-meta-quotes.test.mjs      # 32 assertions
node tests/nostr-auth-state.test.mjs    # 72 assertions
node tests/nostr-relay-info.test.mjs    # 68 assertions
node tests/nostr-draft.test.mjs         # 64 assertions
node tests/nostr-feed-card.test.mjs     # 63 assertions
node tests/nostr-nip27.test.mjs         # 63 assertions
node tests/nostr-article.test.mjs       # 50 assertions
node tests/reply-thread.test.mjs        # 47 assertions
node tests/terminal-utilities.test.mjs  # 47 assertions
node tests/nostr-outbox.test.mjs        # 50 assertions
node tests/nostr-search.test.mjs        # 36 assertions
node tests/nostr-bunker.test.mjs        # 13 assertions
node tests/nostr-mute.test.mjs          # 13 assertions
node tests/nostr-notif-order.test.mjs   # 29 assertions
```

`tests/nostr-mobile.test.mjs` covers relay reconnect, held posts, the phone
layout rules, slow-network caching, the vendored `nostr-tools` and the manifest.

`tests/nostr-pointer.test.mjs` covers hex, npub, nprofile, note, nevent and
naddr decoding, and the profile or thread page each of those should open.

`tests/nostr-features.test.mjs` covers toasts, mentions, content tags, seen-on
relays, full threads, profile tabs, notifications, the feed cache and custom feeds.

`tests/nostr-guard.test.mjs` covers the checks every incoming event goes
through before a page trusts it. It checks the event shape and signature, and
that relay, Blossom and link URLs are safe even when a stranger wrote them. It
checks that a NIP-09 deletion only removes the deleter's own events, and that a
NIP-57 zap counts the invoice amount only when the bolt11 and the `amount` tag
agree. It also checks how the pages are wired: quotes and replies go through
`buildQuote` and `buildReply`, list edits wait until the latest list has
arrived, the pages can be zoomed, and one-shot sockets close at EOSE.

`tests/nostr-article.test.mjs` covers the article title rule. The renderer
always prints the title from the `title` tag, then renders the body through
marked. Articles that open their content with `# Judul` therefore printed the
same title twice: once as the heading, once as an h1 in the body. Five
published articles had this, and patching them by hand would have meant
re-signing five events. `assets/nostr-article.js` drops the repeated line
instead, in one place, so articles stay editable without touching events that
are already out.

`tests/nostr-imeta.test.mjs` covers NIP-92 media metadata. Before it, a note
carrying a photo said nothing about the file: every image was announced to
screen readers as "Media", the dimensions were guessed from a CSS box, and a
dead host meant a dead picture. The events that carry `imeta` tags are written
by other people, so the `alt` and `fallback` values are untrusted input —
those assertions check that a quote in `alt` cannot break out of the attribute
and that a `javascript:` fallback is dropped rather than handed to the image.
One real hole was found this way, in a browser rather than in a unit test: the
HTML-safe URL check used by the media assembler did not require an http(s)
scheme, so `fallback javascript:…` passed it. Metadata URLs now go through a
stricter check.

`tests/blossom-auth.test.mjs` guards a real incident: blossom-server 6.4.1
started *requiring* the BUD-11 `x` tag (the sha256 of the blob) for uploads.
Phosphor was sending a tag named `payload` instead, so every media upload was
rejected with `403 Auth token does not authorize operation on blob …`.
Verified against a real 6.4.1 server: `payload` → 403, `x` → 201. Keep the
`x` tag.

The rules for that upload — hashing the file, building the kind 24242
authorisation event, signing it, and sending it as `Authorization: Nostr …` —
live in **one** file, `assets/blossom-auth.js`, used by all seven pages. They
used to be copied into each page, which is why the 6.4.1 change had to be
fixed in seven places at once (and why one page, `bookmark.html`, never
showed the server's rejection message at all). The test therefore checks two
things: that the module really produces a matching `x` tag for the file being
uploaded (it feeds a fake `fetch` and inspects the header actually sent), and
that no page keeps a copy of the rules, so a copy cannot drift again.

`tests/nostr-note.test.mjs` covers reply detection (NIP-10), quote targets
(NIP-18) and GitHub link parsing — including the cases that must *not* match,
such as `github.com.evil.example`, `gist.github.com` and `javascript:` URLs.
Its fixtures are three real notes taken from the relay, kept verbatim.

`tests/og-meta-quotes.test.mjs` covers Open Graph meta extraction. A
double-quoted description such as `content="Hi I'm …"` used to stop at the
apostrophe, so `/og` returned `"Hi I"`. The same parser lives in the Pages
Function and in the browser fallback, so both are checked: apostrophes inside
double quotes, double quotes inside single quotes, and the ordinary cases that
already worked.

`tests/nostr-embed.test.mjs` covers YouTube URL detection (including the URLs
that must *not* match, like Vimeo and look-alike domains) and the media
assembler: which blocks get packed into a grid, which stay full width, and why
the original order inside a note is preserved.

`tests/reply-thread.test.mjs` guards a navigation rule, not a rendering one:
the `[r]` button on a reply card must open that reply's own thread page
(`thread.html?id=…`) instead of pulling focus back into the composer of the
current page, which would answer the main post. The test slices the actions bar of the main post
(`mt-4`) and of a reply card (`mt-3`) and asserts that only the main post still
calls `focus()`. Mutation-checked: putting the old handler back on a reply card
fails four assertions.

`tests/nostr-nip05.test.mjs` guards an honesty rule, not a feature: every page
used to print "handle ✓ domain" the moment a profile merely CONTAINED a nip05
field, without ever fetching anything — so anyone could claim someone else's
handle and Phosphor showed it as verified. Now the check mark appears only after
`https://<domain>/.well-known/nostr.json?name=<local>` has confirmed the pubkey.
The test covers the parser (hosts, IP literals, injection attempts), the fetch
result ('valid' / 'invalid' / 'error' / 'none'), caching and de-duplication, and
the "no check mark without proof" promise across several failure modes.

Which reactions count as "liked" is one rule too: Phosphor has a single
like/love button (no custom emoji picker), so `+`, an empty content, and a heart
(`❤` / `♥`, with or without a variation selector) all mean "we liked this",
while `-` (the NIP-25 dislike) and plain emoji such as 👍 do not. Counting every
kind 7 as a like was a real bug — a dislike used to light the button up.

`tests/nostr-like.test.mjs` covers like/unlike as NIP-09 sets: state is
recomputed from every known reaction minus the deleted ones, so the result no
longer depends on the arrival order of events (a stale reaction plus its
deletion used to hide a like that was still live on another relay).

Media assembly used to be inlined in each page — the same URL classifier was
pasted into seven pages (ten places), and it had already drifted: three
different "video not supported" texts, an alt of "Pulse Media" on two branches,
and one page missing `rel="noopener noreferrer"`. It now lives once, in
`NostrEmbed.assembleMedia(content, opts)`, which returns `{ html, text }`:
`html` is the media laid out (YouTube players full width, files packed into a
grid, original order preserved by a single pass) and `text` is the content with
the media URLs removed. Options are per-page layout only (wrap class, grid
class, extra attributes for the NSFW spoiler). Tests part 9 covers the assembler
and part 10 asserts that no page carries the old code any more — the count of
`assembleMedia()` call sites must stay at ten.

The rest of the note text pipeline (escape, then linkify bare URLs, then NIP-19
ids) was inlined too — and had drifted the same way (notifications.html linkified
URLs without `rel="noopener noreferrer"`). It is now `NostrNote.renderContentText(text, ev)`
with `escapeHtml` alongside it. Two branches are deliberately left out: the sport
activity branches in index.html and profile.html do escape + linkify but do NOT
resolve NIP-19 ids, so wiring them in would change behaviour. The test asserts
exactly ten `renderContentText` call sites and exactly two remaining copies.

The media rules are no longer duplicated: each page calls the shared assembler,
which is the single place that classifies a URL. `grep -c 'assembleMedia(' *.html`
must still add up to ten call sites across the seven pages; if a new page needs
media, call `assembleMedia` there and bump that number deliberately.

The surrounding page HTML (card layout, action buttons) is still written per
page — that part is not shared and is not covered by the count above.

## 📜 License
Developed for decentralization. Free to modify, fork, and use as needed. Hack the planet! 🌐