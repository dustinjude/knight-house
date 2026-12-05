const $ = (id) => document.getElementById(id);
const el = {
  conn: $('conn'), preset: $('preset'), meterFill: $('meterFill'), bufferText: $('bufferText'), session: $('session'),
  viewport: $('viewport'), frame: $('frame'), marker: $('marker'), banner: $('banner'),
  liveBar: $('liveBar'), pauseBtn: $('pauseBtn'), telemetry: $('telemetry'),
  reviewBar: $('reviewBar'), backBtn: $('backBtn'), scrub: $('scrub'), scrubText: $('scrubText'),
  draft: $('draft'), draftFacts: $('draftFacts'), comment: $('comment'), dropBtn: $('dropBtn'), clearBtn: $('clearBtn'),
  detail: $('detail'), detailId: $('detailId'), copyBtn: $('copyBtn'), detailComment: $('detailComment'),
  detailFacts: $('detailFacts'), minimap: $('minimap'), replayFacts: $('replayFacts'), gotoBtn: $('gotoBtn'), fixedBtn: $('fixedBtn'),
  pins: $('pins'), noPins: $('noPins'), toast: $('toast'),
};

const app = {
  state: { gameConnected: false, paused: false },
  liveFrame: null,   // data URL of the newest live frame
  pick: null,        // last pick result while paused
  pins: [],
  review: null,      // { pin, frames, samples } when looking at a saved pin
};

const f1 = (n) => Number(n).toFixed(1);
const vec = (a) => (a ? a.map(f1).join(', ') : 'n/a');

let toastTimer;
function toast(text, isError = false) {
  el.toast.textContent = text;
  el.toast.className = `toast${isError ? ' error' : ''}`;
  el.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.toast.hidden = true; }, isError ? 5000 : 2200);
}

