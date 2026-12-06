import { createTestDirectory } from './test-output.mjs';
// 上传按 sha256 去重的验收探针：一份字节，多条索引。
//
// 契约（照设计落地，不看实现细节）：
//   - 同一内容重复上传只留一份物理文件，files 表仍各有一行；
//   - 每条索引自带 id/name/folder/visibility/ownerId，blobId 指向同一条 blob；
//   - 删除只摘索引，最后一个引用消失才删字节；字节删不掉时记录写回、可重试；
//   - 老库（没有 blobId 列 / blobId 为空）启动后被回填，字节不搬家；
//   - 启动对账清掉孤儿字节与已退休（refCount<=0）的 blob 行。
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readdir, rm, unlink, writeFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import test from 'node:test';

import { createApp } from '../server/app.mjs';
import { createSession } from './script-session.mjs';
import { multipartFile } from './test-crypto.mjs';
import { prepareUpload } from '../public/uploads/upload-hash.js';

const SETUP_TOKEN = 'dedup-probe-token-long-enough-1234';
const ADMIN_PASSWORD = 'Admin-pass-123!';
const USER_PASSWORD = 'Dedup-pass-123!';
const sha256 = value => createHash('sha256').update(value).digest('hex');

async function newDataDir() {
  return createTestDirectory('deer-dedup-');
}

async function bootApp(dataDir, options = {}) {
  const app = await createApp({ requireMfa: false, dataDir, setupToken: SETUP_TOKEN, minFreeBytes: 0, ...options });
  await new Promise((resolve, reject) => {
    app.server.once('error', reject);
    app.server.listen(0, '127.0.0.1', resolve);
  });
  return { app, baseUrl: `http://127.0.0.1:${app.server.address().port}` };
}

async function setupAdmin(baseUrl) {
  const session = createSession(baseUrl);
  await session.setup(SETUP_TOKEN, 'admin', ADMIN_PASSWORD);
  return session;
}

async function createUser(admin, payload) {
  const { response, value } = await admin.json('/api/admin/users', { method: 'POST', body: payload });
  assert.equal(response.status, 201, `create user failed: ${response.status} ${JSON.stringify(value)}`);
  return value.user;
}

async function loginAs(baseUrl, username, password = USER_PASSWORD) {
  const session = createSession(baseUrl);
  await session.login(username, password);
  return session;
}

async function listed(session, scope = 'all') {
  const { response, value } = await session.json(`/api/files?scope=${scope}&pageSize=100`);
  assert.equal(response.status, 200, `listing failed: ${response.status} ${JSON.stringify(value)}`);
  return value.files;
}

async function remove(session, id) {
  return session.json(`/api/files/${id}`, { method: 'DELETE', body: {} });
}

async function download(session, id) {
  const response = await session.fetch(`/api/files/${id}/download`);
  return { response, bytes: Buffer.from(await response.arrayBuffer()) };
}

/** 物理文件名即 blob id：files/<entry> 有几个条目，就是磁盘上存了几份字节。 */
async function storedEntries(dataDir) {
  return (await readdir(join(dataDir, 'files'))).sort();
}

// 库只在对端关闭后读：应用连接带 EXCLUSIVE 锁，同进程再开一条会撞上 "database is locked"。
// 读出的是 null 原型对象，摊平成普通对象再比对。
function readRows(dataDir, sql, ...args) {
  const db = new DatabaseSync(join(dataDir, 'deer-drive.sqlite'));
  try { return db.prepare(sql).all(...args).map(row => ({ ...row })); } finally { db.close(); }
}

function execSql(dataDir, sql) {
  const db = new DatabaseSync(join(dataDir, 'deer-drive.sqlite'));
  try { db.exec(sql); } finally { db.close(); }
}

