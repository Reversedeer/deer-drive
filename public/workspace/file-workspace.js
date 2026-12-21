import { pagePaths, requestLogSitePath, settingsPages, filePage, filePath, pagePath, readRoute } from '../workspace/navigation.js';
import { authorInfo, downloadFooterMarkup } from '../shared/site-config.js';
import { sealedRequest } from '../auth/login-envelope.js';
import { completeMfa, reauthenticate, resetMfa } from '../auth/security-dialogs.js';
import { initSidebarResize } from '../workspace/sidebar-resize.js';
import { cancelDownload, refreshDownloads, resetDownloads, startDownload } from '../download/indicator.js';
import { startOnboarding } from '../download/onboarding.js';
import { prepareUpload } from '../uploads/upload-hash.js';
import { registerPasskey, loginPasskey, passkeysMarkup } from '../auth/passkeys.js';
import {
  ROOT_FOLDER,
  buildCatalog,
  fileKind,
  childFolders,
  countFiles,
  folderPathForFile,
  getCatalogNode,
  searchCatalogFiles,
  sortFileList,
} from '../files/file-catalog.js';

import { $, icon, esc, registerField, passwordFieldError, installPasswordVisibility, authRequestUrl, transitionPage, navigateDocument, installPageTransitions, issueAuthPage, ensureAuthPage, handleSessionExpiry, formatSize, date, loaderMarkup } from '../shared/presentation.js';
const app = $('#app');
const mobileSidebar = window.matchMedia('(max-width: 768px)');
let mobileSidebarOpen = false;
const isAdmin = document.body.dataset.surface === 'admin';
let publicUrl = '/';
let accountUrl = '';
/** The origins this deployment serves, as reported by /api/status. Read by the admin surface so
    it can show the sign-up address next to a freshly generated invitation code. */
const siteLinks = () => ({ accountUrl });
function updateSiteLinks() {
  // The sign-up surface lives on its own origin. When ACCOUNT_ORIGIN is unset the API reports
  // null, and in production that means sign-up is closed — so the link is hidden rather than
  // pointing at a page that would refuse to submit.
  for (const link of app.querySelectorAll('[data-signup]')) {
    if (accountUrl) { link.href = accountUrl; link.hidden = false; }
    else link.hidden = true;
  }
  for (const link of app.querySelectorAll('a.return-link, .auth-header a.text-link')) link.href = publicUrl;
}
let folderHistoryEnd = 0;

function navigate(path, treeFileId = '') {
  if (location.pathname === path && !location.hash) {
    if (filePage(state.page) && state.treeFileId !== treeFileId) {
      history.replaceState({ ...history.state, treeFileId }, '', path);
      state.treeFileId = treeFileId;
      renderFolderTree();
    }
    return;
  }
  const from = filePage(state.page) && path.startsWith('/file/') ? state.page : null;
  const root = pagePaths[state.page];
  const sameFileScope = filePage(state.page) && (path === root || path.startsWith(root + '/'));
  const folderIndex = sameFileScope ? (history.state?.folderIndex ?? 0) + 1 : 0;
  if (!from) folderHistoryEnd = folderIndex;
  history.pushState(from ? { from, folder: currentFolderPath(), treeFileId: state.treeFileId } : { folderIndex, treeFileId }, '', path);
  return applyRoute();
}

async function applyRoute() {
  if ($('#accountEmailDialog', app)?.open) return;
  const { page, folder, fileId } = readRoute(isAdmin, location, history.state);
  if (mobileSidebarOpen) { mobileSidebarOpen = false; syncSidebar(); }
  $('#fileActionsMenu')?.hidePopover();
  if ($('#fileEditDialog')?.open) closeDialog('fileEditDialog');
  if ($('#fileShareDialog')?.open) closeDialog('fileShareDialog');
  const previousFileId = state.fileId;
  const reuseFiles = state.page === page && filePage(page) && $('#filesResult') && folder !== null && getCatalogNode(state.catalog, folder);
  const sameFolder = reuseFiles && currentFolderPath() === folder;
  state.fileId = fileId;
  state.treeFileId = history.state?.treeFileId || '';
  if (previousFileId !== fileId) {
    const dialog = $('#fileDialog');
    if (dialog) {
      if ($('#confirmDialog')?.open && $('#confirmDialogSubmit').dataset.action === 'confirm-delete') closeDialog('confirmDialog');
      dialog.close();
      dialog.remove();
    }
    state.detailFile = null;
  }

  if (sameFolder && (fileId || previousFileId)) {
    renderPathNav();
  } else {
    state.page = page;
    state.folder = folder === '' && isAdmin ? '__root__' : folder;
    state.q = '';
    clearSelection();
    identityVerification = '';
    expandFolderPath(folder);
    $('.admin-workspace').scrollTop = 0;
    if (!reuseFiles) {
      await loadPage();
    } else {
      $('#searchFiles').value = '';
      const field = $('#folderPath');
      if (field) field.value = formatFolderPath(currentFolderPath());
      renderFolderTree();
      renderFiles();
    }
  }
  if (state.user && fileId && fileId === state.fileId && !$('#fileDialog')) await renderFileDetail(fileId);
}
let adminUI;
let stopOnboarding;
const state = {
  user: null,
  me: null,
  files: [],
  folders: [],


  catalog: null,
  expandedFolders: new Set(),
  treeFileId: '',
  selectedItems: new Map(),
  fileSort: { key: 'name', descending: false },
  cutItems: [],
  copyFileId: '',
  users: [],
  page: 'all',
  q: '',
  folder: isAdmin ? '__root__' : ROOT_FOLDER,
  xhr: null,
  uploading: false,
  uploadComplete: false,
  pendingUploads: [],
  cancelled: false,
  csrfToken: '',
};
const roles = { admin: '管理员', user: '普通用户' };
const titles = { overview: '运行概览', all: '全部文件', mine: '我的文件', users: '用户管理', invites: '邀请码', logs: '操作记录', requests: '网站日志', errors: '错误日志', settings: '个人中心', password: '修改密码', mfa: '两步验证', passkeys: '通行密钥' };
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
  try { response = await fetch(authRequestUrl(url), { method, headers, credentials: 'same-origin', body: body === undefined ? undefined : JSON.stringify(body), ...rest }); }
  catch { throw new Error('无法连接服务，请检查网络后重试'); }
  const result = response.status === 204 ? {} : await response.json();
  if (!response.ok) {
    if (result.error?.code === 'REAUTH_REQUIRED' && !verifiedRetry) {
      if (!reauthPending) reauthPending = reauthenticate(api).finally(() => { reauthPending = null; });
      await reauthPending;
      return api(url, { method, body, csrfToken, ...rest, verifiedRetry: true });
    }
    if (state.user) handleSessionExpiry(response);
    throw Object.assign(new Error(result.error?.message || '操作未完成，请重试'), { status: response.status, code: result.error?.code, requestId: result.requestId });
  }
  if (result.csrfToken && url !== '/api/auth/credential-challenge' && url !== '/api/passkeys/login/options') {
    state.csrfToken = result.csrfToken;
  }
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
  const visibleFor = error ? 5000 : 2700;
  setTimeout(() => item.classList.add('toast-leaving'), visibleFor);
  setTimeout(() => item.remove(), visibleFor + (error ? 150 : 300));
}

function themeButton() { return `<button class="icon-button theme-toggle" data-action="theme" aria-label="切换深浅外观">${icon('sun')}${icon('moon')}</button>`; }
const brand = (name = 'DeerDrive') => `<a class="brand" href="${esc(isAdmin ? '/' : publicUrl)}"><img class="brand-logo" src="/web.ico" alt="" aria-hidden="true"><span>${esc(name)}</span></a>`;

const loginPath = '/auth/log-in';
let loginDestination;

async function authScreen() {
  resetDownloads();
  adminUI?.closeRequestLogStream?.();
  if (location.pathname === '/') {
    await navigateDocument(authRequestUrl(loginPath), { replace: true });
    return;
  }
  if (await prepareAuthenticationScreen()) {
    if (isAdmin) renderAdminLogin();
    else renderDownloadLogin();
  }
}

async function prepareAuthenticationScreen() {
  if (location.pathname !== loginPath) {
    loginDestination = readRoute(isAdmin, location, history.state);
    history.replaceState(null, '', authRequestUrl(loginPath));
  }
  try { await ensureAuthPage(); } catch (error) { toast(error.message, true); return false; }
  stopOnboarding?.(); stopOnboarding = null;
  document.body.classList.add('auth-active');
  $('#fileActionsMenu')?.hidePopover();
  state.cutItems = [];
  state.copyFileId = '';
  state.pendingUploads = [];
  for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
  $('#fileDialog')?.remove();
  return true;
}

function setButtonLoading(button, loading) {
  button.disabled = loading;
  if (loading) {
    button.setAttribute('aria-busy', 'true');
    button.insertAdjacentHTML('beforeend', loaderMarkup);
  } else {
    button.removeAttribute('aria-busy');
    $('.loader', button)?.remove();
  }
}

function bindPasswordLogin(endpoint) {
  $('#authForm').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = $('button[type=submit]', form);
    if (button.disabled) return;
    setButtonLoading(button, true);
    try {
      const envelope = await encryptedLogin(
        Object.fromEntries(new FormData(form)),
      );
      form.elements.password.value = '';
      const result = await api(endpoint, { method: 'POST', ...envelope });
      if (result.mfaRequired)
        await completeMfa(api, result, message => toast(message, true));
      await enter();
    } catch (error) {
      toast(error.message, true);
    } finally {
      setButtonLoading(button, false);
    }
  });
}

const loginPasskeyButton = `
  <button
    type="button"
    class="button button-quiet passkey-login"
    data-action="passkey-login"
  >
    通行密钥登录
  </button>
`;

function renderAuthenticationForm({
  heading,
  title,
  headerLink = '',
  description = '',
  extraFields = '',
  passwordAttributes = 'autocomplete="current-password"',
  submitLabel = '登录',
  passkey = false,
  loginNote = '',
  footerNote = '',
}) {
  app.innerHTML = `
    <div class="auth-page login-page">
      <div class="auth-screen">
        <header class="site-header auth-header">
          ${brand()}
          <div class="header-actions">${themeButton()}${headerLink}</div>
        </header>
        <section class="auth-layout">
          <div class="auth-story">
            ${heading}
            <div class="auth-wordmark" aria-hidden="true">
              deer<span>drive.</span>
            </div>
          </div>
          <div class="auth-card">
            <h2>${title}</h2>
            ${description}
            <form id="authForm" class="auth-form">
              ${extraFields}
              <label class="field register-input"
                ><input
                  name="username"
                  autocomplete="username"
                  pattern="[A-Za-z0-9_.\\-]{3,32}"
                  minlength="3"
                  maxlength="32"
                  required
                  placeholder=" "
                /><span>用户名</span></label
              >
              <label class="field register-input"
                ><input
                  name="password"
                  type="password"
                  ${passwordAttributes}
                  maxlength="128"
                  required
                  placeholder=" "
                /><span>密码</span></label
              >
              ${loginNote}
              <div class="login-actions">
                ${passkey ? loginPasskeyButton : ''}
                <button class="button button-primary auth-submit" type="submit">
                  ${submitLabel}
                </button>
              </div>
            </form>
            ${footerNote}
          </div>
        </section>
      </div>
      ${downloadFooterMarkup({ siteUrl: publicUrl })}
    </div>
  `;
  updateSiteLinks();
}

