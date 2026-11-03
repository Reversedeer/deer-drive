import { $, state, api, icon, esc, formatSize, speed, date, roles, openDialog, closeDialog, toast, loadPage, updateStorage, siteLinks, startApp } from './app.js';

function inviteLink(code) {
  const { accountUrl } = siteLinks();
  if (!accountUrl) return '';
  const url = new URL(accountUrl);
  url.hash = new URLSearchParams({ code }).toString();
  return url.href;
}

const OPERATION_LABELS = { login: '登录', login_trusted: '可信登录', login_mfa: '双重验证登录', setup: '初始化站点', logout_all: '退出所有设备', upload: '上传', upload_cancelled: '上传中断', download: '下载', download_range: '分段下载', download_interrupted: '下载中断', delete: '删除文件', visibility_update: '修改文件权限', user_create: '创建用户', user_update: '更新用户', user_delete: '删除用户', register: '注册账号', invite_create: '生成邀请码', invite_update: '更新邀请码', invite_delete: '删除邀请码', password_change: '修改密码', link_create: '生成下载链接', link_revoke: '撤销下载链接' };
const STATUS_LABELS = { 200: 'ok', 201: 'created', 204: 'no-content', 206: 'partial', 304: 'not-modified', 400: 'bad-request', 401: 'unauthorized', 403: 'forbidden', 404: 'not-found', 405: 'method', 409: 'conflict', 413: 'too-large', 415: 'media-type', 416: 'range', 429: 'rate-limited', 499: 'client-closed', 500: 'server-error', 507: 'no-space' };
Object.assign(OPERATION_LABELS, {
  login_password: '账密登录', login_passkey: '通行密钥登录',
  login_password_totp: '账密 + 2FA 登录', login_password_passkey: '账密 + 通行密钥登录',
  mfa_enroll: '创建 2FA', mfa_delete: '删除 2FA', mfa_reset: '重置 2FA', mfa_offline_reset: '删除 2FA（离线重置）',
  passkey_create: '创建通行密钥', passkey_delete: '删除通行密钥',
});
const logDate = value => new Date(value).toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3, hour12: false });
const dayDate = value => new Date(value).toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
const logViews = { logs: { page: 0, username: '', snapshot: null }, requests: { page: 0, username: '', snapshot: null } };
// Invitation state comes from the server so this file never re-derives it: used-up must outrank
// expired, and only the server knows which one happened first.
const INVITE_STATES = { active: '可用', used: '已用完', expired: '已过期' };
/** Every open ⋯ panel on the invitations page. Closing all of them is the only state to keep. */
function closeInviteMenus() {
  for (const panel of document.querySelectorAll('[data-menu-panel]')) panel.hidden = true;
  for (const button of document.querySelectorAll('[data-action="invite-menu"]')) button.setAttribute('aria-expanded', 'false');
}
const HOUR = 3600 * 1000;

function logQuery(kind) {
  const view = logViews[kind];
  const query = new URLSearchParams({ page: String(view.page), username: view.username });
  if (view.snapshot !== null) query.set('snapshot', String(view.snapshot));
  return query;
}

function logActions(kind, users, hasAnonymous) {
  const view = logViews[kind];
  const options = [
    '<option value="">全部用户</option>',
    ...(hasAnonymous ? ['<option value="~anonymous~">未登录</option>'] : []),
    ...users.map(username => `<option value="${esc(username)}">${esc(username)}</option>`),
  ].join('');
  $('#pageActions').innerHTML = `<div class="log-controls"><label><span class="sr-only">筛选用户</span><select class="log-user-filter" data-log-user="${kind}" aria-label="筛选用户">${options}</select></label><button class="button button-quiet" data-action="refresh">${icon('refresh')}刷新</button></div>`;
  $('[data-log-user]').value = view.username;
}

function logPagination(kind, { total, page, pageSize, totalPages }) {
  const pages = Math.max(1, totalPages);
  return `<div class="table-bottom log-pagination"><span>共 ${total} 条，每页 ${pageSize} 条 · 第 ${page + 1} / ${pages} 页</span><div><button class="button button-quiet button-sm" data-log-page="${kind}" data-page-index="${page - 1}" ${page <= 0 ? 'disabled' : ''}>上一页</button><button class="button button-quiet button-sm" data-log-page="${kind}" data-page-index="${page + 1}" ${page + 1 >= totalPages ? 'disabled' : ''}>下一页</button></div></div>`;
}