async function api(method, url, body) {
  const res = await fetch(url, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const json = await res.json();
  if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
  return json;
}

function facts(dl, rows) {
  dl.replaceChildren();
  for (const [k, v] of rows) {
    const dt = document.createElement('dt'); dt.textContent = k;
    const dd = document.createElement('dd'); dd.textContent = v;
    dl.append(dt, dd);
  }
}

// ---- viewport -------------------------------------------------------------------------
// The image is letterboxed inside the viewport (object-fit: contain); map between the
// displayed picture rectangle and normalised (u, v).
function pictureRect() {
  const box = el.frame.getBoundingClientRect();
  const nw = el.frame.naturalWidth || 16;
  const nh = el.frame.naturalHeight || 9;
  const scale = Math.min(box.width / nw, box.height / nh);
  const w = nw * scale;
  const h = nh * scale;
  return { left: box.left + (box.width - w) / 2, top: box.top + (box.height - h) / 2, w, h };
}

function placeMarker(uv) {
  if (!uv) { el.marker.hidden = true; return; }
  const r = pictureRect();
  const host = el.viewport.getBoundingClientRect();
  el.marker.style.left = `${r.left - host.left + uv.u * r.w}px`;
  el.marker.style.top = `${r.top - host.top + uv.v * r.h}px`;
  el.marker.hidden = false;
}

function showFrame(src) {
  el.frame.src = src;
  el.viewport.classList.add('has-frame');
}

function currentMarkerUv() {
  if (app.review) return app.review.atEnd ? app.review.pin.screen : null;
  return app.pick ? { u: app.pick.u, v: app.pick.v } : null;
}

function render() {
  const s = app.state;
  const reviewing = !!app.review;
  el.conn.textContent = !s.gameConnected ? 'Waiting for game' : s.paused ? 'Game paused' : 'Game live';
  el.conn.className = `pill ${!s.gameConnected ? 'off' : s.paused ? 'paused' : 'on'}`;
  el.session.textContent = s.sessionId ?? 'n/a';
  el.preset.textContent = (reviewing ? app.review.pin.lightingPreset : s.lightingPreset) ?? 'n/a';
  const b = s.buffer ?? { seconds: 0, windowSeconds: 30 };
  el.meterFill.style.width = `${Math.min(100, (b.seconds / b.windowSeconds) * 100)}%`;
  el.bufferText.textContent = `${f1(b.seconds)} / ${b.windowSeconds} s`;

  el.liveBar.hidden = reviewing;
  el.reviewBar.hidden = !reviewing;
  el.pauseBtn.disabled = !s.gameConnected;
  el.pauseBtn.firstChild.textContent = s.paused ? 'Resume ' : 'Pause ';
  const pickable = !reviewing && s.gameConnected && s.paused;
  el.viewport.classList.toggle('pickable', pickable);
  el.banner.hidden = !(pickable && !app.pick);
  el.banner.textContent = 'Paused. Click any surface to place a pin.';
  el.draft.hidden = reviewing || !app.pick;
  el.detail.hidden = !reviewing;
  placeMarker(currentMarkerUv());

  el.noPins.hidden = app.pins.length > 0;
  el.pins.replaceChildren(...app.pins.map((p) => {
    const li = document.createElement('li');
    li.tabIndex = 0;
    li.className = app.review?.pin.id === p.id ? 'active' : '';
    const top = document.createElement('div'); top.className = 'top';
    const id = document.createElement('span'); id.className = 'id'; id.textContent = p.id;
    const st = document.createElement('span'); st.className = `status ${p.status}`; st.textContent = p.status;
    top.append(id, st);
    const text = document.createElement('div'); text.className = 'text';
    text.textContent = p.comment || `${p.world.actor ?? 'surface'} at ${vec(p.world.location)}`;
    li.append(top, text);
    const open = () => openPin(p.id);
    li.addEventListener('click', open);
    li.addEventListener('keydown', (e) => { if (e.key === 'Enter') open(); });
    return li;
  }));
}

// ---- live: pause, pick, drop ----------------------------------------------------------
let ws;
function connect() {
  ws = new WebSocket(`ws://${location.host}/ui`);
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.type === 'state') {
      const wasPaused = app.state.paused;
      app.state = msg;
      if (wasPaused && !msg.paused) clearPick();
      render();
    } else if (msg.type === 'frame') {
      app.liveFrame = `data:${msg.mime};base64,${msg.data}`;
      if (!app.review) showFrame(app.liveFrame);
    } else if (msg.type === 'telemetry') {
      app.state.buffer = msg.buffer;
      app.state.lightingPreset = msg.sample.lightingPreset;
      if (!app.review) {
        el.telemetry.textContent = `t ${f1(msg.sample.t)}s   cam (${vec(msg.sample.camera?.loc)})   player (${vec(msg.sample.player?.loc)})`;
        el.preset.textContent = msg.sample.lightingPreset ?? 'n/a';
      }
      el.meterFill.style.width = `${Math.min(100, (msg.buffer.seconds / msg.buffer.windowSeconds) * 100)}%`;
      el.bufferText.textContent = `${f1(msg.buffer.seconds)} / ${msg.buffer.windowSeconds} s`;
    } else if (msg.type === 'pickResult') {
      if (!msg.hit) { clearPick(); toast('Nothing under the cursor there (sky or too far).', true); return; }
      app.pick = msg;
      facts(el.draftFacts, [
        ['World', `X ${f1(msg.location[0])}  Y ${f1(msg.location[1])}  Z ${f1(msg.location[2])}`],
        ['Actor', msg.actor ?? 'n/a'],
        ['Material', msg.material ?? 'n/a'],
        ['Distance', `${f1(msg.distance / 100)} m`],
      ]);
      render();
      el.comment.focus();
    } else if (msg.type === 'pinCreated' || msg.type === 'pinUpdated') {
      loadPins();
    } else if (msg.type === 'error') {
      toast(msg.message, true);
    }
  };
  ws.onclose = () => { app.state = { ...app.state, gameConnected: false, paused: false }; render(); setTimeout(connect, 1000); };
}

function clearPick() { app.pick = null; el.comment.value = ''; render(); }

