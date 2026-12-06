// The generic line tables (content.lines) and reaction lines: choosing a variant whose slots can all
// be filled, and saying it in the sender's style.
import { hash32, pickOne } from './rng.mjs';
import { structural, venueOf } from './people.mjs';
import { finishLine, renderText, styleChat } from './text.mjs';
import { asArray } from './util.mjs';

const SLOT = /\{([^{}]*)\}/g;
const NAME = /^[a-z][a-z0-9_]*/;

// Can every slot in this line be filled, without the speaker naming themselves?
export function lineFits(run, line, ctx = {}, from = null) {
  for (const [, raw] of String(line).matchAll(SLOT)) {
    const token = raw.trim();
    if (ctx.extra && Object.hasOwn(ctx.extra, token)) continue;
    if (token === 'pet.kind') continue;
    if (token === 'venue') {
      if (!(run.eng.index.venues[ctx.venueId] ?? venueOf(run))) return false;
      continue;
    }
    const name = NAME.exec(token)?.[0];
    const id = name ? ctx.roles?.[name] ?? structural(run, name) : null;
    if (!id || id === from) return false;
  }
  return true;
}

// The variants that fit; every variant when none does (the missing slot is dropped and reported).
export function usableLines(run, variants, ctx, from = null) {
  const all = asArray(variants).filter((line) => typeof line === 'string');
  const fit = all.filter((line) => lineFits(run, line, ctx, from));
  return fit.length ? fit : all;
}

// One fitting variant by the rng, not yet rendered. `avoid` (a Set) keeps a call from repeating itself.
export function chooseLine(run, variants, ctx, from = null, avoid = null) {
  const usable = usableLines(run, variants, ctx, from);
  const fresh = avoid ? usable.filter((line) => !avoid.has(line)) : usable;
  const line = pickOne(run.state, fresh.length ? fresh : usable);
  if (line !== null) avoid?.add(line);
  return line;
}

// A typed line from a table: picked by the rng, rendered, in the sender's text style. Null for an empty
// table. `kind` is what the writer seam is told: 'chat', or 'feed' for a comment under a post.
export function sayLine(run, variants, ctx, from, { avoid = null, kind = 'chat', context = {} } = {}) {
  const line = chooseLine(run, variants, ctx, from, avoid);
  if (line === null) return null;
  return finishLine(run, kind, styleChat(run, renderText(run, line, ctx), from), { beatId: null, from, ...context });
}

// The same from a hash instead of the rng, for things that must not move the night (NPC comments).
// `skip` moves that many variants on, so the n-th speaker in one place gets the n-th line after the
// first; `taken` are texts already said there, and the next unused variant is used instead.
export function sayLineByHash(run, variants, ctx, from, keys, { skip = 0, taken = [], kind = 'chat' } = {}) {
  const usable = usableLines(run, variants, ctx, from);
  if (!usable.length) return null;
  const start = (hash32(run.state.seed, ...keys) + skip) % usable.length;
  let text = null;
  for (let step = 0; step < usable.length; step++) {
    text = styleChat(run, renderText(run, usable[(start + step) % usable.length], ctx), from);
    if (!taken.includes(text)) break;
  }
  return finishLine(run, kind, text, { beatId: null, from });
}

// A spoken line that is not chat (a reaction's dialogue or thought): no text style, only the writer seam.
export function speakLine(run, kind, variants, ctx, context = {}) {
  const line = chooseLine(run, variants, ctx);
  return line === null ? null : finishLine(run, kind, renderText(run, line, ctx), { beatId: null, ...context });
}
