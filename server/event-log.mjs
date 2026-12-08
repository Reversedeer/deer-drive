import path from 'node:path';
import { createGzip } from 'node:zlib';
import { createReadStream, createWriteStream } from 'node:fs';
import { open, mkdir, readdir, rename, stat, unlink } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { pipeline } from 'node:stream/promises';
import { beijingDay as dayKey } from '../public/shared/request-log-time.js';

// Daily on-disk event log.
//
// Layout:
//   <dataDir>/logs/YYYY-MM-DD.jsonl             one JSON line per event
//   <dataDir>/logs/YYYY-MM-DD.1.jsonl.gz        first completed volume of a busy day
//   <dataDir>/logs/archive/YYYY-MM-DD_YYYY-MM-DD.tar.gz   completed seven-day periods
//
// Beijing calendar days are independent of the server's local timezone.
const DAY_MS = 24 * 60 * 60 * 1000;
const dayKeyToUTC = key => Date.parse(`${key}T00:00:00.000+08:00`);
const logFilePattern = /^(\d{4}-\d{2}-\d{2})(?:\.(\d+))?\.(?:jsonl|log)(?:\.gz)?$/;
const isRequest = entry => Number.isInteger(entry?.status);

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

async function* tarContents(dir, files) {
  for (const name of files) {
    const file = path.join(dir, name);
    const { size } = await stat(file);
    yield tarHeader(name, size);
    yield* createReadStream(file);
    const padding = (512 - (size % 512)) % 512;
    if (padding) yield Buffer.alloc(padding);
  }
  yield Buffer.alloc(1024);
}

async function compress(source, target) {
  // Write to a temporary name first so a crash cannot leave a half-written archive.
  const temporary = `${target}.part`;
  await pipeline(source, createGzip(), createWriteStream(temporary, { mode: 0o600, flush: true }));
  await rename(temporary, target);
}

async function countRequests(file) {
  const lines = createInterface({ input: createReadStream(file), crlfDelay: Infinity });
  let count = 0;
  for await (const line of lines) {
    try { if (isRequest(JSON.parse(line))) count++; }
    catch { /* A partially written line cannot be counted as a request. */ }
  }
  return count;
}

export class EventLog {
  constructor(dir, { retainDays = LOG_RETAIN_DAYS, requestLogLimit = 0, logger = console } = {}) {
    this.dir = path.join(dir, 'logs');
    this.archiveDir = path.join(this.dir, 'archive');
    this.retainDays = retainDays;
    this.requestLogLimit = requestLogLimit;
    this.logger = logger;
    this.handle = null;
    this.currentDay = null;
    this.tail = Promise.resolve();
    this.requestCount = 0;
    this.nextVolume = 1;
  }

  /** Create the directories and archive any groups that are already due. */
  async init() {
    await mkdir(this.archiveDir, { recursive: true });
    await this.archiveDue();
  }

  /** Open the file on the first append for this day. */
  async ensureDay(key) {
    if (key === this.currentDay && this.handle) return;
    if (this.handle) await this.handle.close();
    this.handle = null;
    this.nextVolume = 1;
    for (const name of await readdir(this.dir)) {
      const match = logFilePattern.exec(name);
      if (match?.[1] === key && match[2]) this.nextVolume = Math.max(this.nextVolume, Number(match[2]) + 1);
    }
    const file = path.join(this.dir, `${key}.jsonl`);
    const handle = await open(file, 'a', 0o600);
    try {
      this.requestCount = this.requestLogLimit && (await handle.stat()).size ? await countRequests(file) : 0;
    } catch (error) {
      await handle.close();
      throw error;
    }
    this.handle = handle;
    this.currentDay = key;
  }

  async rotateVolume(key) {
    const file = path.join(this.dir, `${key}.jsonl`);
    const volume = path.join(this.dir, `${key}.${this.nextVolume}.jsonl`);
    await this.handle.close();
    this.handle = null;
    try {
      await rename(file, volume);
    } finally {
      await this.ensureDay(key);
    }
    await this.compressVolume(volume);
  }

  async compressVolume(file) {
    try {
      await compress(createReadStream(file), `${file}.gz`);
      await unlink(file);
    } catch (error) {
      this.logger.error('Log volume compression failed:', error.code || error.message);
    }
  }

  /** Append one event. Rotates at Beijing midnight. */
  append(entry, key = dayKey(new Date())) {
    const line = `${JSON.stringify(entry)}\n`;
    this.tail = this.tail
      .then(async () => {
        if (key !== this.currentDay || !this.handle) await this.ensureDay(key);
        const request = isRequest(entry);
        if (request && this.requestLogLimit && this.requestCount >= this.requestLogLimit) await this.rotateVolume(key);
        await this.handle.writeFile(line);
        if (request) this.requestCount++;
      })
      .catch(error => { this.logger.error('Event log write failed:', error.code || error.message); });
    return this.tail;
  }

  maintain() {
    const key = dayKey(new Date());
    this.tail = this.tail.then(async () => {
      if (this.handle && key !== this.currentDay) {
        await this.handle.close();
        this.handle = null;
        this.currentDay = null;
      }
      await this.archiveDue(key);
    }).catch(error => { this.logger.error('Event log maintenance failed:', error.code || error.message); });
    return this.tail;
  }

  /**
   * Archive a complete period once its final Beijing day ends. Days when the app was
   * offline can be absent from the archive without changing the named date range.
   */
  async archiveDue(today = dayKey(new Date())) {
    const created = [];
    const names = (await readdir(this.dir)).filter(name => logFilePattern.test(name)).sort();
    for (const name of names.filter(name => /\.\d+\.(?:jsonl|log)$/.test(name))) {
      await this.compressVolume(path.join(this.dir, name));
    }
    const pending = (await readdir(this.dir)).filter(name => logFilePattern.test(name)).sort();
    const archives = new Set(await readdir(this.archiveDir));
    let index = 0;
    while (index < pending.length) {
      const from = pending[index].slice(0, 10);
      const to = dayKey(new Date(dayKeyToUTC(from) + (this.retainDays - 1) * DAY_MS));
      if (to >= today) break;
      const start = index;
      while (index < pending.length && pending[index].slice(0, 10) <= to) index++;
      const batch = pending.slice(start, index);
      const base = `${from}_${to}`;
      let name = `${base}.tar.gz`;
      for (let retry = 2; archives.has(name); retry++) name = `${base}.${retry}.tar.gz`;
      try {
        await compress(tarContents(this.dir, batch), path.join(this.archiveDir, name));
        created.push(name);
        for (const member of batch) await unlink(path.join(this.dir, member));
      } catch (error) {
        this.logger.error('Log archive failed:', error.code || error.message);
      }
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
