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
import { authorInfo } from './site-config.js';
import { sealedRequest } from './login-envelope.js';

const $ = (selector, root = document) => root.querySelector(selector);
const app = $('#app');
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const icon = name => `<svg class="icon" aria-hidden="true"><use href="/icons.svg#i-${name}"></use></svg>`;
const safeHttpUrl = value => {
  try {
    const url = new URL(String(value || ''));
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : '';
  } catch { return ''; }
};

/** Where the visitor lands when the account exists. Filled from /api/status. */
let publicUrl = '/';
let siteName = 'DeerDrive';

function toast(message, error = false) {
  const region = $('#toastRegion');
  if (!region) return;
  const node = document.createElement('div');
  node.className = `toast${error ? ' toast-error' : ''}`;
  node.textContent = message;
  region.append(node);
  setTimeout(() => node.remove(), error ? 6000 : 3200);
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
    response = await fetch(url, { method, headers, credentials: 'same-origin', body: body === undefined ? undefined : JSON.stringify(body) });
  } catch { throw new Error('无法连接服务，请检查网络后重试'); }
  const result = response.status === 204 ? {} : await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(result.error?.message || '请求失败，请稍后重试'), { status: response.status });
  return result;
}

// ---------------------------------------------------------------------------------------------
// Password strength
//
// The minimum is the server's rule (server/validation.mjs): at least 8 characters with a digit, a
// letter and a special character — mixed case is explicitly NOT required. Everything above that
// minimum only moves a display bar; the server is the only thing that can accept or reject.
// ---------------------------------------------------------------------------------------------

const COMMON_PASSWORDS = new Set([
  'password', 'password1', 'password123', '12345678', '123456789', '1234567890', 'qwerty123',
  'qwertyuiop', 'asdfghjkl', 'abc12345', 'admin123', 'administrator', 'letmein1', 'welcome1',
  'iloveyou', 'sunshine', 'princess', 'football', 'baseball', 'superman', 'monkey123', 'dragon123',
  'trustno1', 'changeme', 'passw0rd', 'p@ssw0rd', 'zaq12wsx', '1qaz2wsx', 'a1234567',
]);

function assessPassword(value) {
  const pw = String(value || '');
  const rules = {
    length: pw.length >= 8,
    digit: /[0-9]/.test(pw),
    letter: /[A-Za-z]/.test(pw),
    symbol: /[^A-Za-z0-9]/.test(pw),
  };
  const meetsPolicy = rules.length && rules.digit && rules.letter && rules.symbol;
  if (!pw) return { score: 0, meetsPolicy: false, label: '', rules };
  if (!meetsPolicy) return { score: 1, meetsPolicy: false, label: '未达最低要求', rules };
  // Clearing the character-class bar is not enough on its own: a well-known password, or one
  // character repeated, is the first thing any attacker tries. Those never score above 弱.
  const repeated = /^(.)\1+$/.test(pw) || /(.)\1{3,}/.test(pw);
  if (COMMON_PASSWORDS.has(pw.toLowerCase()) || repeated) return { score: 1, meetsPolicy: true, label: '弱 · 容易被猜到', rules };
  let score = 2;
  if (pw.length >= 12) score += 1;
  if ((/[a-z]/.test(pw) && /[A-Z]/.test(pw)) || (pw.match(/[^A-Za-z0-9]/g) || []).length >= 2) score += 1;
  if (pw.length >= 16) score += 1;
  score = Math.min(4, score);
  return { score, meetsPolicy: true, label: ['', '弱', '中等', '强', '很强'][score], rules };
}

const meterMarkup = () => `<div class="password-strength" data-strength="${0}"><div class="password-meter" role="img" aria-label="密码强度">${[1, 2, 3, 4]
  .map(step => `<span class="meter-segment" data-segment="${step}"></span>`).join('')}</div><span class="strength-label" data-strength-label role="status"></span></div>`;