function renderDownloadLogin() {
  renderAuthenticationForm({
    heading: `<h1 class="download-login-title">倒走的鹿<br />&amp;<br />云盘</h1>`,
    title: '登录',
    passkey: true,
    loginNote: `
      <p class="auth-note auth-note-row">
        <span class="auth-note-recovery">
          <a href="/username-verication">忘记密码？</a>
        </span>
        <a
          class="signup-link"
          href="/account.html"
          data-page-transition
          data-signup
          hidden
        >注册？Sign up</a>
      </p>
    `,
  });
  bindPasswordLogin('/api/login');
}

function renderAdminLogin() {
  renderAuthenticationForm({
    heading: `<h1>我的后台，<br />我想登就登。</h1>`,
    title: '登录管理后台',
    headerLink: `<a class="text-link" href="/">前往下载站</a>`,
    passkey: true,
    loginNote: `
      <p class="auth-note auth-note-row">
        <span class="auth-note-recovery">
          <a href="/username-verication">忘记密码？</a>
        </span>
      </p>
    `,
  });
  bindPasswordLogin('/api/admin/login');
}

async function showInitialSetup() {
  if (!(await prepareAuthenticationScreen())) return;
  renderAuthenticationForm({
    heading: `<h1>有序管理，<br />从这里开始。</h1>`,
    title: '创建管理员',
    headerLink: `<a class="text-link" href="/">前往下载站</a>`,
    description: `<p class="muted">完成一次设置，即可开始使用。</p>`,
    extraFields: `
      <label class="field">
        <span>初始化令牌</span>
        <input name="token" autocomplete="off" required />
        <small>复制本地 data/setup-token 文件中的令牌。</small>
      </label>
    `,
    passwordAttributes: `
      autocomplete="new-password"
      minlength="8"
      pattern="(?=.*[A-Za-z])(?=.*[0-9])(?=.*[^A-Za-z0-9]).{8,128}"
    `,
    submitLabel: '创建管理员',
    footerNote: `<p class="auth-note">没有预设密码，初始化令牌仅能使用一次。</p>`,
  });
  $('#authForm').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = $('button[type=submit]', form);
    if (button.disabled) return;
    button.disabled = true;
    let initialized = false;
    try {
      const body = Object.fromEntries(new FormData(form));
      const result = await api('/api/setup', { method: 'POST', body });
      initialized = true;
      form.elements.password.value = '';
      if (result.mfaRequired)
        await completeMfa(api, result, message => toast(message, true));
      await enter();
    } catch (error) {
      if (initialized) void authScreen();
      toast(error.message, true);
    } finally {
      button.disabled = false;
    }
  });
}

const newPasswordAttributes = 'type="password" autocomplete="new-password" minlength="8" maxlength="128" pattern="(?=.*[A-Za-z])(?=.*[0-9]).{8,128}" required';

const recoveryRoute = /^\/(?:username-verication|email-verification|reset-password|forgot-password(?:\/(?:verify|reset|done))?)$/;

function recoveryScreen(authPage) {
  const paths = { start: '/username-verication', verify: '/email-verification', reset: '/reset-password', done: '/reset-password' };
  let attempt = authPage, generation = 0;
  let flowToken, cancelToken, username;
  let currentStep;

  function cancel(token = cancelToken, authPage = attempt) {
    if (!token) return;
    fetch(authRequestUrl('/api/auth/password-recovery/cancel', authPage), {
      method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cancelToken: token }),
    }).catch(() => { });
  }

  async function restart() {
    cancel();
    flowToken = cancelToken = username = attempt = undefined;
    const request = ++generation;
    try {
      const next = await issueAuthPage();
      if (generation !== request) return;
      attempt = next;
      show('start');
    } catch (error) {
      if (generation === request) toast(error.message, true);
    }
  }

  window.addEventListener('popstate', restart);
  window.addEventListener('pagehide', () => {
    cancel();
    ++generation;
    flowToken = cancelToken = username = attempt = undefined;
  });
  window.addEventListener('pageshow', event => {
    if (event.persisted) restart();
  });

  function show(step) {
    const headings = { start: '请输入您的用户名', verify: `我们需要验证您的身份，请输入"${username}"绑定的电子邮件地址`, reset: '重置密码', done: '密码已重置' };
    const forms = {
      start: `${registerField('username', '用户名', 'autocomplete="username" spellcheck="false" minlength="3" maxlength="32" required')}
        <button class="button button-primary auth-submit" type="submit">下一步</button>`,
      verify: `${registerField('email', '电子邮件地址', 'type="email" autocomplete="email" maxlength="254" required')}
        <button class="button button-primary auth-submit" type="submit">下一步</button>`,
      reset: `${registerField('newPassword', '新密码', newPasswordAttributes, '', '至少 8 个字符，包含字母和数字。')}
        ${registerField('confirmPassword', '确认新密码', newPasswordAttributes)}
        <p class="form-error" role="alert"></p><button class="button button-primary auth-submit" type="submit">重置密码</button>`,
    };
    const path = `${paths[step]}?auth_page=${attempt}`;
    if (step === 'verify' || step === 'reset') history.pushState(null, '', path);
    else history.replaceState(null, '', path);
    currentStep = step;
    document.title = `${headings[step]} · DeerDrive`;
    document.body.classList.add('auth-active');
    app.innerHTML = `<div class="auth-page recovery-page"><div class="auth-screen"><header class="site-header auth-header">${brand()}<div class="header-actions">${themeButton()}</div></header>
      <section class="auth-layout"><div class="auth-story"><h1>重置密码</h1><div class="auth-wordmark" aria-hidden="true">deer<span>drive.</span></div></div>
      <div class="auth-card"><a class="text-link recovery-back" href="/auth/log-in">${icon('arrow-left')}返回登录</a>
      <h2>${step === 'verify' ? `我们需要验证您的身份，<br>请输入"${esc(username)}"绑定的电子邮件地址` : esc(headings[step])}</h2>${step === 'done'
        ? '<p class="muted">3 秒后自动返回登录页。</p><a class="button button-primary auth-submit" href="/auth/log-in">立即登录</a>'
        : `<form id="recoveryForm" class="auth-form" novalidate>${forms[step]}</form>`}</div></section>
      </div>${downloadFooterMarkup({ siteUrl: publicUrl })}</div>`;
    if (step === 'done') {
      setTimeout(() => { if (currentStep === 'done') void navigateDocument(loginPath, { replace: true }); }, 3000);
      return;
    }

    const form = $('#recoveryForm');
    const button = $('button[type=submit]', form);
    const error = $('.form-error', form);
    const fields = ['newPassword', 'confirmPassword'];
    function validatePassword(field, required = false) {
      const input = form.elements[field];
      const password = field === 'confirmPassword' ? form.elements.newPassword.value : undefined;
      const message = passwordFieldError(input.value, { password, required });
      const feedback = $(`[data-message="${field}"]`, form);
      feedback.textContent = message;
      feedback.hidden = !message;
      input.setAttribute('aria-invalid', String(Boolean(message)));
      return !message;
    }
    if (step === 'reset') {
      for (const field of fields) {
        form.elements[field].addEventListener('blur', () => {
          validatePassword(field);
          if (field === 'newPassword' && form.elements.confirmPassword.value) validatePassword('confirmPassword');
        });
      }
    }
    let validateEmail;
    if (step === 'verify') {
      const input = form.elements.email;
      const feedback = $('[data-message="email"]', form);
      validateEmail = () => {
        const message = input.value.trim() ? '' : '请输入电子邮件地址。';
        feedback.textContent = message;
        feedback.hidden = !message;
        input.setAttribute('aria-invalid', String(Boolean(message)));
        return !message;
      };
      input.addEventListener('input', () => { if (input.value.trim()) validateEmail(); });
    }
    $('input', form).focus();

    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (!attempt || button.disabled || !form.isConnected) return;
      const submittingAttempt = attempt;
      const values = Object.fromEntries(new FormData(form));
      if (step === 'start' && !/^[A-Za-z0-9_.-]{3,32}$/.test(values.username)) {
        toast('请输入有效的用户名', true);
        return;
      }
      if (step === 'verify') {
        if (!validateEmail()) { form.elements.email.focus(); return; }
        if (!form.elements.email.reportValidity()) return;
      }
      if (step === 'reset') {
        error.textContent = '';
        const invalid = fields.filter(field => !validatePassword(field, true));
        if (invalid.length) { form.elements[invalid[0]].focus(); return; }
      }

      button.disabled = true;
      for (const name of Object.keys(values)) form.elements[name].readOnly = true;
      try {
        const submitRecovery = async payload => {
          const sealed = await sealedRequest(api, payload);
          if (submittingAttempt !== attempt) return {};
          return api('/api/auth/password-recovery', { method: 'POST', ...sealed });
        };
        if (step === 'start') {
          const started = await submitRecovery({ action: 'start', username: values.username });
          if (submittingAttempt !== attempt) { cancel(started.flowToken, submittingAttempt); return; }
          username = values.username;
          flowToken = started.flowToken;
          cancelToken = started.flowToken;
          await transitionPage(() => { if (submittingAttempt === attempt) show('verify'); }, { message: '正在准备重置密码...' });
        } else if (step === 'verify') {
          const verified = await submitRecovery({ action: 'verify', flowToken, ...values });
          if (submittingAttempt !== attempt) return;
          flowToken = verified.flowToken;
          await transitionPage(() => { if (submittingAttempt === attempt) show('reset'); }, { message: '正在准备重置密码...' });
        } else {
          await submitRecovery({ action: 'reset', flowToken, ...values });
          if (submittingAttempt !== attempt) return;
          flowToken = cancelToken = username = undefined;
          state.csrfToken = '';
          await transitionPage(() => { if (submittingAttempt === attempt) show('done'); }, { message: '正在准备重置密码...' });
        }
      } catch (failure) {
        if (submittingAttempt !== attempt) return;
        if (failure.status === 404) restart();
        if (error && failure.status === 400) error.textContent = failure.message;
        else toast(failure.message, true);
      } finally {
        button.disabled = false;
        for (const name of Object.keys(values)) form.elements[name].readOnly = false;
      }
    });
  }
  show('start');
}

function collectAccountEmail() {
  if ($('#accountEmailDialog', app)?.open) return;
  if (isAdmin) {
    document.body.classList.add('auth-active');
    $('.boot-screen', app)?.remove();
  }
  const dialog = document.createElement('dialog');
  dialog.id = 'accountEmailDialog';
  dialog.className = 'modal modal-compact';
  dialog.setAttribute('aria-labelledby', 'accountEmailTitle');
  dialog.setAttribute('aria-describedby', 'accountEmailHint');
  dialog.innerHTML = `<div class="modal-head"><h2 id="accountEmailTitle">填写邮箱</h2></div>
    <form class="modal-body" id="accountEmailForm">
      <p class="modal-message" id="accountEmailHint">绑定邮箱后可以用于重置密码时验证身份</p>
      <label class="field"><span>邮箱</span><input name="email" type="email" autocomplete="email" maxlength="254" required autofocus></label>
      <div class="modal-actions"><button class="button button-primary" type="submit">保存并继续</button></div>
    </form>`;
  dialog.addEventListener('cancel', event => event.preventDefault());
  const form = $('#accountEmailForm', dialog);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const button = $('button[type=submit]', form);
    if (button.disabled) return;
    button.disabled = true;
    try {
      await api('/api/account/email', { method: 'POST', body: { email: form.elements.email.value } });
      await enter();
    } catch (error) { toast(error.message, true); }
    finally { button.disabled = false; }
  });
  app.append(dialog);
  dialog.showModal();
}