function togglePause() {
  if (!app.state.gameConnected || app.review) return;
  ws.send(JSON.stringify({ type: 'setPaused', paused: !app.state.paused }));
}

el.pauseBtn.addEventListener('click', togglePause);
document.addEventListener('keydown', (e) => {
  if (e.code !== 'Space' || ['TEXTAREA', 'INPUT', 'BUTTON'].includes(document.activeElement?.tagName)) return;
  e.preventDefault();
  togglePause();
});

el.frame.addEventListener('click', (e) => {
  if (app.review) return;
  if (!app.state.gameConnected) return;
  if (!app.state.paused) { toast('Pause first (Space), then click a surface.'); return; }
  const r = pictureRect();
  const u = (e.clientX - r.left) / r.w;
  const v = (e.clientY - r.top) / r.h;
  if (u < 0 || u > 1 || v < 0 || v > 1) return;
  ws.send(JSON.stringify({ type: 'pick', u, v }));
});

el.clearBtn.addEventListener('click', clearPick);
el.dropBtn.addEventListener('click', async () => {
  if (!app.pick) return;
  el.dropBtn.disabled = true;
  try {
    const pin = await api('POST', '/api/pins', { requestId: app.pick.requestId, comment: el.comment.value.trim() });
    clearPick();
    await loadPins();
    await copy(pin.id, `${pin.id} dropped and copied`);
  } catch (err) { toast(err.message, true); } finally { el.dropBtn.disabled = false; }
});

async function copy(text, message) {
  try { await navigator.clipboard.writeText(text); toast(message ?? `${text} copied`); } catch { toast(text); }
}

// ---- review: a saved pin and its 30 s replay ------------------------------------------
async function loadPins() {
  app.pins = await api('GET', '/api/pins');
  if (app.review) {
    const fresh = app.pins.find((p) => p.id === app.review.pin.id);
    if (fresh) { app.review.pin = fresh; fillDetail(); }
  }
  render();
}

async function openPin(id) {
  try {
    const [pin, frames, replayText] = await Promise.all([
      api('GET', `/api/pins/${id}`),
      api('GET', `/api/pins/${id}/frames`),
      fetch(`/api/pins/${id}/replay`).then((r) => r.text()),
    ]);
    const samples = replayText.split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((l) => l.type !== 'header');
    app.review = { pin, frames, samples, atEnd: true };
    el.scrub.max = String(frames.length); // last stop = the frozen pin frame itself
    el.scrub.value = el.scrub.max;
    fillDetail();
    seek(frames.length);
    render();
  } catch (err) { toast(err.message, true); }
}

function fillDetail() {
  const { pin } = app.review;
  el.detailId.textContent = pin.id;
  el.detailComment.textContent = pin.comment;
  el.fixedBtn.textContent = pin.status === 'fixed' ? 'Reopen' : 'Mark fixed';
  facts(el.detailFacts, [
    ['World', `X ${f1(pin.world.location[0])}  Y ${f1(pin.world.location[1])}  Z ${f1(pin.world.location[2])}`],
    ['Actor', pin.world.actor ?? 'n/a'],
    ['Material', pin.world.material ?? 'n/a'],
    ['Camera', `${vec(pin.camera?.loc)}  rot ${vec(pin.camera?.rot)}`],
    ['Lighting', pin.lightingPreset ?? 'n/a'],
    ['Status', pin.status],
    ['Deltas', pin.netDeltas.length ? pin.netDeltas.map((d) => `${d.kind} ${d.subject ?? ''}${d.target ? '→' + d.target : ''} ${d.delta > 0 ? '+' : ''}${d.delta}`).join('\n') : 'none in window'],
  ]);
}

function nearestSample(tRel) {
  const { samples } = app.review;
  if (!samples.length) return null;
  let lo = 0;
  let hi = samples.length - 1;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (samples[mid].tRel < tRel) lo = mid + 1; else hi = mid; }
  return samples[lo];
}

