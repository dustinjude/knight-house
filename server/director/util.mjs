export const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
export const clamp100 = (n) => clamp(Math.round(n), 0, 100);
export const clampAbs = (n, limit) => clamp(n, -limit, limit);
export const inRange = (n, range) => n >= range[0] && n <= range[1];
export const unique = (list) => [...new Set(list)];
export const clone = (value) => JSON.parse(JSON.stringify(value));
export const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

// Typed text, trimmed and cut at `max` characters. A character is a code point, so an emoji is never
// cut in half (a UTF-16 cut can leave a lone surrogate, which no UTF-8 writer keeps).
export function cutText(text, max) {
  const body = text.trim();
  return body.length <= max ? body : Array.from(body).slice(0, max).join('');
}

export function asArray(value) {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

// Highest score first; ties keep their original order.
export function sortedBy(list, score, order = 'max') {
  const sign = order === 'min' ? 1 : -1;
  return list
    .map((item, index) => ({ item, index, score: score(item) }))
    .sort((x, y) => sign * (x.score - y.score) || x.index - y.index)
    .map((entry) => entry.item);
}