test('same content uploaded twice keeps one physical copy and two records', async () => {
  const dataDir = await newDataDir();
  let app;
  try {
    const boot = await bootApp(dataDir);
    app = boot.app;
    const admin = await setupAdmin(boot.baseUrl);
    await createUser(admin, {
      username: 'dedup-one', password: USER_PASSWORD, role: 'user',
      downloadRate: 0, uploadRate: 0, quotaBytes: 0, maxConnections: 4, enabled: true,
    });
    const user = await loginAs(boot.baseUrl, 'dedup-one');
    const content = Buffer.from('同一条字节，两条索引 · dedup #1');
    const first = await user.upload({ name: 'one.txt', folder: '资料', visibility: 'private', content });
    const second = await user.upload({ name: 'two.txt', folder: '归档', visibility: 'public', content });

    assert.notEqual(first.id, second.id, '每次上传都是一条独立的记录');
    assert.equal(first.sha256, sha256(content));
    assert.equal(second.sha256, first.sha256);
    assert.equal(first.name, 'one.txt');
    assert.equal(second.name, 'two.txt');
    assert.equal(first.folder, '资料');
    assert.equal(second.folder, '归档');
    assert.equal(second.visibility, 'public');
    assert.equal(first.ownerId, second.ownerId);
    // 去重是内部实现：响应里不许出现任何能判断“这份内容已存在”的字段。
    assert.equal('blobId' in first, false);
    assert.equal('blobId' in second, false);

    assert.deepEqual(await storedEntries(dataDir), [first.id], '磁盘上只应留一份字节');

    assert.equal((await listed(user, 'mine')).length, 2);
    const downloadedFirst = await download(user, first.id);
    const downloadedSecond = await download(user, second.id);
    assert.equal(downloadedFirst.response.status, 200);
    assert.equal(downloadedSecond.response.status, 200);
    assert.deepEqual(downloadedFirst.bytes, content);
    assert.deepEqual(downloadedSecond.bytes, content);

    await app.close(); app = null;
    const rows = readRows(dataDir, 'SELECT id,name,folder,visibility,ownerId,blobId FROM files ORDER BY name');
    assert.equal(rows.length, 2);
    assert.deepEqual(rows.map(row => row.blobId), [first.id, first.id], '两条索引指向同一条 blob');
    assert.deepEqual(readRows(dataDir, 'SELECT id,sha256,size,source,refCount FROM blobs'),
      [{ id: first.id, sha256: sha256(content), size: content.length, source: 'oss', refCount: 2 }]);

    // 再启动一次：回填只补"确实缺行"的 blob，既不给去重记录造幽灵行，也不会把两条索引算错。
    const restarted = await bootApp(dataDir);
    app = restarted.app;
    const user2 = createSession(restarted.baseUrl);
    await user2.login('dedup-one', USER_PASSWORD);
    assert.deepEqual((await listed(user2, 'mine')).map(file => file.name).sort(), ['one.txt', 'two.txt']);
    assert.deepEqual((await download(user2, first.id)).bytes, content);
    assert.deepEqual((await download(user2, second.id)).bytes, content);
    assert.deepEqual(await storedEntries(dataDir), [first.id], '重启不许搬动或复制字节');

    await app.close(); app = null;
    assert.deepEqual(readRows(dataDir, 'SELECT id,refCount FROM blobs'), [{ id: first.id, refCount: 2 }],
      '重启后引用计数仍是 2，没有幽灵 blob 行');
    assert.deepEqual(readRows(dataDir, 'SELECT COUNT(*) AS n FROM files'), [{ n: 2 }]);
  } finally {
    if (app) await app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('a second user reuses the bytes but still pays quota for the index', async () => {
  const dataDir = await newDataDir();
  let app;
  try {
    const boot = await bootApp(dataDir);
    app = boot.app;
    const admin = await setupAdmin(boot.baseUrl);
    const content = Buffer.from('跨账号共用同一份字节 · dedup #2');
    for (const [username, quotaBytes] of [['dedup-a', 0], ['dedup-b', content.length]]) {
      await createUser(admin, {
        username, password: USER_PASSWORD, role: 'user',
        downloadRate: 0, uploadRate: 0, quotaBytes, maxConnections: 4, enabled: true,
      });
    }
    const userA = await loginAs(boot.baseUrl, 'dedup-a');
    const userB = await loginAs(boot.baseUrl, 'dedup-b');
    const fromA = await userA.upload({ name: 'shared-a.txt', visibility: 'public', content });
    const fromB = await userB.upload({ name: 'shared-b.txt', visibility: 'public', content });

    assert.notEqual(fromA.id, fromB.id);
    assert.notEqual(fromA.ownerId, fromB.ownerId);
    assert.deepEqual(await storedEntries(dataDir), [fromA.id], '第二个账号的上传不该再写一份字节');

    const bDownload = await download(userB, fromB.id);
    assert.equal(bDownload.response.status, 200);
    assert.deepEqual(bDownload.bytes, content);
    assert.equal((await download(userB, fromA.id)).response.status, 200, 'A 的公开文件 B 也能下载');

    // 决策 A：配额按 files 行计，索引也算上传者的用量 —— 复用别人的字节不等于白拿配额。
    const meB = await userB.json('/api/me');
    assert.equal(meB.value.user.usedBytes, content.length);
    const overQuota = await userB.fetch('/api/files?name=again.txt&folder=&visibility=public', {
      method: 'POST',
      headers: { 'x-file-size': String(content.length) },
      body: multipartFile(content, 'again.txt'),
    });
    assert.equal(overQuota.status, 413, '第二个索引会再次占用配额，因此必然超出');

    await app.close(); app = null;
    const rows = readRows(dataDir, 'SELECT id,blobId FROM files ORDER BY name');
    assert.deepEqual(rows.map(row => row.blobId), [fromA.id, fromA.id]);
    assert.deepEqual(readRows(dataDir, 'SELECT id,refCount FROM blobs'), [{ id: fromA.id, refCount: 2 }]);
  } finally {
    if (app) await app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('deleting one index keeps the bytes, the last one removes them', async () => {
  const dataDir = await newDataDir();
  let app;
  try {
    let boot = await bootApp(dataDir);
    app = boot.app;
    const admin = await setupAdmin(boot.baseUrl);
    const content = Buffer.from('删一条不影响另一条 · dedup #3');
    const first = await admin.upload({ name: 'keep.txt', content });
    const second = await admin.upload({ name: 'drop.txt', content });
    assert.deepEqual(await storedEntries(dataDir), [first.id]);

    assert.equal((await remove(admin, second.id)).response.status, 204);
    assert.deepEqual(await storedEntries(dataDir), [first.id], '还有一个引用，字节必须留在原地');
    const survivor = await download(admin, first.id);
    assert.equal(survivor.response.status, 200);
    assert.deepEqual(survivor.bytes, content);
    assert.deepEqual((await listed(admin)).map(file => file.name), ['keep.txt']);

    await app.close(); app = null;
    assert.deepEqual(readRows(dataDir, 'SELECT id,refCount FROM blobs'), [{ id: first.id, refCount: 1 }]);

    boot = await bootApp(dataDir);
    app = boot.app;
    const admin2 = createSession(boot.baseUrl);
    await admin2.login('admin', ADMIN_PASSWORD);
    assert.equal((await remove(admin2, first.id)).response.status, 204);
    assert.deepEqual(await storedEntries(dataDir), [], '最后一个引用消失，字节随之删除');
    assert.deepEqual(await listed(admin2), []);

    // 同样的内容再传一次：没有可复用的 blob，重新落盘成一条新 blob。
    const again = await admin2.upload({ name: 'again.txt', content });
    assert.notEqual(again.id, first.id);
    assert.deepEqual(await storedEntries(dataDir), [again.id]);
    const reloaded = await download(admin2, again.id);
    assert.equal(reloaded.response.status, 200);
    assert.deepEqual(reloaded.bytes, content);

    await app.close(); app = null;
    assert.deepEqual(readRows(dataDir, 'SELECT id,refCount FROM blobs'), [{ id: again.id, refCount: 1 }]);
    assert.deepEqual(readRows(dataDir, 'SELECT id,blobId FROM files'), [{ id: again.id, blobId: again.id }]);

    // 第三次启动：回填/对账不许误伤已经自洽的数据。
    boot = await bootApp(dataDir);
    app = boot.app;
    const admin3 = createSession(boot.baseUrl);
    await admin3.login('admin', ADMIN_PASSWORD);
    assert.deepEqual((await listed(admin3, 'mine')).map(file => file.name), ['again.txt']);
    const afterRestart = await download(admin3, again.id);
    assert.equal(afterRestart.response.status, 200);
    assert.deepEqual(afterRestart.bytes, content);
    assert.deepEqual(await storedEntries(dataDir), [again.id]);
  } finally {
    if (app) await app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('failed byte deletion restores the record and can be retried', async () => {
  const dataDir = await newDataDir();
  let app;
  try {
    let boot = await bootApp(dataDir);
    app = boot.app;
    const admin = await setupAdmin(boot.baseUrl);
    const content = Buffer.from('最后一条索引的字节删不掉 · dedup #4');
    const uploaded = await admin.upload({ name: 'retry.txt', content });
    assert.deepEqual(await storedEntries(dataDir), [uploaded.id]);
    // links 是 ON DELETE CASCADE 挂在 files 上的：删除失败必须连链接一起写回。
    const link = await admin.json(`/api/files/${uploaded.id}/link`, { method: 'POST', body: {} });
    assert.equal(link.response.status, 200);
    const token = String(link.value.url).split('/d/')[1];
    assert.equal(typeof token, 'string');
    // /d/<token> 是公开路由，故意不带会话请求：链接凭据本身就够了。
    const publicFetch = async baseUrl => {
      const response = await fetch(`${baseUrl}/d/${token}`);
      return { response, bytes: Buffer.from(await response.arrayBuffer()) };
    };
    const beforeFailure = await publicFetch(boot.baseUrl);
    assert.equal(beforeFailure.response.status, 200);
    assert.deepEqual(beforeFailure.bytes, content);

    // 把目录放到字节的位置上：unlink 必然失败。
    const stored = join(dataDir, 'files', uploaded.id);
    await unlink(stored);
    await mkdir(stored);

    const failed = await remove(admin, uploaded.id);
    assert.equal(failed.response.status, 500);
    assert.match(failed.value.error.message, /挂载状态、文件权限和 OSS 删除权限/);
    assert.deepEqual((await listed(admin)).map(file => file.id), [uploaded.id], '记录必须留在列表里等重试');
    // 此刻字节位置上是个目录，下载只能报存储错误；关键是 404 之外的任何结果都说明链接本身还在
    // （404 才是"链接已过期/不存在"）。真正的可用性在下面把字节放回原位后再断言。
    const brokenStorage = await publicFetch(boot.baseUrl);
    assert.notEqual(brokenStorage.response.status, 404, '删除失败不许把分享链接烧掉');

    // 管理员修好挂载：字节回到原位，链接必须立刻又能用。
    await rm(stored, { recursive: true, force: true });
    await writeFile(stored, content);
    const repaired = await publicFetch(boot.baseUrl);
    assert.equal(repaired.response.status, 200, '补偿之后链接仍然可用');
    assert.deepEqual(repaired.bytes, content);

    await app.close(); app = null;
    assert.deepEqual(readRows(dataDir, 'SELECT id,refCount FROM blobs'), [{ id: uploaded.id, refCount: 1 }],
      '引用计数必须被补偿回原值');
    assert.deepEqual(readRows(dataDir, 'SELECT fileId FROM links'), [{ fileId: uploaded.id }], '链接行必须被补偿写回');

    // 重启后仍是同一条记录、同一个 blob、同一个可用链接：修好挂载即可重试。
    boot = await bootApp(dataDir);
    app = boot.app;
    const admin2 = createSession(boot.baseUrl);
    await admin2.login('admin', ADMIN_PASSWORD);
    assert.deepEqual((await listed(admin2)).map(file => file.id), [uploaded.id]);
    const afterRestart = await publicFetch(boot.baseUrl);
    assert.equal(afterRestart.response.status, 200, '重启后链接仍然可用');
    assert.equal((await remove(admin2, uploaded.id)).response.status, 204);
    assert.deepEqual(await listed(admin2), []);
    assert.deepEqual(await storedEntries(dataDir), []);
    assert.equal((await fetch(`${boot.baseUrl}/d/${token}`)).status, 404, '真删成功后链接随记录一起消失');

    await app.close(); app = null;
    assert.deepEqual(readRows(dataDir, 'SELECT id FROM blobs'), []);
    assert.deepEqual(readRows(dataDir, 'SELECT token FROM links'), []);
  } finally {
    if (app) await app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('a shared blob keeps the other record and its link alive when one index goes', async () => {
  const dataDir = await newDataDir();
  let app;
  try {
    const boot = await bootApp(dataDir);
    app = boot.app;
    const admin = await setupAdmin(boot.baseUrl);
    const content = Buffer.from('一份字节两条索引两条链接 · dedup #7');
    const first = await admin.upload({ name: 'first.txt', content });
    const second = await admin.upload({ name: 'second.txt', content });
    const shareLink = async id => {
      const { response, value } = await admin.json(`/api/files/${id}/link`, { method: 'POST', body: {} });
      assert.equal(response.status, 200);
      return String(value.url).split('/d/')[1];
    };
    const publicFetch = async token => {
      const response = await fetch(`${boot.baseUrl}/d/${token}`);
      return { response, bytes: Buffer.from(await response.arrayBuffer()) };
    };
    const firstToken = await shareLink(first.id);
    const secondToken = await shareLink(second.id);
    assert.equal((await publicFetch(firstToken)).response.status, 200);

    assert.equal((await remove(admin, first.id)).response.status, 204);
    assert.equal((await publicFetch(firstToken)).response.status, 404, '删掉的那条记录，链接着级消失');
    const survivor = await publicFetch(secondToken);
    assert.equal(survivor.response.status, 200, '另一个引用和它的链接都不受影响');
    assert.deepEqual(survivor.bytes, content);
    assert.deepEqual(await storedEntries(dataDir), [first.id], '字节还在：第二个引用仍指着它');

    await app.close(); app = null;
    assert.deepEqual(readRows(dataDir, 'SELECT id,refCount FROM blobs'), [{ id: first.id, refCount: 1 }]);
    assert.deepEqual(readRows(dataDir, 'SELECT fileId FROM links'), [{ fileId: second.id }]);
  } finally {
    if (app) await app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('a legacy database without blobId is backfilled on startup', async () => {
  const dataDir = await newDataDir();
  let app;
  try {
    let boot = await bootApp(dataDir);
    app = boot.app;
    const admin = await setupAdmin(boot.baseUrl);
    const content = Buffer.from('改造前就上传好的历史文件 · dedup #5');
    const legacy = await admin.upload({ name: 'legacy.txt', content });
    await app.close(); app = null;

    // 把库退回改造前的形状：没有 blobs 表，files 也没有 blobId 列（SQLite 支持就直接 DROP）。
    execSql(dataDir, 'DROP TABLE blobs;');
    try {
      execSql(dataDir, 'ALTER TABLE files DROP COLUMN blobId;');
    } catch {
      execSql(dataDir, "UPDATE files SET blobId='';");
    }
    assert.equal(readRows(dataDir, "SELECT name FROM sqlite_master WHERE name='blobs'").length, 0);

    boot = await bootApp(dataDir);
    app = boot.app;
    const admin2 = createSession(boot.baseUrl);
    await admin2.login('admin', ADMIN_PASSWORD);
    assert.deepEqual((await listed(admin2)).map(file => file.name), ['legacy.txt']);
    const downloaded = await download(admin2, legacy.id);
    assert.equal(downloaded.response.status, 200);
    assert.deepEqual(downloaded.bytes, content);
    assert.deepEqual(await storedEntries(dataDir), [legacy.id], '回填不许搬动任何历史文件');

    // 回填出来的 blob 就是可复用的那一份：同样的内容再传一次不再落盘。
    const same = await admin2.upload({ name: 'legacy-copy.txt', content });
    assert.notEqual(same.id, legacy.id);
    assert.deepEqual(await storedEntries(dataDir), [legacy.id], '新上传直接复用回填出来的字节');
    assert.deepEqual((await download(admin2, same.id)).bytes, content);
    assert.deepEqual((await listed(admin2, 'mine')).map(file => file.name).sort(), ['legacy-copy.txt', 'legacy.txt']);

    await app.close(); app = null;
    const indexRows = readRows(dataDir, 'SELECT id,blobId FROM files');
    assert.equal(indexRows.length, 2);
    assert.deepEqual(indexRows.map(row => row.blobId), [legacy.id, legacy.id], '两条索引都指向回填出来的 blob');
    assert.deepEqual(readRows(dataDir, 'SELECT id,sha256,size,source,refCount FROM blobs'),
      [{ id: legacy.id, sha256: sha256(content), size: content.length, source: 'oss', refCount: 2 }]);
  } finally {
    if (app) await app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('a missing blob is not reused by a later complete upload', async () => {
  const dataDir = await newDataDir();
  let app;
  try {
    const boot = await bootApp(dataDir); app = boot.app;
    const admin = await setupAdmin(boot.baseUrl);
    const content = Buffer.from('replace missing stored content');
    const first = await admin.upload({ name: 'missing.txt', content });
    await unlink(join(dataDir, 'files', first.id));
    const second = await admin.upload({ name: 'replacement.txt', content });
    assert.deepEqual(await storedEntries(dataDir), [second.id]);
    const result = await download(admin, second.id);
    assert.equal(result.response.status, 200);
    assert.deepEqual(result.bytes, content);
  } finally {
    if (app) await app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('browser preflight reuses private bytes across users without sending a multipart file', async () => {
  const dataDir = await newDataDir();
  let app;
  try {
    const boot = await bootApp(dataDir); app = boot.app;
    const admin = await setupAdmin(boot.baseUrl);
    const content = Buffer.from('private content held by both users');
    const first = await admin.upload({ name: 'original.txt', visibility: 'private', content });
    await createUser(admin, { username: 'instant-user', password: USER_PASSWORD, quotaBytes: content.length });
    const user = await loginAs(boot.baseUrl, 'instant-user');
    const calls = [];
    const request = async (url, options) => {
      calls.push(url);
      const result = await user.json(url, options);
      if (!result.response.ok) throw Object.assign(new Error(result.value.error.message), { status: result.response.status, code: result.value.error.code });
      return result.value;
    };
    const result = await prepareUpload(new Blob([content]), { name: 'copy.txt', folder: 'instant', visibility: 'private' }, { request });
    assert.ok(result.file);
    assert.notEqual(result.file.id, first.id);
    assert.deepEqual(Object.keys(result.file).sort(), ['id', 'name']);
    const detail = (await user.json(`/api/files/${result.file.id}`)).value.file;
    assert.notEqual(detail.ownerId, first.ownerId);
    assert.equal(detail.folder, 'instant');
    assert.equal(detail.visibility, 'private');
    assert.equal(Object.hasOwn(result.file, 'blobId'), false);
    assert.deepEqual(calls, ['/api/files/upload-check', '/api/files/upload-reuse']);
    assert.deepEqual(await storedEntries(dataDir), [first.id]);
    assert.deepEqual(await readdir(join(dataDir, 'tmp')), []);
    assert.deepEqual((await download(user, result.file.id)).bytes, content);
    await assert.rejects(prepareUpload(new Blob([content]), { name: 'over-quota.txt' }, { request }), /上传超过账号存储配额/);
    await app.close(); app = null;
    assert.equal(readRows(dataDir, 'SELECT refCount FROM blobs')[0].refCount, 2);
  } finally {
    if (app) await app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('instant upload rejects hash-only claims, replay, other sessions, expiry and missing storage', async () => {
  const dataDir = await newDataDir();
  let app;
  try {
    let now = Date.now();
    const boot = await bootApp(dataDir, { securityNow: () => now }); app = boot.app;
    const admin = await setupAdmin(boot.baseUrl);
    const content = Buffer.from('content is required in addition to a known hash');
    const original = await admin.upload({ name: 'private.txt', visibility: 'private', content });
    const challenge = async () => (await admin.json('/api/files/upload-check', { method: 'POST', body: {} })).value;
    const payload = c => ({ challenge: c.challenge, name: 'claim.txt', size: content.length, sha256: sha256(content),
      proof: createHash('sha256').update(c.nonce).update(content).digest('hex') });
    const claim = (session, body) => session.json('/api/files/upload-reuse', { method: 'POST', body });
    const c1 = await challenge();
    const invalid = await claim(admin, { ...payload(c1), proof: '0'.repeat(64) });
    assert.deepEqual(invalid.value, { uploadRequired: true });
    assert.equal((await claim(admin, payload(c1))).response.status, 400, 'single use even on failed proof');
    const otherSession = createSession(boot.baseUrl); await otherSession.login('admin', ADMIN_PASSWORD);
    const c2 = await challenge();
    assert.equal((await claim(otherSession, payload(c2))).response.status, 403);
    assert.equal((await claim(admin, payload(c2))).response.status, 201);
    const c3 = await challenge(); now += 10 * 60_000 + 1;
    assert.equal((await claim(admin, payload(c3))).response.status, 400);
    const c4 = await challenge();
    await unlink(join(dataDir, 'files', original.id));
    assert.deepEqual((await claim(admin, payload(c4))).value, { uploadRequired: true });
    const unknown = await prepareUpload(new Blob(['new content']), { name: 'new.txt' }, {
      request: async (url, options) => (await admin.json(url, options)).value,
    });
    assert.deepEqual(unknown, { uploadRequired: true });
    assert.equal((await listed(admin)).length, 2, 'failed claims must not create records');
    assert.equal((await fetch(`${boot.baseUrl}/api/files/upload-check`, { method: 'POST' })).status, 403);
    const missingCsrf = await fetch(`${boot.baseUrl}/api/files/upload-check`, { method: 'POST', body: '{}',
      headers: { origin: boot.baseUrl, cookie: admin.cookie, 'content-type': 'application/json' } });
    await missingCsrf.arrayBuffer();
    assert.equal(missingCsrf.status, 403);
  } finally {
    if (app) await app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('parallel upload challenges survive each other, expiry falls back, and reference recount uses its index', async () => {
  const dataDir = await newDataDir();
  let app;
  try {
    let now = Date.now();
    const boot = await bootApp(dataDir, { securityNow: () => now }); app = boot.app;
    const admin = await setupAdmin(boot.baseUrl);
    const content = Buffer.from('parallel upload windows');
    await admin.upload({ name: 'original.txt', content });
    const issue = async () => (await admin.json('/api/files/upload-check', { method: 'POST', body: {} })).value;
    const first = await issue(), second = await issue();
    const claim = async c => admin.json('/api/files/upload-reuse', { method: 'POST', body: {
      name: 'parallel.txt', size: content.length, sha256: sha256(content), challenge: c.challenge,
      proof: createHash('sha256').update(c.nonce).update(content).digest('hex'),
    } });
    const results = await Promise.all([claim(first), claim(second)]);
    assert.deepEqual(results.map(result => result.response.status), [201, 201]);
    const fallback = await prepareUpload(new Blob([content]), { name: 'expired.txt' }, {
      request: async (url, options) => {
        if (url.endsWith('upload-reuse')) now += 10 * 60_000 + 1;
        const { response, value } = await admin.json(url, options);
        if (!response.ok) throw Object.assign(new Error(value.error.message), { status: response.status, code: value.error.code });
        return value;
      },
    });
    assert.deepEqual(fallback, { uploadRequired: true });
    const normal = await admin.upload({ name: 'expired.txt', content });
    assert.deepEqual((await download(admin, normal.id)).bytes, content);
    await app.close(); app = null;
    const plan = readRows(dataDir, 'EXPLAIN QUERY PLAN UPDATE blobs SET refCount=(SELECT COUNT(*) FROM files f WHERE f.blobId=blobs.id)');
    assert.ok(plan.some(row => row.detail.includes('files_blob')));
    assert.ok(!plan.some(row => row.detail === 'SCAN f'));
    assert.equal(readRows(dataDir, 'SELECT refCount FROM blobs')[0].refCount, 4);
  } finally {
    if (app) await app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('explicit root destination applies to ordinary upload and hash reuse, while default stays personal', async () => {
  const dataDir = await newDataDir();
  let app;
  try {
    const boot = await bootApp(dataDir); app = boot.app;
    const admin = await setupAdmin(boot.baseUrl);
    const content = Buffer.from('root content');
    const different = Buffer.from('different root content');
    const first = await admin.upload({ name: 'shared.txt', root: true, content });
    assert.equal(first.folder, '');
    const personal = await admin.upload({ name: 'shared.txt', content: different });
    assert.equal(personal.folder, 'admin');
    assert.equal(personal.name, 'shared.txt');
    const second = await admin.upload({ name: 'shared.txt', root: true, content: different });
    assert.equal(second.folder, '');
    assert.equal(second.name, 'shared（1）.txt');
    const reused = await prepareUpload(new Blob([content]), { name: 'copy.txt', folder: '', root: true, visibility: 'public' }, {
      request: async (url, options) => {
        const { response, value } = await admin.json(url, options);
        assert.ok(response.ok, JSON.stringify(value));
        return value;
      },
    });
    assert.equal((await admin.json(`/api/files/${reused.file.id}`)).value.file.folder, '');
    assert.equal(reused.file.name, 'copy.txt');
    assert.deepEqual((await download(admin, reused.file.id)).bytes, content);
    assert.deepEqual(await storedEntries(dataDir), [first.id, personal.id].sort());
  } finally {
    if (app) await app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('storage stats count shared bytes once while account usage counts file indexes', async () => {
  const dataDir = await newDataDir();
  let app;
  try {
    const boot = await bootApp(dataDir); app = boot.app;
    const admin = await setupAdmin(boot.baseUrl);
    const content = Buffer.from('count one stored object');
    const first = await admin.upload({ name: 'first.txt', content });
    const second = await admin.upload({ name: 'second.txt', content });
    const stats = async () => {
      const result = await admin.json('/api/admin/stats');
      assert.equal(result.response.status, 200);
      return result.value;
    };
    const shared = await stats();
    assert.equal(shared.files, 2);
    assert.deepEqual(shared.stores.oss, { files: 1, bytes: content.length });
    assert.equal(shared.bytes, content.length);
    assert.equal((await admin.json('/api/me')).value.user.usedBytes, 2 * content.length);
    await remove(admin, first.id);
    assert.equal((await stats()).bytes, content.length);
    await remove(admin, second.id);
    assert.deepEqual((await stats()).stores.oss, { files: 0, bytes: 0 });
    assert.equal((await stats()).bytes, 0);
  } finally {
    if (app) await app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('startup reconciliation drops orphan bytes and retired blobs', async () => {
  const dataDir = await newDataDir();
  let app;
  try {
    let boot = await bootApp(dataDir);
    app = boot.app;
    const admin = await setupAdmin(boot.baseUrl);
    const content = Buffer.from('对账只收拾没人认领的字节 · dedup #6');
    const kept = await admin.upload({ name: 'kept.txt', content });
    await app.close(); app = null;

    const orphan = randomUUID();
    await writeFile(join(dataDir, 'files', orphan), 'no record points here');
    const retired = randomUUID();
    await writeFile(join(dataDir, 'files', retired), 'the last index is gone');
    execSql(dataDir, `INSERT INTO blobs(id,sha256,size,source,localName,refCount,createdAt) VALUES('${retired}','${sha256('gone')}',4,'oss','',0,'2026-01-01T00:00:00.000Z');`);

    boot = await bootApp(dataDir);
    app = boot.app;
    assert.deepEqual(await storedEntries(dataDir), [kept.id], '孤儿字节与退休 blob 的字节都被清掉');

    const admin2 = createSession(boot.baseUrl);
    await admin2.login('admin', ADMIN_PASSWORD);
    const survivor = await download(admin2, kept.id);
    assert.equal(survivor.response.status, 200);
    assert.deepEqual(survivor.bytes, content);

    await app.close(); app = null;
    assert.deepEqual(readRows(dataDir, 'SELECT id,refCount FROM blobs'), [{ id: kept.id, refCount: 1 }],
      'refCount<=0 的 blob 行不许留下');
    assert.deepEqual(readRows(dataDir, 'SELECT id,blobId FROM files'), [{ id: kept.id, blobId: kept.id }]);
  } finally {
    if (app) await app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});
