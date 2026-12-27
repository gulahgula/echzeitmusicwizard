// ─────────────────────────────────────────────────────────────────────────
//  echtzeitmusik · insights
//  What the dashboard, the popup and the tests know about shows and people:
//  who is on a listing, how well a show fits what you follow, who plays with
//  whom, and where an artist's own music is. No DOM in here.
//  Load after parser.js.
// ─────────────────────────────────────────────────────────────────────────
const Insights = (() => {
  // One person, one key: accents and case never split somebody in two.
  const SPELLINGS = new Map([
    ['fabiana strifler', 'fabiana striffler'], ['akio takase', 'aki takase'],
    ['silvio annesse', 'silvio annese'], ['rodolfo pacapelo', 'rodolfo paccabelo'],
  ]);
  const artistKey = name => {
    const key = normalizeArtistName(String(name || '')).toLowerCase().replace(/ß/g, 'ss');
    return SPELLINGS.get(key) || key;
  };

  const ENSEMBLE = /\b(?:duo|trio|quartett?|quintett?|sextett?|ensemble|orchestra|orchester|band|collective|kollektiv)\b/i;

  // Listing → listing with its people. `sets` holds who shares a set.
  function enrich(ev) {
    const found = extractEventArtists(ev.infoText || '').artists;
    const credited = found.some(a => a.sources.some(s => s.startsWith('credit')));
    const artists = found.map(a => ({
      key: artistKey(a.name),
      name: a.name,
      instruments: a.instruments.map(expandSingleInstrument),
      genres: a.genres,
      // A band name above its line-up is an act, not one more person.
      isAct: credited && !a.instruments.length && !a.sources.some(s => /^(?:credit|roster|members|dj|role|cue)/.test(s))
        && (a.sources.includes('act-header') || !!a.isGroup || ENSEMBLE.test(a.name)),
      links: (ev.artistLinks && ev.artistLinks[a.name]) || {},
    }));
    const known = new Map(artists.map(a => [a.key, a]));
    const sets = extractPerformanceBlocks(ev.infoText || '')
      .map(b => [...new Set(b.map(artistKey))].filter(k => known.has(k) && !known.get(k).isAct))
      .filter(b => b.length);
    return { ...ev, start: parseEventDateTime(ev.dateStr, ev.time), day: catNormalizeDate(ev.dateStr), artists, sets };
  }

  const pairKey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);

  // Who plays with whom: the current calendar plus everything the archive has
  // seen. Both can hold the same show, so a pair takes the larger count.
  function buildScene(shows, archive = []) {
    const people = new Map();
    const pairs = new Map();
    const acts = new Set();
    const person = (key, name) => {
      if (!people.has(key)) people.set(key, { key, name, shows: 0, venues: new Map(), instruments: [] });
      return people.get(key);
    };
    for (const ev of shows) {
      for (const a of ev.artists) {
        if (a.isAct) { acts.add(a.key); continue; }
        const p = person(a.key, a.name);
        p.shows++;
        if (ev.venueName) p.venues.set(ev.venueName, (p.venues.get(ev.venueName) || 0) + 1);
        a.instruments.forEach(i => { if (!p.instruments.includes(i)) p.instruments.push(i); });
      }
      const seen = new Set();
      for (const set of ev.sets) {
        set.forEach((a, i) => set.slice(i + 1).forEach(b => seen.add(pairKey(a, b))));
      }
      seen.forEach(k => pairs.set(k, (pairs.get(k) || 0) + 1));
    }
    const fromArchive = new Map();
    for (const rec of archive) {
      const key = artistKey(rec.name);
      if (acts.has(key) || looksLikeNonArtist(rec.name) || isSeriesTitle(rec.name)) continue;
      const instruments = (rec.instruments || []).map(i => i.name);
      if (!people.has(key) && !instruments.length && rec.name === rec.name.toUpperCase()) continue;   // most likely a band
      const p = person(key, rec.name);
      p.shows = Math.max(p.shows, (rec.events || []).length);
      (rec.venues || []).forEach(v => p.venues.set(v.name, Math.max(p.venues.get(v.name) || 0, v.count || 1)));
      instruments.forEach(i => { if (!p.instruments.includes(i)) p.instruments.push(i); });
      for (const c of rec.collaborators || []) {
        const other = artistKey(typeof c === 'string' ? c : c.name);
        if (other && other !== key) fromArchive.set(pairKey(key, other), Math.max(fromArchive.get(pairKey(key, other)) || 0, c.count || 1));
      }
    }
    fromArchive.forEach((n, k) => pairs.set(k, Math.max(pairs.get(k) || 0, n)));

    const partners = new Map([...people.keys()].map(k => [k, new Map()]));
    const links = [];
    pairs.forEach((count, k) => {
      const [a, b] = k.split('|');
      if (!partners.has(a) || !partners.has(b)) return;
      partners.get(a).set(b, count);
      partners.get(b).set(a, count);
      links.push({ a, b, count });
    });
    return { people, links, partners };
  }

  // How well a show fits: people you follow, then people who play with them,
  // then the sounds you picked, then sounds your artists have in common. Every point given has a
  // sentence next to it, so the order can always be explained.
  function scoreShow(ev, { followed, liked = [], scene, sounds = null }) {
    const reasons = [];
    const here = ev.artists.filter(a => followed.has(a.key));
    if (here.length) {
      reasons.push({ type: 'follow', points: 100 * here.length, text: `You follow ${listNames(here.map(a => a.name))}` });
    }
    const ties = [];
    for (const a of ev.artists) {
      if (followed.has(a.key) || !scene) continue;
      for (const [other, count] of scene.partners.get(a.key) || []) {
        if (followed.has(other)) ties.push({ a, other, count });
      }
    }
    // On this very bill the tie says nothing new: the followed artist is there.
    const news = ties.filter(t => !here.some(h => h.key === t.other)).sort((x, y) => y.count - x.count);
    if (news.length) {
      const top = news[0];
      const more = new Set(news.map(t => t.a.key)).size - 1;
      reasons.push({
        type: 'partner', points: Math.min(40, 14 + 6 * Math.min(top.count, 3) + 2 * more),
        text: `${top.a.name} plays with ${scene.people.get(top.other).name}${more > 0 ? `, and ${more} more here play with artists you follow` : ''}`,
      });
    }
    const has = kw => ev.artists.some(a => a.instruments.some(i => matchesSound(i, kw)) || a.genres.some(g => matchesSound(g, kw)));
    const picked = liked.filter(has);
    if (picked.length) reasons.push({ type: 'sound', points: Math.min(45, 15 * picked.length), text: `${capital(listNames(picked))}, which you picked` });
    else if (sounds && !here.length) {
      const shared = [...sounds].filter(([kw, n]) => n >= 2 && has(kw)).sort((x, y) => y[1] - x[1])[0];
      if (shared) reasons.push({ type: 'sound', points: 4, text: `${capital(shared[0])}, like ${shared[1]} artists you follow` });
    }
    return { ev, score: reasons.reduce((n, r) => n + r.points, 0), reasons };
  }

  function rankShows(shows, taste) {
    // Instruments your followed artists have in common.
    const sounds = new Map();
    if (taste.scene) {
      for (const key of taste.followed) {
        (taste.scene.people.get(key)?.instruments || []).forEach(i => sounds.set(i, (sounds.get(i) || 0) + 1));
      }
    }
    return shows.map(ev => scoreShow(ev, { ...taste, sounds }))
      .sort((a, b) => b.score - a.score || a.ev.start - b.ev.start);
  }

  // "saxophone" covers "alto saxophone"; "bass" does not cover "bass clarinet".
  function matchesSound(value, wanted) {
    const v = foldDiacritics(value), w = foldDiacritics(wanted);
    return v === w || v.endsWith(' ' + w);
  }
  const capital = s => s.charAt(0).toUpperCase() + s.slice(1);
  function listNames(names) {
    if (names.length < 2) return names[0] || '';
    if (names.length > 3) return `${names.slice(0, 2).join(', ')} and ${names.length - 2} more`;
    return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  }

  // ── An artist's own pages, from MusicBrainz ──────────────────────────────
  // Only asked when you press "Find music": the artist's name is all that is
  // sent. The answer is kept, so nobody is looked up twice.
  const MB = 'https://musicbrainz.org/ws/2/artist';
  const SCENE_WORDS = /\b(?:jazz|improvis\w*|improv|experimental|avant\w*|electro\w*|noise|contemporary|new music|neue musik|sound art\w*|drone|ambient|berlin)\b/i;

  // Search answer → the right person, or why there is none.
  function pickArtist(name, instruments, answer) {
    const key = artistKey(name);
    const same = ((answer && answer.artists) || []).filter(a =>
      artistKey(a.name) === key || (a.aliases || []).some(x => artistKey(x.name) === key));
    if (!same.length) return { status: 'none' };
    const words = instruments.map(i => foldDiacritics(i).split(' ').pop()).filter(w => w.length > 3);
    const fits = same.filter(a => {
      const about = foldDiacritics([a.disambiguation, ...(a.tags || []).map(t => t.name), a.area && a.area.name, a['begin-area'] && a['begin-area'].name].filter(Boolean).join(' '));
      return SCENE_WORDS.test(about) || words.some(w => about.includes(w.slice(0, 5)));
    });
    if (fits.length === 1) return { status: 'found', id: fits[0].id };
    if (same.length === 1) return { status: 'unsure', id: same[0].id };
    return { status: 'several' };
  }

  function linksFromRelations(relations) {
    const links = { bandcamp: '', soundcloud: '', youtube: '', spotify: '', website: '' };
    for (const r of relations || []) {
      const url = r.url && r.url.resource;
      if (!url || r.ended || !/^https?:\/\//.test(url)) continue;
      const host = new URL(url).hostname;
      const type = isOnSite(host, 'bandcamp.com') ? 'bandcamp' : isOnSite(host, 'soundcloud.com') ? 'soundcloud'
        : /(?:^|\.)youtube\.com$/.test(host) ? 'youtube' : isOnSite(host, 'open.spotify.com') ? 'spotify'
        : r.type === 'official homepage' ? 'website' : '';
      if (type && !links[type]) links[type] = url;
    }
    return links;
  }

  const wait = ms => new Promise(r => setTimeout(r, ms));
  let queue = Promise.resolve();
  // MusicBrainz allows one request a second. When it is overloaded it turns
  // requests away for up to half a minute at a time, so keep trying for about a
  // minute: quickly at first, then less often.
  const PAUSES = [1.1, 1.5, 2, 3, 4, 5, 6, 8, 10, 12];
  function ask(url) {
    const run = async () => {
      for (const pause of PAUSES) {
        await wait(pause * 1000);
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 8000);
        try {
          const res = await fetch(url, { signal: ctrl.signal });
          if (res.ok) return await res.json();
          if (res.status !== 503 && res.status !== 429) break;
        } catch (e) { if (typeof navigator !== 'undefined' && navigator.onLine === false) break; } finally { clearTimeout(timer); }
      }
      throw new Error('MusicBrainz is busy');
    };
    const result = queue.then(run);
    queue = result.catch(() => {});
    return result;
  }

  async function findMusic(name, instruments = []) {
    const q = String(name).replace(/["\\]/g, ' ');
    const pick = pickArtist(name, instruments, await ask(`${MB}?fmt=json&limit=8&query=${encodeURIComponent(`artist:"${q}" OR alias:"${q}"`)}`));
    if (!pick.id) return { status: pick.status, links: {} };
    const links = linksFromRelations((await ask(`${MB}/${pick.id}?inc=url-rels&fmt=json`)).relations);
    return { status: Object.values(links).some(Boolean) ? pick.status : 'none', id: pick.id, links };
  }

  return { artistKey, enrich, buildScene, scoreShow, rankShows, matchesSound, listNames, pickArtist, linksFromRelations, findMusic };
})();
if (typeof self !== 'undefined') self.Insights = Insights;
