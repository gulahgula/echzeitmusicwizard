// Run: node --test tests/extension.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const DIR = path.join(__dirname, '..', 'echtzeitmusik-v3');

function sandbox(extra = {}) {
  const c = { TextDecoder, TextEncoder, URL, Date, setTimeout, clearTimeout, AbortController, console: { ...console, error() {} }, ...extra };
  c.self = c;
  vm.createContext(c);
  c.run = file => vm.runInContext(fs.readFileSync(path.join(DIR, file), 'utf8'), c, { filename: file });
  return c;
}
function engine() {
  const c = sandbox();
  ['shared/dictionaries.js', 'shared/extractor.js', 'shared/parser.js'].forEach(c.run);
  return c;
}
const c = engine();
const names = text => Array.from(c.extractEventArtists(text).artists, a => a.name).sort();
const is = (text, want) => assert.deepStrictEqual(names(text), [...want].sort());

test('a recognised neighbour vouches for an unknown instrument', () => {
  is('Ann Lee - nosuchthing\nBo Berg - bass', ['Ann Lee', 'Bo Berg']);
  is('Ann Lee (nosuchthing)\nBo Berg (bass)', ['Ann Lee', 'Bo Berg']);
  is('Ann Lee (space - movement - sound)\nBo Berg (space - movement - sound)', ['Ann Lee', 'Bo Berg']);
});
test('set prefixes and several credits on a line', () => {
  is('First set: Ann Lee - solo saxophone\n\nSecond set: Bo Berg (bass) and Cy Dahl (percussion)', ['Ann Lee', 'Bo Berg', 'Cy Dahl']);
  is('Set 1: Ann Lee - Piano Solo: "24 PIECES"', ['Ann Lee']);
});
test('names without instruments', () => {
  is('Ann Lee\nBo Berg\nCy Dahl (temporal structure)', ['Ann Lee', 'Bo Berg', 'Cy Dahl']);
  is('The Moon Duo (Zazie & Bo Berg)', ['The Moon Duo', 'Zazie', 'Bo Berg']);
});
test('band names', () => {
  const lineup = '\n\nAnn Lee - piano\nBo Berg - bass';
  is('LIP AND OUT' + lineup, ['LIP AND OUT', 'Ann Lee', 'Bo Berg']);
  is('ANN LEE & BO BERG' + lineup, ['Ann Lee', 'Bo Berg']);
  is('FAUSTROLL 4' + lineup, ['FAUSTROLL 4', 'Ann Lee', 'Bo Berg']);
  is('VOODOO (Woodstock Rock) IT/USA' + lineup, ['VOODOO', 'Ann Lee', 'Bo Berg']);
  is('HANNELORE\n(Pop/Rock/Death Metal)' + lineup, ['HANNELORE', 'Ann Lee', 'Bo Berg']);
  is('2 x duo:\nAnn Lee - piano\nBo Berg - bass', ['Ann Lee', 'Bo Berg']);
});
test('composers are not performers', () => {
  is('Ann Lee - cello\n\nAnn Lee is inspired by the composer Alexander Scriabin. Marked by colour.\nMusic: Britten, Penderecki, Saariaho', ['Ann Lee']);
});
test('series titles are learned from line-ups that share nobody', () => {
  const e = engine();
  const get = t => Array.from(e.extractEventArtists(t).artists, a => a.name);
  const s1 = 'Klangabendx\n\nAnn Lee - piano', s2 = 'Klangabendx\n\nBo Berg - bass';
  const b1 = 'SPATZ\n\nCy Dahl - drums', b2 = 'SPATZ\n\nCy Dahl - drums\nDi Falk - cello';
  e.learnSeriesTitles([s1, s2, b1, b2]);
  assert.ok(!get(s1).includes('Klangabendx'));
  assert.ok(get(b1).includes('SPATZ'));
});
test('calendar export', () => {
  const ics = c.buildICS({ dateStr: '31.12.2026', time: '22.30', venueName: 'PAS', address: 'Weg 1, Berlin', infoText: 'Ann Lee - piano\nBo Berg - bass' });
  assert.match(ics, /DTSTART;TZID=Europe\/Berlin:20261231T223000\r\nDTEND;TZID=Europe\/Berlin:20270101T003000/);
  assert.match(ics, /SUMMARY:Ann Lee\\, Bo Berg @ PAS/);
  assert.match(ics, /UID:.+\r\nDTSTAMP:\d{8}T\d{6}Z/);
  assert.ok(ics.split('\r\n').every(l => Buffer.byteLength(l) <= 75));
});

