// Generated "photos" for the phone's Feed and Stories, and the colours behind every avatar.
//
//   import { drawScene, personColors } from './feed-art.mjs';
//   drawScene(canvas, { id, scene, with: ['taran'], kind: 'post' });
//
// There are no photos in the game. A post is drawn from what the view model says about it: the venue's
// palette as a gradient, soft bokeh lights, a backdrop for the kind of place (string lights at the
// house, beams at a club, a horizon at the beach...), simple silhouettes for the people tagged (each
// rimmed in that person's avatar colour), the venue emoji, and the scene tags as stickers. Everything
// is decided by a hash of the item id, so a post always looks the same, and the composition (angle,
// horizon, where the people stand, where the emoji sits) changes from item to item.
//
// drawScene sizes the canvas from its CSS box (or from opts.width/height) times devicePixelRatio, so it
// is sharp on a retina screen, and it does nothing when the canvas already shows that picture at that
// size. It uses only canvas 2D calls: no images, no fonts to load.

const DAY_DARK = '#07080e';

// ---- hashing ------------------------------------------------------------------------------------

/** FNV-1a, 32 bit, with a final avalanche so short, similar strings spread out. The same string always gives the same number. */
export function hash32(text) {
  let h = 0x811c9dc5;
  const s = String(text);
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

/** A small seeded generator: returns a function giving numbers in [0, 1). */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---- people's colours ---------------------------------------------------------------------------

/** The hue (0-359) that belongs to a character id. Every avatar, name label and silhouette uses it. */
export function personHue(id) {
  return hash32(`kh-person:${id}`) % 360;
}

/**
 * The colours of a person, from their id:
 *   bg    the avatar's background (a two-stop gradient), fg the initial on it,
 *   solid one flat colour of the same hue, name a light tint that reads on the dark panels,
 *   rim   a bright tint for glows and outlines.
 */
export function personColors(id) {
  const h = personHue(id);
  const h2 = (h + 28) % 360;
  // A second reading of the hash nudges lightness, so two people with close hues still differ.
  const shade = (hash32(`kh-shade:${id}`) % 3) - 1;
  const l1 = 52 + shade * 7;
  const l2 = 36 + shade * 5;
  return {
    hue: h,
    bg: `linear-gradient(145deg, hsl(${h} 62% ${l1}%), hsl(${h2} 58% ${l2}%))`,
    solid: `hsl(${h} 58% ${l1 - 6}%)`,
    fg: '#fff',
    name: `hsl(${h} 85% 74%)`,
    rim: `hsl(${h} 95% 68%)`,
  };
}

/** One capital letter for an avatar: the first letter of the first name. */
export function personInitial(name) {
  const first = [...String(name ?? '').trim()][0] ?? '?';
  return first.toLocaleUpperCase();
}

// ---- colour helpers -----------------------------------------------------------------------------

function parseHex(color, fallback) {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(color ?? '').trim());
  if (!m) return fallback;
  let hex = m[1];
  if (hex.length === 3) hex = [...hex].map((c) => c + c).join('');
  const n = parseInt(hex, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

const rgba = ([r, g, b], a = 1) => `rgba(${r},${g},${b},${a})`;
const mix = (x, y, t) => [0, 1, 2].map((i) => Math.round(x[i] + (y[i] - x[i]) * t));
const lum = ([r, g, b]) => (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
// A colour that is too dark to glow (the stadium's black) is lifted toward a warm white.
const glowable = (c) => (lum(c) < 0.12 ? mix(c, [255, 214, 150], 0.65) : c);

// ---- looks --------------------------------------------------------------------------------------

const LOOK_RULES = [
  [/bounce|stadium|arena/, 'stadium'],
  [/house|rental|home|dorm|apartment/, 'house'],
  [/pub|bar|moon|dive|brunch|plaza|lounge|tavern/, 'bar'],
  [/tinker|festival|edc|fair|carnival/, 'festival'],
  [/club|rave|warehouse|concert|music|hall/, 'club'],
  [/beach|pier|coast|ocean|shore/, 'beach'],
  [/spring|lake|river|eola|lagoon|pool/, 'water'],
  [/stadium|bounce|tailgate|mall|field|arena|game/, 'stadium'],
  [/road|sr_|i4|highway|interstate|drive|trip/, 'road'],
  [/campus|ave|street|taco|parade|downtown|city|route/, 'city'],
];
const LOOKS = ['house', 'bar', 'club', 'festival', 'beach', 'water', 'stadium', 'road', 'city'];

/** Which backdrop a venue gets: 'house', 'bar', 'club', 'festival', 'beach', 'water', 'stadium', 'road' or 'city'. */
export function venueLook(venueId) {
  const id = String(venueId ?? '').toLowerCase();
  for (const [re, look] of LOOK_RULES) if (re.test(id)) return look;
  return LOOKS[hash32(id) % LOOKS.length];
}

// ---- the grain ----------------------------------------------------------------------------------

let grainCanvas = null;
function grain(doc) {
  if (grainCanvas) return grainCanvas;
  const c = doc.createElement('canvas');
  c.width = 96;
  c.height = 96;
  const g = c.getContext('2d');
  const img = g.createImageData(96, 96);
  const rnd = mulberry32(1234567);
  for (let i = 0; i < img.data.length; i += 4) {
    const v = Math.floor(rnd() * 255);
    img.data[i] = v;
    img.data[i + 1] = v;
    img.data[i + 2] = v;
    img.data[i + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  grainCanvas = c;
  return c;
}

// ---- drawing ------------------------------------------------------------------------------------

/**
 * Draws the generated photo of a feed item, a story or a moment into a canvas.
 *   opts.id      the item id (decides the composition)
 *   opts.scene   { venueId, emoji, palette: [c1, c2], tags: [..] }
 *   opts.with    character ids of the people in it (silhouettes, up to six)
 *   opts.kind    'post' | 'story' | 'moment' (stories are portrait and keep their stickers clear of the top bar)
 *   opts.width, opts.height   CSS size; default: the canvas's own box
 *   opts.dpr     pixel ratio; default: window.devicePixelRatio (at most 3)
 *   opts.stickers  false to leave the tag stickers out
 *   opts.pets    ids among `with` that are the house pet (drawn as a dog, not a person)
 * Returns true when it drew, false when the canvas already showed this picture or has no size.
 */
export function drawScene(canvas, opts = {}) {
  if (!canvas || typeof canvas.getContext !== 'function') return false;
  const { id = 'item', scene = {}, kind = 'post' } = opts;
  const people = Array.isArray(opts.with) ? opts.with.filter((p) => typeof p === 'string') : [];
  const dpr = Math.max(1, Math.min(3, Number(opts.dpr) || globalThis.devicePixelRatio || 1));
  const w = Math.round(Number(opts.width) || canvas.clientWidth || canvas.width || 0);
  const h = Math.round(Number(opts.height) || canvas.clientHeight || canvas.height || 0);
  if (w < 2 || h < 2) return false;
  const key = `${id}|${kind}|${w}x${h}@${dpr}|${people.join(',')}|${Array.isArray(opts.pets) ? opts.pets.join(',') : ''}|${scene.venueId ?? ''}|${(scene.tags ?? []).join(',')}|${opts.stickers === false ? 0 : 1}`;
  if (canvas.dataset && canvas.dataset.khArt === key) return false;
  const pw = Math.round(w * dpr);
  const ph = Math.round(h * dpr);
  if (canvas.width !== pw) canvas.width = pw;
  if (canvas.height !== ph) canvas.height = ph;
  const ctx = canvas.getContext('2d');
  if (!ctx) return false;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';

  const rnd = mulberry32(hash32(`${id}|scene`));
  const pal = Array.isArray(scene.palette) ? scene.palette : [];
  let c1 = parseHex(pal[0], [255, 61, 154]);
  let c2 = parseHex(pal[1], [45, 226, 230]);
  if (rnd() < 0.5) [c1, c2] = [c2, c1];
  const g1 = glowable(c1);
  const g2 = glowable(c2);
  const warm = [255, 206, 140];
  const look = opts.look ?? venueLook(scene.venueId);
  const m = Math.min(w, h);
  const horizon = h * (kind === 'story' ? 0.56 + rnd() * 0.1 : 0.5 + rnd() * 0.14);

  // 1. The sky: the palette as a gradient over the night.
  ctx.fillStyle = DAY_DARK;
  ctx.fillRect(0, 0, w, h);
  const angle = rnd() * Math.PI * 2;
  const cx = w / 2;
  const cy = h / 2;
  const r = Math.hypot(w, h) / 2;
  const sky = ctx.createLinearGradient(cx - Math.cos(angle) * r, cy - Math.sin(angle) * r, cx + Math.cos(angle) * r, cy + Math.sin(angle) * r);
  sky.addColorStop(0, rgba(mix(g1, [10, 12, 20], 0.35), 0.9));
  sky.addColorStop(0.55, rgba(mix(g1, g2, 0.5).map((v) => v * 0.25), 0.95));
  sky.addColorStop(1, rgba(mix(g2, [10, 12, 20], 0.4), 0.85));
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, w, h);
  // A glow where the light comes from.
  const gx = w * (0.2 + rnd() * 0.6);
  const gy = h * (0.12 + rnd() * 0.3);
  glowAt(ctx, gx, gy, m * (0.55 + rnd() * 0.3), g1, 0.35);

  // 2. The place.
  const draw = BACKDROPS[look] ?? BACKDROPS.house;
  draw(ctx, { w, h, m, rnd, g1, g2, warm, horizon, kind });

  // 3. Bokeh: soft out-of-focus lights.
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  const bokeh = 9 + Math.floor(rnd() * 12);
  for (let i = 0; i < bokeh; i++) {
    const color = [g1, g2, warm][Math.floor(rnd() * 3)];
    const br = m * (0.018 + rnd() * rnd() * 0.12);
    const bx = rnd() * w;
    const by = rnd() * horizon * 1.1;
    const a = 0.12 + rnd() * 0.3;
    const grad = ctx.createRadialGradient(bx, by, 0, bx, by, br);
    grad.addColorStop(0, rgba(color, a));
    grad.addColorStop(0.65, rgba(color, a * 0.55));
    grad.addColorStop(1, rgba(color, 0));
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(bx, by, br, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();

  // 4. The floor fades to dark.
  const floor = ctx.createLinearGradient(0, horizon, 0, h);
  floor.addColorStop(0, 'rgba(7,8,14,0)');
  floor.addColorStop(1, 'rgba(7,8,14,0.85)');
  ctx.fillStyle = floor;
  ctx.fillRect(0, horizon, w, h - horizon);

  // 5. The emoji, with a glow behind it.
  const emoji = typeof scene.emoji === 'string' && scene.emoji ? scene.emoji : null;
  const layout = Math.floor(rnd() * 4); // 0 group centre, 1 group left, 2 group right, 3 spread
  let emojiX;
  let emojiY;
  if (kind === 'moment') emojiX = w * (0.68 + rnd() * 0.12); // the card's label sits top left
  else if (layout === 1) emojiX = w * (0.68 + rnd() * 0.14);
  else if (layout === 2) emojiX = w * (0.18 + rnd() * 0.14);
  else emojiX = w * (rnd() < 0.5 ? 0.2 + rnd() * 0.1 : 0.7 + rnd() * 0.1);
  emojiY = kind === 'story' ? h * (0.2 + rnd() * 0.1) : kind === 'moment' ? h * (0.3 + rnd() * 0.1) : h * (0.16 + rnd() * 0.16);
  const emojiSize = m * (people.length ? 0.15 + rnd() * 0.06 : 0.22 + rnd() * 0.08);
  if (emoji) {
    glowAt(ctx, emojiX, emojiY, emojiSize * 1.25, g2, 0.45);
    ctx.save();
    ctx.translate(emojiX, emojiY);
    ctx.rotate((rnd() - 0.5) * 0.45);
    ctx.font = `${Math.round(emojiSize)}px system-ui, "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.shadowColor = 'rgba(0,0,0,0.45)';
    ctx.shadowBlur = emojiSize * 0.2;
    ctx.shadowOffsetY = emojiSize * 0.06;
    ctx.fillText(emoji, 0, 0);
    ctx.restore();
  }

  // 6. The people in it.
  const shown = people.slice(0, 6);
  const pets = new Set(Array.isArray(opts.pets) ? opts.pets : opts.pets instanceof Set ? [...opts.pets] : []);
  if (shown.length) drawPeople(ctx, shown, { w, h, m, rnd, layout, kind, pets });
  else if (look !== 'road' && look !== 'water' && look !== 'beach') drawCrowd(ctx, { w, h, m, rnd, horizon });

  // 7. Grain and vignette.
  const doc = canvas.ownerDocument ?? globalThis.document;
  if (doc) {
    ctx.save();
    ctx.globalAlpha = 0.07;
    ctx.globalCompositeOperation = 'overlay';
    const pattern = ctx.createPattern(grain(doc), 'repeat');
    if (pattern) {
      ctx.fillStyle = pattern;
      ctx.fillRect(0, 0, w, h);
    }
    ctx.restore();
  }
  const vig = ctx.createRadialGradient(w / 2, h * 0.45, m * 0.35, w / 2, h / 2, Math.hypot(w, h) * 0.62);
  vig.addColorStop(0, 'rgba(0,0,0,0)');
  vig.addColorStop(1, 'rgba(0,0,0,0.55)');
  ctx.fillStyle = vig;
  ctx.fillRect(0, 0, w, h);

  // 8. The scene tags as stickers.
  const tags = Array.isArray(scene.tags) ? scene.tags.filter((t) => typeof t === 'string' && t).slice(0, 3) : [];
  if (tags.length && opts.stickers !== false) drawStickers(ctx, tags, { w, h, m, rnd, kind, accent: g2 });

  if (canvas.dataset) canvas.dataset.khArt = key;
  return true;
}

function glowAt(ctx, x, y, radius, color, alpha) {
  const g = ctx.createRadialGradient(x, y, 0, x, y, radius);
  g.addColorStop(0, rgba(color, alpha));
  g.addColorStop(1, rgba(color, 0));
  ctx.fillStyle = g;
  ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
}

function roundRect(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

// ---- backdrops ----------------------------------------------------------------------------------

const BACKDROPS = {
  house(ctx, { w, h, m, rnd, g1, g2, warm, horizon }) {
    // A roofline against the sky with warm windows, and string lights across the top.
    const roofX = w * (0.1 + rnd() * 0.5);
    const roofW = w * (0.5 + rnd() * 0.3);
    const peak = horizon - m * (0.22 + rnd() * 0.08);
    const eaves = horizon - m * 0.1;
    ctx.fillStyle = 'rgba(6,7,12,0.92)';
    ctx.beginPath();
    ctx.moveTo(roofX - m * 0.04, eaves);
    ctx.lineTo(roofX + roofW / 2, peak);
    ctx.lineTo(roofX + roofW + m * 0.04, eaves);
    ctx.lineTo(roofX + roofW, eaves);
    ctx.lineTo(roofX + roofW, h);
    ctx.lineTo(roofX, h);
    ctx.lineTo(roofX, eaves);
    ctx.closePath();
    ctx.fill();
    const windows = 2 + Math.floor(rnd() * 3);
    for (let i = 0; i < windows; i++) {
      const wx = roofX + (roofW / (windows + 1)) * (i + 1) - m * 0.035;
      const wy = eaves + m * (0.03 + rnd() * 0.03);
      const lit = rnd() < 0.8;
      ctx.fillStyle = lit ? rgba(i % 2 ? warm : mix(warm, g1, 0.35), 0.85) : 'rgba(40,44,60,0.8)';
      roundRect(ctx, wx, wy, m * 0.07, m * 0.08, 2);
      ctx.fill();
      if (lit) glowAt(ctx, wx + m * 0.035, wy + m * 0.04, m * 0.12, warm, 0.18);
    }
    stringLights(ctx, { w, m, rnd, g1, g2, warm, y0: h * (0.05 + rnd() * 0.08), sag: m * (0.06 + rnd() * 0.08) });
    if (rnd() < 0.5) stringLights(ctx, { w, m, rnd, g1, g2, warm, y0: h * (0.16 + rnd() * 0.08), sag: m * (0.04 + rnd() * 0.05) });
  },

  bar(ctx, { w, h, m, rnd, g1, g2, warm, horizon }) {
    // A back bar: shelves of bottles lit from behind, a neon tube, the counter.
    const top = horizon - m * 0.34;
    for (let s = 0; s < 2; s++) {
      const y = top + s * m * 0.16;
      glowAt(ctx, w / 2, y, w * 0.6, s ? g2 : warm, 0.12);
      ctx.fillStyle = 'rgba(8,9,14,0.75)';
      ctx.fillRect(0, y + m * 0.1, w, m * 0.012);
      let x = rnd() * m * 0.05;
      while (x < w) {
        const bw = m * (0.025 + rnd() * 0.02);
        const bh = m * (0.06 + rnd() * 0.04);
        ctx.fillStyle = rgba(mix([10, 12, 18], [g1, g2, warm][Math.floor(rnd() * 3)], 0.35 + rnd() * 0.3), 0.9);
        roundRect(ctx, x, y + m * 0.1 - bh, bw, bh, bw * 0.3);
        ctx.fill();
        ctx.fillRect(x + bw * 0.35, y + m * 0.1 - bh - m * 0.02, bw * 0.3, m * 0.025);
        x += bw + m * (0.008 + rnd() * 0.03);
      }
    }
    // Neon tube.
    ctx.save();
    const nx = w * (0.15 + rnd() * 0.45);
    const ny = h * (0.08 + rnd() * 0.08);
    const nw = m * (0.3 + rnd() * 0.15);
    const nh = m * (0.11 + rnd() * 0.05);
    ctx.lineWidth = Math.max(2, m * 0.012);
    ctx.strokeStyle = rgba(mix(g1, [255, 255, 255], 0.35), 0.95);
    ctx.shadowColor = rgba(g1, 0.9);
    ctx.shadowBlur = m * 0.05;
    roundRect(ctx, nx, ny, nw, nh, nh / 2);
    ctx.stroke();
    ctx.restore();
    // The counter.
    const counter = ctx.createLinearGradient(0, horizon + m * 0.05, 0, horizon + m * 0.14);
    counter.addColorStop(0, rgba(mix(warm, [20, 16, 12], 0.6), 0.95));
    counter.addColorStop(1, 'rgba(10,9,8,0.98)');
    ctx.fillStyle = counter;
    ctx.fillRect(0, horizon + m * 0.05, w, h);
  },

  club(ctx, { w, h, m, rnd, g1, g2 }) {
    // Beams from the rig fanning over the floor.
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const sources = 1 + Math.floor(rnd() * 3);
    for (let s = 0; s < sources; s++) {
      const sx = w * ((s + 0.5) / sources) + (rnd() - 0.5) * w * 0.2;
      const sy = -m * 0.02;
      const beams = 3 + Math.floor(rnd() * 4);
      for (let b = 0; b < beams; b++) {
        const color = (b + s) % 2 ? g1 : g2;
        const tx = sx + (rnd() - 0.5) * w * 1.6;
        const spread = m * (0.03 + rnd() * 0.07);
        const grad = ctx.createLinearGradient(sx, sy, tx, h);
        grad.addColorStop(0, rgba(color, 0.55));
        grad.addColorStop(1, rgba(color, 0));
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.lineTo(tx - spread, h);
        ctx.lineTo(tx + spread, h);
        ctx.closePath();
        ctx.fill();
      }
    }
    ctx.restore();
    // Haze.
    const haze = ctx.createLinearGradient(0, h * 0.4, 0, h);
    haze.addColorStop(0, 'rgba(255,255,255,0)');
    haze.addColorStop(1, rgba(mix(g1, g2, 0.5), 0.12));
    ctx.fillStyle = haze;
    ctx.fillRect(0, 0, w, h);
  },

  festival(ctx, opts) {
    const { w, h, m, rnd, g1, g2, warm, horizon } = opts;
    BACKDROPS.club(ctx, opts);
    // A big wheel on the skyline.
    const wx = w * (rnd() < 0.5 ? 0.22 + rnd() * 0.1 : 0.68 + rnd() * 0.1);
    const wr = m * (0.2 + rnd() * 0.06);
    const wy = horizon - wr * 0.55;
    ctx.save();
    ctx.lineWidth = Math.max(1.2, m * 0.006);
    ctx.strokeStyle = rgba(mix(g2, [255, 255, 255], 0.3), 0.8);
    ctx.shadowColor = rgba(g2, 0.8);
    ctx.shadowBlur = m * 0.02;
    ctx.beginPath();
    ctx.arc(wx, wy, wr, 0, Math.PI * 2);
    ctx.stroke();
    const spokes = 12;
    for (let i = 0; i < spokes; i++) {
      const a = (i / spokes) * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(wx, wy);
      ctx.lineTo(wx + Math.cos(a) * wr, wy + Math.sin(a) * wr);
      ctx.stroke();
      ctx.fillStyle = rgba(i % 2 ? warm : g1, 0.95);
      ctx.beginPath();
      ctx.arc(wx + Math.cos(a) * wr, wy + Math.sin(a) * wr, Math.max(1.5, m * 0.008), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
    ctx.fillStyle = 'rgba(6,7,12,0.9)';
    ctx.beginPath();
    ctx.moveTo(wx - wr * 0.5, horizon + m * 0.02);
    ctx.lineTo(wx, wy);
    ctx.lineTo(wx + wr * 0.5, horizon + m * 0.02);
    ctx.lineWidth = Math.max(2, m * 0.012);
    ctx.strokeStyle = 'rgba(6,7,12,0.9)';
    ctx.stroke();
    // Tents along the horizon.
    for (let x = -m * 0.05; x < w; x += m * (0.12 + rnd() * 0.08)) {
      const tw = m * (0.1 + rnd() * 0.08);
      const th = m * (0.05 + rnd() * 0.05);
      ctx.fillStyle = 'rgba(6,7,12,0.92)';
      ctx.beginPath();
      ctx.moveTo(x, horizon + m * 0.03);
      ctx.lineTo(x + tw / 2, horizon + m * 0.03 - th);
      ctx.lineTo(x + tw, horizon + m * 0.03);
      ctx.closePath();
      ctx.fill();
    }
    ctx.fillRect(0, horizon + m * 0.03, w, h);
  },

  beach(ctx, { w, h, m, rnd, g1, g2, warm, horizon }) {
    // Moon or late sun on the water, with its reflection.
    const sx = w * (0.25 + rnd() * 0.5);
    const sr = m * (0.08 + rnd() * 0.06);
    const sy = horizon - sr * (0.3 + rnd() * 1.2);
    const sun = mix(warm, g1, 0.3);
    glowAt(ctx, sx, sy, sr * 3.2, sun, 0.35);
    ctx.fillStyle = rgba(mix(sun, [255, 255, 255], 0.35), 0.95);
    ctx.beginPath();
    ctx.arc(sx, sy, sr, 0, Math.PI * 2);
    ctx.fill();
    const sea = ctx.createLinearGradient(0, horizon, 0, h);
    sea.addColorStop(0, rgba(mix(g2, [8, 10, 20], 0.45), 1));
    sea.addColorStop(1, rgba(mix(g2, [4, 5, 10], 0.85), 1));
    ctx.fillStyle = sea;
    ctx.fillRect(0, horizon, w, h - horizon);
    for (let i = 0; i < 16; i++) {
      const y = horizon + (h - horizon) * (i / 16) ** 1.4 + 2;
      const len = sr * (1.2 + rnd() * 1.8) * (1 + i * 0.08);
      ctx.fillStyle = rgba(mix(sun, [255, 255, 255], 0.2), 0.5 - i * 0.025);
      ctx.fillRect(sx - len / 2 + (rnd() - 0.5) * sr, y, len, Math.max(1, m * 0.004 * (1 + i * 0.15)));
    }
    // The pier or the dune line.
    ctx.fillStyle = 'rgba(6,7,12,0.95)';
    if (rnd() < 0.55) {
      const py = horizon - m * 0.015;
      const left = rnd() < 0.5;
      const px0 = left ? -2 : w * (0.45 + rnd() * 0.2);
      const px1 = left ? w * (0.35 + rnd() * 0.2) : w + 2;
      ctx.fillRect(px0, py, px1 - px0, m * 0.018);
      for (let x = px0; x < px1; x += m * 0.06) ctx.fillRect(x, py, m * 0.008, m * 0.07);
    }
    ctx.beginPath();
    ctx.moveTo(0, h);
    ctx.lineTo(0, h - m * 0.12);
    ctx.quadraticCurveTo(w * 0.35, h - m * (0.2 + rnd() * 0.08), w * 0.7, h - m * 0.1);
    ctx.quadraticCurveTo(w * 0.85, h - m * 0.06, w, h - m * 0.12);
    ctx.lineTo(w, h);
    ctx.closePath();
    ctx.fill();
  },

  water(ctx, { w, h, m, rnd, g1, g2, horizon }) {
    // Still water with the tree line reflected in it.
    const water = ctx.createLinearGradient(0, horizon, 0, h);
    water.addColorStop(0, rgba(mix(g1, [10, 20, 24], 0.55), 1));
    water.addColorStop(1, rgba(mix(g2, [4, 8, 10], 0.85), 1));
    ctx.fillStyle = water;
    ctx.fillRect(0, horizon, w, h - horizon);
    ctx.fillStyle = 'rgba(5,8,8,0.95)';
    ctx.beginPath();
    ctx.moveTo(0, horizon);
    let x = 0;
    while (x < w + 10) {
      const tw = m * (0.05 + rnd() * 0.07);
      const th = m * (0.08 + rnd() * 0.18);
      ctx.lineTo(x + tw * 0.5, horizon - th);
      ctx.lineTo(x + tw, horizon - th * 0.35);
      x += tw;
    }
    ctx.lineTo(w, horizon);
    ctx.closePath();
    ctx.fill();
    ctx.save();
    ctx.globalAlpha = 0.35;
    ctx.translate(0, horizon * 2);
    ctx.scale(1, -1);
    ctx.fill();
    ctx.restore();
    for (let i = 0; i < 12; i++) {
      const y = horizon + (h - horizon) * rnd();
      ctx.fillStyle = rgba(mix(g2, [255, 255, 255], 0.4), 0.18);
      ctx.fillRect(rnd() * w, y, m * (0.05 + rnd() * 0.2), Math.max(1, m * 0.004));
    }
  },

  stadium(ctx, { w, h, m, rnd, g1, warm, horizon }) {
    // Floodlights on poles, the bowl, the field.
    const lights = 2 + Math.floor(rnd() * 2);
    for (let i = 0; i < lights; i++) {
      const lx = w * ((i + 0.5) / lights) + (rnd() - 0.5) * w * 0.12;
      const ly = h * (0.08 + rnd() * 0.1);
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      const beam = ctx.createLinearGradient(lx, ly, lx, horizon);
      beam.addColorStop(0, rgba(warm, 0.35));
      beam.addColorStop(1, rgba(warm, 0));
      ctx.fillStyle = beam;
      ctx.beginPath();
      ctx.moveTo(lx - m * 0.06, ly);
      ctx.lineTo(lx + m * 0.06, ly);
      ctx.lineTo(lx + m * 0.3, horizon);
      ctx.lineTo(lx - m * 0.3, horizon);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
      glowAt(ctx, lx, ly, m * 0.16, warm, 0.5);
      ctx.fillStyle = 'rgba(255,246,226,0.95)';
      for (let r = 0; r < 2; r++) for (let c = 0; c < 4; c++) ctx.fillRect(lx - m * 0.05 + c * m * 0.026, ly - m * 0.02 + r * m * 0.022, m * 0.018, m * 0.016);
      ctx.fillStyle = 'rgba(6,7,12,0.85)';
      ctx.fillRect(lx - m * 0.005, ly + m * 0.03, m * 0.01, horizon - ly);
    }
    ctx.fillStyle = 'rgba(8,9,14,0.95)';
    ctx.beginPath();
    ctx.moveTo(0, horizon - m * 0.08);
    ctx.quadraticCurveTo(w / 2, horizon - m * 0.2, w, horizon - m * 0.08);
    ctx.lineTo(w, horizon + m * 0.04);
    ctx.lineTo(0, horizon + m * 0.04);
    ctx.closePath();
    ctx.fill();
    for (let i = 0; i < 60; i++) {
      ctx.fillStyle = rgba(rnd() < 0.5 ? g1 : warm, 0.35 + rnd() * 0.4);
      const x = rnd() * w;
      ctx.fillRect(x, horizon - m * (0.02 + rnd() * 0.09) + Math.abs(x - w / 2) / w * m * 0.06, 1.5, 1.5);
    }
    const field = ctx.createLinearGradient(0, horizon, 0, h);
    field.addColorStop(0, 'rgba(36,92,52,0.9)');
    field.addColorStop(1, 'rgba(10,28,16,0.95)');
    ctx.fillStyle = field;
    ctx.fillRect(0, horizon + m * 0.04, w, h);
    ctx.strokeStyle = 'rgba(255,255,255,0.22)';
    ctx.lineWidth = 1.2;
    for (let i = 1; i < 5; i++) {
      const y = horizon + m * 0.04 + (h - horizon) * (i / 5) ** 1.3;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }
  },

  road(ctx, { w, h, m, rnd, g1, g2, warm, horizon }) {
    // Lanes running to a vanishing point, streetlights, taillights.
    const vx = w * (0.35 + rnd() * 0.3);
    ctx.fillStyle = 'rgba(10,11,16,0.96)';
    ctx.beginPath();
    ctx.moveTo(vx - m * 0.01, horizon);
    ctx.lineTo(vx + m * 0.01, horizon);
    ctx.lineTo(w * 1.1, h);
    ctx.lineTo(-w * 0.1, h);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = rgba(warm, 0.7);
    ctx.lineWidth = Math.max(1.5, m * 0.008);
    ctx.setLineDash([m * 0.05, m * 0.06]);
    ctx.beginPath();
    ctx.moveTo(vx, horizon);
    ctx.lineTo(w / 2 + (vx - w / 2) * 0.2, h);
    ctx.stroke();
    ctx.setLineDash([]);
    for (let i = 0; i < 5; i++) {
      const t = (i + 1) / 6;
      const side = i % 2 ? 1 : -1;
      const px = vx + side * (w * 0.7) * t;
      const py = horizon - m * 0.25 * t;
      ctx.strokeStyle = 'rgba(6,7,12,0.9)';
      ctx.lineWidth = Math.max(1, 3 * t);
      ctx.beginPath();
      ctx.moveTo(px, horizon + (h - horizon) * t * 0.6);
      ctx.lineTo(px, py);
      ctx.stroke();
      glowAt(ctx, px, py, m * 0.1 * t + 4, warm, 0.6);
    }
    for (let i = 0; i < 4; i++) {
      const t = 0.1 + rnd() * 0.25;
      const x = vx + (rnd() - 0.5) * w * 0.4 * t;
      const y = horizon + (h - horizon) * t * 0.5;
      glowAt(ctx, x, y, m * 0.04, g1, 0.8);
      glowAt(ctx, x + m * 0.03 * t * 4, y, m * 0.04, g1, 0.8);
    }
    const sky = ctx.createLinearGradient(0, horizon - m * 0.2, 0, horizon);
    sky.addColorStop(0, rgba(g2, 0));
    sky.addColorStop(1, rgba(g2, 0.25));
    ctx.fillStyle = sky;
    ctx.fillRect(0, horizon - m * 0.2, w, m * 0.2);
  },

  city(ctx, { w, h, m, rnd, g1, g2, warm, horizon }) {
    // A skyline with lit windows.
    let x = -m * 0.03;
    while (x < w) {
      const bw = m * (0.08 + rnd() * 0.14);
      const bh = m * (0.12 + rnd() * 0.32);
      ctx.fillStyle = `rgba(${8 + Math.floor(rnd() * 8)},${9 + Math.floor(rnd() * 8)},${16 + Math.floor(rnd() * 10)},0.96)`;
      ctx.fillRect(x, horizon - bh, bw, h);
      for (let wy = horizon - bh + m * 0.025; wy < horizon - m * 0.02; wy += m * 0.035) {
        for (let wx = x + m * 0.015; wx < x + bw - m * 0.02; wx += m * 0.03) {
          if (rnd() < 0.42) {
            ctx.fillStyle = rgba(rnd() < 0.7 ? warm : rnd() < 0.5 ? g1 : g2, 0.55 + rnd() * 0.35);
            ctx.fillRect(wx, wy, m * 0.012, m * 0.016);
          }
        }
      }
      x += bw + m * 0.005;
    }
    ctx.fillStyle = 'rgba(9,10,15,0.98)';
    ctx.fillRect(0, horizon, w, h);
    for (let i = 0; i < 8; i++) glowAt(ctx, rnd() * w, horizon + m * 0.01, m * 0.05, i % 2 ? g1 : warm, 0.35);
  },
};

function stringLights(ctx, { w, m, rnd, g1, g2, warm, y0, sag }) {
  const spans = 1 + Math.floor(rnd() * 2);
  ctx.save();
  ctx.lineWidth = Math.max(1, m * 0.004);
  ctx.strokeStyle = 'rgba(10,10,14,0.85)';
  for (let s = 0; s < spans; s++) {
    const x0 = (w / spans) * s - 4;
    const x1 = (w / spans) * (s + 1) + 4;
    const tilt = (rnd() - 0.5) * m * 0.05;
    const yA = y0;
    const yB = y0 + tilt;
    const mx = (x0 + x1) / 2;
    const my = (yA + yB) / 2 + sag * 2;
    ctx.beginPath();
    ctx.moveTo(x0, yA);
    ctx.quadraticCurveTo(mx, my, x1, yB);
    ctx.stroke();
    const bulbs = 6 + Math.floor(rnd() * 5);
    for (let i = 1; i < bulbs; i++) {
      const t = i / bulbs;
      const bx = (1 - t) * (1 - t) * x0 + 2 * (1 - t) * t * mx + t * t * x1;
      const by = (1 - t) * (1 - t) * yA + 2 * (1 - t) * t * my + t * t * yB + m * 0.012;
      const color = [g1, g2, warm][i % 3];
      glowAt(ctx, bx, by, m * 0.045, color, 0.55);
      ctx.fillStyle = rgba(mix(color, [255, 255, 255], 0.55), 1);
      ctx.beginPath();
      ctx.arc(bx, by, Math.max(1.2, m * 0.008), 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();
}

// ---- people -------------------------------------------------------------------------------------

function drawPeople(ctx, ids, { w, h, m, rnd, layout, kind, pets }) {
  const bottom = h + 2;
  const draw = (id, x, y, s) => (pets.has(id) ? dog(ctx, id, x, y, s, rnd) : figure(ctx, id, x, y, s, rnd, bottom));
  const n = ids.length;
  // A story keeps its people clear of the caption at the bottom.
  const base = kind === 'story' ? h * 0.8 : h + m * 0.02;
  const size = m * (n <= 2 ? 0.5 : n <= 4 ? 0.42 : 0.36) * (kind === 'story' ? 1.1 : 1);
  const gap = size * (0.52 + rnd() * 0.12);
  const span = gap * (n - 1);
  let start;
  if (layout === 1) start = w * 0.08 + size * 0.35;
  else if (layout === 2) start = w * 0.92 - size * 0.35 - span;
  else if (layout === 3) start = Math.max(size * 0.35, (w - span) / 2 - w * 0.05);
  else start = (w - span) / 2;
  if (layout === 3 && n > 1) {
    const wide = Math.min(w * 0.82, gap * 1.4 * (n - 1));
    start = (w - wide) / 2;
    for (let i = 0; i < n; i++) draw(ids[i], start + (wide / (n - 1)) * i, base, size * (0.9 + rnd() * 0.2));
    return;
  }
  // Back row first so the front people overlap them.
  const order = ids.map((id, i) => ({ id, i, s: size * (0.88 + rnd() * 0.24), lift: rnd() * size * 0.06 }));
  order.sort((a, b) => a.s - b.s);
  for (const p of order) draw(p.id, start + gap * p.i, base - p.lift, p.s);
}

// The house dog, side on: drawn in its own units (k = body length) facing right, then mirrored.
function dog(ctx, id, x, baseY, s, rnd) {
  const hue = personHue(id);
  const k = s * 0.5;
  const facing = rnd() < 0.5 ? -1 : 1;
  const ground = baseY - s * 0.03;
  const parts = (c) => {
    const fill = (draw) => {
      c.beginPath();
      draw();
      c.fill();
    };
    fill(() => c.ellipse(0, -0.45, 0.42, 0.17, 0, 0, Math.PI * 2)); // body
    fill(() => c.ellipse(0.3, -0.5, 0.17, 0.19, 0, 0, Math.PI * 2)); // chest
    fill(() => { // neck
      c.moveTo(0.24, -0.58);
      c.lineTo(0.42, -0.9);
      c.lineTo(0.6, -0.8);
      c.lineTo(0.44, -0.44);
      c.closePath();
    });
    fill(() => c.arc(0.52, -0.9, 0.14, 0, Math.PI * 2)); // head
    fill(() => c.ellipse(0.68, -0.86, 0.12, 0.065, 0.15, 0, Math.PI * 2)); // snout
    fill(() => c.ellipse(0.44, -0.86, 0.05, 0.11, 0.35, 0, Math.PI * 2)); // ear
    for (const lx of [-0.32, -0.19, 0.2, 0.33]) fill(() => c.rect(lx - 0.04, -0.46, 0.08, 0.47)); // legs
    c.beginPath(); // tail
    c.moveTo(-0.38, -0.52);
    c.quadraticCurveTo(-0.56, -0.62, -0.64, -0.8);
    c.lineWidth = 0.07;
    c.lineCap = 'round';
    c.strokeStyle = c.fillStyle;
    c.stroke();
  };
  const layer = (dx, dy, fillStyle, glow) => {
    ctx.save();
    ctx.translate(x + dx, ground + dy);
    ctx.scale(facing * k, k);
    ctx.fillStyle = fillStyle;
    if (glow) {
      ctx.shadowColor = `hsla(${hue}, 95%, 62%, 0.85)`;
      ctx.shadowBlur = s * 0.07;
    }
    parts(ctx);
    ctx.restore();
  };
  layer(facing * s * 0.012, -s * 0.01, `hsla(${hue}, 95%, 68%, 0.95)`, true);
  layer(-facing * s * 0.004, s * 0.003, 'rgba(6,7,11,0.97)', false);
}

function figure(ctx, id, x, baseY, s, rnd, bottom = baseY) {
  const hue = personHue(id);
  const headR = s * 0.15;
  const neckY = baseY - s * 0.62;
  const headY = neckY - headR * 0.95;
  const shoulderW = s * (0.6 + rnd() * 0.1);
  const lean = (rnd() - 0.5) * s * 0.06;
  const path = () => {
    ctx.beginPath();
    ctx.arc(x + lean, headY, headR, 0, Math.PI * 2);
    const foot = Math.max(baseY, bottom);
    ctx.moveTo(x - shoulderW / 2, foot);
    ctx.lineTo(x - shoulderW / 2, baseY);
    ctx.bezierCurveTo(x - shoulderW / 2, neckY + s * 0.12, x - shoulderW * 0.36, neckY + s * 0.02, x - s * 0.07, neckY);
    ctx.lineTo(x + s * 0.07, neckY);
    ctx.bezierCurveTo(x + shoulderW * 0.36, neckY + s * 0.02, x + shoulderW / 2, neckY + s * 0.12, x + shoulderW / 2, baseY);
    ctx.lineTo(x + shoulderW / 2, foot);
    ctx.closePath();
  };
  // Rim light in the person's colour, then the dark body slightly offset so the rim shows on one side.
  const side = rnd() < 0.5 ? -1 : 1;
  ctx.save();
  ctx.shadowColor = `hsla(${hue}, 95%, 62%, 0.85)`;
  ctx.shadowBlur = s * 0.08;
  ctx.fillStyle = `hsla(${hue}, 95%, 68%, 0.95)`;
  ctx.translate(side * s * 0.012, -s * 0.008);
  path();
  ctx.fill();
  ctx.restore();
  ctx.fillStyle = 'rgba(6,7,11,0.97)';
  ctx.save();
  ctx.translate(-side * s * 0.008, s * 0.004);
  path();
  ctx.fill();
  ctx.restore();
}

function drawCrowd(ctx, { w, h, m, rnd, horizon }) {
  // Nobody tagged: a few anonymous heads in the dark, so the place does not look empty.
  const count = 3 + Math.floor(rnd() * 4);
  ctx.fillStyle = 'rgba(5,6,10,0.9)';
  const lane = w / count;
  for (let i = 0; i < count; i++) {
    const x = lane * (i + 0.2 + rnd() * 0.6);
    const s = m * (0.07 + rnd() * 0.06);
    const y = Math.max(horizon + m * 0.1, h - s * 0.4 - rnd() * m * 0.08);
    ctx.beginPath();
    ctx.arc(x, y - s * 0.75, s * 0.3, 0, Math.PI * 2);
    ctx.fill();
    roundRect(ctx, x - s * 0.55, y - s * 0.42, s * 1.1, h - y + s, s * 0.4);
    ctx.fill();
  }
}

// ---- stickers -----------------------------------------------------------------------------------

function drawStickers(ctx, tags, { w, h, m, rnd, kind, accent }) {
  const size = Math.max(10, Math.round(m * (kind === 'story' ? 0.034 : 0.04)));
  ctx.save();
  ctx.font = `700 ${size}px system-ui, sans-serif`;
  ctx.textBaseline = 'middle';
  const padX = size * 0.6;
  const height = size * 1.75;
  let x = m * 0.045;
  let y = kind === 'story' ? h * 0.115 : h - m * 0.045 - height;
  const rightAligned = kind !== 'story' && rnd() < 0.4;
  const items = tags.map((tag) => {
    const label = `#${String(tag).replace(/_/g, ' ').slice(0, 24)}`;
    return { label, width: ctx.measureText(label).width + padX * 2 };
  });
  if (rightAligned) x = w - m * 0.045 - items.reduce((sum, it) => sum + it.width + size * 0.4, -size * 0.4);
  for (const it of items) {
    if (x + it.width > w - m * 0.03) break;
    const tilt = (rnd() - 0.5) * 0.08;
    ctx.save();
    ctx.translate(x + it.width / 2, y + height / 2);
    ctx.rotate(tilt);
    ctx.fillStyle = 'rgba(8,10,18,0.62)';
    roundRect(ctx, -it.width / 2, -height / 2, it.width, height, height / 2);
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = rgba(accent, 0.55);
    ctx.stroke();
    ctx.fillStyle = 'rgba(255,255,255,0.94)';
    ctx.textAlign = 'center';
    ctx.fillText(it.label, 0, 1);
    ctx.restore();
    x += it.width + size * 0.4;
  }
  ctx.restore();
}
