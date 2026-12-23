import { createTestDirectory, getTestRunDirectory } from './test-output.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, rm, readdir, readFile, statfs } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { join } from 'node:path';
import test from 'node:test';
import { performance } from 'node:perf_hooks';
import { DatabaseSync } from 'node:sqlite';

import { createApp } from '../server/app.mjs';
import { attackRisk } from '../server/security.mjs';
import { testAuthPath, loginEnvelope, multipartFile } from './test-crypto.mjs';

const SETUP_TOKEN = 'test-setup-token-that-is-long-enough';
const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function bodyOf(response) {
  const contentType = response.headers.get('content-type') ?? '';
  if (contentType.includes('application/json')) return response.json();
  return response.arrayBuffer();
}

async function updateCookie(client, response) {
  const values = typeof response.headers.getSetCookie === 'function'
    ? response.headers.getSetCookie()
    : [response.headers.get('set-cookie')].filter(Boolean);
  for (const value of values) {
    const pair = value.split(';', 1)[0];
    if (!pair.includes('=')) continue;
    const [name, token] = pair.split('=', 2);
    const jar = new Map(client.cookie.split(';').map(item => item.trim()).filter(Boolean).map(item => item.split('=', 2)));
    if (token) jar.set(name, token); else jar.delete(name);
    client.cookie = [...jar].map(([key, entry]) => `${key}=${entry}`).join('; ');
  }
}

function createClient(baseUrl) {
  const client = {
    baseUrl,
    cookie: '',
    csrfToken: '',
    ip: '',
    async request(path, options = {}) {
      const method = (options.method ?? 'GET').toUpperCase();
      const headers = { ...(options.headers ?? {}) };
      if (client.ip) headers['X-Real-IP'] ??= client.ip;
      let body = options.body;

      if (['/api/login', '/api/admin/login'].includes(path) && body?.username && body?.password && !body.encryptedKey) {
        const challenge = await client.json('/api/auth/credential-challenge');
        body = loginEnvelope(challenge.value, body.username, body.password);
        headers['X-CSRF-Token'] = challenge.value.csrfToken;
      }

      if (method !== 'GET' && method !== 'HEAD' && options.csrf !== false) {
        headers.Origin ??= new URL(baseUrl).origin;
        if (client.csrfToken) headers['X-CSRF-Token'] ??= client.csrfToken;
      }
      if (client.cookie && !headers.Cookie) headers.Cookie = client.cookie;
      if (method !== 'GET' && method !== 'HEAD' && body === undefined) body = {};
      if (body !== undefined && body !== null && !(body instanceof Uint8Array) && !(body instanceof FormData) && typeof body !== 'string') {
        body = JSON.stringify(body);
        headers['Content-Type'] ??= 'application/json';
      }

      const requestPath = await testAuthPath(path, JSON.stringify([baseUrl, client.ip]), async endpoint =>
        (await fetch(new URL(endpoint, baseUrl), { headers })).json());
      const response = await fetch(new URL(requestPath, baseUrl), { ...options, method, headers, body });
      await updateCookie(client, response);
      return response;
    },
    async json(path, options = {}) {
      const response = await client.request(path, options);
      const value = await bodyOf(response);
      if (value?.csrfToken) client.csrfToken = value.csrfToken;
      return { response, value };
    },
    async login(username, password) {
      const result = await client.json('/api/login', { method: 'POST', body: { username, password } });
      assert.equal(result.response.status, 200);
      assert.ok(client.cookie, 'login should set a session cookie');
      return (await client.json('/api/me')).value.user;
    },
  };
  return client;
}

async function startApp(options = {}) {
  const dataDir = await createTestDirectory('deer-drive-test-');
  const app = await createApp({
    requireMfa: false, // Legacy file/role tests; security.test.mjs exercises enforced MFA.
    dataDir,
    setupToken: SETUP_TOKEN,
    minFreeBytes: 0,
    ...options,
  });
  await new Promise((resolve, reject) => {
    app.server.once('error', reject);
    app.server.listen(0, '127.0.0.1', resolve);
  });
  const address = app.server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;
  return { ...app, baseUrl, dataDir };
}

async function stopApp(app, removeData = true) {
  await app.close();
  if (removeData) await rm(app.dataDir, { recursive: true, force: true });
}

async function withApp(options, callback) {
  const app = await startApp(options);
  try {
    return await callback(app, createClient(app.baseUrl));
  } finally {
    await stopApp(app);
  }
}

// The admin surface is selected by Host (ADMIN_ORIGIN), and a client is not allowed to forge that
// header through fetch, so this issues a raw request with an explicit Host — the same shape an
// operator's browser sends when it opens the console domain.
function requestAsHost(baseUrl, path, host, headers = {}) {
  const url = new URL(baseUrl);
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: url.hostname, port: url.port, path, headers: { host, ...headers } }, res => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('expired sessions return a login page for navigations and marked JSON for workspace requests', async () => {
  let now = Date.now();
  await withApp({ securityNow: () => now }, async ({ baseUrl }, client) => {
    await setup(client);
    const path = '/api/files/00000000-0000-0000-0000-000000000000/download';
    assert.equal((await client.request('/api/me')).status, 200);
    now += 60 * 60 * 1000 + 1;
    const page = await client.request(path, { headers: { Accept: 'text/html' } });
    assert.equal(page.status, 401);
    assert.match(page.headers.get('content-type'), /^text\/html/);
    assert.equal(page.headers.get('cache-control'), 'no-store');
    assert.equal(page.headers.has('content-disposition'), false);
    const html = await page.text();
    assert.match(html, /登录状态已失效/);
    assert.match(html, /href="\/auth\/log-in\?resume=1"/);
    assert.equal(await (await fetch(baseUrl + '/error')).text(), html);
    for (const response of [
      await client.request('/api/me'), await client.request(path, { method: 'HEAD' }),
      await client.request(path, { headers: { Range: 'bytes=0-100' } }),
      await client.request('/api/files', { method: 'POST' }), await fetch(baseUrl + '/api/me'),
    ]) {
      assert.equal(response.status, 401);
      assert.equal(response.headers.get('x-deer-session'), 'expired');
      assert.match(response.headers.get('content-type'), /^application\/json/);
    }
  });
});

async function setup(client, username = 'admin', password = 'Admin-pass-123!') {
  const result = await client.json('/api/setup', {
    method: 'POST',
    body: { token: SETUP_TOKEN, username, password },
  });
  assert.ok([200, 201].includes(result.response.status));
  const { value: me } = await client.json('/api/admin/session');
  assert.equal(me.user.username, username);
  assert.ok(client.cookie, 'setup should establish a session cookie');
  return me.user;
}

async function createUser(client, payload) {
  const result = await client.json('/api/admin/users', { method: 'POST', body: payload });
  assert.equal(result.response.status, 201);
  assert.ok(result.value.user?.id);
  return (await client.json('/api/admin/users')).value.users.find(user => user.id === result.value.user.id);
}

async function upload(client, { name, folder = '', root = false, visibility = 'private', content }) {
  const query = new URLSearchParams({ name, folder, ...(root ? { root: '1' } : {}), visibility });
  const result = await client.json(`/api/files?${query}`, {
    method: 'POST',
    headers: { 'X-File-Size': String(content.length) },
    body: multipartFile(content, name),
  });
  if (result.response.status === 201) {
    const receipt = result.value.file;
    assert.deepEqual(Object.keys(receipt).sort(), ['id', 'name']);
    result.value = (await client.json(`/api/files/${receipt.id}`)).value;
  }
  return result;
}

async function download(client, id, options = {}) {
  const response = await client.request(`/api/files/${encodeURIComponent(id)}/download`, {
    ...options,
    headers: { ...(options.headers ?? {}) },
  });
  const bytes = new Uint8Array(await response.arrayBuffer());
  return { response, bytes };
}

function expectStatus(response, statuses) {
  assert.ok(statuses.includes(response.status), `expected ${statuses.join('/')} but got ${response.status}`);
}

function splitRanges(size, count) {
  return Array.from({ length: count }, (_, index) => {
    const start = Math.floor(index * size / count);
    const end = Math.floor((index + 1) * size / count) - 1;
    return [start, end];
  });
}

test('setup is one-shot and sessions require the requested header', async () => {
  await withApp({}, async ({ baseUrl }, client) => {
    const statusBefore = await client.json('/api/status');
    assert.equal(statusBefore.response.status, 200);
    assert.deepEqual(statusBefore.value, { accountUrl: '/account.html' });

    const missingHeader = await client.json('/api/setup', {
      method: 'POST',
      csrf: false,
      body: { token: SETUP_TOKEN, username: 'admin', password: 'Admin-pass-123!' },
    });
    assert.equal(missingHeader.response.status, 403);

    const wrongToken = await client.json('/api/setup', {
      method: 'POST',
      body: { token: 'wrong-token-that-is-long-enough', username: 'admin', password: 'Admin-pass-123!' },
    });
    assert.equal(wrongToken.response.status, 403);

    await setup(client);
    const statusAfter = await client.json('/api/status');
    assert.deepEqual(statusAfter.value, { accountUrl: '/account.html' });

    const secondSetup = await client.json('/api/setup', {
      method: 'POST',
      body: { token: SETUP_TOKEN, username: 'other-admin', password: 'Admin-pass-123!' },
    });
    assert.equal(secondSetup.response.status, 409);

    const badLogin = await client.json('/api/login', {
      method: 'POST',
      body: { username: 'admin', password: 'wrong-password' },
    });
    assert.equal(badLogin.response.status, 401);
    assert.equal(badLogin.response.headers.has('x-deer-session'), false);

    const me = await client.json('/api/me');
    assert.equal(me.response.status, 200);
    assert.equal(me.value.user.username, 'admin');

    const noCsrfLogout = await client.json('/api/logout', { method: 'POST', csrf: false });
    assert.equal(noCsrfLogout.response.status, 403);

    const previousCookie = client.cookie;
    const logout = await client.json('/api/logout', { method: 'POST' });
    assert.equal(logout.response.status, 204);
    assert.deepEqual(logout.response.headers.getSetCookie(), ['deer_admin_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0']);
    assert.equal(client.cookie, '');
    assert.equal((await client.json('/api/me', { headers: { Cookie: previousCookie } })).response.status, 401);
    const afterLogout = await client.json('/api/me');
    expectStatus(afterLogout.response, [401, 403]);

    const noCookie = createClient(baseUrl);
    const protectedStatus = await noCookie.json('/api/me');
    expectStatus(protectedStatus.response, [401, 403]);
  });
});

