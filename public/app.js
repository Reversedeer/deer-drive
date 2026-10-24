import { authorInfo } from './site-config.js';
import { sealedRequest } from './login-envelope.js';
import { completeMfa, reauthenticate, resetMfa } from './security-ui.js';
import { initSidebarResize } from './sidebar-resize.js';
import { startOnboarding } from './onboarding.js';
import { prepareUpload } from './upload-hash.js';
import { registerPasskey, loginPasskey, showPasskeys } from './passkeys.js';
import {
  ROOT_FOLDER,
  buildCatalog,
  childFolders,
  countFiles,
  directFiles,
  folderPathForFile,
  getCatalogNode,
  searchCatalogFiles,
} from './catalog.js';

const $ = (selector, root = document) => root.querySelector(selector);
const app = $('#app');
const isAdmin = document.body.dataset.surface === 'admin';
let publicUrl = '/';
let adminUrl = '';
let accountUrl = '';
/** The origins this deployment serves, as reported by /api/status. Read by the admin surface so
    it can show the sign-up address next to a freshly generated invitation code. */
const siteLinks = () => ({ publicUrl, adminUrl, accountUrl });
function updateSiteLinks() {
  for (const link of app.querySelectorAll('a[href="/admin/"]')) {
    if (adminUrl) link.href = adminUrl;
    else link.hidden = true;
  }
  // The sign-up surface lives on its own origin. When ACCOUNT_ORIGIN is unset the API reports
  // null, and in production that means sign-up is closed — so the link is hidden rather than
  // pointing at a page that would refuse to submit.
  for (const link of app.querySelectorAll('[data-signup]')) {
    if (accountUrl) { link.href = accountUrl; link.hidden = false; }
    else link.hidden = true;
  }
  for (const link of app.querySelectorAll('a.return-link, .auth-header a.text-link')) link.href = publicUrl;
}
const allowedPages = isAdmin ? ['overview', 'all', 'users', 'invites', 'logs', 'requests'] : ['all', 'mine'];
let adminUI;
let stopOnboarding;
const state = {
  user: null,
  me: null,
  files: [],
  folders: [],
  filesTotal: 0,
  filesHasMore: false,
  catalog: null,
  expandedFolders: new Set(),
  selectedItems: new Map(),
  cutItems: [],
  users: [],
  page: 'all',
  q: '',
  folder: isAdmin ? '__root__' : ROOT_FOLDER,
  // Folder navigation history: folderHistory[folderCursor] is the current folder.
  folderHistory: [ROOT_FOLDER],
  folderCursor: 0,
  xhr: null,
  uploading: false,
  uploadComplete: false,
  cancelled: false,
  csrfToken: '',
};
const roles = { admin: '管理员', user: '普通用户' };
const titles = { overview: '运行概览', all: '全部文件', mine: '我的文件', users: '用户管理', invites: '邀请码', logs: '操作记录', requests: '请求日志' };
const icon = name => `<svg class="icon" aria-hidden="true"><use href="/icons.svg#i-${name}"></use></svg>`;
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const formatSize = n => {
  const value = Number(n);
  if (!Number.isFinite(value) || value <= 0) return '0 B';
  const i = Math.min(4, Math.floor(Math.log(value) / Math.log(1024)));
  return `${(value / 1024 ** i).toLocaleString('zh-CN', { maximumFractionDigits: i > 0 ? 1 : 0 })} ${['B', 'KiB', 'MiB', 'GiB', 'TiB'][i]}`;
};
const speed = n => n ? `${formatSize(n)}/s` : '不限速';
const date = d => new Date(d).toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
let pageRequest = 0;

async function encryptedLogin(credentials) {
  return sealedRequest(api, { username: credentials.username, password: credentials.password });
}

let reauthPending;
let identityAction = '';
let identityVerification = '';
let passkeyTarget = '';
let passkeyName = '';
async function api(url, { method = 'GET', body, csrfToken, verifiedRetry = false, ...rest } = {}) {
  if (method !== 'GET' && method !== 'HEAD' && body === undefined) body = {};
  const headers = {};
  headers['X-Deer-Surface'] = isAdmin ? 'admin' : 'client';
  if (method !== 'GET' && method !== 'HEAD') headers['X-CSRF-Token'] = csrfToken || state.csrfToken;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let response;
  try { response = await fetch(url, { method, headers, credentials: 'same-origin', body: body === undefined ? undefined : JSON.stringify(body), ...rest }); }
  catch { throw new Error('无法连接服务，请检查网络后重试'); }
  const result = response.status === 204 ? {} : await response.json();
  if (!response.ok) {
    if (result.error?.code === 'REAUTH_REQUIRED' && !verifiedRetry) {
      if (!reauthPending) reauthPending = reauthenticate(api).finally(() => { reauthPending = null; });
      await reauthPending;
      return api(url, { method, body, csrfToken, ...rest, verifiedRetry: true });
    }
    if (response.status === 401 && state.user) { state.user = null; authScreen(false); }
    throw Object.assign(new Error(result.error?.message || '操作未完成，请重试'), { status: response.status, code: result.error?.code, requestId: result.requestId });
  }
  if (result.csrfToken) state.csrfToken = result.csrfToken;
  return result;
}

function toast(message, error = false) {
  const item = document.createElement('div');
  item.className = `toast ${error ? 'toast-error' : 'toast-success'}`;
  item.textContent = message;
  const dialog = document.querySelector('dialog[open]');
  let root = $('#toastRegion');
  if (dialog && state.user) {
    // Content outside an open modal dialog is inert and hidden, so the toast must live inside
    // it. That container is not a live region, so mirror the page's aria-live/atomic contract
    // here; otherwise screen readers never announce it. Falls back to the page region when the
    // dialog cannot host nodes (e.g. showModal() unavailable).
    root = $('.toast-region', dialog);
    if (!root) {
      try {
        root = document.createElement('div');
        root.className = 'toast-region';
        root.setAttribute('aria-live', 'polite');
        root.setAttribute('aria-atomic', 'true');
        dialog.append(root);
      } catch { root = $('#toastRegion'); }
    }
  }
  root.append(item);
  setTimeout(() => item.classList.add('toast-leaving'), 2700);
  setTimeout(() => item.remove(), 3000);
}

function themeButton() { return `<button class="icon-button theme-toggle" data-action="theme" aria-label="切换深浅外观" title="切换深浅外观">${icon('sun')}${icon('moon')}</button>`; }
const brand = () => `<a class="brand" href="${esc(isAdmin ? adminUrl : publicUrl)}"><img class="brand-logo" src="/web.ico" alt="" aria-hidden="true"><span>DeerDrive</span></a>`;

function safeHttpUrl(value) {
  const candidate = String(value ?? '').trim();
  if (!candidate) return '';
  try {
    const url = new URL(candidate);
    return /^https?:$/.test(url.protocol) ? url.href : '';
  } catch {
    return '';
  }
}

function authorMarkup() {
  const name = esc(authorInfo.name || 'Reversedeer');
  const url = safeHttpUrl(authorInfo.url);
  const owner = url ? `<a href="${esc(url)}" rel="noopener noreferrer" target="_blank">${name}</a>` : name;
  return `<span class="copyright">© ${new Date().getFullYear()} ${owner}. All rights reserved.</span>`;
}
function authScreen(setup) {
  stopOnboarding?.(); stopOnboarding = null;
  document.body.classList.add('auth-active');
  for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
  const pending = setup && !isAdmin;
  app.innerHTML = `<div class="auth-page"><header class="site-header auth-header">${brand()}<div class="header-actions">${themeButton()}${isAdmin ? '<a class="text-link" href="/">前往下载站</a>' : ''}</div></header>
    <section class="auth-layout"><div class="auth-story">${isAdmin ? '<span class="section-label">站点管理</span>' : ''}<h1>${isAdmin ? '有序管理，<br>从这里开始。' : '文件在这里，<br>随时取用。'}</h1>${isAdmin ? '<p>集中管理文件、账号与传输权限。</p>' : ''}<div class="auth-wordmark" aria-hidden="true">deer<span>drive.</span></div></div>
    <div class="auth-card">${isAdmin ? `<div class="auth-card-title">${icon('shield')}<span>管理员入口</span></div>` : ''}<h2>${pending ? '站点尚未初始化' : setup ? '创建管理员' : isAdmin ? '登录管理后台' : '登录下载站'}</h2><p class="muted">${pending ? '请先在管理后台完成站点设置。' : setup ? '完成一次设置，即可开始使用。' : isAdmin ? '仅管理员账号可以访问此入口。' : '使用管理员为你开通的账号登录。'}</p>
    ${pending ? '<a class="button button-primary auth-submit" href="/admin/">前往初始化</a>' : `<form id="authForm" class="auth-form">${setup ? '<label class="field"><span>初始化令牌</span><input name="token" autocomplete="off" required><small>复制本地 data/setup-token 文件中的令牌。</small></label>' : ''}<label class="field"><span>用户名</span><input name="username" autocomplete="username" pattern="[A-Za-z0-9_.\\-]{3,32}" minlength="3" maxlength="32" required placeholder="输入用户名"></label><label class="field"><span>密码</span><input name="password" type="password" autocomplete="${setup ? 'new-password' : 'current-password'}" ${setup ? 'minlength="8" pattern="(?=.*[A-Za-z])(?=.*[0-9])(?=.*[^A-Za-z0-9]).{8,128}"' : ''} maxlength="128" required placeholder="${setup ? '设置密码' : '输入密码'}"></label><button class="button button-primary auth-submit">${setup ? '创建管理员' : '登录'}</button></form>`}
    <p class="auth-note${setup ? '' : ' auth-note-row'}">${setup ? '没有预设密码，初始化令牌仅能使用一次。' : `<span class="auth-note-recovery"><a href="mailto:reversedeer@gmail.com">忘记密码？</a>联系管理员</span>${isAdmin ? '' : '<a class="signup-link" href="/account.html" data-signup hidden>注册？Sign up</a>'}</p>`}</div></section><footer class="auth-footer">${authorMarkup()}</footer></div>`;
  updateSiteLinks();
  if (!setup) $('#authForm')?.insertAdjacentHTML('afterend', '<button type="button" class="button button-quiet passkey-login" data-action="passkey-login">使用通行密钥登录</button>');
  $('#authForm')?.addEventListener('submit', async event => {
    event.preventDefault(); const button = $('button', event.target); button.disabled = true;
    let initialized = false;
    try {
      const credentials = Object.fromEntries(new FormData(event.target));
      let result;
      if (setup) result = await api('/api/setup', { method: 'POST', body: credentials });
      else {
        const envelope = await encryptedLogin(credentials);
        event.target.elements.password.value = '';
        result = await api(isAdmin ? '/api/admin/login' : '/api/login', { method: 'POST', ...envelope });
      }
      initialized = setup;
      event.target.elements.password.value = '';
      if (result.mfaRequired) result = await completeMfa(api, result, message => toast(message, true));
      state.user = result.user; await enter();
    } catch (error) { if (initialized) authScreen(false); toast(error.message, true); }
    finally { button.disabled = false; }
  });
}

