import { createTestDirectory } from './test-output.mjs';
// Acceptance probe for the local second store (LOCAL_FILES_DIR).
//
// Contract under test, as specified by the operator:
//   - a file dropped into the local directory keeps its ORIGINAL name in the catalogue;
//   - sub-directories become download-site folders;
//   - within one folder a name may exist only once — a second file with the same name is refused;
//   - the drop directory is empty afterwards (bytes are archived under .objects/<id>);
//   - a manual pass removes records whose bytes vanished; a startup pass never removes;
//   - object-store uploads are never touched by a local scan.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { createApp } from '../server/app.mjs';
import { createSession } from './script-session.mjs';
import { loginEnvelope } from './test-crypto.mjs';

const SETUP_TOKEN = 'local-store-probe-token-long-enough';
const PASSWORD = 'Admin-pass-123!';
const sha256 = value => createHash('sha256').update(value).digest('hex');

/** /api/login issues an ordinary-user session; /api/admin/login is the one that unlocks /api/admin/*. */
async function adminLogin(session, username = 'admin') {
  const challenge = await session.json('/api/auth/credential-challenge');
  const envelope = loginEnvelope(challenge.value, username, PASSWORD);
  const { response, value } = await session.json('/api/admin/login', {
    method: 'POST', body: envelope, headers: { 'x-csrf-token': challenge.value.csrfToken },
  });
  assert.equal(response.status, 200, `admin login failed: ${JSON.stringify(value)}`);
}

async function startApp(options = {}) {
  const dataDir = await createTestDirectory('deer-local-');
  const app = await createApp({ requireMfa: false, dataDir, setupToken: SETUP_TOKEN, minFreeBytes: 0, ...options });
  await new Promise((resolve, reject) => {
    app.server.once('error', reject);
    app.server.listen(0, '127.0.0.1', resolve);
  });
  return { ...app, dataDir, baseUrl: `http://127.0.0.1:${app.server.address().port}` };
}

async function stopApp(app, localDir) {
  await app.close();
  await rm(app.dataDir, { recursive: true, force: true });
  if (localDir) await rm(localDir, { recursive: true, force: true });
}

async function listing(session) {
  const { response, value } = await session.json('/api/files?scope=all&pageSize=100');
  assert.equal(response.status, 200, `listing failed: ${JSON.stringify(value)}`);
  return value.files;
}

