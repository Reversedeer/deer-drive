import { performance } from 'node:perf_hooks';

export const CHUNK_SIZE = 16 * 1024;

// One shared queue per account and direction, across sessions, files and Range requests.
// ponytail: single process only; multiple replicas require a shared bandwidth scheduler.
export class BandwidthLimiter {
  constructor() { this.groups = new Map(); }

  consume(key, size, getRate, signal) {
    if (signal.aborted) return Promise.reject(signal.reason);
    if (getRate() === 0) return Promise.resolve();
    let group = this.groups.get(key);
    if (!group) {
      group = { tokens: 0, last: performance.now(), queue: [], timer: null };
      this.groups.set(key, group);
    }
    return new Promise((resolve, reject) => {
      const entry = { size, resolve, reject, getRate, signal };
      entry.abort = () => {
        const index = group.queue.indexOf(entry);
        if (index !== -1) group.queue.splice(index, 1);
        reject(signal.reason);
        if (!group.queue.length) { clearTimeout(group.timer); group.timer = null; }
      };
      signal.addEventListener('abort', entry.abort, { once: true });
      group.queue.push(entry);
      if (!group.timer) this.tick(group);
    });
  }

  tick(group) {
    group.timer = null;
    const now = performance.now();
    const rate = group.queue[0]?.getRate() ?? 0;
    // At most one chunk or 100 ms of burst credit, regardless of connection count.
    group.tokens = Math.min(Math.max(CHUNK_SIZE, rate / 10), group.tokens + (now - group.last) * rate / 1000);
    group.last = now;
    while (group.queue.length) {
      const entry = group.queue[0];
      if (rate !== 0 && group.tokens < entry.size) break;
      group.queue.shift();
      if (rate) group.tokens -= entry.size;
      entry.signal.removeEventListener('abort', entry.abort);
      entry.resolve();
    }
    if (group.queue.length) {
      const wait = Math.max(1, Math.min(100, Math.ceil((group.queue[0].size - group.tokens) / rate * 1000)));
      group.timer = setTimeout(() => this.tick(group), wait);
    }
  }

  close() {
    for (const group of this.groups.values()) {
      clearTimeout(group.timer);
      for (const entry of group.queue) {
        entry.signal.removeEventListener('abort', entry.abort);
        entry.reject(new Error('Service stopping'));
      }
    }
    this.groups.clear();
  }
}
