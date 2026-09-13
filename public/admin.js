import { $, state, api, icon, esc, formatSize, speed, roles, openDialog, closeDialog, toast, loadPage, updateStorage, startApp } from './app.js';

const OPERATION_LABELS = { login: '登录', login_trusted: '可信登录', login_mfa: '双重验证登录', setup: '初始化站点', logout_all: '退出所有设备', upload: '上传', upload_cancelled: '上传中断', download: '下载', download_range: '分段下载', download_interrupted: '下载中断', delete: '删除文件', visibility_update: '修改文件权限', user_create: '创建用户', user_update: '更新用户', user_delete: '删除用户', password_change: '修改密码', link_create: '生成下载链接', link_revoke: '撤销下载链接' };
const STATUS_LABELS = { 200: 'ok', 201: 'created', 204: 'no-content', 206: 'partial', 304: 'not-modified', 400: 'bad-request', 401: 'unauthorized', 403: 'forbidden', 404: 'not-found', 405: 'method', 409: 'conflict', 413: 'too-large', 415: 'media-type', 416: 'range', 429: 'rate-limited', 499: 'client-closed', 500: 'server-error', 507: 'no-space' };
const logDate = value => new Date(value).toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3, hour12: false });
const logViews = { logs: { page: 0, username: '', snapshot: null }, requests: { page: 0, username: '', snapshot: null } };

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
  const [users, stats] = await Promise.all([api('/api/admin/users'), api('/api/admin/stats')]);
  state.users = users.users;
  const metrics = `<div class="metrics"><div><span>文件总量</span><strong>${stats.files}<small>份</small></strong></div><div><span>存储用量</span><strong>${formatSize(stats.bytes)}</strong></div><div><span>用户账号</span><strong>${stats.users}<small>个</small></strong></div><div><span>当前传输</span><strong>${stats.activeDownloads + stats.activeUploads}<small>个</small></strong></div></div>`;
  if (page === 'overview') {
    const enabled = users.users.filter(u => u.enabled).length;
    const usedDisk = stats.disk.total - stats.disk.free;
    return `${metrics}<div class="overview-layout"><section class="overview-panel"><div class="panel-heading">${icon('folder')}<h2>存储与传输</h2></div><div class="storage-figure"><strong>${formatSize(stats.disk.free)}</strong><span>磁盘可用空间</span></div><progress max="${stats.disk.total}" value="${usedDisk}" aria-label="服务器磁盘使用比例"></progress><div class="disk-legend"><span>已用 ${formatSize(usedDisk)}</span><span>总计 ${formatSize(stats.disk.total)}</span></div><dl class="status-list"><div><dt>进行中的下载</dt><dd>${stats.activeDownloads}</dd></div><div><dt>进行中的上传</dt><dd>${stats.activeUploads}</dd></div></dl><button class="text-link" data-page="all">查看站内文件 ${icon('arrow-right')}</button></section><section class="overview-panel"><div class="panel-heading">${icon('users')}<h2>账号与权限</h2></div><div class="account-figure"><strong>${enabled}</strong><span>个启用账号</span></div><dl class="status-list">${Object.entries(roles).map(([key, label]) => `<div><dt>${label}</dt><dd>${users.users.filter(u => u.role === key).length}</dd></div>`).join('')}<div><dt>已停用</dt><dd>${stats.users - enabled}</dd></div></dl><button class="text-link" data-page="users">管理用户 ${icon('arrow-right')}</button></section></div>`;
  }
  return `${metrics}<section class="table-card"><div class="table-top"><div><h2>全部用户 <span class="count">${users.users.length}</span></h2><span class="muted">配额与速率按账号生效</span></div><button class="button button-danger button-sm" data-action="delete-users">批量删除</button></div><div class="table-scroll"><table class="users-table"><thead><tr><th><span class="sr-only">选择</span></th><th>用户</th><th>角色</th><th>状态</th><th>下载 / 上传</th><th>已用 / 配额</th><th>并发</th><th>操作</th></tr></thead><tbody>${users.users.map(user => `<tr><td><input class="user-select" type="checkbox" value="${esc(user.id)}" data-user-select aria-label="选择 ${esc(user.username)}"></td><td><div class="user-cell"><span class="avatar">${esc(user.username[0].toUpperCase())}</span><strong>${esc(user.username)}</strong></div></td><td>${roles[user.role]}</td><td><span class="pill ${user.enabled ? 'pill-enabled' : ''}">${user.enabled ? '启用' : '停用'}</span></td><td>${speed(user.downloadRate)}<small class="subtext">${speed(user.uploadRate)}</small></td><td>${formatSize(user.usedBytes)}<small class="subtext">${user.quotaBytes ? formatSize(user.quotaBytes) : '不限配额'}</small></td><td class="mono">${user.maxConnections}</td><td><button class="button button-quiet button-sm" data-action="edit-user" data-id="${user.id}">编辑</button></td></tr>`).join('')}</tbody></table></div></section>`;
}

document.addEventListener('change', event => {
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
  $('#userForm').innerHTML = `<div class="form-grid form-grid-two"><label class="field"><span>用户名</span><input name="username" value="${esc(user?.username || '')}" pattern="[A-Za-z0-9_.\\-]{3,32}" minlength="3" maxlength="32" required ${user ? 'disabled' : ''} autocomplete="off"></label><label class="field"><span>${user ? '重置密码（留空不修改）' : '初始密码'}</span><input name="password" type="password" minlength="12" maxlength="128" ${user ? '' : 'required'} autocomplete="new-password"></label>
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

startApp({ render, showUser });