// ── Insights: who is on, who fits, who plays with whom ──
c.run('shared/insights.js');
const plainOf = v => JSON.parse(JSON.stringify(v));
const show = (id, infoText, venueName = 'PAS') => c.Insights.enrich({ id, infoText, venueName, dateStr: '15.01.2027', time: '20.00' });
test('shows are ranked by follows, then partners, then sounds, and say why', () => {
  const together = show('1', 'Ann Lee - piano\nBo Berg - bass');
  const shows = [show('5', 'Fay Gold - harp'), show('4', 'Eve Hart - cello'), show('3', 'Bo Berg - bass\nCy Dahl - drums'), together];
  const scene = c.Insights.buildScene(shows);
  const ranked = c.Insights.rankShows(shows, { followed: new Set(['ann lee']), liked: ['cello'], scene });
  assert.deepStrictEqual(plainOf(ranked.map(r => [r.ev.id, r.reasons.map(x => x.text)])), [
    ['1', ['You follow Ann Lee']], ['3', ['Bo Berg plays with Ann Lee']], ['4', ['Cello, which you picked']], ['5', []]]);
});
test('the map joins people who share a set, counts repeats and leaves the band out', () => {
  const scene = c.Insights.buildScene([show('1', 'FAUSTROLL 4\n\nAnn Lee - piano\nBo Berg - bass'), show('2', 'Ann Lee - piano\nBo Berg - bass')]);
  assert.deepStrictEqual(plainOf(scene.links), [{ a: 'ann lee', b: 'bo berg', count: 2 }]);
  assert.ok(!scene.people.has('faustroll 4'));
});
test('music lookup takes the right person or says it cannot tell', () => {
  const pick = (...artists) => c.Insights.pickArtist('Ann Lee', ['piano'], { artists }).status;
  assert.strictEqual(pick({ id: '1', name: 'Ann Lee', disambiguation: 'pianist, Berlin' }, { id: '2', name: 'Ann Lee', disambiguation: 'dance singer' }), 'found');
  assert.strictEqual(pick({ id: '2', name: 'Ann Lee', disambiguation: 'dance singer' }), 'unsure');
  assert.strictEqual(pick({ id: '1', name: 'Ann Lee' }, { id: '2', name: 'Ann Lee' }), 'several');
  assert.strictEqual(pick({ id: '3', name: 'Anne Leeds' }), 'none');
  const links = c.Insights.linksFromRelations([{ type: 'x', url: { resource: 'https://annlee.bandcamp.com/' } }, { type: 'official homepage', url: { resource: 'javascript:alert(1)' } }]);
  assert.deepStrictEqual([links.bandcamp, links.website], ['https://annlee.bandcamp.com/', '']);
});
test('a lookalike address is not taken for a music site', () => {
  const at = resource => ({ type: 'x', url: { resource } });
  const { bandcamp, soundcloud, spotify } = c.Insights.linksFromRelations(['https://evilbandcamp.com/annlee', 'https://evilsoundcloud.com/annlee', 'https://evilopen.spotify.com/annlee'].map(at));
  assert.deepStrictEqual([bandcamp, soundcloud, spotify], ['', '', '']);
  const real = c.Insights.linksFromRelations(['https://annlee.bandcamp.com/', 'https://soundcloud.com/annlee', 'https://open.spotify.com/artist/1'].map(at));
  assert.ok(real.bandcamp && real.soundcloud && real.spotify);
  const listed = url => ({ ...c.extractArtistLinks('', `Ann Lee (piano)\n${url}`)['Ann Lee'] });
  for (const site of ['bandcamp', 'soundcloud', 'spotify']) {
    assert.strictEqual(listed(`https://${site}.com/annlee`)[site], `https://${site}.com/annlee`);
    assert.strictEqual(listed(`https://evil${site}.com/annlee`)[site], '');
  }
});
test('an invalid character code does not stop the calendar', () => {
  const page = info => `<!-- ENTRY: #1 30.12.2026 --><td><div class="calender-entry-info">${info}</div></td><!-- ENTRY: #2 31.12.2026 --><td><div class="calender-entry-info">Bo Berg - bass</div></td>`;
  for (const code of ['9999999999', '1114112', '55357', '0']) {
    const list = c.parseEvents(page(`Ann Lee - piano &#${code};`));
    assert.deepStrictEqual(Array.from(list, e => e.infoText), ['Ann Lee - piano \uFFFD', 'Bo Berg - bass']);
  }
  assert.strictEqual(c.parseEvents(page('J&#246;rg &#128512;'))[0].infoText, 'Jörg 😀');
});
test('music lookup outlasts a busy MusicBrainz', async () => {
  let asked = 0;
  const w = sandbox({ setTimeout: f => (String(f).includes('abort') ? 0 : setTimeout(f, 0)), fetch: async url => {
    if (++asked <= 8) return { ok: false, status: 503 };
    return { ok: true, json: async () => (url.includes('url-rels') ? { relations: [{ type: 'bandcamp', url: { resource: 'https://annlee.bandcamp.com/' } }] } : { artists: [{ id: '1', name: 'Ann Lee', disambiguation: 'pianist' }] }) };
  } });
  ['shared/dictionaries.js', 'shared/extractor.js', 'shared/parser.js', 'shared/insights.js'].forEach(w.run);
  const found = await w.Insights.findMusic('Ann Lee', ['piano']);
  assert.strictEqual(found.links.bandcamp, 'https://annlee.bandcamp.com/');
});
test('a link belongs to an artist only if it carries the name', () => {
  assert.ok(c.isOwnUrl('Ann Lee', 'https://annlee.bandcamp.com/'));
  assert.ok(!c.isOwnUrl('Ann Lee', 'https://venue.example/'));
});

