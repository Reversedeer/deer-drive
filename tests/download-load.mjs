import { createTestDirectory, getTestRunDirectory } from './test-output.mjs';
import { createApp } from '../server/app.mjs';
import { createSession } from './script-session.mjs';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

const MiB = 1024 ** 2;
const content = randomBytes(2 * MiB);
const password = () => 'A1!' + randomBytes(24).toString('hex');

// Loopback only. Two uploads and 82 downloads total 168 MiB per run.
for (const globalDownloadRate of [12500000, 0]) {
  const dataDir = await createTestDirectory('download-load-');
  const setupToken = randomBytes(24).toString('hex');
  const app = await createApp({ dataDir, setupToken, minFreeBytes: 0, requireMfa: false, globalDownloadRate });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + app.server.address().port;
  try {
    const admin = createSession(base);
    await admin.setup(setupToken, 'admin', password());
    const file = await admin.upload({ name: 'load.bin', content });
    const users = [];
    for (let i = 0; i < 4; i++) {
      const credentials = { username: 'reader' + i, password: password() };
      const { response } = await admin.json('/api/admin/users', {
        method: 'POST', body: { ...credentials, role: 'user', downloadRate: 0, maxConnections: 8 },
      });
      assert.equal(response.status, 201);
      const user = createSession(base);
      await user.login(credentials.username, credentials.password);
      users.push(user);
    }
    for (const concurrency of [1, 8, 32]) {
      const start = performance.now();
      const cpu = process.cpuUsage();
      const times = await Promise.all(Array.from({ length: concurrency }, async (_, i) => {
        const response = await users[i % users.length].fetch('/api/files/' + file.id + '/download', {
          signal: AbortSignal.timeout(30000),
        });
        assert.equal(response.status, 200);
        let offset = 0;
        for await (const chunk of response.body) {
          assert.ok(content.subarray(offset, offset + chunk.length).equals(chunk));
          offset += chunk.length;
        }
        assert.equal(offset, content.length);
        return performance.now() - start;
      }));
      const elapsed = performance.now() - start;
      const usage = process.cpuUsage(cpu);
      times.sort((a, b) => a - b);
      console.log({
        globalDownloadRate, concurrency, MiBps: +(content.length / MiB * concurrency * 1000 / elapsed).toFixed(2),
        cpuMs: Math.round((usage.user + usage.system) / 1000),
        completionMs: [times[0], times[Math.ceil(concurrency * .95) - 1], times.at(-1)].map(Math.round),
      });
    }
  } finally {
    await app.close();
    assert.equal(path.dirname(dataDir), await getTestRunDirectory());
    assert.ok(path.basename(dataDir).startsWith('download-load-'));
    await rm(dataDir, { recursive: true, force: true });
  }
}
