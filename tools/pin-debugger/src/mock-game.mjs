// Stand-in for the UE5 runtime so the harness can be developed and tested without Unreal.
// It speaks the same protocol as UKHPinDebuggerSubsystem: streams samples + small frames,
// honours setPaused / pick / restore. The "world" is a flat plan of the Knight House lot in
// UE units (cm, X forward, Y right, Z up) rendered by ray-casting the ground plane, so a pick
// on the picture returns the coordinates that are really under the cursor.
import zlib from 'node:zlib';
import WebSocket from 'ws';

const W = 320;
const H = 180;
const FOV = 90; // horizontal, like UE
const PRESETS = ['Golden_Hour_PreGame', '11PM_Rager_Night', '230AM_Aftermath', 'Sunday_Noon_Recovery'];
const LIGHT = {
  Golden_Hour_PreGame: { sky: [236, 170, 110], tint: [1.0, 0.86, 0.68], gain: 1.0 },
  '11PM_Rager_Night': { sky: [14, 16, 34], tint: [0.55, 0.5, 0.8], gain: 0.45 },
  '230AM_Aftermath': { sky: [8, 10, 20], tint: [0.5, 0.6, 0.7], gain: 0.3 },
  Sunday_Noon_Recovery: { sky: [150, 196, 235], tint: [1.0, 1.0, 0.98], gain: 1.1 },
};
const REGIONS = [
  { name: 'BP_KH_PoolWater', material: 'M_KH_PoolWater_Caustics', x: [1300, 2000], y: [-350, 350], color: [40, 200, 205] },
  { name: 'SM_KH_PoolDeck', material: 'MI_KH_Pavers_Travertine', x: [900, 2300], y: [-800, 800], color: [205, 190, 165] },
  { name: 'SM_KH_House_GroundFloor', material: 'MI_KH_Tile_Ceramic18', x: [-900, 900], y: [-700, 700], color: [170, 150, 130] },
  { name: 'SM_KH_Driveway', material: 'MI_KH_Concrete_Driveway', x: [-2200, -900], y: [-300, 300], color: [150, 150, 148] },
];
const LAWN = { name: 'Landscape_KH_Lawn', material: 'MI_KH_StAugustine', color: [70, 125, 60] };

function regionAt(x, y) {
  for (const r of REGIONS) if (x >= r.x[0] && x <= r.x[1] && y >= r.y[0] && y <= r.y[1]) return r;
  return LAWN;
}

const rad = (d) => (d * Math.PI) / 180;
function basis(rot) {
  const [pitch, yaw] = rot;
  const cp = Math.cos(rad(pitch)), sp = Math.sin(rad(pitch)), cy = Math.cos(rad(yaw)), sy = Math.sin(rad(yaw));
  return { f: [cp * cy, cp * sy, sp], r: [-sy, cy, 0], u: [-sp * cy, -sp * sy, cp] };
}
function ray(camera, u, v) {
  const { f, r, u: up } = basis(camera.rot);
  const th = Math.tan(rad(camera.fov) / 2);
  const a = (2 * u - 1) * th;
  const b = ((1 - 2 * v) * th * H) / W;
  return [f[0] + r[0] * a + up[0] * b, f[1] + r[1] * a + up[1] * b, f[2] + r[2] * a + up[2] * b];
}
function groundHit(camera, u, v) {
  const d = ray(camera, u, v);
  if (d[2] >= -1e-4) return null;
  const k = -camera.loc[2] / d[2];
  const len = Math.hypot(...d);
  return { x: camera.loc[0] + d[0] * k, y: camera.loc[1] + d[1] * k, distance: k * len };
}

// ---- tiny PNG encoder (RGB, no dependencies) -----------------------------------------
const CRC = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
function crc32(buf) { let c = 0xffffffff; for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function chunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}
function encodePng(rgb, w, h) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) rgb.copy(raw, y * (w * 3 + 1) + 1, y * w * 3, (y + 1) * w * 3);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 3 })), chunk('IEND', Buffer.alloc(0))]);
}

function render(camera, preset, playerLoc) {
  const L = LIGHT[preset];
  const rgb = Buffer.alloc(W * H * 3);
  for (let py = 0; py < H; py++) {
    for (let px = 0; px < W; px++) {
      const hit = groundHit(camera, (px + 0.5) / W, (py + 0.5) / H);
      let c;
      if (!hit || hit.distance > 12000) c = L.sky;
      else {
        const reg = regionAt(hit.x, hit.y);
        const checker = (Math.floor(hit.x / 100) + Math.floor(hit.y / 100)) & 1 ? 1 : 0.88;
        const nearPlayer = Math.hypot(hit.x - playerLoc[0], hit.y - playerLoc[1]) < 45 ? 0.35 : 1; // player "shadow"
        const fog = Math.min(1, hit.distance / 12000) ** 2;
        c = [0, 1, 2].map((i) => Math.min(255, reg.color[i] * L.tint[i] * L.gain * checker * nearPlayer) * (1 - fog) + L.sky[i] * fog);
      }
      const o = (py * W + px) * 3;
      rgb[o] = c[0]; rgb[o + 1] = c[1]; rgb[o + 2] = c[2];
    }
  }
  return encodePng(rgb, W, H);
}

