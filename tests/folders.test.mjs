import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { createApp } from '../server/app.mjs';

test('文件夹可保留、移动文件，并只允许删除空目录', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'deer-folders-'));
  const app = await createApp({ dataDir, setupToken: 'folder-test-setup-token-long', requireMfa: false, minFreeBytes: 0 });
  await new Promise((resolve, reject) => { app.server.once('error', reject); app.server.listen(0, '127.0.0.1', resolve); });
  const address = app.server.address();
  const base = `http://127.0.0.1:${address.port}`;
  let cookie = '', csrf = '';
  const request = async (path, options = {}) => {
    const headers = { ...(options.headers || {}) };
    if (cookie) headers.Cookie = cookie;
    if (options.method && options.method !== 'GET') { headers.Origin = base; headers['X-CSRF-Token'] = csrf; }
    const response = await fetch(base + path, { ...options, headers });
    const setCookie = response.headers.get('set-cookie');
    if (setCookie) cookie = setCookie.split(';', 1)[0];
    const value = response.status === 204 ? null : await response.json();
    if (value?.csrfToken) csrf = value.csrfToken;
    return { response, value };
  };
  try {
    const setup = await request('/api/setup', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: 'folder-test-setup-token-long', username: 'admin', password: 'Admin-pass-123!' }),
    });
    assert.equal(setup.response.status, 201);

    let created = await request('/api/folders', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: '资料/空目录' }) });
    assert.equal(created.response.status, 201);
    created = await request('/api/folders', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: '资料/空目录/二级/三级' }) });
    assert.equal(created.response.status, 201);
    let listing = await request('/api/files');
    assert.deepEqual(listing.value.folders, ['资料', '资料/空目录', '资料/空目录/二级', '资料/空目录/二级/三级']);

    const form = new FormData(); form.append('file', new Blob(['file bytes']), 'move.txt');
    const upload = await request('/api/files?name=move.txt&folder=%E8%B5%84%E6%96%99%2F%E7%A9%BA%E7%9B%AE%E5%BD%95&visibility=public', {
      method: 'POST', headers: { 'X-File-Size': '10' }, body: form,
    });
    assert.equal(upload.response.status, 201);
    const id = upload.value.file.id;
    const move = await request('/api/files/paste', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fileIds: [id], folderPaths: [], destination: '资料' }) });
    assert.equal(move.response.status, 200);
    assert.equal(move.value.movedFiles, 1);
    listing = await request('/api/files');
    assert.equal(listing.value.files.find(file => file.id === id).folder, '资料');
    const blocked = await request('/api/folders/%E8%B5%84%E6%96%99', { method: 'DELETE' });
    assert.equal(blocked.response.status, 409);

    assert.equal((await request(`/api/files/${id}`, { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: '{}' })).response.status, 204);
    assert.equal((await request('/api/folders/%E8%B5%84%E6%96%99', { method: 'DELETE' })).response.status, 204);
    listing = await request('/api/files');
    assert.deepEqual(listing.value.folders, []);
  } finally {
    await app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});
