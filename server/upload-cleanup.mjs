import { unlink } from 'node:fs/promises';

// Only unreferenced upload artifacts enter this queue. Startup scans rediscover any
// leftovers after a restart, so retry state does not need a second persistent store.
export class UploadCleanup {
  constructor(remove = unlink, report = console.error) {
    this.unlink = remove;
    this.report = report;
    this.pending = new Set();
  }
  async remove(filename) {
    try {
      await this.unlink(filename);
      this.pending.delete(filename);
    } catch (error) {
      if (error.code === 'ENOENT') this.pending.delete(filename);
      else {
        this.pending.add(filename);
        this.report('Upload cleanup failed; queued for retry:', filename, error.code || error.message);
      }
    }
  }
  async retry() {
    for (const filename of [...this.pending]) await this.remove(filename);
  }
}
