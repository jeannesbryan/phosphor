/* Tests for pointer URLs, profile edits, composer file filtering, and OG rewrite.
   Run: node tests/nostr-pointer.test.mjs */
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolvePointer, previewFor } from '../functions/preview.js';

const require = createRequire(import.meta.url);
const note = require('../assets/nostr-note.js');
globalThis.NostrNote = note;
const pointer = require('../assets/nostr-pointer.js');
const edit = require('../assets/nostr-profile-edit.js');
const composer = require('../assets/nostr-composer.js');
const relay = require('../assets/nostr-relay.js');
const bunker = require('../assets/nostr-bunker.js');

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
function ok(name, cond) { if (cond) pass++; else { fail++; console.log('  FAIL ' + name); } }
function eq(name, a, b) { const same = JSON.stringify(a) === JSON.stringify(b); ok(name + (same ? '' : ` -> ${JSON.stringify(a)}`), same); }

const NPUB = 'npub1gcxzte5zlkncx26j68ez60fzkvtkm9e0vrwdcvsjakxf9mu9qewqlfnj5z';
const PK = note.nip19Decode(NPUB).pubkey;
const NOTE_ID = '884b51a879b8541f7dc766bf53ad3e943e9b96008697e752c7fc4d509b66ac64';

eq('hex pubkey passes through', pointer.pubkeyOf(PK), PK);
eq('npub becomes hex', pointer.pubkeyOf(NPUB), PK);
eq('nostr:npub becomes hex', pointer.pubkeyOf('nostr:' + NPUB), PK);
eq('a bare hex id is accepted as a pointer', pointer.pubkeyOf(NOTE_ID), NOTE_ID);
eq('hex event id passes through', pointer.eventIdOf(NOTE_ID), NOTE_ID);
ok('searching an npub opens the profile', pointer.pageFor(NPUB).indexOf('profile.html?pubkey=') === 0);
ok('the profile share url uses npub', pointer.profileUrl(PK).indexOf('npub1') !== -1);
ok('the thread share url uses nevent', pointer.threadUrl(NOTE_ID, PK, 1).indexOf('nevent1') !== -1);

ok('the editor installs on profile.html', edit.isProfilePage('/profile.html'));
ok('the editor also installs on the live /profile address', edit.isProfilePage('/profile'));
ok('a trailing slash still counts as the profile page', edit.isProfilePage('/profile/'));
ok('another page does not get the edit button', !edit.isProfilePage('/index.html'));
eq('unknown profile fields survive an edit', edit.buildContent({ name: 'A', bot: true }, { name: 'B', about: 'hi' }).bot, true);
eq('an emptied field is removed', edit.buildContent({ name: 'A', about: 'x' }, { name: 'A', about: '' }).about, undefined);
eq('only image and video files are accepted', composer.filesFrom([{ type: 'image/png' }, { type: 'text/plain' }, { type: 'video/mp4' }]).length, 2);

eq('a stored publish names the accepted count', relay.describePublish({ sent: 3, accepted: ['a', 'b'], rejected: [] }, 'Note').ok, true);
eq('zero accepted is a failure', relay.describePublish({ sent: 2, accepted: [], rejected: [{ reason: 'blocked' }] }, 'Note').ok, false);

{
    const built = bunker.buildNostrConnectUri({ clientPubkey: 'aa'.repeat(32), relays: ['wss://relay.damus.io'], secret: 's3cret' });
    ok('nostrconnect uri starts with the scheme', built.ok && built.uri.indexOf('nostrconnect://') === 0);
    ok('the secret is in the uri', built.uri.indexOf('secret=s3cret') !== -1);
    eq('a uri without a relay is refused', bunker.buildNostrConnectUri({ clientPubkey: 'aa'.repeat(32), relays: [] }).reason, 'relay');
}

eq('preview resolves an npub', resolvePointer(NPUB).hex, PK);
eq('preview resolves hex', resolvePointer(PK).hex, PK);
eq('preview refuses junk', resolvePointer('hello'), null);

{
    const pages = ['index.html', 'profile.html', 'thread.html', 'compose.html'];
    for (const p of pages) {
        const src = readFileSync(join(root, p), 'utf8');
        ok(p + ': loads the pointer module', src.indexOf('nostr-pointer.js') !== -1);
        ok(p + ': loads the composer module', src.indexOf('nostr-composer.js') !== -1);
        ok(p + ': loads the actions module', src.indexOf('nostr-actions.js') !== -1);
    }
    ok('compose.html loads mention suggestions', readFileSync(join(root, 'compose.html'), 'utf8').indexOf('nostr-mention.js') !== -1);
    ok('the manifest can receive a share', /"share_target"/.test(readFileSync(join(root, 'assets/site.webmanifest'), 'utf8')));
}

console.log(pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
