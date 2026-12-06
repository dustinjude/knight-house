// Raising a ripple event. The beat that answers it is chosen when it is played (see beats.mjs):
// during a night it is the next beat; outside one it plays before the call returns.
import { emit, logLine } from './run.mjs';

// `about` ({ a, b }) names the two people a ripple is about, so the answering beat can be about them.
export function raiseRipple(run, tag, reason, about = null) {
  emit(run, { type: 'ripple', tag, reason });
  logLine(run, 'ripple', `${tag}: ${reason}`);
  const sc = run.state.scenario;
  if (sc) {
    sc.ripples.push({ tag, about });
    (sc.raised ??= {})[tag] = true; // every tag this night has seen, however it was raised
  } else if (!run.ripples.some((pending) => pending.tag === tag)) run.ripples.push({ tag, about });
}

// Automatic ripples fire once a night; outside a night, once a call.
export function raiseOnce(run, tag, reason, about = null) {
  const once = run.state.scenario?.once ?? run.once;
  if (once[tag]) return false;
  once[tag] = true;
  raiseRipple(run, tag, reason, about);
  return true;
}
