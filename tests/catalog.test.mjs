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
} from '../public/catalog.js';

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