async function enter() {
  state.me = await api(isAdmin ? '/api/admin/session' : '/api/me'); state.user = state.me.user; state.csrfToken = state.me.csrfToken;
  const requested = location.hash.slice(1);
  state.page = allowedPages.includes(requested) ? requested : isAdmin ? 'overview' : 'all';
  if (requested && !allowedPages.includes(requested)) history.replaceState(null, '', location.pathname);
  shell(); await loadPage();
  maybeStartOnboarding();
}

function onboardingStorageKey() { return state.user ? `deer-onboarding-complete:${state.user.id}` : ''; }
function maybeStartOnboarding() {
  if (isAdmin || !state.me?.onboardingRequired || !state.user) return;
  stopOnboarding?.();
  stopOnboarding = startOnboarding({
    complete: async () => {
      await api('/api/onboarding/complete', { method: 'POST', body: {} });
      try { localStorage.setItem(onboardingStorageKey(), '1'); } catch { /* Server state remains authoritative. */ }
      state.me.onboardingRequired = false;
    },
    onComplete: () => { stopOnboarding = null; },
  });
}

function storageMarkup() { return `<div class="storage-note"><div><span>账号存储配额</span><strong id="storageValue"></strong></div><progress id="storageProgress" max="100" value="0" aria-label="账号存储使用比例"></progress></div>`; }
function accountMarkup() { return `<button class="account" data-action="account" aria-label="个人中心"><span class="avatar">${esc(state.user.username.slice(0, 1).toUpperCase())}</span><span class="account-name">${esc(state.user.username)}</span></button><button class="icon-button" data-action="logout" aria-label="退出登录" title="退出登录">${icon('logout')}</button>`; }

function sidebarNav(entries, label) {
  return `<nav aria-label="${label}">${entries.map(([key, i, text]) => `<button class="nav-item" data-page="${key}">${icon(i)}<span>${text}</span></button>`).join('')}</nav>`;
}

function sidebarToggle() {
  return '<button class="icon-button sidebar-toggle" data-action="toggle-sidebar" aria-expanded="true" aria-label="收起侧边栏" title="收起侧边栏"><span class="sidebar-toggle-glyph" aria-hidden="true"></span></button>';
}

// On the download site the two scopes live in the top bar (as before the layout change),
// so the sidebar is free for the directory outline.
function clientNav() {
  return `<nav class="client-nav" aria-label="文件导航">${[['all', '全部文件'], ['mine', '我的文件']].map(([key, text]) => `<button class="nav-item" data-page="${key}">${text}</button>`).join('')}</nav>`;
}

// Drag handle letting the user widen or narrow the sidebar; width persists per browser.
const resizeHandle = () => `<div class="sidebar-resize" role="separator" aria-orientation="vertical" tabindex="0" aria-label="拖动调整侧栏宽度" title="拖动调整侧栏宽度"></div>`;

function shell() {
  if (isAdmin) {
    app.innerHTML = `<div class="admin-workspace"><aside class="sidebar">${resizeHandle()}${brand()}${sidebarNav([['overview', 'chart', '运行概览'], ['all', 'folder', '文件管理'], ['users', 'users', '用户管理'], ['invites', 'link', '邀请码'], ['logs', 'activity', '操作记录'], ['requests', 'document', '请求日志']], '后台导航')}<div class="sidebar-bottom"><a class="return-link" href="/">${icon('external')}打开下载站</a><div class="account-row">${accountMarkup()}</div></div></aside><div class="workspace-body"><header class="admin-topbar"><div class="topbar-leading">${sidebarToggle()}<span>管理后台 <span class="slash">/</span> <b id="crumbTitle"></b></span></div><div class="header-actions">${themeButton()}<div class="admin-mobile-account">${accountMarkup()}</div></div></header><section class="page"><div class="page-heading"><div><h1 id="pageTitle"></h1><p id="pageDescription" class="muted"></p></div><div id="pageActions"></div></div><div id="pageContent"></div></section><footer class="workspace-footer">${authorMarkup()}</footer></div></div>`;
  } else {
    // Shared shell with the admin surface (sidebar + topbar + page) so scrolling matches, but
    // the page scope tabs stay in the top bar and the directory outline takes the sidebar.
    // There is deliberately no admin link here.
    app.innerHTML = `<div class="admin-workspace client-workspace"><aside class="sidebar">${resizeHandle()}${brand()}<div class="catalog-rail-head"><h2>目录</h2></div><div id="folderTreeNav" class="folder-list"></div><div class="sidebar-bottom">${storageMarkup()}<div class="account-row">${accountMarkup()}</div></div></aside><div class="workspace-body"><header class="admin-topbar client-topbar">${sidebarToggle()}${clientNav()}<div class="header-actions">${themeButton()}<div class="admin-mobile-account">${accountMarkup()}</div></div></header><section class="client-page"><div class="catalog-heading"><div><h1 id="pageTitle"></h1></div><div id="pageActions" class="catalog-search"></div></div><div id="pageContent"></div></section><footer class="workspace-footer">${authorMarkup()}</footer></div></div>`;
  }
  document.body.classList.remove('auth-active');
  updateSiteLinks();
  initSidebarResize($('.sidebar'));
  updateStorage();
}
function updateStorage() {
  if ($('#storageValue')) {
    $('#storageValue').textContent = `${formatSize(state.user.usedBytes)}/${state.user.quotaBytes ? formatSize(state.user.quotaBytes) : '不限额'}`;
    $('#storageProgress').value = state.user.quotaBytes ? Math.min(100, state.user.usedBytes / state.user.quotaBytes * 100) : 0;
  }
}

async function fetchAllFiles(scope, request) {
  const files = [];
  // Keyed by path: folder entries are records, so a Set of the entries themselves would keep one
  // copy per page and slowly accumulate duplicates.
  const folders = new Map();
  let page = 0;
  let total = 0;
  while (true) {
    if (request !== pageRequest) return null;
    const result = await api(`/api/files?${new URLSearchParams({ scope, page: String(page), pageSize: '500' })}`);
    if (request !== pageRequest) return null;
    const batch = Array.isArray(result.files) ? result.files : [];
    for (const folder of Array.isArray(result.folders) ? result.folders : []) {
      if (!folders.has(folder.path)) folders.set(folder.path, folder);
    }
    files.push(...batch);
    total = Number.isSafeInteger(result.total) ? result.total : files.length;
    if (!result.hasMore || !batch.length) break;
    page += 1;
  }
  return { files, folders: [...folders.values()], total, hasMore: false };
}

function selectionKey(type, value) { return `${type}:${value}`; }
function selectionMarkup(type, value, label) {
  const key = selectionKey(type, value);
  return `<input class="resource-checkbox" type="checkbox" data-selection-type="${type}" data-selection-value="${esc(value)}" aria-label="选择${esc(label)}" ${state.selectedItems.has(key) ? 'checked' : ''}>`;
}
function selectionEntries() { return [...state.selectedItems.values()]; }
function updateSelection(input) {
  const key = selectionKey(input.dataset.selectionType, input.dataset.selectionValue);
  if (input.checked) state.selectedItems.set(key, { type: input.dataset.selectionType, value: input.dataset.selectionValue });
  else state.selectedItems.delete(key);
  renderPathNav();
}
function clearSelection() { state.selectedItems.clear(); }

