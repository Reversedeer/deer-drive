import { $, icon, esc, formatSize, speed, date, handleSessionExpiry } from '../shared/presentation.js';
import { mountListMarkup } from '../console/storage-overview.js';
import { mountRequestLogCalendar } from '../console/request-log-calendar.js';
import { beijingDay } from '../shared/request-log-time.js';
import { state, api, roles, openDialog, closeDialog, toast, loadPage, updateStorage, siteLinks, startApp, setFormSaving, trackFormChanges } from '../workspace/file-workspace.js';

function inviteLink(code) {
  const { accountUrl } = siteLinks();
  if (!accountUrl) return '';
  const url = new URL(accountUrl);
  url.hash = new URLSearchParams({ code }).toString();
  return url.href;
}

const OPERATION_LABELS = { login: '登录', login_trusted: '可信登录', login_mfa: '两步验证登录', setup: '初始化站点', logout_all: '退出所有设备', upload: '上传', upload_cancelled: '上传中断', download: '下载', download_range: '分段下载', download_interrupted: '下载中断', delete: '删除文件', visibility_update: '修改文件权限', file_rename: '重命名文件', file_copy: '复制文件', user_create: '创建用户', user_update: '更新用户', user_delete: '删除用户', register: '注册账号', invite_create: '生成邀请码', invite_update: '更新邀请码', invite_delete: '删除邀请码', password_change: '修改密码', link_create: '生成下载链接', link_revoke: '撤销下载链接' };
Object.assign(OPERATION_LABELS, {
  login_password: '账密登录', login_passkey: '通行密钥登录',
  login_password_totp: '账密 + 2FA 登录', login_password_passkey: '账密 + 通行密钥登录',
  mfa_enroll: '创建 2FA', mfa_delete: '删除 2FA', mfa_reset: '重置 2FA', mfa_offline_reset: '删除 2FA（离线重置）',
  passkey_create: '创建通行密钥', passkey_delete: '删除通行密钥',
});
const logDate = value => new Date(value).toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3, hour12: false });
const dayDate = value => new Date(value).toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
const logViews = { logs: { page: 0, username: '', snapshot: null } };
const requestLogDates = { requests: '', errors: '' };
let requestLogCalendar;
let trackRequestLog = false;
let closeRequestLogStream;
const highlightedRequestFields = new Set(['ip', 'method', 'path']);

function requestLogLine(row) {
  const fields = Object.entries(row).map(([key, value]) => {
    const literal = JSON.stringify(value);
    const display = highlightedRequestFields.has(key) && typeof value === 'string'
      ? `"<span class="request-log-${key}">${esc(literal.slice(1, -1))}</span>"`
      : esc(literal);
    return `${esc(JSON.stringify(key))}:${display}`;
  });
  return `{${fields.join(',')}}`;
}

function requestLogLines(rows) {
  return rows.toReversed().map(requestLogLine).join('\n');
}

function requestLogContent(rows, errorsOnly) {
  const label = errorsOnly ? '错误日志' : '网站日志';
  return rows.length ? `<pre>${requestLogLines(rows)}</pre>` : `<p class="request-log-empty">当天暂无${label}</p>`;
}

function requestLogURL(date, errorsOnly, after = 0) {
  const query = new URLSearchParams();
  if (date) query.set('date', date);
  if (errorsOnly) query.set('level', 'error');
  if (after) query.set('after', String(after));
  return `/api/admin/requests?${query}`;
}

