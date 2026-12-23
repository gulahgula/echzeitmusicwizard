// echtzeitmusik dashboard: one set of listings, six views on it, and one
// artist panel that opens from anywhere.
document.addEventListener('DOMContentLoaded', () => {
  const CALENDAR = 'https://echtzeitmusik.de/index.php?page=calendar&filter=all';
  // Address of the hosted calendar feed (see feed/README.md). Empty: only the download is offered.
  const FEED_URL = '';
  const { artistKey } = Insights;

  const $ = id => document.getElementById(id);
  const view = $('view'), panel = $('panel'), notice = $('notice');

  let shows = [];              // upcoming listings, enriched
  let archive = [];            // catalogue records
  let scene = Insights.buildScene([]);
  let watched = [];            // names as stored
  let followed = new Set();    // their keys
  let liked = [];              // instruments and genres picked on "For you"
  let music = {};              // key → { status, links } found on MusicBrainz
  let remind = true;
  let loaded = false;
  let openArtist = '';
  let panelOpener = null;
  let map = null;
  const expanded = new Set();  // listing ids whose details are open
  const busy = new Set();      // artists being looked up

  // ── Small helpers ────────────────────────────────────────────────────────
  // Elements are built here, never from HTML strings: listing text is foreign.
  function h(tag, props, ...children) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v == null || v === false) continue;
      if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'class') el.className = v;
      else if (k === 'value') el.value = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
    el.append(...children.flat(Infinity).filter(c => c != null && c !== false && c !== ''));
    return el;
  }
  const ext = (href, label, cls) => h('a', { href: normalizeUrl(href), target: '_blank', rel: 'noopener', class: cls }, label);
  const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
  const dayStart = (d = new Date()) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
  const isoDay = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const shortDay = d => d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
  const clock = ev => ev.time.replace('.', ':');
  // A date as a small poster: weekday, big number, month.
  const dateBlock = d => h('span', { class: 'date' }, h('small', null, d.toLocaleDateString('en-GB', { weekday: 'short' })),
    h('b', null, d.getDate()), h('small', null, d.toLocaleDateString('en-GB', { month: 'short', year: d.getFullYear() === new Date().getFullYear() ? undefined : '2-digit' })));
  function toast(text) {
    const el = h('div', { class: 'toast' }, text);
    $('toasts').append(el);
    setTimeout(() => el.remove(), 5000);
  }
  function seg(label, options, current, onpick) {
    return h('div', { class: 'seg', role: 'group', 'aria-label': label }, options.map(([id, text]) =>
      h('button', { type: 'button', 'aria-pressed': String(id === current), onclick: () => onpick(id) }, text)));
  }
  function select(label, first, values, current, onpick) {
    const el = h('select', { 'aria-label': label, onchange: () => onpick(el.value) },
      h('option', { value: '' }, first), values.map(v => h('option', { value: v }, v)));
    el.value = current || '';
    return el;
  }
  function saveFile(name, type, text) {
    const url = URL.createObjectURL(new Blob([text], { type }));
    const a = h('a', { href: url, download: name });
    document.body.append(a); a.click(); a.remove(); URL.revokeObjectURL(url);
  }

  // ── Where we are: #view?key=value ────────────────────────────────────────
  const RANGES = [['today', 'Tonight'], ['tomorrow', 'Tomorrow'], ['next7', '7 days'], ['month', '30 days'], ['all', 'All']];
  function route() {
    const [name, query] = location.hash.slice(1).split('?');
    const p = Object.fromEntries(new URLSearchParams(query || ''));
    // Addresses used by the popup, notifications and older versions.
    if (RANGES.some(([id]) => id === name)) return { name: 'shows', p: { range: name, ...p } };
    if (name === 'following') return { name: 'foryou', p };
    if (name === 'catalogue' || (name === 'artists' && p.scope === 'archive')) return { name: 'archive', p: { ...p, scope: '' } };
    return { name: VIEWS[name] ? name : 'foryou', p };
  }
  function link(name, p = {}) {
    const q = new URLSearchParams(Object.entries(p).filter(([, v]) => v)).toString();
    return `#${name}${q ? `?${q}` : ''}`;
  }
  const go = (name, p) => { location.hash = link(name, p); };
  // Change a filter without filling the back button with every step.
  function refine(p) {
    const r = route();
    history.replaceState(null, '', link(r.name, { ...r.p, ...p }));
    render();
  }

  // ── Following ────────────────────────────────────────────────────────────
  function setWatched(list) {
    watched = [...new Set((list || []).map(n => normalizeArtistName(n)))];
    followed = new Set(watched.map(artistKey));
  }
  const nameOf = key => scene.people.get(key)?.name
    || shows.flatMap(s => s.artists).find(a => a.key === key)?.name
    || archive.find(r => artistKey(r.name) === key)?.name
    || watched.find(n => artistKey(n) === key) || key;

  async function toggleFollow(key) {
    const name = nameOf(key);
    const now = !followed.has(key);
    const stored = (await chrome.storage.local.get('watchedArtists')).watchedArtists || [];
    const list = stored.filter(n => artistKey(n) !== key);
    if (now) list.push(normalizeArtistName(name));
    setWatched(list);
    await chrome.storage.local.set({ watchedArtists: watched });
    refresh();
    if (!now) { toast(`You no longer follow ${name}`); return; }
    const next = showsOf(key)[0];
    toast(next ? `Following ${name}. Next: ${shortDay(next.start)}, ${next.venueName}` : `Following ${name}. No shows listed yet`);
    chrome.runtime.sendMessage({ action: 'artistFollowed', name: normalizeArtistName(name) }).catch(() => {});
  }
  const showsOf = key => shows.filter(s => s.artists.some(a => a.key === key));
  function followButton(key, quiet = false) {
    const on = followed.has(key);
    return h('button', { type: 'button', class: `btn${on || quiet ? '' : ' primary'}`, 'aria-pressed': on ? 'true' : null, 'data-focus': `follow-${key}`,
      'aria-label': `${on ? 'Unfollow' : 'Follow'} ${nameOf(key)}`, onclick: () => toggleFollow(key) }, on ? 'Following' : 'Follow');
  }

  // ── Music links ──────────────────────────────────────────────────────────
  const PLATFORMS = [['bandcamp', 'Bandcamp'], ['soundcloud', 'SoundCloud'], ['youtube', 'YouTube'], ['spotify', 'Spotify'], ['website', 'Website']];
  function musicOf(key) {
    const name = nameOf(key), links = {};
    const add = from => PLATFORMS.forEach(([id]) => { if (!links[id] && from && from[id]) links[id] = from[id]; });
    showsOf(key).forEach(s => add(s.artists.find(a => a.key === key).links));
    // Older versions stored guesses in the archive; keep only addresses that carry the name.
    const old = archive.find(r => artistKey(r.name) === key)?.links || {};
    add(Object.fromEntries(Object.entries(old).filter(([, url]) => url && isOwnUrl(name, url))));
    const found = music[key];
    if (found) add(found.links);
    return { links: PLATFORMS.filter(([id]) => links[id]).map(([id, label]) => ({ label, url: links[id] })), status: found?.status || '' };
  }
  const searches = name => {
    const q = encodeURIComponent(name);
    return [['Bandcamp', `https://bandcamp.com/search?q=${q}`], ['SoundCloud', `https://soundcloud.com/search?q=${q}`], ['YouTube', `https://www.youtube.com/results?search_query=${q}`]];
  };
  async function lookUp(keys) {
    const todo = keys.filter(k => !music[k] && !busy.has(k));
    todo.forEach(k => busy.add(k));
    refresh();
    let failed = false;
    for (const key of todo) {
      try {
        if (failed) continue;
        const instruments = scene.people.get(key)?.instruments || [];
        const found = await Insights.findMusic(nameOf(key), instruments);
        music[key] = { status: found.status, links: found.links };
        await chrome.storage.local.set({ artistMusic: music });
      } catch (e) {
        failed = true;
        toast('MusicBrainz is not answering right now. Try again in a few minutes.');
      } finally {
        busy.delete(key);
        refresh();
      }
    }
  }
  // What we know about one artist's music, in words that say how sure we are.
  function musicLine(key) {
    const { links, status } = musicOf(key), name = nameOf(key);
    if (busy.has(key)) return h('span', { class: 'muted' }, 'Looking… this can take half a minute when MusicBrainz is busy');
    if (links.length) {
      return [links.map(l => ext(l.url, l.label)), status === 'unsure' && h('span', { class: 'muted small' }, 'Same name, but check that it is the same person')];
    }
    const search = [h('span', { class: 'muted small' }, status === 'several' ? 'Several people have this name. Search:' : status ? 'No page found. Search:' : 'Search:'),
      searches(name).map(([label, url]) => ext(url, label, 'small'))];
    return search;
  }

  // ── One listing ──────────────────────────────────────────────────────────
  function person(a) {
    const on = followed.has(a.key);
    return h('button', { type: 'button', class: `person${on ? ' on' : ''}`, 'data-focus': `person-${a.key}`, onclick: e => showArtist(a.key, e.currentTarget) },
      h('span', { class: 'n' }, a.name), h('span', { class: 'i' }, [on && 'following', ...a.instruments].filter(Boolean).join(', ')));
  }
  function showCard(ev, { reasons = [], lead = false, date = false } = {}) {
    const acts = ev.artists.filter(a => a.isAct), people = ev.artists.filter(a => !a.isAct);
    const open = expanded.has(ev.id);
    const visible = open ? people : people.filter((a, i) => i < 8 || followed.has(a.key));
    const title = acts.length ? acts.map(a => a.name).join(' / ')
      : people.length ? '' : (ev.infoText.split('\n').find(l => l.trim()) || ev.venueName).trim();
    const flip = () => { if (open) expanded.delete(ev.id); else expanded.add(ev.id); refresh(); };
    const body = h('div', null,
      title && h('h3', { class: 'act' }, title),
      people.length > 0 && h('div', { class: 'lineup' }, visible.map(person),
        visible.length < people.length && h('button', { type: 'button', class: 'link', onclick: flip }, `and ${people.length - visible.length} more`)),
      h('p', { class: 'where' }, h('button', { type: 'button', onclick: () => go('shows', { range: 'all', venue: ev.venueName }) }, ev.venueName), ev.address && `, ${ev.address}`),
      reasons.length > 0 && h('ul', { class: 'why', 'aria-label': 'Why this show' }, reasons.map(r => h('li', null, r.text))),
      h('div', { class: 'acts' },
        h('button', { type: 'button', class: 'link', 'aria-expanded': String(open), 'data-focus': `open-${ev.id}`, onclick: flip }, open ? 'Close' : people.length ? 'Details and music' : 'Details'),
        h('button', { type: 'button', class: 'link', onclick: () => downloadICS(ev) }, 'Add to calendar'),
        ext(ev.mapHref || `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${ev.venueName} ${ev.address}`)}`, 'Directions'),
        ev.venueWeb && ext(ev.venueWeb, 'Venue website')),
      open && details(ev, people));
    return h('article', { class: `show${lead ? ' lead slab' : ''}` },
      h('div', { class: 'when' }, date && dateBlock(ev.start), h('b', { class: 'time' }, clock(ev)), ev.freeEntry && h('span', { class: 'free' }, 'Free entry')),
      body);
  }
  function details(ev, people) {
    const note = h('div', { class: 'note' });
    renderSanitizedHtml(note, ev.infoHTML);
    const unknown = people.map(a => a.key).filter(k => !musicOf(k).links.length && !music[k] && !busy.has(k));
    return h('div', { class: 'more' },
      people.length > 0 && [
        h('h3', null, 'Listen before you go'),
        h('ul', { class: 'music' }, people.map(a => h('li', null, h('span', null, a.name), musicLine(a.key)))),
        unknown.length > 0 && h('div', { class: 'acts' },
          h('button', { type: 'button', class: 'btn', onclick: () => lookUp(unknown) }, `Find music for ${plural(unknown.length, 'artist')}`),
          h('span', { class: 'muted small' }, 'Asks MusicBrainz, an open music database. Only the names are sent.')),
      ],
      h('h3', null, 'From the listing'), note);
  }

  // ── Views ────────────────────────────────────────────────────────────────
  const upcoming = () => shows.filter(s => s.start.getTime() > Date.now() - 2 * 36e5);
  function inRange(ev, range) {
    const today = dayStart();
    if (/^\d{4}-/.test(range)) return ev.day === range;
    const [from, to] = { today: [0, 1], tomorrow: [1, 2], next7: [0, 7], month: [0, 30] }[range] || [0, 9999];
    return ev.start >= addDays(today, from) && ev.start < addDays(today, to);
  }
  const head = (title, text, ...extra) => h('div', { class: 'head' }, h('div', null, h('h1', null, title), text && h('p', null, text)), extra);

  // Sounds worth offering as a taste: the ones most listings share.
  function commonSounds(n) {
    const count = new Map();
    for (const s of shows) for (const v of new Set(s.artists.flatMap(a => [...a.instruments, ...a.genres]))) count.set(v, (count.get(v) || 0) + 1);
    return [...count].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, n).map(([v]) => v);
  }

  function forYou(p) {
    const all = upcoming();
    const range = p.range || (all.some(s => inRange(s, 'today')) ? 'today' : 'next7');
    const pool = all.filter(s => inRange(s, range));
    const ranked = Insights.rankShows(pool, { followed, liked, scene });
    const fits = ranked.filter(r => r.score > 0), rest = ranked.filter(r => !r.score);
    const hasTaste = followed.size > 0 || liked.length > 0;
    const when = { today: 'tonight', tomorrow: 'tomorrow', next7: 'in the next 7 days', month: 'in the next 30 days', all: 'in the calendar' }[range];
    const title = range === 'today' ? 'Tonight for you' : 'For you';
    const text = !hasTaste ? `${plural(pool.length, 'show')} ${when}. Follow artists or pick sounds, and the best matches move to the top.`
      : fits.length ? `${fits.length} of ${plural(pool.length, 'show')} ${when} ${fits.length === 1 ? 'matches' : 'match'} your taste.`
      : `${plural(pool.length, 'show')} ${when}, none close to your taste.`;
    const dated = range !== 'today' && range !== 'tomorrow';
    const later = !fits.length && range !== 'all' && hasTaste
      ? Insights.rankShows(all.filter(s => !inRange(s, range)), { followed, liked, scene }).filter(r => r.score > 0).sort((a, b) => a.ev.start - b.ev.start)[0] : null;
    const nextOf = [...followed].map(key => ({ key, next: showsOf(key).find(s => s.start > Date.now()) }))
      .sort((a, b) => (a.next ? a.next.start : Infinity) - (b.next ? b.next.start : Infinity));
    const sounds = [...new Set([...liked, ...commonSounds(18)])];

    return [
      head(title, text, seg('When', RANGES, range, id => refine({ range: id }))),
      h('div', { class: 'split' },
        h('div', null,
          fits.map((r, i) => showCard(r.ev, { reasons: r.reasons, lead: i === 0, date: dated })),
          later && h('div', null, h('h2', null, 'Next show that fits'), showCard(later.ev, { reasons: later.reasons, lead: true, date: true })),
          rest.length > 0 && h('section', { style: fits.length || later ? 'margin-top:34px' : null },
            hasTaste && h('h2', null, fits.length ? 'Also on' : 'All shows'),
            rest.slice(0, 12).map((r, i) => showCard(r.ev, { date: dated, lead: !hasTaste && i === 0 })),
            rest.length > 12 && h('p', { style: 'margin-top:16px' }, h('a', { href: link('shows', { range }) }, `See all ${pool.length} shows`))),
          !pool.length && h('div', { class: 'empty' }, h('h2', null, `Nothing listed ${when}`), h('p', null, 'Look a little further ahead.'),
            h('button', { type: 'button', class: 'btn primary', onclick: () => refine({ range: 'month' }) }, 'Show the next 30 days'))),
        h('div', { class: 'side' },
          h('section', null, h('h2', null, 'Artists you follow'),
            nextOf.length ? h('ul', { class: 'follows' }, nextOf.map(({ key, next }) => h('li', null,
              h('button', { type: 'button', onclick: e => showArtist(key, e.currentTarget) }, nameOf(key)),
              h('small', null, next ? shortDay(next.start) : 'no show listed'))))
              : h('p', { class: 'muted' }, 'Nobody yet. Open any name and press Follow.'),
            h('label', { class: 'check', style: 'margin-top:10px' },
              h('input', { type: 'checkbox', checked: remind, onchange: e => { remind = e.target.checked; chrome.storage.local.set({ notifMode: remind ? 'on' : 'off' }); } }),
              'Remind me before their shows')),
          h('section', null, h('h2', null, 'Sounds you like'),
            h('p', { class: 'muted small' }, 'Shows with these rank higher.'),
            h('div', { class: 'chips' }, sounds.map(s => h('button', {
              type: 'button', class: 'chip', 'aria-pressed': String(liked.includes(s)), 'data-focus': `like-${s}`,
              onclick: () => { liked = liked.includes(s) ? liked.filter(x => x !== s) : [...liked, s]; chrome.storage.local.set({ likedSounds: liked }); refresh(); },
            }, s)))))),
    ];
  }

  const dayHead = (d, n) => h('header', null, h('b', null, d.getDate()),
    h('h2', null, { [isoDay(new Date())]: 'Tonight', [isoDay(addDays(dayStart(), 1))]: 'Tomorrow' }[isoDay(d)] || d.toLocaleDateString('en-GB', { weekday: 'long' }),
      h('small', null, d.toLocaleDateString('en-GB', { month: 'long', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' }))),
    h('span', { class: 'muted' }, plural(n, 'show')));
  // The next two weeks at a glance: a taller bar is a fuller evening.
  function fortnight(all, range) {
    const days = Array.from({ length: 14 }, (_, i) => addDays(dayStart(), i));
    const on = new Map(days.map(d => [isoDay(d), all.filter(s => s.day === isoDay(d))]));
    const most = Math.max(1, ...[...on.values()].map(l => l.length));
    return h('div', { class: 'fortnight', role: 'group', 'aria-label': 'Pick a day' }, days.map(d => {
      const iso = isoDay(d), list = on.get(iso), mine = list.some(s => s.artists.some(a => followed.has(a.key)));
      return h('button', { type: 'button', 'aria-pressed': String(range === iso), 'data-focus': `day-${iso}`, disabled: !list.length,
        'aria-label': `${shortDay(d)}, ${plural(list.length, 'show')}${mine ? ', with an artist you follow' : ''}`, onclick: () => refine({ range: range === iso ? '' : iso }) },
        h('i', { class: mine ? 'mine' : null, style: `height:${Math.round(list.length / most * 44)}px` }), h('b', null, d.getDate()), h('small', null, d.toLocaleDateString('en-GB', { weekday: 'short' })));
    }));
  }

  function showsView(p) {
    const range = p.range || 'next7';
    const all = upcoming();
    const list = all.filter(s => inRange(s, range)
      && (!p.venue || s.venueName === p.venue)
      && (!p.sound || s.artists.some(a => [...a.instruments, ...a.genres].some(v => Insights.matchesSound(v, p.sound))))
      && (!p.free || s.freeEntry));
    const days = new Map();
    list.forEach(s => { if (!days.has(s.day)) days.set(s.day, []); days.get(s.day).push(s); });
    const filtered = p.venue || p.sound || p.free;
    return [
      head('Shows', `${plural(list.length, 'show')} at ${plural(new Set(list.map(s => s.venueName)).size, 'venue')}.`, seg('When', RANGES, range, id => refine({ range: id }))),
      fortnight(all, range),
      h('div', { class: 'bar' },
        select('Venue', 'All venues', [...new Set(all.map(s => s.venueName))].sort((a, b) => a.localeCompare(b)), p.venue, v => refine({ venue: v })),
        select('Sound', 'All sounds', [...new Set([p.sound, ...commonSounds(40)].filter(Boolean))].sort(), p.sound, v => refine({ sound: v })),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !!p.free, onchange: e => refine({ free: e.target.checked ? '1' : '' }) }), 'Free entry only'),
        filtered && h('button', { type: 'button', class: 'link', onclick: () => refine({ venue: '', sound: '', free: '' }) }, 'Clear filters')),
      [...days.values()].map(group => h('section', { class: 'day' }, dayHead(group[0].start, group.length), group.map(s => showCard(s)))),
      !list.length && h('div', { class: 'empty' }, h('h2', null, 'No shows match'), h('p', null, filtered ? 'Try fewer filters or a longer period.' : 'Nothing is listed for this period yet.'),
        h('button', { type: 'button', class: 'btn primary', onclick: () => refine({ range: 'all', venue: '', sound: '', free: '' }) }, 'Show everything')),
    ];
  }

  function artistRows(scope) {
    const rows = new Map();
    const row = (key, name) => { if (!rows.has(key)) rows.set(key, { key, name, sounds: [], next: null, count: 0, last: '' }); return rows.get(key); };
    for (const s of upcoming()) for (const a of s.artists) {
      const r = row(a.key, a.name);
      r.count++; r.next = r.next || s;
      a.instruments.forEach(i => { if (!r.sounds.includes(i)) r.sounds.push(i); });
    }
    if (scope !== 'soon') {
      for (const rec of archive) {
        if (looksLikeNonArtist(rec.name) || isSeriesTitle(rec.name)) continue;
        const r = row(artistKey(rec.name), rec.name);
        r.count = Math.max(r.count, (rec.events || []).length);
        r.last = rec.lastSeen || '';
        (rec.instruments || []).forEach(i => { if (!r.sounds.includes(i.name)) r.sounds.push(i.name); });
      }
      watched.forEach(n => row(artistKey(n), n));
    }
    return [...rows.values()].filter(r => scope !== 'following' || followed.has(r.key));
  }
  function artistsView(p) {
    const scope = p.scope || 'soon', sort = p.sort || 'next';
    const q = foldDiacritics(p.q || '');
    const rows = artistRows(scope);
    const sounds = new Map();
    rows.forEach(r => r.sounds.forEach(s => sounds.set(s, (sounds.get(s) || 0) + 1)));
    const list = rows.filter(r => (!q || foldDiacritics(r.name).includes(q)) && (!p.sound || r.sounds.some(s => Insights.matchesSound(s, p.sound))))
      .sort((a, b) => (sort === 'most' ? b.count - a.count : sort === 'next' ? (a.next ? a.next.start : Infinity) - (b.next ? b.next.start : Infinity) || 0 : 0) || a.name.localeCompare(b.name));
    const cap = Number(p.show) || 100;
    const box = h('input', { type: 'search', placeholder: 'Filter by name', 'aria-label': 'Filter by name', value: p.q || '', 'data-focus': 'artist-q', oninput: e => refine({ q: e.target.value, show: '' }) });
    return [
      head('Artists', { soon: `${plural(list.length, 'artist')} with a show coming up.`, following: `You follow ${plural(list.length, 'artist')}.` }[scope],
        seg('Which artists', [['soon', 'Playing soon'], ['following', 'Following']], scope, id => refine({ scope: id, show: '' }))),
      h('div', { class: 'bar' }, box,
        select('Sound', 'All sounds', [...sounds].filter(([s, n]) => n > 1 || s === p.sound).map(([s]) => s).sort(), p.sound, v => refine({ sound: v, show: '' })),
        seg('Sort', [['next', 'Next show'], ['most', 'Most shows'], ['name', 'A to Z']], sort, id => refine({ sort: id }))),
      h('ul', { class: 'rows' }, list.slice(0, cap).map((r, i) => h('li', { class: r.key === openArtist ? 'current' : null },
        h('button', { type: 'button', class: 'open', 'data-focus': `row-${r.key}`, onclick: e => showArtist(r.key, e.currentTarget) },
          // A run of names on one day carries the date once.
          r.next && !(sort === 'next' && i && list[i - 1].next?.day === r.next.day) ? dateBlock(r.next.start) : h('span', { class: 'date' }),
          h('span', null, h('b', null, r.name), r.sounds.slice(0, 4).join(', ')),
          h('span', null, r.next ? r.next.venueName : 'No show listed', r.count > 1 && h('small', null, `${r.count} shows`))),
        followButton(r.key, true)))),
      list.length > cap && h('p', { style: 'margin-top:18px' }, h('button', { type: 'button', class: 'btn', onclick: () => refine({ show: String(cap + 200) }) }, `Show more (${list.length - cap} left)`)),
      !list.length && h('div', { class: 'empty' }, h('h2', null, scope === 'following' && !q ? 'You follow nobody yet' : 'No artist matches'),
        h('p', null, scope === 'following' && !q ? 'Open an artist and press Follow. You get a reminder before each of their shows.' : 'Check the spelling, or look in the archive.'),
        h('button', { type: 'button', class: 'btn primary', onclick: () => (scope === 'following' ? refine({ scope: 'soon', q: '', sound: '' }) : go('archive', { q: p.q })) }, scope === 'following' ? 'See who plays soon' : 'Search the archive')),
    ];
  }

  // Everything seen since the extension was installed, sorted by person.
  function archiveView(p) {
    const sort = p.sort || 'active', q = foldDiacritics(p.q || ''), today = isoDay(new Date());
    const people = archive.filter(r => !looksLikeNonArtist(r.name) && !isSeriesTitle(r.name))
      .map(r => ({ key: artistKey(r.name), name: r.name, sounds: [...new Set((r.instruments || []).map(i => expandSingleInstrument(i.name)))], venues: [...(r.venues || [])].sort((a, b) => (b.count || 1) - (a.count || 1)),
        partners: [...(scene.partners.get(artistKey(r.name)) || [])].sort((a, b) => b[1] - a[1]), events: r.events || [], last: (r.events || []).map(e => e.date).filter(d => d && d <= today).sort().pop() || '' }));
    if (!people.length) {
      return [head('Archive', ''), h('div', { class: 'empty' }, h('h2', null, 'Nothing kept yet'), h('p', null, 'Every artist and show in the calendar is saved here, on this computer, so you can look back at who played where, and with whom.'))];
    }
    const past = new Set(), all = new Set(), rooms = new Map(), instruments = new Map();
    let since = today;
    for (const r of people) {
      for (const e of r.events) {
        const id = `${e.date}|${e.venue}|${e.time}`;
        if (!all.has(id) && e.venue) rooms.set(e.venue, (rooms.get(e.venue) || 0) + 1);
        all.add(id);
        if (e.date && e.date < today) { past.add(id); if (e.date < since) since = e.date; }
      }
      r.sounds.forEach(s => instruments.set(s, (instruments.get(s) || 0) + 1));
    }
    const list = people.filter(r => (!q || [r.name, ...r.sounds, ...r.venues.map(v => v.name)].some(t => foldDiacritics(t).includes(q)))
      && (!p.sound || r.sounds.some(s => Insights.matchesSound(s, p.sound))) && (!p.venue || r.venues.some(v => v.name === p.venue)))
      .sort((a, b) => (sort === 'active' ? b.events.length - a.events.length : sort === 'recent' ? (a.last < b.last ? 1 : a.last > b.last ? -1 : 0) : sort === 'venues' ? b.venues.length - a.venues.length : 0) || a.name.localeCompare(b.name));
    const cap = Number(p.show) || 60;
    const top = (map, n) => [...map].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, n);
    const bars = (title, rows, key) => h('div', null, h('h3', null, title), h('ul', { class: 'bars' }, rows.map(([name, n]) => h('li', null,
      h('button', { type: 'button', 'aria-pressed': String(p[key] === name), 'data-focus': `bar-${key}-${name}`, onclick: () => refine({ [key]: p[key] === name ? '' : name, show: '' }) },
        h('span', null, name), h('i', { style: `width:${n / rows[0][1] * 100}%` }), h('b', null, n))))));
    const figure = (n, text) => h('p', null, h('b', null, n.toLocaleString('en-GB')), text);
    return [
      h('section', { class: 'kept slab' },
        h('div', null, h('h1', null, 'Archive'),
          h('p', { class: 'muted' }, past.size ? `Kept on this computer. The earliest show is from ${shortDay(new Date(`${since}T12:00`))}.` : 'Kept on this computer. Shows stay here once they are over.'),
          h('div', { class: 'figures' }, figure(people.length, 'artists'), figure(all.size, 'shows'), figure(rooms.size, 'venues'), past.size > 0 && figure(past.size, 'already played'))),
        bars('Most common sounds', top(instruments, 5), 'sound'), bars('Busiest venues', top(rooms, 5), 'venue')),
      h('div', { class: 'bar' },
        h('input', { type: 'search', placeholder: 'Name, sound or venue', 'aria-label': 'Search the archive', value: p.q || '', 'data-focus': 'archive-q', oninput: e => refine({ q: e.target.value, show: '' }) }),
        select('Sound', 'All sounds', [...new Set([p.sound, ...top(instruments, 60).map(([s]) => s)].filter(Boolean))].sort(), p.sound, v => refine({ sound: v, show: '' })),
        select('Venue', 'All venues', [...rooms.keys()].sort((a, b) => a.localeCompare(b)), p.venue, v => refine({ venue: v, show: '' })),
        seg('Sort', [['active', 'Most shows'], ['recent', 'Last played'], ['venues', 'Most venues'], ['name', 'A to Z']], sort, id => refine({ sort: id })),
        (p.q || p.sound || p.venue) && h('button', { type: 'button', class: 'link', onclick: () => refine({ q: '', sound: '', venue: '', show: '' }) }, 'Clear filters')),
      h('p', { class: 'muted small', style: 'margin-bottom:12px' }, plural(list.length, 'artist')),
      h('ul', { class: 'cards' }, list.slice(0, cap).map(r => h('li', null,
        h('button', { type: 'button', class: followed.has(r.key) ? 'on' : null, 'data-focus': `row-${r.key}`, onclick: e => showArtist(r.key, e.currentTarget) },
          h('span', { class: 'n' }, h('b', null, r.events.length), r.events.length === 1 ? 'show' : 'shows'),
          h('span', { class: 't' }, h('strong', null, r.name), r.sounds.length > 0 && h('span', null, r.sounds.slice(0, 3).join(', ')),
            h('span', null, r.venues.slice(0, 2).map(v => v.name + (v.count > 1 ? ` (${v.count})` : '')).join(', ')),
            r.partners.length > 0 && h('span', null, `With ${r.partners.slice(0, 2).map(([k]) => nameOf(k)).join(', ')}${r.partners.length > 2 ? ` and ${r.partners.length - 2} more` : ''}`)))))),
      list.length > cap && h('p', { style: 'margin-top:18px' }, h('button', { type: 'button', class: 'btn', onclick: () => refine({ show: String(cap + 120) }) }, `Show more (${list.length - cap} left)`)),
      !list.length && h('div', { class: 'empty' }, h('h2', null, 'Nothing matches'), h('p', null, 'Try a shorter word or fewer filters.')),
    ];
  }

  function mapView(p) {
    const around = p.around === '1' && followed.size > 0, asList = p.list === '1';
    const venues = new Map();
    scene.people.forEach(x => x.venues.forEach((n, v) => venues.set(v, (venues.get(v) || 0) + 1)));
    const connected = [...scene.people.values()].filter(x => scene.partners.get(x.key).size);
    const stage = h('div', { class: 'stage slab' });
    const out = [
      head('Scene map', 'A line joins two people who shared a set. Thicker lines mean they did so more often. The map grows as your archive fills.',
        h('button', { type: 'button', class: 'btn', 'aria-pressed': String(asList), 'data-focus': 'map-list', onclick: () => refine({ list: asList ? '' : '1' }) }, 'Show as list')),
      h('div', { class: 'bar' },
        seg('Who', [['', 'Everyone'], ['1', 'Around artists you follow']], around ? '1' : '', id => {
          if (id && !followed.size) { toast('Follow an artist first, then the map can start from them.'); return; }
          refine({ around: id });
        }),
        select('Venue', 'All venues', [...venues].sort((a, b) => b[1] - a[1]).map(([v]) => v), p.venue, v => {
          if (asList) { refine({ venue: v }); return; }
          const r = route(); history.replaceState(null, '', link('map', { ...r.p, venue: v })); map?.setVenue(v);
        })),
    ];
    if (asList) {
      let list = connected.filter(x => !p.venue || x.venues.has(p.venue));
      if (around) list = list.filter(x => followed.has(x.key) || [...scene.partners.get(x.key).keys()].some(k => followed.has(k)));
      list.sort((a, b) => scene.partners.get(b.key).size - scene.partners.get(a.key).size || a.name.localeCompare(b.name));
      out.push(h('table', null, h('thead', null, h('tr', null, h('th', null, 'Artist'), h('th', { class: 'num' }, 'Partners'), h('th', null, 'Plays most with'))),
        h('tbody', null, list.slice(0, 150).map(x => h('tr', null,
          h('td', null, h('button', { type: 'button', onclick: e => showArtist(x.key, e.currentTarget) }, x.name)),
          h('td', { class: 'num' }, scene.partners.get(x.key).size),
          h('td', null, [...scene.partners.get(x.key)].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, n]) => nameOf(k) + (n > 1 ? ` (${n})` : '')).join(', ')))))));
      if (list.length > 150) out.push(h('p', { class: 'muted small', style: 'margin-top:12px' }, `The 150 best connected of ${list.length}.`));
      return out;
    }
    out.push(stage, h('div', { class: 'key' },
      h('span', null, h('i', { style: 'background:#f4f0e7' }), 'Artist, larger with more shows'),
      h('span', null, h('i', { style: 'background:var(--lime)' }), 'You follow'),
      h('span', null, h('i', { style: 'background:var(--accent)' }), 'Selected'),
      h('span', { id: 'map-count' })));
    requestAnimationFrame(() => {
      if (!stage.isConnected) return;
      map = SceneMap.mount(stage, scene, { followed, around, venue: p.venue || '', selected: openArtist, onSelect: key => { map.focus(key); showArtist(key, null); } });
      const button = (label, text, fn) => h('button', { type: 'button', class: 'btn', 'aria-label': label, title: label, onclick: fn }, text);
      stage.append(h('div', { class: 'zoom' }, button('Zoom in', '+', () => map.zoom(1.4)), button('Zoom out', '−', () => map.zoom(1 / 1.4)), button('Fit everything', '⤢', () => map.reset())));
      $('map-count').textContent = map.shown < map.total ? `Showing the ${map.shown} best connected of ${map.total} artists` : `${plural(map.shown, 'artist')}`;
    });
    return out;
  }

  function calendarView(p) {
    const mine = p.who ? p.who === 'mine' : followed.size > 0;
    const isMine = s => s.artists.some(a => followed.has(a.key));
    const now = new Date();
    const [y, m] = (p.month || isoDay(now).slice(0, 7)).split('-').map(Number);
    const first = new Date(y, m - 1, 1);
    const list = shows.filter(s => !mine || isMine(s));
    const byDay = new Map();
    list.forEach(s => { if (!byDay.has(s.day)) byDay.set(s.day, []); byDay.get(s.day).push(s); });
    const step = n => { const d = new Date(y, m - 1 + n, 1); refine({ month: isoDay(d).slice(0, 7), day: '' }); };
    const cells = [];
    const lead = (first.getDay() + 6) % 7, days = new Date(y, m, 0).getDate();
    for (let i = 0; i < Math.ceil((lead + days) / 7) * 7; i++) {
      const d = new Date(y, m - 1, 1 - lead + i), iso = isoDay(d), evs = byDay.get(iso) || [];
      const cls = `cell${d.getMonth() !== m - 1 ? ' off' : ''}${iso === isoDay(now) ? ' today' : ''}`;
      const inner = [h('span', { class: 'd' }, d.getDate()),
        evs.slice(0, 3).map(s => {
          const star = s.artists.find(a => followed.has(a.key));
          return h('span', { class: `e${star ? ' on' : ''}` }, `${clock(s)} ${star ? star.name : (s.artists.find(a => a.isAct) || s.artists[0])?.name || s.venueName}`);
        }),
        evs.length > 3 && h('span', { class: 'e muted' }, `${evs.length - 3} more`),
        evs.length > 0 && h('span', { class: 'count' }, evs.length)];
      cells.push(evs.length && d.getMonth() === m - 1
        ? h('button', { type: 'button', class: cls, 'aria-pressed': String(p.day === iso), 'data-focus': `day-${iso}`, 'aria-label': `${shortDay(d)}, ${plural(evs.length, 'show')}`, onclick: () => refine({ day: p.day === iso ? '' : iso }) }, inner)
        : h('div', { class: cls }, inner));
    }
    const inMonth = list.filter(s => s.day.startsWith(isoDay(first).slice(0, 7)));
    const picked = p.day ? byDay.get(p.day) || [] : [];
    const mineAhead = shows.filter(s => isMine(s) && s.start > now);
    return [
      head(first.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' }),
        mine ? `${plural(inMonth.length, 'show')} with artists you follow.` : `${plural(inMonth.length, 'show')} this month. Highlighted: artists you follow.`,
        h('div', { class: 'bar', style: 'margin:0' },
          seg('Whose shows', [['mine', 'Artists you follow'], ['all', 'All shows']], mine ? 'mine' : 'all', id => refine({ who: id, day: '' })),
          h('div', { class: 'seg' },
            h('button', { type: 'button', 'aria-label': 'Previous month', 'data-focus': 'cal-prev', onclick: () => step(-1) }, '←'),
            h('button', { type: 'button', onclick: () => refine({ month: '', day: '' }) }, 'Today'),
            h('button', { type: 'button', 'aria-label': 'Next month', 'data-focus': 'cal-next', onclick: () => step(1) }, '→')))),
      h('div', { class: 'month' }, ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(d => h('div', { class: 'dow' }, d)), cells),
      picked.length > 0 && h('section', { class: 'day' }, dayHead(picked[0].start, picked.length), picked.map(s => showCard(s))),
      feedCard(mineAhead),
    ];
  }
  function feedCard(mine) {
    if (!followed.size) {
      return h('div', { class: 'take' }, h('div', null, h('h2', null, 'Take it with you'), h('p', { class: 'muted' }, 'Follow artists, and their shows can go into the calendar on your phone or computer.')),
        h('a', { class: 'btn', href: link('artists') }, 'Find artists'));
    }
    const feed = FEED_URL && `${FEED_URL}?a=${watched.map(encodeURIComponent).join('%7C')}`;
    return h('div', { class: 'take' },
      h('div', null, h('h2', null, 'Take it with you'),
        h('p', { class: 'muted' }, feed ? 'Subscribe once, and new shows by the artists you follow appear in your calendar on their own. Subscribe again after you follow somebody new.'
          : mine.length ? `Download the ${plural(mine.length, 'show')} ahead by artists you follow as one calendar file.` : 'No shows by the artists you follow are listed at the moment.')),
      h('div', { class: 'acts', style: 'margin:0' },
        feed && [h('a', { class: 'btn primary', href: feed.replace(/^https?:/, 'webcal:') }, 'Subscribe'),
          h('button', { type: 'button', class: 'btn', onclick: () => navigator.clipboard.writeText(feed).then(() => toast('Address copied. Paste it into your calendar app.')) }, 'Copy address')],
        mine.length > 0 && h('button', { type: 'button', class: `btn${feed ? '' : ' primary'}`, onclick: () => downloadICS(mine, 'echtzeitmusik-following.ics') }, `Download ${plural(mine.length, 'show')}`)));
  }

  const VIEWS = { foryou: forYou, shows: showsView, artists: artistsView, map: mapView, calendar: calendarView, archive: archiveView };

  // ── Artist panel ─────────────────────────────────────────────────────────
  let allPartners = false;
  const openPast = new Set();
  function showArtist(key, opener) {
    if (key !== openArtist) { allPartners = false; openPast.clear(); }
    openArtist = key;
    panelOpener = opener?.dataset?.focus || null;
    drawPanel();
    markCurrent();
    map?.focus(key);
    panel.scrollTop = 0;
    panel.querySelector('h2').focus({ preventScroll: true });
  }
  function closePanel() {
    openArtist = '';
    drawPanel();
    markCurrent();
    map?.focus('');
    if (panelOpener) document.querySelector(`[data-focus="${CSS.escape(panelOpener)}"]`)?.focus();
  }
  function markCurrent() {
    view.querySelectorAll('.rows li').forEach(li => li.classList.toggle('current', li.querySelector('.open').dataset.focus === `row-${openArtist}`));
  }
  // Every show kept for one artist, newest first, under its month. Opening a
  // line shows what the listing said at the time.
  function pastShows(past) {
    const months = new Map();
    for (const e of past) {
      const m = e.date ? new Date(`${e.date}T12:00`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' }) : 'Date unknown';
      if (!months.has(m)) months.set(m, []);
      months.get(m).push(e);
    }
    return [...months].map(([month, list]) => [
      h('h4', null, month, h('span', { class: 'muted' }, plural(list.length, 'show'))),
      h('ul', { class: 'past' }, list.map(e => {
        const id = `${e.date}|${e.venue}|${e.time}`, d = e.date && new Date(`${e.date}T12:00`);
        const text = (e.description || '').split('\n').map(l => l.trim()).join('\n').replace(/\n{3,}/g, '\n\n').trim();
        const line = [h('span', null, d ? d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric' }) : ''), h('b', null, e.venue || 'Venue unknown'), h('span', null, clock({ time: e.time || '' }))];
        if (!text && !e.address) return h('li', null, h('div', { class: 'line' }, line));
        return h('li', null, h('details', { open: openPast.has(id), ontoggle: ev => (ev.currentTarget.open ? openPast.add(id) : openPast.delete(id)) },
          h('summary', { class: 'line', 'data-focus': `past-${id}` }, line),
          h('div', { class: 'told' }, e.address && h('p', { class: 'muted' }, e.address), text && h('p', { class: 'text' }, text))));
      }))]);
  }
  function drawPanel() {
    panel.hidden = !openArtist;
    document.querySelector('.frame').classList.toggle('has-panel', !!openArtist);
    if (!openArtist) { panel.replaceChildren(); return; }
    const key = openArtist, name = nameOf(key);
    const hadFocus = panel.contains(document.activeElement), mark = document.activeElement?.dataset.focus;
    const rec = archive.find(r => artistKey(r.name) === key);
    const info = scene.people.get(key);
    const ahead = showsOf(key).filter(s => s.start > Date.now() - 2 * 36e5);
    const today = isoDay(new Date());
    const past = (rec?.events || []).filter(e => !e.date || e.date < today).sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.time || '').localeCompare(a.time || ''));
    const venues = [...(info?.venues || new Map((rec?.venues || []).map(v => [v.name, v.count || 1])))].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    const scroll = panel.scrollTop;
    const partners = [...(scene.partners.get(key) || [])].sort((a, b) => b[1] - a[1] || nameOf(a[0]).localeCompare(nameOf(b[0])));
    const sounds = info?.instruments || (rec?.instruments || []).map(i => i.name);
    const known = musicOf(key).links.length || music[key] || busy.has(key);
    panel.replaceChildren(...[
      h('header', null, h('div', null, h('h2', { tabindex: '-1' }, name), sounds.length > 0 && h('p', { class: 'muted' }, sounds.join(', '))),
        h('button', { type: 'button', class: 'close', 'aria-label': 'Close', onclick: closePanel }, '×')),
      h('div', { class: 'row' }, followButton(key),
        partners.length > 0 && h('button', { type: 'button', class: 'btn', onclick: () => { if (route().name !== 'map' || route().p.list) go('map'); else map?.focus(key); } }, 'Show on map')),
      h('section', null, h('h3', null, 'Listen'), h('div', { class: 'acts', style: 'margin-top:0' }, musicLine(key)),
        !known && h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn', onclick: () => lookUp([key]) }, 'Find their pages'), h('span', { class: 'muted small' }, 'Sends the name to MusicBrainz.'))),
      h('section', null, h('h3', null, 'Next shows'),
        ahead.length ? h('ul', { class: 'list' }, ahead.map(s => h('li', null, `${shortDay(s.start)}, ${clock(s)}`, h('br'),
          h('button', { type: 'button', class: 'link', onclick: () => { expanded.add(s.id); go('shows', { range: 'all', venue: s.venueName }); } }, s.venueName))))
          : h('p', { class: 'muted' }, 'None listed.')),
      partners.length > 0 && h('section', null, h('h3', null, 'Plays with'),
        h('div', { class: 'chips', style: 'margin:0' }, partners.slice(0, allPartners ? undefined : 16).map(([k, n]) =>
          h('button', { type: 'button', class: 'chip', 'aria-pressed': followed.has(k) ? 'true' : null, onclick: () => showArtist(k, null) }, nameOf(k) + (n > 1 ? ` (${n})` : '')))),
        partners.length > 16 && !allPartners && h('p', { style: 'margin-top:10px' }, h('button', { type: 'button', class: 'link', onclick: () => { allPartners = true; drawPanel(); } }, `Show all ${partners.length}`))),
      venues.length > 0 && h('section', null, h('h3', null, 'Venues'),
        h('ul', { class: 'counts' }, venues.map(([name, n]) => h('li', null, h('span', null, name), h('b', null, n))))),
      rec?.genres?.length > 0 && h('section', null, h('h3', null, 'Genres'), h('p', null, rec.genres.join(', '))),
      past.length > 0 && h('section', null, h('h3', null, `Earlier shows (${past.length})`), pastShows(past))].filter(Boolean));
    panel.scrollTop = scroll;
    panel.querySelectorAll(':scope > :empty').forEach(el => el.remove());
    if (hadFocus) ((mark && panel.querySelector(`[data-focus="${CSS.escape(mark)}"]`)) || panel.querySelector('h2')).focus({ preventScroll: true });
  }

  // ── Drawing ──────────────────────────────────────────────────────────────
  function render() {
    const { name, p } = route();
    const mark = view.contains(document.activeElement) && document.activeElement.dataset.focus, caret = document.activeElement?.selectionStart;
    document.querySelectorAll('.tabs a').forEach(a => (a.dataset.view === name ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')));
    map?.destroy(); map = null;
    if (!loaded && name !== 'archive') { view.replaceChildren(h('p', { class: 'loading' }, 'Loading the calendar…')); return; }
    view.replaceChildren(...VIEWS[name](p).flat(Infinity).filter(Boolean));
    // Redrawing must not throw keyboard users back to the top.
    if (mark) {
      const el = view.querySelector(`[data-focus="${CSS.escape(mark)}"]`);
      el?.focus({ preventScroll: true });
      if (el?.type === 'search' && caret != null) el.setSelectionRange(caret, caret);
    }
  }
  // Something changed (a follow, a lookup): same place, new content. The map keeps
  // its position unless the followed set changed.
  let drawnFollows = '';
  function refresh() {
    const follows = [...followed].sort().join('|');
    if (route().name !== 'map' || route().p.list || follows !== drawnFollows) render();
    drawnFollows = follows;
    drawPanel();
  }
  window.addEventListener('hashchange', () => { render(); window.scrollTo(0, 0); });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && openArtist && document.activeElement !== $('search')) closePanel();
    if (e.key === '/' && !/^(?:INPUT|SELECT|TEXTAREA)$/.test(document.activeElement.tagName)) { e.preventDefault(); $('search').focus(); }
  });

  // ── Search ───────────────────────────────────────────────────────────────
  const box = $('search'), results = $('search-results');
  let hits = [], cursor = 0;
  function drawHits() {
    results.hidden = !box.value.trim();
    box.setAttribute('aria-expanded', String(!results.hidden));
    results.replaceChildren(...(hits.length ? hits.map((x, i) => h('li', { role: 'option', id: `hit-${i}`, 'aria-selected': String(i === cursor), onmousedown: e => { e.preventDefault(); choose(i); } },
      h('span', null, x.label), h('span', { class: 'muted small' }, x.kind))) : [h('li', { class: 'muted' }, 'Nothing found')]));
    if (hits.length && !results.hidden) box.setAttribute('aria-activedescendant', `hit-${cursor}`); else box.removeAttribute('aria-activedescendant');
  }
  function choose(i) {
    const hit = hits[i];
    if (!hit) return;
    box.value = ''; drawHits(); hit.run();
  }
  box.addEventListener('input', () => {
    const q = foldDiacritics(box.value.trim());
    const rank = s => { const f = foldDiacritics(s); return f.startsWith(q) ? 0 : f.includes(` ${q}`) ? 1 : f.includes(q) ? 2 : 9; };
    const top = (list, n) => list.map(x => ({ ...x, r: rank(x.label) })).filter(x => x.r < 9).sort((a, b) => a.r - b.r || a.label.localeCompare(b.label)).slice(0, n);
    hits = !q ? [] : [
      ...top(artistRows('archive').map(r => ({ label: r.name, kind: 'artist', run: () => showArtist(r.key, null) })), 7),
      ...top([...new Set(shows.map(s => s.venueName))].map(v => ({ label: v, kind: 'venue', run: () => go('shows', { range: 'all', venue: v }) })), 3),
      ...top(commonSounds(200).map(s => ({ label: s, kind: 'sound', run: () => go('shows', { range: 'all', sound: s }) })), 3),
    ];
    cursor = 0; drawHits();
  });
  box.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); cursor = (cursor + (e.key === 'ArrowDown' ? 1 : -1) + hits.length) % (hits.length || 1); drawHits(); }
    else if (e.key === 'Enter') choose(cursor);
    else if (e.key === 'Escape') { box.value = ''; drawHits(); box.blur(); }
  });
  box.addEventListener('blur', () => { results.hidden = true; box.setAttribute('aria-expanded', 'false'); });

  // ── Data ─────────────────────────────────────────────────────────────────
  async function loadShows() {
    const res = await fetch(CALENDAR);
    if (!res.ok) throw new Error(`echtzeitmusik.de answered ${res.status}`);
    const list = parseEvents(fixMojibake(new TextDecoder('windows-1252').decode(await res.arrayBuffer())));
    if (!list.length) throw new Error('the calendar page has no listings');
    learnSeriesTitles(list.map(ev => ev.infoText));
    return list.map(Insights.enrich).filter(s => s.start).sort((a, b) => a.start - b.start);
  }
  async function readArchive() {
    try { archive = await CatalogueDB.getAll(); } catch (e) { archive = []; }
  }
  // The site only lists what is ahead; the archive is how the past is kept.
  async function keepInArchive() {
    for (const s of shows) {
      const name = new Map(s.artists.map(a => [a.key, normalizeArtistName(a.name)]));
      for (const a of s.artists) {
        const partners = new Set(s.sets.filter(set => set.includes(a.key)).flat().filter(k => k !== a.key));
        await CatalogueDB.upsertFromEvent({
          name: a.name, instruments: a.instruments, genres: a.genres, ...a.links,
          venue: { name: s.venueName, city: '' }, date: s.day, time: s.time, address: s.address,
          description: s.infoText, collaborators: [...partners].map(k => name.get(k)),
        });
      }
    }
    await CatalogueDB.maintain([...new Set(shows.map(s => s.venueName))]);
  }
  async function load() {
    notice.hidden = true;
    try {
      shows = await loadShows();
    } catch (e) {
      console.warn('[echtzeit]', e);
      notice.replaceChildren('The calendar could not be loaded. Your archive still works. ', h('button', { type: 'button', class: 'link', onclick: load }, 'Try again'));
      notice.hidden = false;
    }
    loaded = true;
    scene = Insights.buildScene(shows, archive);
    refresh();
    if (!shows.length) return;
    try {
      const before = JSON.stringify(archive.map(r => [r.name, r.collaborators?.length]));
      await keepInArchive();
      await readArchive();
      scene = Insights.buildScene(shows, archive);
      // Only the views that read the archive change; do not redraw a map in use.
      if (before !== JSON.stringify(archive.map(r => [r.name, r.collaborators?.length])) && ['artists', 'archive'].includes(route().name)) refresh(); else drawPanel();
    } catch (e) { console.warn('[echtzeit] archive', e); }
  }

  $('export-data').addEventListener('click', e => {
    e.preventDefault();
    saveFile(`echtzeitmusik-${isoDay(new Date())}.json`, 'application/json', JSON.stringify({
      exportedAt: new Date().toISOString(), following: watched, likedSounds: liked,
      shows: shows.map(s => ({ date: s.day, time: s.time, venue: s.venueName, address: s.address, artists: s.artists.map(a => ({ name: a.name, instruments: a.instruments, genres: a.genres })), text: s.infoText })),
      archive,
    }, null, 2));
  });

  chrome.storage.onChanged.addListener(changes => {
    if (changes.notifMode) remind = changes.notifMode.newValue !== 'off';
    if (changes.watchedArtists) {
      const list = changes.watchedArtists.newValue || [];
      if (list.join('|') !== watched.join('|')) { setWatched(list); refresh(); }
    }
  });

  (async () => {
    const s = await chrome.storage.local.get(['watchedArtists', 'likedSounds', 'artistMusic', 'notifMode']);
    setWatched(s.watchedArtists);
    liked = s.likedSounds || [];
    music = s.artistMusic || {};
    remind = s.notifMode !== 'off';
    await readArchive();
    render();
    await load();
  })();
});