// Disk figures use a fixed GiB/TiB scale so several mounts stay comparable, unlike formatSize
// which picks a unit per value.
function formatDisk(bytes) {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const TiB = 1024 ** 4, GiB = 1024 ** 3, MiB = 1024 ** 2;
  if (bytes >= TiB) return `${(bytes / TiB).toLocaleString('zh-CN', { maximumFractionDigits: 2 })} TiB`;
  if (bytes >= GiB) return `${(bytes / GiB).toLocaleString('zh-CN', { maximumFractionDigits: 1 })} GiB`;
  return `${(bytes / MiB).toLocaleString('zh-CN', { maximumFractionDigits: 1 })} MiB`;
}

/** The store a mount serves, with the label and the site's own usage in it; null when it serves none. */
function storeOf(mount, stats) {
  const stores = stats && stats.stores ? stats.stores : null;
  if (!stores) return null;
  if (mount.holdsFiles) return stores.oss;
  if (mount.holdsLocal) return stores.local;
  return null;
}

/**
 * Upper bound for the object store, as declared by the operator (OSS_CAPACITY_BYTES).
 * ossfs reports a fabricated capacity (2^54 bytes), so a percentage against the filesystem's own
 * numbers would be meaningless; against a declared bound it is exactly what an operator wants.
 */
function declaredCapacityOf(mount, stats) {
  if (!mount.holdsFiles) return 0;
  const cap = Number(stats && stats.ossCapacityBytes);
  return Number.isFinite(cap) && cap > 0 ? cap : 0;
}

function progressMarkup(mount, { used, total, label }) {
  const percent = Math.min(100, Math.max(0, used / total * 100));
  const full = percent >= 90 ? ' mount-full' : '';
  const aria = mount.holdsFiles ? '上传文件使用率' : mount.holdsLocal ? '本地文件使用率' : '存储使用率';
  return `<progress class="mount-bar${full}" max="100" value="${percent.toFixed(1)}" aria-label="${aria}"></progress><div class="mount-legend"><span>${label} ${formatSize(used)} / 共 ${formatDisk(total)}</span><span>${percent.toFixed(1)}%</span></div>`;
}

function mountCardMarkup(mount, stats) {
  const roles = [];
  if (mount.holdsFiles) roles.push('上传文件');
  if (mount.holdsLocal) roles.push('本地文件');
  if (mount.holdsData) roles.push('站点数据');
  const roleTags = roles.length
    ? `<span class="mount-roles">${roles.map(role => `<span class="pill">${role}</span>`).join('')}</span>`
    : '';
  const detail = `<span class="mount-source mono break-word">${esc(mount.source)} · ${esc(mount.type)}</span>`;
  const store = storeOf(mount, stats);
  const head = right => `<div class="mount-head">${roleTags}${right}</div>`;
  // Two cases where a percentage would be meaningless: the filesystem cannot be measured at all,
  // or it reports a fabricated capacity (object stores answer with an astronomically large total).
  const measurable = typeof mount.total === 'number' && mount.total > 0 && mount.reliable !== false;
  if (measurable) {
    const used = typeof mount.used === 'number' ? mount.used : Math.max(0, mount.total - mount.free);
    return `<article class="mount-card">${head(`<span class="mount-free">${formatDisk(mount.free)} 可用</span>`)}${progressMarkup(mount, { used, total: mount.total, label: '已用' })}${detail}</article>`;
  }
  const cap = declaredCapacityOf(mount, stats);
  if (cap && store) {
    // The operator declared an upper bound, so show this site's own usage against it. The
    // filesystem's fabricated capacity stays ignored.
    return `<article class="mount-card">${head(`<span class="mount-free">${formatDisk(Math.max(0, cap - store.bytes))} 剩余</span>`)}${progressMarkup(mount, { used: store.bytes, total: cap, label: '本站已用' })}${detail}</article>`;
  }
  const known = typeof mount.total === 'number' && mount.total > 0;
  return `<article class="mount-card">${head(`<span class="mount-note">${known ? '对象存储，容量由服务商管理' : '容量不可读'}</span>`)}${detail}</article>`;
}

