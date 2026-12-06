// Validated content turned into lookups. Content objects are never changed; everything derived lives here.
import { compileCalendar } from './calendar.mjs';
import { RESERVED_PROP_KEYS, SCENARIO_KINDS } from './constants.mjs';
import { asArray, isObject } from './util.mjs';

const TOKEN = /\{\s*([a-z][a-z0-9_]*)/g;
const PROP = /\{\s*([a-z][a-z0-9_]*)\.([a-z][a-z0-9_]*)\s*\}/g;
const NAMED = ['host', 'owner', 'bridge', 'pet'];
const PLACES = ['venue', 'spot'];
const REF_KEYS = ['a', 'b', 'who', 'from', 'with', 'about', 'witnesses'];

export function buildIndex(content) {
  const index = {
    venues: Object.fromEntries(content.venues.map((v) => [v.id, v])),
    homeVenueId: content.venues.find((v) => v.kind === 'house')?.id ?? null,
    calendar: compileCalendar(content.calendar),
    packs: {}, scenarios: {}, scenarioPacks: [], overlays: [], ambient: [], ripple: [], beats: {},
  };
  for (const pack of content.packs) addPack(index, pack);
  return index;
}

function addPack(index, pack) {
  const entry = (beat, fixed) => {
    const made = { id: beat.id ?? `${pack.id}_${fixed}`, beat, pack, uses: structuralUses(beat), props: propNeeds(beat), house: textsHouse(beat) };
    if (!beat.id) made.beat = { ...beat, id: made.id };
    index.beats[made.id] = made;
    return made;
  };
  const info = { pack, entries: (pack.beats ?? []).map((beat) => entry(beat)) };
  index.packs[pack.id] = info;
  if (SCENARIO_KINDS.includes(pack.kind)) {
    info.intro = pack.intro ? entry(pack.intro, 'intro') : null;
    info.outro = pack.outro ? entry(pack.outro, 'outro') : null;
    index.scenarios[pack.id] = info;
    index.scenarioPacks.push(pack);
  } else if (pack.kind === 'overlay') index.overlays.push(info);
  else if (pack.kind === 'ambient') index.ambient.push(...info.entries);
  else if (pack.kind === 'ripple') index.ripple.push(...info.entries);
}

// The people and places a beat names without casting them: {host} in text, "owner" in an effect.
// A beat is skipped when one of them is missing, or is the player.
export function structuralUses(beat) {
  const roles = new Set(Object.keys(beat.roles ?? {}));
  const found = new Set();
  const note = (name) => {
    if (!roles.has(name) && (NAMED.includes(name) || PLACES.includes(name))) found.add(name);
  };
  walk(beat, (key, value) => {
    for (const [, name] of value.matchAll(TOKEN)) note(name);
    if (REF_KEYS.includes(key) && NAMED.includes(value)) note(value);
    if ((key === 'thread' || key === 'by') && value.includes(':')) note(value.slice(value.indexOf(':') + 1));
  });
  return [...found];
}

// Does any chat line of the beat (an option's or a reply's follow-up included) go to the `house` thread?
// Only people who live at the house are in it, so such a beat needs a player who does.
export function textsHouse(beat) {
  let found = false;
  walk(beat, (key, value) => { if (key === 'thread' && value === 'house') found = true; });
  return found;
}

// The props a beat's text needs someone to have already: { slot: [keys] }. A prop that the beat, the
// option or the reply sets itself is not a need for the text inside it.
export function propNeeds(beat) {
  const needs = {};
  const scan = (node, given) => {
    if (typeof node === 'string') {
      for (const [, slot, key] of node.matchAll(PROP)) {
        if (!RESERVED_PROP_KEYS.includes(key) && !given.has(`${slot}.${key}`)) (needs[slot] ??= new Set()).add(key);
      }
    } else if (Array.isArray(node)) for (const item of node) scan(item, given);
    else if (isObject(node)) {
      const own = propsSetBy(node.effects);
      const scope = own.length ? new Set([...given, ...own]) : given;
      // A label is shown before its option or reply is picked, so it can only name a prop that is set already.
      for (const [key, value] of Object.entries(node)) if (!isNote(key)) scan(value, key === 'label' ? given : scope);
    }
  };
  scan(beat, new Set());
  return Object.fromEntries(Object.entries(needs).map(([slot, keys]) => [slot, [...keys]]));
}

const propsSetBy = (effects) => asArray(effects).filter((fx) => isObject(fx) && fx.op === 'prop').map((fx) => `${fx.who}.${fx.key}`);

// A key that starts with "_" is a writer's note: never content.
const isNote = (key) => key.startsWith('_');

// Calls visit(key, string) for every string in a beat, lists included. Notes are skipped.
function walk(node, visit, key = null) {
  if (typeof node === 'string') visit(key, node);
  else if (Array.isArray(node)) for (const item of node) walk(item, visit, key);
  else if (isObject(node)) for (const [k, value] of Object.entries(node)) if (!isNote(k)) walk(value, visit, k);
}

export const phasesOf = (beat) => asArray(beat.phase);