function currentFolderPath() {
  return isAdmin && state.folder === '__root__' ? ROOT_FOLDER : state.folder;
}

function folderDeleteMarkup() {
  const folder = currentFolderPath();
  const node = state.catalog && getCatalogNode(state.catalog, folder);
  const selected = selectionEntries();
  const files = selected.filter(item => item.type === 'file').map(item => state.files.find(file => file.id === item.value));
  const canDeleteFiles = files.length === selected.length && files.every(file => file && (isAdmin || file.ownerId === state.user.id));
  const deletingFiles = selected.length > 0;
  const disabled = deletingFiles ? !canDeleteFiles : !folder || !node || countFiles(node) > 0;
  const label = deletingFiles ? files.length !== selected.length ? '请只选择文件' : canDeleteFiles ? `删除选中的 ${files.length} 个文件` : '无权删除选中的文件' : folder ? disabled ? '当前文件夹不可删除' : '删除当前空文件夹' : '请先选择文件';
  return `<button class="icon-button nav-step" type="button" data-action="${deletingFiles ? 'delete-selected-files' : 'delete-folder'}" data-folder-path="${esc(folder)}" aria-label="${label}" title="${label}"${disabled ? ' disabled' : ''}>${icon('trash')}</button>`;
}

function publicToolbarMarkup() {
  const primaryAction = `<button class="button button-primary file-upload-action" data-action="upload">${icon('upload')}<span>上传文件</span></button>`;
  return `<div class="file-toolbar"><label class="search">${icon('search')}<input id="searchFiles" type="search" placeholder="搜索当前目录及子目录" value="${esc(state.q)}" aria-label="搜索当前目录及子目录"></label><div class="file-toolbar-actions"><button class="button button-quiet" data-action="create-folder">${icon('plus')}新建文件夹</button>${primaryAction}<button class="icon-button" data-action="refresh" aria-label="刷新文件" title="刷新文件">${icon('refresh')}</button></div></div>`;
}

function ensureFolderAncestors(path) {
  const normalized = String(path || '');
  if (!normalized) return;
  const segments = normalized.split('/');
  let current = '';
  for (let index = 0; index < segments.length - 1; index += 1) {
    current = current ? `${current}/${segments[index]}` : segments[index];
    state.expandedFolders.add(current);
  }
}

function treeFileMarkup(file) {
  const name = String(file?.name ?? '');
  const kind = fileKind((name.includes('.') ? name.split('.').pop() : 'FILE').slice(0, 6).toUpperCase());
  return `<button class="folder-link tree-file" type="button" data-kind="${kind}" data-action="file-info" data-id="${esc(file.id)}" title="${esc(name)}">${icon(`file-${kind}`)}<span>${esc(name)}</span></button>`;
}

function folderNodeMarkup(node) {
  const hasChildren = node.children.length > 0 || node.files.length > 0;
  const expanded = state.expandedFolders.has(node.path);
  const selected = state.folder === node.path;
  const toggle = hasChildren
    ? `<button class="folder-toggle ${expanded ? 'expanded' : ''}" type="button" data-action="toggle-folder" data-folder-toggle="${esc(node.path)}" aria-label="${expanded ? '收起' : '展开'} ${esc(node.name)}" aria-expanded="${expanded}">${icon('chevron')}</button>`
    : '<span class="folder-toggle-spacer" aria-hidden="true"></span>';
  const children = hasChildren && expanded
    ? `<div class="folder-children">${node.children.map(folderNodeMarkup).join('')}${node.files.map(treeFileMarkup).join('')}</div>`
    : '';
  return `<div class="folder-tree-node"><div class="folder-tree-row">${toggle}<button class="folder-link ${selected ? 'selected' : ''}" type="button" data-folder="${esc(node.path)}" aria-current="${selected ? 'page' : 'false'}" title="${esc(node.path)}">${icon('folder')}<span>${esc(node.name)}</span><small>${countFiles(node)}</small></button></div>${children}</div>`;
}

function renderFolderTree() {
  const tree = $('#folderTreeNav');
  if (!tree || !state.catalog) return;
  const rootSelected = state.folder === ROOT_FOLDER;
  const scrollTop = tree.scrollTop;
  tree.innerHTML = `<button class="folder-link folder-root ${rootSelected ? 'selected' : ''}" type="button" data-folder="" aria-current="${rootSelected ? 'page' : 'false'}">${icon('grid')}<span>全部文件</span><small>${countFiles(state.catalog)}</small></button>${state.catalog.children.map(folderNodeMarkup).join('')}${state.catalog.files.map(treeFileMarkup).join('')}`;
  tree.scrollTop = scrollTop;
}

// ---------------------------------------------------------------------------
// Folder navigation history (back / forward / up), Windows-Explorer style.
// The stack stores the *client* form of a folder path ('' = root / "全部文件").
// Admin's dropdown uses '__root__' for the root-only filter, so applyFolderNavigation
// translates between the two forms; the stack itself stays uniform for both surfaces.
// ---------------------------------------------------------------------------

function currentHistoryLabel() {
  if (isAdmin) return state.folder === '__root__' ? '' : state.folder;
  return state.folder || '';
}

/** Metadata paths use '/' internally; the visible address bar uses Windows-style backslashes. */
function normalizeFolderPath(value) {
  return String(value ?? '').replace(/\\/g, '/').split('/').filter(Boolean).join('/');
}

function formatFolderPath(value) {
  const normalized = normalizeFolderPath(value);
  return normalized ? `\\${normalized.split('/').join('\\')}` : '\\';
}

function parseFolderPath(value) {
  return normalizeFolderPath(value);
}

function folderHistoryAtStart() { return state.folderCursor <= 0; }
function folderHistoryAtEnd() { return state.folderCursor >= state.folderHistory.length - 1; }

/** Record a new position, discarding any forward entries (as a browser would). */
function pushFolderHistory(folder) {
  const value = String(folder || '');
  if (state.folderHistory[state.folderCursor] === value) return;
  state.folderHistory = state.folderHistory.slice(0, state.folderCursor + 1);
  state.folderHistory.push(value);
  state.folderCursor = state.folderHistory.length - 1;
}

/** Apply a folder to the current surface and re-render, without touching history. */
function applyFolderNavigation(folder) {
  const value = String(folder || '');
  if (isAdmin) {
    clearSelection();
    // The admin view is directory-based too: an empty value is the root directory, not a
    // flat "all files" mode that would make every file appear alongside the root folders.
    state.folder = value || '__root__';
    const filter = $('#folderFilter');
    if (filter) filter.value = state.folder;
    renderFiles();
    return;
  }
  if (!state.catalog || !getCatalogNode(state.catalog, value)) return;
  clearSelection();
  state.folder = value;
  state.q = '';
  const input = $('#searchFiles');
  if (input) input.value = '';
  ensureFolderAncestors(value);
  renderFiles();
}

/** Folder change initiated by the user: validate first, then record and apply. Recording before
 *  validating would leave unreachable folders on the back/forward stack. */
function goFolder(folder) {
  const value = String(folder || '');
  if (!isAdmin && (!state.catalog || !getCatalogNode(state.catalog, value))) return;
  pushFolderHistory(value);
  applyFolderNavigation(value);
}

function folderBack() {
  if (folderHistoryAtStart()) return;
  state.folderCursor -= 1;
  applyFolderNavigation(state.folderHistory[state.folderCursor]);
}

function folderForward() {
  if (folderHistoryAtEnd()) return;
  state.folderCursor += 1;
  applyFolderNavigation(state.folderHistory[state.folderCursor]);
}

/** One level up; at the root there is nowhere to go, so the control is disabled. */
function folderUp() {
  const current = currentHistoryLabel();
  if (!current) return;
  const cut = current.lastIndexOf('/');
  goFolder(cut === -1 ? '' : current.slice(0, cut));
}

const navButton = (action, iconName, label, disabled) =>
  `<button class="icon-button nav-step" type="button" data-action="${action}" aria-label="${label}" title="${label}"${disabled ? ' disabled' : ''}>${icon(iconName)}</button>`;

/** The three step buttons; rendered into the address row so they sit before the path. */
function pathNavMarkup() {
  return `<div class="path-nav" role="group" aria-label="文件夹导航">${navButton('folder-back', 'arrow-left', '后退', folderHistoryAtStart())
    }${navButton('folder-forward', 'arrow-right', '前进', folderHistoryAtEnd())
    }${navButton('folder-up', 'level-up', '返回上一级', !currentHistoryLabel())}${folderDeleteMarkup()}</div>`;
}

