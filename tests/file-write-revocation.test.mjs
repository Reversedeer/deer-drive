import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createApp } from '../server/app.mjs';
import { createSession } from './script-session.mjs';

test('slow delete, visibility and link writes cannot outlive account removal and ownership transfer', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'deer-file-revocation-'));
  let app;
  const requests = [];
  try {
    app = await createApp({ requireMfa: false, dataDir, minFreeBytes: 0, setupToken: 'file-revocation-token-long-enough' });
    await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${app.server.address().port}`;
    const admin = createSession(base);
    await admin.setup('file-revocation-token-long-enough', 'admin', 'Admin-pass-123!');
    const created = await admin.json('/api/admin/users', { method: 'POST', body: { username: 'old-owner', password: 'User-pass-123!' } });
    assert.equal(created.response.status, 201);
    const user = createSession(base); await user.login('old-owner', 'User-pass-123!');
    const content = Buffer.from('file belongs to administrator after transfer');
    const file = await user.upload({ name: 'keep.txt', content, visibility: 'private' });
    const operations = [['DELETE', '', '{}'], ['PATCH', '/visibility', '{"visibility":"public"}'], ['POST', '/link', '{}'], ['DELETE', '/links', '{}']];
    const results = operations.map(([method, suffix, body]) => {
      let resolve;
      const result = new Promise(r => { resolve = r; });
      const request = http.request(`${base}/api/files/${file.id}${suffix}`, { method, headers: {
        origin: base, cookie: user.cookie, 'x-csrf-token': user.csrf,
        'content-type': 'application/json', 'content-length': Buffer.byteLength(body),
      } }, response => { response.resume(); response.on('end', () => resolve(response.statusCode)); });
      request.on('error', error => resolve(error.code));
      request.write(body.slice(0, 1));
      requests.push(request);
      return { request, body, result };
    });
    await new Promise(resolve => setTimeout(resolve, 150));
    assert.equal((await admin.json('/api/admin/users', { method: 'DELETE', body: { ids: [created.value.user.id] } })).response.status, 200);
    for (const { request, body } of results) request.end(body.slice(1));
    assert.deepEqual(await Promise.all(results.map(item => item.result)), [401, 401, 401, 401]);
    const listed = (await admin.json('/api/files?scope=mine')).value.files;
    assert.equal(listed.length, 1);
    assert.equal(listed[0].id, file.id);
    assert.equal(listed[0].visibility, 'private');
    assert.notEqual(listed[0].ownerId, created.value.user.id);
    const downloaded = await admin.fetch(`/api/files/${file.id}/download`);
    assert.equal(downloaded.status, 200);
    assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), content);
  } finally {
    for (const request of requests) request.destroy();
    if (app) await app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});