async function enter() {
  state.me = await api(isAdmin ? '/api/admin/session' : '/api/me'); state.user = state.me.user; state.csrfToken = state.me.csrfToken;
  if (isAdmin && state.user.emailRequired) { collectAccountEmail(); return; }
  const route = loginDestination || readRoute(isAdmin, location, history.state);
  loginDestination = state.user.emailRequired ? route : undefined;
  if (state.user.emailRequired) history.replaceState(history.state, '', pagePaths.all);
  else if (route.folder !== null) history.replaceState(history.state, '', route.fileId ? filePath(route.fileId) : pagePath(route.page, route.folder));
  else {
    const url = new URL(location.href);
    url.searchParams.delete('auth_page');
    history.replaceState(history.state, '', url);
  }
  shell();
  await applyRoute();
  if (state.user?.emailRequired) { collectAccountEmail(); return; }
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

function storageMarkup() { return `<div class="storage-note"><div><strong data-storage-value></strong></div><progress data-storage-progress max="100" value="0" aria-label="账号存储使用比例"></progress></div>`; }
function accountMarkup() { return `<a class="account" href="/settings" data-route aria-label="${esc(state.user.username)} · 个人中心"><span class="avatar" aria-hidden="true">${esc(state.user.username.slice(0, 1).toUpperCase())}</span><span class="account-name">${esc(state.user.username)}</span></a>`; }

function sidebarNav(entries, label) {
  return `<nav aria-label="${label}">${entries.map(([key, i, text]) => `<a class="nav-item" href="${pagePaths[key]}" data-route data-page="${key}">${icon(i)}<span>${text}</span></a>`).join('')}</nav>`;
}

function sidebarToggle() {
  return '<button class="icon-button sidebar-toggle" type="button" data-action="toggle-sidebar" aria-controls="workspaceSidebar" aria-expanded="false" aria-label="展开侧边栏" hidden><span class="sidebar-toggle-triangle" aria-hidden="true"></span></button>';
}

function syncSidebar() {
  const workspace = $('.admin-workspace');
  if (!workspace) return;
  const sidebar = $('#workspaceSidebar');
  const button = $('.sidebar-toggle', workspace);
  const settings = settingsPages.includes(state.page);
  const open = !settings && (!mobileSidebar.matches || mobileSidebarOpen);
  const label = open ? '收起侧边栏' : '展开侧边栏';
  if (open && mobileSidebar.matches) {
    const headerBottom = $('.admin-topbar', workspace).getBoundingClientRect().bottom;
    workspace.style.setProperty('--drawer-top', `${Math.max(0, headerBottom)}px`);
  }
  workspace.classList.toggle('settings-open', settings);
  workspace.classList.toggle('sidebar-collapsed', !open);
  button.hidden = settings || !mobileSidebar.matches;
  button.setAttribute('aria-expanded', String(open));
  button.setAttribute('aria-label', label);
  sidebar.setAttribute('aria-hidden', String(!open));
  sidebar.inert = !open;
}

mobileSidebar.addEventListener('change', () => {
  mobileSidebarOpen = false;
  syncSidebar();
});

// On the download site the two scopes live in the top bar (as before the layout change),
// so the sidebar is free for the directory outline.
function clientNav() {
  return `<nav class="client-nav" aria-label="文件导航">${[['all', '全部文件'], ['mine', '我的文件']].map(([key, text]) => `<a class="nav-item" href="${pagePaths[key]}" data-route data-page="${key}">${text}</a>`).join('')}</nav>`;
}

// Drag handle letting the user widen or narrow the sidebar; width persists per browser.
const resizeHandle = () => `<div class="sidebar-resize" role="separator" aria-orientation="vertical" tabindex="0" aria-label="拖动调整侧栏宽度" title="拖动调整侧栏宽度"></div>`;

function adminWorkspaceMarkup() {
  const siteBrand = brand(authorInfo.name || 'Reversedeer');
  const requestLogNav = `<nav class="request-log-nav" aria-label="请求日志二级导航" hidden><a href="${requestLogSitePath}" data-route data-request-log-page="requests">${titles.requests}</a><a href="${pagePaths.errors}" data-route data-request-log-page="errors">${titles.errors}</a></nav>`;
  return `<div class="admin-workspace"><header class="admin-topbar"><div class="topbar-leading">${siteBrand}${sidebarToggle()}</div><div class="header-actions">${themeButton()}${accountMarkup()}</div></header><div class="sidebar-column"><aside class="sidebar" id="workspaceSidebar">${resizeHandle()}${sidebarNav([['overview', 'chart', '运行概览'], ['all', 'folder', '文件管理'], ['users', 'users', '用户管理'], ['invites', 'link', '邀请码'], ['logs', 'activity', '操作记录'], ['requests', 'document', '请求日志']], '后台导航')}<div class="sidebar-bottom"><a class="return-link" href="/">${icon('external')}打开下载站</a></div></aside></div><div class="sidebar-backdrop" data-action="close-sidebar" aria-hidden="true"></div><div class="workspace-body"><section class="page"><div class="page-heading"><h1 id="pageTitle"></h1><div id="pageActions"></div></div>${requestLogNav}<div id="pageContent"></div></section></div>${downloadFooterMarkup({ siteBrand, isAdmin: true, clientRouting: true })}</div>`;
}

function downloadWorkspaceMarkup() {
  const siteBrand = brand('DeerDrive');
  return `<div class="admin-workspace client-workspace"><header class="admin-topbar client-topbar"><div class="topbar-leading">${siteBrand}${sidebarToggle()}</div>${clientNav()}<div class="header-actions">${themeButton()}${accountMarkup()}</div></header><div class="sidebar-column"><aside class="sidebar" id="workspaceSidebar">${resizeHandle()}<div class="catalog-rail-head"><h2>目录</h2></div><div id="folderTreeNav" class="folder-list"></div><div class="sidebar-bottom">${storageMarkup()}</div></aside></div><div class="sidebar-backdrop" data-action="close-sidebar" aria-hidden="true"></div><div class="workspace-body"><section class="client-page"><div class="catalog-heading"><div><h1 id="pageTitle"></h1></div><div id="pageActions" class="catalog-search"></div></div><div id="pageContent"></div></section></div>${downloadFooterMarkup({ siteBrand, clientRouting: true })}</div>`;
}

function shell() {
  app.innerHTML = isAdmin ? adminWorkspaceMarkup() : downloadWorkspaceMarkup();
  document.body.classList.remove('auth-active');
  updateSiteLinks();
  mobileSidebarOpen = false;
  syncSidebar();
  initSidebarResize($('.sidebar'));
  updateStorage();
}
function updateStorage() {
  const { usedBytes, quotaBytes } = state.user;
  for (const value of document.querySelectorAll('[data-storage-value]')) {
    value.textContent = `${formatSize(usedBytes)}/${quotaBytes ? formatSize(quotaBytes) : '不限额'}`;
  }
  for (const progress of document.querySelectorAll('[data-storage-progress]')) {
    progress.value = quotaBytes ? Math.min(100, usedBytes / quotaBytes * 100) : 0;
  }
}

async function fetchAllFiles(scope, request) {
  const files = [];
  // Keyed by path: folder entries are records, so a Set of the entries themselves would keep one
  // copy per page and slowly accumulate duplicates.
  const folders = new Map();
  let page = 0;
  while (true) {
    if (request !== pageRequest) return null;
    const result = await api(`/api/files?${new URLSearchParams({ scope, page: String(page), pageSize: '500' })}`);
    if (request !== pageRequest) return null;
    const batch = Array.isArray(result.files) ? result.files : [];
    for (const folder of Array.isArray(result.folders) ? result.folders : []) {
      if (!folders.has(folder.path)) folders.set(folder.path, folder);
    }
    files.push(...batch);
    if (!result.hasMore || !batch.length) break;
    page += 1;
  }
  return { files, folders: [...folders.values()] };
}

function selectionKey(type, value) { return `${type}:${value}`; }
function selectionMarkup(type, value, label) {
  const key = selectionKey(type, value);
  return `<input class="resource-checkbox" type="checkbox" data-selection-type="${type}" data-selection-value="${esc(value)}" aria-label="选择${esc(label)}" ${state.selectedItems.has(key) ? 'checked' : ''}>`;
}
function selectionEntries() { return [...state.selectedItems.values()]; }
function setItemSelection(input) {
  const key = selectionKey(input.dataset.selectionType, input.dataset.selectionValue);
  if (input.checked) state.selectedItems.set(key, { type: input.dataset.selectionType, value: input.dataset.selectionValue });
  else state.selectedItems.delete(key);
  if (input.dataset.selectionType === 'file') $('.file-name-button', input.closest('tr'))?.setAttribute('aria-pressed', String(input.checked));
}
function syncFileSelection() {
  const all = $('#selectAllFiles');
  if (!all) return;
  const rows = [...document.querySelectorAll('#fileRows input[data-selection-type]')];
  const checked = rows.filter(input => input.checked).length;
  all.disabled = !rows.length;
  all.checked = rows.length > 0 && checked === rows.length;
  all.indeterminate = checked > 0 && checked < rows.length;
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
  return `<button class="icon-button nav-step" type="button" data-action="${deletingFiles ? 'delete-selected-files' : 'delete-folder'}" data-folder-path="${esc(folder)}" aria-label="${label}"${disabled ? ' disabled' : ''}>${icon('trash')}</button>`;
}

function fileToolbarMarkup() {
  const primaryAction = `<button class="button button-primary file-upload-action" data-action="upload">${icon('upload')}<span>上传文件</span></button>`;
  return `<div class="file-toolbar"><label class="search">${icon('search')}<input id="searchFiles" type="search" placeholder="搜索文件" value="${esc(state.q)}" aria-label="搜索当前目录及子目录"></label><div class="file-toolbar-actions"><button class="button button-quiet" data-action="create-folder">${icon('plus')}新建文件夹</button>${primaryAction}</div></div>`;
}

function expandFolderPath(path) {
  const normalized = String(path || '');
  if (!normalized) return;
  const segments = normalized.split('/');
  let current = '';
  for (const segment of segments) {
    current = current ? `${current}/${segment}` : segment;
    state.expandedFolders.add(current);
  }
}

function treeFileMarkup(file) {
  const name = String(file?.name ?? '');
  const kind = fileKind((name.includes('.') ? name.split('.').pop() : 'FILE').slice(0, 6).toUpperCase());
  const selected = state.treeFileId === file.id;
  return `<a class="folder-link tree-file${selected ? ' selected' : ''}" href="${esc(pagePath(state.page, folderPathForFile(file)))}" data-route data-tree-file="${esc(file.id)}" data-kind="${kind}"${selected ? ' aria-current="true"' : ''} title="${esc(name)}">${icon(`file-${kind}`)}<span>${esc(name)}</span></a>`;
}

function folderChildrenMarkup(node) {
  return `<div class="folder-children">${node.children.map(folderNodeMarkup).join('')}${node.files.map(treeFileMarkup).join('')}</div>`;
}

function folderNodeMarkup(node) {
  const hasChildren = node.children.length > 0 || node.files.length > 0;
  const expanded = state.expandedFolders.has(node.path);
  const selected = !state.treeFileId && state.folder === node.path;
  const toggle = hasChildren
    ? `<button class="folder-toggle ${expanded ? 'expanded' : ''}" type="button" data-action="toggle-folder" data-folder-toggle="${esc(node.path)}" aria-label="${expanded ? '收起' : '展开'} ${esc(node.name)}" aria-expanded="${expanded}">${icon('chevron')}</button>`
    : '<span class="folder-toggle-spacer" aria-hidden="true"></span>';
  const children = hasChildren && expanded
    ? folderChildrenMarkup(node)
    : '';
  return `<div class="folder-tree-node"><div class="folder-tree-row">${toggle}<a class="folder-link ${selected ? 'selected' : ''}" href="${esc(pagePath(state.page, node.path))}" data-route data-tree-folder data-folder="${esc(node.path)}" aria-current="${selected ? 'page' : 'false'}" title="${esc(node.path)}">${icon('folder')}<span>${esc(node.name)}</span></a></div>${children}</div>`;
}

function setTreeFolderExpanded(row, expanded) {
  const toggle = $('.folder-toggle', row);
  if (!toggle || toggle.getAttribute('aria-expanded') === String(expanded)) return;
  const path = toggle.dataset.folderToggle;
  const node = getCatalogNode(state.catalog, path);
  if (!node) return;
  toggle.classList.toggle('expanded', expanded);
  toggle.setAttribute('aria-expanded', String(expanded));
  toggle.setAttribute('aria-label', `${expanded ? '收起' : '展开'} ${node.name}`);
  // Keep the clicked row in place so it can receive the second click of a double-click.
  if (expanded) {
    state.expandedFolders.add(path);
    row.insertAdjacentHTML('afterend', folderChildrenMarkup(node));
  } else {
    state.expandedFolders.delete(path);
    row.nextElementSibling?.remove();
  }
}

function renderFolderTree() {
  const tree = $('#folderTreeNav');
  if (!tree || !state.catalog) return;
  if (state.treeFileId && !getCatalogNode(state.catalog, currentFolderPath())?.files.some(file => file.id === state.treeFileId)) state.treeFileId = '';
  const scrollTop = tree.scrollTop;
  tree.innerHTML = `${state.catalog.children.map(folderNodeMarkup).join('')}${state.catalog.files.map(treeFileMarkup).join('')}`;
  tree.scrollTop = scrollTop;
  const selected = $('.folder-link.selected', tree);
  if (!selected) return;
  let top = 0;
  for (let item = selected; item && item !== tree; item = item.offsetParent) top += item.offsetTop;
  const bottom = top + selected.offsetHeight;
  if (top < tree.scrollTop) tree.scrollTop = top;
  else if (bottom > tree.scrollTop + tree.clientHeight) tree.scrollTop = bottom - tree.clientHeight;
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

function goFolder(folder) {
  navigate(pagePath(state.page, folder === '__root__' ? '' : folder));
}

function folderHistoryAvailable(offset) {
  const nav = window.navigation;
  if (nav) {
    const entry = nav.entries()[nav.currentEntry.index + offset];
    if (!entry?.url) return false;
    const pathname = new URL(entry.url).pathname;
    const root = pagePaths[state.page];
    return pathname === root || pathname.startsWith(root + '/');
  }
  const index = history.state?.folderIndex;
  if (!Number.isInteger(index)) return false;
  return offset < 0 ? index > 0 : index < folderHistoryEnd;
}

const navButton = (action, iconName, label, disabled) =>
  `<button class="icon-button nav-step" type="button" data-action="${action}" aria-label="${label}"${disabled ? ' disabled' : ''}>${icon(iconName)}</button>`;

function pathNavMarkup() {
  return `<div class="path-nav" role="group" aria-label="文件夹导航">${navButton('folder-back', 'arrow-left', '后退', !folderHistoryAvailable(-1))}${navButton('folder-forward', 'arrow-right', '前进', !folderHistoryAvailable(1))}${navButton('folder-up', 'level-up', '返回上一级', !currentFolderPath())}${folderDeleteMarkup()}${navButton('refresh', 'refresh', '刷新文件')}</div>`;
}

function filePathMarkup() {
  return `<div class="path-bar"><div id="pathNav"></div><input id="folderPath" class="folder-path" type="text" aria-label="当前位置，可输入文件夹路径后回车跳转" autocomplete="off" spellcheck="false" placeholder="根目录"><div id="pathActions"></div></div>`;
}

function pathActionsMarkup() {
  return `<div class="path-actions" role="group" aria-label="文件操作"><button class="button button-quiet button-sm" type="button" aria-label="剪切" data-action="cut"${state.selectedItems.size ? '' : ' disabled'}>${icon('cut')}<span>剪切</span></button><button class="button button-quiet button-sm" type="button" aria-label="粘贴" data-action="paste"${state.cutItems.length || state.copyFileId ? '' : ' disabled'}>${icon('paste')}<span>粘贴</span></button></div>`;
}

/** Re-render just the buttons after navigation so disabled states stay accurate, and keep the
 *  editable path in step with the folder the view actually shows. */
function renderPathNav() {
  const host = $('#pathNav');
  if (host) host.innerHTML = pathNavMarkup();
  const actions = $('#pathActions');
  if (actions) actions.innerHTML = pathActionsMarkup();
  const path = $('#folderPath');
  if (path && document.activeElement !== path) path.value = formatFolderPath(currentFolderPath());
}

/** Enter or blur opens the typed directory. Escape restores the current path. */
function wireFolderPathInput() {
  const input = $('#folderPath');
  if (!input) return;
  const sync = () => { input.value = formatFolderPath(currentFolderPath()); };
  const submit = () => {
    const value = parseFolderPath(input.value);
    if (value === currentFolderPath()) { sync(); return; }
    if (!state.catalog || !getCatalogNode(state.catalog, value)) { toast('文件夹不存在', true); sync(); return; }
    input.value = formatFolderPath(value);
    goFolder(value);
  };
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter') { event.preventDefault(); submit(); }
    else if (event.key === 'Escape') { event.preventDefault(); sync(); input.blur(); }
  });
  input.addEventListener('blur', submit);
}

