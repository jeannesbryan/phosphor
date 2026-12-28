/* Open Graph meta content extraction, including mixed quotes.
   Run: node tests/og-meta-quotes.test.mjs

   A double-quoted attribute such as content="Hi I'm …" used to stop at the
   apostrophe, so /og returned description "Hi I". The same parser lives in
   the Pages Function and in the browser fallback, so both are checked.
*/
import { createRequire } from 'node:module';
import { parseOpenGraph as parseServer } from '../functions/og.js';

const require = createRequire(import.meta.url);
const note = require('../assets/nostr-note.js');

let pass = 0, fail = 0;
const out = [];
function ok(name, cond) { if (cond) { pass++; out.push('  ok   ' + name); } else { fail++; out.push('  FAIL ' + name); } }
function eq(name, got, want) {
    const g = JSON.stringify(got), w = JSON.stringify(want);
    if (g === w) { pass++; out.push('  ok   ' + name); }
    else { fail++; out.push('  FAIL ' + name + '\n         got  ' + g + '\n         want ' + w); }
}

const PAGE = 'https://jeannesbryan.my.id/';
const FULL_DESC = "Hi I'm Jeannes Bryan, an NPC who loves watching sports, exploring technology, building random things on the internet, and spending a lot of time questioning how things work to find ways to make them better.";

function preview(html, url) {
    return {
        client: note.parseOpenGraph(html, url || PAGE),
        server: parseServer(html, url || PAGE)
    };
}

function bothEq(name, html, field, want, url) {
    const got = preview(html, url);
    eq('client: ' + name, got.client && got.client[field], want);
    eq('server: ' + name, got.server && got.server[field], want);
}

// ----------------------------------------- apostrophe in a double-quoted value
{
    const html = [
        '<meta property="og:title" content="Jeannes Bryan"/>',
        '<meta property="og:description" content="' + FULL_DESC + '"/>',
        '<meta property="og:image" content="https://jeannesbryan.my.id/assets/jeannesbryan-card.jpg"/>',
        '<meta property="og:site_name" content="Jeannes Bryan"/>'
    ].join('');
    bothEq('og:description keeps the apostrophe in "Hi I\'m …"', html, 'description', FULL_DESC);
    bothEq('og:title is unchanged beside an apostrophe description', html, 'title', 'Jeannes Bryan');
    bothEq('og:site_name is unchanged beside an apostrophe description', html, 'site', 'Jeannes Bryan');
    const got = preview(html);
    ok('client: the live "Hi I" truncation is gone', got.client && got.client.description !== 'Hi I');
    ok('server: the live "Hi I" truncation is gone', got.server && got.server.description !== 'Hi I');
}

bothEq(
    'name=description keeps an apostrophe',
    '<meta name="description" content="Hi I\'m from the plain description tag">',
    'description',
    "Hi I'm from the plain description tag"
);

bothEq(
    'twitter:description keeps an apostrophe when og:description is absent',
    '<meta name="twitter:title" content="Jeannes Bryan"><meta name="twitter:description" content="Hi I\'m on Twitter">',
    'description',
    "Hi I'm on Twitter"
);

bothEq(
    'content-before-property keeps an apostrophe',
    '<meta content="Hi I\'m written content-first" property="og:description"><meta content="Jeannes Bryan" property="og:title">',
    'description',
    "Hi I'm written content-first"
);

// ----------------------------------------- double quote in a single-quoted value
bothEq(
    'single-quoted content keeps an inner double quote',
    '<meta property="og:title" content="Quoted"><meta property=\'og:description\' content=\'He said "hello" today\'>',
    'description',
    'He said "hello" today'
);

bothEq(
    'single-quoted content-before-property keeps an inner double quote',
    '<meta content=\'She replied "yes"\' property=\'og:description\'><meta content="Quoted" property="og:title">',
    'description',
    'She replied "yes"'
);

// ----------------------------------------- standard cases that already worked
{
    const html = [
        '<meta property="og:site_name" content="The Conversation" />',
        '<meta property="og:title" content="Gerobak kopi menyerbu jalanan: Sinyal buruk kualitas lapangan kerja Indonesia" />',
        '<meta property="og:description" content="Bisnis swasta harus diberikan iklim berusaha yang baik untuk berkembang." />',
        '<meta property="og:image" content="https://images.theconversation.com/files/778497/original/file.jpeg" />'
    ].join('');
    const url = 'https://theconversation.com/gerobak-kopi';
    bothEq('standard double-quoted og:title still reads', html, 'title',
        'Gerobak kopi menyerbu jalanan: Sinyal buruk kualitas lapangan kerja Indonesia', url);
    bothEq('standard double-quoted og:description still reads', html, 'description',
        'Bisnis swasta harus diberikan iklim berusaha yang baik untuk berkembang.', url);
    bothEq('standard double-quoted og:site_name still reads', html, 'site', 'The Conversation', url);
}

bothEq(
    'standard single-quoted attributes still read',
    '<meta property=\'og:title\' content=\'Hello world\'><meta property=\'og:description\' content=\'Plain single quotes\'>',
    'description',
    'Plain single quotes'
);

bothEq(
    'content-before-property does not leak into the next tag',
    '<meta content="Standard desc" property="og:description"><meta content="Standard title" property="og:title">',
    'title',
    'Standard title'
);

bothEq(
    'HTML entities in the attribute are still decoded',
    '<meta property="og:title" content="A &amp; B"><meta property="og:description" content="Hi I&#39;m here">',
    'description',
    "Hi I'm here"
);

bothEq(
    'og:description still wins over a later name=description',
    '<meta name="description" content="Plain fallback"><meta property="og:description" content="Hi I\'m the Open Graph text">',
    'description',
    "Hi I'm the Open Graph text"
);

console.log(out.join('\n'));
console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
