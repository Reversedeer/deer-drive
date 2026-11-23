import { createTestDirectory, getTestRunDirectory } from './test-output.mjs';
// Slow acceptance check, separate from npm test: 16 MiB, 8 ranges, 256 KiB/s for ~64 seconds.
import { createApp } from '../server/app.mjs';
import { createSession } from './script-session.mjs';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { performance } from 'node:perf_hooks';

const dataDir = await createTestDirectory('deer-benchmark-');
const app = await createApp({ dataDir, setupToken: 'benchmark-only-token-long', minFreeBytes: 0, requireMfa: false });
await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${app.server.address().port}`;
try {
  const admin = createSession(base);
  await admin.setup('benchmark-only-token-long', 'admin', `A1!${randomBytes(24).toString('hex')}`);
  const content = randomBytes(16 * 1024 ** 2);
  const sourceHash = createHash('sha256').update(content).digest('hex');
  const file = await admin.upload({ name: 'benchmark.bin', content });
  assert.equal(file.sha256, sourceHash);
  const password = `A1!${randomBytes(24).toString('hex')}`;
  await admin.json('/api/admin/users', { method: 'POST', body: { username: 'benchmark', password, role: 'user', downloadRate: 256 * 1024, maxConnections: 8 } });
  const user = createSession(base);
  await user.login('benchmark', password);
  const start = performance.now();
  const pieces = await Promise.all(Array.from({ length: 8 }, async (_, i) => {
    const startByte = i * content.length / 8, end = (i + 1) * content.length / 8 - 1;
    const response = await user.fetch(`/api/files/${file.id}/download`, { headers: { Range: `bytes=${startByte}-${end}` } });
    assert.equal(response.status, 206); return Buffer.from(await response.arrayBuffer());
  }));
  const seconds = (performance.now() - start) / 1000;
  const rebuilt = Buffer.concat(pieces);
  assert.equal(createHash('sha256').update(rebuilt).digest('hex'), sourceHash);
  const bytesPerSecond = rebuilt.length / seconds;
  assert.ok(seconds >= 60, `test must observe at least 60 seconds, got ${seconds}`);
  assert.ok(bytesPerSecond <= 256 * 1024 * 1.1, 'aggregate limit exceeded');
  assert.ok(bytesPerSecond >= 256 * 1024 * .75, 'unexpectedly low throughput');
  console.log(JSON.stringify({ result: 'PASS', bytes: rebuilt.length, parallelConnections: 8, seconds: Number(seconds.toFixed(2)), KiBPerSecond: Number((bytesPerSecond / 1024).toFixed(2)), limitKiBPerSecond: 256, sha256: sourceHash }));
} finally {
  await app.close();
  assert.ok(path.dirname(dataDir) === await getTestRunDirectory() && path.basename(dataDir).startsWith('deer-benchmark-'));
  await rm(dataDir, { recursive: true, force: true });
}
