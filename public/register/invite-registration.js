import { $, icon, esc, registerField, passwordFieldError, installPasswordVisibility, authRequestUrl, transitionPage, navigateDocument, installPageTransitions, ensureAuthPage } from '../shared/presentation.js';
/**
 * Sign-up surface (account.download.reversedeer.com).
 *
 * This page does one thing: it turns an invitation code plus a chosen username and password into
 * one account. It deliberately has no sign-in form, no session and no cookie — the server returns
 * no session on success, so signing in stays on the download site where MFA, passkeys, the auth
 * budget and the audit trail already work. On success the page redirects there.
 *
 * What the page is responsible for, and what it is not:
 *   - it must never invent its own security decisions: the password rules, the invitation state
 *     and the account itself are all decided by the server, and this file only mirrors them for
 *     feedback;
 *   - it must never render a server message as HTML (every interpolation goes through `esc`);
 *   - the credentials and the invitation code leave the browser only inside the sealed envelope
 *     from ./login-envelope.js, never as readable JSON.
 */
import { downloadFooterMarkup } from '../shared/site-config.js';
import { sealedRequest } from '../auth/login-envelope.js';

const app = $('#app');
// Where the visitor lands when the account exists.
let publicUrl = '/';

function authHeader() {
  return `<header class="site-header auth-header"><a class="brand" href="${esc(publicUrl)}"><img class="brand-logo" src="/web.ico" alt="" aria-hidden="true"><span>DeerDrive</span></a><div class="header-actions"><button class="icon-button theme-toggle" type="button" data-action="theme" aria-label="切换深浅外观">${icon('sun')}${icon('moon')}</button></div></header>`;
}

function toast(message, error = false) {
  const region = $('#toastRegion');
  if (!region) return;
  const node = document.createElement('div');
  node.className = `toast${error ? ' toast-error' : ''}`;
  node.textContent = message;
  region.append(node);
  if (error) setTimeout(() => node.classList.add('toast-leaving'), 5000);
  setTimeout(() => node.remove(), error ? 5150 : 3200);
}

/**
 * The page's own JSON fetcher. It sends the challenge CSRF token as a header (never as a cookie,
 * which this origin does not have) and turns any non-2xx response into a thrown Error carrying the
 * server's own message, so the form can show exactly what the server decided.
 */
async function api(url, { method = 'GET', body, csrfToken } = {}) {
  const headers = {};
  if (method !== 'GET' && method !== 'HEAD') headers['X-CSRF-Token'] = csrfToken || '';
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let response;
  try {
    response = await fetch(authRequestUrl(url), { method, headers, credentials: 'same-origin', body: body === undefined ? undefined : JSON.stringify(body) });
  } catch { throw new Error('无法连接服务，请检查网络后重试'); }
  const result = response.status === 204 ? {} : await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(result.error?.message || '请求失败，请稍后重试'), { status: response.status });
  return result;
}

// ---------------------------------------------------------------------------------------------
// Password strength
//
// Registration requires 8–128 characters, a letter and a digit. Length, uppercase letters and
// special characters also contribute to the display-only strength estimate.
// ---------------------------------------------------------------------------------------------

const COMMON_PASSWORDS = new Set([
  'password', 'password1', 'password123', '12345678', '123456789', '1234567890', 'qwerty123',
  'qwertyuiop', 'asdfghjkl', 'abc12345', 'admin123', 'administrator', 'letmein1', 'welcome1',
  'iloveyou', 'sunshine', 'princess', 'football', 'baseball', 'superman', 'monkey123', 'dragon123',
  'trustno1', 'changeme', 'passw0rd', 'p@ssw0rd', 'zaq12wsx', '1qaz2wsx', 'a1234567',
]);

function assessPassword(value) {
  const pw = String(value || '');
  const meetsPolicy = !passwordFieldError(pw, { required: true });
  if (!pw) return { score: 0, meetsPolicy: false, label: '' };
  if (!meetsPolicy) return { score: 1, meetsPolicy: false, label: '未达最低要求' };
  // Clearing the character-class bar is not enough on its own: a well-known password, or one
  // character repeated, is the first thing any attacker tries. Those never score above 弱.
  const repeated = /^(.)\1+$/.test(pw) || /(.)\1{3,}/.test(pw);
  if (COMMON_PASSWORDS.has(pw.toLowerCase()) || repeated) return { score: 1, meetsPolicy: true, label: '弱 · 容易被猜到' };
  let score = 1;
  if (pw.length >= 12) score += 1;
  if (/[A-Z]/.test(pw)) score += 1;
  if (/[^A-Za-z0-9\s]/.test(pw)) score += 1;
  if (pw.length >= 16) score += 1;
  score = Math.min(4, score);
  return { score, meetsPolicy: true, label: ['', '弱', '中等', '强', '很强'][score] };
}

