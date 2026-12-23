// Opens the dashboard in Chromium with an artist who has 35 past shows and
// checks that every one is listed, venue counts add up, and partners an older
// version dropped are read back from the kept listings.
// Run: node tests/artist-history.js [extension folder]
// Needs Playwright with Chromium.
const { chromium } = require('playwright');
const fs = require('fs'), os = require('os'), path = require('path');
const dir = path.resolve(process.argv[2] || path.join(__dirname, '../echtzeitmusik-v3'));

(async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'artist-history-'));
  const browser = await chromium.launchPersistentContext(profile, {
    channel: 'chromium', headless: true,
    args: ['--proxy-server=127.0.0.1:9', `--disable-extensions-except=${dir}`, `--load-extension=${dir}`],
  });
  let failed = 0;
  const ok = (name, good) => { if (!good) failed++; console.log(good ? 'ok  ' : 'FAIL', name); };
  try {
    const soon = new Date(Date.now() + 5 * 864e5), two = n => String(n).padStart(2, '0');
    const listing = `<!-- ENTRY:  #1    ${two(soon.getDate())}.${two(soon.getMonth() + 1)}.${soon.getFullYear()} --><td align="left" class="tagUhrzeit">Fri</td><td align="right" class="tagUhrzeit">20.00</td>
<td colspan="5" align="center" valign="middle" class="name-box">Bar</td><div class="calender-entry-info">Carl Dritter - piano</div> </td>`;
    await browser.route('https://echtzeitmusik.de/**', r => r.fulfill({ body: listing, contentType: 'text/html' }));
    const worker = browser.serviceWorkers()[0] || await browser.waitForEvent('serviceworker');
    const page = await browser.newPage();
    page.on('pageerror', e => ok(`no page error: ${e.message}`, false));
    const base = `chrome-extension://${worker.url().split('/')[2]}/`;
    await page.goto(`${base}about/about.html`);
    await page.addScriptTag({ url: `${base}shared/dictionaries.js` });
    for (const f of ['extractor', 'parser', 'insights', 'catalogue-db']) await page.addScriptTag({ url: `${base}shared/${f}.js` });
    await page.evaluate(async () => {
      for (let i = 0; i < 35; i++) {
        const d = new Date(Date.now() - (i + 2) * 864e5).toISOString().slice(0, 10);
        for (const name of ['Anna Beispiel', 'Emil Vorlage']) {
          await CatalogueDB.upsertFromEvent({ name, instruments: ['cello'], venue: { name: i % 7 ? 'Musterraum' : 'KM28', city: '' }, date: d, time: '20.00', address: 'Musterweg 1', description: 'Anna Beispiel - cello\nEmil Vorlage - cello', collaborators: [] });
        }
      }
    });
    await page.goto(`${base}analysis/analysis.html#archive`);
    // Housekeeping runs once the calendar has loaded.
    for (let i = 0; i < 60 && !(await page.evaluate(() => CatalogueDB.getSyncInfo())).partnersFromShows; i++) await page.waitForTimeout(500);
    await page.waitForTimeout(500);
    await page.locator('[data-focus="row-anna beispiel"]').click();
    const panel = page.locator('#panel');
    ok('all 35 past shows are listed', await panel.locator('.past li').count() === 35);
    ok('venue counts', (await panel.locator('.counts li').allInnerTexts()).map(t => t.replace(/\s+/g, ' ')).join() === 'Musterraum 30,KM28 5');
    ok('partner read back from the listings', (await panel.innerText()).includes('Emil Vorlage (35)'));
    await panel.locator('summary').first().click();
    ok('a past show opens its listing', (await panel.locator('details[open]').innerText()).includes('Musterweg 1'));
  } finally {
    await browser.close();
    fs.rmSync(profile, { recursive: true, force: true });
  }
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