function mountListMarkup(stats) {
  const all = Array.isArray(stats.mounts) ? stats.mounts : [];
  // Only mounts that actually store something the site serves. A volume that merely holds SQLite
  // and this application's own logs is not a storage location an operator manages, and showing it
  // next to the OSS and local stores invited the wrong conclusion — unless it IS where the local
  // store lives (LOCAL_FILES_DIR=/app/data/local-files), in which case it carries the 本地文件 role
  // and stays. If nothing carries a role, fall back to the full list rather than an empty panel.
  const relevant = all.filter(mount => mount.holdsFiles || mount.holdsLocal);
  const mounts = relevant.length ? relevant : all;
  // Uploads first, then the local store, then the rest by size.
  const ordered = [...mounts].sort((a, b) =>
    (b.holdsFiles - a.holdsFiles) || (b.holdsLocal - a.holdsLocal) || (b.holdsData - a.holdsData) || ((b.total || 0) - (a.total || 0)));
  const list = ordered.length
    ? ordered.map(mount => mountCardMarkup(mount, stats)).join('')
    : '<p class="muted">未能读取挂载信息。</p>';
  return list;
}

async function render(page) {
  if (page === 'logs') {
    const result = await api(`/api/admin/logs?${logQuery(page)}`);
    const { logs, total } = result;
    logViews.logs.page = result.page;
    logViews.logs.snapshot = result.snapshot;
    logActions(page, result.users, result.hasAnonymous);
    const rows = logs.map(log => `<tr><td class="mono nowrap">${logDate(log.createdAt)}</td><td>${esc(log.username)}</td><td><span class="pill">${OPERATION_LABELS[log.action] || esc(log.action)}</span></td><td class="log-target" title="${esc(log.target)}">${esc(log.target) || '-'}</td><td class="mono">${log.bytes ? formatSize(log.bytes) : '-'}</td><td class="mono">${esc(log.ip) || '-'}</td></tr>`).join('');
    const body = logs.length
      ? `<div class="table-scroll"><table><thead><tr><th>时间</th><th>用户</th><th>操作</th><th>对象</th><th>传输量</th><th>来源 IP</th></tr></thead><tbody>${rows}</tbody></table></div>`
      : '<div class="empty-state"><h2>暂无操作记录</h2><p>登录、上传、下载、删除、改密等关键操作会显示在这里。</p></div>';
    return `<section class="table-card"><div class="table-top"><h2>关键操作 <span class="count">${total}</span></h2></div>${body}${logPagination(page, result)}</section>`;
  }
  if (page === 'requests') {
    const result = await api(`/api/admin/requests?${logQuery(page)}`);
    const { requests, total } = result;
    logViews.requests.page = result.page;
    logViews.requests.snapshot = result.snapshot;
    logActions(page, result.users, result.hasAnonymous);
    const rows = requests.map(row => `<tr><td class="mono nowrap">${logDate(row.createdAt)}</td><td class="mono">${esc(row.method)}</td><td class="log-target" title="${esc(row.path)}">${esc(row.path)}</td><td><span class="pill ${row.status >= 400 ? 'pill-error' : ''}">${row.status} ${STATUS_LABELS[row.status] || ''}</span></td><td>${esc(row.username) || '<span class="muted">未登录</span>'}</td><td class="mono">${esc(row.ip) || '-'}</td><td class="mono">${esc(row.peerIp) || '-'}</td><td class="mono nowrap">${row.durationMs} ms</td></tr>`).join('');
    const body = requests.length
      ? `<div class="table-scroll"><table><thead><tr><th>时间（毫秒）</th><th>方法</th><th>路径</th><th>状态</th><th>用户</th><th>客户端 IP</th><th>代理 / 对端 IP</th><th>耗时</th></tr></thead><tbody>${rows}</tbody></table></div>`
      : '<div class="empty-state"><h2>暂无请求日志</h2><p>所有 HTTP 请求都会记录在这里。</p></div>';
    return `<section class="table-card"><div class="table-top"><h2>请求日志 <span class="count">${total}</span></h2></div>${body}${logPagination(page, result)}</section>`;
  }
  if (page === 'invites') {
    const { invites } = await api('/api/admin/invites');
    state.invites = invites;
    // One card per invitation, and no card around the whole page: the code is plain one-line text
    // (no box of its own), usage is the bare 已使用 / 总数 count, and every row action — including
    // delete — lives behind the ⋯ menu rather than depending on a selection made elsewhere.
    const cards = invites.map(invite => `<article class="invite-card">
      <div class="invite-code-block"><code class="invite-code">${esc(invite.code)}</code><button class="icon-button" type="button" data-action="copy-invite-code" data-code="${esc(invite.code)}" aria-label="复制邀请码" title="复制邀请码">${icon('copy')}</button></div>
      <div class="invite-facts"><span class="mono">${invite.usedCount} / ${invite.maxUses}</span><span class="pill ${invite.state === 'active' ? 'pill-enabled' : ''}">${INVITE_STATES[invite.state] || esc(invite.state)}</span><span class="mono nowrap">${dayDate(invite.expires)}</span>${invite.note ? `<span class="invite-note">${esc(invite.note)}</span>` : ''}</div>
      <button class="icon-button" type="button" data-action="invite-menu" data-menu="${invite.id}" aria-expanded="false" aria-label="更多操作" title="更多操作">${icon('more')}</button>
      <div class="invite-menu" data-menu-panel="${invite.id}" hidden>${inviteLink(invite.code) ? `<button type="button" data-action="copy-invite-link" data-code="${esc(invite.code)}">复制注册链接</button>` : ''}<button type="button" data-action="edit-invite" data-id="${invite.id}">${invite.exhaustedAt ? '查看' : '编辑'}</button><button type="button" class="invite-menu-danger" data-action="delete-invite" data-id="${invite.id}">删除</button></div>
    </article>`).join('');
    return `<div class="invite-scroll">${invites.length ? `<div class="invite-list">${cards}</div>` : '<div class="empty-state"><h2>还没有邀请码</h2></div>'}</div>`;
  }
  const [users, stats] = await Promise.all([api('/api/admin/users'), api('/api/admin/stats')]);
  state.users = users.users;
  const metrics = `<div class="metrics"><div><span>文件总量</span><strong>${stats.files}<small>份</small></strong></div><div><span>存储用量</span><strong>${formatSize(stats.bytes)}</strong></div><div><span>用户账号</span><strong>${stats.users}<small>个</small></strong></div><div><span>当前传输</span><strong>${stats.activeDownloads + stats.activeUploads}<small>个</small></strong></div></div>`;
  if (page === 'overview') {
    const enabled = users.users.filter(u => u.enabled).length;
    // Transfers get their own panel: they are live activity, not storage, and mixing them into
    // 磁盘与分区 made that card carry two unrelated jobs (and stretched the account card beside it).
    const mounts = `<section class="overview-panel"><div class="panel-heading">${icon('folder')}<h2>磁盘与分区</h2></div><div class="mount-list">${mountListMarkup(stats)}</div><button class="text-link" data-page="all">查看站内文件 ${icon('arrow-right')}</button></section>`;
    const accounts = `<section class="overview-panel"><div class="panel-heading">${icon('users')}<h2>账号与权限</h2></div><div class="account-figure"><strong>${enabled}</strong><span>个启用账号</span></div><dl class="status-list">${Object.entries(roles).map(([key, label]) => `<div><dt>${label}</dt><dd>${users.users.filter(u => u.role === key).length}</dd></div>`).join('')}<div><dt>已停用</dt><dd>${stats.users - enabled}</dd></div></dl><button class="text-link" data-page="users">管理用户 ${icon('arrow-right')}</button></section>`;
    const transfers = `<section class="overview-panel"><div class="panel-heading">${icon('activity')}<h2>进行中的传输</h2></div><dl class="status-list"><div><dt>进行中的下载</dt><dd>${stats.activeDownloads}</dd></div><div><dt>进行中的上传</dt><dd>${stats.activeUploads}</dd></div></dl></section>`;
    // The panel area gets its own scroll region: 运行概览 is not a table page, so #pageContent had
    // nothing that owned the scroll, and a page taller than the viewport was squeezed and clipped
    // instead of scrolling. The metrics row stays put, like the toolbar above a table.
    return `${metrics}<div class="overview-scroll"><div class="overview-layout">${mounts}<div class="overview-column">${accounts}${transfers}</div></div></div>`;
  }
  return `${metrics}<section class="table-card"><div class="table-top"><div><h2>全部用户 <span class="count">${users.users.length}</span></h2><span class="muted">配额与速率按账号生效</span></div><button class="button button-danger button-sm" data-action="delete-users" hidden>删除</button></div><div class="table-scroll"><table class="users-table"><thead><tr><th><span class="sr-only">选择</span></th><th>用户</th><th>角色</th><th>状态</th><th>下载 / 上传</th><th>已用 / 配额</th><th>并发</th><th>操作</th></tr></thead><tbody>${users.users.map(user => `<tr><td><input class="user-select" type="checkbox" value="${esc(user.id)}" data-user-select aria-label="选择 ${esc(user.username)}"></td><td><div class="user-cell"><span class="avatar">${esc(user.username[0].toUpperCase())}</span><strong>${esc(user.username)}</strong></div></td><td>${roles[user.role]}</td><td><span class="pill ${user.enabled ? 'pill-enabled' : ''}">${user.enabled ? '启用' : '停用'}</span></td><td>${speed(user.downloadRate)}<small class="subtext">${speed(user.uploadRate)}</small></td><td>${formatSize(user.usedBytes)}<small class="subtext">${user.quotaBytes ? formatSize(user.quotaBytes) : '不限配额'}</small></td><td class="mono">${user.maxConnections}</td><td><button class="button button-quiet button-sm" data-action="edit-user" data-id="${user.id}">编辑</button></td></tr>`).join('')}</tbody></table></div></section>`;
}