function pathActionsMarkup() {
  return `<div class="path-actions" role="group" aria-label="文件操作"><button class="button button-quiet button-sm" type="button" data-action="cut"${state.selectedItems.size ? '' : ' disabled'}>${icon('cut')}剪切</button><button class="button button-quiet button-sm" type="button" data-action="paste"${state.cutItems.length ? '' : ' disabled'}>${icon('paste')}粘贴</button></div>`;
}

/** Re-render just the buttons after navigation so disabled states stay accurate, and keep the
 *  editable path in step with the folder the view actually shows. */
function renderPathNav() {
  const host = $('#pathNav');
  if (host) host.innerHTML = pathNavMarkup();
  const actions = $('#pathActions');
  if (actions) actions.innerHTML = pathActionsMarkup();
  const path = $('#folderPath');
  if (path) path.value = formatFolderPath(currentHistoryLabel());
}

/** The address row is a real input: type a folder path and press Enter (or leave the field) to go
 *  there, Escape restores the current path. An unknown path is refused instead of navigating. */
function wireFolderPathInput() {
  const input = $('#folderPath');
  if (!input) return;
  const sync = () => { input.value = formatFolderPath(currentHistoryLabel()); };
  const submit = () => {
    const value = parseFolderPath(input.value);
    if (value === currentHistoryLabel()) { sync(); return; }
    if (!state.catalog || !getCatalogNode(state.catalog, value)) { toast('文件夹不存在', true); sync(); return; }
    goFolder(value);
    renderPathNav();
  };
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter') { event.preventDefault(); submit(); }
    else if (event.key === 'Escape') { event.preventDefault(); sync(); input.blur(); }
  });
  input.addEventListener('blur', submit);
}

function selectFolder(path) {
  const next = String(path || '');
  if (!state.catalog || !getCatalogNode(state.catalog, next)) return;
  goFolder(next);
  renderPathNav();
}

async function loadPage() {
  const request = ++pageRequest;
  if (!state.user || !$('#pageContent')) return;
  const page = state.page;
  for (const nav of document.querySelectorAll('[data-page]')) { nav.classList.toggle('active', nav.dataset.page === page); nav.setAttribute('aria-current', nav.dataset.page === page ? 'page' : 'false'); }
  const title = isAdmin && page === 'all' ? '文件管理' : titles[page];
  $('#pageTitle').textContent = title; if ($('#crumbTitle')) $('#crumbTitle').textContent = title;
  if ($('#pageDescription')) $('#pageDescription').textContent = isAdmin ? { overview: '查看站内资源与当前传输。', all: '管理站内文件，查看上传者和可见范围。', mine: '你上传的文件，集中保存在这里。', users: '管理账号、访问权限与传输限额。', logs: '登录、上传、下载、删除、改密等关键操作。', requests: '全部 HTTP 请求，含静态资源与未登录访问。' }[page] : '';
  if ($('#pageActions')) $('#pageActions').innerHTML = isAdmin
    ? page === 'users' ? `<button class="button button-primary" data-action="new-user">${icon('plus')}添加用户</button>` : page === 'invites' ? `<button class="button button-primary" data-action="new-invite">${icon('plus')}生成邀请码</button>` : ['all', 'mine'].includes(page) ? `<button class="button button-primary" data-action="upload">${icon('upload')}上传文件</button>` : `<button class="button button-quiet" data-action="refresh">${icon('refresh')}刷新</button>`
    : '';
  $('#pageContent').innerHTML = '<div class="loading-line" role="status" aria-label="正在加载"><span></span><span></span><span></span></div>';
  try {
    if (isAdmin && ['overview', 'users', 'invites', 'logs', 'requests'].includes(page)) {
      const content = await adminUI.render(page); if (request !== pageRequest) return;
      $('#pageContent').innerHTML = content; return;
    }
    if (isAdmin) {
      const [fileResult, me] = await Promise.all([api(`/api/files?scope=${page}`), api('/api/me')]);
      if (request !== pageRequest) return;
      const files = Array.isArray(fileResult.files) ? fileResult.files : [];
      state.files = files; state.folders = Array.isArray(fileResult.folders) ? fileResult.folders : [];
      state.filesTotal = files.length; state.filesHasMore = false; state.me = me; state.user = me.user;
      state.catalog = buildCatalog(state.files, state.folders);
      const folders = [...new Set([...state.folders.map(folder => folder.path), ...files.map(f => f.folder).filter(Boolean)])].sort();
      const toolbar = `<div class="file-toolbar"><label class="search">${icon('search')}<input id="searchFiles" type="search" placeholder="搜索当前目录及子目录" value="${esc(state.q)}" aria-label="搜索当前目录及子目录"></label><select id="folderFilter" aria-label="按文件夹筛选"><option value="__root__">根目录</option>${folders.map(folder => `<option value="${esc(folder)}">${esc(folder)}</option>`).join('')}</select><div class="file-toolbar-actions"><button class="button button-quiet" data-action="create-folder">${icon('plus')}新建文件夹</button><button class="button button-quiet" data-action="refresh" aria-label="刷新文件">${icon('refresh')}</button></div></div>`;
      const summary = `<div class="results-header"><h2>站内文件 <span class="count">${files.length}</span></h2><span>${formatSize(files.reduce((sum, f) => sum + f.size, 0))}</span></div>`;
      // Address row: the three step buttons come first, then the current folder path.
      const addressRow = `<div class="path-bar"><div id="pathNav"></div><input id="folderPath" class="folder-path" type="text" aria-label="当前位置，可输入文件夹路径后回车跳转" autocomplete="off" spellcheck="false" placeholder="根目录"><div id="pathActions"></div></div>`;
      // Toolbar goes in the page heading, outside the card.
      // The administrator's file view is a list of individual cards, so the pane itself carries no
      // frame — and no footer repeating the file count.
      $('#pageContent').innerHTML = `<div class="files-pane">${summary}${addressRow}<div id="filesResult"></div></div>`;
      $('#pageActions').innerHTML = toolbar;
      if (![...$('#folderFilter').options].some(o => o.value === state.folder)) state.folder = '__root__';
      $('#folderFilter').value = state.folder;
      // Keep the history cursor in step with the folder the view actually shows.
      state.folderHistory[state.folderCursor] = currentHistoryLabel();
      renderPathNav();
      wireFolderPathInput();
      updateStorage(); renderFiles();
      return;
    }
    const [fileResult, me] = await Promise.all([fetchAllFiles(page, request), api('/api/me')]);
    if (request !== pageRequest || !fileResult) return;
    state.files = fileResult.files; state.folders = fileResult.folders || []; state.filesTotal = fileResult.total; state.filesHasMore = fileResult.hasMore; state.me = me; state.user = me.user;
    state.catalog = buildCatalog(state.files, state.folders);
    if (!getCatalogNode(state.catalog, state.folder)) state.folder = ROOT_FOLDER;
    // Search + upload live in the page heading. The public list keeps its count and
    // breadcrumbs outside the single bordered row group, matching the directory view.
    const toolbar = publicToolbarMarkup();
    // Address row: the three step buttons come first, then the current folder path.
    $('#pageContent').innerHTML = `<section class="catalog-results"><div id="catalogSummary" class="catalog-summary"></div><div class="path-bar"><div id="pathNav"></div><input id="folderPath" class="folder-path" type="text" aria-label="当前位置，可输入文件夹路径后回车跳转" autocomplete="off" spellcheck="false" placeholder="全部文件"><div id="pathActions"></div></div><div id="filesResult"></div></section>`;
    // Keep the history cursor in step with the folder the view actually shows.
    state.folderHistory[state.folderCursor] = currentHistoryLabel();
    renderPathNav();
    wireFolderPathInput();
    $('#pageActions').innerHTML = toolbar;
    updateStorage(); renderFolderTree(); renderFiles();
  } catch (error) {
    if (request === pageRequest && $('#pageContent')) $('#pageContent').innerHTML = `<div class="empty-state">${icon('alert')}<h2>暂时无法加载</h2><p>${esc(error.message)}</p><button class="button" data-action="refresh">重新加载</button></div>`;
  }
}

function fileKind(ext) {
  // Each Office family and PDF gets its own filled badge; txt and anything unclassified keeps
  // `document`. The icon id is always `file-<kind>`.
  if (/^(DOC|DOCX|ODT|RTF)$/.test(ext)) return 'word';
  if (/^(XLS|XLSX|ODS|CSV)$/.test(ext)) return 'excel';
  if (/^(PPT|PPTX|ODP)$/.test(ext)) return 'powerpoint';
  if (ext === 'PDF') return 'pdf';
  return /^(PNG|JPG|JPEG|WEBP|SVG|GIF)$/.test(ext) ? 'image' : /^(ZIP|7Z|RAR|TAR|GZ)$/.test(ext) ? 'archive' : /^(MP4|MOV|WEBM)$/.test(ext) ? 'video' : /^(MP3|FLAC|WAV)$/.test(ext) ? 'audio' : /^(JS|TS|PY|JSON|HTML|CSS)$/.test(ext) ? 'code' : 'document';
}