async function download(session, id) {
  const response = await session.fetch(`/api/files/${id}/download`);
  assert.equal(response.status, 200, `download of ${id} failed with ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

async function reconcile(session) {
  const { response, value } = await session.json('/api/admin/reconcile', { method: 'POST', body: {} });
  assert.equal(response.status, 200, `reconcile failed: ${JSON.stringify(value)}`);
  return value;
}

test('本地目录：原始文件名入库、子目录映射、下载与冲突规则', async () => {
  const localDir = await createTestDirectory('deer-local-store-');
  const app = await startApp({ localFilesDir: localDir });
  const session = createSession(app.baseUrl);
  try {
    // Files placed before the first administrator exists cannot be adopted (files.ownerId is a
    // foreign key), so the startup pass reports them as pending and leaves them alone.
    await writeFile(join(localDir, '季度报表.zip'), 'quarterly-report-2026');
    await mkdir(join(localDir, '客户资料'), { recursive: true });
    await writeFile(join(localDir, '客户资料', '合同.pdf'), 'contract-body');

    await session.setup(SETUP_TOKEN, 'admin', PASSWORD);

    const first = await reconcile(session);
    assert.equal(first.scanned, 2, 'both dropped files must be scanned');
    assert.equal(first.registered, 2, `expected 2 registrations, got ${JSON.stringify(first)}`);
    assert.deepEqual(first.conflicts, []);
    assert.equal(first.removed, 0);

    // Original names, mapped folders, hashes, and local provenance.
    let files = await listing(session);
    assert.equal(files.length, 2);
    const zip = files.find(file => file.name === '季度报表.zip');
    const pdf = files.find(file => file.name === '合同.pdf');
    assert.ok(zip && pdf, `unexpected catalogue: ${JSON.stringify(files.map(f => [f.folder, f.name]))}`);
    assert.equal(zip.folder, '', 'a root-level drop file belongs to the root folder');
    assert.equal(pdf.folder, '客户资料', 'the sub-directory must become the download-site folder');
    assert.equal('source' in zip, false);
    assert.equal('source' in pdf, false);
    assert.equal((await session.json(`/api/files/${zip.id}`)).value.file.sha256, sha256('quarterly-report-2026'));
    assert.equal((await session.json(`/api/files/${pdf.id}`)).value.file.sha256, sha256('contract-body'));
    assert.equal('localName' in zip, false);
    assert.equal('localFolder' in pdf, false);

    // Bytes are downloadable under the original name.
    assert.equal((await download(session, zip.id)).toString(), 'quarterly-report-2026');
    assert.equal((await download(session, pdf.id)).toString(), 'contract-body');

    // The drop directory is emptied of files: the sub-directory survives, the bytes move to the
    // archive under their generated ids.
    assert.deepEqual((await readdir(localDir)).sort(), ['.objects', '客户资料']);
    assert.deepEqual((await readdir(join(localDir, '.objects'))).sort(), [zip.id, pdf.id].sort());

    // Re-running on an empty drop directory changes nothing (idempotent).
    const second = await reconcile(session);
    assert.deepEqual(
      { scanned: second.scanned, registered: second.registered, removed: second.removed, conflicts: second.conflicts },
      { scanned: 0, registered: 0, removed: 0, conflicts: [] },
    );
    assert.equal((await listing(session)).length, 2);

    // Same folder + same name, identical bytes: refused, never re-registered.
    await writeFile(join(localDir, '季度报表.zip'), 'quarterly-report-2026');
    const third = await reconcile(session);
    assert.equal(third.registered, 0);
    assert.deepEqual(third.conflicts, [{ folder: '', name: '季度报表.zip', reason: 'duplicate-name' }]);
    assert.equal((await listing(session)).length, 2);
    assert.equal((await download(session, zip.id)).toString(), 'quarterly-report-2026');

    // Same folder + same name, different bytes: refused, the archived copy is untouched.
    await rm(join(localDir, '季度报表.zip'));
    await writeFile(join(localDir, '季度报表.zip'), 'a-different-payload');
    const fourth = await reconcile(session);
    assert.equal(fourth.registered, 0);
    assert.deepEqual(fourth.conflicts, [{ folder: '', name: '季度报表.zip', reason: 'content-changed' }]);
    assert.equal((await listing(session)).length, 2);
    assert.equal((await download(session, zip.id)).toString(), 'quarterly-report-2026', 'the archived copy must win');
    assert.equal(await stat(join(localDir, '季度报表.zip')).then(() => true).catch(() => false), true, '被拒绝的同名文件必须保留在原地待人工处理');

    // A different folder may reuse a name.
    await rm(join(localDir, '季度报表.zip'));
    await mkdir(join(localDir, '归档'), { recursive: true });
    await writeFile(join(localDir, '归档', '季度报表.zip'), 'archived-copy');
    const fifth = await reconcile(session);
    assert.equal(fifth.registered, 1);
    assert.deepEqual(fifth.conflicts, []);
    files = await listing(session);
    assert.equal(files.filter(file => file.name === '季度报表.zip').length, 2, '同名的不同文件夹互不影响');
    const archived = files.find(file => file.name === '季度报表.zip' && file.folder === '归档');
    assert.equal((await session.json(`/api/files/${archived.id}`)).value.file.sha256, sha256('archived-copy'));
    assert.equal((await download(session, archived.id)).toString(), 'archived-copy');

    // Dropping the archived bytes removes the record on a manual pass; the other records stay.
    await rm(join(localDir, '.objects', pdf.id));
    const sixth = await reconcile(session);
    assert.equal(sixth.removed, 1);
    files = await listing(session);
    assert.equal(files.length, 2);
    assert.ok(!files.some(file => file.id === pdf.id), '文件缺失时记录必须删除');
    assert.equal((await download(session, zip.id)).toString(), 'quarterly-report-2026');

    // A store that does not look mounted (the archive directory is gone although records exist)
    // must refuse every removal: the bytes are probably on an unmounted disk, not deleted.
    await rm(join(localDir, '.objects'), { recursive: true, force: true });
    const seventh = await reconcile(session);
    assert.equal(seventh.unmounted, true, '缺少 .objects 目录时必须报告未挂载');
    assert.equal(seventh.removed, 0, '未挂载时不得删除任何记录');
    files = await listing(session);
    assert.equal(files.length, 2, '记录必须原样保留');
    // Once the store is back (the archive directory exists again), removals resume.
    await mkdir(join(localDir, '.objects'), { recursive: true });
    const eighth = await reconcile(session);
    assert.equal(eighth.unmounted, false);
    assert.equal(eighth.removed, 2, '目录恢复后缺失字节的记录才允许删除');
    assert.equal((await listing(session)).length, 0);
  } finally {
    await stopApp(app, localDir);
  }
});

test('本地目录：启动扫描只登记不删除，且不影响对象存储上传', async () => {
  const localDir = await createTestDirectory('deer-local-store-');
  const dataDir = await createTestDirectory('deer-local-');
  let app = await createApp({ requireMfa: false, dataDir, setupToken: SETUP_TOKEN, minFreeBytes: 0, localFilesDir: localDir });
  await new Promise((resolve, reject) => { app.server.once('error', reject); app.server.listen(0, '127.0.0.1', resolve); });
  app = { ...app, baseUrl: `http://127.0.0.1:${app.server.address().port}` };
  try {
    let session = createSession(app.baseUrl);
    await session.setup(SETUP_TOKEN, 'admin', PASSWORD);
    const uploaded = await session.upload({ name: '云端.bin', content: Buffer.from('object-store-payload'), visibility: 'private' });

    await writeFile(join(localDir, '本地.txt'), 'local-payload');
    assert.equal((await reconcile(session)).registered, 1);

    // The startup pass adopts new drop files before any administrator logs in, and — crucially —
    // never removes a record whose bytes are missing.
    await writeFile(join(localDir, '开机登记.txt'), 'startup-promoted');
    const localObject = (await listing(session)).find(file => file.name === '本地.txt');
    await rm(join(localDir, '.objects', localObject.id));

    await app.close();
    app = await createApp({ requireMfa: false, dataDir, setupToken: SETUP_TOKEN, minFreeBytes: 0, localFilesDir: localDir });
    await new Promise((resolve, reject) => { app.server.once('error', reject); app.server.listen(0, '127.0.0.1', resolve); });
    app = { ...app, baseUrl: `http://127.0.0.1:${app.server.address().port}` };
    session = createSession(app.baseUrl);
    await adminLogin(session);

    const after = await listing(session);
    assert.ok(after.some(file => file.name === '开机登记.txt'), '启动时必须登记新放入的文件');
    assert.ok(after.some(file => file.name === '本地.txt'), '启动扫描不得删除记录（挂载失败会清空目录）');

    // Object-store uploads survive a manual pass untouched, in catalogue and on disk.
    const manual = await reconcile(session);
    assert.equal(manual.scanned, 0);
    const files = await listing(session);
    assert.ok(files.some(file => file.id === uploaded.id), '上传记录不得被本地扫描删除');
    const response = await session.fetch(`/api/files/${uploaded.id}/download`);
    assert.equal(response.status, 200);
    assert.equal(Buffer.from(await response.arrayBuffer()).toString(), 'object-store-payload');
  } finally {
    await app.close();
    await rm(dataDir, { recursive: true, force: true });
    await rm(localDir, { recursive: true, force: true });
  }
});
