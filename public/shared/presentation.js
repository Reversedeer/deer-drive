export const $ = (selector, root = document) => root.querySelector(selector);
export const icon = name => `<svg class="icon" aria-hidden="true"><use href="/images/icons.svg#i-${name}"></use></svg>`;
export const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const formatSize = n => {
  const value = Number(n);
  if (!Number.isFinite(value) || value <= 0) return '0 B';
  const i = Math.min(4, Math.floor(Math.log(value) / Math.log(1024)));
  return `${(value / 1024 ** i).toLocaleString('zh-CN', { maximumFractionDigits: i > 0 ? 1 : 0 })} ${['B', 'KiB', 'MiB', 'GiB', 'TiB'][i]}`;
};
export const speed = n => n ? `${formatSize(n)}/s` : '不限速';
export const date = d => new Date(d).toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });

export function passwordFieldError(value, { password, required = false } = {}) {
  if (!value) return required ? (password === undefined ? '请输入密码' : '请输入确认密码') : '';
  if (password !== undefined) return value === password ? '' : '两次输入的密码不一致';
  const missing = [];
  if (value.length < 8) missing.push('密码位数不足8位');
  if (value.length > 128) missing.push('密码不能超过128位');
  if (!/[0-9]/.test(value)) missing.push('密码中必须包含数字');
  if (!/[A-Za-z]/.test(value)) missing.push('密码中必须包含英文字母');
  return missing.join('\n');
}

export const loaderMarkup = '<svg class="loader" viewBox="0 0 48 48" aria-hidden="true"><path class="loader-wave" pathLength="100" d="M24.0 6.0C25.6 5.1 27.6 4.3 29.1 5.2C30.6 6.1 31.2 8.6 32.2 9.7C33.3 10.9 35.0 10.8 36.7 11.3C38.5 11.7 40.5 12.5 40.9 14.2C41.3 15.9 40.0 18.2 40.0 19.7C39.9 21.3 41.1 22.4 42.0 24.0C42.9 25.6 43.7 27.6 42.8 29.1C41.9 30.6 39.4 31.2 38.3 32.2C37.1 33.3 37.2 35.0 36.7 36.7C36.3 38.5 35.5 40.5 33.8 40.9C32.1 41.3 29.8 40.0 28.3 40.0C26.7 39.9 25.6 41.1 24.0 42.0C22.4 42.9 20.4 43.7 18.9 42.8C17.4 41.9 16.8 39.4 15.8 38.3C14.7 37.1 13.0 37.2 11.3 36.7C9.5 36.3 7.5 35.5 7.1 33.8C6.7 32.1 8.0 29.8 8.0 28.3C8.1 26.7 6.9 25.6 6.0 24.0C5.1 22.4 4.3 20.4 5.2 18.9C6.1 17.4 8.6 16.8 9.7 15.8C10.9 14.7 10.8 13.0 11.3 11.3C11.7 9.5 12.5 7.5 14.2 7.1C15.9 6.7 18.2 8.0 19.7 8.0C21.3 8.1 22.4 6.9 24.0 6.0Z"/></svg>';

const loadingDuration = 1000;
const transitionKey = 'deer-page-transition';
let activeTransition;

