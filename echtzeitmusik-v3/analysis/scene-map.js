// Who plays with whom, drawn on a canvas. People are dots, a line means they
// shared a set, a thicker line means more often.
const SceneMap = (() => {
  const LIMIT = 500;   // beyond this the picture stops being readable

  // Which people to draw. `around` keeps followed artists and everyone within
  // two steps of them.
  function select(scene, { followed, around }) {
    let keys = [...scene.people.keys()].filter(k => scene.partners.get(k).size);
    if (around) {
      const near = new Set([...followed].filter(k => scene.partners.has(k)));
      for (let step = 0; step < 2; step++) {
        for (const k of [...near]) scene.partners.get(k).forEach((_, other) => near.add(other));
      }
      keys = keys.filter(k => near.has(k));
    }
    const total = keys.length;
    keys.sort((a, b) => followed.has(b) - followed.has(a) || scene.partners.get(b).size - scene.partners.get(a).size || (a < b ? -1 : 1));
    return { keys: keys.slice(0, LIMIT), total };
  }

  // Connected groups, largest first, so the big web settles in the middle.
  function groups(keys, scene) {
    const left = new Set(keys), out = [];
    for (const k of keys) {
      if (!left.has(k)) continue;
      const group = [], todo = [k];
      left.delete(k);
      while (todo.length) {
        const cur = todo.pop();
        group.push(cur);
        scene.partners.get(cur).forEach((_, o) => { if (left.delete(o)) todo.push(o); });
      }
      out.push(group);
    }
    return out.sort((a, b) => b.length - a.length);
  }

  function layout(keys, scene, links, aspect) {
    const nodes = [], index = new Map();
    let i = 0;
    for (const group of groups(keys, scene)) {
      const at = i + group.length / 2, r0 = 15 * Math.sqrt(at), t0 = at * 2.39996;
      const cx = group.length > keys.length / 3 ? 0 : r0 * Math.cos(t0), cy = group.length > keys.length / 3 ? 0 : r0 * Math.sin(t0);
      group.forEach((key, n) => {
        const r = 11 * Math.sqrt(n), t = n * 2.39996;
        const p = scene.people.get(key);
        const node = { key, name: p.name, x: cx + r * Math.cos(t), y: cy + r * Math.sin(t), vx: 0, vy: 0, r: 4 + 2.2 * Math.sqrt(Math.max(0, p.shows - 1)), degree: scene.partners.get(key).size };
        nodes.push(node); index.set(key, node); i++;
      });
    }
    const edges = links.filter(l => index.has(l.a) && index.has(l.b)).map(l => ({ a: index.get(l.a), b: index.get(l.b), count: l.count }));
    // Repulsion only reaches 90 px, so a grid keeps this linear in the number of people.
    const REACH = 90;
    for (let step = 0, cool = 1; step < 260; step++, cool *= 0.985) {
      const grid = new Map();
      for (const n of nodes) {
        const g = `${Math.floor(n.x / REACH)},${Math.floor(n.y / REACH)}`;
        if (!grid.has(g)) grid.set(g, []);
        grid.get(g).push(n);
      }
      for (const n of nodes) {
        const gx = Math.floor(n.x / REACH), gy = Math.floor(n.y / REACH);
        for (let x = gx - 1; x <= gx + 1; x++) for (let y = gy - 1; y <= gy + 1; y++) {
          for (const m of grid.get(`${x},${y}`) || []) {
            if (m === n) continue;
            const dx = n.x - m.x || 0.1, dy = n.y - m.y || 0.1, d = Math.hypot(dx, dy);
            if (d > REACH) continue;
            const f = 26 * (1 - d / REACH) / d;
            n.vx += dx * f * 0.12; n.vy += dy * f * 0.12;
          }
        }
        n.vx -= n.x * 0.0035 / (aspect * aspect); n.vy -= n.y * 0.0035;
      }
      for (const { a, b, count } of edges) {
        const dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy) || 1;
        // Big sets have many lines; share the pull so they do not collapse.
        const f = (d - 46) / d * 0.22 * Math.min(2, count) / Math.sqrt(Math.min(a.degree, b.degree));
        a.vx += dx * f; a.vy += dy * f; b.vx -= dx * f; b.vy -= dy * f;
      }
      for (const n of nodes) {
        const v = Math.hypot(n.vx, n.vy), max = 14 * cool;
        if (v > max) { n.vx *= max / v; n.vy *= max / v; }
        n.x += n.vx * cool; n.y += n.vy * cool; n.vx *= 0.6; n.vy *= 0.6;
      }
    }
    return { nodes, edges, index };
  }

  function mount(stage, scene, { followed, around = false, venue = '', selected = '', onSelect }) {
    const chosen = select(scene, { followed, around });
    const { nodes, edges, index } = layout(chosen.keys, scene, scene.links, Math.min(2, Math.max(0.6, stage.clientWidth / stage.clientHeight || 1)));
    const canvas = document.createElement('canvas');
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', `Map of ${nodes.length} people and who they share a set with. Use "Show as list" for the same data as a table.`);
    const tip = document.createElement('div');
    tip.className = 'tip'; tip.hidden = true;
    stage.append(canvas, tip);
    const ctx = canvas.getContext('2d');
    const state = { venue, selected, hover: null, k: 1, x: 0, y: 0 };
    let W = 0, H = 0, frame = 0;

    const css = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    function fit() {
      if (!nodes.length) return;
      const xs = nodes.map(n => n.x), ys = nodes.map(n => n.y);
      const x0 = Math.min(...xs) - 40, x1 = Math.max(...xs) + 40, y0 = Math.min(...ys) - 30, y1 = Math.max(...ys) + 30;
      state.k = Math.min(2, W / (x1 - x0), H / (y1 - y0));
      state.x = W / 2 - state.k * (x0 + x1) / 2; state.y = H / 2 - state.k * (y0 + y1) / 2;
    }
    const plays = n => !state.venue || scene.people.get(n.key).venues.has(state.venue);

    function draw() {
      frame = 0;
      const dpr = window.devicePixelRatio || 1;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);
      const { k } = state, sx = n => n.x * k + state.x, sy = n => n.y * k + state.y;
      const ink = css('--ink'), card = css('--card'), lime = css('--lime'), accent = css('--accent'), edge = css('--edge');
      const focus = state.hover || index.get(state.selected) || null;
      const near = focus ? scene.partners.get(focus.key) : null;
      const lit = n => (focus ? n === focus || near.has(n.key) : plays(n));
      for (const e of edges) {
        const on = focus ? e.a === focus || e.b === focus : plays(e.a) && plays(e.b);
        ctx.globalAlpha = on ? (focus ? 0.95 : 0.5) : 0.1;
        ctx.strokeStyle = focus && on ? accent : edge;
        ctx.lineWidth = Math.min(4, 0.8 + (e.count - 1) * 0.9);
        ctx.beginPath(); ctx.moveTo(sx(e.a), sy(e.a)); ctx.lineTo(sx(e.b), sy(e.b)); ctx.stroke();
      }
      const radius = n => Math.max(2.5, n.r * Math.min(1.5, Math.max(0.65, k)));
      for (const n of nodes) {
        ctx.globalAlpha = lit(n) ? 1 : 0.18;
        ctx.beginPath(); ctx.arc(sx(n), sy(n), radius(n) + 2, 0, 7); ctx.fillStyle = card; ctx.fill();
        ctx.beginPath(); ctx.arc(sx(n), sy(n), radius(n), 0, 7);
        ctx.fillStyle = n === focus ? accent : followed.has(n.key) ? lime : ink; ctx.fill();
        if (followed.has(n.key)) { ctx.strokeStyle = ink; ctx.lineWidth = 1.5; ctx.stroke(); }
      }
      // Names: the focused person and partners first, then followed, then the best connected, as long as they fit.
      const order = nodes.filter(lit).sort((a, b) => (b === focus) - (a === focus) || followed.has(b.key) - followed.has(a.key) || b.degree - a.degree);
      const taken = [];
      ctx.globalAlpha = 1; ctx.textBaseline = 'middle'; ctx.lineJoin = 'round';
      for (const n of order) {
        const x = sx(n), y = sy(n);
        if (x < -20 || y < -10 || x > W + 20 || y > H + 10) continue;
        const strong = n === focus || followed.has(n.key);
        ctx.font = `${strong ? 700 : 400} 13px system-ui, sans-serif`;
        const w = ctx.measureText(n.name).width, right = x + radius(n) + 5;
        const left = right + w > W - 4 ? x - radius(n) - 5 - w : right;
        const box = [left - 3, y - 9, left + w + 3, y + 9];
        if (taken.some(t => box[0] < t[2] && box[2] > t[0] && box[1] < t[3] && box[3] > t[1])) continue;
        taken.push(box);
        ctx.strokeStyle = card; ctx.lineWidth = 4; ctx.strokeText(n.name, left, y);
        ctx.fillStyle = ink; ctx.fillText(n.name, left, y);
      }
    }
    const redraw = () => { if (!frame) frame = requestAnimationFrame(draw); };

    function at(ev) {
      const box = canvas.getBoundingClientRect(), x = ev.clientX - box.left, y = ev.clientY - box.top;
      let best = null, dist = 14;
      for (const n of nodes) {
        const d = Math.hypot(n.x * state.k + state.x - x, n.y * state.k + state.y - y) - n.r * state.k * 0.5;
        if (d < dist) { dist = d; best = n; }
      }
      return { node: best, x, y };
    }
    function zoom(factor, x = W / 2, y = H / 2) {
      const k = Math.min(5, Math.max(0.2, state.k * factor));
      state.x = x - (x - state.x) * k / state.k; state.y = y - (y - state.y) * k / state.k; state.k = k;
      redraw();
    }
    let drag = null;
    canvas.addEventListener('pointerdown', e => { drag = { x: e.clientX, y: e.clientY, ox: state.x, oy: state.y, moved: false }; canvas.setPointerCapture(e.pointerId); });
    canvas.addEventListener('pointermove', e => {
      if (drag) {
        const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
        if (Math.hypot(dx, dy) > 4) drag.moved = true;
        if (drag.moved) { state.x = drag.ox + dx; state.y = drag.oy + dy; tip.hidden = true; redraw(); }
        return;
      }
      const hit = at(e);
      canvas.classList.toggle('hit', !!hit.node);
      if (hit.node !== state.hover) { state.hover = hit.node; redraw(); }
      tip.hidden = !hit.node;
      if (hit.node) {
        const p = scene.people.get(hit.node.key);
        tip.textContent = `${p.name}: ${p.instruments.slice(0, 3).join(', ') || 'instrument not listed'}. ${hit.node.degree} ${hit.node.degree === 1 ? 'partner' : 'partners'}, ${p.shows} ${p.shows === 1 ? 'show' : 'shows'}`;
        tip.style.left = `${Math.min(hit.x + 14, W - tip.offsetWidth - 8)}px`;
        tip.style.top = `${Math.min(hit.y + 16, H - tip.offsetHeight - 8)}px`;
      }
    });
    canvas.addEventListener('pointerup', e => {
      if (drag && !drag.moved) {
        const { node } = at(e);
        if (node) onSelect(node.key); else { state.selected = ''; redraw(); }
      }
      drag = null;
    });
    canvas.addEventListener('pointercancel', () => { drag = null; });
    canvas.addEventListener('pointerleave', () => { state.hover = null; tip.hidden = true; redraw(); });
    canvas.addEventListener('wheel', e => {
      e.preventDefault();
      const box = canvas.getBoundingClientRect();
      zoom(Math.exp(-e.deltaY * 0.0015), e.clientX - box.left, e.clientY - box.top);
    }, { passive: false });

    let first = true;
    const observer = new ResizeObserver(() => {
      const w = stage.clientWidth, h = stage.clientHeight, dpr = window.devicePixelRatio || 1;
      if (!w || !h || (w === W && h === H)) return;
      const dx = (w - W) / 2, dy = (h - H) / 2;
      W = w; H = h; canvas.width = w * dpr; canvas.height = h * dpr;
      if (first) { fit(); first = false; } else { state.x += dx; state.y += dy; }
      draw();
    });
    observer.observe(stage);
    return {
      shown: nodes.length, total: chosen.total, zoom, position: key => { const n = index.get(key); return n && [n.x * state.k + state.x, n.y * state.k + state.y]; },
      reset() { fit(); redraw(); },
      setVenue(v) { state.venue = v; redraw(); },
      focus(key) { state.selected = key; redraw(); },
      destroy() { observer.disconnect(); cancelAnimationFrame(frame); canvas.remove(); tip.remove(); },
    };
  }
  return { mount };
})();
