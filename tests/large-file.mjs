import { createTestDirectory, getTestRunDirectory } from './test-output.mjs';
import { createApp } from '../server/app.mjs';
import { createSession } from './script-session.mjs';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';

const dataDir = await createTestDirectory('deer-large-');
const app = await createApp({ dataDir, setupToken: 'large-file-only-token', minFreeBytes: 0, requireMfa: false });
await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${app.server.address().port}`;
const size = 256 * 1024 ** 2;
try {
  const admin = createSession(base);
  await admin.setup('large-file-only-token', 'large-admin', `A1!${randomBytes(24).toString('hex')}`);
  const piece = randomBytes(65536), sourceHash = createHash('sha256');
  let peakRSS = 0;
  const monitor = setInterval(() => { peakRSS = Math.max(peakRSS, process.memoryUsage().rss); }, 10);
  try {
    // Streamed multipart instead of an in-memory FormData: a 256 MiB Blob would dominate
    // the RSS figure this test records. Boundaries mirror what browsers send.
    const boundary = `----DeerDriveLarge${randomBytes(8).toString('hex')}`;
    const preamble = Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="256MiB.bin"\r\n` +
      `Content-Type: application/octet-stream\r\n\r\n`,
    );
    const epilogue = Buffer.from(`\r\n--${boundary}--\r\n`);
    let remaining = size;
    const body = Readable.from((async function* () {
      yield preamble;
      while (remaining > 0) {
        const chunk = remaining >= piece.length ? piece : piece.subarray(0, remaining);
        remaining -= chunk.length;
        sourceHash.update(chunk);
        yield chunk;
      }
      yield epilogue;
    })());
    const upload = await admin.fetch(`/api/files?${new URLSearchParams({ name: '256MiB.bin', visibility: 'public' })}`, {
      method: 'POST',
      headers: {
        'content-type': `multipart/form-data; boundary=${boundary}`,
        // No Content-Length: the streamed body is chunked, and the server independently
        // checks the real byte count against this declared size (app.mjs upload()).
        'x-file-size': String(size),
      },
      body,
      duplex: 'half',
    });
    const uploaded = await upload.json();
    assert.equal(upload.status, 201, JSON.stringify(uploaded));
    const file = uploaded.file;
    assert.equal(file.size, size); assert.equal(file.sha256, sourceHash.digest('hex'));
    const downloaded = await admin.fetch(`/api/files/${file.id}/download`);
    assert.equal(downloaded.status, 200);
    const hash = createHash('sha256'); let bytes = 0;
    for await (const chunk of downloaded.body) { hash.update(chunk); bytes += chunk.length; }
    assert.equal(bytes, size); assert.equal(hash.digest('hex'), file.sha256);
    console.log(JSON.stringify({ result: 'PASS', bytes, sha256: file.sha256, peakProcessMiB: Number((peakRSS / 1024 ** 2).toFixed(1)), note: 'client and server run in the same process' }));
  } finally { clearInterval(monitor); }
} finally {
  await app.close();
  assert.ok(path.dirname(dataDir) === await getTestRunDirectory() && path.basename(dataDir).startsWith('deer-large-'));
  await rm(dataDir, { recursive: true, force: true });
}
