// On-disk pins. One folder per pin:
//   pins/KH-PIN-101/pin.json       coordinates, camera pose, lighting preset, comment, status
//   pins/KH-PIN-101/frame.<ext>    the frozen frame the pin was dropped on
//   pins/KH-PIN-101/replay.jsonl   the 30 s of samples before the pin (inputs, camera, deltas)
//   pins/KH-PIN-101/frames/        the viewport frames of those 30 s + frames.json index
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ID_RE = /^KH-PIN-(\d+)$/;
const FIRST_ID = 101;
const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png' };

// Pins live next to the *main* checkout so every lane worktree resolves the same pin ids.
export function defaultPinsDir(cwd = process.cwd()) {
  if (process.env.KH_PINS_DIR) return path.resolve(process.env.KH_PINS_DIR);
  try {
    const common = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return path.join(path.dirname(common), 'pins');
  } catch {
    return path.resolve(cwd, 'pins');
  }
}

export function isPinId(id) { return ID_RE.test(id); }

export class PinStore {
  constructor(dir) {
    this.dir = dir;
    fs.mkdirSync(dir, { recursive: true });
  }

  nextId() {
    let max = FIRST_ID - 1;
    for (const name of fs.readdirSync(this.dir)) {
      const m = ID_RE.exec(name);
      if (m) max = Math.max(max, Number(m[1]));
    }
    return `KH-PIN-${max + 1}`;
  }

  pinDir(id) {
    if (!isPinId(id)) throw new Error(`"${id}" is not a pin id (expected KH-PIN-<number>)`);
    return path.join(this.dir, id);
  }

  // entries: ring-buffer snapshot (samples + frames, oldest first).
  create({ sessionId, game, pick, screen, comment, entries, pauseFrame }) {
    const id = this.nextId();
    const dir = this.pinDir(id);
    fs.mkdirSync(path.join(dir, 'frames'), { recursive: true });

    const samples = entries.filter((e) => e.type === 'sample');
    const frames = entries.filter((e) => e.type === 'frame');
    const last = samples[samples.length - 1] ?? null;
    const endRt = entries.length ? entries[entries.length - 1].rt : Date.now();
    const rel = (e) => Number(((e.rt - endRt) / 1000).toFixed(3));

    // Frozen frame.
    const still = pauseFrame ?? frames[frames.length - 1] ?? null;
    let frameFile = null;
    if (still) {
      frameFile = `frame.${EXT[still.mime] ?? 'bin'}`;
      fs.writeFileSync(path.join(dir, frameFile), Buffer.from(still.data, 'base64'));
    }

    // Replay frames + index.
    const frameIndex = frames.map((f, i) => {
      const file = `${String(i + 1).padStart(4, '0')}.${EXT[f.mime] ?? 'bin'}`;
      fs.writeFileSync(path.join(dir, 'frames', file), Buffer.from(f.data, 'base64'));
      return { file, t: f.t ?? null, tRel: rel(f) };
    });
    fs.writeFileSync(path.join(dir, 'frames', 'frames.json'), JSON.stringify(frameIndex));

    // Replay log: header line, then one sample per line. tRel is seconds before the pin (<= 0).
    const net = new Map();
    const lines = [JSON.stringify({ type: 'header', pin: id, sessionId, samples: samples.length, frames: frames.length })];
    for (const s of samples) {
      const { type, rt, ...rest } = s;
      lines.push(JSON.stringify({ tRel: rel(s), ...rest }));
      for (const d of s.deltas ?? []) {
        const key = [d.kind, d.subject ?? '', d.target ?? ''].join('|');
        net.set(key, (net.get(key) ?? 0) + Number(d.delta ?? 0));
      }
    }
    fs.writeFileSync(path.join(dir, 'replay.jsonl'), lines.join('\n') + '\n');

    const pin = {
      id,
      status: 'open',
      createdAt: new Date().toISOString(),
      sessionId,
      comment: comment ?? '',
      world: {
        location: pick.location,
        normal: pick.normal ?? null,
        actor: pick.actor ?? null,
        component: pick.component ?? null,
        material: pick.material ?? null,
        distance: pick.distance ?? null,
        units: 'UE cm, X forward / Y right / Z up',
      },
      screen: screen ?? null,
      camera: last?.camera ?? null,
      player: last?.player ?? null,
      lightingPreset: last?.lightingPreset ?? null,
      gameTime: last?.t ?? null,
      map: game?.map ?? null,
      build: game?.build ?? null,
      frame: frameFile,
      replay: {
        file: 'replay.jsonl',
        framesDir: 'frames',
        seconds: entries.length ? Number(((endRt - entries[0].rt) / 1000).toFixed(2)) : 0,
        samples: samples.length,
        frames: frames.length,
      },
      netDeltas: [...net].map(([key, delta]) => {
        const [kind, subject, target] = key.split('|');
        return { kind, subject: subject || null, target: target || null, delta: Number(delta.toFixed(3)) };
      }).filter((d) => d.delta !== 0),
    };
    fs.writeFileSync(path.join(dir, 'pin.json'), JSON.stringify(pin, null, 2) + '\n');
    return pin;
  }

  get(id) {
    const file = path.join(this.pinDir(id), 'pin.json');
    if (!fs.existsSync(file)) return null;
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  }

  list() {
    return fs.readdirSync(this.dir)
      .filter((n) => ID_RE.test(n) && fs.existsSync(path.join(this.dir, n, 'pin.json')))
      .sort((a, b) => Number(ID_RE.exec(b)[1]) - Number(ID_RE.exec(a)[1]))
      .map((n) => this.get(n));
  }

  update(id, patch) {
    const pin = this.get(id);
    if (!pin) return null;
    if (typeof patch.comment === 'string') pin.comment = patch.comment;
    if (['open', 'fixed', 'wontfix'].includes(patch.status)) pin.status = patch.status;
    if (typeof patch.resolution === 'string') pin.resolution = patch.resolution;
    pin.updatedAt = new Date().toISOString();
    fs.writeFileSync(path.join(this.pinDir(id), 'pin.json'), JSON.stringify(pin, null, 2) + '\n');
    return pin;
  }
}