test('users, roles, private/public visibility and invalid uploads are enforced', async () => {
  await withApp({ maxFileBytes: 64 }, async ({ }, admin) => {
    await setup(admin);
    const uploader = await createUser(admin, {
      username: 'uploader',
      password: 'Uploader-pass-123!',
      role: 'user',
      downloadRate: 0,
      uploadRate: 0,
      quotaBytes: 0,
      maxConnections: 8,
      enabled: true,
    });
    const downloader = await createUser(admin, {
      username: 'downloader',
      password: 'Downloader-pass-123!',
      role: 'user',
      downloadRate: 0,
      uploadRate: 0,
      quotaBytes: 0,
      maxConnections: 4,
      enabled: true,
    });
    assert.equal(uploader.role, 'user');
    assert.equal(downloader.role, 'user');

    const uploaderClient = createClient(admin.baseUrl);
    const downloaderClient = createClient(admin.baseUrl);
    await uploaderClient.login('uploader', 'Uploader-pass-123!');
    await downloaderClient.login('downloader', 'Downloader-pass-123!');

    const privateContent = Buffer.from('private bytes');
    const privateUpload = await upload(uploaderClient, {
      name: 'private.txt',
      content: privateContent,
    });
    assert.equal(privateUpload.response.status, 201);
    assert.equal(privateUpload.value.file.size, privateContent.length);
    assert.equal(privateUpload.value.file.sha256, sha256(privateContent));
    assert.equal(privateUpload.value.file.ownerId, uploader.id);
    assert.equal(privateUpload.value.file.visibility, 'private');
    const detailApi = `/api/files/${privateUpload.value.file.id}`;
    const ownerDetail = await uploaderClient.json(detailApi);
    assert.equal(ownerDetail.response.status, 200);
    assert.deepEqual(ownerDetail.value.file, privateUpload.value.file);
    assert.equal((await downloaderClient.json(detailApi)).response.status, 404);
    assert.equal((await createClient(admin.baseUrl).json(detailApi)).response.status, 401);

    const sharedContent = Buffer.from('shared bytes');
    const sharedUpload = await upload(admin, {
      name: 'shared.txt',
      folder: 'public',
      visibility: 'public',
      content: sharedContent,
    });
    assert.equal(sharedUpload.response.status, 201);
    assert.equal(sharedUpload.value.file.folder, 'public');

    const uploaderMine = await uploaderClient.json('/api/files?scope=mine');
    assert.equal(uploaderMine.response.status, 200);
    assert.deepEqual(uploaderMine.value.files.map((file) => file.name), ['private.txt']);

    const downloaderAll = await downloaderClient.json('/api/files?scope=all');
    assert.equal(downloaderAll.response.status, 200);
    assert.deepEqual(downloaderAll.value.files.map((file) => file.name), ['shared.txt']);
    assert.equal((await admin.json('/api/files?scope=shared&q=shared')).response.status, 400);
    const sharedSearch = await admin.json('/api/files?scope=all&q=shared');
    assert.equal(sharedSearch.response.status, 200);
    assert.deepEqual(sharedSearch.value.files.map((file) => file.name), ['shared.txt']);

    const firstPage = await admin.json('/api/files?page=0&pageSize=1');
    const secondPage = await admin.json('/api/files?page=1&pageSize=1');
    assert.equal('total' in firstPage.value, false);
    assert.equal(firstPage.value.hasMore, true);
    assert.equal(secondPage.value.hasMore, false);
    assert.equal(new Set([...firstPage.value.files, ...secondPage.value.files].map(f => f.id)).size, 2);
    const visiblePage = await downloaderClient.json('/api/files?page=0&pageSize=1');
    assert.equal(visiblePage.value.files.length, 1);
    assert.equal(visiblePage.value.hasMore, false);
    assert.equal(visiblePage.value.files[0].name, 'shared.txt');
    assert.equal((await admin.json('/api/files?page=-1')).response.status, 400);
    assert.equal((await admin.json('/api/files?pageSize=501')).response.status, 400);

    const hidden = await download(downloaderClient, privateUpload.value.file.id);
    await expectStatus(hidden.response, [403, 404]);
    const shared = await download(downloaderClient, sharedUpload.value.file.id);
    assert.equal(shared.response.status, 200);
    assert.deepEqual(Buffer.from(shared.bytes), sharedContent);

    const allowedUpload = await upload(downloaderClient, {
      name: 'allowed.txt',
      content: Buffer.from('no'),
    });
    assert.equal(allowedUpload.response.status, 201);

    const forbiddenDelete = await downloaderClient.json(`/api/files/${privateUpload.value.file.id}`, {
      method: 'DELETE',
    });
    await expectStatus(forbiddenDelete.response, [403, 404]);
    const deleted = await admin.json(`/api/files/${privateUpload.value.file.id}`, { method: 'DELETE' });
    assert.equal(deleted.response.status, 204);

    for (const invalidName of ['../escape.txt', '..\\escape.txt', '', '.', '..', 'a/b.txt']) {
      const invalid = await upload(uploaderClient, {
        name: invalidName,
        content: Buffer.from('bad'),
      });
      assert.equal(invalid.response.status, 400, `invalid filename should be rejected: ${invalidName}`);
    }

    const empty = await upload(uploaderClient, {
      name: '空文件.bin',
      content: Buffer.alloc(0),
    });
    assert.equal(empty.response.status, 201);
    assert.equal(empty.value.file.size, 0);
    assert.equal(empty.value.file.sha256, EMPTY_SHA256);
  });
});

test('uploads without an explicit directory go into the uploader personal folder', async () => {
  await withApp({}, async ({ }, admin) => {
    await setup(admin);
    const alice = await createUser(admin, {
      username: 'alice',
      password: 'Alice-pass-123!',
      role: 'user',
      downloadRate: 0,
      uploadRate: 0,
      quotaBytes: 0,
      maxConnections: 8,
      enabled: true,
    });
    assert.equal(alice.username, 'alice');

    const aliceClient = createClient(admin.baseUrl);
    await aliceClient.login('alice', 'Alice-pass-123!');
    const personal = await upload(aliceClient, { name: 'personal.txt', content: Buffer.from('personal') });
    assert.equal(personal.response.status, 201);
    assert.equal(personal.value.file.folder, 'alice');
    assert.equal(personal.value.file.ownerName, 'alice');

    const explicit = await upload(aliceClient, {
      name: 'team.txt',
      folder: '团队/资料',
      content: Buffer.from('team'),
    });
    assert.equal(explicit.response.status, 201);
    assert.equal(explicit.value.file.folder, '团队/资料');

    const root = await upload(aliceClient, { name: 'root.txt', root: true, content: Buffer.from('root') });
    assert.equal(root.response.status, 201);
    assert.equal(root.value.file.folder, '', 'only an explicit root choice uploads to the shared root');
    const conflicting = await upload(aliceClient, { name: 'invalid-root.txt', folder: '团队', root: true, content: Buffer.from('invalid') });
    assert.equal(conflicting.response.status, 400, 'root cannot also name a different directory');

    const listing = await aliceClient.json('/api/files?scope=all');
    assert.equal(listing.response.status, 200);
    const personalFolder = listing.value.folders.find(folder => folder.path === 'alice');
    assert.ok(personalFolder, 'the personal folder record is created automatically');
    assert.equal(personalFolder.ownerName, 'alice');
    assert.ok(listing.value.folders.some(folder => folder.path === '团队' && folder.ownerName === 'alice'));
    assert.ok(listing.value.folders.some(folder => folder.path === '团队/资料' && folder.ownerName === 'alice'));

    // The administrator follows the same rule when uploading without choosing a directory.
    const adminUpload = await upload(admin, { name: 'admin-root.txt', content: Buffer.from('admin') });
    assert.equal(adminUpload.value.file.folder, 'admin');
    const adminRoot = await upload(admin, { name: 'admin-at-root.txt', root: true, content: Buffer.from('admin root') });
    assert.equal(adminRoot.value.file.folder, '');
  });
});

