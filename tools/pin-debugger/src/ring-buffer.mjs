// Rolling time window over a stream of entries. Each entry carries `rt`, the time the harness
// received it (ms). Eviction is relative to the newest entry, not the wall clock, so when the
// game pauses (and stops sending) the last 30 seconds before the pause stay intact.
export class RingBuffer {
  constructor(windowMs = 30000) {
    this.windowMs = windowMs;
    this.items = [];
  }

  push(item) {
    this.items.push(item);
    const cutoff = item.rt - this.windowMs;
    let drop = 0;
    while (drop < this.items.length && this.items[drop].rt < cutoff) drop++;
    if (drop) this.items.splice(0, drop);
  }

  snapshot() { return this.items.slice(); }

  stats() {
    const n = this.items.length;
    let samples = 0;
    let frames = 0;
    for (const it of this.items) { if (it.type === 'sample') samples++; else if (it.type === 'frame') frames++; }
    return { seconds: n ? (this.items[n - 1].rt - this.items[0].rt) / 1000 : 0, windowSeconds: this.windowMs / 1000, samples, frames };
  }
}
