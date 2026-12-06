import { createTestDirectory, getTestRunDirectory } from './test-output.mjs';
import { createApp } from '../server/app.mjs';
import { createSession } from './script-session.mjs';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { DatabaseSync } from 'node:sqlite';

const dataDir = await createTestDirectory('deer-large-');
const app = await createApp({ dataDir, setupToken: 'large-file-only-token', minFreeBytes: 0, requireMfa: false, globalDownloadRate: 0 });
await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${app.server.address().port}`;
const size = 1536 * 1024 ** 2;
const filename = '1536MiB.bin';
try {
  const admin = createSession(base);
  await admin.setup('large-file-only-token', 'large-admin', `A1!${randomBytes(24).toString('hex')}`);
  const piece = randomBytes(65536), sourceHash = createHash('sha256');
  let peakRSS = 0;
  const monitor = setInterval(() => { peakRSS = Math.max(peakRSS, process.memoryUsage().rss); }, 10);
  try {
    // Streamed multipart instead of an in-memory FormData: a 1.5 GiB Blob would dominate
    // the RSS figure this test records. Boundaries mirror what browsers send.
    const boundary = `----DeerDriveLarge${randomBytes(8).toString('hex')}`;
    const preamble = Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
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
    const upload = await admin.fetch(`/api/files?${new URLSearchParams({ name: filename, visibility: 'public' })}`, {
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
    const { file } = (await admin.json(`/api/files/${uploaded.file.id}`)).value;
    assert.equal(file.size, size); assert.equal(file.sha256, sourceHash.digest('hex'));
    const uploadPeakRSS = Math.max(peakRSS, process.memoryUsage().rss);
    const downloadStartRSS = process.memoryUsage().rss;
    peakRSS = downloadStartRSS;
    const downloaded = await admin.fetch(`/api/files/${file.id}/download`);
    assert.equal(downloaded.status, 200);
    const hash = createHash('sha256'); let bytes = 0;
    try {
      for await (const chunk of downloaded.body) { hash.update(chunk); bytes += chunk.length; }
    } catch (cause) {
      throw new Error(`Single-request download disconnected at ${bytes} of ${size} bytes`, { cause });
    }
    assert.equal(bytes, size); assert.equal(hash.digest('hex'), file.sha256);
    const downloadPath = `/api/files/${file.id}/download`;
    const interrupted = await admin.fetch(downloadPath);
    assert.equal(interrupted.status, 200);
    const etag = interrupted.headers.get('etag');
    assert.ok(etag);
    const reader = interrupted.body.getReader();
    const resumedHash = createHash('sha256');
    let offset = 0;
    while (offset < 500 * 1024 ** 2) {
      const { done, value } = await reader.read();
      assert.equal(done, false, 'the initial request should still be streaming at the cutoff');
      resumedHash.update(value);
      offset += value.length;
    }
    await reader.cancel();
    assert.ok(offset < size);
    const resumed = await admin.fetch(downloadPath, { headers: { Range: `bytes=${offset}-`, 'If-Range': etag } });
    assert.equal(resumed.status, 206);
    assert.equal(resumed.headers.get('content-range'), `bytes ${offset}-${size - 1}/${size}`);
    let total = offset;
    for await (const chunk of resumed.body) { resumedHash.update(chunk); total += chunk.length; }
    assert.equal(total, size);
    assert.equal(resumedHash.digest('hex'), file.sha256);

    await app.close();
    const db = new DatabaseSync(path.join(dataDir, 'deer-drive.sqlite'), { readOnly: true });
    try {
      assert.equal(db.prepare('SELECT downloadCount FROM files WHERE id=?').get(file.id).downloadCount, 2,
        'count the full and resumed downloads, excluding the cancelled response');
    } finally { db.close(); }
    console.log(JSON.stringify({ result: 'PASS', bytes, resumedAt: offset, downloadCount: 2, sha256: file.sha256,
      uploadPeakMiB: Math.round(uploadPeakRSS / 1024 ** 2), downloadStartMiB: Math.round(downloadStartRSS / 1024 ** 2),
      downloadPeakMiB: Math.round(peakRSS / 1024 ** 2), note: 'client and server run in the same process' }));
  } finally { clearInterval(monitor); }
} finally {
  await app.close();
  assert.ok(path.dirname(dataDir) === await getTestRunDirectory() && path.basename(dataDir).startsWith('deer-large-'));
  await rm(dataDir, { recursive: true, force: true });
}