function syncRequestLogView(selectedDate, errorsOnly, initial, isCurrent) {
  let { date, cursor } = initial;
  const updates = new EventSource(requestLogURL(selectedDate, errorsOnly, cursor));
  const connection = new AbortController();
  const currentFrame = () => isCurrent() && $('.request-log-console');
  function close() {
    updates.close();
    connection.abort();
  }

  updates.addEventListener('heartbeat', event => {
    if (!currentFrame()) return;
    fetch('/api/admin/requests', {
      method: 'POST', credentials: 'same-origin', signal: connection.signal,
      headers: { 'X-Deer-Log-Heartbeat': event.data },
    }).then(handleSessionExpiry).catch(() => {}); // The server closes an unacknowledged stream and EventSource reconnects.
  });

  updates.onmessage = event => {
    const frame = currentFrame();
    if (!frame) return;
    const result = JSON.parse(event.data);
    if (result.cursor <= cursor) return;
    cursor = result.cursor;
    const changedDate = result.date !== date;
    if (changedDate) {
      date = result.date;
      requestLogCalendar.setDate(date);
    }
    const lines = $('pre', frame);
    if (changedDate || !lines) frame.innerHTML = requestLogContent(result.requests, errorsOnly);
    else lines.insertAdjacentHTML('beforeend', `\n${requestLogLines(result.requests)}`);
    if (trackRequestLog) frame.scrollTop = frame.scrollHeight;
  };
  updates.addEventListener('expired', () => {
    close();
    if (currentFrame()) toast('登录已过期，请重新登录以同步日志', true);
  });
  closeRequestLogStream = close;
  requestAnimationFrame(() => {
    const frame = currentFrame();
    if (frame) frame.scrollTop = frame.scrollHeight;
  });
}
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
  let select = $('[data-log-user]');
  if (!select) {
    $('#pageActions').innerHTML = `<div class="log-controls"><label><span class="sr-only">筛选用户</span><select class="log-user-filter" data-log-user="${kind}" aria-label="筛选用户"></select></label><button class="button button-quiet" data-action="refresh">${icon('refresh')}刷新</button></div>`;
    select = $('[data-log-user]');
  }
  if (select.dataset.logUser !== kind) return;
  select.innerHTML = options;
  select.value = view.username;
}

function logPagination(kind, { total, page, pageSize, totalPages }) {
  const pages = Math.max(1, totalPages);
  return `<div class="table-bottom log-pagination"><span>共 ${total} 条，每页 ${pageSize} 条 · 第 ${page + 1} / ${pages} 页</span><div><button class="button button-quiet button-sm" data-log-page="${kind}" data-page-index="${page - 1}" ${page <= 0 ? 'disabled' : ''}>上一页</button><button class="button button-quiet button-sm" data-log-page="${kind}" data-page-index="${page + 1}" ${page + 1 >= totalPages ? 'disabled' : ''}>下一页</button></div></div>`;
}