document.addEventListener('change', event => {
  if (event.target.matches('[data-user-select]')) {
    $('[data-action="delete-users"]').hidden = !document.querySelector('[data-user-select]:checked');
    return;
  }
  const select = event.target.closest('[data-log-user]');
  if (!select) return;
  const view = logViews[select.dataset.logUser];
  if (!view) return;
  view.username = select.value;
  view.page = 0;
  view.snapshot = null;
  loadPage();
});

document.addEventListener('click', event => {
  const copyLink = event.target.closest('[data-action="copy-invite-link"]');
  if (copyLink) {
    const value = inviteLink(copyLink.dataset.code || $('#inviteCodeValue')?.textContent || '');
    if (!value) { toast('注册暂未开放', true); return; }
    navigator.clipboard.writeText(value)
      .then(() => toast('注册链接已复制'))
      .catch(() => toast('复制失败，请手动复制注册链接', true));
    closeInviteMenus();
    return;
  }
  const copyCode = event.target.closest('[data-action="copy-invite-code"]');
  if (copyCode) {
    // The list button carries the code in its own dataset; the dialog button reads the element it
    // sits next to. Either way an empty value is reported instead of silently copying nothing.
    const value = copyCode.dataset.code || $('#inviteCodeValue')?.textContent || '';
    if (!value) { toast('没有可复制的邀请码', true); return; }
    navigator.clipboard.writeText(value)
      .then(() => toast('邀请码已复制'))
      .catch(() => toast('复制失败，请手动选中邀请码', true));
    return;
  }
  // The ⋯ menu is an in-card row rather than a floating popup: an absolutely positioned dropdown
  // inside the list's own scroll container would be clipped at the container edge for the lower
  // rows, which is the same class of bug as the overview page's missing scroll region.
  const menuToggle = event.target.closest('[data-action="invite-menu"]');
  if (menuToggle) {
    const panel = menuToggle.parentElement?.querySelector('[data-menu-panel]');
    const wasOpen = panel ? !panel.hidden : false;
    closeInviteMenus();
    if (panel && !wasOpen) { panel.hidden = false; menuToggle.setAttribute('aria-expanded', 'true'); }
    return;
  }
  // A click on an action inside a panel is handled by app.js; drop the panel and let it run.
  if (event.target.closest('[data-menu-panel]')) { closeInviteMenus(); return; }
  closeInviteMenus();

  const refresh = event.target.closest('[data-action="refresh"]');
  if (refresh && logViews[state.page]) {
    logViews[state.page].page = 0;
    logViews[state.page].snapshot = null;
    return;
  }
  const button = event.target.closest('[data-log-page]');
  if (!button || button.disabled) return;
  const view = logViews[button.dataset.logPage];
  const next = Number(button.dataset.pageIndex);
  if (!view || !Number.isSafeInteger(next) || next < 0) return;
  view.page = next;
  loadPage();
}, true);

