/**
 * Pure helpers for the public file catalog.
 *
 * Folder values are metadata paths, not host filesystem paths. The helpers
 * keep that distinction explicit and never touch the DOM, which makes the
 * directory rules easy to verify independently from the UI.
 */

export const ROOT_FOLDER = '';

export function normalizeFolder(value) {
  return String(value ?? '')
    .split('/')
    .filter(Boolean)
    .join('/');
}

export function folderPathForFile(file) {
  return normalizeFolder(file?.folder);
}

function compareNames(a, b) {
  return a.localeCompare(b, 'zh-CN', { numeric: true, sensitivity: 'base' });
}

/**
 * Build a directory tree from file metadata. Every segment is materialized,
 * so a file in `项目资料/2026/设计` also creates the two missing parent
 * directories in the outline.
 *
 * `folders` entries may be plain paths or `{ path, ownerName, createdAt }` records. A record's
 * creator and creation time are attached to that folder's node, which is what the administrator's
 * file view displays; a folder that only exists because a file lives inside it carries neither.
 */
export function buildCatalog(files = [], folders = []) {
  const root = { path: ROOT_FOLDER, name: '根目录', children: [], files: [] };
  const nodes = new Map([[ROOT_FOLDER, root]]);

  const materialize = (folder, record) => {
    const normalized = normalizeFolder(folder);
    if (!normalized) return root;
    let parentPath = ROOT_FOLDER;
    for (const segment of normalized.split('/')) {
      const path = parentPath ? `${parentPath}/${segment}` : segment;
      if (!nodes.has(path)) {
        const node = { path, name: segment, children: [], files: [] };
        nodes.get(parentPath).children.push(node);
        nodes.set(path, node);
      }
      parentPath = path;
    }
    const node = nodes.get(normalized);
    if (record && node) {
      if (record.ownerName) node.ownerName = record.ownerName;
      if (record.createdAt) node.createdAt = record.createdAt;
    }
    return node;
  };

  for (const entry of Array.isArray(folders) ? folders : []) {
    const record = typeof entry === 'string' ? null : entry;
    materialize(record ? record.path : entry, record);
  }
  for (const file of Array.isArray(files) ? files : []) materialize(folderPathForFile(file)).files.push(file);

  const sortTree = node => {
    node.children.sort((a, b) => compareNames(a.name, b.name));
    node.files.sort((a, b) => compareNames(String(a?.name ?? ''), String(b?.name ?? '')));
    node.children.forEach(sortTree);
  };
  sortTree(root);
  return root;
}

export function getCatalogNode(root, path = ROOT_FOLDER) {
  const target = normalizeFolder(path);
  if (!root || target === ROOT_FOLDER) return root || null;
  const segments = target.split('/');
  let node = root;
  for (const segment of segments) {
    node = node.children.find(child => child.name === segment);
    if (!node) return null;
  }
  return node;
}

export function isWithinFolder(fileFolder, currentFolder = ROOT_FOLDER) {
  const filePath = normalizeFolder(fileFolder);
  const currentPath = normalizeFolder(currentFolder);
  return !currentPath || filePath === currentPath || filePath.startsWith(`${currentPath}/`);
}

export function directFiles(files = [], currentFolder = ROOT_FOLDER) {
  const currentPath = normalizeFolder(currentFolder);
  return (Array.isArray(files) ? files : []).filter(file => folderPathForFile(file) === currentPath);
}

/**
 * Empty search shows only the current directory's direct files. A non-empty
 * search includes descendants and matches the complete metadata path, so a
 * result can be rendered with an unambiguous location.
 */
export function searchCatalogFiles(files = [], currentFolder = ROOT_FOLDER, query = '') {
  const currentPath = normalizeFolder(currentFolder);
  const needle = String(query ?? '').trim().toLocaleLowerCase('zh-CN');
  const source = Array.isArray(files) ? files : [];
  return source
    .filter(file => isWithinFolder(folderPathForFile(file), currentPath))
    .filter(file => {
      if (!needle) return folderPathForFile(file) === currentPath;
      const path = folderPathForFile(file);
      const fullPath = path ? `${path}/${String(file?.name ?? '')}` : String(file?.name ?? '');
      return fullPath.toLocaleLowerCase('zh-CN').includes(needle);
    })
    .sort((a, b) => {
      const pathCompare = compareNames(folderPathForFile(a), folderPathForFile(b));
      return pathCompare || compareNames(String(a?.name ?? ''), String(b?.name ?? ''));
    });
}

export function countFiles(node, includeDescendants = true) {
  if (!node) return 0;
  if (!includeDescendants) return node.files.length;
  return node.files.length + node.children.reduce((sum, child) => sum + countFiles(child, true), 0);
}

export function childFolders(root, currentFolder = ROOT_FOLDER) {
  return getCatalogNode(root, currentFolder)?.children || [];
}