async function render(page, isCurrent) {
  if (page === 'logs') {
    const result = await api(`/api/admin/logs?${logQuery(page)}`);
    if (!isCurrent()) return '';
    const { logs, total } = result;
    logViews.logs.page = result.page;
    logViews.logs.snapshot = result.snapshot;
    logActions(page, result.users, result.hasAnonymous);
    const rows = logs.map(log => `<tr><td class="mono nowrap">${logDate(log.createdAt)}</td><td>${esc(log.username)}</td><td><span class="pill">${OPERATION_LABELS[log.action] || esc(log.action)}</span></td><td class="log-target" title="${esc(log.target)}">${esc(log.target) || '-'}</td><td class="mono">${log.bytes ? formatSize(log.bytes) : '-'}</td><td class="mono">${esc(log.ip) || '-'}</td></tr>`).join('');
    const body = logs.length
      ? `<div class="table-scroll"><table><thead><tr><th>时间</th><th>用户</th><th>操作</th><th>对象</th><th>传输量</th><th>来源 IP</th></tr></thead><tbody>${rows}</tbody></table></div>`
      : '<div class="empty-state"><h2>暂无操作记录</h2></div>';
    return `<section class="table-card"><div class="table-top"><h2>关键操作 <span class="count">${total}</span></h2></div>${body}${logPagination(page, result)}</section>`;
  }
  if (page === 'requests' || page === 'errors') {
    const errorsOnly = page === 'errors';
    if (!$('[data-log-date]')) {
      $('#pageActions').innerHTML = `<div class="request-log-toolbar"><label class="request-log-track"><input type="checkbox" ${trackRequestLog ? 'checked' : ''}>追踪</label><div data-log-calendar></div></div>`;
      $('.request-log-track input').addEventListener('change', event => { trackRequestLog = event.target.checked; });
      requestLogCalendar = mountRequestLogCalendar($('[data-log-calendar]'), value => {
        requestLogDates[page] = value;
        loadPage();
      });
      $('[data-log-date]').dataset.logDate = page;
      requestLogCalendar.setDate(requestLogDates[page] || beijingDay(new Date()));
    }
    const selectedDate = requestLogDates[page];
    const result = await api(requestLogURL(selectedDate, errorsOnly));
    if (!isCurrent()) return '';
    requestLogCalendar.setDate(result.date);
    syncRequestLogView(selectedDate, errorsOnly, result, isCurrent);
    return `<section class="request-log-console" tabindex="0" aria-label="${errorsOnly ? '错误日志' : '网站日志'}">${requestLogContent(result.requests, errorsOnly)}</section>`;
  }
  if (page === 'invites') {
    const { invites } = await api('/api/admin/invites');
    if (!isCurrent()) return '';
    state.invites = invites;
    // One card per invitation, and no card around the whole page: the code is plain one-line text
    // (no box of its own), usage is the bare 已使用 / 总数 count, and every row action — including
    // delete — lives behind the ⋯ menu rather than depending on a selection made elsewhere.
    const cards = invites.map(invite => `<article class="invite-card">
      <div class="invite-code-block"><code class="invite-code">${esc(invite.code)}</code><button class="icon-button" type="button" data-action="copy-invite-code" data-code="${esc(invite.code)}" aria-label="复制邀请码">${icon('copy')}</button></div>
      <div class="invite-facts"><span class="mono">${invite.usedCount} / ${invite.maxUses}</span><span class="pill ${invite.state === 'active' ? 'pill-enabled' : ''}">${INVITE_STATES[invite.state] || esc(invite.state)}</span><span class="mono nowrap">${dayDate(invite.expires)}</span>${invite.note ? `<span class="invite-note">${esc(invite.note)}</span>` : ''}</div>
      <button class="icon-button" type="button" data-action="invite-menu" data-menu="${invite.id}" aria-expanded="false" aria-label="更多操作">${icon('more')}</button>
      <div class="invite-menu" data-menu-panel="${invite.id}" hidden>${inviteLink(invite.code) ? `<button type="button" data-action="copy-invite-link" data-code="${esc(invite.code)}">复制注册链接</button>` : ''}<button type="button" data-action="edit-invite" data-id="${invite.id}">${invite.exhaustedAt ? '查看' : '编辑'}</button><button type="button" class="invite-menu-danger" data-action="delete-invite" data-id="${invite.id}">删除</button></div>
    </article>`).join('');
    return invites.length ? `<div class="invite-list">${cards}</div>` : '<div class="empty-state"><h2>还没有邀请码</h2></div>';
  }
  const [users, stats] = await Promise.all([api('/api/admin/users'), api('/api/admin/stats')]);
  if (!isCurrent()) return '';
  state.users = users.users;
  const metrics = `<div class="metrics"><div><span>文件总量</span><strong>${stats.files}<small>份</small></strong></div><div><span>存储用量</span><strong>${formatSize(stats.bytes)}</strong></div><div><span>用户账号</span><strong>${stats.users}<small>个</small></strong></div><div><span>当前传输</span><strong>${stats.activeDownloads + stats.activeUploads}<small>个</small></strong></div></div>`;
  if (page === 'overview') {
    const enabled = users.users.filter(user => user.enabled).length;
    const countMarkup = (label, count) => `<div><dt>${label}</dt><dd>${count}</dd></div>`;
    const mounts = `<section class="overview-panel overview-storage">
      <div class="overview-panel-header"><div class="panel-heading">${icon('folder')}<h2>磁盘与分区</h2></div>
        <button class="text-link" data-page="all">查看站内文件 ${icon('arrow-right')}</button></div>
      <div class="mount-list">${mountListMarkup(stats)}</div>
    </section>`;
    const accounts = `<section class="overview-panel">
      <div class="overview-panel-header"><div class="panel-heading">${icon('users')}<h2>账号与权限</h2></div>
        <button class="text-link" data-page="users">管理用户 ${icon('arrow-right')}</button></div>
      <dl class="overview-breakdown">${countMarkup('已启用', enabled)}${countMarkup('已停用', users.users.length - enabled)}
        ${Object.entries(roles).map(([key, label]) => countMarkup(label, users.users.filter(user => user.role === key).length)).join('')}</dl>
    </section>`;
    const transfers = `<section class="overview-panel">
      <div class="overview-panel-header"><div class="panel-heading">${icon('activity')}<h2>进行中的传输</h2></div></div>
      <dl class="overview-breakdown">${countMarkup('下载', stats.activeDownloads)}${countMarkup('上传', stats.activeUploads)}</dl>
    </section>`;
    return `${metrics}<div class="overview-layout">${mounts}${accounts}${transfers}</div>`;
  }
  return `${metrics}<section class="table-card"><div class="table-top"><div><h2>全部用户 <span class="count">${users.users.length}</span></h2></div></div><div class="table-scroll"><table class="users-table"><thead><tr><th>用户</th><th>角色</th><th>邮箱</th><th>状态</th><th>下载 / 上传</th><th>已用 / 配额</th><th>并发</th><th>操作</th></tr></thead><tbody>${users.users.map(user => `<tr><td><div class="user-cell"><span class="avatar">${esc(user.username[0].toUpperCase())}</span><strong>${esc(user.username)}</strong></div></td><td>${roles[user.role]}</td><td>${esc(user.email || '未填写')}</td><td><span class="pill ${user.enabled ? 'pill-enabled' : ''}">${user.enabled ? '启用' : '停用'}</span></td><td>${speed(user.downloadRate)}<small class="subtext">${speed(user.uploadRate)}</small></td><td>${formatSize(user.usedBytes)}<small class="subtext">${user.quotaBytes ? formatSize(user.quotaBytes) : '不限配额'}</small></td><td class="mono">${user.maxConnections}</td><td><button class="icon-button" type="button" data-action="user-more" data-id="${esc(user.id)}" aria-controls="fileActionsMenu" aria-expanded="false" aria-label="${esc(user.username)} 的更多选项">${icon('more')}</button></td></tr>`).join('')}</tbody></table></div></section>`;
}