const meterMarkup = () => `<div class="password-strength" data-strength="${0}" hidden><div class="password-meter" role="img" aria-label="密码强度">${[1, 2, 3, 4]
  .map(step => `<span class="meter-segment" data-segment="${step}"></span>`).join('')}</div><span class="strength-label" data-strength-label role="status"></span></div>`;

function paintStrength(form) {
  const { score, meetsPolicy, label } = assessPassword(form.elements.password.value);
  const block = $('[data-strength]', form);
  block.hidden = !form.elements.password.value || !meetsPolicy;
  block.dataset.strength = String(score);
  block.dataset.meets = meetsPolicy ? 'yes' : 'no';
  for (const segment of block.querySelectorAll('[data-segment]')) {
    segment.classList.toggle('segment-on', Number(segment.dataset.segment) <= score);
  }
  $('[data-strength-label]', form).textContent = label;
  return { score, meetsPolicy };
}

// ---------------------------------------------------------------------------------------------

function successScreen(username) {
  const loginUrl = new URL('/auth/log-in', new URL(publicUrl, location.origin)).href;
  document.body.classList.add('auth-active');
  app.innerHTML = `<div class="auth-page"><div class="auth-screen">${authHeader()}
    <section class="auth-layout"><div class="auth-story"><h1>账号已创建，<br>正在返回下载站。</h1><div class="auth-wordmark" aria-hidden="true">deer<span>drive.</span></div></div>
    <div class="auth-card"><h2>欢迎，${esc(username)}</h2>
      <a class="button button-primary auth-submit" href="${esc(loginUrl)}" data-page-transition>立即前往登录</a></div></section>
    </div>${downloadFooterMarkup({ siteUrl: publicUrl })}</div>`;
  // The redirect is automatic; the button above is the fallback for a blocked navigation.
  setTimeout(() => { navigateDocument(loginUrl, { replace: true }); }, 1500);
}

