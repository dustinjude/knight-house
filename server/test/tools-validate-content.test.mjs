// The content validator's command line (tools/director/validate-content.mjs), driven through run(argv, deps)
// with the real data, and with broken copies of it handed in where the disk would be.
import test from 'node:test';
import assert from 'node:assert/strict';
import { run, parseArgs, UsageError, simulate } from '../../tools/director/validate-content.mjs';
import { loadAllSync, ContentLoadError, REPO_ROOT } from '../content-loader.mjs';
import * as engine from '../director-core.mjs';

const real = loadAllSync();
const copy = (value) => JSON.parse(JSON.stringify(value));

// Runs the tool and collects what it printed.
async function cli(argv, deps = {}) {
  const out = [];
  const err = [];
  const code = await run(argv, { log: (text) => out.push(text), logError: (text) => err.push(text), ...deps });
  return { code, out: out.join('\n'), err: err.join('\n'), last: out.at(-1) ?? '' };
}

// The real content with one thing changed, served in place of the disk.
function served(change) {
  const loaded = copy(real);
  change(loaded);
  return { load: async () => loaded };
}

test('parseArgs: defaults, every flag, and both ways of giving a value', () => {
  assert.deepEqual(parseArgs([]), { quiet: false, pack: null, simulate: null, samples: 0, stripTags: false, root: REPO_ROOT, help: false });
  const opts = parseArgs(['-q', '--pack', 'house_party', '--simulate', '12', '--samples=3', '--strip-tags']);
  assert.deepEqual([opts.quiet, opts.pack, opts.simulate, opts.samples, opts.stripTags], [true, 'house_party', 12, 3, true]);
  assert.equal(parseArgs(['--pack=romance_core']).pack, 'romance_core');
  assert.equal(parseArgs(['--simulate=4']).simulate, 4);
  assert.equal(parseArgs(['--help']).help, true);
});

test('parseArgs: what it will not take', () => {
  for (const argv of [['--nope'], ['--pack'], ['--pack', '--quiet'], ['--pack='], ['--simulate'], ['--simulate', '0'], ['--simulate', 'ten'], ['--samples', '2'], ['--strip-tags'], ['--samples', '-1', '--simulate', '2']]) {
    assert.throws(() => parseArgs(argv), UsageError, argv.join(' '));
  }
});

test('usage: --help prints the options and exits 0; a bad argument prints them on stderr and exits 2', async () => {
  const help = await cli(['--help']);
  assert.equal(help.code, 0);
  assert.match(help.out, /--simulate N/);
  const bad = await cli(['--frobnicate']);
  assert.equal(bad.code, 2);
  assert.equal(bad.out, '');
  assert.match(bad.err, /unknown argument "--frobnicate"/);
  assert.match(bad.err, /Usage:/);
});

test('the real content is clean: counts first, then the one-line result', async () => {
  const { code, out, err, last } = await cli([]);
  assert.equal(code, 0);
  assert.equal(err, '');
  assert.match(last, /^content OK: \d+ packs, \d+ beats, \d+ choices, \d+ lines, 0 warnings$/);
  for (const pack of real.content.packs) assert.ok(out.includes(pack.id), `${pack.id} is in the counts`);
  assert.ok(!/ERROR/.test(out));
  const quiet = await cli(['--quiet']);
  assert.deepEqual([quiet.code, quiet.out], [0, last], '--quiet prints the result and nothing else');
});

test('--pack reports on one pack, and an unknown pack is a usage error', async () => {
  const one = await cli(['--pack', 'house_party', '--quiet']);
  assert.equal(one.code, 0);
  assert.match(one.last, /^pack house_party OK: \d+ beats, \d+ choices, \d+ lines, 0 warnings$/);
  const none = await cli(['--pack', 'beach_day']);
  assert.equal(none.code, 2);
  assert.match(none.err, /no such pack\. Packs: .*house_party/);
});

test('an error is listed under the file it is in, and the exit code is 1', async () => {
  const pack = real.content.packs.findIndex((p) => p.id === 'house_party');
  const file = real.sources.packs[pack].file;
  const broken = served(({ content }) => { content.packs[pack].beats[0].narration = ['{host} said she would handle it.']; });
  const { code, out, last } = await cli(['--quiet'], broken);
  assert.equal(code, 1);
  assert.match(out, /^Errors \(1\)$/m);
  assert.ok(out.includes(`  ${file}\n    ERROR `), 'grouped under the pack file');
  assert.match(out, /gendered/);
  assert.equal(last, 'content: 1 error, 0 warnings');
});