function showUser(id) {
  const user = state.users.find(u => u.id === id);
  $('#userDialogTitle').textContent = user ? '编辑用户' : '添加用户';
  $('#userForm').dataset.id = id || '';
  $('#userForm').innerHTML = `<div class="form-grid form-grid-two"><label class="field"><span>用户名</span><input name="username" value="${esc(user?.username || '')}" pattern="[A-Za-z0-9_.\\-]{3,32}" minlength="3" maxlength="32" required ${user ? 'disabled' : ''} autocomplete="off"></label><label class="field"><span>${user ? '重置密码（留空不修改）' : '初始密码'}</span><input name="password" type="password" minlength="8" maxlength="128" pattern="(?=.*[A-Za-z])(?=.*[0-9])(?=.*[^A-Za-z0-9]).{8,128}" ${user ? '' : 'required'} autocomplete="new-password"></label>
    <label class="field"><span>角色</span><select name="role">${Object.entries(roles).map(([key, label]) => `<option value="${key}" ${(user?.role || 'user') === key ? 'selected' : ''}>${label}</option>`).join('')}</select></label><label class="field"><span>账号状态</span><select name="enabled"><option value="true" ${user?.enabled !== false ? 'selected' : ''}>启用</option><option value="false" ${user?.enabled === false ? 'selected' : ''}>停用</option></select></label>
    <label class="field"><span>下载上限（MiB/s）</span><input name="downloadRate" type="number" min="0" max="1024" step="any" value="${(user?.downloadRate ?? 5 * 1024 ** 2) / 1024 ** 2}" required><small>同一账号所有连接合计；0 表示不限速。</small></label>
    <label class="field"><span>上传上限（MiB/s）</span><input name="uploadRate" type="number" min="0" max="1024" step="any" value="${(user?.uploadRate || 0) / 1024 ** 2}" required><small>所有上传共享此上限；0 表示不限速。</small></label>
    <label class="field"><span>存储配额（GiB）</span><input name="quotaBytes" type="number" min="0" max="1024" step="any" value="${(user?.quotaBytes ?? 10 * 1024 ** 3) / 1024 ** 3}" required><small>0 表示不限配额，仍受磁盘空间限制。</small></label><label class="field"><span>最大同时传输数</span><input name="maxConnections" type="number" min="1" max="32" value="${user?.maxConnections ?? 8}" required><small>上传、下载和分段连接合并计数。</small></label></div>
    <p class="form-error" role="alert"></p><div class="modal-actions"><button class="button button-quiet" type="button" data-action="close-dialog" data-dialog="userDialog">取消</button><button class="button button-primary" type="submit">${user ? '保存修改' : '创建用户'}</button></div>`;
  openDialog('userDialog');
}