function fileActionsMarkup(file) {
  return `<a class="download-button" href="/api/files/${encodeURIComponent(file.id)}/download" title="下载 ${esc(file.name)}">下载</a><button class="icon-button" data-action="file-info" data-id="${esc(file.id)}" aria-label="${esc(file.name)} 的下载链接与详情" title="链接与详情">${icon('more')}</button>`;
}

/** One row per folder: the selection box is the first thing inside the rounded card, matching the
    file rows. Both surfaces show the creator after the folder metadata; showOwner additionally
    adds the creation date, which only the administrator's view carries. */
function folderRowMarkup(node, options = {}) {
  const details = [`${countFiles(node)} 个文件`, `上传者：${node.ownerName || '未知'}`];
  if (options.showOwner && node.createdAt) details.push(date(node.createdAt).split(' ')[0]);
  return `<article class="resource-entry" role="listitem"><div class="folder-item">${selectionMarkup('folder', node.path, node.name)}<button class="folder-item-main" type="button" data-folder="${esc(node.path)}" title="打开 ${esc(node.path)}"><span class="folder-item-icon">${icon('folder')}</span><span class="folder-item-copy"><strong>${esc(node.name)}</strong><small>${esc(details.join(' · '))}</small></span><span class="folder-item-arrow">${icon('arrow-right')}</span></button></div></article>`;
}

/** One row per file, every file carries its own selection box — moving and pasting is open to any
    signed-in user. The uploader follows the file path on both surfaces; showOwner selects the exact
    path form used by the administrator view. */
function fileRowMarkup(file, options = {}) {
  const name = String(file?.name ?? '');
  const ext = (name.includes('.') ? name.split('.').pop() : 'FILE').slice(0, 6).toUpperCase();
  const location = options.showOwner ? (file.folder || '根目录') : (folderPathForFile(file) || '根目录');
  const place = `${esc(location)}${file.ownerName ? ` · 上传者：${esc(file.ownerName)}` : ''}`;
  const badge = `<span class="pill">${icon(file.visibility === 'public' ? 'share' : 'lock')}${file.visibility === 'public' ? '公开' : '私有'}</span>`;
  const kind = fileKind(ext);
  return `<article class="resource-entry${options.searchMode ? ' search-result' : ''}" role="listitem"><div class="resource-row">${selectionMarkup('file', file.id, name)}<span class="resource-icon" data-kind="${kind}">${icon(`file-${kind}`)}</span><div class="resource-main"><div class="resource-name-line"><strong title="${esc(name)}">${esc(name)}</strong><span class="extension">${esc(ext)}</span></div><div class="resource-meta"><span class="resource-path">${icon('folder')}${place}</span><span class="resource-size">${formatSize(file.size)}</span></div></div>${badge}<div class="resource-date">${date(file.createdAt).split(' ')[0]}</div><div class="row-actions">${fileActionsMarkup(file)}</div></div></article>`;
}

function renderFiles() {
  const result = $('#filesResult');
  if (!result) return;
  const path = $('#folderPath');
  if (path) path.value = formatFolderPath(currentHistoryLabel());
  if (isAdmin) {
    const query = state.q.toLowerCase().trim();
    const folderPath = state.folder === '__root__' ? ROOT_FOLDER : state.folder;
    // Show only direct files in the root/directory list. Search deliberately includes descendants,
    // matching the download site and keeping each file in one place instead of duplicating the
    // whole catalogue under the root card.
    const files = query
      ? searchCatalogFiles(state.files, folderPath, state.q)
      : directFiles(state.files, folderPath);
    for (const button of document.querySelectorAll('[data-folder]')) button.classList.toggle('selected', button.dataset.folder === state.folder);
    const currentNode = getCatalogNode(state.catalog, folderPath);
    const childFolders = query ? [] : currentNode?.children || [];
    if (!files.length && !childFolders.length) { result.innerHTML = `<div class="empty-state">${icon('folder')}<h2>${state.q ? '没有找到匹配文件' : '这里还没有文件'}</h2><p>${state.q ? '试试其他关键词，或切换文件夹。' : '点击上方的上传文件，添加第一份资料。'}</p></div>`; return; }
    // Each row is its own card; the pane draws no frame of its own, and no total is repeated below
    // the list — the count lives in the header above it.
    const items = [...childFolders.map(folder => folderRowMarkup(folder, { showOwner: true })), ...files.map(file => fileRowMarkup(file, { showOwner: true }))];
    result.innerHTML = `<div class="resource-list" role="list">${items.join('')}</div>`;
    return;
  }

  const node = getCatalogNode(state.catalog, state.folder) || state.catalog;
  const query = state.q.trim();
  const files = searchCatalogFiles(state.files, node.path, query);
  const folders = query ? [] : childFolders(state.catalog, node.path);
  const currentFiles = directFiles(state.files, node.path);
  const summary = $('#catalogSummary');
  if (summary) summary.textContent = query ? `${files.length}个结果` : `${currentFiles.length}个文件${folders.length ? `  ${folders.length}个文件夹` : ''}`;
  renderFolderTree();

  const items = [...folders.map(folderRowMarkup), ...files.map(file => fileRowMarkup(file, { searchMode: Boolean(query) }))];
  if (!items.length) {
    const heading = query ? '没有找到匹配文件' : node.path ? '当前目录为空' : '这里还没有文件';
    const scope = node.path ? `在“${esc(node.path)}”及其子目录中` : '在全部目录中';
    const detail = query ? `${scope}没有找到“${esc(query)}”的匹配项。` : '点击上方的上传文件，添加第一份资料。';
    result.innerHTML = `<div class="empty-state">${icon(query ? 'search' : 'folder')}<h2>${heading}</h2><p>${detail}</p></div>`;
    return;
  }
  result.innerHTML = `<div class="resource-list" role="list">${items.join('')}</div>`;
}

function openDialog(id) { $(`#${id}`).showModal(); }
function closeDialog(id) {
  if (id === 'uploadDialog' && state.uploading) { state.cancelled = true; state.xhr?.abort(); }
  if (id === 'confirmDialog' && $('#confirmDialogSubmit')) $('#confirmDialogSubmit').dataset.action = 'confirm-delete';
  $(`#${id}`).close();
}

/** Uploads initiated at the root go to the user's own folder, matching the server fallback. */
function uploadFolderPath() {
  return currentFolderPath() || state.user?.username || '';
}

function uploadDestinationLabel() {
  return formatFolderPath(uploadFolderPath());
}

/** Replace the file input's selection programmatically (used by page-level drag and drop). */
function setUploadInputFiles(files) {
  const transfer = new DataTransfer();
  for (const file of files) transfer.items.add(file);
  const input = $('#uploadFiles');
  input.files = transfer.files;
  input.dispatchEvent(new Event('change'));
}

function renderSelectedUploads(files) {
  const selection = $('#uploadSelection');
  const queue = $('#uploadQueue');
  if (!files.length) {
    selection.hidden = true;
    selection.textContent = '';
    queue.hidden = true;
    queue.innerHTML = '';
    return;
  }
  selection.hidden = false;
  selection.textContent = `已选择 ${files.length} 个文件，共 ${formatSize(files.reduce((sum, file) => sum + file.size, 0))} · 上传到：${uploadDestinationLabel()}`;
  queue.hidden = false;
  queue.innerHTML = `<div class="upload-queue-head"><span>待上传文件</span><span>${files.length} 个</span></div>${files.map((file, index) => `
    <div class="queue-item" id="queue-${index}"><div><strong title="${esc(file.name)}">${esc(file.name)}</strong><span class="queue-status">待上传 · ${formatSize(file.size)}</span></div></div>`).join('')}`;
}

function setUploadSubmitMode(complete) {
  state.uploadComplete = Boolean(complete);
  const button = $('#uploadForm [data-upload-submit]');
  if (!button) return;
  const label = $('span', button);
  if (label) label.textContent = complete ? '上传完成' : '开始上传';
  button.setAttribute('aria-label', complete ? '上传完成，关闭并返回文件列表' : '开始上传');
}

function openUploadDialog(files = []) {
  if (state.uploading) { openDialog('uploadDialog'); return; }
  const form = $('#uploadForm');
  form.reset();
  $('#uploadForm [name=visibility]').value = 'public';
  $('#uploadSelection').hidden = true;
  $('#uploadSelection').textContent = '';
  $('#uploadQueue').hidden = true;
  $('#uploadQueue').innerHTML = '';
  setUploadSubmitMode(false);
  openDialog('uploadDialog');
  if (files.length) setUploadInputFiles(files);
}