function seek(index) {
  const { pin, frames } = app.review;
  const atEnd = index >= frames.length;
  app.review.atEnd = atEnd;
  const tRel = atEnd ? 0 : frames[index].tRel;
  showFrame(atEnd ? `/api/pins/${pin.id}/frame` : `/api/pins/${pin.id}/frames/${frames[index].file}`);
  el.scrubText.textContent = atEnd ? 'pin frame' : `${f1(tRel)} s`;
  const s = nearestSample(tRel);
  const input = s?.input ?? {};
  const axes = Object.entries(input.axes ?? {}).filter(([, v]) => v).map(([k, v]) => `${k} ${Number(v).toFixed(2)}`).join('  ');
  facts(el.replayFacts, [
    ['Replay', `${pin.replay.seconds} s · ${pin.replay.samples} samples · ${pin.replay.frames} frames`],
    ['Player', vec(s?.player?.loc)],
    ['Input', [axes, (input.keys ?? []).join('+')].filter(Boolean).join('   ') || 'none'],
  ]);
  drawMinimap(s);
  placeMarker(currentMarkerUv());
}

// Top-down trail: UE X (forward) points up, Y (right) points right.
function drawMinimap(current) {
  const { pin, samples } = app.review;
  const pts = samples.filter((s) => s.player?.loc).map((s) => s.player.loc);
  const all = [...pts, pin.world.location];
  const W = 240, H = 150, pad = 14;
  const xs = all.map((p) => p[1]), ys = all.map((p) => p[0]);
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
  const scale = Math.min((W - 2 * pad) / Math.max(1, maxX - minX), (H - 2 * pad) / Math.max(1, maxY - minY));
  const px = (p) => [pad + (p[1] - minX) * scale + ((W - 2 * pad) - (maxX - minX) * scale) / 2, H - pad - (p[0] - minY) * scale - ((H - 2 * pad) - (maxY - minY) * scale) / 2];
  const ns = 'http://www.w3.org/2000/svg';
  const mk = (tag, attrs) => { const n = document.createElementNS(ns, tag); for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v); return n; };
  const nodes = [];
  if (pts.length > 1) nodes.push(mk('polyline', { points: pts.map((p) => px(p).map((n) => n.toFixed(1)).join(',')).join(' '), fill: 'none', stroke: '#98a1ac', 'stroke-width': 1.5, 'stroke-linejoin': 'round' }));
  if (current?.player?.loc) { const [x, y] = px(current.player.loc); nodes.push(mk('circle', { cx: x, cy: y, r: 4, fill: '#e6e8eb' })); }
  const [tx, ty] = px(pin.world.location);
  nodes.push(mk('circle', { cx: tx, cy: ty, r: 5, fill: 'none', stroke: '#ffc94a', 'stroke-width': 2 }));
  nodes.push(mk('circle', { cx: tx, cy: ty, r: 1.5, fill: '#ffc94a' }));
  el.minimap.replaceChildren(...nodes);
}

el.scrub.addEventListener('input', () => seek(Number(el.scrub.value)));
el.backBtn.addEventListener('click', () => { app.review = null; if (app.liveFrame) showFrame(app.liveFrame); render(); });
el.copyBtn.addEventListener('click', () => copy(app.review.pin.id));
el.gotoBtn.addEventListener('click', async () => {
  try {
    await api('POST', `/api/pins/${app.review.pin.id}/goto`);
    app.review = null;
    render();
    toast('Game moved to the pin and paused');
  } catch (err) { toast(err.message, true); }
});
el.fixedBtn.addEventListener('click', async () => {
  try { await api('PATCH', `/api/pins/${app.review.pin.id}`, { status: app.review.pin.status === 'fixed' ? 'open' : 'fixed' }); await loadPins(); } catch (err) { toast(err.message, true); }
});

el.frame.addEventListener('load', () => placeMarker(currentMarkerUv()));
window.addEventListener('resize', () => placeMarker(currentMarkerUv()));

connect();
loadPins().catch((e) => toast(e.message, true));
render();
