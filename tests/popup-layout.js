// Opens the real popup in Chromium with made-up listings and checks every state
// a show card can have: nothing may be covered, cut off or pushed out.
// Run: node tests/popup-layout.js [extension folder] [folder for screenshots]
// Needs Playwright with Chromium.
const { chromium } = require('playwright');
const fs = require('fs'), os = require('os'), path = require('path');
const dir = path.resolve(process.argv[2] || path.join(__dirname, '../echtzeitmusik-v3'));
const shots = process.argv[3];

const entry = (id, time, venue, info, address = 'Frankfurter Allee 23, 10247 Berlin') => `
<table><tr><td><a name="centry.${id}"></a></td><td class="datum">23.</td><td class="datum">12.</td><td class="datum">26</td>
<td><div class="calender-entry-address">${address}</div></td></tr>
<tr><td><table><tr><td>Wednesday</td><td>${time}</td></tr></table></td><td><div class="calender-entry-icons"></div></td></tr>
<tr><td class="name-box">${venue}</td><td><div class="calender-entry-info">${info.replace(/<br>/g, '\n<br>')}</div></td></tr></table>`;
const LISTINGS = [
  entry(1, '20.00', 'Example Bar', 'Anna Beispiel (alto sax)<br>Jonas Muster (guitar)<br><br>by donation<br>https://example.org/anna'),
  entry(2, '20.00', 'Musterraum', 'Clara Probe - piano<br>Emil Vorlage - cello<br><br>Eintritt frei'),
  entry(3, '20.30', 'Kulturhaus Langerbezeichnungsstrasse',
    'Maximiliane Hohenstein-Wittgenstein (prepared piano)<br>Bartholomaeus Schwarzenberger (contrabass clarinet)<br>https://example.org/' + 'averylongaddresswithoutanybreaks'.repeat(4)),
].join('');

const CASES = [
  { name: 'soon', time: '18:30', want: { soon: 3 } },
  { name: 'on-now', time: '20:10', want: { now: 3 } },
  { name: 'followed', time: '12:00', follow: ['Anna Beispiel', 'Emil Vorlage'], want: { followed: 2 } },
  { name: 'followed-soon', time: '18:30', follow: ['Anna Beispiel', 'Emil Vorlage'], want: { soon: 3, followed: 2 } },
  { name: 'only-second-followed', time: '12:00', follow: ['Emil Vorlage'], want: { followed: 1 } },
  { name: 'over', time: '23:30', want: { past: 3 } },
];

// Runs in the page.
function measure() {
  const problems = [];
  const box = el => { const r = document.createRange(); r.selectNodeContents(el); return r.getBoundingClientRect(); };
  document.querySelectorAll('.event').forEach(card => {
    const c = card.getBoundingClientRect();
    const mark = getComputedStyle(card, '::before');
    const edge = mark.content === 'none' ? 0 : parseFloat(mark.left) + parseFloat(mark.width);
    card.querySelectorAll('.event-lead,.event-time,.event-day,.event-venue,.event-address,.event-links a,.event-free,.event-why,.event-note,.artist-name,.artist-actions,.follow-btn').forEach(el => {
      const r = box(el);
      if (r.width && (r.left < c.left + edge + 4 || r.right > c.right - 4)) problems.push(`covered or outside: ${el.className} "${el.textContent.trim().slice(0, 30)}"`);
    });
    const left = card.querySelector('.event-when').getBoundingClientRect().right;
    card.querySelectorAll('.event-when > *').forEach(el => { if (box(el).right > left) problems.push(`left column too narrow: ${el.className}`); });
    card.querySelectorAll('.artist-tag:not([hidden])').forEach(tag => {
      if (box(tag.querySelector('.artist-name')).right > tag.querySelector('.artist-actions').getBoundingClientRect().left) problems.push(`name runs into links: ${tag.dataset.artist}`);
    });
  });
  const n = s => document.querySelectorAll('.event-' + s).length;
  return { problems, now: n('is-now'), soon: n('is-soon'), followed: n('has-followed'), past: n('past') };
}

(async () => {
  process.env.TZ = 'Europe/Berlin';
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'popup-layout-'));
  const browser = await chromium.launchPersistentContext(profile, {
    channel: 'chromium', headless: true, deviceScaleFactor: 2, timezoneId: 'Europe/Berlin',
    args: ['--proxy-server=127.0.0.1:9', `--disable-extensions-except=${dir}`, `--load-extension=${dir}`],
  });
  let failed = 0;
  try {
    await browser.route('https://echtzeitmusik.de/**', r => r.fulfill({ body: LISTINGS, contentType: 'text/html' }));
    const worker = browser.serviceWorkers()[0] || await browser.waitForEvent('serviceworker');
    const page = await browser.newPage();
    page.on('pageerror', e => { failed++; console.log('FAIL page error:', e.message); });
    await page.setViewportSize({ width: 500, height: 600 });
    const url = `chrome-extension://${worker.url().split('/')[2]}/popup/popup.html`;
    for (const { name, time, follow = [], want } of CASES) {
      await page.clock.setFixedTime(new Date(`2026-12-23T${time}:00+01:00`));
      await page.goto(url);
      await page.evaluate(f => chrome.storage.local.set({ watchedArtists: f }), follow);
      await page.reload();
      await page.waitForSelector('.event');
      await page.waitForTimeout(600);
      const got = await page.evaluate(measure);
      const lead = await page.locator('.event-lead').allInnerTexts();
      const wantLead = { over: '', 'on-now': 'On now' }[name] ?? 'Next on';
      if (lead.join() !== wantLead) got.problems.push(`label says "${lead}", expected "${wantLead}"`);
      for (const [k, v] of Object.entries(want)) if (got[k] !== v) got.problems.push(`expected ${v} ${k}, got ${got[k]}`);
      if (got.problems.length) failed++;
      console.log(got.problems.length ? 'FAIL' : 'ok  ', name, got.problems.join('\n     '));
      if (shots) {
        fs.mkdirSync(shots, { recursive: true });
        await page.setViewportSize({ width: 500, height: 1150 });
        await page.screenshot({ path: path.join(shots, `${name}.png`) });
        await page.setViewportSize({ width: 500, height: 600 });
      }
    }
    await page.evaluate(() => chrome.storage.local.set({ unreadNotifications: [{ id: 'x', artistName: 'Anna Beispiel', eventInfo: 'Example Bar, 23.12.2026, 20.00', address: 'Frankfurter Allee 23, 10247 Berlin', eventTs: Date.parse('2026-12-31T20:00:00+01:00') }] }));
    for (const n of ['reminders', 'no-reminders']) {
      if (n === 'no-reminders') await page.click('.notif-dismiss'); else await page.click('[data-filter=notifications]');
      await page.waitForTimeout(400);
      const items = await page.locator('.notif-list-item').count();
      const good = n === 'reminders' ? items === 1 : items === 0 && await page.locator('.empty-state').count() === 1;
      if (!good) failed++;
      console.log(good ? 'ok  ' : 'FAIL', n);
      if (shots) await page.screenshot({ path: path.join(shots, `${n}.png`) });
    }
  } finally {
    await browser.close();
    fs.rmSync(profile, { recursive: true, force: true });
  }
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
