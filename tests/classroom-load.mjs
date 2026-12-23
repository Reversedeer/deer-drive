import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { createApp } from '../server/app.mjs';
import { hashPassword, openDatabase } from '../server/db.mjs';
import { createSession } from './script-session.mjs';
import { createTestDirectory } from './test-output.mjs';

const dataDir = await createTestDirectory('classroom-');
const password = 'A1!' + randomBytes(24).toString('hex');
const encoded = await hashPassword(password);
const db = openDatabase(path.join(dataDir, 'deer-drive.sqlite'));
try {
  const insert = db.prepare("INSERT INTO users(id,username,password,role,downloadRate,createdAt) VALUES(?,?,?,'user',0,?)");
  for (let i = 0; i < 50; i++) insert.run(randomUUID(), 'student' + i, encoded, new Date().toISOString());
} finally {
  db.close();
}
const ip = '192.0.2.10';
const app = await createApp({
  dataDir, requireMfa: false, minFreeBytes: 0,
  trustedProxies: '127.0.0.1', globalDownloadRate: 12500000,
});
await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
const base = 'http://127.0.0.1:' + app.server.address().port;
try {
  const users = Array.from({ length: 50 }, (_, i) => ({
    name: 'student' + i, session: createSession(base, ip, i),
  }));
  const loginStart = performance.now();
  await Promise.all(users.map(({ session, name }) => session.login(name, password)));
  console.log('50 logins (ms)', Math.round(performance.now() - loginStart));
  const extra = await users[0].session.fetch('/api/auth/session');
  assert.equal(extra.status, 429);
  const challenge = await users[0].session.fetch('/api/auth/credential-challenge');
  assert.equal(challenge.status, 429);
  console.log('51st auth page and challenge correctly rate limited');
  if (!process.argv.includes('--login-only')) {
    const content = randomBytes(960 * 1024);
    const file = await users[0].session.upload({ name: 'class.bin', content });
    const start = performance.now();
    let active = 0, peak = 0;
    const times = await Promise.all(users.map(async ({ session }) => {
      const response = await session.fetch('/api/files/' + file.id + '/download', { signal: AbortSignal.timeout(20000) });
      assert.equal(response.status, 200);
      peak = Math.max(peak, ++active);
      assert.ok(content.equals(Buffer.from(await response.arrayBuffer())));
      active--;
      return performance.now() - start;
    }));
    times.sort((a, b) => a - b);
    console.log({ peak, Mbps: content.length * users.length * 8 / times.at(-1) / 1000,
      completionMs: [times[0], times[24], times[47], times[49]].map(Math.round) });
    assert.equal(peak, users.length);
  }
} finally {
  await app.close();
  assert.ok(path.basename(dataDir).startsWith('classroom-'));
  await rm(dataDir, { recursive: true, force: true });
}
