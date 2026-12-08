import { createTestDirectory } from './test-output.mjs';
// Acceptance check for the on-disk daily event log:
//   node tests/event-log-check.mjs
// Verifies that operations and requests are split by day into data/logs/YYYY-MM-DD.jsonl,
// that quiet days create no log file, and that every 7 finished days are
// rolled into one .tar.gz under data/logs/archive/ while the sources are removed.
import { rm, readdir, readFile, writeFile, mkdir, stat } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createApp } from '../server/app.mjs';
import { EventLog, LOG_RETAIN_DAYS, dayKeyOf, logDayToUTC } from '../server/event-log.mjs';
import { openDatabase } from '../server/db.mjs';
import { createSession } from './script-session.mjs';

const dataDir = await createTestDirectory('deer-evlog-');
const beforeMidnight = '2026-12-07T15:59:59.999Z';
const midnight = '2026-12-07T16:00:00.000Z';
assert.equal(dayKeyOf(new Date(beforeMidnight)), '2026-12-07');
assert.equal(dayKeyOf(new Date(midnight)), '2026-12-08');
assert.equal(logDayToUTC('2026-12-08'), Date.parse(midnight));

const legacyDatabase = path.join(dataDir, 'legacy-requests.sqlite');
const legacy = openDatabase(legacyDatabase);
try {
  legacy.exec(`ALTER TABLE request_logs RENAME COLUMN beijingDay TO logDay;
    DROP INDEX request_logs_beijing_day_id;
    CREATE INDEX request_logs_day_id ON request_logs(logDay,id)`);
  const insert = legacy.prepare("INSERT INTO request_logs(method,path,status,createdAt,logDay) VALUES('GET','/test',200,?,'2026-12-07')");
  insert.run(beforeMidnight);
  insert.run(midnight);
} finally { legacy.close(); }
const migrated = openDatabase(legacyDatabase);
try {
  const rows = migrated.prepare('SELECT createdAt,beijingDay FROM request_logs ORDER BY id').all();
  assert.deepEqual(rows.map(row => [row.createdAt, row.beijingDay]), [[beforeMidnight, '2026-12-07'], [midnight, '2026-12-08']]);
} finally { migrated.close(); }

const app = await createApp({ dataDir, setupToken: 'event-log-check-long', minFreeBytes: 0, requireMfa: false });
await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${app.server.address().port}`;
try {
  const admin = createSession(base);
  await admin.setup('event-log-check-long', 'evadmin', 'Event-log-check-123');
  const file = await admin.upload({ name: 'ev.bin', visibility: 'public', content: Buffer.alloc(1024, 1) });
  await admin.fetch(`/api/files/${file.id}/download`).then(response => response.arrayBuffer());
  await (await fetch(`${base}/styles.css`)).arrayBuffer();
  await (await fetch(`${base}/nope.txt`)).arrayBuffer();
} finally {
  await app.close();
}

const logsDir = path.join(dataDir, 'logs');
const today = dayKeyOf(new Date());
const names = await readdir(logsDir);
assert.ok(names.includes(`${today}.jsonl`), `today's file exists (${today}.jsonl)`);
assert.ok((await stat(path.join(logsDir, 'archive'))).isDirectory(), 'archive directory exists');

