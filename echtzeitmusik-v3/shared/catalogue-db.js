const CatalogueDB = (() => {
  const DB_NAME = 'echzeit-catalogue';
  const DB_VERSION = 1;
  let db = null;

  // Instrument abbreviation map: canonical copy is INSTRUMENT_ABBREV in
  // dictionaries.js (loaded before this file). Fall back to an empty object so
  // a standalone import still works.
  const ABBREV = (typeof INSTRUMENT_ABBREV !== 'undefined') ? INSTRUMENT_ABBREV : {};

  function normalizeInstrumentName(inst) {
    const lower = inst.toLowerCase().trim();
    // Remove parenthetical suffixes like "(SOLO)", "(fx)", etc.
    const cleaned = lower.replace(/\s*\([^)]*\)\s*$/g, '').trim();
    // Check abbreviation map
    if (ABBREV[cleaned]) return ABBREV[cleaned];
    // Check if already a full name
    return cleaned;
  }

  function init() {
    return new Promise((resolve, reject) => {
      if (db) return resolve(db);
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (e) => {
        const d = e.target.result;
        if (!d.objectStoreNames.contains('artists')) {
          const store = d.createObjectStore('artists', { keyPath: 'normalizedKey' });
          store.createIndex('name', 'name', { unique: false });
          store.createIndex('followed', 'followed', { unique: false });
          store.createIndex('lastSeen', 'lastSeen', { unique: false });
        }
        if (!d.objectStoreNames.contains('meta')) {
          d.createObjectStore('meta', { keyPath: 'key' });
        }
      };
      req.onsuccess = (e) => { db = e.target.result; resolve(db); };
      req.onerror = (e) => reject(e.target.error);
    });
  }

  function tx(storeName, mode) {
    return db.transaction(storeName, mode).objectStore(storeName);
  }

  function promisify(req) {
    return new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  function today() {
    return new Date().toISOString().slice(0, 10);
  }

  async function getSyncInfo() {
    await init();
    const meta = tx('meta', 'readonly');
    const result = await promisify(meta.get('syncInfo'));
    return result || { key: 'syncInfo', lastGitHubSync: null, artistCount: 0 };
  }

  async function setSyncInfo(info) {
    await init();
    const meta = tx('meta', 'readwrite');
    await promisify(meta.put({ key: 'syncInfo', ...info }));
  }

  async function getArtist(normalizedKey) {
    await init();
    const store = tx('artists', 'readonly');
    return promisify(store.get(normalizedKey));
  }

  async function getAll() {
    await init();
    const store = tx('artists', 'readonly');
    return promisify(store.getAll());
  }

  async function putArtist(artist) {
    await init();
    const store = tx('artists', 'readwrite');
    return promisify(store.put(artist));
  }

  async function deleteArtist(normalizedKey) {
    await init();
    const store = tx('artists', 'readwrite');
    return promisify(store.delete(normalizedKey));
  }

  async function count() {
    await init();
    const store = tx('artists', 'readonly');
    return promisify(store.count());
  }

  async function isFollowed(normalizedKey) {
    const artist = await getArtist(normalizedKey);
    return artist ? !!artist.followed : false;
  }

  async function setFollowed(normalizedKey, followed) {
    let artist = await getArtist(normalizedKey);
    if (!artist) {
      artist = createEmptyArtist(normalizedKey, normalizedKey);
    }
    artist.followed = followed;
    artist.lastUpdated = new Date().toISOString();
    await putArtist(artist);
  }

  async function getFollowed() {
    const all = await getAll();
    return all.filter(a => a.followed);
  }

  async function search(query) {
    const all = await getAll();
    const q = query.toLowerCase().trim();
    if (!q) return all;
    return all.filter(a => {
      if (a.name.toLowerCase().includes(q)) return true;
      if (a.aliases && a.aliases.some(al => al.toLowerCase().includes(q))) return true;
      if (a.instruments && a.instruments.some(i => i.name.toLowerCase().includes(q))) return true;
      if (a.venues && a.venues.some(v => v.name.toLowerCase().includes(q))) return true;
      if (a.genres && a.genres.some(g => g.toLowerCase().includes(q))) return true;
      if (a.tags && a.tags.some(t => t.toLowerCase().includes(q))) return true;
      return false;
    });
  }

  // Established collaborators for one artist, sourced from the ARCHIVE (every
  // stored event) rather than the live feed. Pairing unit is the performance
  // SET (collection passes per-block collaborators), and a collaborator is
  // "real" once the pair has shared a set in `minShared` different events —
  // a bond that emerges as the archive grows.
  // Returns [{ name, count }] sorted by shared-event count, descending.
  async function getCollaborators(normalizedKey, minShared) {
    await init();
    const min = minShared || 2;
    const artist = await getArtist(normalizedKey);
    if (!artist || !artist.collaborators) return [];
    const self = (artist.name || '').toLowerCase();
    return artist.collaborators
      .filter(c => (c.count || 0) >= min && c.name.toLowerCase() !== self)
      .sort((a, b) => (b.count || 0) - (a.count || 0));
  }

  // Synchronous variant: filter an already-loaded artist record's collaborators.
  // Useful in render paths that hold the catalogue list in memory.
  function filterCollaborators(artist, minShared) {
    const min = minShared || 2;
    if (!artist || !artist.collaborators) return [];
    const self = (artist.name || '').toLowerCase();
    return artist.collaborators
      .filter(c => (c.count || 0) >= min && c.name.toLowerCase() !== self)
      .sort((a, b) => (b.count || 0) - (a.count || 0));
  }

  async function getByInstrument(instrument) {
    const all = await getAll();
    const q = instrument.toLowerCase();
    return all.filter(a =>
      a.instruments && a.instruments.some(i => i.name.toLowerCase().includes(q))
    );
  }

  async function getByVenue(venue) {
    const all = await getAll();
    const q = venue.toLowerCase();
    return all.filter(a =>
      a.venues && a.venues.some(v => v.name.toLowerCase().includes(q))
    );
  }

  async function upsertFromEvent(data) {
    // data: { name, instruments[], venue: {name, city}, date, time, description, collaborators[] }
    await init();
    const key = normalizeArtistName(data.name).toLowerCase();
    let artist = await getArtist(key);

    if (!artist) {
      // Case-insensitive fallback: find existing entry with different case
      const all = await getAll();
      const match = all.find(function(a) {
        return normalizeForDedup(a.name) === normalizeForDedup(data.name);
      });
      if (match) {
        artist = match;
        await deleteArtist(match.normalizedKey);
        artist.normalizedKey = key;
      } else {
        artist = createEmptyArtist(key, data.name);
        artist.firstSeen = data.date;
      }
    }

    // Merge genre from extracted list (scoped to artist lines by caller)
    const extractedGenres = data.genres || [];

    // Merge instruments (append if new, bump confidence)
    if (data.instruments && data.instruments.length > 0) {
      if (!artist.instruments) artist.instruments = [];
      for (const inst of data.instruments) {
        const normalized = normalizeInstrumentName(inst);
        const existing = artist.instruments.find(i => i.name.toLowerCase() === normalized.toLowerCase());
        if (existing) {
          existing.confidence = Math.min(1, (existing.confidence || 0.5) + 0.1);
        } else {
          artist.instruments.push({ name: normalized, confidence: 0.5 });
        }
      }
    }

    // Merge genres (append if new)
    if (extractedGenres.length > 0) {
      if (!artist.genres) artist.genres = [];
      for (const g of extractedGenres) {
        if (!artist.genres.includes(g)) artist.genres.push(g);
      }
    }

    // Merge links from event data (first valid link wins unless current is a search placeholder)
    if (data.bandcamp || data.soundcloud || data.youtube || data.spotify || data.website) {
      if (!artist.links) artist.links = {};
      const linkTargets = {
        bandcamp: [['bandcamp.com/search']],
        soundcloud: [['soundcloud.com/search']],
        youtube: [['youtube.com/search', 'youtu.be/search']],
        spotify: [['spotify.com/search']],
        website: [['bandcamp.com/search', 'soundcloud.com/search']],
      };
      for (const [platform, searchSets] of Object.entries(linkTargets)) {
        const value = data[platform];
        if (!value) continue;
        const current = artist.links[platform];
        if (!current || searchSets[0].some(function(s) { return current.includes(s); })) {
          artist.links[platform] = value;
        }
      }
    }

    // Append events (dedup by date+venue+time)
    if (!artist.events) artist.events = [];
    const venueForEvent = data.venue?.name ? fixVenueSpacing(data.venue.name) : '';
    const normalizedTime = (data.time || '').replace(/[^\d.:]/g, '').trim();
    const eventKey = `${data.date}|${venueForEvent}|${normalizedTime}`;
    let exists = artist.events.some(e =>
      `${e.date}|${e.venue || ''}|${(e.time || '').replace(/[^\d.:]/g, '').trim()}` === eventKey
    );
    if (!exists) {
      artist.events.push({
        date: data.date,
        time: data.time || '',
        venue: venueForEvent,
        address: data.address || '',
        description: data.description || '',
      });
    }

    // Merge venues (increment count only for new events)
    if (data.venue && data.venue.name) {
      if (!artist.venues) artist.venues = [];
      const venueName = fixVenueSpacing(data.venue.name);
      const venueKey = venueName.toLowerCase().replace(/[^a-z0-9]/g, '');
      const existing = artist.venues.find(v => v.name.toLowerCase().replace(/[^a-z0-9]/g, '') === venueKey);
      if (existing) {
        if (!exists) {
          existing.count = (existing.count || 1) + 1;
          existing.lastSeen = data.date;
        }
      } else {
        artist.venues.push({
          name: venueName,
          city: data.venue.city || '',
          count: 1,
          firstSeen: data.date,
          lastSeen: data.date,
        });
      }
    }

    // Merge collaborators (increment count only for new events)
    if (data.collaborators && data.collaborators.length > 0) {
      if (!artist.collaborators) artist.collaborators = [];
      for (const collab of data.collaborators) {
        const existing = artist.collaborators.find(function(c) { return c.name.toLowerCase() === collab.toLowerCase(); });
        if (existing) {
          if (!exists) existing.count = (existing.count || 1) + 1;
        } else {
          artist.collaborators.push({ name: collab, count: 1 });
        }
      }
    }

    // Update activity stats
    if (data.date && !exists) {
      const year = data.date.slice(0, 4);
      const month = parseInt(data.date.slice(5, 7), 10);
      if (!artist.activity) artist.activity = {};
      if (!artist.activity[year]) artist.activity[year] = { total: 0, months: [], venues: 0 };
      const yr = artist.activity[year];
      yr.total = (yr.total || 0) + 1;
      if (!yr.months.includes(month)) yr.months.push(month);
      // Recount unique venues for this year
      const yearVenues = new Set(
        artist.events.filter(e => e.date && e.date.startsWith(year)).map(e => e.venue).filter(Boolean)
      );
      yr.venues = yearVenues.size;
    }

    // Update lastSeen
    if (data.date && (!artist.lastSeen || data.date > artist.lastSeen)) {
      artist.lastSeen = data.date;
    }

    artist.lastUpdated = new Date().toISOString();
    await putArtist(artist);
    return artist;
  }

  const VARIANT_GROUPS = [
    ['fabiana striffler', 'fabiana strifler'],
    ['ipek odabasi', 'ipek odabaşı'],
    ['silvio annese', 'silvio annesse'],
    ['aki takase', 'akio takase'],
    ['rodolfo paccabelo', 'rodolfo pacapelo'],
    ['tomas becket', 'tomás becket'],
  ];

function normalizeForDedup(name) {
  return name
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\u0131/g, 'i')  // Turkish dotless ı → i
    .replace(/[^a-z0-9\s]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

  async function findDeduplicationCandidates() {
    await init();
    const all = await getAll();
    const candidates = [];
    
    // Group by normalized key
    const byKey = new Map();
    for (const artist of all) {
      const key = normalizeForDedup(artist.name);
      if (!byKey.has(key)) byKey.set(key, []);
      byKey.get(key).push(artist);
    }
    
    // Find groups with multiple artists
    for (const [key, artists] of byKey) {
      if (artists.length > 1) {
        candidates.push({ key, artists: artists.map(a => a.name) });
      }
    }
    
    // Also check known variant groups
    for (const group of VARIANT_GROUPS) {
      const found = group.filter(g => all.some(a => normalizeForDedup(a.name) === normalizeForDedup(g)));
      if (found.length > 1) {
        candidates.push({ key: 'variant-group', artists: found });
      }
    }
    
    return candidates;
  }

  async function mergeArtists(keepName, mergeNames) {
    await init();
    const all = await getAll();
    const keepArtist = all.find(a => normalizeForDedup(a.name) === normalizeForDedup(keepName));
    if (!keepArtist) return { success: false, error: 'Keep artist not found' };
    
    for (const mergeName of mergeNames) {
      const mergeArtist = all.find(a => normalizeForDedup(a.name) === normalizeForDedup(mergeName));
      if (!mergeArtist || mergeArtist.normalizedKey === keepArtist.normalizedKey) continue;
      
      // Merge instruments
      for (const inst of mergeArtist.instruments || []) {
        const normalized = normalizeInstrumentName(inst.name);
        const existing = keepArtist.instruments.find(i => i.name.toLowerCase() === normalized.toLowerCase());
        if (existing) {
          existing.confidence = Math.min(1, (existing.confidence || 0.5) + (inst.confidence || 0.5));
        } else {
          keepArtist.instruments.push({ name: normalized, confidence: inst.confidence || 0.5 });
        }
      }
      
      // Merge venues
      for (const ven of mergeArtist.venues || []) {
        const existing = keepArtist.venues.find(v => v.name === ven.name);
        if (existing) {
          existing.count = Math.max(existing.count || 0, ven.count || 0);
        } else {
          keepArtist.venues.push(ven);
        }
      }
      
      // Merge events
      for (const ev of mergeArtist.events || []) {
        const venue = fixVenueSpacing(ev.venue || '');
        const eventKey = `${ev.date}|${venue}|${(ev.time || '').replace(/[^\d.:]/g, '').trim()}`;
        const exists = keepArtist.events.some(e => `${e.date}|${fixVenueSpacing(e.venue || '')}|${(e.time || '').replace(/[^\d.:]/g, '').trim()}` === eventKey);
        if (!exists) keepArtist.events.push({ ...ev, venue });
      }
      
      // Merge collaborators
      for (const coll of mergeArtist.collaborators || []) {
        const cname = typeof coll === 'string' ? coll : coll.name;
        const existing = keepArtist.collaborators.find(c => (typeof c === 'string' ? c : c.name) === cname);
        if (existing) {
          if (typeof existing === 'object' && typeof coll === 'object') {
            existing.count = (existing.count || 0) + (coll.count || 0);
          }
        } else {
          keepArtist.collaborators.push(coll);
        }
      }
      
      // Merge genres
      for (const g of mergeArtist.genres || []) {
        if (!keepArtist.genres.includes(g)) keepArtist.genres.push(g);
      }
      
      // Merge tags
      for (const t of mergeArtist.tags || []) {
        if (!keepArtist.tags.includes(t)) keepArtist.tags.push(t);
      }
      
      // Merge bio (keep longer)
      if (mergeArtist.bio && mergeArtist.bio.length > (keepArtist.bio || '').length) {
        keepArtist.bio = mergeArtist.bio;
      }
      
      // Merge links
      for (const [key, val] of Object.entries(mergeArtist.links || {})) {
        if (val && (!keepArtist.links[key] || val.length > keepArtist.links[key].length)) {
          keepArtist.links[key] = val;
        }
      }
      
      // Mark as merged
      mergeArtist.aliases = mergeArtist.aliases || [];
      mergeArtist.aliases.push(mergeName);
      mergeArtist.mergedInto = keepArtist.normalizedKey;
      
      await putArtist(keepArtist);
      await putArtist(mergeArtist);
    }
    
    return { success: true, keepKey: keepArtist.normalizedKey };
  }

  // Remove duplicate events and merge duplicate venues across all artists
  const venueKey = name => fixVenueSpacing(name || '').toLowerCase().replace(/[^a-z0-9]/g, '');

  // Venue counts always follow from the shows that are kept.
  function venuesOf(events, old) {
    const venues = new Map();
    for (const ev of events) {
      const key = venueKey(ev.venue);
      if (!key) continue;
      if (!venues.has(key)) venues.set(key, { name: ev.venue, city: (old || []).find(v => venueKey(v.name) === key)?.city || '', count: 0, firstSeen: ev.date || '', lastSeen: ev.date || '' });
      const v = venues.get(key);
      v.count++;
      if (ev.date && (!v.firstSeen || ev.date < v.firstSeen)) v.firstSeen = ev.date;
      if (ev.date && ev.date > v.lastSeen) v.lastSeen = ev.date;
    }
    return [...venues.values()];
  }

  // One show per date, venue and time. Older versions saved some venues glued or
  // split ("PANDAplatforma", "Schnei derei"); the calendar's own spelling wins,
  // and for a venue it no longer lists the most common one does.
  async function dedupEvents(knownVenues = []) {
    await init();
    const all = await getAll();
    const spellings = new Map();
    for (const artist of all) {
      for (const ev of artist.events || []) {
        const key = venueKey(ev.venue);
        if (!spellings.has(key)) spellings.set(key, new Map());
        spellings.get(key).set(ev.venue, (spellings.get(key).get(ev.venue) || 0) + 1);
      }
    }
    const best = new Map([...spellings].map(([key, m]) => [key, [...m].sort((a, b) => b[1] - a[1])[0][0]]));
    knownVenues.forEach(name => best.set(venueKey(name), name));

    let totalRemoved = 0;
    for (const artist of all) {
      const events = new Map();
      for (const ev of artist.events || []) {
        const key = `${ev.date}|${venueKey(ev.venue)}|${(ev.time || '').replace(/[^\d.:]/g, '')}`;
        if (events.has(key)) totalRemoved++;
        else events.set(key, { ...ev, venue: best.get(venueKey(ev.venue)) || ev.venue || '' });
      }
      if (!events.size) continue;
      const kept = [...events.values()], venues = venuesOf(kept, artist.venues);
      if (JSON.stringify([kept, venues]) === JSON.stringify([artist.events, artist.venues])) continue;
      artist.events = kept;
      artist.venues = venues;
      await putArtist(artist);
    }
    return totalRemoved;
  }

  // Who played with whom, read again from the listings kept with every show.
  // Version 3.0 emptied these lists when its archive was first opened, and
  // counts from before that were inflated. Known names always stay.
  async function partnersFromShows() {
    const all = await getAll();
    const setsOf = new Map();
    const read = text => {
      if (!setsOf.has(text)) setsOf.set(text, extractPerformanceBlocks(text).map(b => b.map(n => normalizeArtistName(n))));
      return setsOf.get(text);
    };
    for (const artist of all) {
      const self = normalizeForDedup(artist.name), found = new Map();
      for (const ev of artist.events || []) {
        const partners = new Map();
        for (const set of ev.description ? read(ev.description) : []) {
          if (!set.some(n => normalizeForDedup(n) === self)) continue;
          for (const n of set) if (normalizeForDedup(n) !== self && !looksLikeNonArtist(n) && !isSeriesTitle(n)) partners.set(normalizeForDedup(n), n);
        }
        partners.forEach((name, key) => found.set(key, { name, count: (found.get(key)?.count || 0) + 1 }));
      }
      for (const c of artist.collaborators || []) {
        const known = typeof c === 'string' ? { name: c } : c, key = normalizeForDedup(known.name);
        found.set(key, { ...known, count: found.get(key)?.count || 1 });
      }
      const next = [...found.values()];
      if (JSON.stringify(next) === JSON.stringify(artist.collaborators || [])) continue;
      artist.collaborators = next;
      await putArtist(artist);
    }
  }

  // Housekeeping before the archive is shown: duplicates, one-time migrations of
  // older databases, and entries that were never artists.
  async function maintain(knownVenues) {
    await init();
    await dedupEvents(knownVenues);
    const preSyncInfo = await getSyncInfo();
    // Clean any self-collaborations from DB (case-insensitive match)
    const allArtists = await getAll();
    for (const a of allArtists) {
      if (!a.collaborators || a.collaborators.length === 0) continue;
      const before = a.collaborators.length;
      a.collaborators = a.collaborators.filter(function(c) {
        return typeof c === 'string' ? c.toLowerCase() !== a.name.toLowerCase() : c.name.toLowerCase() !== a.name.toLowerCase();
      });
      if (a.collaborators.length !== before) await putArtist(a);
    }
    // One-time migration: lowercase all normalizedKeys and merge case-variant duplicates
    if (!preSyncInfo?.keysLowered) {
      const allForMerge = await getAll();
      const byNorm = new Map();
      for (const a of allForMerge) {
        const norm = a.name.toLowerCase();
        if (!byNorm.has(norm)) byNorm.set(norm, []);
        byNorm.get(norm).push(a);
      }
      for (const [norm, group] of byNorm) {
        if (group.length < 2) {
          // Single entry: just lowercase its key
          const a = group[0];
          const oldKey = a.normalizedKey || a.name;
          const lowered = oldKey.toLowerCase();
          if (lowered !== oldKey) {
            a.normalizedKey = lowered;
            await deleteArtist(oldKey);
            await putArtist(a);
          }
          continue;
        }
        // Multiple entries: merge into the one with the best data
        group.sort(function(x, y) { return (y.events?.length || 0) - (x.events?.length || 0); });
        const keep = group[0];
        const keepOldKey = keep.normalizedKey || keep.name;
        keep.normalizedKey = norm;
        for (let i = 1; i < group.length; i++) {
          const mergeA = group[i];
          if (mergeA.events) {
            if (!keep.events) keep.events = [];
            for (const ev of mergeA.events) {
              const key = `${ev.date}|${ev.venue || ''}|${(ev.time || '').replace(/[^\d.:]/g, '')}`;
              if (!keep.events.some(function(e) { return `${e.date}|${e.venue || ''}|${(e.time || '').replace(/[^\d.:]/g, '')}` === key; })) {
                keep.events.push(ev);
              }
            }
          }
          if (mergeA.venues) {
            if (!keep.venues) keep.venues = [];
            for (const v of mergeA.venues) {
              const key = v.name.toLowerCase().replace(/[^a-z0-9]/g, '');
              if (!keep.venues.some(function(w) { return w.name.toLowerCase().replace(/[^a-z0-9]/g, '') === key; })) {
                keep.venues.push(v);
              } else {
                const existing = keep.venues.find(function(w) { return w.name.toLowerCase().replace(/[^a-z0-9]/g, '') === key; });
                existing.count = (existing.count || 0) + (v.count || 0);
              }
            }
          }
          if (mergeA.collaborators) {
            if (!keep.collaborators) keep.collaborators = [];
            for (const c of mergeA.collaborators) {
              if (!keep.collaborators.some(function(kc) { return (typeof kc === 'string' ? kc : kc.name).toLowerCase() === (typeof c === 'string' ? c : c.name).toLowerCase(); })) {
                keep.collaborators.push(c);
              }
            }
          }
          if (mergeA.instruments) {
            if (!keep.instruments) keep.instruments = [];
            for (const inst of mergeA.instruments) {
              if (!keep.instruments.some(function(ki) { return ki.name.toLowerCase() === inst.name.toLowerCase(); })) {
                keep.instruments.push(inst);
              }
            }
          }
          if (mergeA.genres) {
            if (!keep.genres) keep.genres = [];
            for (const g of mergeA.genres) {
              if (!keep.genres.includes(g)) keep.genres.push(g);
            }
          }
          if (mergeA.links) {
            if (!keep.links) keep.links = {};
            for (const [platform, url] of Object.entries(mergeA.links)) {
              if (!keep.links[platform]) keep.links[platform] = url;
            }
          }
          await deleteArtist(mergeA.normalizedKey || mergeA.name);
        }
        await deleteArtist(keepOldKey);
        await putArtist(keep);
      }
      await setSyncInfo({ ...preSyncInfo, keysLowered: true });
    }
    if (!preSyncInfo?.partnersFromShows) {
      await partnersFromShows();
      await setSyncInfo({ ...(await getSyncInfo()), partnersFromShows: true });
    }
    // Silently purge any non-artist entries (instruments, noise words, etc.)
    const allRaw = await getAll();
    const badKeys = allRaw.filter(a => looksLikeNonArtist(a.name) || isSeriesTitle(a.name)).map(a => a.normalizedKey);
    for (const k of badKeys) await deleteArtist(k);
    // Normalize any un-expanded instrument abbreviations in DB
    for (const a of allRaw) {
      if (badKeys.includes(a.normalizedKey)) continue;
      if (!a.instruments || a.instruments.length === 0) continue;
      let changed = false;
      for (const inst of a.instruments) {
        const expanded = expandSingleInstrument(inst.name);
        if (expanded !== inst.name) { inst.name = expanded; changed = true; }
      }
      if (changed) await putArtist(a);
    }
  }

  function createEmptyArtist(normalizedKey, displayName) {
    return {
      name: displayName,
      normalizedKey,
      aliases: [],
      projects: [],
      instruments: [],
      genres: [],
      venues: [],
      events: [],
      activity: {},
      collaborators: [],
      bio: '',
      links: { bandcamp: '', spotify: '', youtube: '', soundcloud: '', website: '' },
      tags: [],
      followed: false,
      localEdit: false,
      firstSeen: null,
      lastSeen: null,
      lastUpdated: new Date().toISOString(),
      version: 1,
    };
  }

  return {
    init,
    getArtist,
    getAll,
    putArtist,
    deleteArtist,
    count,
    isFollowed,
    setFollowed,
    getFollowed,
    search,
    getCollaborators,
    filterCollaborators,
    getByInstrument,
    getByVenue,
    upsertFromEvent,
    dedupEvents,
    maintain,
    getSyncInfo,
    setSyncInfo,
    createEmptyArtist,
  };
})();
