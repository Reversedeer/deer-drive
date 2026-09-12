import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { open, mkdir, readdir, readFile, rename, stat, unlink } from 'node:fs/promises';

// Daily on-disk event log.
//
// Requirement: split operation records and request logs by day, create a file even for days
// with no activity, and every 7 days roll the finished days into one compressed archive.
//
// Layout:
//   <dataDir>/logs/YYYY-MM-DD.log              one JSON line per event, plus a daily header
//   <dataDir>/logs/archive/YYYY-MM-DD_YYYY-MM-DD.tar.gz   groups of up to 7 consecutive days
//
// Days are UTC-based so the boundary does not move with the host timezone or with DST.
const DAY_MS = 24 * 60 * 60 * 1000;
const dayKey = date => date.toISOString().slice(0, 10);
const dayKeyToUTC = key => Date.parse(`${key}T00:00:00.000Z`);
const isDayKey = name => /^\d{4}-\d{2}-\d{2}\.log$/.test(name);

/** Minimal ustar writer for the handful of small files we archive. */
function tarHeader(name, size) {
  const header = Buffer.alloc(512);
  const nameBytes = Buffer.from(name, 'utf8');
  if (nameBytes.length > 100) throw new Error(`tar name too long: ${name}`);
  nameBytes.copy(header, 0);
  header.write('0000644\0', 100, 8, 'ascii');   // mode
  header.write('0000000\0', 108, 8, 'ascii');   // uid
  header.write('0000000\0', 116, 8, 'ascii');   // gid
  header.write(`${size.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii');
  header.write('00000000000\0', 136, 12, 'ascii'); // mtime
  header.write('        ', 148, 8, 'ascii');       // checksum placeholder
  header.write('0', 156, 1, 'ascii');              // regular file
  header.write('ustar\0', 257, 6, 'ascii');
  header.write('00', 263, 2, 'ascii');
  let sum = 0;
  for (const byte of header) sum += byte;
  header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
  return header;
}

async function createTarGz(dir, files, target) {
  const chunks = [];
  for (const name of files) {
    const content = await readFile(path.join(dir, name));
    chunks.push(tarHeader(name, content.length), content);
    const padding = (512 - (content.length % 512)) % 512;
    if (padding) chunks.push(Buffer.alloc(padding));
  }
  chunks.push(Buffer.alloc(1024)); // end-of-archive marker
  const compressed = gzipSync(Buffer.concat(chunks));
  // Write to a temporary name first so a crash cannot leave a half-written archive.
  const temporary = `${target}.part`;
  const handle = await open(temporary, 'w', 0o600);
  try { await handle.writeFile(compressed); await handle.sync(); } finally { await handle.close(); }
  await rename(temporary, target);
  return compressed.length;
}

export class EventLog {
  constructor(dir, { retainDays = 7, logger = console } = {}) {
    this.dir = path.join(dir, 'logs');
    this.archiveDir = path.join(this.dir, 'archive');
    this.retainDays = retainDays;
    this.logger = logger;
    this.handle = null;
    this.currentDay = null;
    this.tail = Promise.resolve();
    this.archiving = false;
  }

  /** Create the directories and today's file, then archive any groups that are already due. */
  async init() {
    await mkdir(this.archiveDir, { recursive: true });
    await this.ensureDay(dayKey(new Date()));
    await this.archiveDue();
  }

  /** Ensure a file exists for `key`, and open it for appending if it is the current day. */
  async ensureDay(key) {
    await mkdir(this.dir, { recursive: true });
    const file = path.join(this.dir, `${key}.log`);
    let exists = true;
    try { await stat(file); } catch { exists = false; }
    if (!exists) {
      // A day with no activity still gets a file, with a header marking it as empty.
      const handle = await open(file, 'wx', 0o600);
      try { await handle.writeFile(`${JSON.stringify({ at: new Date().toISOString(), day: key, kind: 'day-open', note: 'no events recorded yet' })}\n`); } finally { await handle.close(); }
    }
    if (key !== this.currentDay) {
      if (this.handle) await this.handle.close().catch(() => {});
      this.handle = await open(file, 'a', 0o600);
      this.currentDay = key;
    }
    return file;
  }

  /** Append one event. Rotates the file automatically when the UTC day changes. */
  append(entry) {
    const line = `${JSON.stringify(entry)}\n`;
    this.tail = this.tail
      .then(async () => {
        const key = dayKey(new Date());
        if (key !== this.currentDay) await this.ensureDay(key);
        await this.handle.writeFile(line);
      })
      .catch(error => { this.logger.error('Event log write failed:', error.code || error.message); });
    return this.tail;
  }

  listDayFiles() {
    return readdir(this.dir)
      .then(names => names.filter(isDayKey).sort())
      .catch(() => []);
  }

  /**
   * Archive every finished day older than the retention window, in groups of at most
   * `retainDays`. Anything older than the window is archived even when the group is short,
   * otherwise a partial week would sit on disk indefinitely; the most recent `retainDays`
   * finished days stay as individual .log files.
   */
  async archiveDue() {
    if (this.archiving) return [];
    this.archiving = true;
    const created = [];
    try {
      const cutoff = dayKey(new Date(Date.now() - this.retainDays * DAY_MS));
      const due = (await this.listDayFiles()).filter(name => name.slice(0, 10) < cutoff);
      for (let index = 0; index < due.length; index += this.retainDays) {
        const batch = due.slice(index, index + this.retainDays);
        const from = batch[0].slice(0, 10), to = batch[batch.length - 1].slice(0, 10);
        const target = path.join(this.archiveDir, `${from}_${to}.tar.gz`);
        let already = true;
        try { await stat(target); } catch { already = false; }
        if (!already) {
          try {
            const bytes = await createTarGz(this.dir, batch, target);
            created.push({ archive: path.basename(target), days: batch.length, bytes });
          } catch (error) {
            this.logger.error('Log archive failed:', error.code || error.message);
            continue; // keep the source files so the next run can retry
          }
        }
        for (const name of batch) await unlink(path.join(this.dir, name)).catch(() => {});
        // Give the event loop a chance between groups: gzipSync is synchronous.
        await new Promise(resolve => setTimeout(resolve, 0));
      }
    } finally {
      this.archiving = false;
    }
    return created;
  }

  async close() {
    await this.tail.catch(() => {});
    if (this.handle) { await this.handle.close().catch(() => {}); this.handle = null; this.currentDay = null; }
  }
}

export const LOG_RETAIN_DAYS = 7;
export const dayKeyOf = date => dayKey(date);
export const logDayMs = DAY_MS;
export const logDayToUTC = dayKeyToUTC;