const lines = (await readFile(path.join(logsDir, `${today}.jsonl`), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
const requests = lines.filter(line => Number.isInteger(line.status));
const operations = lines.filter(line => line.kind === 'operation');
assert.equal(lines.some(row => row.kind === 'day-open'), false, 'daily logs contain only actual events');
assert.ok(requests.some(row => row.path === '/styles.css'), 'static request recorded');
assert.ok(requests.some(row => row.status === 404), '404 recorded');
assert.ok(requests.some(row => row.path.startsWith('/api/files/')), 'download recorded');
assert.ok(operations.some(row => row.action === 'upload'), 'upload operation recorded');
assert.ok(operations.some(row => row.action === 'setup'), 'setup operation recorded');
assert.ok(requests.every(row => typeof row.request_time === 'number'), 'request rows carry timing');
assert.ok(requests.every(row => row.start_date.endsWith('+08:00')), 'request timestamps include the Beijing offset');
assert.deepEqual(Object.keys(requests[0]), ['start_date', 'username', 'ip', 'method', 'request_id', 'path', 'status', 'request_time']);

// Startup and maintenance on a quiet day do not create a log file.
const quiet = path.join(dataDir, 'quiet');
const quietLog = new EventLog(quiet, { retainDays: LOG_RETAIN_DAYS, logger: { error() {} } });
await quietLog.init();
await quietLog.maintain();
assert.deepEqual(await readdir(path.join(quiet, 'logs')), ['archive']);
await quietLog.close();

const volumeDir = path.join(dataDir, 'volumes');
let volumeLog = new EventLog(volumeDir, { requestLogLimit: 2 });
await volumeLog.init();
await volumeLog.append({ status: 200, path: '/one' });
await volumeLog.append({ kind: 'operation' });
await volumeLog.append({ status: 200, path: '/two' });
await volumeLog.close();
volumeLog = new EventLog(volumeDir, { requestLogLimit: 2 });
await volumeLog.init();
await volumeLog.append({ status: 200, path: '/three' });
await volumeLog.close();
const volumeFiles = path.join(volumeDir, 'logs');
const firstVolume = gunzipSync(await readFile(path.join(volumeFiles, `${today}.1.jsonl.gz`))).toString();
assert.deepEqual(firstVolume.trim().split('\n').map(JSON.parse).filter(row => Number.isInteger(row.status)).map(row => row.path), ['/one', '/two']);
assert.match(await readFile(path.join(volumeFiles, `${today}.jsonl`), 'utf8'), /\/three/);

// Ten finished days: the first seven form one archive, including numbered volumes.
const backfill = path.join(dataDir, 'backfill');
await mkdir(path.join(backfill, 'logs'), { recursive: true });
const days = [];
for (let back = 10; back >= 1; back -= 1) {
  const key = dayKeyOf(new Date(Date.now() - back * 24 * 60 * 60 * 1000));
  days.push(key);
  await writeFile(path.join(backfill, 'logs', `${key}.log`), `${JSON.stringify({ at: key, kind: 'request', path: '/x' })}\n`);
}
const extraVolume = `${days[0]}.1.jsonl.gz`;
await writeFile(path.join(backfill, 'logs', extraVolume), await readFile(path.join(volumeFiles, `${today}.1.jsonl.gz`)));
const archiver = new EventLog(backfill, { retainDays: LOG_RETAIN_DAYS });
await archiver.init();
await archiver.archiveDue();
const archives = (await readdir(path.join(backfill, 'logs', 'archive'))).filter(name => name.endsWith('.tar.gz'));
assert.deepEqual(archives, [`${days[0]}_${days[6]}.tar.gz`], 'the completed seven-day period is archived together');
const remaining = (await readdir(path.join(backfill, 'logs'))).filter(name => /\.(?:jsonl|log)$/.test(name)).sort();
// Compare by date instead of a captured "today": a run may straddle midnight in Beijing.
const currentDay = dayKeyOf(new Date());
const stillOpen = remaining.filter(name => name.slice(0, 10) < currentDay);
const openNow = remaining.filter(name => name.slice(0, 10) >= currentDay);
assert.deepEqual(stillOpen.map(name => name.replace(/\.log$/, '')), days.slice(7), 'the current period stays unarchived');
assert.ok(openNow.length <= 1, 'the current day stays open and is never archived');
assert.equal(archiver.retainDays, LOG_RETAIN_DAYS);

// The archive must be a real tar.gz whose members can be read back.
const tar = gunzipSync(await readFile(path.join(backfill, 'logs', 'archive', archives[0])));
const members = [];
for (let offset = 0; offset + 512 <= tar.length;) {
  const header = tar.subarray(offset, offset + 512);
  if (header.every(byte => byte === 0)) break;
  members.push(header.subarray(0, 100).toString('utf8').replace(/\0.*$/, ''));
  const size = parseInt(header.subarray(124, 136).toString('ascii').replace(/\0.*$/, '').trim(), 8);
  offset += 512 + Math.ceil(size / 512) * 512;
}
assert.deepEqual(members, [extraVolume, ...days.slice(0, 7).map(day => `${day}.log`)], 'archive holds the day files and numbered volume');
await archiver.close();

await rm(dataDir, { recursive: true, force: true });
console.log(JSON.stringify({ result: 'PASS', day: today, archive: archives[0], members: members.length, checked: 18 }));
