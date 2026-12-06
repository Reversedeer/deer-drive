import { generateRegistrationOptions, verifyRegistrationResponse, generateAuthenticationOptions, verifyAuthenticationResponse } from '@simplewebauthn/server';
import { randomToken, digest } from './db.mjs';

const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const TTL = 5 * 60 * 1000;

export function createPasskeyService({ get, all, run, now, publicOrigin }) {
  const pending = new Map();
  function context(req, configuredOrigin) {
    const origin = configuredOrigin || `http://${req.headers.host}`;
    const url = new URL(origin);
    if (url.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) fail(400, '通行密钥需要 HTTPS');
    // Both configured hosts can use the public site's RP ID when console is its subdomain.
    const publicHost = publicOrigin ? new URL(publicOrigin).hostname : url.hostname;
    const rpID = url.hostname === publicHost || url.hostname.endsWith(`.${publicHost}`) ? publicHost : url.hostname;
    return { origin, rpID };
  }
  function save(req, entry) {
    for (const [key, value] of pending) if (value.expires <= now()) pending.delete(key);
    if (entry.userId) for (const [key, value] of pending) if (value.userId === entry.userId) pending.delete(key);
    if (pending.size >= 1000) fail(429, '认证繁忙，请稍后重试');
    const challengeId = randomToken();
    pending.set(digest(challengeId), { ...entry, ip: req.clientIp, host: req.headers.host, expires: now() + TTL });
    return challengeId;
  }
  function take(req, id, type) {
    const key = digest(id), value = pending.get(key);
    pending.delete(key);
    if (!value || value.type !== type || value.expires <= now() || value.ip !== req.clientIp || value.host !== req.headers.host) fail(401, '通行密钥验证已过期');
    return value;
  }
  const count = userId => get('SELECT COUNT(*) AS n FROM passkeys WHERE userId=?', userId).n;
  const revoke = userId => { for (const [key, entry] of pending) if (entry.userId === userId) pending.delete(key); };
  return {
    revoke,
    available(req, origin, userId) {
      return all('SELECT id FROM passkeys WHERE userId=? AND rpId=?', userId, context(req, origin).rpID);
    },
    list: userId => all('SELECT id,name FROM passkeys WHERE userId=? ORDER BY createdAt', userId),
    remove(userId, id) {
      const row = get('SELECT name FROM passkeys WHERE id=? AND userId=?', id, userId);
      if (!row) fail(404, '通行密钥不存在');
      run('DELETE FROM passkeys WHERE id=? AND userId=?', id, userId);
      revoke(userId);
      return row.name;
    },
    async registerOptions(req, user, name, origin, session) {
      if (count(user.id) >= 5) fail(409, '最多绑定 5 个通行密钥');
      const ctx = context(req, origin);
      const options = await generateRegistrationOptions({
        rpName: 'DeerDrive', rpID: ctx.rpID, userName: user.username,
        userID: Buffer.from(user.id), attestationType: 'none', timeout: 60000,
        authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
        excludeCredentials: all('SELECT id FROM passkeys WHERE userId=? AND rpId=?', user.id, ctx.rpID),
      });
      const challengeId = save(req, { type: 'register', ...ctx, challenge: options.challenge, userId: user.id, password: user.password, session, name });
      return { options, challengeId };
    },
    async registerVerify(req, user, body, session, refreshUser) {
      const entry = take(req, body.challengeId, 'register');
      if (entry.session !== session || entry.userId !== user.id || entry.password !== user.password) fail(403, '请重新验证身份');
      let result;
      try {
        result = await verifyRegistrationResponse({ response: body.response, expectedChallenge: entry.challenge,
          expectedOrigin: entry.origin, expectedRPID: entry.rpID, requireUserVerification: true });
      } catch { fail(400, '通行密钥注册失败，请重新开始'); }
      const current = refreshUser();
      if (current.password !== entry.password || entry.expires <= now()) fail(403, '请重新验证身份');
      if (!result.verified) fail(400, '通行密钥注册失败');
      // No await between this limit check and insertion: concurrent enrollments cannot exceed five.
      if (count(user.id) >= 5) fail(409, '最多绑定 5 个通行密钥');
      const { credential } = result.registrationInfo;
      if (get('SELECT id FROM passkeys WHERE id=?', credential.id)) fail(409, '该通行密钥已绑定');
      run('INSERT INTO passkeys(id,userId,name,rpId,publicKey,counter,transports,createdAt) VALUES(?,?,?,?,?,?,?,?)',
        credential.id, user.id, entry.name, entry.rpID, Buffer.from(credential.publicKey), credential.counter,
        JSON.stringify(credential.transports || []), new Date(now()).toISOString());
      return entry.name;
    },
    async loginOptions(req, origin, kind, secondFactor = null) {
      const ctx = context(req, origin);
      const allowCredentials = secondFactor ? all('SELECT id FROM passkeys WHERE userId=? AND rpId=?', secondFactor.userId, ctx.rpID) : undefined;
      if (secondFactor && !allowCredentials.length) fail(400, '当前站点没有可用的通行密钥');
      const options = await generateAuthenticationOptions({ rpID: ctx.rpID, userVerification: 'required', timeout: 60000, allowCredentials });
      const csrfToken = randomToken();
      const challengeId = save(req, { type: 'login', ...ctx, authPage: req.authPage, challenge: options.challenge, kind, csrfToken, secondFactor });
      return { options, challengeId, csrfToken };
    },
    async loginVerify(req, body, requireCsrf) {
      const entry = take(req, body.challengeId, 'login');
      if (entry.authPage !== req.authPage) fail(401, '通行密钥验证已过期');
    requireCsrf(req, entry.csrfToken);
      const row = get('SELECT * FROM passkeys WHERE id=? AND rpId=?', String(body.response.id || ''), entry.rpID);
      const user = row && get('SELECT * FROM users WHERE id=?', row.userId);
      if (!user?.enabled || (entry.kind === 'admin' && user.role !== 'admin')) fail(401, '通行密钥验证失败');
      if (entry.secondFactor && (entry.secondFactor.userId !== user.id || entry.secondFactor.password !== user.password)) fail(401, '通行密钥验证失败');
      const userHandle = body.response.response?.userHandle;
      if ((!entry.secondFactor || userHandle != null) && userHandle !== Buffer.from(user.id).toString('base64url')) fail(401, '通行密钥验证失败');
      let result;
      try {
        result = await verifyAuthenticationResponse({ response: body.response,
          expectedChallenge: entry.challenge, expectedOrigin: entry.origin, expectedRPID: entry.rpID,
          requireUserVerification: true,
          credential: { id: row.id, publicKey: new Uint8Array(row.publicKey), counter: row.counter, transports: JSON.parse(row.transports) },
        });
      } catch { fail(401, '通行密钥验证失败'); }
      const current = get('SELECT * FROM users WHERE id=?', user.id);
      if (!result.verified || !current?.enabled || current.password !== user.password || current.role !== user.role || entry.expires <= now()) fail(401, '通行密钥验证失败');
      const updated = run('UPDATE passkeys SET counter=?,lastUsedAt=? WHERE id=? AND userId=? AND counter=?',
        result.authenticationInfo.newCounter, new Date(now()).toISOString(), row.id, user.id, row.counter);
      if (Number(updated.changes) !== 1) fail(401, '通行密钥已解绑或状态已更新');
      return { userId: user.id, kind: entry.kind, secondFactor: entry.secondFactor };
    },
  };
}
