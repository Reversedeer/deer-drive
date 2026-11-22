import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCatalog,
  childFolders,
  countFiles,
  directFiles,
  getCatalogNode,
  isWithinFolder,
  normalizeFolder,
  searchCatalogFiles,
  sortFileList,
} from '../public/files/file-catalog.js';

test('file list sorts names, byte sizes and upload times in both directions', () => {
  const entries = [
    { name: 'zebra.txt', size: 20, createdAt: '2026-11-21T08:00:00Z' },
    { name: 'Alpha.txt', size: 500, createdAt: '2026-11-20T08:00:00Z' },
    { name: 'beta.txt', size: 3, createdAt: '2026-11-21T07:00:00Z' },
  ];
  for (const [key, ascending] of [
    ['name', ['Alpha.txt', 'beta.txt', 'zebra.txt']],
    ['size', ['beta.txt', 'zebra.txt', 'Alpha.txt']],
    ['createdAt', ['Alpha.txt', 'beta.txt', 'zebra.txt']],
  ]) {
    assert.deepEqual(sortFileList(entries, key).map(file => file.name), ascending);
    assert.deepEqual(sortFileList(entries, key, true).map(file => file.name), [...ascending].reverse());
  }
  assert.equal(entries[0].name, 'zebra.txt');
});

const files = [
  { id: 'root', name: 'README.md', folder: '' },
  { id: 'parent', name: '说明.txt', folder: '项目资料' },
  { id: 'design-a', name: '首页 <草稿>.fig', folder: '项目资料/2026/设计' },
  { id: 'design-b', name: '首页 <草稿>.fig', folder: '项目资料/2025/设计' },
  { id: 'special', name: '报价 & 方案.txt', folder: '项目资料/2026/设计/客户 "A"' },
];

test('buildCatalog materializes hidden parents and keeps same names in separate branches', () => {
  const root = buildCatalog(files);
  assert.deepEqual(root.files.map(file => file.id), ['root']);
  assert.deepEqual(childFolders(root).map(node => node.path), ['项目资料']);

  const project = getCatalogNode(root, '项目资料');
  assert.ok(project);
  assert.deepEqual(project.files.map(file => file.id), ['parent']);
  assert.deepEqual(project.children.map(node => node.path), ['项目资料/2025', '项目资料/2026']);
  assert.deepEqual(getCatalogNode(root, '项目资料/2026/设计').files.map(file => file.id), ['design-a']);
  assert.deepEqual(getCatalogNode(root, '项目资料/2025/设计').files.map(file => file.id), ['design-b']);
  assert.equal(countFiles(project), 4);
  assert.equal(getCatalogNode(root, '不存在'), null);
});

test('direct files only returns the current directory contents', () => {
  assert.deepEqual(directFiles(files, '').map(file => file.id), ['root']);
  assert.deepEqual(directFiles(files, '项目资料').map(file => file.id), ['parent']);
  assert.deepEqual(directFiles(files, '项目资料/2026/设计').map(file => file.id), ['design-a']);
  assert.deepEqual(directFiles([], '项目资料'), []);
});

test('search matches current folder and descendants and keeps full path context', () => {
  const result = searchCatalogFiles(files, '项目资料/2026', '首页');
  assert.deepEqual(result.map(file => file.id), ['design-a']);
  assert.ok(isWithinFolder(result[0].folder, '项目资料/2026'));
  assert.deepEqual(searchCatalogFiles(files, '项目资料', '客户 "A"').map(file => file.id), ['special']);
  assert.deepEqual(searchCatalogFiles(files, '项目资料/2026', '').map(file => file.id), []);
  assert.deepEqual(searchCatalogFiles([], '', 'anything'), []);
});

test('folder normalization follows server paths and preserves significant spaces', () => {
  assert.equal(normalizeFolder('项目资料//2026/设计/'), '项目资料/2026/设计');
  assert.equal(normalizeFolder('项目资料/ 2026 /设计'), '项目资料/ 2026 /设计');
  assert.notEqual(normalizeFolder('项目资料/a'), normalizeFolder('项目资料/ a'));
  assert.equal(normalizeFolder(''), '');
  assert.equal(normalizeFolder(null), '');
});

// The server returns folder records now, so the builder has to read `path` off them. Passing a
// record straight to normalizeFolder would stringify it into "[object Object]" and silently
// collapse every folder into one bogus node.
test('buildCatalog accepts folder records and attaches creator and creation time', () => {
  const records = [
    { path: '项目资料/2026/设计', ownerName: '管理员', createdAt: '2026-03-04T05:06:07.000Z' },
    { path: '项目资料/2026', ownerName: '张三', createdAt: '2026-01-02T03:04:05.000Z' },
  ];
  const root = buildCatalog(files, records);
  const design = getCatalogNode(root, '项目资料/2026/设计');
  assert.equal(design.ownerName, '管理员');
  assert.equal(design.createdAt, '2026-03-04T05:06:07.000Z');
  assert.equal(getCatalogNode(root, '项目资料/2026').ownerName, '张三');
  // An intermediate level nobody recorded (项目资料 itself) is still materialized, without a creator.
  assert.equal(getCatalogNode(root, '项目资料').ownerName, undefined);
  assert.deepEqual(childFolders(root).map(node => node.path), ['项目资料']);

  // Plain paths keep working, so existing callers and tests are unaffected.
  const asPaths = buildCatalog([], ['甲/乙']);
  assert.deepEqual(getCatalogNode(asPaths, '甲/乙').path, '甲/乙');
  assert.equal(asPaths.children[0].path, '甲');
});