function registerScreen() {
  const invitation = new URLSearchParams(window.location.hash.slice(1));
  const linkedCode = invitation.get('code');
  const loginUrl = new URL('/auth/log-in', new URL(publicUrl, window.location.origin));
  document.body.classList.add('auth-active');
  app.innerHTML = `<div class="auth-page"><div class="auth-screen">${authHeader()}
    <section class="auth-layout">
      <div class="auth-story"><h1>没有账号不能使用哦，<br>注册一个吧~</h1><div class="auth-wordmark" aria-hidden="true">deer<span>drive.</span></div></div>
      <div class="auth-card">
        <a class="text-link register-back" href="${esc(loginUrl.href)}" data-page-transition>${icon('arrow-left')}返回登录</a>
        <h2>创建账号</h2>
        <form id="registerForm" class="auth-form" novalidate>
          ${registerField('code', '邀请码', 'autocomplete="off" spellcheck="false" required minlength="16" maxlength="64"')}
          ${registerField('username', '用户名', 'autocomplete="username" spellcheck="false" required minlength="3" maxlength="32"', '', '至少3位字母、数字或下划线，不能有空格和其他符号')}
          ${registerField('password', '密码', 'type="password" autocomplete="new-password" required minlength="8" maxlength="128"', meterMarkup(), '密码长度至少为8个字符，其中包含一个小写数字或小写字母')}
          ${registerField('confirm', '确认密码', 'type="password" autocomplete="new-password" required minlength="8" maxlength="128"')}
          <p class="form-error" role="alert"></p>
          <button class="button button-primary auth-submit" type="submit">创建账号</button>
        </form></div>
    </section>
    </div>${downloadFooterMarkup({ siteUrl: publicUrl })}</div>`;

  const form = $('#registerForm');
  const error = $('.form-error', form);
  const fields = ['code', 'username', 'password', 'confirm'];
  const setMessage = (field, message) => {
    const target = $(`[data-message="${field}"]`, form);
    target.textContent = message;
    target.hidden = !message;
    form.elements[field].setAttribute('aria-invalid', String(Boolean(message)));
  };
  const codeValue = () => (linkedCode ?? form.elements.code.value).trim();
  const validCode = value => /^[A-Za-z0-9_-]{16,64}$/.test(value);
  const invitationError = '邀请码不存在或格式错误';
  const fieldError = (field, required = false) => {
    const value = field === 'code' ? codeValue() : form.elements[field].value;
    if (field === 'password') return passwordFieldError(value, { required });
    if (field === 'confirm') return passwordFieldError(value, { password: form.elements.password.value, required });
    if (!value && !required) return '';
    if (field === 'code') return validCode(value) ? '' : invitationError;
    if (!value) return '请输入用户名';
    if (/[^A-Za-z0-9_]/.test(value)) return '请移除空格和其他符号，只保留英文字母、数字和下划线。';
    return value.length < 3 ? '用户名太短，请输入至少 3 位。' : value.length > 32 ? '请将用户名缩短到 32 位以内。' : '';
  };
  const validateField = (field, required = false) => {
    const message = fieldError(field, required);
    setMessage(field, message);
    return !message;
  };

  if (linkedCode !== null) {
    form.elements.code.value = linkedCode;
    form.elements.code.disabled = true;
    form.elements.code.title = '邀请码已由邀请链接锁定';
  }
  (linkedCode !== null ? form.elements.username : form.elements.code).focus();

  let availabilityRun = 0;
  const probeUsername = async run => {
    const username = form.elements.username.value;
    const code = codeValue();
    if (fieldError('username', true) || !validCode(code)) return;
    try {
      const sealed = await sealedRequest(api, { code, username });
      const result = await api('/api/register/available', { method: 'POST', csrfToken: sealed.csrfToken, body: sealed.body });
      if (run === availabilityRun && document.activeElement !== form.elements.username) setMessage('username', result.available ? '' : '该用户名已被占用，请换一个。');
    } catch (failure) {
      if (run === availabilityRun && failure.message === '邀请码无效或已失效' && document.activeElement !== form.elements.code) setMessage('code', invitationError);
    }
  };

  for (const field of fields) {
    form.elements[field].addEventListener('input', () => {
      if (field === 'code' || field === 'username') ++availabilityRun;
      if (field === 'password') {
        $('[data-strength]', form).hidden = true;
      }
    });
    form.elements[field].addEventListener('blur', () => {
      const valid = validateField(field);
      if (field === 'password') {
        paintStrength(form);
        if (form.elements.confirm.value) validateField('confirm');
      }
      if (valid && (field === 'username' || field === 'code' && document.activeElement !== form.elements.username)) {
        if (field === 'code' && form.elements.username.value) validateField('username');
        probeUsername(++availabilityRun);
      }
    });
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    error.textContent = '';
    const button = $('button[type=submit]', form);
    const code = codeValue();
    const username = form.elements.username.value;
    const password = form.elements.password.value;
    const invalid = fields.filter(field => !validateField(field, true));
    if (invalid.length) {
      form.elements[invalid.find(field => !form.elements[field].disabled)]?.focus();
      return;
    }
    ++availabilityRun;

    button.disabled = true;
    try {
      const sealed = await sealedRequest(api, { code, username, password });
      // Clear the plaintext from the DOM before the request settles.
      form.elements.password.value = '';
      form.elements.confirm.value = '';
      paintStrength(form);
      await api('/api/register', { method: 'POST', csrfToken: sealed.csrfToken, body: sealed.body });
      successScreen(username);
    } catch (failure) {
      // 429 carries the site's own throttle window; anything else shows the server's message.
      if (failure.status === 409) {
        setMessage('username', '该用户名已被占用，请换一个。');
        form.elements.username.focus();
      } else if (failure.message === '邀请码无效或已失效') {
        setMessage('code', invitationError);
      } else {
        error.textContent = failure.status === 429 ? '尝试过于频繁，请稍后再试。' : failure.message;
        toast(error.textContent, true);
      }
      button.disabled = false;
    }
  });
}

app.addEventListener('click', event => {
  if (event.target.closest('[data-action="theme"]')) window.dispatchEvent(new Event('deer-toggle-theme'));
});

async function boot(renew = false) {
  try {
    await ensureAuthPage({ renew });
    const status = await api('/api/status');
    publicUrl = status.publicUrl || '/';
    if ('accountUrl' in status && !status.accountUrl) {
      // Sign-up is not configured on this deployment. Saying so is better than a form whose
      // submission can only fail.
      document.body.classList.add('auth-active');
      app.innerHTML = `<div class="auth-page"><section class="boot-screen"><h1>注册暂未开放</h1><p class="muted">本站没有启用自助注册，请联系站点管理员开通账号。</p></section></div>`;
      return;
    }
    registerScreen();
  } catch (failure) {
    document.body.classList.add('auth-active');
    if (failure.status === 401) {
      // The public status response can supply the download origin without using the expired id.
      const status = await fetch('/api/status').then(response => response.ok ? response.json() : {}).catch(() => ({}));
      const loginUrl = new URL('/auth/log-in', new URL(status.publicUrl || publicUrl, location.origin));
      app.innerHTML = `<div class="boot-screen"><h1>会话无效</h1><a class="button button-primary" href="${esc(loginUrl.href)}" data-page-transition>返回登录</a></div>`;
      return;
    }
    app.innerHTML = `<div class="boot-screen"><h1>连接未完成</h1><p id="bootError"></p><button class="button button-primary" id="retryBoot">重新连接</button></div>`;
    $('#bootError').textContent = failure.message;
    $('#retryBoot').addEventListener('click', () => transitionPage(() => boot(true)));
  }
}

installPasswordVisibility();
installPageTransitions();
void transitionPage(boot, { initial: $('.boot-copy', app)?.parentElement });