function showMissingFolder() {
  $('#pageContent').innerHTML = `<div class="empty-state">${icon('folder')}<h2>找不到目录</h2><p>目录可能已移动、删除，或你没有访问权限。</p><a class="button" href="${pagePaths[state.page]}" data-route>返回文件根目录</a></div>`;
}

function settingsMarkup(page, content) {
  const back = isAdmin ? pagePaths.overview : pagePaths.all;
  const links = settingsPages.map(key => `<a class="nav-item ${key === page ? 'active' : ''}" href="${pagePaths[key]}" data-route ${key === page ? 'aria-current="page"' : ''}>${titles[key]}</a>`).join('');
  return `<div class="settings-layout"><div class="settings-menu"><a class="text-link" href="${back}" data-route>${icon('arrow-left')}${isAdmin ? '返回管理后台' : '返回文件'}</a><nav class="settings-nav" aria-label="个人中心">${links}</nav><button class="button button-quiet settings-logout" type="button" data-action="logout">${icon('logout')}退出登录</button></div><section class="settings-panel">${content}</section></div>`;
}

const currentPasswordField = '<label class="field"><span>当前密码</span><input name="currentPassword" type="password" autocomplete="current-password" maxlength="128" required></label>';

function passwordVerificationMarkup(page) {
  const label = page === 'mfa' && state.user.mfaEnabled ? '验证身份并重置' : page === 'mfa' ? '验证身份并设置' : '验证身份';
  return `<form id="settingsIdentityForm" class="settings-form" data-purpose="${page}">${currentPasswordField}<button class="button button-primary" type="submit">${label}</button></form>`;
}

async function renderSettings(page, request) {
  let content;
  if (page === 'settings') {
    content = `<h2>账号资料</h2><div class="settings-profile"><span class="avatar">${esc(state.user.username.slice(0, 1).toUpperCase())}</span><div><strong>${esc(state.user.username)}</strong><p class="muted">${roles[state.user.role] || '普通用户'}</p></div></div>`;
  } else if (page === 'passkeys') {
    const { passkeys } = await api('/api/passkeys');
    content = passkeysMarkup(passkeys, esc);
  } else {
    content = `<h2>${page === 'mfa' ? '验证器应用' : '验证当前密码'}</h2>${page === 'mfa' ? `<p class="muted">${state.user.mfaEnabled ? '已启用两步验证' : '尚未启用两步验证'}</p>` : ''}${passwordVerificationMarkup(page)}`;
  }
  if (request !== pageRequest) return;
  $('#pageContent').innerHTML = settingsMarkup(page, content);
  updateStorage();
}

async function loadPage() {
  const request = ++pageRequest;
  adminUI?.closeRequestLogStream?.();
  if (!state.user || !$('#pageContent')) return;
  const page = state.page;
  $('.admin-workspace').classList.toggle('file-list-open', filePage(page));
  identityVerification = '';
  const settings = settingsPages.includes(page);
  syncSidebar();
  if ($('#folderTreeNav') && !filePage(page)) $('#folderTreeNav').innerHTML = '';
  for (const account of document.querySelectorAll('.account[data-route]')) {
    account.toggleAttribute('aria-current', settings);
    if (settings) account.setAttribute('aria-current', 'location');
  }
  const isRequestLog = page === 'requests' || page === 'errors';
  for (const nav of document.querySelectorAll('[data-page]')) {
    const isLogParent = isRequestLog && nav.dataset.page === 'requests';
    const active = nav.dataset.page === page || isLogParent;
    nav.classList.toggle('active', active);
    nav.setAttribute('aria-current', isLogParent ? 'location' : active ? 'page' : 'false');
  }
  const requestLogNav = $('.request-log-nav');
  if (requestLogNav) {
    requestLogNav.hidden = !isRequestLog;
    for (const link of requestLogNav.querySelectorAll('[data-request-log-page]')) {
      link.setAttribute('aria-current', link.dataset.requestLogPage === page ? 'page' : 'false');
    }
  }
  const title = isAdmin && page === 'all' ? '文件管理' : titles[page];
  document.title = `${title} · DeerDrive`;
  $('#pageTitle').textContent = isRequestLog ? '请求日志' : title;
  const pageActions = $('#pageActions');
  pageActions.classList.toggle('catalog-search', filePage(page));
  const logControl = $('[data-log-user], [data-log-date]', pageActions);
  if ((logControl?.dataset.logUser || logControl?.dataset.logDate) !== page) pageActions.innerHTML = isAdmin && !settings
    ? page === 'users' ? `<button class="button button-primary" data-action="new-user">${icon('plus')}添加用户</button>` : page === 'invites' ? `<button class="button button-primary" data-action="new-invite">${icon('plus')}生成邀请码</button>` : filePage(page) || isRequestLog ? '' : `<button class="button button-quiet" data-action="refresh">${icon('refresh')}刷新</button>`
    : '';
  $('#pageContent').innerHTML = '<div class="loading-line" role="status" aria-label="正在加载"><span></span><span></span><span></span></div>';
  try {
    if (settings) { await renderSettings(page, request); return; }
    if (isAdmin && ['overview', 'users', 'invites', 'logs', 'requests', 'errors'].includes(page)) {
      const content = await adminUI.render(page, () => request === pageRequest);
      if (request !== pageRequest) return;
      $('#pageContent').innerHTML = content; return;
    }
    const [fileResult, me] = await Promise.all([fetchAllFiles(page, request), api('/api/me')]);
    if (request !== pageRequest || !fileResult) return;
    state.files = fileResult.files; state.folders = fileResult.folders || []; state.me = me; state.user = me.user;
    state.catalog = buildCatalog(state.files, state.folders);
    if (state.folder === null || !getCatalogNode(state.catalog, currentFolderPath())) {
      $('#pageActions').innerHTML = '';
      renderFolderTree();
      showMissingFolder(); return;
    }
    const fileList = '<div class="file-list-frame"><div id="filesResult"></div></div>';
    $('#pageContent').innerHTML = `<section class="catalog-results">${filePathMarkup()}${fileList}</section>`;
    pageActions.innerHTML = fileToolbarMarkup();
    wireFolderPathInput();
    updateStorage(); renderFolderTree(); renderFiles();
  } catch (error) {
    if (request === pageRequest && $('#pageContent')) $('#pageContent').innerHTML = `<div class="empty-state">${icon('alert')}<h2>暂时无法加载</h2><p>${esc(error.message)}</p><button class="button" data-action="refresh">重新加载</button></div>`;
  }
}