// ── Service worker with a fake clock, storage and calendar ──
const entry = (id, d, t) => `<!-- ENTRY:  #${id}    ${d} --><td align="left" class="tagUhrzeit">Fri</td><td align="right" class="tagUhrzeit">${t}</td><td colspan="5" align="center" valign="middle" class="name-box">Venue${id}</td><div class="calender-entry-info">Ann Lee - drums</div> </td>`;
function worker() {
  const store = { watchedArtists: ['Ann Lee'] }, notes = [], page = { html: '', ok: true };
  let now = 0;
  class Clock extends Date { constructor(...a) { a.length ? super(...a) : super(now); } static now() { return now; } }
  const on = () => ({ addListener(f) { this.fire = f; } });
  const chrome = {
    runtime: { onStartup: on(), onMessage: on(), onInstalled: on(), sendMessage: async () => {}, getURL: x => x },
    alarms: { create() {}, onAlarm: on() }, tabs: { create() {} }, action: { setBadgeText() {}, setBadgeBackgroundColor() {} },
    storage: { onChanged: on(), local: {
      get(keys, cb) { const o = {}; for (const k of [].concat(keys)) if (k in store) o[k] = structuredClone(store[k]); return cb ? cb(o) : Promise.resolve(o); },
      set(o, cb) { Object.assign(store, JSON.parse(JSON.stringify(o))); return cb ? cb() : Promise.resolve(); }, remove() {} } },
    notifications: { create: (id, o) => notes.push(`${o.title} | ${o.message}`), clear: async () => true, onClicked: on() },
  };
  const w = sandbox({ chrome, Date: Clock, CatalogueDB: { async init() {}, async upsertFromEvent() {} },
    fetch: async () => ({ ok: page.ok, status: page.ok ? 200 : 503, arrayBuffer: async () => Buffer.from(page.html, 'latin1') }) });
  w.importScripts = (...files) => files.filter(f => !f.includes('catalogue')).forEach(f => w.run(f.replace('../', '')));
  w.run('background.js');
  const check = async (day, hour, html, ok = true) => { now = new Date(2027, 0, day, hour, 30).getTime(); page.html = html; page.ok = ok; await w.checkAllArtists(); await new Promise(r => setTimeout(r, 5)); };
  return { store, notes, chrome, check, cancelled: () => notes.filter(n => n.includes('cancelled')) };
}
const A = entry(1, '15.01.2027', '20.00'), B = entry(2, '20.01.2027', '20.00'), C = entry(3, '15.01.2027', '22.00');

