// The calendar feed: a list of artists in the address, their shows as iCalendar.
// Request in, Response out, so it runs unchanged on Deno, Workers, Bun and Node 20+.
// It keeps no accounts and writes nothing down; the address is the subscription.
function createFeed({ fetchPage = fetch, now = () => Date.now() } = {}) {
  const CALENDAR = 'https://echtzeitmusik.de/index.php?page=calendar&filter=all';
  const FRESH_MS = 30 * 60000;      // at most one visit to echtzeitmusik.de per half hour
  const RETRY_MS = 60000;           // and one a minute while it is failing
  const MAX_ARTISTS = 300;
  let shows = null, readAt = -Infinity, triedAt = -Infinity, reading = null;

  async function read() {
    triedAt = now();
    const res = await fetchPage(CALENDAR, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw new Error(`calendar answered ${res.status}`);
    const list = parseEvents(fixMojibake(new TextDecoder('windows-1252').decode(await res.arrayBuffer())));
    if (!list.length) throw new Error('calendar page has no listings');
    learnSeriesTitles(list.map(ev => ev.infoText));
    shows = list.map(Insights.enrich);
    readAt = now();
  }
  // While the site is down an older copy is better than nothing.
  async function current() {
    if (now() - readAt > FRESH_MS && (reading || now() - triedAt > RETRY_MS)) {
      reading = reading || read().finally(() => { reading = null; });
      try { await reading; } catch (e) { console.warn('[feed]', e.message); }
    }
    return shows;
  }

  const plain = (status, text) => new Response(text, { status, headers: { 'content-type': 'text/plain; charset=utf-8' } });
  return async function handle(request) {
    if (request.method !== 'GET' && request.method !== 'HEAD') return plain(405, 'Only GET works here.');
    const names = (new URL(request.url).searchParams.get('a') || '').split('|').map(s => s.trim()).filter(Boolean);
    if (!names.length) return plain(400, 'Add artists to the address, for example ?a=Axel%20Dorner%7CTony%20Elieh');
    if (names.length > MAX_ARTISTS) return plain(400, `At most ${MAX_ARTISTS} artists.`);
    const list = await current();
    // An error, not an empty calendar: apps keep their last copy on an error.
    if (!list) return plain(503, 'The calendar cannot be read right now.');
    const wanted = new Set(names.map(Insights.artistKey));
    const mine = list.filter(ev => ev.artists.some(a => wanted.has(a.key)));
    return new Response(request.method === 'HEAD' ? null : buildICS(mine, { name: 'echtzeitmusik', now: new Date(readAt) }), {
      headers: { 'content-type': 'text/calendar; charset=utf-8', 'cache-control': 'private, max-age=1800' },
    });
  };
}