function fileActionsMarkup(file) {
  return `<a class="download-button" data-download-id="${esc(file.id)}" href="/api/files/${encodeURIComponent(file.id)}/download" aria-label="下载 ${esc(file.name)}"><span>下载</span></a><button class="icon-button" type="button" data-action="file-more" data-id="${esc(file.id)}" aria-label="${esc(file.name)} 的更多选项" aria-controls="fileActionsMenu" aria-expanded="false">${icon('more')}</button>`;
}

let fileMenuScrollTop;
let fileMenuTrigger;

function showFileMenu(button) {
  const file = state.files.find(item => item.id === button.dataset.id);
  if (!file) return;
  const canEdit = isAdmin || file.ownerId === state.user.id;
  const item = (action, label, glyph, disabled = false) => `<button type="button" data-action="${action}" data-id="${esc(file.id)}"${disabled ? ' disabled' : ''}>${icon(glyph)}${label}</button>`;
  showActionMenu(button, `${item('copy-file', '复制', 'copy')}${item('cut-file', '剪切', 'cut')}${item('edit-file-visibility', '编辑权限', 'lock', !canEdit)}${item('rename-file', '重命名', 'file', !canEdit)}<a href="${filePath(file.id)}" data-route>${icon('document')}属性</a>${item('share-file', '分享', 'share', !canEdit)}${item('delete-file', '删除', 'trash', !canEdit)}`, '文件操作');
}

function showActionMenu(button, markup, label) {
  let menu = $('#fileActionsMenu');
  if (!menu) {
    menu = document.createElement('div');
    menu.id = 'fileActionsMenu';
    menu.className = 'file-menu';
    menu.setAttribute('popover', 'manual');
    menu.setAttribute('role', 'group');
    menu.addEventListener('toggle', event => {
      if (event.newState !== 'closed') return;
      $('.admin-workspace')?.style.removeProperty('--file-menu-space');
      fileMenuScrollTop = undefined;
      fileMenuTrigger?.setAttribute('aria-expanded', 'false');
      fileMenuTrigger = undefined;
    });
    document.body.append(menu);
  }
  if (menu.matches(':popover-open') && fileMenuTrigger === button) { menu.hidePopover(); return; }
  menu.hidePopover();
  fileMenuTrigger?.setAttribute('aria-expanded', 'false');
  fileMenuTrigger = button;
  button.setAttribute('aria-expanded', 'true');
  menu.setAttribute('aria-label', label);
  menu.innerHTML = markup;
  menu.showPopover({ source: button });
  let anchor = button.getBoundingClientRect();
  const workspace = button.closest('.file-list-open');
  const extra = Math.ceil(anchor.bottom + 12 + menu.offsetHeight - window.innerHeight);
  if (workspace && extra > 0) {
    const space = Number.parseFloat(workspace.style.getPropertyValue('--file-menu-space')) || 0;
    workspace.style.setProperty('--file-menu-space', `${space + extra}px`);
    workspace.scrollTop += extra;
    anchor = button.getBoundingClientRect();
  }
  fileMenuScrollTop = workspace?.scrollTop;
  menu.style.left = `${Math.max(8, anchor.right - menu.offsetWidth)}px`;
  const below = anchor.bottom + 4;
  const top = below + menu.offsetHeight <= window.innerHeight ? below : anchor.top - menu.offsetHeight - 4;
  menu.style.top = `${Math.max(8, top)}px`;
  $('button', menu)?.focus({ preventScroll: true });
}

function fileOperationHeading(dialogId, titleId, title, name = '') {
  return `<div class="modal-head"><h2 id="${titleId}" class="break-word">${esc(name ? `${title} ${name}` : title)}</h2><button type="button" class="icon-button" data-action="close-dialog" data-dialog="${dialogId}" aria-label="关闭${title}">${icon('close')}</button></div>`;
}

function openFileShare(file) {
  $('#fileShareDialog')?.remove();
  const dialog = document.createElement('dialog');
  dialog.id = 'fileShareDialog';
  dialog.className = 'modal modal-compact file-operation-modal';
  dialog.setAttribute('aria-labelledby', 'fileShareTitle');
  const limit = state.me?.limits?.linkTtlMs ?? 30 * 60 * 1000;
  const durations = [5 * 60 * 1000, 15 * 60 * 1000].filter(duration => duration < limit).concat(limit);
  const formatDuration = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });
  const options = durations.map(duration => {
    const minutes = duration % 60000 === 0;
    const label = formatDuration.format(duration / (minutes ? 60000 : 1000)) + (minutes ? ' 分钟' : ' 秒');
    return `<option value="${duration}"${duration === limit ? ' selected' : ''}>${label}</option>`;
  }).join('');
  dialog.innerHTML = `${fileOperationHeading(dialog.id, 'fileShareTitle', '分享', file.name)}<div class="modal-body"><label class="field file-operation-field"><span>链接有效期：</span><select id="shareLinkDuration">${options}</select></label><p class="muted">持有链接的人可在有效期内下载此文件。</p><div id="linkResult"></div><div class="modal-actions"><button type="button" class="button button-primary" data-action="make-link" data-id="${esc(file.id)}">${icon('link')}生成链接</button><button type="button" class="button button-quiet" data-action="revoke-link" data-id="${esc(file.id)}">撤销链接</button></div></div>`;
  document.body.append(dialog);
  dialog.showModal();
}

function openFileEditor(file, rename) {
  let dialog = $('#fileEditDialog');
  if (!dialog) {
    dialog = document.createElement('dialog');
    dialog.id = 'fileEditDialog';
    dialog.className = 'modal modal-compact file-operation-modal';
    dialog.setAttribute('aria-labelledby', 'fileEditTitle');
    document.body.append(dialog);
  }
  const title = rename ? '重命名' : '编辑权限';
  const field = rename
    ? `<label class="field file-operation-field"><span>更新文件名为：</span><input name="name" value="${esc(file.name)}" maxlength="240" required autofocus></label>`
    : `<label class="field file-operation-field"><span>文件权限：</span><select name="visibility" autofocus><option value="public"${file.visibility === 'public' ? ' selected' : ''}>公开</option><option value="private"${file.visibility === 'private' ? ' selected' : ''}>私有</option></select></label>`;
  dialog.innerHTML = `${fileOperationHeading(dialog.id, 'fileEditTitle', title, file.name)}<form class="modal-body" id="fileEditForm">${field}<p class="form-error" role="alert"></p><div class="modal-actions"><button type="submit" class="button button-primary">保存</button></div></form>`;
  bindFileEdit($('#fileEditForm', dialog), file, rename ? 'name' : 'visibility', dialog);
  openDialog('fileEditDialog');
}

function bindFileEdit(form, file, field, dialog) {
  trackFormChanges(form);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const submit = $('button[type=submit]', form);
    if (submit.disabled) return;
    const errorMessage = $('.form-error', form);
    if (errorMessage) errorMessage.textContent = '';
    setFormSaving(form, true);
    try {
      await api(`/api/files/${encodeURIComponent(file.id)}/${field}`, {
        method: 'PATCH', body: Object.fromEntries(new FormData(form)),
      });
      if (form.isConnected && dialog.open) dialog.close();
      if (filePage(state.page)) await loadPage();
      toast(field === 'name' ? '文件已重命名' : '文件权限已更新');
    } catch (error) {
      if (errorMessage) errorMessage.textContent = error.message;
      else toast(error.message, true);
    } finally {
      setFormSaving(form, false);
    }
  });
}

function stageFileClipboard(entries, copyFileId = '') {
  state.cutItems = entries;
  state.copyFileId = copyFileId;
  clearSelection();
  renderFiles();
  toast(copyFileId ? '已复制文件，请选择目标目录后粘贴' : `已剪切 ${entries.length} 项，请选择目标目录后粘贴`);
}

function fileTableMarkup() {
  const sortHeader = (key, label) => `<th scope="col"><button class="file-sort-button" type="button" data-file-sort="${key}">${label}<span aria-hidden="true"></span></button></th>`;
  return `<table class="file-table" aria-label="文件列表"><colgroup><col class="file-select-column"><col class="file-name-column"><col><col class="file-size-column"><col class="file-date-column"><col class="file-actions-column"></colgroup><thead><tr><th scope="col"><input id="selectAllFiles" class="resource-checkbox" type="checkbox" aria-label="全选当前列表"></th>${sortHeader('name', '文件名')}<th scope="col">作者</th>${sortHeader('size', '文件大小')}${sortHeader('modifiedAt', '修改时间')}<th scope="col" class="file-actions-heading">操作</th></tr></thead><tbody id="fileRows"></tbody></table><div id="emptyFileList" class="empty-state" hidden></div>`;
}

function fileDateMarkup(createdAt) {
  if (!createdAt) return '—';
  const [day, time] = date(createdAt).split(' ');
  return `<time datetime="${esc(createdAt)}">${esc(day)}${time ? ` <span>${esc(time)}</span>` : ''}</time>`;
}

function folderRowMarkup(node) {
  return `<tr><td>${selectionMarkup('folder', node.path, node.name)}</td><td><a class="folder-item-main" href="${esc(pagePath(state.page, node.path))}" data-route data-folder="${esc(node.path)}" title="打开 ${esc(node.path)}"><span class="folder-item-icon">${icon('folder')}</span><span class="file-list-name"><strong>${esc(node.name)}</strong></span></a></td><td class="file-table-author">${esc(node.ownerName || '未知')}</td><td class="file-table-size"></td><td class="file-table-date"></td><td></td></tr>`;
}