test('--pack takes its exit code from that pack alone, and says there is more elsewhere', async () => {
  const pack = real.content.packs.findIndex((p) => p.id === 'house_party');
  const broken = served(({ content }) => { content.packs[pack].beats[0].narration = ['{host} said she would handle it.']; });
  const other = await cli(['--pack', 'romance_core', '--quiet'], broken);
  assert.equal(other.code, 0);
  assert.match(other.last, /^pack romance_core OK: .*\(elsewhere: 1 error, 0 warnings; run without --pack to see them\)$/);
  const own = await cli(['--pack', 'house_party', '--quiet'], broken);
  assert.equal(own.code, 1);
  assert.equal(own.last, 'pack house_party: 1 error, 0 warnings');
});

test('warnings are printed without --quiet and do not fail the run', async () => {
  const withNote = served(({ content }) => { content.packs[0].beats[0].surprise = true; });
  const loud = await cli([], withNote);
  assert.equal(loud.code, 0);
  assert.match(loud.out, /^Warnings \(1\)$/m);
  assert.match(loud.last, /^content OK: .* 1 warning$/);
  const quiet = await cli(['--quiet'], withNote);
  assert.deepEqual([quiet.code, quiet.out], [0, loud.last]);
});

test('files that did not load: each is named, nothing else is checked, exit 1', async () => {
  const problems = [{ file: 'data/scenarios/venues.json', message: 'is not JSON' }, { file: 'data/cast_seed.json', message: 'is missing' }];
  const { code, out, last } = await cli([], { load: async () => { throw new ContentLoadError(problems); } });
  assert.equal(code, 1);
  assert.match(out, /^Errors \(2\)$/m);
  assert.ok(out.includes('data/scenarios/venues.json\n    ERROR is not JSON'));
  assert.equal(last, 'content: 2 files did not load; nothing else was checked');
});

test('a validator that cannot be trusted: a throw is exit 2, "not ok" with no error listed is exit 1', async () => {
  const threw = await cli(['--quiet'], { validateContent: () => { throw new Error('boom'); } });
  assert.equal(threw.code, 2);
  assert.match(threw.err, /validateContent threw: Error: boom/);
  const silent = await cli(['--quiet'], { validateContent: () => ({ ok: false, errors: [], warnings: [] }) });
  assert.equal(silent.code, 1);
  assert.equal(silent.last, 'content: validateContent returned ok: false without listing an error');
});

test('--simulate plays the pack and reports on it before the result', async () => {
  const { code, out, err, last } = await cli(['--pack', 'house_party', '--simulate', '2', '--samples', '2', '--quiet']);
  assert.equal(code, 0);
  assert.equal(err, '');
  assert.match(out, /^house_party \(party\): 2 runs/m);
  assert.match(out, /beats per night/);
  assert.match(out, /never fired/);
  assert.match(out, /^simulate OK: \d+ nights, \d+ beats played, \d+ never fired, 0 thrown errors, 0 bad lines, [\d.]+s$/m);
  assert.match(last, /^pack house_party OK/);
});

test('simulate(): the same seed gives the same report', () => {
  const report = (seed) => {
    const out = [];
    const result = simulate({ runs: 2, only: 'house_party', cast: copy(real.cast), content: copy(real.content), engine, log: (text) => out.push(text), seed });
    return { result, text: out.join('\n').replace(/[\d.]+s$/gm, '') };
  };
  const first = report(7);
  assert.equal(first.result.ok, true);
  assert.equal(report(7).text, first.text);
  assert.notEqual(report(8).text, first.text);
});

test('simulate(): content the engine refuses is not played, and a rendered line that reads wrong fails the run', () => {
  const play = (change) => {
    const loaded = copy({ cast: real.cast, content: real.content });
    change(loaded);
    const out = [];
    const result = simulate({ runs: 2, only: 'house_party', ...loaded, engine, log: (text) => out.push(text), seed: 7 });
    return { result, text: out.join('\n') };
  };
  const refused = play(({ content }) => { content.venues[0].name += ' {oops}'; });
  assert.equal(refused.result.ok, false);
  assert.match(refused.text, /cannot play, content has 1 error: .*unknown slot \{oops\}/);

  // Nothing checks a name in the cast seed, and the dog's is in half the lines of a night.
  const misnamed = play(({ cast }) => { cast.characters.find((c) => c.id === cast.house.petId).name = 'NaN'; });
  assert.equal(misnamed.result.ok, false);
  assert.match(misnamed.text, /^ {2}bad text: [1-9]/m);
  assert.match(misnamed.text, /bad text: "NaN", \d+x, first with seed \d+, player \w+: "/);
  assert.match(misnamed.text, /^simulate FAILED: .* 0 thrown errors, [1-9]\d* bad lines/m);
});
