#!/usr/bin/env node
import path from 'node:path';
import { PinStore, defaultPinsDir, isPinId } from './pin-store.mjs';

const HELP = `khpin - 30 s spatial replay + world-space pin debugger

  khpin serve [--port 4410]     run the harness (UI at http://127.0.0.1:4410, game connects to /game)
  khpin mock                    run a stand-in game against the harness (no Unreal needed)
  khpin list [--open]           list pins
  khpin show <KH-PIN-n> [--json]   everything needed to reproduce a pin: coords, camera, files
  khpin goto <KH-PIN-n>         move the running game to the pin's camera pose + lighting preset
  khpin resolve <KH-PIN-n> [fixed|wontfix|open] [note]

  env: KH_PIN_PORT (default 4410), KH_PINS_DIR (default <main checkout>/pins)
`;

const port = Number(process.env.KH_PIN_PORT ?? 4410);
const flag = (args, name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const fmt = (a, d = 1) => (a ? a.map((n) => Number(n).toFixed(d)).join(', ') : 'n/a');

function requirePin(store, id) {
  if (!id || !isPinId(id)) throw new Error('expected a pin id like KH-PIN-101');
  const pin = store.get(id);
  if (!pin) throw new Error(`no pin ${id} in ${store.dir}`);
  return pin;
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  switch (cmd) {
    case 'serve': {
      const { createHarness } = await import('./server.mjs');
      const harness = createHarness({ port: Number(flag(rest, '--port') ?? port) });
      await harness.listen();
      break;
    }
    case 'mock': {
      const { startMockGame } = await import('./mock-game.mjs');
      startMockGame({ url: `ws://127.0.0.1:${flag(rest, '--port') ?? port}/game` });
      break;
    }
    case 'list': {
      const pins = new PinStore(defaultPinsDir()).list().filter((p) => !rest.includes('--open') || p.status === 'open');
      if (!pins.length) console.log('no pins');
      for (const p of pins) console.log(`${p.id}  ${p.status.padEnd(7)}  ${(p.lightingPreset ?? '').padEnd(22)} (${fmt(p.world.location, 0)})  ${p.comment.split('\n')[0].slice(0, 70)}`);
      break;
    }
    case 'show': {
      const store = new PinStore(defaultPinsDir());
      const pin = requirePin(store, rest[0]);
      const dir = store.pinDir(pin.id);
      if (rest.includes('--json')) { console.log(JSON.stringify({ ...pin, dir }, null, 2)); break; }
      const c = pin.camera;
      console.log([
        `${pin.id}  [${pin.status}]  ${pin.createdAt}  session ${pin.sessionId}`,
        `comment    ${pin.comment || '(none)'}`,
        `world      X=${pin.world.location[0]}  Y=${pin.world.location[1]}  Z=${pin.world.location[2]}  (UE cm)   normal ${fmt(pin.world.normal, 2)}`,
        `surface    actor ${pin.world.actor ?? '?'}  component ${pin.world.component ?? '?'}  material ${pin.world.material ?? '?'}`,
        `camera     loc (${fmt(c?.loc)})  rot P/Y/R (${fmt(c?.rot)})  fov ${c?.fov ?? '?'}  distance to pin ${pin.world.distance ?? '?'} cm`,
        `lighting   ${pin.lightingPreset ?? '?'}     map ${pin.map ?? '?'}     build ${pin.build ?? '?'}`,
        `frame      ${pin.frame ? path.join(dir, pin.frame) : '(none)'}   pin at u=${pin.screen?.u?.toFixed(3)} v=${pin.screen?.v?.toFixed(3)}`,
        `replay     ${path.join(dir, pin.replay.file)}  (${pin.replay.seconds}s, ${pin.replay.samples} samples, ${pin.replay.frames} frames in ${path.join(dir, pin.replay.framesDir)})`,
        `deltas     ${pin.netDeltas.length ? pin.netDeltas.map((d) => `${d.kind} ${d.subject ?? ''}${d.target ? '->' + d.target : ''} ${d.delta > 0 ? '+' : ''}${d.delta}`).join('; ') : 'none in the window'}`,
        `reproduce  khpin goto ${pin.id}      (or in the game console: KH.Pin.Goto ${pin.id})`,
      ].join('\n'));
      break;
    }
    case 'goto': {
      requirePin(new PinStore(defaultPinsDir()), rest[0]);
      const res = await fetch(`http://127.0.0.1:${port}/api/pins/${rest[0]}/goto`, { method: 'POST' }).catch(() => null);
      if (!res) throw new Error(`harness is not running on port ${port} (start it with \`khpin serve\`)`);
      if (!res.ok) throw new Error((await res.json()).error);
      console.log(`game sent to ${rest[0]}`);
      break;
    }
    case 'resolve': {
      const store = new PinStore(defaultPinsDir());
      requirePin(store, rest[0]);
      const status = ['fixed', 'wontfix', 'open'].includes(rest[1]) ? rest[1] : 'fixed';
      const note = rest.slice(status === rest[1] ? 2 : 1).join(' ');
      const pin = store.update(rest[0], { status, ...(note ? { resolution: note } : {}) });
      console.log(`${pin.id} -> ${pin.status}`);
      break;
    }
    default:
      console.log(HELP);
      process.exitCode = cmd && cmd !== 'help' && cmd !== '--help' ? 1 : 0;
  }
}

main().catch((e) => { console.error(`khpin: ${e.message}`); process.exit(1); });
