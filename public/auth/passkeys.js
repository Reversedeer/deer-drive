const decode = value => Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(value.length / 4) * 4, '=')), c => c.charCodeAt(0));
const encode = value => btoa(String.fromCharCode(...new Uint8Array(value))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

function serialize(credential) {
  const r = credential.response;
  const response = { clientDataJSON: encode(r.clientDataJSON) };
  if (r.attestationObject) {
    response.attestationObject = encode(r.attestationObject);
    response.transports = r.getTransports?.() || [];
  } else {
    response.authenticatorData = encode(r.authenticatorData);
    response.signature = encode(r.signature);
    response.userHandle = r.userHandle ? encode(r.userHandle) : null;
  }
  return {
    id: credential.id, rawId: encode(credential.rawId), type: credential.type,
    authenticatorAttachment: credential.authenticatorAttachment || undefined,
    clientExtensionResults: credential.getClientExtensionResults(), response
  };
}
function supported() {
  if (!window.isSecureContext || !window.PublicKeyCredential || !navigator.credentials) throw new Error('当前浏览器或连接不支持通行密钥');
}
export async function registerPasskey(api, verification, name) {
  supported();
  const { options, challengeId } = await api('/api/passkeys/register/options', { method: 'POST', body: { verification, name } });
  const publicKey = {
    ...options, challenge: decode(options.challenge), user: { ...options.user, id: decode(options.user.id) },
    excludeCredentials: (options.excludeCredentials || []).map(c => ({ ...c, id: decode(c.id) }))
  };
  const credential = await navigator.credentials.create({ publicKey });
  if (!credential) throw new Error('已取消通行密钥创建');
  await api('/api/passkeys/register/verify', { method: 'POST', body: { challengeId, response: serialize(credential) } });
}
export async function loginPasskey(api, challenge) {
  supported();
  const { options, challengeId, csrfToken } = await api('/api/passkeys/login/options', { method: 'POST', body: challenge ? { challenge } : {} });
  const publicKey = {
    ...options, challenge: decode(options.challenge),
    allowCredentials: options.allowCredentials?.map(c => ({ ...c, id: decode(c.id) }))
  };
  const credential = await navigator.credentials.get({ publicKey });
  if (!credential) throw new Error('已取消通行密钥登录');
  return api('/api/passkeys/login/verify', { method: 'POST', csrfToken, body: { challengeId, response: serialize(credential) } });
}
export function passkeysMarkup(passkeys, esc) {
  return `<h2>已添加的通行密钥（${passkeys.length}/5）</h2>
    ${passkeys.length ? `<div class="passkey-list">${passkeys.map(key => `<div class="passkey-row"><span>${esc(key.name)}</span><button class="button button-quiet button-sm" data-action="passkey-delete" data-id="${esc(key.id)}">解绑</button></div>`).join('')}</div>` : '<p class="muted">还没有添加通行密钥。</p>'}
    <div class="settings-form"><label class="field"><span>设备名称</span><input id="passkeyName" maxlength="60" required autocomplete="off" ${passkeys.length >= 5 ? 'disabled' : ''}></label>
    <button class="button button-primary" data-action="passkey-create" ${passkeys.length >= 5 ? 'disabled' : ''}>创建通行密钥</button></div>`;
}