// Page-level drop zone. The dialog itself owns its smaller drop zone; this one handles files
// dropped anywhere on the file list and sends them to the directory currently being viewed.
let pageDropOverlay = null;
let pageDragDepth = 0;
function ensurePageDropOverlay() {
  if (pageDropOverlay) return pageDropOverlay;
  pageDropOverlay = document.createElement('div');
  pageDropOverlay.id = 'pageDropOverlay';
  pageDropOverlay.className = 'page-drop-overlay';
  pageDropOverlay.hidden = true;
  pageDropOverlay.innerHTML = '<div class="page-drop-card"><span class="page-drop-title"></span><small></small></div>';
  document.body.append(pageDropOverlay);
  return pageDropOverlay;
}
function hidePageDropOverlay() {
  pageDragDepth = 0;
  if (pageDropOverlay) pageDropOverlay.hidden = true;
}
function canPageAcceptDrop(event) {
  if (!state.user || !['all', 'mine'].includes(state.page) || state.uploading) return false;
  if ($('#uploadDialog')?.open || document.querySelector('dialog[open]')) return false;
  return Array.from(event.dataTransfer?.types || []).includes('Files');
}
function showPageDropOverlay() {
  const overlay = ensurePageDropOverlay();
  // Frame the file list itself (not the whole viewport), including its visible scroll area.
  const target = $('#filesResult') || $('#pageContent');
  const rect = target?.getBoundingClientRect();
  if (!rect || rect.width <= 0 || rect.height <= 0) return;
  overlay.style.left = `${rect.left}px`;
  overlay.style.top = `${rect.top}px`;
  overlay.style.width = `${rect.width}px`;
  overlay.style.height = `${rect.height}px`;
  $('.page-drop-title', overlay).textContent = '松开鼠标上传文件';
  $('small', overlay).textContent = `文件将保存到：${uploadDestinationLabel()}`;
  overlay.hidden = false;
}
document.addEventListener('dragenter', event => {
  if (!canPageAcceptDrop(event)) return;
  event.preventDefault();
  pageDragDepth += 1;
  showPageDropOverlay();
});
document.addEventListener('dragover', event => {
  if (!canPageAcceptDrop(event)) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
});
document.addEventListener('dragleave', event => {
  if (!pageDropOverlay || pageDropOverlay.hidden) return;
  pageDragDepth = Math.max(0, pageDragDepth - 1);
  if (pageDragDepth === 0 || !event.relatedTarget) hidePageDropOverlay();
});
document.addEventListener('drop', event => {
  if (!pageDropOverlay || pageDropOverlay.hidden) return;
  if (!canPageAcceptDrop(event)) { hidePageDropOverlay(); return; }
  event.preventDefault();
  const files = [...event.dataTransfer.files];
  hidePageDropOverlay();
  if (files.length) openUploadDialog(files);
});
window.addEventListener('blur', hidePageDropOverlay);

let pendingDelete = null;
let pendingFileIds = [];
let pendingFolder = '';
let pendingUserIds = [];
let pendingInviteIds = [];
function openFolderDialog() {
  let dialog = $('#folderDialog');
  if (!dialog) {
    dialog = document.createElement('dialog');
    dialog.id = 'folderDialog'; dialog.className = 'modal modal-compact';
    dialog.setAttribute('aria-labelledby', 'folderDialogTitle'); document.body.append(dialog);
  }
  const parent = currentFolderPath();
  const parentPrefix = parent ? formatFolderPath(parent).slice(1) + '\\' : '';
  dialog.innerHTML = `<div class="modal-head"><h2 id="folderDialogTitle">新建文件夹</h2><button class="icon-button" data-action="close-dialog" data-dialog="folderDialog" aria-label="关闭新建文件夹窗口">${icon('close')}</button></div><form id="folderForm" class="modal-body"><label class="field"><span>文件夹路径</span><input name="path" maxlength="160" required value="${esc(parentPrefix)}" placeholder="例如：学习资料\\2026"></label><div class="modal-actions"><button class="button button-quiet" type="button" data-action="close-dialog" data-dialog="folderDialog">取消</button><button class="button button-primary" type="submit">创建文件夹</button></div></form>`;
  $('#folderForm', dialog).addEventListener('submit', async event => {
    event.preventDefault();
    const button = $('button[type=submit]', event.target); button.disabled = true;
    try {
      const path = parseFolderPath(event.target.elements.path.value.trim());
      await api('/api/folders', { method: 'POST', body: { path } });
      closeDialog('folderDialog');
      toast('文件夹已创建'); await loadPage();
    } catch (error) { toast(error.message, true); }
    finally { button.disabled = false; }
  });
  openDialog('folderDialog');
}

async function fileInfo(id) {
  const file = state.files.find(f => f.id === id); if (!file) return;
  let dialog = $('#fileDialog');
  if (!dialog) { dialog = document.createElement('dialog'); dialog.id = 'fileDialog'; dialog.className = 'modal modal-wide'; dialog.setAttribute('aria-labelledby', 'fileDialogTitle'); document.body.append(dialog); }
  const canEditVisibility = isAdmin || file.ownerId === state.user.id;
  dialog.innerHTML = `<div class="modal-head"><h2 id="fileDialogTitle">文件详情</h2><button class="icon-button" data-action="close-dialog" data-dialog="fileDialog" aria-label="关闭详情">${icon('close')}</button></div><div class="modal-body"><h3 class="break-word">${esc(file.name)}</h3><dl class="file-details"><dt>大小</dt><dd>${formatSize(file.size)}</dd><dt>上传者</dt><dd>${esc(file.ownerName)}</dd><dt>SHA-256</dt><dd class="hash">${esc(file.sha256)}</dd></dl>${canEditVisibility ? `<div class="visibility-editor"><label class="field"><span>文件权限</span><select id="fileVisibility"><option value="public" ${file.visibility === 'public' ? 'selected' : ''}>公开</option><option value="private" ${file.visibility === 'private' ? 'selected' : ''}>私有</option></select></label><button class="button button-quiet button-sm" data-action="set-visibility" data-id="${id}">保存权限</button></div>` : ''}<div class="link-section"><h3>下载器链接</h3><p class="muted">适用于 IDM、aria2 等下载器，可多连接下载。链接有效期 30 分钟，持有链接的人可下载此文件，请妥善保管。</p><div id="linkResult"></div><div class="link-actions${canEditVisibility ? ' link-actions-managed' : ''}"><button class="button button-primary" data-action="make-link" data-id="${id}">${icon('link')}生成临时链接</button><button class="button button-quiet" data-action="revoke-link" data-id="${id}">撤销链接</button>${canEditVisibility ? `<button class="button button-danger link-delete" data-action="delete-file" data-id="${id}">${icon('trash')}删除文件</button>` : ''}</div></div></div>`;
  openDialog('fileDialog');
}

/**
 * Arm the shared confirmation dialog and open it.
 *
 * The intent MUST be set here, on every open. It used to be set by only some callers, with the rest
 * (deleting a file) relying on closeDialog() to restore the default — and a `<dialog>` dismissed
 * with Esc fires `close` without ever calling closeDialog(), so the button kept a previous
 * intention. The next confirmation then ran the wrong action: pressing 删除 on a file deleted
 * whatever the stale action named, and the file survived.
 */
function confirmAction(action, message) {
  $('#confirmDialogMessage').textContent = message;
  $('#confirmDialogSubmit').dataset.action = action;
  openDialog('confirmDialog');
}
// Belt and braces: `close` fires for every dismissal path, including Esc and a programmatic close().
$('#confirmDialog')?.addEventListener('close', () => {
  const submit = $('#confirmDialogSubmit');
  if (submit) submit.dataset.action = 'confirm-delete';
});

// Search and folder filtering are delegated from #app rather than attached to each freshly built
// toolbar. The toolbar is rebuilt by loadPage on both surfaces, so attaching per branch meant the
// download site's search box ended up with no listener at all: typing in it did nothing. #app
// survives every rebuild, so one listener covers both surfaces and cannot drift again.
app.addEventListener('input', event => {
  if (event.target?.id !== 'searchFiles') return;
  state.q = event.target.value;
  renderFiles();
});
app.addEventListener('change', event => {
  if (event.target?.id !== 'folderFilter') return;
  goFolder(event.target.value);
  renderPathNav();
});

