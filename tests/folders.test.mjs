import { testAuthPath } from './test-crypto.mjs';
import { createTestDirectory } from './test-output.mjs';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import { createApp } from '../server/app.mjs';
import { hashPassword, nowISO, openDatabase } from '../server/db.mjs';

test('文件夹可保留、移动文件，并只允许删除空目录', async () => {
  const dataDir = await createTestDirectory('deer-folders-');
  const app = await createApp({ dataDir, setupToken: 'folder-test-setup-token-long', requireMfa: false, minFreeBytes: 0 });
  await new Promise((resolve, reject) => { app.server.once('error', reject); app.server.listen(0, '127.0.0.1', resolve); });
  const address = app.server.address();
  const base = `http://127.0.0.1:${address.port}`;
  let cookie = '', csrf = '';
  const request = async (path, options = {}) => {
    const headers = { ...(options.headers || {}) };
    if (cookie) headers.Cookie = cookie;
    if (options.method && options.method !== 'GET') { headers.Origin = base; headers['X-CSRF-Token'] = csrf; }
    const requestPath = await testAuthPath(path, base, async endpoint => (await fetch(base + endpoint, { headers })).json());
    const response = await fetch(base + requestPath, { ...options, headers });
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
    // Folders are records now, not bare paths: the administrator's view shows each folder's creator
    // and creation time, which only the server can supply.
    assert.deepEqual(listing.value.folders.map(folder => folder.path), ['资料', '资料/空目录', '资料/空目录/二级', '资料/空目录/二级/三级']);
    for (const folder of listing.value.folders) {
      assert.equal(folder.ownerName, 'admin', `${folder.path} records its creator`);
      assert.ok(!Number.isNaN(Date.parse(folder.createdAt)), `${folder.path} records a creation time`);
    }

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

/**
 * A directory that exists only because a file lives inside it used to have no record at all, so it
 * had no creator and no creation time to show. Startup fills those in from the files that imply
 * them, using the earliest such file as the folder's birthday.
 */
test('启动时为只有文件、没有记录的目录补上创建者与创建时间', async () => {
  const dataDir = await createTestDirectory('deer-folders-backfill-');
  const file = join(dataDir, 'deer-drive.sqlite');
  const userId = randomUUID();
  const earlier = '2026-01-02T03:04:05.000Z';
  const later = '2026-05-06T07:08:09.000Z';

  // Seed exactly the legacy shape: files in nested folders, and no folders rows at all.
  const db = openDatabase(file);
  db.prepare('INSERT INTO users(id,username,password,role,enabled,downloadRate,uploadRate,quotaBytes,maxConnections,createdAt) VALUES(?,?,?,?,?,?,?,?,?,?)')
    .run(userId, 'uploader', await hashPassword('Uploader-1!'), 'user', 1, 0, 0, 0, 8, nowISO());
  const insertFile = db.prepare('INSERT INTO files(id,name,size,sha256,mime,folder,visibility,ownerId,createdAt,source,localName,localFolder) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)');
  insertFile.run(randomUUID(), 'early.txt', 1, 'a'.repeat(64), 'text/plain', '资料/2026/设计', 'private', userId, later, 'oss', '', '');
  insertFile.run(randomUUID(), 'first.txt', 1, 'b'.repeat(64), 'text/plain', '资料/2026', 'private', userId, earlier, 'oss', '', '');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM folders').get().n, 0);
  db.close();

  const app = await createApp({ dataDir, requireMfa: false, minFreeBytes: 0 });
  await app.close();

  const check = openDatabase(file);
  const rows = check.prepare('SELECT f.path,f.createdAt,u.username AS ownerName FROM folders f JOIN users u ON u.id=f.ownerId ORDER BY f.path').all()
    .map(row => ({ path: row.path, createdAt: row.createdAt, ownerName: row.ownerName }));
  check.close();
  await rm(dataDir, { recursive: true, force: true });

  assert.deepEqual(rows.map(row => row.path), ['资料', '资料/2026', '资料/2026/设计'], 'every implied level is recorded');
  for (const row of rows) {
    assert.equal(row.ownerName, 'uploader', `${row.path} records its creator`);
    assert.ok(!Number.isNaN(Date.parse(row.createdAt)), `${row.path} records a creation time`);
  }
  // The earliest file in the folder gives the folder its birthday.
  assert.equal(rows.find(row => row.path === '资料/2026').createdAt, earlier);
});
