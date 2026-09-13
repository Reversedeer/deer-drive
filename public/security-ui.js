// Secrets live only in this dialog, never in storage, URLs or third-party QR services.
function verificationDialog({ title, message, secret, password = false, submit, reportError }) {
  return new Promise((resolve, reject) => {
    const dialog = document.createElement('dialog');
    dialog.className = 'modal modal-compact';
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
    const error = document.createElement('p'); error.className = 'form-error'; error.setAttribute('role', 'alert');
    const actions = document.createElement('div'); actions.className = 'modal-actions';
    const cancel = document.createElement('button'); cancel.type = 'button'; cancel.className = 'button button-quiet'; cancel.textContent = '取消';
    const button = document.createElement('button'); button.className = 'button button-primary'; button.textContent = '验证并继续';
    actions.append(cancel, button); form.append(error, actions); dialog.append(form);
    let busy = false, finished = false;
    const finish = (result, failure) => {
      if (finished) return; finished = true;
      form.reset(); for (const input of form.querySelectorAll('input')) input.value = '';
      dialog.close(); dialog.remove();
      if (failure) reject(failure); else resolve(result);
    };
    cancel.addEventListener('click', () => finish(null, new Error('已取消验证')));
    dialog.addEventListener('cancel', event => { event.preventDefault(); if (!busy) finish(null, new Error('已取消验证')); });
    form.addEventListener('submit', async event => {
      event.preventDefault(); if (busy) return; busy = true; button.disabled = cancel.disabled = true; error.textContent = '';
      try { finish(await submit(Object.fromEntries(new FormData(form)))); }
      catch (failure) { if (reportError) reportError(failure.message); else error.textContent = failure.message; code.value = ''; code.focus(); }
      finally { busy = false; button.disabled = cancel.disabled = false; }
    });
    document.body.append(dialog); dialog.showModal();
    (password ? form.elements.password : code).focus();
  });
}

export function completeMfa(api, challenge, reportError) {
  return verificationDialog({
    title: challenge.enrollment ? '绑定管理员认证器' : '管理员双重验证',
    message: challenge.enrollment
      ? '在认证器中手动添加账号 DeerDrive，选择基于时间、6 位、30 秒。密钥只在绑定时显示；丢失认证器后需要服务器管理员离线重置。'
      : '请输入动态码。已使用的动态码不能重复使用；如刚验证过，请等待下一组。验证在 5 分钟后过期，届时请取消并重新登录。',
    secret: challenge.secret,
    reportError,
    submit: fields => api('/api/auth/mfa', { method: 'POST', body: { challenge: challenge.challenge, code: fields.code } }),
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