document.addEventListener('click', async event => {
  const selection = event.target.closest('input[data-selection-type]');
  if (selection) { updateSelection(selection); return; }
  const actionButton = event.target.closest('[data-action]');
  if (actionButton?.dataset.action === 'delete-folder') {
    pendingFolder = actionButton.dataset.folderPath;
    confirmAction('confirm-delete-folder', `确定删除空文件夹“${pendingFolder}”？`);
    return;
  }
  const folder = event.target.closest('[data-folder]');
  if (folder) {
    // Both surfaces record the move so 后退 / 前进 work identically.
    goFolder(folder.dataset.folder);
    renderPathNav();
    return;
  }
  const nav = event.target.closest('[data-page]');
  if (nav) { location.hash = nav.dataset.page; return; }
  const button = actionButton; if (!button) return;
  const action = button.dataset.action;
  try {
    if (action === 'toggle-folder') {
      const path = button.dataset.folderToggle;
      if (state.expandedFolders.has(path)) state.expandedFolders.delete(path);
      else state.expandedFolders.add(path);
      renderFolderTree();
      document.querySelectorAll('[data-folder-toggle]').forEach(el => { if (el.dataset.folderToggle === path) el.focus(); });
      return;
    }
    if (action === 'theme') { window.dispatchEvent(new Event('deer-toggle-theme')); return; }
    if (action === 'close-dialog') {
      if (button.dataset.dialog === 'passwordDialog') identityVerification = '';
      closeDialog(button.dataset.dialog); return;
    }
    if (action === 'folder-back') { folderBack(); renderPathNav(); return; }
    if (action === 'folder-forward') { folderForward(); renderPathNav(); return; }
    if (action === 'folder-up') { folderUp(); renderPathNav(); return; }
    if (action === 'refresh') {
      // Refreshing the admin file list also reconciles the local drop directory: newly placed
      // files are adopted under their original names, and records whose file is gone are dropped.
      if (isAdmin && ['all', 'mine'].includes(state.page)) {
        try {
          const summary = await api('/api/admin/reconcile', { method: 'POST', body: {} });
          const parts = [];
          if (summary.registered) parts.push(`新增 ${summary.registered} 条`);
          if (summary.removed) parts.push(`移除 ${summary.removed} 条`);
          const conflicts = Array.isArray(summary.conflicts) ? summary.conflicts.length : 0;
          if (conflicts) parts.push(`拒绝 ${conflicts} 个同名/内容冲突`);
          // Removals are refused when the local directory looks unmounted; say so instead of
          // reporting a silent "0 removed" that hides a broken mount.
          if (summary.unmounted) parts.push('本地目录未挂载，已跳过删除');
          if (parts.length) toast(`已同步本地目录：${parts.join('，')}`, conflicts > 0 || summary.unmounted);
        } catch (error) {
          // A missing/unreadable local directory must not block the refresh itself.
          if (error.status !== 400) toast(`本地目录同步失败：${error.message}`, true);
        }
      }
      await loadPage();
      return;
    }
    if (action === 'upload') { openUploadDialog(); return; }
    if (action === 'logout') { await api('/api/logout', { method: 'POST', body: {} }); state.user = null; state.csrfToken = ''; authScreen(false); return; }
    if (action === 'account') {
      $('#accountMfaAction').textContent = state.user.mfaEnabled ? '重置 2FA' : '创建 2FA';
      openDialog('accountDialog'); return;
    }
    if (action === 'account-passkeys') {
      closeDialog('accountDialog'); await showPasskeys(api, esc); return;
    }
    if (action === 'passkey-create' || action === 'passkey-delete') {
      if (action === 'passkey-create') {
        const input = $('#passkeyName');
        if (!input.reportValidity()) return;
        passkeyName = input.value.trim();
        if (!passkeyName) return;
      }
      passkeyTarget = button.dataset.id || '';
      identityAction = action; identityVerification = '';
      closeDialog('passkeyDialog'); $('#identityForm').reset(); openDialog('identityDialog'); return;
    }
    if (action === 'passkey-login') {
      button.disabled = true;
      let result = await loginPasskey(api);
      if (result.mfaRequired) result = await completeMfa(api, result, message => toast(message, true));
      state.user = result.user; await enter(); return;
    }
    if (action === 'account-password' || action === 'account-mfa') {
      identityAction = action === 'account-password' ? 'password' : 'mfa';
      identityVerification = '';
      closeDialog('accountDialog'); $('#identityForm').reset(); openDialog('identityDialog'); return;
    }
    if (action === 'toggle-sidebar') {
      const workspace = $('.admin-workspace');
      const sidebar = $('.sidebar', workspace);
      const collapsed = workspace.classList.toggle('sidebar-collapsed');
      button.setAttribute('aria-expanded', String(!collapsed));
      button.setAttribute('aria-label', collapsed ? '展开侧边栏' : '收起侧边栏');
      button.title = collapsed ? '展开侧边栏' : '收起侧边栏';
      sidebar.setAttribute('aria-hidden', String(collapsed));
      sidebar.inert = collapsed;
      return;
    }
    if (action === 'new-user' || action === 'edit-user') { adminUI?.showUser(button.dataset.id); return; }
    if (action === 'new-invite' || action === 'edit-invite') { adminUI?.showInvite(button.dataset.id); return; }
    if (action === 'file-info') { await fileInfo(button.dataset.id); return; }
    if (action === 'create-folder') { openFolderDialog(); return; }
    if (action === 'cut') {
      const entries = selectionEntries();
      if (!entries.length) { toast('请先选择要剪切的文件或文件夹', true); return; }
      state.cutItems = entries;
      clearSelection(); renderFiles(); renderFolderTree(); renderPathNav();
      toast(`已剪切 ${entries.length} 项，请选择目标目录后粘贴`); return;
    }
    if (action === 'paste') {
      if (!state.cutItems.length) { toast('暂无可粘贴的内容', true); return; }
      const result = await api('/api/files/paste', {
        method: 'POST', body: {
          fileIds: state.cutItems.filter(item => item.type === 'file').map(item => item.value),
          folderPaths: state.cutItems.filter(item => item.type === 'folder').map(item => item.value),
          destination: currentFolderPath(),
        }
      });
      state.cutItems = []; clearSelection();
      toast(`已粘贴 ${result.movedFiles + result.movedFolders} 项`); await loadPage(); return;
    }
    if (action === 'set-visibility') {
      const visibility = $('#fileVisibility')?.value;
      await api(`/api/files/${button.dataset.id}/visibility`, { method: 'PATCH', body: { visibility } });
      const file = state.files.find(item => item.id === button.dataset.id);
      if (file) file.visibility = visibility;
      toast(visibility === 'public' ? '文件已设为公开' : '文件已设为私有');
      closeDialog('fileDialog'); renderFiles(); return;
    }
    if (action === 'delete-file') {
      pendingDelete = button.dataset.id;
      confirmAction('confirm-delete', `确定删除“${state.files.find(f => f.id === pendingDelete)?.name}”？文件将永久移除，相关下载链接也会失效。`);
      return;
    }
    if (action === 'delete-selected-files') {
      pendingFileIds = selectionEntries().map(item => item.value);
      confirmAction('confirm-delete-selected-files', `确定删除选中的 ${pendingFileIds.length} 个文件？文件将永久移除，相关下载链接也会失效。`);
      return;
    }
    if (action === 'delete-users') {
      pendingUserIds = [...document.querySelectorAll('[data-user-select]:checked')].map(input => input.value);
      if (!pendingUserIds.length) { toast('请先选择要删除的用户', true); return; }
      confirmAction('confirm-delete-users', `确定删除选中的 ${pendingUserIds.length} 个用户？账号及临时链接将永久移除，上传文件会保留并转移给当前管理员。`);
      return;
    }
    if (action === 'delete-invite') {
      // Deletion lives in the row's own menu, so it is always reachable and never depends on a
      // selection made elsewhere on the page.
      pendingInviteIds = [button.dataset.id];
      const code = state.invites.find(invite => invite.id === button.dataset.id)?.code || '';
      confirmAction('confirm-delete-invites', `确定删除邀请码「${code}」？删除后立即失效，已注册的账号不受影响。`);
      return;
    }
    button.disabled = true;
    if (action === 'confirm-delete') {
      await api(`/api/files/${pendingDelete}`, { method: 'DELETE' }); closeDialog('confirmDialog'); if ($('#fileDialog')?.open) closeDialog('fileDialog'); toast('文件已删除'); await loadPage();
    }
    if (action === 'confirm-delete-selected-files') {
      let deleted = 0;
      for (const id of pendingFileIds) {
        try { await api(`/api/files/${id}`, { method: 'DELETE' }); deleted++; }
        catch (error) { closeDialog('confirmDialog'); clearSelection(); await loadPage(); toast(`已删除 ${deleted} 个文件；${error.message}`, true); return; }
      }
      closeDialog('confirmDialog'); pendingFileIds = []; clearSelection(); await loadPage(); toast(`已删除 ${deleted} 个文件`);
    }
    if (action === 'confirm-delete-users') {
      await api('/api/admin/users', { method: 'DELETE', body: { ids: pendingUserIds } });
      closeDialog('confirmDialog'); $('#confirmDialogSubmit').dataset.action = 'confirm-delete'; pendingUserIds = [];
      toast('用户已删除'); await loadPage();
    }
    if (action === 'confirm-delete-invites') {
      await api('/api/admin/invites', { method: 'DELETE', body: { ids: pendingInviteIds } });
      closeDialog('confirmDialog'); $('#confirmDialogSubmit').dataset.action = 'confirm-delete'; pendingInviteIds = [];
      toast('邀请码已删除'); await loadPage();
    }
    if (action === 'confirm-delete-folder') {
      await api(`/api/folders/${encodeURIComponent(pendingFolder)}`, { method: 'DELETE' });
      const parent = pendingFolder.split('/').slice(0, -1).join('/') || ROOT_FOLDER;
      closeDialog('confirmDialog'); pendingFolder = ''; state.folder = isAdmin && !parent ? '__root__' : parent;
      toast('空文件夹已删除'); await loadPage();
    }
    if (action === 'make-link') {
      const result = await api(`/api/files/${button.dataset.id}/link`, { method: 'POST', body: {} });
      result.url = new URL(result.url, new URL(publicUrl, location.origin)).href;
      $('#linkResult').innerHTML = `<label class="field"><span>有效至 ${date(result.expiresAt)}</span><input id="downloadLink" value="${esc(new URL(result.url, location.origin).href)}" readonly></label><button class="button button-quiet button-sm" data-action="copy-link">${icon('copy')}复制链接</button>`;
      button.innerHTML = `${icon('link')}重新生成`;
    }
    if (action === 'copy-link') {
      try { await navigator.clipboard.writeText($('#downloadLink').value); toast('下载链接已复制'); }
      catch { $('#downloadLink').focus(); $('#downloadLink').select(); toast('请按 Ctrl+C 复制选中的链接'); }
    }
    if (action === 'revoke-link') {
      await api(`/api/files/${button.dataset.id}/links`, { method: 'DELETE' }); $('#linkResult').innerHTML = ''; toast('下载链接已撤销');
    }
  } catch (error) { toast(error.message, true); }
  finally { button.disabled = false; }
});