test('administrator signing in to the download site gets ordinary file visibility', async () => {
  await withApp({}, async ({ }, admin) => {
    await setup(admin);
    await createUser(admin, {
      username: 'uploader',
      password: 'Uploader-pass-123!',
      role: 'user',
      downloadRate: 0,
      uploadRate: 0,
      quotaBytes: 0,
      maxConnections: 8,
      enabled: true,
    });
    const uploader = createClient(admin.baseUrl);
    await uploader.login('uploader', 'Uploader-pass-123!');

    const hiddenUpload = await upload(uploader, {
      name: 'hidden.txt',
      folder: '私密目录',
      content: Buffer.from('hidden bytes'),
    });
    assert.equal(hiddenUpload.response.status, 201);
    const visibleUpload = await upload(uploader, {
      name: 'visible.txt',
      folder: '公开目录',
      visibility: 'public',
      content: Buffer.from('visible bytes'),
    });
    assert.equal(visibleUpload.response.status, 201);

    // The same administrator account can sign in to the download site. That creates a regular user
    // session and must not make /api/files return the management view of every account's files.
    const adminOnClient = createClient(admin.baseUrl);
    await adminOnClient.login('admin', 'Admin-pass-123!');
    const clientList = await adminOnClient.json('/api/files?scope=all');
    assert.equal(clientList.response.status, 200);
    assert.deepEqual(clientList.value.files.map(file => file.name), ['visible.txt']);
    assert.equal(clientList.value.files[0].ownerName, 'uploader');
    assert.deepEqual(clientList.value.folders.map(folder => folder.path), ['公开目录']);
    assert.equal(clientList.value.folders[0].ownerName, 'uploader');

    const clientMe = await adminOnClient.json('/api/me');
    assert.equal('stats' in clientMe.value, false);

    expectStatus((await download(adminOnClient, hiddenUpload.value.file.id)).response, [403, 404]);
    assert.equal((await adminOnClient.json(`/api/files/${hiddenUpload.value.file.id}`, { method: 'DELETE' })).response.status, 404);
    assert.equal((await adminOnClient.json(`/api/files/${hiddenUpload.value.file.id}/visibility`, {
      method: 'PATCH',
      body: { visibility: 'public' },
    })).response.status, 404);

    // The management surface still sees and manages the whole catalogue.
    const adminList = await admin.json('/api/files?scope=all');
    assert.deepEqual(adminList.value.files.map(file => file.name).sort(), ['hidden.txt', 'visible.txt']);
    assert.deepEqual(adminList.value.folders.map(folder => folder.path), ['公开目录', '私密目录']);
    assert.ok(adminList.value.files.every(file => file.ownerName === 'uploader'));
    assert.deepEqual(adminList.value.folders.map(folder => folder.ownerName), ['uploader', 'uploader']);
    const move = (client, id, destination) => client.json('/api/files/paste', {
      method: 'POST', body: { fileIds: [id], folderPaths: [], destination },
    });
    assert.equal((await move(adminOnClient, hiddenUpload.value.file.id, '归档')).response.status, 404);
    assert.equal((await move(adminOnClient, visibleUpload.value.file.id, '归档')).response.status, 200);
    assert.equal((await move(admin, hiddenUpload.value.file.id, '归档')).response.status, 200);
    const moved = (await uploader.json('/api/files?scope=mine')).value.files;
    assert.equal(moved.length, 2);
    assert.ok(moved.every(file => file.folder === '归档' && file.ownerName === 'uploader'));

    const own = await upload(adminOnClient, { name: 'own.txt', folder: '公开目录', content: Buffer.from('own') });
    assert.equal(own.response.status, 201);
    const moveFolder = await adminOnClient.json('/api/files/paste', {
      method: 'POST', body: { fileIds: [], folderPaths: ['公开目录'], destination: '归档' },
    });
    assert.equal(moveFolder.response.status, 200);
    const ownFiles = (await adminOnClient.json('/api/files?scope=mine')).value.files;
    assert.equal(ownFiles.find(file => file.id === own.value.file.id).folder, '归档/公开目录');
  });
});

test('failed physical deletion preserves the file record and can be retried', async () => {
  await withApp({}, async (app, admin) => {
    await setup(admin);
    const uploaded = await upload(admin, { name: 'retry-delete.txt', content: Buffer.from('keep-track') });
    const id = uploaded.value.file.id;
    const stored = join(app.dataDir, 'files', id);
    await rm(stored);
    await mkdir(stored);

    const failed = await admin.json(`/api/files/${id}`, { method: 'DELETE' });
    assert.equal(failed.response.status, 500);
    assert.match(failed.value.error.message, /挂载状态、文件权限和 OSS 删除权限/);
    const stillListed = await admin.json('/api/files?scope=all');
    assert.ok(stillListed.value.files.some(file => file.id === id), 'failed storage deletion must leave the catalogue entry available for retry');

    await rm(stored, { recursive: true });
    const retried = await admin.json(`/api/files/${id}`, { method: 'DELETE' });
    assert.equal(retried.response.status, 204);
    const after = await admin.json('/api/files?scope=all');
    assert.ok(!after.value.files.some(file => file.id === id));
  });
});

test('max file size and per-user quota reject data before publishing it', async () => {
  await withApp({ maxFileBytes: 4 }, async ({ }, admin) => {
    await setup(admin);
    const uploader = await createUser(admin, {
      username: 'quota-user',
      password: 'Quota-pass-123!',
      role: 'user',
      downloadRate: 0,
      uploadRate: 0,
      quotaBytes: 4,
      maxConnections: 2,
      enabled: true,
    });
    const user = createClient(admin.baseUrl);
    await user.login('quota-user', 'Quota-pass-123!');

    const tooLarge = await upload(user, { name: 'large.bin', content: Buffer.alloc(5, 1) });
    await expectStatus(tooLarge.response, [400, 413]);
    const afterSizeFailure = await user.json('/api/files?scope=mine');
    assert.equal(afterSizeFailure.value.files.length, 0);

    const first = await upload(user, { name: 'quota.bin', content: Buffer.from('1234') });
    assert.equal(first.response.status, 201);
    const overQuota = await upload(user, { name: 'over.bin', content: Buffer.from('x') });
    await expectStatus(overQuota.response, [400, 403, 409, 413, 507]);
    const afterQuotaFailure = await user.json('/api/files?scope=mine');
    assert.deepEqual(afterQuotaFailure.value.files.map((file) => file.name), ['quota.bin']);
    assert.equal(uploader.quotaBytes, 4);
  });
});