$('#userForm').addEventListener('submit', async event => {
  event.preventDefault(); const form = event.target, button = $('button[type=submit]', form); button.disabled = true;
  $('.form-error', form).textContent = '';
  try {
    const fields = Object.fromEntries(new FormData(form));
    const body = { ...fields, enabled: fields.enabled === 'true', downloadRate: Math.round(Number(fields.downloadRate) * 1024 ** 2), uploadRate: Math.round(Number(fields.uploadRate) * 1024 ** 2), quotaBytes: Math.round(Number(fields.quotaBytes) * 1024 ** 3), maxConnections: Number(fields.maxConnections) };
    if (!body.password) delete body.password;
    const saved = await api(`/api/admin/users${form.dataset.id ? '/' + form.dataset.id : ''}`, { method: form.dataset.id ? 'PATCH' : 'POST', body });
    if (saved.user.id === state.user.id) { state.user = saved.user; updateStorage(); }
    closeDialog('userDialog'); toast('用户已保存'); await loadPage();
  } catch (error) { $('.form-error', form).textContent = error.message; }
  finally { button.disabled = false; }
});

function showInvite(id) {
  const invite = (state.invites || []).find(item => item.id === id);
  // Exhaustion is terminal, so a used-up code offers no editable quantity — only its note, its
  // expiry, or deleting it.
  const exhausted = Boolean(invite?.exhaustedAt);
  $('#inviteDialogTitle').textContent = invite ? (exhausted ? '查看邀请码' : '编辑邀请码') : '生成邀请码';
  $('#inviteForm').dataset.id = id || '';
  const hoursLeft = invite ? Math.max(1, Math.round((Number(invite.expires) - Date.now()) / HOUR)) : 24 * 7;
  const grant = invite ? '' : `<div class="form-grid form-grid-two">
    <label class="field"><span>下载上限（MiB/s）</span><input name="downloadRate" type="number" min="0" max="1024" step="any" value="5" required></label>
    <label class="field"><span>上传上限（MiB/s）</span><input name="uploadRate" type="number" min="0" max="1024" step="any" value="0" required></label>
    <label class="field"><span>存储配额（GiB）</span><input name="quotaBytes" type="number" min="0" max="1024" step="any" value="0" required></label>
    <label class="field"><span>最大同时传输数</span><input name="maxConnections" type="number" min="1" max="32" value="8" required></label>
  </div>`;
  $('#inviteForm').innerHTML = `<div class="form-grid form-grid-two">
    <label class="field"><span>备注</span><input name="note" maxlength="60" value="${esc(invite?.note || '')}" autocomplete="off"></label>
    <label class="field"><span>可用数量</span><input name="maxUses" type="number" min="${invite ? invite.usedCount + 1 : 1}" max="10000" value="${invite?.maxUses ?? 1}" required ${exhausted ? 'disabled' : ''}></label>
    <label class="field"><span>有效期（小时）</span><input name="expiresInHours" type="number" min="1" max="8760" value="${hoursLeft}" required></label>
  </div>${grant}
  <p class="form-error" role="alert"></p><div class="modal-actions"><button class="button button-quiet" type="button" data-action="close-dialog" data-dialog="inviteDialog">取消</button><button class="button button-primary" type="submit">${invite ? '保存修改' : '生成邀请码'}</button></div>`;
  openDialog('inviteDialog');
}

