/* Tests for assets/nostr-bunker.js
   Run: node tests/nostr-bunker.test.mjs
   Fake sockets and fake crypto: no relay, no bunker, no CDN. */
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const bunker = require('../assets/nostr-bunker.js');

let pass = 0, fail = 0;
const out = [];
function ok(name, cond) { if (cond) { pass++; out.push('  ok   ' + name); } else { fail++; out.push('  FAIL ' + name); } }
function eq(name, got, want) {
    const g = JSON.stringify(got), w = JSON.stringify(want);
    if (g === w) { pass++; out.push('  ok   ' + name); }
    else { fail++; out.push('  FAIL ' + name + '\n         got  ' + g + '\n         want ' + w); }
}

const REMOTE = 'aa'.repeat(32);
const USER = 'bb'.repeat(32);
const CLIENT_SK = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
const CLIENT_PK = 'cc'.repeat(32);

eq('a bunker uri without a relay is refused', bunker.parseBunkerUri('bunker://' + REMOTE).reason, 'relay');
eq('a non-bunker uri is refused', bunker.parseBunkerUri('https://x').reason, 'scheme');
{
    const p = bunker.parseBunkerUri('bunker://' + REMOTE + '?relay=wss%3A%2F%2Fr.example&secret=s3cret');
    ok('a complete uri parses', p.ok);
    eq('the host is the remote signer', p.remotePubkey, REMOTE);
    eq('the relay is kept', p.relays, ['wss://r.example']);
    eq('the secret is kept', p.secret, 's3cret');
}

function fakeTools() {
    return {
        generateSecretKey: () => CLIENT_SK,
        getPublicKey: (sk) => (bunker.hexFromBytes(sk) === bunker.hexFromBytes(CLIENT_SK) ? CLIENT_PK : USER),
        finalizeEvent: (ev) => Object.assign({}, ev, { id: 'id-' + ev.content.length, sig: 'sig', pubkey: ev.pubkey }),
        nip44: {
            v2: {
                utils: { getConversationKey: () => 'k' },
                encrypt: (plain) => 'enc:' + plain,
                decrypt: (cipher) => {
                    if (String(cipher).indexOf('enc:') !== 0) throw new Error('bad');
                    return String(cipher).slice(4);
                }
            }
        }
    };
}

function fakeHub(tools) {
    const listeners = [];
    function openSocket() {
        const sock = {
            readyState: 0,
            onopen: null,
            onmessage: null,
            send(frame) {
                const data = JSON.parse(frame);
                if (data[0] !== 'EVENT') return;
                const ev = data[1];
                const plain = tools.nip44.v2.decrypt(ev.content);
                const req = JSON.parse(plain);
                let result = 'ack';
                if (req.method === 'get_public_key') result = USER;
                if (req.method === 'sign_event') {
                    const tpl = JSON.parse(req.params[0]);
                    result = JSON.stringify(Object.assign({}, tpl, { id: 'signed', sig: 'sig', pubkey: USER }));
                }
                if (req.method === 'switch_relays') result = null;
                const reply = {
                    kind: 24133,
                    pubkey: REMOTE,
                    content: tools.nip44.v2.encrypt(JSON.stringify({ id: req.id, result: result })),
                    tags: [['p', CLIENT_PK]]
                };
                setTimeout(() => {
                    listeners.forEach((fn) => fn({ data: JSON.stringify(['EVENT', 'sub', reply]) }));
                }, 0);
            },
            close() { this.readyState = 3; }
        };
        listeners.push((msg) => { if (sock.onmessage) sock.onmessage(msg); });
        setTimeout(() => {
            sock.readyState = 1;
            if (sock.onopen) sock.onopen();
        }, 0);
        return sock;
    }
    return { openSocket };
}

{
    const tools = fakeTools();
    const hub = fakeHub(tools);
    const result = await bunker.login('bunker://' + REMOTE + '?relay=wss://r.example&secret=s3cret', {
        loadTools: () => Promise.resolve(tools),
        openSocket: hub.openSocket,
        timeoutMs: 1000,
        clientKey: { sk: CLIENT_SK, pk: CLIENT_PK, hex: bunker.hexFromBytes(CLIENT_SK) }
    });
    ok('login succeeds against a fake bunker', result.ok);
    eq('the user pubkey comes from get_public_key, not the uri', result.pubkey, USER);
    ok('a client key is returned for restore', typeof result.clientSkHex === 'string' && result.clientSkHex.length === 64);
    const signed = await globalThis.nostr.signEvent({ kind: 1, content: 'hi', tags: [], created_at: 1, pubkey: USER });
    eq('signEvent returns the bunker-signed event', signed.sig, 'sig');
    eq('and keeps the note content', signed.content, 'hi');
    if (result.client) result.client.close();
}

{
    const tools = fakeTools();
    const hub = fakeHub(tools);
    const result = await bunker.restore({
        uri: 'bunker://' + REMOTE + '?relay=wss://r.example',
        clientSkHex: bunker.hexFromBytes(CLIENT_SK),
        expectedPubkey: USER,
        loadTools: () => Promise.resolve(tools),
        openSocket: hub.openSocket,
        timeoutMs: 1000
    });
    ok('restore reconnects with the stored client key', result.ok);
    eq('restore keeps the user pubkey', result.pubkey, USER);
    if (result.client) result.client.close();
}

console.log(out.join('\n'));
console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