test('Range, HEAD, validators and 1/4/8 segment reconstruction are correct', async () => {
  await withApp({}, async ({ dataDir, close }, admin) => {
    await setup(admin);
    const source = Buffer.from('0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ!@#$%^&*()_+-=');
    const uploaded = await upload(admin, { name: 'ranges.dat', content: source });
    assert.equal(uploaded.response.status, 201, JSON.stringify(uploaded.value));
    const id = uploaded.value.file.id;

    const full = await download(admin, id);
    assert.equal(full.response.status, 200);
    assert.deepEqual(Buffer.from(full.bytes), source);
    assert.match(full.response.headers.get('content-disposition') ?? '', /attachment/i);
    assert.equal(Number(full.response.headers.get('content-length')), source.length);
    const etag = full.response.headers.get('etag');
    assert.ok(etag);

    const head = await admin.request(`/api/files/${id}/download`, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(Number(head.headers.get('content-length')), source.length);
    assert.equal((await head.arrayBuffer()).byteLength, 0);

    const first = await download(admin, id, { headers: { Range: 'bytes=0-7' } });
    assert.equal(first.response.status, 206);
    assert.equal(first.response.headers.get('content-range'), `bytes 0-7/${source.length}`);
    assert.deepEqual(Buffer.from(first.bytes), source.subarray(0, 8));

    const middle = await download(admin, id, { headers: { Range: 'bytes=10-19' } });
    assert.equal(middle.response.status, 206);
    assert.deepEqual(Buffer.from(middle.bytes), source.subarray(10, 20));

    const suffix = await download(admin, id, { headers: { Range: 'bytes=-5' } });
    assert.equal(suffix.response.status, 206);
    assert.equal(suffix.response.headers.get('content-range'), `bytes ${source.length - 5}-${source.length - 1}/${source.length}`);
    assert.deepEqual(Buffer.from(suffix.bytes), source.subarray(-5));

    const open = await download(admin, id, { headers: { Range: `bytes=${source.length - 7}-` } });
    assert.equal(open.response.status, 206);
    assert.deepEqual(Buffer.from(open.bytes), source.subarray(-7));

    const invalid = await download(admin, id, { headers: { Range: `bytes=${source.length + 1}-` } });
    assert.equal(invalid.response.status, 416);
    assert.equal(invalid.response.headers.get('content-range'), `bytes */${source.length}`);

    const notModified = await admin.request(`/api/files/${id}/download`, {
      headers: { 'If-None-Match': etag },
    });
    assert.equal(notModified.status, 304);
    assert.equal((await notModified.arrayBuffer()).byteLength, 0);

    const ifRange = await download(admin, id, {
      headers: { Range: 'bytes=0-3', 'If-Range': etag },
    });
    assert.equal(ifRange.response.status, 206);
    assert.deepEqual(Buffer.from(ifRange.bytes), source.subarray(0, 4));

    const staleIfRange = await download(admin, id, {
      headers: { Range: 'bytes=0-3', 'If-Range': '"stale-etag"' },
    });
    assert.equal(staleIfRange.response.status, 200);
    assert.deepEqual(Buffer.from(staleIfRange.bytes), source);

    for (const count of [1, 4, 8]) {
      const ranges = splitRanges(source.length, count);
      const pieces = await Promise.all(ranges.map(([start, end]) => download(admin, id, {
        headers: { Range: `bytes=${start}-${end}` },
      })));
      ranges.forEach(([start, end], index) => {
        const piece = pieces[index];
        assert.equal(piece.response.status, 206);
        assert.equal(piece.response.headers.get('content-range'), `bytes ${start}-${end}/${source.length}`);
      });
      const rebuilt = Buffer.concat(pieces.map((piece) => Buffer.from(piece.bytes)));
      assert.equal(sha256(rebuilt), sha256(source), `${count} ranges should reconstruct the source`);
    }
    assert.equal(full.response.headers.get('x-accel-buffering'), 'no');
    assert.equal('downloadCount' in (await admin.json(`/api/files/${id}`)).value.file, false);
    await close();
    const db = new DatabaseSync(join(dataDir, 'deer-drive.sqlite'), { readOnly: true });
    try {
      assert.equal(db.prepare('SELECT downloadCount FROM files WHERE id=?').get(id).downloadCount, 7);
    } finally { db.close(); }
  });
});

test('temporary links expire/revoke and remain subject to authorization', async () => {
  await withApp({}, async ({ }, admin) => {
    await setup(admin);
    const uploader = await createUser(admin, {
      username: 'link-owner',
      password: 'Link-owner-pass-123!',
      role: 'user',
      downloadRate: 0,
      uploadRate: 0,
      quotaBytes: 0,
      maxConnections: 4,
      enabled: true,
    });
    const other = await createUser(admin, {
      username: 'link-other',
      password: 'Link-other-pass-123!',
      role: 'user',
      downloadRate: 0,
      uploadRate: 0,
      quotaBytes: 0,
      maxConnections: 2,
      enabled: true,
    });
    const owner = createClient(admin.baseUrl);
    const otherClient = createClient(admin.baseUrl);
    await owner.login(uploader.username, 'Link-owner-pass-123!');
    await otherClient.login(other.username, 'Link-other-pass-123!');
    const uploaded = await upload(owner, { name: 'link.bin', content: Buffer.from('link content') });
    assert.equal(uploaded.response.status, 201);
    const id = uploaded.value.file.id;

    const { value: me } = await owner.json('/api/me');
    assert.equal(me.limits.linkTtlMs, 30 * 60 * 1000);
    const expiresInMs = 5 * 60 * 1000;
    const beforeMint = Date.now();
    const custom = await owner.json(`/api/files/${id}/link`, { method: 'POST', body: { expiresInMs } });
    assert.equal(custom.response.status, 200);
    assert.ok(Date.parse(custom.value.expiresAt) >= beforeMint + expiresInMs);
    assert.ok(Date.parse(custom.value.expiresAt) <= Date.now() + expiresInMs);
    for (const invalid of [0, me.limits.linkTtlMs + 1]) {
      const denied = await owner.json(`/api/files/${id}/link`, { method: 'POST', body: { expiresInMs: invalid } });
      assert.equal(denied.response.status, 400);
    }
    const ownerLink = await owner.json(`/api/files/${id}/link`, { method: 'POST', body: {} });
    assert.equal(ownerLink.response.status, 200);
    assert.match(ownerLink.value.url, /^\/d\/[A-Za-z0-9_-]+$/);
    assert.ok(ownerLink.value.expiresAt);

    const linkPath = ownerLink.value.url;
    const expiry = typeof ownerLink.value.expiresAt === 'number'
      ? (ownerLink.value.expiresAt < 1e12 ? ownerLink.value.expiresAt * 1000 : ownerLink.value.expiresAt)
      : Date.parse(ownerLink.value.expiresAt);
    assert.ok(expiry > Date.now(), 'temporary link should expire in the future');
    const anonymous = createClient(admin.baseUrl);
    await expectStatus(await anonymous.request(custom.value.url), [403, 404, 410]);
    const anonymousDownload = await anonymous.request(linkPath);
    assert.equal(anonymousDownload.status, 200, 'the random link is a scoped bearer credential for download managers');
    await anonymousDownload.arrayBuffer();
    const otherDownload = await otherClient.request(linkPath);
    assert.equal(otherDownload.status, 200, 'possession of the link grants temporary access under its creator limit');
    await otherDownload.arrayBuffer();
    const forbiddenMint = await otherClient.json(`/api/files/${id}/link`, { method: 'POST', body: {} });
    assert.equal(forbiddenMint.response.status, 404, 'another account cannot create a link to a private file');

    const ownerDownload = await owner.request(linkPath);
    assert.equal(ownerDownload.status, 200);
    assert.deepEqual(Buffer.from(await ownerDownload.arrayBuffer()), Buffer.from('link content'));

    const disabled = await admin.json(`/api/admin/users/${uploader.id}`, {
      method: 'PATCH',
      body: { enabled: false },
    });
    assert.equal(disabled.response.status, 200);
    const disabledLink = await owner.request(linkPath);
    await expectStatus(disabledLink, [401, 403, 404]);
    const disabledLogin = createClient(admin.baseUrl);
    const denied = await disabledLogin.json('/api/login', {
      method: 'POST',
      body: { username: uploader.username, password: 'Link-owner-pass-123!' },
    });
    await expectStatus(denied.response, [401, 403]);

    const revoke = await admin.json(`/api/files/${id}/links`, { method: 'DELETE' });
    assert.equal(revoke.response.status, 204);
    const revoked = await admin.request(linkPath);
    await expectStatus(revoked, [401, 403, 404, 410]);
  });
});

test('a user download limit is shared by 1, 4 and 8 concurrent ranges', async () => {
  await withApp({}, async ({ }, admin) => {
    await setup(admin);
    const limited = await createUser(admin, {
      username: 'slow-user',
      password: 'Slow-user-pass-123!',
      role: 'user',
      downloadRate: 32 * 1024,
      uploadRate: 0,
      quotaBytes: 0,
      maxConnections: 8,
      enabled: true,
    });
    const source = Buffer.alloc(128 * 1024, 0x5a);
    const uploaded = await upload(admin, { name: 'rate.bin', visibility: 'public', content: source });
    assert.equal(uploaded.response.status, 201);
    const slow = createClient(admin.baseUrl);
    await slow.login(limited.username, 'Slow-user-pass-123!');

    for (const count of [1, 4, 8]) {
      const ranges = splitRanges(source.length, count);
      const started = performance.now();
      const pieces = await Promise.all(ranges.map(([start, end]) => download(slow, uploaded.value.file.id, {
        headers: { Range: `bytes=${start}-${end}` },
      })));
      const elapsedSeconds = (performance.now() - started) / 1000;
      assert.ok(elapsedSeconds >= 3.2, `${count} connections completed in ${elapsedSeconds.toFixed(2)}s; expected shared ~32 KiB/s limit`);
      assert.equal(Buffer.concat(pieces.map((piece) => Buffer.from(piece.bytes))).length, source.length);
      assert.ok(elapsedSeconds < 15, `${count} connections took unexpectedly long: ${elapsedSeconds.toFixed(2)}s`);
    }
  });
});

test('last administrator cannot be disabled and state survives a restart', async () => {
  const app = await startApp({});
  const admin = createClient(app.baseUrl);
  try {
    await setup(admin);
    const protectedAdmin = await admin.json('/api/me');
    const guard = await admin.json(`/api/admin/users/${protectedAdmin.value.user.id}`, {
      method: 'PATCH',
      body: { enabled: false },
    });
    await expectStatus(guard.response, [400, 409]);
    const stillMe = await admin.json('/api/me');
    assert.equal(stillMe.response.status, 200);

    const persistent = await upload(admin, {
      name: 'persistent.txt',
      visibility: 'public',
      content: Buffer.from('persist me'),
    });
    assert.equal(persistent.response.status, 201);
    const dataDir = app.dataDir;
    await stopApp(app, false);

    const restarted = await createApp({
      requireMfa: false,
      dataDir,
      setupToken: SETUP_TOKEN,
      minFreeBytes: 0,
    });
    await new Promise((resolve, reject) => {
      restarted.server.once('error', reject);
      restarted.server.listen(0, '127.0.0.1', resolve);
    });
    const address = restarted.server.address();
    const restored = createClient(`http://127.0.0.1:${address.port}`);
    try {
      const status = await restored.json('/api/status');
      assert.deepEqual(status.value, { accountUrl: '/account.html' });
      await restored.login('admin', 'Admin-pass-123!');
      const files = await restored.json('/api/files?scope=all&q=persistent');
      assert.equal(files.response.status, 200);
      assert.equal(files.value.files.length, 1);
      assert.equal('sha256' in files.value.files[0], false);
      const restoredDownload = await download(restored, persistent.value.file.id);
      assert.equal(restoredDownload.response.status, 200);
      assert.equal(sha256(restoredDownload.bytes), persistent.value.file.sha256);
    } finally {
      await restarted.close();
    }
  } finally {
    // The app is stopped above before the restart branch. This guard only covers setup failures.
    if (app.server.listening) await stopApp(app, true);
    else await rm(app.dataDir, { recursive: true, force: true });
  }
});

test('cross-origin writes and admin endpoints reject untrusted access', async () => {
  await withApp({}, async ({ }, admin) => {
    await setup(admin);
    const badOrigin = await admin.json('/api/admin/users', { method: 'POST', headers: { Origin: 'https://evil.example' }, body: { username: 'attacker', password: 'test-password-123', role: 'admin' } });
    assert.equal(badOrigin.response.status, 403);
    await createUser(admin, { username: 'reader', password: 'Reader-password-123', role: 'user' });
    const reader = createClient(admin.baseUrl); await reader.login('reader', 'Reader-password-123');
    assert.equal((await reader.json('/api/admin/users')).response.status, 403);
    assert.equal((await reader.json('/api/admin/logs')).response.status, 403);
    const response = await admin.request('/api/me');
    const value = await response.json();
    assert.equal(value.user.password, undefined);
    assert.match(response.headers.get('content-security-policy'), /object-src 'none'/);
  });
});

test('temporary link expiration is enforced without a session', async () => {
  await withApp({ linkTtlMs: 150 }, async ({ baseUrl }, admin) => {
    await setup(admin);
    const { value } = await upload(admin, { name: 'expires.txt', content: Buffer.from('expires') });
    const { value: link } = await admin.json(`/api/files/${value.file.id}/link`, { method: 'POST', body: {} });
    const anonymous = createClient(baseUrl);
    const valid = await anonymous.request(link.url); assert.equal(valid.status, 200); await valid.arrayBuffer();
    await new Promise(resolve => setTimeout(resolve, 180));
    assert.equal((await anonymous.json(link.url)).response.status, 404);
  });
});

test('concurrent quota reservations and cancelled uploads leave no partial file', async () => {
  await withApp({}, async ({ dataDir }, admin) => {
    await setup(admin);
    await createUser(admin, { username: 'upload-slow', password: 'Upload-slow-pass-123', role: 'user', uploadRate: 8192, quotaBytes: 65536 });
    const slow = createClient(admin.baseUrl); await slow.login('upload-slow', 'Upload-slow-pass-123');
    const boundary = '----deer-test-cancel';
    const preamble = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="cancel.bin"\r\nContent-Type: application/octet-stream\r\n\r\n`);
    const ending = Buffer.from(`\r\n--${boundary}--\r\n`);
    const request = httpRequest(new URL('/api/files?name=cancel.bin', admin.baseUrl), {
      method: 'POST', headers: {
        Cookie: slow.cookie, Origin: new URL(admin.baseUrl).origin, 'X-CSRF-Token': slow.csrfToken,
        'X-File-Size': '65536', 'Content-Type': `multipart/form-data; boundary=${boundary}`,
        'Content-Length': String(preamble.length + 65536 + ending.length),
      }
    });
    request.on('error', () => { }); request.write(preamble); request.write(Buffer.alloc(32768));
    try {
      for (let i = 0; i < 100; i++) {
        const stats = await admin.json('/api/admin/stats');
        if (stats.value.activeUploads) break;
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      assert.equal((await admin.json('/api/admin/stats')).value.activeUploads, 1);
      const concurrent = await upload(slow, { name: 'overlapping.bin', content: Buffer.alloc(1) });
      assert.equal(concurrent.response.status, 413, 'in-flight bytes reserve account quota');
    } finally { request.destroy(); }
    for (let i = 0; i < 100; i++) {
      if (!(await readdir(join(dataDir, 'tmp'))).length && !(await admin.json('/api/admin/stats')).value.activeUploads) break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.deepEqual(await readdir(join(dataDir, 'tmp')), []);
    assert.equal((await slow.json('/api/files')).value.files.length, 0);
    const afterCancel = await upload(slow, { name: 'after.txt', content: Buffer.from('ok') });
    assert.equal(afterCancel.response.status, 201, 'cancel releases the quota reservation');
  });
});

test('connection cap and account disable terminate active downloads', async () => {
  await withApp({}, async ({ }, admin) => {
    await setup(admin);
    const limited = await createUser(admin, { username: 'single', password: 'Single-pass-123', role: 'user', downloadRate: 8192, maxConnections: 1 });
    const { value } = await upload(admin, { name: 'single.bin', visibility: 'public', content: Buffer.alloc(65536) });
    const reader = createClient(admin.baseUrl); await reader.login('single', 'Single-pass-123');
    const first = await reader.request(`/api/files/${value.file.id}/download`);
    assert.equal(first.status, 200);
    const reading = first.arrayBuffer().then(() => false, () => true);
    const second = await reader.json(`/api/files/${value.file.id}/download`);
    assert.equal(second.response.status, 429);
    const disabled = await admin.json(`/api/admin/users/${limited.id}`, { method: 'PATCH', body: { enabled: false } });
    assert.equal(disabled.response.status, 200);
    assert.equal(await reading, true, 'existing connection must be aborted');
    assert.equal((await reader.json('/api/me')).response.status, 401);
  });
});

test('uploads share their rate and different accounts have independent download budgets', async () => {
  await withApp({}, async ({ }, admin) => {
    await setup(admin);
    for (const username of ['budget-one', 'budget-two']) await createUser(admin, { username, password: 'Budget-password-123', role: 'user', downloadRate: 32768, uploadRate: 32768, maxConnections: 8 });
    const one = createClient(admin.baseUrl), two = createClient(admin.baseUrl);
    await one.login('budget-one', 'Budget-password-123'); await two.login('budget-two', 'Budget-password-123');
    const start = performance.now();
    const uploads = await Promise.all([1, 2, 3, 4].map(i => upload(one, { name: `budget-${i}.bin`, visibility: 'public', content: Buffer.alloc(16384, i) })));
    const elapsed = (performance.now() - start) / 1000;
    assert.ok(elapsed >= 1.8, `uploads exceeded aggregate rate in ${elapsed}`);
    assert.ok(uploads.every(r => r.response.status === 201));
    const id = uploads[0].value.file.id;
    const begin = performance.now();
    const downloads = await Promise.all([one, two].flatMap(client => [1, 2, 3, 4].map(() => download(client, id))));
    assert.ok(downloads.every(r => r.response.status === 200));
    const duration = (performance.now() - begin) / 1000;
    assert.ok(duration >= 1.4 && duration < 3.5, `independent account budgets should finish in ~2s, got ${duration}`);
  });
});

test('the site-wide bandwidth cap is shared across accounts, not granted to each', async () => {
  // Two accounts with NO per-account limit (downloadRate 0) downloading at the same time.
  // If the cap were applied per transfer instead of shared, the pair would finish in roughly
  // half the time, so the elapsed checks are what actually pin the aggregate behaviour.
  const globalDownloadRate = 64 * 1024;
  await withApp({ globalDownloadRate }, async ({ }, admin) => {
    await setup(admin);
    for (const username of ['site-a', 'site-b']) await createUser(admin, { username, password: 'Site-cap-pass-123', role: 'user', downloadRate: 0, maxConnections: 8 });
    const content = Buffer.alloc(64 * 1024, 7);
    const { value: uploaded } = await upload(admin, { name: 'site-cap.bin', visibility: 'public', content });
    const id = uploaded.file.id;
    const a = createClient(admin.baseUrl), b = createClient(admin.baseUrl);
    await a.login('site-a', 'Site-cap-pass-123'); await b.login('site-b', 'Site-cap-pass-123');

    const singleStart = performance.now();
    assert.equal((await download(a, id)).response.status, 200);
    const single = (performance.now() - singleStart) / 1000;

    const begin = performance.now();
    const both = await Promise.all([download(a, id), download(b, id)]);
    const shared = (performance.now() - begin) / 1000;
    assert.ok(both.every(result => result.response.status === 200));
    assert.equal(both[0].bytes.length, content.length);

    assert.ok(single >= 0.5, `a single 64 KiB download should be throttled to ~1s, got ${single}s`);
    assert.ok(shared >= 0.5, `concurrent downloads must share the cap, got ${shared}s`);
  });
});

test('password changes invalidate other sessions and download links', async () => {
  await withApp({}, async ({ }, admin) => {
    await setup(admin);
    const otherSession = createClient(admin.baseUrl); await otherSession.login('admin', 'Admin-pass-123!');
    const { value } = await upload(admin, { name: 'pw.txt', content: Buffer.from('private') });
    const { value: link } = await admin.json(`/api/files/${value.file.id}/link`, { method: 'POST', body: {} });
    const identity = await admin.json('/api/identity/verify', { method: 'POST', body: { currentPassword: 'Admin-pass-123!', action: 'password' } });
    assert.equal(identity.response.status, 200);
    assert.equal((await admin.json('/api/password', { method: 'POST', body: { verification: identity.value.verification, newPassword: 'Onlyletters1', confirmPassword: 'Different1' } })).response.status, 400,
      'new password confirmation must match');
    const changed = await admin.json('/api/password', { method: 'POST', body: { verification: identity.value.verification, newPassword: 'Aa1aaaaa', confirmPassword: 'Aa1aaaaa' } });
    assert.equal(changed.response.status, 200);
    assert.equal((await admin.json('/api/password', { method: 'POST', body: { verification: identity.value.verification, newPassword: 'Bb2@bbbb', confirmPassword: 'Bb2@bbbb' } })).response.status, 403,
      'identity verification is one-time');
    assert.equal((await admin.json('/api/me')).response.status, 200);
    assert.equal((await otherSession.json('/api/me')).response.status, 401);
    assert.equal((await otherSession.json(link.url)).response.status, 404);
    const fresh = createClient(admin.baseUrl); await fresh.login('admin', 'Aa1aaaaa');
  });
});

test('disk reserve rejects uploads before writing data', async () => {
  const disk = await statfs(await getTestRunDirectory());
  await withApp({ minFreeBytes: Math.ceil(disk.blocks * disk.bsize) }, async ({ dataDir }, admin) => {
    await setup(admin);
    const denied = await upload(admin, { name: 'no-room.txt', content: Buffer.from('x') });
    assert.equal(denied.response.status, 507);
    assert.equal((await admin.json('/api/files')).value.files.length, 0);
    assert.deepEqual(await readdir(join(dataDir, 'tmp')), []);
  });
});

test('SQLite exclusive ownership prevents concurrent processes from bypassing account limits', async () => {
  await withApp({}, async ({ dataDir }, admin) => {
    await setup(admin);
    await assert.rejects(() => createApp({ dataDir, minFreeBytes: 0 }), /locked|busy/i);
    assert.equal((await admin.json('/api/me')).response.status, 200);
  });
});

test('frontend and admin have distinct entries and admin-only login/session enforcement', async () => {
  await withApp({}, async ({ baseUrl }, admin) => {
    const front = await fetch(baseUrl + '/');
    const frontHTML = await front.text();
    assert.equal(front.status, 200);
    assert.match(frontHTML, /data-surface="client"/);
    assert.match(frontHTML, /src="\/download\/download-entry\.js"/);
    for (const path of ['/files', '/files/%E8%B5%84%E6%96%99/2026', '/my-files', '/my-files/%E8%B5%84%E6%96%99/2026', '/settings/password', '/file/00000000-0000-0000-0000-000000000000']) {
      const page = await fetch(baseUrl + path);
      assert.equal(page.status, 200, path);
      assert.match(await page.text(), /data-surface="client"/, path);
    }
    // userForm/userDialog exist in both entries, so only the admin script is a valid discriminator.
    assert.doesNotMatch(frontHTML, /src="\/console\/admin-console\.js"/);
    // Every legacy /admin* page path is a hard 404 (the admin surface lives on ADMIN_ORIGIN now);
    // only the assets stay on the public host. Routing across hosts is covered by the next test.
    for (const legacy of ['/admin', '/admin.html', '/admin/']) {
      const gone = await fetch(baseUrl + legacy, { redirect: 'manual' });
      assert.equal(gone.status, 404, legacy);
      await gone.arrayBuffer();
    }
    const visitor = createClient(baseUrl);
    assert.equal((await visitor.json('/api/admin/session')).response.status, 401);
    await setup(admin);
    await createUser(admin, { username: 'front-only', password: 'Front-only-password-123', role: 'user' });
    const ordinary = createClient(baseUrl);
    const denied = await ordinary.json('/api/admin/login', { method: 'POST', body: { username: 'front-only', password: 'Front-only-password-123' } });
    assert.equal(denied.response.status, 403);
    assert.equal(ordinary.cookie, '', 'denied admin login must not create a session');
    await ordinary.login('front-only', 'Front-only-password-123');
    assert.equal((await ordinary.json('/api/me')).response.status, 200);
    assert.equal((await ordinary.json('/api/admin/session')).response.status, 403);
    const adminLogin = await visitor.json('/api/admin/login', { method: 'POST', body: { username: 'admin', password: 'Admin-pass-123!' } });
    assert.equal(adminLogin.response.status, 200);
    assert.equal((await visitor.json('/api/admin/session')).value.user.role, 'admin');
    for (const url of ['/app.js', '/client.js', '/theme.js', '/styles.css', '/icons.svg', '/fonts/manrope-latin.woff2', '/catalog.js', '/security-ui.js', '/site-config.js', '/sidebar-resize.js', '/web.ico']) {
      const resource = await fetch(baseUrl + url); assert.equal(resource.status, 200, url); await resource.arrayBuffer();
    }
    // The unreferenced logo.svg was removed; it must 404 rather than ship as dead weight.
    const removed = await fetch(baseUrl + '/logo.svg'); assert.equal(removed.status, 404); await removed.arrayBuffer();
  });
});

// The host split is the part that cannot be exercised through fetch: a client is not allowed to
// forge the Host header, so these requests go out over raw http with an explicit Host, exactly as
// an operator's browser would when it opens the console domain.
test('ADMIN_ORIGIN 决定管理面：根路径出管理站，旧的 /admin* 路径始终 404', async () => {
  const publicOrigin = 'https://site.example.test';
  const adminOrigin = 'https://console.example.test';
  const publicHost = new URL(publicOrigin).host;
  const adminHost = new URL(adminOrigin).host;
  await withApp({ publicOrigin, adminOrigin }, async ({ baseUrl }) => {
    const downloadStatus = await requestAsHost(baseUrl, '/api/status', publicHost);
    assert.deepEqual(JSON.parse(downloadStatus.body), { accountUrl: '/account.html' });
    const authSession = await requestAsHost(baseUrl, '/api/auth/session', adminHost);
    assert.equal(authSession.status, 200);
    const { auth_page: authPage } = JSON.parse(authSession.body);
    assert.match(authPage, /^[a-f0-9]{32}$/);
    const challengePath = '/api/auth/credential-challenge?auth_page=' + authPage;
    assert.equal((await requestAsHost(baseUrl, challengePath, adminHost)).status, 200);
    assert.equal((await requestAsHost(baseUrl, challengePath, publicHost)).status, 401);
    assert.notEqual((await requestAsHost(baseUrl, '/api/auth/page-session', adminHost)).status, 200);
    const consoleStatus = await requestAsHost(baseUrl, '/api/status', adminHost);
    assert.deepEqual(JSON.parse(consoleStatus.body), { publicUrl: publicOrigin, accountUrl: '/account.html', setupRequired: true });
    for (const path of ['/admin.js', '/console/admin-console.js', '/console/storage-overview.js']) {
      assert.equal((await requestAsHost(baseUrl, path, publicHost)).status, 404);
    }
    const adminRoot = await requestAsHost(baseUrl, '/', adminHost);
    assert.equal(adminRoot.status, 200);
    assert.match(adminRoot.body, /data-surface="admin"/);
    assert.match(adminRoot.body, /src="\/console\/admin-console\.js"/);
    assert.match(adminRoot.body, /id="userForm"/);

    // /index.html on the console host canonicalises to the root.
    for (const [url, host, status, surface] of [
      ['/console/', adminHost, 200, 'admin'], ['/download/', publicHost, 200, 'client'],
      ['/auth/log-in', adminHost, 200, 'admin'], ['/auth/log-in', publicHost, 200, 'client'],
      ['/users/recovery-codes', adminHost, 404], ['/users/recovery-codes', publicHost, 404],
      ['/api/admin/recovery-codes', publicHost, 404],
      ['/console/', publicHost, 404], ['/console/index.html', publicHost, 404],
      ['/console/admin-console.js', publicHost, 404], ['/download/', adminHost, 404],
    ]) {
      const entry = await requestAsHost(baseUrl, url, host);
      assert.equal(entry.status, status, url);
      if (surface) assert.ok(entry.body.includes(`data-surface="${surface}"`));
    }
    const adminIndex = await requestAsHost(baseUrl, '/index.html', adminHost);
    assert.equal(adminIndex.status, 308);
    assert.equal(adminIndex.headers.location, '/');

    // The public host still serves the client entry and never the admin entry.
    const publicRoot = await requestAsHost(baseUrl, '/', publicHost);
    assert.equal(publicRoot.status, 200);
    assert.match(publicRoot.body, /data-surface="client"/);
    assert.doesNotMatch(publicRoot.body, /src="\/console\/admin-console\.js"/);

    // Even on the console host the legacy paths stay gone — no redirect back into service.
    for (const legacy of ['/admin', '/admin.html', '/admin/']) {
      assert.equal((await requestAsHost(baseUrl, legacy, adminHost)).status, 404, `admin host ${legacy}`);
      assert.equal((await requestAsHost(baseUrl, legacy, publicHost)).status, 404, `public host ${legacy}`);
    }
  });
});

test('request logs exclude the admin host but retain the same request on the public host', async () => {
  const publicOrigin = 'https://site.example.test';
  const adminOrigin = 'https://console.example.test';
  const app = await startApp({ publicOrigin, adminOrigin });
  const path = '/log-host-test';
  try {
    try {
      for (const origin of [adminOrigin, publicOrigin]) {
        const response = await requestAsHost(app.baseUrl, path, new URL(origin).host);
        assert.equal(response.status, 404);
      }
    } finally {
      await stopApp(app, false);
    }
    const db = new DatabaseSync(join(app.dataDir, 'deer-drive.sqlite'), { readOnly: true });
    try {
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM request_logs').get().n, 1);
      assert.equal(db.prepare('SELECT path FROM request_logs').get().path, path);
    } finally {
      db.close();
    }
    const dir = join(app.dataDir, 'logs');
    const days = (await readdir(dir)).filter(name => name.endsWith('.jsonl'));
    const lines = await Promise.all(days.map(name => readFile(join(dir, name), 'utf8')));
    const requests = lines.join('').split('\n').filter(Boolean).map(line => JSON.parse(line)).filter(row => Number.isInteger(row.status));
    assert.deepEqual(requests.map(row => row.path), [path]);
  } finally {
    await rm(app.dataDir, { recursive: true, force: true });
  }
});

test('health, status and encrypted-login failure paths are safe', async () => {
  await withApp({}, async ({ baseUrl }, admin) => {
    for (const query of ['', '?auth_page=wrong', '?auth_page=' + '1'.repeat(32), '?auth_page=' + '1'.repeat(32) + '&auth_page=' + '2'.repeat(32)]) {
      const invalid = await fetch(baseUrl + '/api/auth/credential-challenge' + query);
      assert.equal(invalid.status, 401);
      assert.equal((await invalid.json()).error.message, '会话无效');
    }
    const health = await fetch(baseUrl + '/api/health');
    assert.equal(health.status, 200); assert.deepEqual(await health.json(), { ok: true });
    for (const path of ['/username-verication', '/email-verification', '/reset-password', '/forgot-password']) {
      const recovery = await fetch(baseUrl + path);
      assert.equal(recovery.status, 200);
      assert.equal(recovery.headers.get('cache-control'), 'no-store');
      assert.equal(recovery.headers.get('referrer-policy'), 'no-referrer');
      const markup = await recovery.text();
      assert.match(markup, /data-surface="client"/);
      assert.match(markup, /class="boot-copy">正在准备重置密码\.\.\.</);
      assert.doesNotMatch(markup, /DeerDrive Looding/);
    }
    const login = await fetch(baseUrl + '/auth/log-in?auth_page=unused');
    assert.match(await login.text(), /class="boot-copy">正在准备登录\.\.\.</);
    assert.match(await (await fetch(baseUrl + '/')).text(), /class="boot-copy">DeerDrive Looding\.\.\.\.</);
    const status = await fetch(baseUrl + '/api/status');
    assert.equal(status.status, 200);
    const statusValue = await status.json();
    assert.deepEqual(statusValue, { accountUrl: '/account.html' });
    await setup(admin);
    // The challenge is single-use: replaying the same envelope must fail, and a tampered
    // ciphertext must not authenticate even though its shape is valid. Origin must still be
    // sent, so send the envelope manually instead of letting the client mint a fresh challenge.
    const challenge = await admin.json('/api/auth/credential-challenge');
    const envelope = loginEnvelope(challenge.value, 'admin', 'Admin-pass-123!');
    const first = await admin.json('/api/login', { method: 'POST', body: envelope, headers: { 'X-CSRF-Token': challenge.value.csrfToken } });
    assert.equal(first.response.status, 200);
    assert.deepEqual(Object.keys(first.value).sort(), ['csrfToken', 'ok']);
    assert.equal(first.value.ok, true);
    assert.notEqual(first.value.csrfToken, challenge.value.csrfToken, 'the session has its own token');
    const me = await admin.json('/api/me');
    assert.equal(me.response.status, 200);
    assert.equal(me.value.csrfToken, first.value.csrfToken);
    const replay = await admin.json('/api/login', { method: 'POST', body: envelope, headers: { 'X-CSRF-Token': challenge.value.csrfToken } });
    assert.equal(replay.response.status, 401, 'a used challenge cannot be replayed');
    const differentPage = await admin.json('/api/auth/credential-challenge');
    const otherPage = (await (await fetch(baseUrl + '/api/auth/session')).json()).auth_page;
    const mismatched = await admin.json('/api/login?auth_page=' + otherPage, {
      method: 'POST', body: loginEnvelope(differentPage.value, 'admin', 'Admin-pass-123!'),
      headers: { 'X-CSRF-Token': differentPage.value.csrfToken },
    });
    assert.equal(mismatched.response.status, 401, 'another page cannot use the challenge');
    const fresh = await admin.json('/api/auth/credential-challenge');
    const tampered = { ...loginEnvelope(fresh.value, 'admin', 'Admin-pass-123!') };
    tampered.tag = Buffer.from(tampered.tag, 'base64url').fill(0).toString('base64url');
    const forged = await admin.json('/api/login', { method: 'POST', body: tampered, headers: { 'X-CSRF-Token': fresh.value.csrfToken } });
    assert.equal(forged.response.status, 400, 'a tampered GCM tag must be rejected');
    assert.equal(JSON.stringify(forged.value).includes('Admin-pass-123!'), false);
  });
});

test('visibility can be switched and revoked sessions stop working', async () => {
  await withApp({}, async ({ }, admin) => {
    await setup(admin);
    const { value: uploaded } = await upload(admin, { name: 'switch.txt', content: Buffer.from('switch') });
    const id = uploaded.file.id;
    assert.equal((await admin.json(`/api/files/${id}/visibility`, { method: 'PATCH', body: { visibility: 'public' } })).value.ok, true);
    assert.equal((await admin.json(`/api/files/${id}/visibility`, { method: 'PATCH', body: { visibility: 'private' } })).value.ok, true);
    assert.equal((await admin.json(`/api/files/${id}/visibility`, { method: 'PATCH', body: { visibility: 'shared' } })).response.status, 400, 'legacy shared value is rejected');
    // revoke-all drops this session, so the next authenticated call must fail.
    const other = createClient(admin.baseUrl);
    await other.login('admin', 'Admin-pass-123!');
    assert.equal((await other.json('/api/sessions/revoke-all', { method: 'POST', body: {} })).response.status, 204);
    assert.equal((await other.json('/api/me')).response.status, 401);
    assert.equal((await admin.json('/api/me')).response.status, 401, 'revoke-all clears every session for the account');
  });
});

test('bulk user deletion preserves owned files, revokes links and protects the last administrator', async () => {
  await withApp({}, async ({ }, admin) => {
    await setup(admin);
    const doomed = await createUser(admin, { username: 'doomed', password: 'Doomed-password-123', role: 'user' });
    await createUser(admin, { username: 'keeper', password: 'Keeper-password-123', role: 'user' });
    const doomedClient = createClient(admin.baseUrl);
    await doomedClient.login('doomed', 'Doomed-password-123');
    const { value: owned } = await upload(doomedClient, { name: 'owned.txt', content: Buffer.from('owned') });
    const link = await doomedClient.json(`/api/files/${owned.file.id}/link`, { method: 'POST', body: {} });
    assert.equal(link.response.status, 200);
    const self = await admin.json('/api/admin/users').then(result => result.value.users.find(user => user.username === 'admin'));
    // Self-deletion and last-admin deletion are both refused.
    assert.equal((await admin.json('/api/admin/users', { method: 'DELETE', body: { ids: [self.id] } })).response.status, 400);
    const removed = await admin.json('/api/admin/users', { method: 'DELETE', body: { ids: [doomed.id] } });
    assert.equal(removed.value.deleted, 1);
    assert.deepEqual(removed.value, { deleted: 1 });
    const preserved = (await admin.json('/api/files')).value.files.find(file => file.id === owned.file.id);
    assert.equal(preserved.ownerName, 'admin', 'deleted user files move to the acting administrator');
    assert.deepEqual(Buffer.from((await download(admin, owned.file.id)).bytes), Buffer.from('owned'));
    const expiredLink = await createClient(admin.baseUrl).request(link.value.url);
    assert.equal(expiredLink.status, 404, 'temporary links for the removed account files are revoked');
    const remaining = (await admin.json('/api/admin/users')).value.users.map(user => user.username);
    assert.deepEqual(remaining, ['admin', 'keeper']);
  });
});

test('suspicious requests are recorded as request telemetry, not as operations', async () => {
  await withApp({}, async ({ }, admin) => {
    await setup(admin);
    const probe = createClient(admin.baseUrl);
    await probe.login('admin', 'Admin-pass-123!');
    // attackRisk matches the raw (non-percent-encoded) query string, so a traversal marker
    // there is what raises the risk score.
    const literal = '/api/files?q=%2e%2e%2f%2e%2e%2fetc%2fpasswd';
    assert.equal(attackRisk(literal) > 0, true, 'traversal marker must score');
    const response = await probe.request(literal);
    assert.ok([200, 400, 404].includes(response.status), `unexpected ${response.status}`);
    await response.arrayBuffer();
    // Static assets and unknown paths are logged too, because request logging is not limited
    // to API calls ("store all requests").
    await (await admin.request('/styles.css')).arrayBuffer();
    assert.equal((await admin.request('/no-such-file.txt')).status, 404);
    // Every request is captured here, including the suspicious one.
    const { requests, total } = (await admin.json('/api/admin/requests')).value;
    assert.ok(total > 0);
    assert.ok(requests.some(row => String(row.path).startsWith('/api/files')), 'the probe is in the request log');
    assert.ok(requests.some(row => row.path === '/styles.css' && row.status === 200), 'static assets are logged');
    assert.ok(requests.some(row => row.path === '/no-such-file.txt' && row.status === 404), '404s are logged');
    // ...while the operations trail stays free of telemetry.
    const logs = (await admin.json('/api/admin/logs')).value.logs;
    assert.equal(logs.some(row => ['suspicious_request', 'request_denied', 'permission_denied', 'auth_failed'].includes(row.action)), false, 'operations must not contain telemetry');
    // Login is audited with the method that was actually used (deploy/passkeys.md: 账密 /
    // 通行密钥 / 账密 + 2FA / 账密 + 通行密钥). This case is a plain password login, so the
    // recorded action is login_password; the bare 'login' action no longer exists.
    assert.equal(logs.some(row => row.action === 'login_password'), true, 'operations must record how the login happened');
  });
});

test('admin event views attribute sessions and return the full request day across volumes', async () => {
  await withApp({ requestLogLimit: 100 }, async ({ baseUrl }, admin) => {
    await setup(admin);
    await createUser(admin, { username: 'reader', password: 'Reader-pass-123!', role: 'user' });
    const reader = createClient(baseUrl);
    await reader.login('reader', 'Reader-pass-123!');
    await upload(reader, { name: 'reader.txt', content: Buffer.from('reader') });

    const combined = createClient(baseUrl);
    combined.cookie = `${reader.cookie}; ${admin.cookie}`;
    await (await combined.request('/styles.css', { headers: { Referer: `${baseUrl}/#all` } })).arrayBuffer();
    await (await combined.request('/styles.css', { headers: { Referer: `${baseUrl}/admin/#logs` } })).arrayBuffer();
    await (await combined.request('/api/status', { headers: { Referer: `${baseUrl}/#all` } })).arrayBuffer();
    await (await combined.request('/api/status', { headers: { Referer: `${baseUrl}/admin/#logs` } })).arrayBuffer();
    const adminFront = createClient(baseUrl);
    await adminFront.login('admin', 'Admin-pass-123!');
    const sameAccount = createClient(baseUrl);
    sameAccount.cookie = `${adminFront.cookie}; ${admin.cookie}`;
    await (await sameAccount.request('/styles.css')).arrayBuffer();
    await (await createClient(baseUrl).request('/styles.css')).arrayBuffer();

    const { requests: attributed } = (await admin.json('/api/admin/requests')).value;
    assert.ok(attributed.some(row => row.path === '/styles.css' && row.username === 'reader'), 'front-end referer selects the user session');
    assert.ok(attributed.some(row => row.path === '/api/status' && row.username === 'reader'), 'public bootstrap calls inherit the user session');
    assert.ok(attributed.some(row => row.path === '/styles.css' && row.username === 'admin'), 'admin referer selects the admin session');
    assert.ok(attributed.some(row => row.path === '/api/status' && row.username === 'admin'), 'admin bootstrap calls inherit the admin session');
    assert.ok(attributed.some(row => row.path === '/styles.css' && row.username === ''), 'anonymous requests have an empty actor');

    const { value: uploaded } = await upload(admin, { name: 'pagination.txt', content: Buffer.from('pagination') });
    for (let index = 0; index < 101; index += 1) assert.equal((await download(admin, uploaded.file.id)).response.status, 200);
    const logsPageOne = (await admin.json('/api/admin/logs?page=0')).value;
    const logsPageTwo = (await admin.json(`/api/admin/logs?page=1&snapshot=${logsPageOne.snapshot}`)).value;
    assert.equal(logsPageOne.pageSize, 100);
    assert.equal(logsPageOne.page, 0);
    assert.equal(logsPageTwo.page, 1);
    assert.ok(logsPageOne.totalPages >= 2);
    assert.equal(logsPageOne.logs.length, 100);
    assert.ok(logsPageTwo.logs.length > 0 && logsPageTwo.logs.length <= 100);
    assert.equal(logsPageOne.logs.some(row => logsPageTwo.logs.some(other => other.id === row.id)), false);
    const readerLogs = (await admin.json('/api/admin/logs?username=reader')).value;
    assert.equal(readerLogs.logs.some(row => row.action === 'upload' && row.username === 'reader'), true);
    const clampedLogs = (await admin.json('/api/admin/logs?page=999999')).value;
    assert.equal(clampedLogs.page, Math.max(0, clampedLogs.totalPages - 1));

    const burst = await Promise.all(Array.from({ length: 205 }, () => fetch(new URL('/styles.css', baseUrl))));
    await Promise.all(burst.map(response => response.arrayBuffer()));
    const today = (await admin.json('/api/admin/requests')).value.date;
    const { requests, total, cursor } = (await admin.json(`/api/admin/requests?date=${today}`)).value;
    assert.equal(requests.length, total);
    assert.ok(requests.filter(row => row.path === '/styles.css').length >= burst.length);
    assert.deepEqual(Object.keys(requests[0]), ['start_date', 'username', 'ip', 'method', 'request_id', 'path', 'status', 'request_time']);
    assert.equal(typeof requests[0].status, 'number');
    await (await fetch(new URL('/new-request-for-log-sync', baseUrl))).arrayBuffer();
    const next = (await admin.json(`/api/admin/requests?date=${today}&after=${cursor}`)).value;
    assert.deepEqual(next.requests.map(row => row.path), ['/new-request-for-log-sync']);
    const unchanged = (await admin.json(`/api/admin/requests?date=${today}&after=${next.cursor}`)).value;
    assert.equal(unchanged.cursor, next.cursor);
    assert.deepEqual(unchanged.requests, []);
    const errors = (await admin.json(`/api/admin/requests?date=${today}&level=error`)).value;
    const expectedErrors = [...next.requests, ...requests].filter(row => row.status >= 400 && row.status < 600);
    assert.deepEqual(errors.requests, expectedErrors);
    assert.equal(errors.total, expectedErrors.length);
    const watchURL = `/api/admin/requests?date=${today}&after=${next.cursor}&level=error`;
    const stream = await admin.request(watchURL, { headers: { Accept: 'text/event-stream' }, signal: AbortSignal.timeout(5000) });
    assert.match(stream.headers.get('content-type'), /^text\/event-stream/);
    const notifications = stream.body.pipeThrough(new TextDecoderStream()).getReader();
    let lastEventId;
    try {
      assert.equal((await notifications.read()).value, ': connected\n\n');
      assert.equal((await fetch(new URL('/styles.css', baseUrl))).status, 200);
      await (await fetch(new URL('/notify-log-watcher', baseUrl))).arrayBuffer();
      const event = (await notifications.read()).value;
      const delta = (await admin.json(watchURL)).value;
      assert.deepEqual(delta.requests.map(row => row.path), ['/notify-log-watcher']);
      lastEventId = String(delta.cursor);
      assert.equal(event, `id: ${lastEventId}\ndata: ${JSON.stringify({ date: today, requests: delta.requests, cursor: delta.cursor })}\n\n`);
    } finally { await notifications.cancel(); }
    await (await fetch(new URL('/request-while-disconnected', baseUrl))).arrayBuffer();
    const resumed = await admin.request(watchURL, { headers: { Accept: 'text/event-stream', 'Last-Event-ID': lastEventId }, signal: AbortSignal.timeout(12000) });
    const replay = resumed.body.pipeThrough(new TextDecoderStream()).getReader();
    try {
      const event = (await replay.read()).value;
      const received = JSON.parse(event.split('\n').find(line => line.startsWith('data: ')).slice(6));
      assert.deepEqual(received.requests.map(row => row.path), ['/request-while-disconnected']);
      const packet = (await replay.read()).value;
      assert.match(packet, /^event: heartbeat\ndata: [0-9a-f-]{36}\n\n$/);
      const token = packet.split('\n')[1].slice(6);
      const acknowledge = () => admin.request('/api/admin/requests', { method: 'POST', headers: { 'X-Deer-Log-Heartbeat': token } });
      assert.equal((await acknowledge()).status, 204);
      assert.equal((await acknowledge()).status, 403, 'a heartbeat can only be acknowledged once');
    } finally { await replay.cancel(); }
    assert.equal((await admin.json('/api/admin/requests?page=0')).response.status, 400);
    assert.equal((await admin.json('/api/admin/logs?page=-1')).response.status, 400);
    assert.equal((await admin.json('/api/admin/requests?username=not%20valid')).response.status, 400);
    assert.equal((await admin.json('/api/admin/requests?date=2026-02-30')).response.status, 400);
    const emptyDay = (await admin.json('/api/admin/requests?date=2000-01-01')).value;
    assert.equal(emptyDay.date, '2000-01-01');
    assert.equal(emptyDay.total, 0);
  });
});

test('request identity waits for successful login and keeps client and proxy addresses', async () => {
  await withApp({ trustedProxies: '127.0.0.1', adminAllowedIps: '198.51.100.10' }, async ({ baseUrl }, admin) => {
    admin.ip = '198.51.100.10';
    await setup(admin, 'deer');
    await createUser(admin, { username: 'test1', password: 'Test1-password-123!', role: 'user' });

    const switching = createClient(baseUrl);
    switching.cookie = admin.cookie;
    switching.ip = '203.0.113.25';
    const failed = await switching.json('/api/login', { method: 'POST', body: { username: 'test1', password: 'Wrong-password-123!' } });
    assert.equal(failed.response.status, 401);
    const loggedIn = await switching.json('/api/login', { method: 'POST', body: { username: 'test1', password: 'Test1-password-123!' } });
    assert.equal(loggedIn.response.status, 200);
    const broken = createClient(baseUrl);
    broken.cookie = `${admin.cookie}; deer_session=invalid`;
    broken.ip = '203.0.113.25';
    assert.equal((await broken.json('/api/me', { headers: { Referer: `${baseUrl}/#all` } })).response.status, 401);

    const { requests } = (await admin.json('/api/admin/requests')).value;
    const test1 = requests.filter(row => row.username === 'test1');
    assert.ok(test1.some(row => row.path === '/api/login' && row.status === 200), 'successful login belongs to the verified account');
    const anonymous = requests.filter(row => row.username === '');
    const rejected = anonymous.find(row => row.path === '/api/login' && row.status === 401);
    assert.ok(rejected, 'failed login stays anonymous even when an old account cookie is present');
    assert.equal(rejected.ip, '203.0.113.25');
    assert.ok(anonymous.some(row => row.path === '/api/me' && row.status === 401), 'failed session authentication stays anonymous');
    const deer = requests.filter(row => row.username === 'deer');
    assert.equal(deer.some(row => row.path === '/api/login'), false, 'old session user is not copied onto another account login');
  });
});

test('early account-host rejections retain trusted proxy log metadata', async () => {
  const accountOrigin = 'http://account.example.test';
  await withApp({ accountOrigin, trustedProxies: '127.0.0.1', adminAllowedIps: '198.51.100.10' }, async ({ baseUrl }, admin) => {
    admin.ip = '198.51.100.10';
    await setup(admin, 'deer');
    const requestId = '0123456789abcdef0123456789abcdef';
    const scan = await requestAsHost(baseUrl, '/.env.local', new URL(accountOrigin).host, {
      'x-real-ip': '203.0.113.44', 'x-deer-request-id': requestId, 'x-deer-request-start': '1800000000.123',
    });
    assert.equal(scan.status, 404);
    const requests = (await admin.json('/api/admin/requests')).value.requests;
    const rejected = requests.find(row => row.path === '/.env.local');
    assert.ok(rejected);
    assert.equal(rejected.ip, '203.0.113.44');
    assert.equal(rejected.username, '');
    assert.equal(rejected.request_id, requestId);
    assert.equal(rejected.start_date, '2027-01-15T16:00:00.123+08:00');
  });
});

test('direct requests cannot set log IP, time or request ID through proxy headers', async () => {
  await withApp({ trustedProxies: '' }, async ({ baseUrl }, admin) => {
    await setup(admin, 'deer');
    const requestId = '0123456789abcdef0123456789abcdef';
    const started = Date.now();
    const { response } = await admin.json('/api/log-metadata-test', { headers: {
      'x-real-ip': '203.0.113.44', 'x-deer-request-id': requestId, 'x-deer-request-start': '1000000000.123',
    } });
    assert.equal(response.status, 404);
    const { value } = await admin.json('/api/admin/requests');
    const row = value.requests.find(row => row.path === '/api/log-metadata-test');
    assert.equal(row.ip, '127.0.0.1');
    assert.notEqual(row.request_id, requestId);
    assert.ok(Date.parse(row.start_date) >= started);
  });
});