function fileRowMarkup(file) {
  const name = String(file?.name ?? '');
  const ext = (name.includes('.') ? name.split('.').pop() : 'FILE').slice(0, 6).toUpperCase();
  const badge = `<span class="pill">${icon(file.visibility === 'public' ? 'share' : 'lock')}${file.visibility === 'public' ? '公开' : '私有'}</span>`;
  const kind = fileKind(ext);
  const selected = state.selectedItems.has(selectionKey('file', file.id));
  return `<tr class="file-table-row"><td>${selectionMarkup('file', file.id, name)}</td><td><div class="file-list-main"><span class="resource-icon" data-kind="${kind}">${icon(`file-${kind}`)}</span><div class="file-list-name"><button class="file-name-button" type="button" aria-pressed="${selected}">${esc(name)}</button></div></div></td><td class="file-table-author">${esc(file.ownerName || '未知')}</td><td class="file-table-size">${formatSize(file.size)}</td><td class="file-table-date">${fileDateMarkup(file.modifiedAt || file.createdAt)}</td><td><div class="file-list-actions">${badge}${fileActionsMarkup(file)}</div></td></tr>`;
}

function renderFiles() {
  $('#fileActionsMenu')?.hidePopover();
  const result = $('#filesResult');
  if (!result) return;
  const node = getCatalogNode(state.catalog, currentFolderPath());
  if (!node) return;
  const query = state.q.trim();
  const { key, descending } = state.fileSort;
  const files = sortFileList(searchCatalogFiles(state.files, node.path, query), key, descending);
  const folders = query ? [] : sortFileList(childFolders(state.catalog, node.path), 'name', key === 'name' && descending);
  if (state.selectedItems.size) {
    const visible = new Set([...folders.map(folder => selectionKey('folder', folder.path)), ...files.map(file => selectionKey('file', file.id))]);
    for (const selected of state.selectedItems.keys()) {
      if (!visible.has(selected)) state.selectedItems.delete(selected);
    }
  }
  if (!$('#fileRows', result)) result.innerHTML = fileTableMarkup();
  for (const button of result.querySelectorAll('[data-file-sort]')) {
    const header = button.closest('th');
    const active = button.dataset.fileSort === key;
    if (active) header.setAttribute('aria-sort', descending ? 'descending' : 'ascending');
    else header.removeAttribute('aria-sort');
    $('span', button).textContent = active ? (descending ? '↓' : '↑') : '↕';
  }

  const items = [...folders.map(folderRowMarkup), ...files.map(fileRowMarkup)];
  const empty = $('#emptyFileList', result);
  empty.hidden = items.length > 0;
  if (!items.length) {
    const heading = query ? '没有找到匹配文件' : node.path ? '当前目录为空' : '这里还没有文件';
    const scope = node.path ? `在“${esc(node.path)}”及其子目录中` : '在全部目录中';
    const detail = query ? `${scope}没有找到“${esc(query)}”的匹配项。` : '点击上方的上传文件，添加第一份资料。';
    empty.innerHTML = `${icon(query ? 'search' : 'folder')}<h2>${heading}</h2><p>${detail}</p>`;
  }
  $('#fileRows', result).innerHTML = items.join('');
  refreshDownloads();
  syncFileSelection();
}

function showFileListStart() {
  const workspace = $('.file-list-open');
  const frame = $('.file-list-frame');
  if (!workspace || !frame) return;
  const offset = frame.getBoundingClientRect().top - workspace.getBoundingClientRect().top;
  if (offset < 0) workspace.scrollTop += offset;
}

const originalFormValues = new WeakMap();

function setFormSaving(form, saving) {
  form.toggleAttribute('data-saving', saving);
  const submit = $('button[type=submit]', form);
  const original = originalFormValues.get(form);
  submit.disabled = saving || (original !== undefined && original === JSON.stringify([...new FormData(form)]));
}

function trackFormChanges(form, editing = true) {
  if (editing) originalFormValues.set(form, JSON.stringify([...new FormData(form)]));
  else originalFormValues.delete(form);
  setFormSaving(form, false);
}

function updateSaveState(event) {
  const form = event.target.form;
  if (form && originalFormValues.has(form)) setFormSaving(form, form.hasAttribute('data-saving'));
}
document.addEventListener('input', updateSaveState);
document.addEventListener('change', updateSaveState);

function openDialog(id) { $(`#${id}`).showModal(); }
function cancelUpload() {
  if (!state.uploading || state.cancelled) return;
  state.cancelled = true;
  $('#uploadForm [data-upload-cancel]').disabled = true;
  state.xhr?.abort();
}

function closeDialog(id) {
  if (id === 'uploadDialog') cancelUpload();
  if (id === 'confirmDialog' && $('#confirmDialogSubmit')) $('#confirmDialogSubmit').dataset.action = 'confirm-delete';
  $(`#${id}`).close();
}

function uploadDefaultDestination() {
  const folder = currentFolderPath();
  return folder && folder !== state.user?.username ? `folder:${encodeURIComponent(folder)}` : 'personal';
}

function uploadTarget() {
  const selected = $('#uploadDialog')?.open ? $('#uploadDestination').value : uploadDefaultDestination();
  if (selected === 'root') return { folder: '', root: true };
  if (selected?.startsWith('folder:')) return { folder: decodeURIComponent(selected.slice(7)), root: false };
  return { folder: state.user?.username || '', root: false };
}

function uploadDestinationLabel() {
  const target = uploadTarget();
  return target.root ? '根目录' : formatFolderPath(target.folder);
}

function appendPendingUploads(files) {
  if (state.uploading || !files.length) return;
  state.pendingUploads.push(...files);
  setUploadSubmitMode(false);
  renderSelectedUploads(state.pendingUploads);
}

