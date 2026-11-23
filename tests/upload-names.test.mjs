import { createTestDirectory } from './test-output.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../server/app.mjs';
import { createSession } from './script-session.mjs';
import { prepareUpload } from '../public/uploads/upload-hash.js';

test('same-directory names are numbered for different content, reuse, occupied suffixes and parallel uploads', async () => {
  const dataDir = await createTestDirectory('deer-upload-names-');
  let app;
  try {
    app = await createApp({ dataDir, requireMfa: false, minFreeBytes: 0, setupToken: 'upload-name-test-token-long-enough' });
    await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${app.server.address().port}`;
    const session = createSession(base); await session.setup('upload-name-test-token-long-enough', 'admin', 'Admin-pass-123!');
    const a = Buffer.from('content A'), b = Buffer.from('content B');
    const upload = (name, content = a, folder = '资料') => session.upload({ name, content, folder, visibility: 'private' });
    assert.equal((await upload('报告.zip')).name, '报告.zip');
    assert.equal((await upload('报告.zip', b)).name, '报告（1）.zip');
    const reused = await prepareUpload(new Blob([a]), { name: '报告.zip', folder: '资料', visibility: 'private' }, {
      request: async (url, options) => {
        const { response, value } = await session.json(url, options);
        assert.ok(response.ok, JSON.stringify(value)); return value;
      },
    });
    assert.equal(reused.file.name, '报告（2）.zip');
    assert.deepEqual(Buffer.from(await (await session.fetch(`/api/files/${reused.file.id}/download`)).arrayBuffer()), a);
    assert.equal((await readdir(join(dataDir, 'files'))).length, 2, 'same hash must share stored bytes');
    assert.equal((await upload('报告.zip')).name, '报告（3）.zip');
    const removed = await session.json(`/api/files/${reused.file.id}`, { method: 'DELETE', body: {} });
    assert.equal(removed.response.status, 204);
    assert.equal((await upload('报告.zip')).name, '报告（4）.zip', 'deleting （2） must not reuse that gap while （3） exists');
    assert.equal((await upload('报告.zip', a, '其他目录')).name, '报告.zip');
    await upload('报告（5）.zip');
    assert.equal((await upload('报告.zip')).name, '报告（6）.zip');
    assert.equal((await upload('报告.zip')).name, '报告（7）.zip');
    await upload('并发.zip', a, '并发');
    const parallel = await Promise.all([upload('并发.zip', a, '并发'), upload('并发.zip', b, '并发'), upload('并发.zip', a, '并发')]);
    assert.deepEqual(parallel.map(file => file.name).sort(), ['并发（1）.zip', '并发（2）.zip', '并发（3）.zip']);
    await upload('README');
    assert.equal((await upload('README', b)).name, 'README（1）');
    await upload('.hidden');
    assert.equal((await upload('.hidden', b)).name, '.hidden（1）');
    const longName = '文'.repeat(78) + '.zip';
    await upload(longName);
    const longCopy = await upload(longName);
    assert.ok(Buffer.byteLength(longCopy.name) <= 240);
    assert.ok(longCopy.name.endsWith('（1）.zip'));
    assert.ok(!longCopy.name.includes('\uFFFD'));
    const check = await session.json('/api/files/upload-check', { method: 'POST', body: { size: 123456789 } });
    assert.deepEqual(check.value, { uploadRequired: true });
  } finally {
    if (app) await app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});
