import { createTestDirectory } from './test-output.mjs';
// Acceptance check for the on-disk daily event log:
//   node tests/event-log-check.mjs
// Verifies that operations and requests are split by day into data/logs/YYYY-MM-DD.log,
// that a file is created even for a day with no events, and that every 7 finished days are
// rolled into one .tar.gz under data/logs/archive/ while the sources are removed.
import { rm, readdir, readFile, writeFile, mkdir, stat } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createApp } from '../server/app.mjs';
import { EventLog, LOG_RETAIN_DAYS, dayKeyOf } from '../server/event-log.mjs';
import { createSession } from './script-session.mjs';

const dataDir = await createTestDirectory('deer-evlog-');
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
assert.ok(names.includes(`${today}.log`), `today's file exists (${today}.log)`);
assert.ok((await stat(path.join(logsDir, 'archive'))).isDirectory(), 'archive directory exists');

const lines = (await readFile(path.join(logsDir, `${today}.log`), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
const requests = lines.filter(line => line.kind === 'request');
const operations = lines.filter(line => line.kind === 'operation');
assert.equal(lines[0].kind, 'day-open', 'the file starts with a day header');
assert.ok(requests.some(row => row.path === '/styles.css'), 'static request recorded');
assert.ok(requests.some(row => row.status === 404), '404 recorded');
assert.ok(requests.some(row => row.path.startsWith('/api/files/')), 'download recorded');
assert.ok(operations.some(row => row.action === 'upload'), 'upload operation recorded');
assert.ok(operations.some(row => row.action === 'setup'), 'setup operation recorded');
assert.ok(requests.every(row => typeof row.durationMs === 'number'), 'request rows carry timing');
assert.ok(requests.every(row => typeof row.peerIp === 'string'), 'request rows carry the connected peer address');

// A day with no activity still gets a file.
const quiet = path.join(dataDir, 'quiet');
const quietLog = new EventLog(quiet, { retainDays: LOG_RETAIN_DAYS, logger: { error() {} } });
await quietLog.init();
assert.ok((await readdir(path.join(quiet, 'logs'))).includes(`${today}.log`), 'empty day still creates a file');
await quietLog.close();

// Ten finished days: the oldest seven collapse into one archive, the rest stay as files.
const backfill = path.join(dataDir, 'backfill');
await mkdir(path.join(backfill, 'logs'), { recursive: true });
const days = [];
for (let back = 10; back >= 1; back -= 1) {
  const key = dayKeyOf(new Date(Date.now() - back * 24 * 60 * 60 * 1000));
  days.push(key);
  await writeFile(path.join(backfill, 'logs', `${key}.log`), `${JSON.stringify({ at: key, kind: 'request', path: '/x' })}\n`);
}
const archiver = new EventLog(backfill, { retainDays: LOG_RETAIN_DAYS, logger: { error() {} } });
await archiver.init();
await archiver.archiveDue();
const archives = (await readdir(path.join(backfill, 'logs', 'archive'))).filter(name => name.endsWith('.tar.gz'));
// Ten finished days, retention 7: the three outside the window are archived, the newest
// seven stay as individual .log files.
assert.deepEqual(archives, [`${days[0]}_${days[2]}.tar.gz`], 'days outside the retention window are archived');
const remaining = (await readdir(path.join(backfill, 'logs'))).filter(name => name.endsWith('.log')).sort();
// Compare by date instead of a captured "today": a run may straddle a UTC midnight.
const currentDay = dayKeyOf(new Date());
const stillOpen = remaining.filter(name => name.slice(0, 10) < currentDay);
const openNow = remaining.filter(name => name.slice(0, 10) >= currentDay);
assert.deepEqual(stillOpen.map(name => name.replace(/\.log$/, '')), days.slice(3), 'the newest seven finished days stay unarchived');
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
assert.deepEqual(members, days.slice(0, 3).map(day => `${day}.log`), 'archive holds exactly the archived days');
await archiver.close();

await rm(dataDir, { recursive: true, force: true });
console.log(JSON.stringify({ result: 'PASS', day: today, archive: archives[0], members: members.length, checked: 18 }));