function renderSelectedUploads(files) {
  syncUploadDestinationNote();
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

function syncUploadDestinationNote() {
  const note = $('#uploadDestinationNote');
  const show = !state.uploading && !state.uploadComplete && currentFolderPath() === ROOT_FOLDER && $('#uploadDestination').value === 'personal';
  note.hidden = !show;
  const submit = $('#uploadForm [data-upload-submit]');
  if (show) submit.setAttribute('aria-describedby', note.id);
  else submit.removeAttribute('aria-describedby');
}

function setUploadSubmitMode(complete) {
  state.uploadComplete = Boolean(complete);
  const button = $('#uploadForm [data-upload-submit]');
  if (!button) return;
  const label = $('span', button);
  if (label) label.textContent = complete ? '上传完成' : '开始上传';
  button.setAttribute('aria-label', complete ? '上传完成，关闭并返回文件列表' : '开始上传');
  syncUploadDestinationNote();
}

function openUploadDialog(files = []) {
  if (state.uploading) { openDialog('uploadDialog'); return; }
  if (!state.pendingUploads.length) {
    const form = $('#uploadForm');
    form.reset();
    $('#uploadForm [name=visibility]').value = 'public';
    const folders = [...new Set([...state.folders.map(folder => folder.path), currentFolderPath()].filter(Boolean))].sort((a, b) => a.localeCompare(b, 'zh-CN'));
    $('#uploadDestination').innerHTML = `<option value="personal">我的文件夹（${esc(state.user?.username || '')}）</option><option value="root">根目录</option>${folders.filter(folder => folder !== state.user?.username).map(folder => `<option value="folder:${encodeURIComponent(folder)}">${esc(formatFolderPath(folder))}</option>`).join('')}`;
    $('#uploadDestination').value = uploadDefaultDestination();
  }
  setUploadSubmitMode(false);
  openDialog('uploadDialog');
  if (files.length) appendPendingUploads(files);
  else renderSelectedUploads(state.pendingUploads);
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
  if (!state.user || state.fileId || !filePage(state.page) || !$('#filesResult') || state.uploading) return false;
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
let pendingUserId = null;
let pendingInviteIds = [];
function openFolderDialog() {
  let dialog = $('#folderDialog');
  if (!dialog) {
    dialog = document.createElement('dialog');
    dialog.id = 'folderDialog'; dialog.className = 'modal modal-compact file-operation-modal';
    dialog.setAttribute('aria-labelledby', 'folderDialogTitle'); document.body.append(dialog);
  }
  const parent = currentFolderPath();
  const parentPrefix = parent ? formatFolderPath(parent).slice(1) + '\\' : '';
  dialog.innerHTML = `${fileOperationHeading(dialog.id, 'folderDialogTitle', '新建文件夹')}<form id="folderForm" class="modal-body"><label class="field file-operation-field"><span>文件夹路径：</span><input name="path" maxlength="160" required value="${esc(parentPrefix)}" placeholder="例如：学习资料\\2026"></label><div class="modal-actions"><button class="button button-primary" type="submit">创建文件夹</button></div></form>`;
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

function dismissFileDetail() {
  const dialog = $('#fileDialog');
  if (!dialog?.open) return;
  dialog.close();
  if (filePage(history.state?.from)) {
    history.back();
    return;
  }
  const folder = folderPathForFile(state.detailFile);
  history.replaceState(null, '', pagePath('all', folder));
  applyRoute();
}

async function renderFileDetail(id) {
  const dialog = document.createElement('dialog');
  dialog.id = 'fileDialog';
  dialog.className = 'modal modal-wide file-operation-modal';
  dialog.setAttribute('aria-labelledby', 'fileDialogTitle');
  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    dismissFileDetail();
  });
  const header = fileOperationHeading(dialog.id, 'fileDialogTitle', '属性');
  dialog.innerHTML = `${header}<div class="modal-body" role="status">正在加载文件详情…</div>`;
  document.body.append(dialog);
  dialog.showModal();
  try {
    const { file } = await api(`/api/files/${id}`);
    if (!dialog.isConnected) return;
    state.detailFile = file;
    dialog.innerHTML = `${fileOperationHeading(dialog.id, 'fileDialogTitle', '属性', file.name)}<div class="modal-body"><dl class="file-details"><dt>大小</dt><dd>${formatSize(file.size)}</dd><dt>上传者</dt><dd>${esc(file.ownerName)}</dd><dt>文件权限</dt><dd>${file.visibility === 'public' ? '公开' : '私有'}</dd><dt>SHA-256</dt><dd class="hash">${esc(file.sha256)}</dd></dl></div>`;
  } catch (error) {
    if (dialog.isConnected) dialog.innerHTML = `${header}<div class="modal-body"><p role="alert">${esc(error.message)}</p></div>`;
  }
}

function confirmAction(action, message, title = '确认操作') {
  $('#confirmDialogTitle').textContent = title;
  $('#confirmDialogMessage').textContent = message;
  $('#confirmDialogSubmit').dataset.action = action;
  openDialog('confirmDialog');
}
// Belt and braces: `close` fires for every dismissal path, including Esc and a programmatic close().
$('#confirmDialog')?.addEventListener('close', () => {
  const submit = $('#confirmDialogSubmit');
  if (submit) submit.dataset.action = 'confirm-delete';
});

app.addEventListener('change', event => {
  const input = event.target;
  if (input.id === 'selectAllFiles') {
    for (const rowInput of document.querySelectorAll('#fileRows input[data-selection-type]')) {
      rowInput.checked = input.checked;
      setItemSelection(rowInput);
    }
  } else if (input.matches('#fileRows input[data-selection-type]')) {
    setItemSelection(input);
  } else return;
  syncFileSelection();
});

app.addEventListener('click', event => {
  const download = event.target.closest('a[data-download-id]');
  if (download) {
    startDownload(event, download, state.files.find(file => file.id === download.dataset.downloadId), toast, state.user.maxConnections);
    return;
  }
  const row = event.target.closest('#fileRows .file-table-row');
  if (row && !event.target.closest('input, a, button:not(.file-name-button)')) {
    $('input[data-selection-type=file]', row).click();
    return;
  }
  const button = event.target.closest('[data-file-sort]');
  if (!button) return;
  const key = button.dataset.fileSort;
  state.fileSort = { key, descending: key === state.fileSort.key && !state.fileSort.descending };
  showFileListStart();
  renderFiles();
});

app.addEventListener('scroll', event => {
  if (event.target.matches?.('.file-list-open') && event.target.scrollTop !== fileMenuScrollTop) $('#fileActionsMenu')?.hidePopover();
}, true);

app.addEventListener('input', event => {
  if (event.target?.id !== 'searchFiles') return;
  state.q = event.target.value;
  clearSelection();
  showFileListStart();
  renderFiles();
});

let lastTreeFolderClick;

document.addEventListener('click', async event => {
  const previousTreeFolderClick = lastTreeFolderClick;
  lastTreeFolderClick = undefined;
  const menu = $('#fileActionsMenu');
  if (menu?.matches(':popover-open') && !event.target.closest('#fileActionsMenu,[data-action=file-more],[data-action=user-more]')) menu.hidePopover();
  const link = event.target.closest('a[data-route]');
  if (link) {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (link.closest('.download-footer') && location.pathname === link.pathname) {
      $('.admin-workspace').scrollTop = 0;
      return;
    }
    if (link.hasAttribute('data-tree-folder') && event.detail > 0) {
      const row = link.closest('.folder-tree-row');
      const interval = event.timeStamp - (previousTreeFolderClick?.time ?? 0);
      if (previousTreeFolderClick?.link === link && interval >= 150 && interval <= 220) {
        setTreeFolderExpanded(row, true);
        navigate(link.getAttribute('href'));
        return;
      }
      lastTreeFolderClick = { link, time: event.timeStamp };
      const expanded = $('.folder-toggle', row)?.getAttribute('aria-expanded') === 'true';
      setTreeFolderExpanded(row, !expanded);
      return;
    }
    navigate(link.getAttribute('href'), link.dataset.treeFile);
    return;
  }
  const actionButton = event.target.closest('[data-action]');
  if (actionButton?.dataset.action === 'delete-folder') {
    pendingFolder = actionButton.dataset.folderPath;
    confirmAction('confirm-delete-folder', `确定删除空文件夹“${pendingFolder}”？`);
    return;
  }
  const nav = event.target.closest('[data-page]');
  if (nav) { navigate(pagePaths[nav.dataset.page]); return; }
  const button = actionButton; if (!button) return;
  const action = button.dataset.action;
  try {
    if (action === 'toggle-folder') {
      setTreeFolderExpanded(button.closest('.folder-tree-row'), button.getAttribute('aria-expanded') !== 'true');
      return;
    }
    if (action === 'theme') { window.dispatchEvent(new Event('deer-toggle-theme')); return; }
    if (action === 'close-dialog') {
      if (button.dataset.dialog === 'fileDialog') { dismissFileDetail(); return; }
      closeDialog(button.dataset.dialog); return;
    }
    if (action === 'folder-back') { history.back(); return; }
    if (action === 'folder-forward') { history.forward(); return; }
    if (action === 'folder-up') { goFolder(currentFolderPath().split('/').slice(0, -1).join('/')); return; }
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
    if (action === 'logout') {
      button.disabled = true;
      const message = '正在退出登录...';
      await transitionPage(async () => {
        await api('/api/logout', { method: 'POST' });
        resetDownloads();
        state.user = null;
        state.me = null;
        state.csrfToken = '';
        await navigateDocument(loginPath, { replace: true, message, hold: true });
      }, { message });
      return;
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
      $('#identityForm').reset(); openDialog('identityDialog'); return;
    }
    if (action === 'passkey-login') {
      button.disabled = true;
      const result = await loginPasskey(api);
      if (result.mfaRequired) await completeMfa(api, result, message => toast(message, true));
      await enter(); return;
    }
    if (action === 'toggle-sidebar' || action === 'close-sidebar') {
      if (!mobileSidebar.matches) return;
      mobileSidebarOpen = action === 'toggle-sidebar' && !mobileSidebarOpen;
      syncSidebar();
      if (action === 'close-sidebar') $('.sidebar-toggle')?.focus();
      return;
    }
    if (action === 'new-user' || action === 'edit-user') {
      menu?.hidePopover();
      adminUI?.showUser(button.dataset.id, button.dataset.field);
      return;
    }
    if (action === 'user-more' && isAdmin) {
      const items = adminUI?.userActions(button.dataset.id);
      if (items) showActionMenu(button, items, '用户操作');
      return;
    }
    if (action === 'new-invite' || action === 'edit-invite') { adminUI?.showInvite(button.dataset.id); return; }
    if (action === 'create-folder') { openFolderDialog(); return; }
    if (action === 'file-more') { showFileMenu(button); return; }
    if (['copy-file', 'cut-file', 'edit-file-visibility', 'rename-file'].includes(action)) {
      $('#fileActionsMenu').hidePopover();
      const file = state.files.find(item => item.id === button.dataset.id);
      if (!file) return;
      if (action === 'copy-file') stageFileClipboard([], file.id);
      else if (action === 'cut-file') stageFileClipboard([{ type: 'file', value: file.id }]);
      else openFileEditor(file, action === 'rename-file');
      return;
    }
    if (action === 'cut') {
      const entries = selectionEntries();
      if (!entries.length) { toast('请先选择要剪切的文件或文件夹', true); return; }
      stageFileClipboard(entries); return;
    }
    if (action === 'paste') {
      if (state.copyFileId) {
        const id = state.copyFileId;
        await api(`/api/files/${encodeURIComponent(id)}/copy`, { method: 'POST', body: { destination: currentFolderPath() } });
        if (state.copyFileId === id) state.copyFileId = '';
        toast('已粘贴 1 个文件'); await loadPage(); return;
      }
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
    if (action === 'share-file' || action === 'delete-file') {
      $('#fileActionsMenu')?.hidePopover();
      const file = state.files.find(item => item.id === button.dataset.id);
      if (!file) return;
      if (action === 'share-file') { openFileShare(file); return; }
      pendingDelete = file.id;
      confirmAction('confirm-delete', '文件将永久移除，相关下载链接也会失效。', `删除 ${file.name}`);
      return;
    }
    if (action === 'delete-selected-files') {
      pendingFileIds = selectionEntries().map(item => item.value);
      confirmAction('confirm-delete-selected-files', `确定删除选中的 ${pendingFileIds.length} 个文件？文件将永久移除，相关下载链接也会失效。`);
      return;
    }
    if (action === 'delete-user' && isAdmin) {
      menu?.hidePopover();
      const target = state.users.find(user => user.id === button.dataset.id);
      if (!target || target.id === state.user.id) return;
      pendingUserId = target.id;
      confirmAction('confirm-delete-users', '账号及临时链接将永久移除，上传文件会保留并转移给当前管理员。', `删除 ${target.username}`);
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
      const id = pendingDelete;
      await api(`/api/files/${id}`, { method: 'DELETE' });
      closeDialog('confirmDialog');
      pendingDelete = null;
      if (filePage(state.page)) await loadPage();
      toast('文件已删除');
      return;
    }
    if (action === 'confirm-delete-selected-files') {
      let deleted = 0;
      for (const id of pendingFileIds) {
        try { await api(`/api/files/${id}`, { method: 'DELETE' }); deleted++; }
        catch (error) { closeDialog('confirmDialog'); clearSelection(); await loadPage(); toast(`已删除 ${deleted} 个文件；${error.message}`, true); return; }
      }
      closeDialog('confirmDialog'); pendingFileIds = []; clearSelection(); await loadPage(); toast(`已删除 ${deleted} 个文件`);
    }
    if (action === 'confirm-delete-users' && isAdmin && pendingUserId) {
      await api('/api/admin/users', { method: 'DELETE', body: { ids: [pendingUserId] } });
      closeDialog('confirmDialog'); $('#confirmDialogSubmit').dataset.action = 'confirm-delete'; pendingUserId = null;
      toast('用户已删除'); await loadPage();
    }
    if (action === 'confirm-delete-invites') {
      await api('/api/admin/invites', { method: 'DELETE', body: { ids: pendingInviteIds } });
      closeDialog('confirmDialog'); $('#confirmDialogSubmit').dataset.action = 'confirm-delete'; pendingInviteIds = [];
      toast('邀请码已删除'); await loadPage();
    }
    if (action === 'confirm-delete-folder') {
      const deleted = pendingFolder;
      await api(`/api/folders/${encodeURIComponent(deleted)}`, { method: 'DELETE' });
      closeDialog('confirmDialog'); pendingFolder = '';
      if (filePage(state.page) && currentFolderPath() === deleted) {
        const parent = deleted.split('/').slice(0, -1).join('/');
        history.replaceState(history.state, '', pagePath(state.page, parent));
        state.folder = isAdmin && !parent ? '__root__' : parent;
      }
      toast('空文件夹已删除'); await loadPage();
    }
    if (action === 'make-link') {
      const dialog = button.closest('#fileShareDialog');
      const expiresInMs = Number($('#shareLinkDuration', dialog).value);
      const result = await api(`/api/files/${button.dataset.id}/link`, { method: 'POST', body: { expiresInMs } });
      if (!button.isConnected || !dialog.open) return;
      result.url = new URL(result.url, new URL(publicUrl, location.origin)).href;
      $('#linkResult').innerHTML = `<label class="field"><span>有效至 ${date(result.expiresAt)}</span><input id="downloadLink" value="${esc(new URL(result.url, location.origin).href)}" readonly></label><button class="button button-quiet button-sm" data-action="copy-link">${icon('copy')}复制链接</button>`;
      button.innerHTML = `${icon('link')}重新生成`;
    }
    if (action === 'copy-link') {
      try { await navigator.clipboard.writeText($('#downloadLink').value); toast('下载链接已复制'); }
      catch { $('#downloadLink').focus(); $('#downloadLink').select(); toast('请按 Ctrl+C 复制选中的链接'); }
    }
    if (action === 'revoke-link') {
      await api(`/api/files/${button.dataset.id}/links`, { method: 'DELETE' });
      if (button.isConnected && button.closest('dialog')?.open) {
        $('#linkResult').innerHTML = '';
        $('[data-action="make-link"]', button.closest('dialog')).innerHTML = `${icon('link')}生成链接`;
        toast('下载链接已撤销');
      }
    }
  } catch (error) { toast(error.message, true); }
  finally { button.disabled = false; }
});

document.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || document.querySelector('dialog[open]')) return;
  const download = event.target.closest?.('[data-download-id][aria-busy=true]');
  if (download) {
    cancelDownload(download.dataset.downloadId);
    return;
  }
  const menu = $('#fileActionsMenu');
  if (menu?.matches(':popover-open')) {
    event.preventDefault();
    fileMenuTrigger?.focus({ preventScroll: true });
    menu.hidePopover();
    return;
  }
  if (!mobileSidebarOpen) return;
  mobileSidebarOpen = false;
  syncSidebar();
  $('.sidebar-toggle')?.focus();
});

