// Turning templates into finished lines: slots, the sender's text style, and the writer seam.
import { hash32, pickOne } from './rng.mjs';
import { propOf, resolveRef, venueOf } from './people.mjs';
import { reportIssue } from './run.mjs';

const SLOT = /\{([^{}]*)\}/g;
const PERSON = /^([a-z][a-z0-9_]*)(?:('s)|\.([a-z][a-z0-9_]*))?$/;
const EMOJI = ['😂', '😭', '💀', '🔥', '🙃', '🫠', '😅', '🤝'];

// Nothing that looks like a slot may reach a player, whatever the content did.
export const scrub = (text) => String(text).replace(/[{}]/g, '').replace(/ {2,}/g, ' ').trim();

// ctx: { beatId, roles: { slot: id }, venueId, memory, spot, extra: { name: text } }
// {a} a first name, {a's} possessive, {a.full} the disambiguated label, {a.<key>} a prop set tonight.
export function renderText(run, template, ctx = {}) {
  return scrub(String(template).replace(SLOT, (_, token) => slotValue(run, ctx, token.trim())));
}

function slotValue(run, ctx, token) {
  if (ctx.extra && Object.hasOwn(ctx.extra, token)) return ctx.extra[token];
  if (token === 'venue') return venueFor(run, ctx)?.name ?? missing(run, ctx, token);
  if (token === 'spot') return spotFor(run, ctx) ?? missing(run, ctx, token);
  if (token === 'memory') return ctx.memory ?? missing(run, ctx, token);
  if (token === 'pet.kind') return run.eng.cast.petKind;
  const m = PERSON.exec(token);
  const id = m && resolveRef(run, ctx, m[1]);
  if (!id) return missing(run, ctx, token);
  const { cast } = run.eng;
  if (m[3] === 'full') return cast.fullName(id);
  if (m[3]) return propOf(run, id, m[3]) ?? missing(run, ctx, token);
  return m[2] ? `${cast.firstName(id)}'s` : cast.firstName(id);
}

function missing(run, ctx, token) {
  reportIssue(run, { kind: 'unresolved_slot', slot: token, beatId: ctx.beatId ?? null });
  return '';
}

const venueFor = (run, ctx) => run.eng.index.venues[ctx.venueId] ?? venueOf(run);

// One spot per beat: every {spot} in the same beat names the same place.
function spotFor(run, ctx) {
  if (!ctx.spot) ctx.spot = pickOne(run.state, venueFor(run, ctx)?.spots ?? []);
  return ctx.spot;
}

// Chat is written plain (lowercase, no full stop); the sender's habit is applied here.
// The variation comes from a hash of the line, not the rng, so it never shifts the night.
export function styleChat(run, text, from) {
  const key = hash32(run.state.seed, 'style', from, text);
  switch (run.state.chars[from]?.textStyle) {
    case 'lower': return text.toLowerCase();
    case 'proper': return properCase(text);
    case 'caps': return text.toUpperCase();
    case 'emoji': return `${text} ${EMOJI[key % EMOJI.length]}`;
    case 'dry': return closed(text);
    case 'stretch': return text.replace(/([a-z])([^a-z]*)$/i, (_, letter, tail) => letter.repeat(3 + (key % 3)) + tail);
    default: return text;
  }
}

const closed = (text) => (/[a-z0-9)]$/i.test(text) ? `${text}.` : text);

function properCase(text) {
  const sentences = text.replace(/(^|[.!?]\s+)([a-z])/g, (_, lead, letter) => lead + letter.toUpperCase());
  return closed(sentences.replace(/\bi\b(?=$|[\s',.!?])/g, 'I'));
}

// The writer seam: rewrite(kind, text, context) may reword a finished line. A bad answer is ignored.
export function finishLine(run, kind, text, context) {
  const { rewrite } = run.eng;
  if (!rewrite) return text;
  const out = rewrite(kind, text, context);
  return typeof out === 'string' && scrub(out) ? scrub(out) : text;
}

export function renderLine(run, kind, template, ctx, context = {}) {
  return finishLine(run, kind, renderText(run, template, ctx), { beatId: ctx?.beatId ?? null, ...context });
}

export function renderChat(run, template, ctx, from, context = {}) {
  const text = styleChat(run, renderText(run, template, ctx), from);
  return finishLine(run, 'chat', text, { beatId: ctx?.beatId ?? null, from, ...context });
}

// One variant from a table of lines (content.lines), by the rng.
export const pickLine = (run, variants) => pickOne(run.state, Array.isArray(variants) ? variants : [variants]);