export function startMockGame({ url = 'ws://127.0.0.1:4410/game', sampleHz = 30, frameHz = 5, quiet = false } = {}) {
  const ws = new WebSocket(url);
  const sim = { t: 0, paused: false, presetIndex: 1, presetOverride: null, frozen: null };
  const send = (m) => { if (ws.readyState === 1) ws.send(JSON.stringify(m)); };
  const round = (a) => a.map((n) => Number(n.toFixed(2)));

  function pose() {
    if (sim.frozen) return sim.frozen; // after a restore: hold the pinned pose until unpaused
    // Player wanders a loop from the living room out to the pool deck and back.
    const a = sim.t * 0.25;
    const loc = [700 + Math.cos(a) * 1100, Math.sin(a) * 520, 90];
    const yaw = (Math.atan2(Math.cos(a) * 520, -Math.sin(a) * 1100) * 180) / Math.PI;
    const b = basis([0, yaw]);
    const camera = { loc: [loc[0] - b.f[0] * 380, loc[1] - b.f[1] * 380, 260], rot: [-18, yaw, 0], fov: FOV };
    return { player: { loc, rot: [0, yaw, 0] }, camera };
  }
  const preset = () => sim.presetOverride ?? PRESETS[(sim.presetIndex + Math.floor(sim.t / 20)) % PRESETS.length];

  function sendFrame() {
    const p = pose();
    send({ type: 'frame', t: Number(sim.t.toFixed(3)), mime: 'image/png', w: W, h: H, data: render(p.camera, preset(), p.player.loc).toString('base64') });
  }

  let sampleCount = 0;
  function sendSample(deltas = []) {
    const p = pose();
    send({
      type: 'sample', t: Number(sim.t.toFixed(3)),
      camera: { loc: round(p.camera.loc), rot: round(p.camera.rot), fov: FOV },
      player: { loc: round(p.player.loc), rot: round(p.player.rot) },
      input: { axes: { MoveForward: 1, MoveRight: Number(Math.sin(sim.t).toFixed(2)) }, keys: ['W'], events: sampleCount % 90 === 0 ? [{ key: 'E', event: 'down' }] : [] },
      lightingPreset: preset(), deltas,
    });
  }
  const sampleTimer = setInterval(() => {
    if (sim.paused) return;
    sim.t += 1 / sampleHz;
    sampleCount++;
    const deltas = [];
    if (sampleCount % 150 === 0) deltas.push({ kind: 'houseHeat', subject: 'house', target: null, delta: 3 });
    if (sampleCount % 240 === 0) deltas.push({ kind: 'trust', subject: 'kelsey', target: 'player', delta: -2 });
    if (sampleCount % 400 === 0) deltas.push({ kind: 'partyEnergy', subject: 'house', target: null, delta: 5 });
    sendSample(deltas);
  }, 1000 / sampleHz);
  const frameTimer = setInterval(() => { if (!sim.paused) sendFrame(); }, 1000 / frameHz);

  ws.on('open', () => {
    if (!quiet) console.log('[mock-game] connected to', url);
    send({ type: 'hello', protocol: 1, engine: 'mock', build: 'mock-0.1', map: 'WP_EastOrlando_UCF' });
  });
  ws.on('message', (raw) => {
    const msg = JSON.parse(raw.toString());
    if (msg.type === 'setPaused') {
      sim.paused = !!msg.paused;
      if (!sim.paused) { sim.frozen = null; sim.presetOverride = null; } // resume the walk loop
      send({ type: 'paused', paused: sim.paused });
      if (sim.paused) sendFrame(); // one exact frame of the frozen moment
    } else if (msg.type === 'pick') {
      const hit = groundHit(pose().camera, msg.u, msg.v);
      if (!hit || hit.distance > 12000) return send({ type: 'pickResult', requestId: msg.requestId, hit: false });
      const reg = regionAt(hit.x, hit.y);
      send({ type: 'pickResult', requestId: msg.requestId, hit: true, location: round([hit.x, hit.y, 0]), normal: [0, 0, 1], actor: reg.name, component: 'StaticMeshComponent0', material: reg.material, distance: Number(hit.distance.toFixed(1)) });
    } else if (msg.type === 'restore') {
      sim.paused = true;
      sim.frozen = { camera: msg.camera, player: msg.player };
      sim.presetOverride = msg.lightingPreset ?? null;
      send({ type: 'paused', paused: true });
      sendSample(); // so a pin dropped right after a restore records the restored pose
      sendFrame();
    }
  });
  const stop = () => { clearInterval(sampleTimer); clearInterval(frameTimer); ws.close(); };
  ws.on('close', () => { clearInterval(sampleTimer); clearInterval(frameTimer); if (!quiet) console.log('[mock-game] disconnected'); });
  ws.on('error', (e) => { if (!quiet) console.error('[mock-game]', e.message); });
  return { stop, ws };
}