$('#inviteForm').addEventListener('submit', async event => {
  event.preventDefault(); const form = event.target, button = $('button[type=submit]', form); button.disabled = true;
  $('.form-error', form).textContent = '';
  try {
    const fields = Object.fromEntries(new FormData(form));
    const body = { note: fields.note, expiresInHours: Number(fields.expiresInHours) };
    // A disabled quantity input is absent from FormData, which is exactly right for a used-up code.
    if (fields.maxUses !== undefined) body.maxUses = Number(fields.maxUses);
    if (!form.dataset.id) Object.assign(body, {
      downloadRate: Math.round(Number(fields.downloadRate) * 1024 ** 2),
      uploadRate: Math.round(Number(fields.uploadRate) * 1024 ** 2),
      quotaBytes: Math.round(Number(fields.quotaBytes) * 1024 ** 3),
      maxConnections: Number(fields.maxConnections),
    });
    const saved = await api(`/api/admin/invites${form.dataset.id ? '/' + form.dataset.id : ''}`, { method: form.dataset.id ? 'PATCH' : 'POST', body });
    closeDialog('inviteDialog');
    await loadPage();
    if (saved.code) {
      // Show the freshly generated code as well as listing it: the dialog is the convenient way to
      // copy it right after generating, and the list stays the permanent record.
      $('#inviteCodeValue').textContent = saved.code;
      const link = inviteLink(saved.code);
      $('#inviteLinkValue').value = link;
      $('#inviteLinkField').hidden = !link;
      $('#inviteCodeDialog [data-action="copy-invite-link"]').hidden = !link;
      openDialog('inviteCodeDialog');
    }
    toast(form.dataset.id ? '邀请码已更新' : '邀请码已生成');
  } catch (error) { $('.form-error', form).textContent = error.message; }
  finally { button.disabled = false; }
});

startApp({ render, showUser, showInvite });
