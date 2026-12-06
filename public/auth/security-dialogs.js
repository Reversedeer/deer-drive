// Secrets live only in this dialog, never in storage, browser URLs or third-party QR services.
import { loginPasskey } from '../auth/passkeys.js';
export function totpUri(username, secret, issuer = 'DeerDrive') {
  const encodedIssuer = encodeURIComponent(issuer);
  const encodedUsername = encodeURIComponent(username);
  return `otpauth://totp/${encodedIssuer}:${encodedUsername}?secret=${encodeURIComponent(secret)}&issuer=${encodedIssuer}&algorithm=SHA1&digits=6&period=30`;
}

function qrCanvas(value) {
  if (typeof globalThis.qrcode !== 'function') throw new Error('本地二维码组件未加载，请刷新页面重试');
  const qr = globalThis.qrcode(0, 'M');
  qr.addData(value, 'Byte'); qr.make();
  const modules = qr.getModuleCount(), margin = 4, cell = 4;
  const canvas = document.createElement('canvas');
  canvas.className = 'mfa-qr'; canvas.width = canvas.height = (modules + margin * 2) * cell;
  canvas.setAttribute('role', 'img'); canvas.setAttribute('aria-label', '两步验证绑定二维码');
  const context = canvas.getContext('2d', { alpha: false });
  if (!context) throw new Error('无法绘制本地二维码，请使用手动密钥');
  context.fillStyle = '#fff'; context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = '#111';
  for (let row = 0; row < modules; row += 1) for (let column = 0; column < modules; column += 1) {
    if (qr.isDark(row, column)) context.fillRect((column + margin) * cell, (row + margin) * cell, cell, cell);
  }
  return canvas;
}

function verificationDialog({ title, message, secret, username, password = false, submit, reportError, totp = true, passkey }) {
  return new Promise((resolve, reject) => {
    const dialog = document.createElement('dialog');
    dialog.className = 'modal modal-compact mfa-dialog';
    const form = document.createElement('form'); form.className = 'modal-body';
    const heading = document.createElement('h2'); heading.textContent = title;
    heading.id = 'security-dialog-title'; dialog.setAttribute('aria-labelledby', heading.id);
    const description = document.createElement('p'); description.textContent = message;
    form.append(heading, description);
    const field = (label, name, type, value = '') => {
      const wrapper = document.createElement('label'); wrapper.className = 'field';
      const text = document.createElement('span'); text.textContent = label;
      const input = document.createElement('input'); input.name = name; input.type = type; input.value = value;
      wrapper.append(text, input); form.append(wrapper); return input;
    };
    if (secret) {
      let uri = totpUri(username, secret);
      const qr = qrCanvas(uri); uri = '';
      const qrWrap = document.createElement('div'); qrWrap.className = 'mfa-qr-wrap';
      const qrHint = document.createElement('small'); qrHint.textContent = '使用认证器扫描二维码（SHA-1 · 6 位 · 30 秒）';
      qrWrap.append(qr, qrHint); form.append(qrWrap);
      const input = field('手动添加密钥（请安全保存）', 'secret', 'text', secret);
      input.readOnly = true; input.autocomplete = 'off'; input.spellcheck = false;
    }
    if (password) {
      const input = field('当前管理员密码', 'password', 'password');
      input.autocomplete = 'current-password'; input.required = true; input.maxLength = 128;
    }
    const code = field('认证器中的 6 位动态码', 'code', 'text');
    code.inputMode = 'numeric'; code.pattern = '[0-9]{6}'; code.maxLength = 6;
    code.autocomplete = 'one-time-code'; code.required = true;
    if (!totp) { code.required = false; code.parentElement.hidden = true; }
    const error = document.createElement('p'); error.className = 'form-error'; error.setAttribute('role', 'alert');
    const actions = document.createElement('div'); actions.className = 'modal-actions';
    const cancel = document.createElement('button'); cancel.type = 'button'; cancel.className = 'button button-quiet'; cancel.textContent = '取消';
    const button = document.createElement('button'); button.className = 'button button-primary mfa-submit'; button.textContent = '验证并继续';
    button.hidden = !totp;
    const passkeyButton = document.createElement('button'); passkeyButton.type = 'button'; passkeyButton.className = 'button button-primary mfa-passkey'; passkeyButton.textContent = '使用通行密钥验证';
    if (passkey) form.append(passkeyButton);
    actions.append(cancel, button); form.append(error, actions); dialog.append(form);
    let busy = false, finished = false;
    const finish = (result, failure) => {
      if (finished) return; finished = true;
      form.reset(); for (const input of form.querySelectorAll('input')) input.value = '';
      for (const canvas of form.querySelectorAll('canvas')) canvas.width = canvas.height = 0;
      dialog.close(); dialog.remove();
      if (failure) reject(failure); else resolve(result);
    };
    cancel.addEventListener('click', () => finish(null, new Error('已取消验证')));
    dialog.addEventListener('cancel', event => { event.preventDefault(); if (!busy) finish(null, new Error('已取消验证')); });
    passkeyButton.addEventListener('click', async () => {
      if (busy) return; busy = true; button.disabled = cancel.disabled = passkeyButton.disabled = true;
      try { finish(await passkey()); }
      catch (failure) { if (reportError) reportError(failure.message); else error.textContent = failure.message; }
      finally { busy = false; button.disabled = cancel.disabled = passkeyButton.disabled = false; }
    });
    form.addEventListener('submit', async event => {
      event.preventDefault(); if (busy || !totp) return; busy = true; button.disabled = cancel.disabled = passkeyButton.disabled = true; error.textContent = '';
      try { finish(await submit(Object.fromEntries(new FormData(form)))); }
      catch (failure) { if (reportError) reportError(failure.message); else error.textContent = failure.message; code.value = ''; code.focus(); }
      finally { busy = false; button.disabled = cancel.disabled = passkeyButton.disabled = false; }
    });
    document.body.append(dialog); dialog.showModal();
    (password ? form.elements.password : totp ? code : passkeyButton).focus();
  });
}

export function completeMfa(api, challenge, reportError) {
  const methods = challenge.methods || ['totp'];
  return verificationDialog({
    title: challenge.enrollment ? '绑定认证器' : '两步验证',
    message: challenge.enrollment
      ? '使用认证器扫描二维码，或使用下方手动密钥添加账号。密钥只在本次绑定时显示。'
      : '',
    totp: methods.includes('totp'),
    passkey: methods.includes('passkey') ? () => loginPasskey(api, challenge.challenge) : undefined,
    secret: challenge.secret,
    username: challenge.username,
    reportError,
    submit: fields => api('/api/auth/mfa', { method: 'POST', body: { challenge: challenge.challenge, code: fields.code } }),
  });
}

export function resetMfa(api, challenge, reportError) {
  return verificationDialog({
    title: challenge.enrollment ? '设置两步验证' : '重置两步验证',
    message: '扫描二维码或使用手动密钥添加新账号，再输入认证器当前显示的动态码。确认成功前，原认证器保持有效。',
    secret: challenge.secret,
    username: challenge.username,
    reportError,
    submit: fields => api('/api/mfa/reset/confirm', { method: 'POST', body: { challenge: challenge.challenge, code: fields.code } }),
  });
}

export function reauthenticate(api) {
  return verificationDialog({
    title: '再次验证管理员身份',
    message: '删除用户需要当前密码和新的动态码。验证通过后，24 小时内删除用户无需重复验证。刚登录时使用过的动态码需等待更新。',
    password: true,
    submit: fields => api('/api/admin/reauth', { method: 'POST', body: { password: fields.password, code: fields.code } }),
  });
}