window.addEventListener('hashchange', () => {
  if (!state.user) return;
  const next = location.hash.slice(1); if (!allowedPages.includes(next)) return;
  state.page = next; state.q = ''; state.folder = ''; loadPage();
});

$('#passwordForm').addEventListener('submit', async event => {
  event.preventDefault(); const form = event.target, button = $('button[type=submit]', form); const fields = Object.fromEntries(new FormData(form));
  if (fields.newPassword !== fields.confirmPassword) { toast('两次输入的新密码不一致', true); return; }
  const verification = identityVerification; identityVerification = '';
  button.disabled = true;
  try { await api('/api/password', { method: 'POST', body: { verification, newPassword: fields.newPassword } }); closeDialog('passwordDialog'); form.reset(); toast('密码已更新，其他会话和下载链接已失效'); }
  catch (error) { toast(error.message, true); }
  finally { button.disabled = false; }
});

$('#identityForm').addEventListener('submit', async event => {
  event.preventDefault(); const form = event.target, button = $('button[type=submit]', form); button.disabled = true;
  try {
    const { verification } = await api('/api/identity/verify', { method: 'POST', body: { currentPassword: form.elements.currentPassword.value, action: identityAction } });
    form.reset(); closeDialog('identityDialog'); identityVerification = verification;
    if (identityAction === 'password') { $('#passwordForm').reset(); openDialog('passwordDialog'); return; }
    if (identityAction === 'passkey-create' || identityAction === 'passkey-delete') {
      identityVerification = '';
      if (identityAction === 'passkey-create') await registerPasskey(api, verification, passkeyName);
      else await api('/api/passkeys', { method: 'DELETE', body: { verification, id: passkeyTarget } });
      await showPasskeys(api, esc); return;
    }
    const challenge = await api('/api/mfa/reset', { method: 'POST', body: { verification } });
    identityVerification = '';
    await resetMfa(api, challenge, message => toast(message, true));
    state.user.mfaEnabled = true; toast('双重验证已绑定，其他会话和临时链接已失效');
  } catch (error) {
    if (error.message !== '已取消验证') toast(error.message, true);
  } finally { button.disabled = false; }
});

$('#passwordDialog').addEventListener('close', () => { identityVerification = ''; });

$('#uploadFiles').addEventListener('change', () => {
  if (!state.uploading) setUploadSubmitMode(false);
  renderSelectedUploads([...$('#uploadFiles').files]);
});
const dropZone = $('.drop-zone');
for (const type of ['dragenter', 'dragover']) dropZone.addEventListener(type, event => { event.preventDefault(); dropZone.classList.add('dragging'); });
for (const type of ['dragleave', 'drop']) dropZone.addEventListener(type, event => { event.preventDefault(); dropZone.classList.remove('dragging'); });
dropZone.addEventListener('drop', event => { if (state.uploading) return; setUploadInputFiles([...event.dataTransfer.files]); });
$('#uploadDialog').addEventListener('cancel', () => { state.cancelled = true; state.xhr?.abort(); });
$('#uploadForm [data-upload-submit]').addEventListener('click', event => {
  if (!state.uploadComplete) return;
  event.preventDefault();
  closeDialog('uploadDialog');
  setUploadSubmitMode(false);
});
$('#uploadForm').addEventListener('submit', async event => {
  event.preventDefault(); if (state.uploading) return;
  const form = event.target, files = [...$('#uploadFiles').files]; if (!files.length) return;
  if (files.some(f => f.size > state.me.limits.maxFileBytes)) { toast(`单文件不能超过 ${formatSize(state.me.limits.maxFileBytes)}`, true); return; }
  const folder = uploadFolderPath(), visibility = form.elements.visibility.value;
  state.uploading = true; state.cancelled = false;
  setUploadSubmitMode(false);
  for (const el of form.querySelectorAll('input,select,button[type=submit]')) el.disabled = true;
  $('#uploadQueue').hidden = false;
  $('#uploadQueue').innerHTML = `<div class="upload-queue-head"><span>上传进度</span><span>0 / ${files.length}</span></div>${files.map((file, i) => `<div class="queue-item" id="queue-${i}"><div><strong title="${esc(file.name)}">${esc(file.name)}</strong><span class="queue-status">等待上传</span></div><progress max="100" value="0"></progress></div>`).join('')}`;
  const queueCounter = $('#uploadQueue .upload-queue-head span:last-child');
  let completed = 0;
  try {
    for (let i = 0; i < files.length; i++) {
      if (state.cancelled) break;
      const row = $(`#queue-${i}`), progress = $('progress', row), status = $('.queue-status', row);
      status.textContent = '正在校验文件…';
      try {
        const checked = await prepareUpload(files[i], { name: files[i].name, folder, visibility }, {
          request: api, isCancelled: () => state.cancelled,
          onProgress: percent => { progress.value = percent; status.textContent = `正在校验文件… ${Math.round(percent)}%`; },
        });
        if (state.cancelled) break;
        let uploaded = checked.file;
        if (!uploaded) {
          progress.value = 0; status.textContent = '正在上传…';
          const result = await new Promise((resolve, reject) => {
            const xhr = new XMLHttpRequest(); state.xhr = xhr;
            xhr.open('POST', `/api/files?${new URLSearchParams({ name: files[i].name, folder, visibility })}`);
            xhr.setRequestHeader('X-File-Size', String(files[i].size)); xhr.setRequestHeader('X-CSRF-Token', state.csrfToken); xhr.setRequestHeader('X-Deer-Surface', isAdmin ? 'admin' : 'client');
            xhr.upload.onprogress = e => { if (e.lengthComputable) { progress.value = e.loaded / e.total * 100; status.textContent = e.loaded === e.total ? '正在保存…' : `${Math.round(progress.value)}%`; } };
            xhr.onload = () => { let result; try { result = JSON.parse(xhr.responseText); } catch { reject(new Error('服务器响应异常')); return; } if (xhr.status === 201) resolve(result); else reject(new Error(result.error?.message || '上传失败')); };
            xhr.onerror = () => reject(new Error('网络中断，请重试'));
            xhr.onabort = () => reject(new Error('已取消'));
            const payload = new FormData(); payload.append('file', files[i], files[i].name); xhr.send(payload);
          });
          uploaded = result.file;
        }
        const title = $('strong', row);
        title.textContent = uploaded.name; title.title = uploaded.name;
        progress.value = 100; status.textContent = '上传完成'; row.classList.add('queue-done'); completed++;
        if (queueCounter) queueCounter.textContent = `${completed} / ${files.length}`;
      } catch (error) { status.textContent = error.message; row.classList.add('queue-error'); if (state.cancelled) break; }
    }
    if (completed) toast(`${completed} 个文件已上传`);
    await loadPage();
  } finally {
    state.xhr = null; state.uploading = false;
    for (const el of form.querySelectorAll('input,select,button[type=submit]')) el.disabled = false;
    const finishedAll = completed === files.length && !state.cancelled;
    if (finishedAll) {
      form.reset();
      $('#uploadSelection').hidden = true;
    }
    setUploadSubmitMode(finishedAll);
  }
});

async function boot() {
  try {
    const status = await api('/api/status');
    publicUrl = status.publicUrl || '/';
    adminUrl = status.adminUrl || '';
    accountUrl = status.accountUrl || '';
    if (status.setupRequired) { authScreen(true); return; }
    try { await enter(); } catch (error) { authScreen(false); if (error.status === 403) toast('此入口仅供管理员登录，请使用管理员账号。', true); }
  } catch (error) {
    document.body.classList.add('auth-active');
    app.innerHTML = '<div class="boot-screen"><h1>连接未完成</h1><p id="bootError"></p><button class="button button-primary" id="retryBoot">重新连接</button></div>';
    toast(error.message, true); $('#retryBoot').addEventListener('click', boot);
  }
}
export function startApp(config) { adminUI = config; boot(); }
export { $, state, api, icon, esc, formatSize, speed, date, roles, openDialog, closeDialog, toast, loadPage, updateStorage, siteLinks };