test('only a future show that left the calendar is cancelled', async () => {
  let w = worker();
  await w.check(15, 18, A + B); await w.check(15, 20, A + B); await w.check(16, 10, B);
  assert.deepStrictEqual(w.cancelled(), []);
  w = worker();
  await w.check(14, 10, A + B); await w.check(14, 11, 'maintenance', false); await w.check(14, 12, 'maintenance');
  assert.deepStrictEqual(w.cancelled(), []);
  await w.check(14, 13, B);
  assert.strictEqual(w.cancelled().length, 1);
});
test('a dismissed reminder does not come back every hour', async () => {
  const w = worker();
  await w.check(15, 2, A);
  w.chrome.notifications.onClicked.fire(w.store.unreadNotifications[0].id);
  await new Promise(r => setTimeout(r, 5));
  w.notes.length = 0;
  for (const h of [3, 4, 5, 6]) await w.check(15, h, A);
  assert.strictEqual(w.notes.length, 0);
  await w.check(15, 16, A);
  assert.strictEqual(w.notes.length, 1);   // the 5-hour reminder still fires
});
test('two shows on one evening both get a reminder', async () => {
  const w = worker();
  await w.check(15, 18, A + C);
  for (const v of ['Venue1', 'Venue3']) assert.ok(w.notes.some(n => n.includes(v)));
});

test('calendar feed', async () => {
  const { bundle } = require('../feed/build.js');
  const { createFeed } = await import(`data:text/javascript,${encodeURIComponent(bundle('none'))}`);
  let now = Date.UTC(2027, 0, 10), visits = 0, up = false;
  const feed = createFeed({ now: () => now, fetchPage: async () => { visits++; return new Response(up ? A + entry(2, '20.01.2027', '20.00').replace('Ann Lee', 'Bo Berg') : 'x', { status: up ? 200 : 503 }); } });
  const get = q => feed(new Request(`https://feed.example/${q}`));
  assert.strictEqual((await get('')).status, 400);
  assert.strictEqual((await get('?a=Ann%20Lee')).status, 503);
  up = true; now += 2 * 60000;
  const res = await get('?a=ann%20lee%7CNobody%20Else');
  assert.match(res.headers.get('content-type'), /^text\/calendar/);
  const ics = await res.text();
  assert.match(ics, /SUMMARY:Ann Lee @ Venue1/);
  assert.ok(!ics.includes('Bo Berg'));
  assert.ok((await (await get('?a=Nobody%20Else')).text()).includes('END:VCALENDAR'));
  assert.strictEqual(visits, 2);                       // the second list came from memory
  up = false; now += 3 * 3600000;
  assert.match(await (await get('?a=Ann%20Lee')).text(), /Ann Lee/);   // site down: last copy
});