function paintStrength(form) {
  const { score, meetsPolicy, label } = assessPassword(form.elements.password.value);
  const block = $('[data-strength]', form);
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
  document.body.classList.add('auth-active');
  app.innerHTML = `<div class="auth-page"><header class="site-header auth-header">
      <a class="brand" href="${esc(publicUrl)}"><img class="brand-logo" src="/web.ico" alt="" aria-hidden="true"><span>${esc(siteName)}</span></a>
      <div class="header-actions"><a class="text-link" href="${esc(publicUrl)}">前往下载站</a></div></header>
    <section class="auth-layout"><div class="auth-story"><span class="section-label">注册完成</span><h1>账号已创建，<br>正在返回下载站。</h1><div class="auth-wordmark" aria-hidden="true">deer<span>drive.</span></div></div>
    <div class="auth-card"><h2>欢迎，${esc(username)}</h2>
      <p class="muted">账号 <strong>${esc(username)}</strong> 已开通。正在自动跳转到下载站登录页……</p>
      <a class="button button-primary auth-submit" href="${esc(publicUrl)}">立即前往登录</a></div></section>
    <footer class="auth-footer"><span class="copyright">© ${new Date().getFullYear()} ${esc(authorInfo.name || 'Reversedeer')}. All rights reserved.</span></footer></div>`;
  // The redirect is automatic; the button above is the fallback for a blocked navigation.
  setTimeout(() => { window.location.replace(publicUrl); }, 1500);
}