function motionAvailable() {
  return typeof Element.prototype.animate === 'function' && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function fadeLoading(element, from, to, duration) {
  return element.animate([{ opacity: from }, { opacity: to }], { duration, easing: 'ease-in-out', fill: 'forwards' }).finished.catch(() => { });
}

async function waitForLoading(startedAt, duration) {
  const remaining = duration - (Date.now() - startedAt);
  if (remaining > 0) await new Promise(resolve => setTimeout(resolve, remaining));
}

export async function transitionPage(change, { initial, message = '正在加载页面…', duration = loadingDuration } = {}) {
  if (activeTransition || !motionAvailable()) return change();
  const overlay = initial || document.createElement('section');
  if (!initial) {
    overlay.className = 'boot-screen';
    overlay.setAttribute('role', 'status');
    overlay.innerHTML = `${loaderMarkup}<p class="boot-copy"></p>`;
    $('.boot-copy', overlay).textContent = message;
  }
  overlay.classList.add('page-transition');
  document.body.append(overlay);
  const transition = { overlay, startedAt: Date.now(), duration, leaving: false };
  activeTransition = transition;

  try {
    if (initial) {
      try {
        const handoff = JSON.parse(sessionStorage.getItem(transitionKey));
        sessionStorage.removeItem(transitionKey);
        if (handoff?.path === location.pathname && Math.abs(Date.now() - handoff.startedAt) < 10_000) {
          transition.startedAt = handoff.startedAt;
        } else transition.startedAt = Date.now() - performance.now();
      } catch { transition.startedAt = Date.now() - performance.now(); }
    } else {
      await fadeLoading(overlay, 0, 1, 160);
      transition.startedAt = Date.now();
    }
    return await change();
  } finally {
    if (!transition.leaving) {
      await waitForLoading(transition.startedAt, transition.duration);
      await fadeLoading(overlay, 1, 0, 220);
    }
    if (!transition.leaving) overlay.remove();
    activeTransition = undefined;
  }
}

export function navigateDocument(path, { replace = false, message: label, hold = false } = {}) {
  const url = new URL(path, location.href);
  const message = label ?? (url.pathname === '/auth/log-in' ? '正在准备登录...'
    : /^(?:\/username-verication|\/email-verification|\/reset-password|\/forgot-password)(?:\/|$)/.test(url.pathname)
      ? '正在准备重置密码...' : '正在加载页面…');
  return transitionPage(async () => {
    if (activeTransition) {
      if (activeTransition.leaving) return;
      if (hold || activeTransition.duration < loadingDuration) {
        await waitForLoading(activeTransition.startedAt, activeTransition.duration);
        if (activeTransition.duration < loadingDuration) activeTransition.startedAt = Date.now();
      }
      $('.boot-copy', activeTransition.overlay).textContent = message;
      if (url.origin === location.origin) {
        try {
          sessionStorage.setItem(transitionKey, JSON.stringify({ path: url.pathname, startedAt: activeTransition.startedAt }));
        } catch { /* The destination still has its regular loading screen. */ }
      }
      activeTransition.leaving = true;
    }
    if (replace) location.replace(url);
    else location.assign(url);
  }, { message });
}

export function installPageTransitions(shouldAnimate = () => true) {
  window.addEventListener('pageshow', event => {
    if (event.persisted) $('.page-transition')?.remove();
  });
  document.addEventListener('click', event => {
    if (!shouldAnimate() || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = event.target.closest?.('a[href]');
    if (!link || link.hasAttribute('download') || link.hasAttribute('data-route') || link.target && link.target !== '_self') return;
    const url = new URL(link.href);
    if (!/^https?:$/.test(url.protocol) || url.origin !== location.origin && !link.hasAttribute('data-page-transition')
      || url.pathname.startsWith('/api/') || url.pathname.startsWith('/d/')
      || url.pathname === location.pathname && url.search === location.search && url.hash) return;
    event.preventDefault();
    void navigateDocument(url);
  });
}

export function authRequestUrl(path, id = new URL(location.href).searchParams.get('auth_page')) {
  if (!id) return path;
  const url = new URL(path, location.origin);
  url.searchParams.set('auth_page', id);
  return url.pathname + url.search;
}

export async function issueAuthPage() {
  const response = await fetch('/api/auth/session', { cache: 'no-store' });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error?.message || '无法创建认证会话');
  return result.auth_page;
}

export async function ensureAuthPage({ renew = false } = {}) {
  const url = new URL(location.href);
  const existing = url.searchParams.get('auth_page');
  if (!renew && existing !== null) return existing;
  const id = await issueAuthPage();
  const current = new URL(location.href);
  current.searchParams.set('auth_page', id);
  history.replaceState(history.state, '', current);
  return id;
}

export function installPasswordVisibility() {
  const selector = 'input[type=password]';
  function enhance(input) {
    if (input.parentElement.classList.contains('password-control')) return;
    const focused = document.activeElement === input;
    const wrapper = document.createElement('span');
    wrapper.className = 'password-control';
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'password-toggle';
    toggle.setAttribute('aria-label', '显示密码');
    toggle.setAttribute('aria-pressed', 'false');
    toggle.innerHTML = '<svg class="icon" aria-hidden="true" viewBox="0 0 24 24"><path d="M2 12s3.6-6 10-6 10 6 10 6-3.6 6-10 6-10-6-10-6Z"/><circle cx="12" cy="12" r="2.5"/><path class="password-toggle-slash" d="M4 4l16 16"/></svg>';
    toggle.addEventListener('click', () => {
      const visible = input.type === 'password';
      input.type = visible ? 'text' : 'password';
      toggle.setAttribute('aria-pressed', String(visible));
      toggle.setAttribute('aria-label', visible ? '隐藏密码' : '显示密码');
      input.focus({ preventScroll: true });
    });
    input.before(wrapper);
    wrapper.append(input, toggle);
    if (focused) input.focus({ preventScroll: true });
  }
  document.querySelectorAll(selector).forEach(enhance);
  new MutationObserver(records => {
    for (const record of records) for (const node of record.addedNodes) {
      if (node.nodeType !== Node.ELEMENT_NODE || !node.isConnected) continue;
      if (node.matches(selector)) enhance(node);
      else node.querySelectorAll(selector).forEach(enhance);
    }
  }).observe(document.body, { childList: true, subtree: true });
}

export function registerField(name, label, attributes, extra = '', help = '') {
  return `<div class="register-row">
    <label class="field register-input"><input name="${name}" placeholder=" " aria-describedby="${help ? `${name}Help ` : ''}${name}Error" ${attributes}><span>${label}</span></label>
    <div class="register-feedback">
      <span id="${name}Error" class="register-error" data-message="${name}" role="status" hidden></span>
      ${help ? `<small class="register-help" id="${name}Help">${help}</small>` : ''}
      ${extra}
    </div>
  </div>`;
}

// Only authenticated workspaces use this handler. A rejected login or MFA
// challenge also returns 401, but must stay on its own form.
let leavingWorkspace = false;
export function handleSessionExpiry(response) {
  if (response.status !== 401) return false;
  const marker = response.headers ? response.headers.get('X-Deer-Session') : response.getResponseHeader('X-Deer-Session');
  if (marker !== 'expired') return false;
  if (!leavingWorkspace) {
    leavingWorkspace = true;
    try { sessionStorage.setItem('deer-resume-path', location.pathname); } catch { /* Storage may be disabled. */ }
    location.replace('/error');
  }
  return true;
}