document.addEventListener('change', event => {
  const input = event.target.closest('[data-log-user]');
  if (!input) return;
  const view = logViews[input.dataset.logUser];
  view.username = input.value;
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

const userActions = [
  ['username', '修改用户名', 'users'],
  ['password', '重置密码', 'lock'],
  ['email', '修改邮箱', 'document'],
  ['rates', '账号限速', 'activity'],
  ['quota', '存储额度', 'folder'],
  ['properties', '属性', 'document'],
];

function userActionItems(id) {
  if (!state.users.some(user => user.id === id)) return '';
  const edits = userActions.map(([field, label, glyph]) =>
    `<button type="button" data-action="edit-user" data-id="${esc(id)}" data-field="${field}">${icon(glyph)}${label}</button>`).join('');
  return `${edits}<button type="button" class="danger-hover" data-action="delete-user" data-id="${esc(id)}"${id === state.user?.id ? ' disabled' : ''}>${icon('trash')}删除用户</button>`;
}

function showUser(id, action) {
  const user = state.users.find(item => item.id === id);
  const title = userActions.find(([field]) => field === action)?.[1];
  if (id && (!user || !title)) return;
  $('#userDialogTitle').textContent = user ? `${title} · ${user.username}` : '添加用户';
  const form = $('#userForm');
  form.dataset.id = id || '';

  const fields = {
    username: `<label class="field"><span>用户名</span><input name="username" value="${esc(user?.username || '')}" pattern="[A-Za-z0-9_.\\-]{3,32}" minlength="3" maxlength="32" required autocomplete="off"></label>`,
    password: `<label class="field"><span>${user ? '新密码' : '初始密码'}</span><input name="password" type="password" minlength="8" maxlength="128" pattern="${user ? '(?=.*[A-Za-z])(?=.*[0-9]).{8,128}' : '(?=.*[A-Za-z])(?=.*[0-9])(?=.*[^A-Za-z0-9]).{8,128}'}" required autocomplete="new-password"></label>`,
    email: `<label class="field"><span>绑定邮箱</span><input name="email" type="email" value="${esc(user?.email || '')}" maxlength="254" required autocomplete="off"></label>`,
    rates: `<label class="field"><span>下载上限（MiB/s）</span><input name="downloadRate" type="number" min="0" max="1024" step="any" value="${(user?.downloadRate ?? 5 * 1024 ** 2) / 1024 ** 2}" required></label>
      <label class="field"><span>上传上限（MiB/s）</span><input name="uploadRate" type="number" min="0" max="1024" step="any" value="${(user?.uploadRate || 0) / 1024 ** 2}" required></label>
      <label class="field"><span>最大同时传输数</span><input name="maxConnections" type="number" min="1" max="32" value="${user?.maxConnections ?? 8}" required></label>`,
    quota: `<label class="field"><span>存储配额（GiB，0 表示不限）</span><input name="quotaBytes" type="number" min="0" max="1024" step="any" value="${(user?.quotaBytes ?? 10 * 1024 ** 3) / 1024 ** 3}" required></label>`,
    properties: `<label class="field"><span>角色</span><select name="role">${Object.entries(roles).map(([key, label]) => `<option value="${key}" ${(user?.role || 'user') === key ? 'selected' : ''}>${label}</option>`).join('')}</select></label>
      <label class="field"><span>账号状态</span><select name="enabled"><option value="true" ${user?.enabled !== false ? 'selected' : ''}>启用</option><option value="false" ${user?.enabled === false ? 'selected' : ''}>停用</option></select></label>`,
  };
  const content = user ? fields[action] : [fields.username, fields.password, fields.properties, fields.rates, fields.quota].join('');
  form.innerHTML = `<div class="form-grid${user ? '' : ' form-grid-two'}">${content}</div>
    <p class="form-error" role="alert"></p><div class="modal-actions"><button class="button button-quiet" type="button" data-action="close-dialog" data-dialog="userDialog">取消</button><button class="button button-primary" type="submit">${user ? '保存修改' : '创建用户'}</button></div>`;
  trackFormChanges(form, Boolean(user));
  openDialog('userDialog');
}

$('#userForm').addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.target;
  if ($('button[type=submit]', form).disabled) return;
  setFormSaving(form, true);
  $('.form-error', form).textContent = '';
  try {
    const body = Object.fromEntries(new FormData(form));
    const scales = { downloadRate: 1024 ** 2, uploadRate: 1024 ** 2, quotaBytes: 1024 ** 3, maxConnections: 1 };
    for (const [field, scale] of Object.entries(scales)) {
      if (field in body) body[field] = Math.round(Number(body[field]) * scale);
    }
    if ('enabled' in body) body.enabled = body.enabled === 'true';
    const id = form.dataset.id;
    const ownAccount = id === state.user?.id;
    const previous = state.users.find(user => user.id === id);
    const endsSession = ownAccount && (body.password || body.username !== undefined && body.username !== previous?.username
      || body.email !== undefined && body.email.trim().toLowerCase() !== previous?.email
      || body.enabled === false || body.role !== undefined && body.role !== previous?.role);
    await api(id ? '/api/admin/users/' + encodeURIComponent(id) : '/api/admin/users', { method: id ? 'PATCH' : 'POST', body });
    closeDialog('userDialog');
    if (endsSession) { location.replace('/auth/log-in'); return; }
    if (ownAccount) { state.user = (await api('/api/admin/session')).user; updateStorage(); }
    toast('用户已保存'); await loadPage();
  } catch (error) { $('.form-error', form).textContent = error.message; }
  finally { setFormSaving(form, false); }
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
  trackFormChanges($('#inviteForm'), Boolean(invite));
  openDialog('inviteDialog');
}

$('#inviteForm').addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.target;
  if ($('button[type=submit]', form).disabled) return;
  setFormSaving(form, true);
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
  finally { setFormSaving(form, false); }
});

startApp({ render, closeRequestLogStream: () => closeRequestLogStream?.(), userActions: userActionItems, showUser, showInvite });