window.addEventListener('popstate', () => {
  if (state.user && $('#pageContent')) void applyRoute();
});

app.addEventListener('submit', async event => {
  const form = event.target;
  if (!['settingsIdentityForm', 'passwordForm'].includes(form.id)) return;
  event.preventDefault();
  const request = pageRequest;
  const button = $('button[type=submit]', form);
  if (button.disabled) return;
  setFormSaving(form, true);
  try {
    if (form.id === 'passwordForm') {
      const { newPassword, confirmPassword } = Object.fromEntries(new FormData(form));
      if (newPassword !== confirmPassword) { toast('两次输入的新密码不一致', true); return; }
      const verification = identityVerification;
      identityVerification = '';
      try {
        await api('/api/password', { method: 'POST', body: { verification, newPassword, confirmPassword } });
        toast('密码已更新，其他会话和下载链接已失效');
      } finally {
        if (request === pageRequest && form.isConnected) await renderSettings('password', request);
      }
      return;
    }
    const action = form.dataset.purpose;
    const { verification } = await api('/api/identity/verify', {
      method: 'POST', body: { currentPassword: form.elements.currentPassword.value, action },
    });
    if (request !== pageRequest || !form.isConnected) return;
    form.reset();
    if (action === 'password') {
      identityVerification = verification;
      $('.settings-panel').innerHTML = `<h2>设置新密码</h2><form id="passwordForm" class="settings-form auth-form">
        ${registerField('newPassword', '新密码', newPasswordAttributes, '', '至少 8 个字符，包含字母和数字。')}
        ${registerField('confirmPassword', '再次输入新密码', newPasswordAttributes)}
        <button class="button button-primary auth-submit" type="submit">保存新密码</button></form>`;
      const passwordForm = $('#passwordForm');
      trackFormChanges(passwordForm);
      $('input', passwordForm).focus();
      return;
    }
    const challenge = await api('/api/mfa/reset', { method: 'POST', body: { verification } });
    if (request !== pageRequest) return;
    await resetMfa(api, challenge, message => toast(message, true));
    state.user.mfaEnabled = true;
    toast('两步验证已绑定，其他会话和临时链接已失效');
    if (request === pageRequest) await renderSettings('mfa', request);
  } catch (error) {
    if (error.message !== '已取消验证') toast(error.message, true);
  } finally { setFormSaving(form, false); }
});

$('#identityForm').addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.target;
  const button = $('button[type=submit]', form);
  button.disabled = true;
  try {
    const { verification } = await api('/api/identity/verify', {
      method: 'POST', body: { currentPassword: form.elements.currentPassword.value, action: identityAction },
    });
    form.reset();
    closeDialog('identityDialog');
    if (identityAction === 'passkey-create') await registerPasskey(api, verification, passkeyName);
    else await api('/api/passkeys', { method: 'DELETE', body: { verification, id: passkeyTarget } });
    if (state.page === 'passkeys') await renderSettings('passkeys', pageRequest);
  } catch (error) { toast(error.message, true); }
  finally { button.disabled = false; }
});

$('#uploadFiles').addEventListener('change', event => {
  const input = event.currentTarget;
  const files = Array.from(input.files);
  input.value = '';
  appendPendingUploads(files);
});
$('#uploadDestination').addEventListener('change', () => {
  if (!state.uploading) renderSelectedUploads(state.pendingUploads);
});
const dropZone = $('.drop-zone');
for (const type of ['dragenter', 'dragover']) dropZone.addEventListener(type, event => { event.preventDefault(); dropZone.classList.add('dragging'); });
for (const type of ['dragleave', 'drop']) dropZone.addEventListener(type, event => { event.preventDefault(); dropZone.classList.remove('dragging'); });
dropZone.addEventListener('drop', event => appendPendingUploads(Array.from(event.dataTransfer.files)));
$('#uploadDialog').addEventListener('cancel', cancelUpload);
const uploadCancel = $('#uploadForm [data-upload-cancel]');
uploadCancel.addEventListener('click', cancelUpload);
$('#uploadForm [data-upload-submit]').addEventListener('click', event => {
  if (!state.uploadComplete) return;
  event.preventDefault();
  closeDialog('uploadDialog');
  setUploadSubmitMode(false);
});
$('#uploadForm').addEventListener('submit', async event => {
  event.preventDefault(); if (state.uploading) return;
  const form = event.target, files = state.pendingUploads;
  if (!files.length) return;
  if (files.some(f => f.size > state.me.limits.maxFileBytes)) { toast(`单文件不能超过 ${formatSize(state.me.limits.maxFileBytes)}`, true); return; }
  const { folder, root } = uploadTarget(), visibility = form.elements.visibility.value;
  const submit = $('[data-upload-submit]', form);
  state.uploading = true; state.cancelled = false;
  setUploadSubmitMode(false);
  for (const el of form.querySelectorAll('input,select')) el.disabled = true;
  setButtonLoading(submit, true);
  uploadCancel.disabled = false;
  uploadCancel.hidden = false;
  $('#uploadQueue').hidden = false;
  $('#uploadQueue').innerHTML = `<div class="upload-queue-head"><span>上传进度</span><span>0 / ${files.length}</span></div>${files.map((file, i) => `<div class="queue-item" id="queue-${i}"><div><strong title="${esc(file.name)}">${esc(file.name)}</strong><span class="queue-status">等待上传</span></div><progress max="100" value="0"></progress></div>`).join('')}`;
  const queueCounter = $('#uploadQueue .upload-queue-head span:last-child');
  const completedFiles = new Set();
  try {
    for (let i = 0; i < files.length; i++) {
      if (state.cancelled) break;
      const row = $(`#queue-${i}`), progress = $('progress', row), status = $('.queue-status', row);
      status.textContent = '正在校验文件…';
      try {
        const checked = await prepareUpload(files[i], { name: files[i].name, folder, root: root || undefined, visibility }, {
          request: api, isCancelled: () => state.cancelled,
          onProgress: percent => { progress.value = percent; status.textContent = `正在校验文件… ${Math.round(percent)}%`; },
        });
        let uploaded = checked.file;
        if (!uploaded) {
          if (state.cancelled) { status.textContent = '已取消'; break; }
          progress.value = 0; status.textContent = '正在上传…';
          const result = await new Promise((resolve, reject) => {
            const xhr = new XMLHttpRequest(); state.xhr = xhr;
            xhr.open('POST', `/api/files?${new URLSearchParams({ name: files[i].name, folder, ...(root ? { root: '1' } : {}), visibility })}`);
            xhr.setRequestHeader('X-File-Size', String(files[i].size)); xhr.setRequestHeader('X-CSRF-Token', state.csrfToken); xhr.setRequestHeader('X-Deer-Surface', isAdmin ? 'admin' : 'client');
            xhr.upload.onprogress = e => { if (e.lengthComputable) { progress.value = e.loaded / e.total * 100; status.textContent = e.loaded === e.total ? '正在保存…' : `${Math.round(progress.value)}%`; } };
            xhr.onload = () => {
              if (handleSessionExpiry(xhr)) return reject(new Error('请重新登录'));
              let result;
              try { result = JSON.parse(xhr.responseText); } catch { reject(new Error('服务器响应异常')); return; }
              if (xhr.status === 201) resolve(result);
              else reject(new Error(result.error?.message || '上传失败'));
            };
            xhr.onerror = () => reject(new Error('网络中断，请重试'));
            xhr.onabort = () => reject(new Error('已取消'));
            const payload = new FormData(); payload.append('file', files[i], files[i].name); xhr.send(payload);
          });
          uploaded = result.file;
        }
        const title = $('strong', row);
        title.textContent = uploaded.name; title.title = uploaded.name;
        progress.value = 100; status.textContent = '上传完成'; row.classList.add('queue-done'); completedFiles.add(i);
        if (queueCounter) queueCounter.textContent = `${completedFiles.size} / ${files.length}`;
      } catch (error) { status.textContent = error.message; row.classList.add('queue-error'); if (state.cancelled) break; }
    }
    if (state.cancelled) toast('已取消上传');
    if (completedFiles.size) toast(`${completedFiles.size} 个文件已上传`);
  } finally {
    state.xhr = null; state.uploading = false;
    uploadCancel.hidden = true;
    setButtonLoading(submit, false);
    for (const el of form.querySelectorAll('input,select')) el.disabled = false;
    if (state.pendingUploads === files) {
      state.pendingUploads = files.filter((_, index) => !completedFiles.has(index));
    }
    const finishedAll = completedFiles.size === files.length && !state.cancelled;
    if (finishedAll) {
      form.reset();
      $('#uploadSelection').hidden = true;
    }
    setUploadSubmitMode(finishedAll);
  }
  if (completedFiles.size) await loadPage();
});

async function boot(renew = false) {
  const authEntry = location.pathname === loginPath || recoveryRoute.test(location.pathname)
    || new URL(location.href).searchParams.has('auth_page');
  try {
    const authPage = authEntry ? await ensureAuthPage({ renew }) : undefined;
    const status = await api('/api/status');
    publicUrl = status.publicUrl || '/';
    accountUrl = status.accountUrl || '';
    if (recoveryRoute.test(location.pathname) && !status.setupRequired) {
      recoveryScreen(authPage); return;
    }
    if (isAdmin && status.setupRequired) { await showInitialSetup(); return; }
    try { await enter(); } catch (error) { await authScreen(); if (error.status === 403) toast('此入口仅供管理员登录，请使用管理员账号。', true); }
  } catch (error) {
    document.body.classList.add('auth-active');
    if (error.status === 401) {
      app.innerHTML = '<div class="boot-screen"><h1>会话无效</h1><a class="button button-primary" href="/auth/log-in">返回登录</a></div>';
      return;
    }
    app.innerHTML = '<div class="boot-screen"><h1>连接未完成</h1><p id="bootError"></p><button class="button button-primary" id="retryBoot">重新连接</button></div>';
    toast(error.message, true);
    $('#retryBoot').addEventListener('click', () => authEntry ? transitionPage(() => boot(true)) : boot(true));
  }
}
export function startApp(config) {
  adminUI = config;
  if (location.pathname === loginPath && new URL(location.href).searchParams.get('resume') === '1') {
    try {
      const pathname = sessionStorage.getItem('deer-resume-path');
      sessionStorage.removeItem('deer-resume-path');
      if (pathname) loginDestination = readRoute(isAdmin, { pathname, hash: '' });
    } catch { /* Fall back to the default workspace. */ }
  }
  installPasswordVisibility();
  installPageTransitions(() => !state.user);
  const fileEntry = !isAdmin && location.pathname === '/';
  if (fileEntry || location.pathname === loginPath || recoveryRoute.test(location.pathname)) {
    void transitionPage(boot, { initial: $('.boot-copy', app)?.parentElement, duration: fileEntry ? 800 : undefined });
  } else void boot();
}
export { state, api, roles, openDialog, closeDialog, toast, loadPage, updateStorage, siteLinks, setFormSaving, trackFormChanges };