function registerScreen() {
  const invitation = new URLSearchParams(window.location.hash.slice(1));
  const linkedCode = invitation.get('code');
  document.body.classList.add('auth-active');
  app.innerHTML = `<div class="auth-page"><header class="site-header auth-header">
      <a class="brand" href="${esc(publicUrl)}"><img class="brand-logo" src="/web.ico" alt="" aria-hidden="true"><span>${esc(siteName)}</span></a>
      <div class="header-actions"><button class="icon-button theme-toggle" type="button" data-action="theme" aria-label="切换深浅外观" title="切换深浅外观">${icon('sun')}${icon('moon')}</button><a class="text-link" href="${esc(publicUrl)}">前往下载站</a></div></header>
    <section class="auth-layout">
      <div class="auth-story"><span class="section-label">账号注册</span><h1>一个邀请码，<br>开通你的账号。</h1><div class="auth-wordmark" aria-hidden="true">deer<span>drive.</span></div></div>
      <div class="auth-card">
        <h2>创建账号</h2>
        <form id="registerForm" class="auth-form" novalidate>
          <label class="field"><span>邀请码</span><input name="code" autocomplete="off" spellcheck="false" required minlength="16" maxlength="64"><span class="field-message" data-message="code" role="status"></span></label>
          <label class="field"><span>用户名</span><input name="username" autocomplete="username" required minlength="3" maxlength="32" placeholder="3–32 位字母、数字、点、下划线或短横线"><span class="field-message" data-message="username" role="status"></span></label>
          <label class="field"><span>密码</span><input name="password" type="password" autocomplete="new-password" required minlength="8" maxlength="128" placeholder="至少 8 位：数字 + 字母（大小写均可）+ 特殊字符">${meterMarkup()}</label>
          <label class="field"><span>确认密码</span><input name="confirm" type="password" autocomplete="new-password" required minlength="8" maxlength="128"><span class="field-message" data-message="confirm" role="status"></span></label>
          <p class="form-error" role="alert"></p>
          <button class="button button-primary auth-submit" type="submit">创建账号</button>
        </form></div>
    </section>
    <footer class="auth-footer"><span class="copyright">© ${new Date().getFullYear()} ${esc(authorInfo.name || 'Reversedeer')}. All rights reserved.</span></footer></div>`;

  const form = $('#registerForm');
  const error = $('.form-error', form);
  const setMessage = (field, text) => { $(`[data-message="${field}"]`, form).textContent = text || ''; };
  if (linkedCode !== null) {
    form.elements.code.value = linkedCode;
    form.elements.code.disabled = true;
    form.elements.code.title = '邀请码已由邀请链接锁定';
  }
  (linkedCode !== null ? form.elements.username : form.elements.code).focus();

  // Both live checks only ever report a problem, so a valid form stays free of extra text.
  const checkConfirm = () => {
    const confirm = form.elements.confirm.value;
    setMessage('confirm', confirm && confirm !== form.elements.password.value ? '两次输入的密码不一致' : '');
  };

  // "Is this username taken" needs the server, so it is debounced and cancelled by a newer
  // keystroke. It is gated on a valid invitation, so it only starts once the code looks complete.
  let availabilityRun = 0;
  const probeUsername = async () => {
    const run = ++availabilityRun;
    const username = form.elements.username.value.trim();
    const code = (linkedCode ?? form.elements.code.value).trim();
    if (!/^[A-Za-z0-9_.-]{3,32}$/.test(username) || !/^[A-Za-z0-9_-]{16,64}$/.test(code)) { setMessage('username', ''); return; }
    try {
      const sealed = await sealedRequest(api, { code, username });
      const result = await api('/api/register/available', { method: 'POST', csrfToken: sealed.csrfToken, body: sealed.body });
      if (run !== availabilityRun) return;
      setMessage('username', result.available ? '' : '该用户名已被占用');
    } catch {
      // A transient failure must not block the form: submitting still reports the real reason.
      if (run === availabilityRun) setMessage('username', '');
    }
  };
  let probeTimer;
  form.elements.username.addEventListener('input', () => {
    clearTimeout(probeTimer);
    setMessage('username', '');
    probeTimer = setTimeout(probeUsername, 400);
  });
  form.elements.code.addEventListener('input', () => {
    clearTimeout(probeTimer);
    probeTimer = setTimeout(probeUsername, 400);
  });
  form.elements.confirm.addEventListener('input', checkConfirm);

  form.elements.password.addEventListener('input', () => { paintStrength(form); checkConfirm(); });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    error.textContent = '';
    const button = $('button[type=submit]', form);
    const code = (linkedCode ?? form.elements.code.value).trim();
    const username = form.elements.username.value.trim();
    const password = form.elements.password.value;

    // Client-side checks mirror the server's, purely so an obvious mistake does not cost a round
    // trip. They are never the gate: the server revalidates every one of them.
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(code)) { error.textContent = '邀请码格式不正确，请检查是否复制完整。'; return; }
    if (!/^[A-Za-z0-9_.-]{3,32}$/.test(username)) { error.textContent = '用户名需为 3–32 位字母、数字、点、下划线或短横线。'; return; }
    if (!assessPassword(password).meetsPolicy) { error.textContent = '密码至少 8 位，且必须包含字母、数字和特殊字符。'; return; }
    if (password !== form.elements.confirm.value) { error.textContent = '两次输入的密码不一致。'; return; }

    button.disabled = true;
    try {
      const sealed = await sealedRequest(api, { code, username, password });
      // Clear the plaintext from the DOM before the request settles.
      form.elements.password.value = '';
      form.elements.confirm.value = '';
      await api('/api/register', { method: 'POST', csrfToken: sealed.csrfToken, body: sealed.body });
      successScreen(username);
    } catch (failure) {
      // 429 carries the site's own throttle window; anything else shows the server's message.
      error.textContent = failure.status === 429 ? '尝试过于频繁，请稍后再试。' : failure.message;
      toast(error.textContent, true);
      button.disabled = false;
    }
  });
}

app.addEventListener('click', event => {
  if (event.target.closest('[data-action="theme"]')) window.dispatchEvent(new Event('deer-toggle-theme'));
});

async function boot() {
  try {
    const status = await api('/api/status');
    publicUrl = status.publicUrl || '/';
    siteName = status.siteName || 'DeerDrive';
    if (!status.accountUrl) {
      // Sign-up is not configured on this deployment. Saying so is better than a form whose
      // submission can only fail.
      document.body.classList.add('auth-active');
      app.innerHTML = `<div class="auth-page"><section class="boot-screen"><h1>注册暂未开放</h1><p class="muted">本站没有启用自助注册，请联系站点管理员开通账号。</p></section></div>`;
      return;
    }
    registerScreen();
  } catch (failure) {
    document.body.classList.add('auth-active');
    app.innerHTML = `<div class="boot-screen"><h1>连接未完成</h1><p id="bootError"></p><button class="button button-primary" id="retryBoot">重新连接</button></div>`;
    $('#bootError').textContent = failure.message;
    $('#retryBoot').addEventListener('click', boot);
  }
}

boot();
