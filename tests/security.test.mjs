import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { createTestDirectory } from './test-output.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { rm, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { request as httpRequest } from 'node:http';
import { promisify } from 'node:util';
import { createApp } from '../server/app.mjs';
import { openDatabase, digest } from '../server/db.mjs';
import { AuthBudget, clientIP, ipRules, normalizeIP, encodeSecret, totp, verifyTotp, seal, unseal } from '../server/security.mjs';
import { totpUri } from '../public/auth/security-dialogs.js';
import { testAuthPath, loginEnvelope, sealEnvelope } from './test-crypto.mjs';

const password = 'Security-test-123!';
// Must satisfy schemas.setup.token (20-128 chars), so a short literal is rejected as 400.
const setupToken = 'test-setup-token-long-enough';
const runFile = promisify(execFile);
test('trusted proxy boundary handles IPv4/IPv6 and rejects malformed forwarded values', () => {
  const trusted = ipRules('127.0.0.1,2001:db8:1::/64');
  const req = (peer, value) => ({ socket: { remoteAddress: peer }, headers: { 'x-real-ip': value, 'x-forwarded-for': '8.8.8.8' } });
  assert.equal(clientIP(req('192.0.2.9', '127.0.0.1'), trusted), '192.0.2.9');
  assert.equal(clientIP(req('::ffff:127.0.0.1', '198.51.100.2'), trusted), '198.51.100.2');
  assert.equal(clientIP(req('2001:db8:1::3', '2001:db8:2::8'), trusted), '2001:db8:2::8');
  assert.equal(normalizeIP('::ffff:7f00:1'), '127.0.0.1');
  for (const value of [undefined, '1.2.3.4, 5.6.7.8', 'unknown', ['1.2.3.4'], '1.2.3.4:80', 'fe80::1%eth0']) assert.throws(() => clientIP(req('127.0.0.1', value), trusted));
  for (const rule of ['0.0.0.0/33', '::/129', 'hostname', '127.0.0.1/', '127.0.0.1/1/2']) assert.throws(() => ipRules(rule));
});

test('password logins queue in order and disconnected clients release their slots', async () => {
  const budget = new AuthBudget();
  const gate = Promise.withResolvers();
  const running = Array.from({ length: 4 }, (_, i) => budget.run('proxy', 'busy' + i, () => gate.promise));
  const socket = { destroyed: false };
  const cancelled = assert.rejects(budget.run('proxy', 'gone', () => assert.fail('disconnected'), socket), { status: 408 });
  const order = [];
  const waiting = Array.from({ length: 50 }, (_, i) =>
    budget.run('proxy', 'reader' + i, () => order.push(i), { destroyed: false }));
  assert.equal(budget.jobs, 4);
  assert.equal(order.length, 0);
  socket.destroyed = true;
  gate.resolve();
  await Promise.all([...running, cancelled, ...waiting]);
  assert.deepEqual(order, Array.from({ length: 50 }, (_, i) => i));
  assert.equal(budget.jobs, 0);
  assert.equal(budget.loginQueue.length, 0);
});

test('account failures span IPs, successful operations do not exhaust shared-IP budget', async () => {
  let now = 1000; const budget = new AuthBudget(() => now);
  for (let i = 0; i < 50; i++) await budget.run('proxy', `user${i}`, () => true);
  for (let i = 0; i < 10; i++) await assert.rejects(budget.run(`ip${i}`, i % 2 ? 'ADMIN' : 'admin', () => { throw Error('bad password'); }), /bad password/);
  await assert.rejects(budget.run('new-ip', 'admin', () => true), { status: 429 });
  assert.equal(await budget.run('new-ip', 'other', () => true), true);
  now += 15 * 60 * 1000;
  assert.equal(await budget.run('new-ip', 'admin', () => true), true);
  const releases = [];
  const jobs = Array.from({ length: 4 }, (_, i) => budget.run(`peer${i}`, `u${i}`, () => new Promise(resolve => releases.push(resolve))));
  await assert.rejects(budget.run('another', 'account', () => true), { status: 429 });
  releases.forEach(resolve => resolve(true)); await Promise.all(jobs);
  assert.equal(budget.jobs, 0);
});

test('TOTP matches all RFC 6238 SHA-1 vectors; replay and encrypted secret substitution fail', () => {
  const secret = encodeSecret(Buffer.from('12345678901234567890'));
  for (const [seconds, expected] of [[59, '94287082'], [1111111109, '07081804'], [1111111111, '14050471'], [1234567890, '89005924'], [2000000000, '69279037'], [20000000000, '65353130']]) {
    assert.equal(totp(secret, Math.floor(seconds / 30), 8), expected);
  }
  const now = 1234567890000, step = Math.floor(now / 30000), code = totp(secret, step);
  assert.equal(verifyTotp(secret, code, -1, now), step);
  assert.equal(verifyTotp(secret, code, step, now), null);
  assert.equal(verifyTotp(secret, code, -1, now + 90000), null);
  const key = Buffer.alloc(32, 7), encrypted = seal(secret, key, 'admin');
  assert.equal(unseal(encrypted, key, 'admin'), secret);
  assert.throws(() => unseal(encrypted, key, 'different-admin'));
  assert.throws(() => unseal(encrypted, Buffer.alloc(32, 8), 'admin'));
});

test('TOTP provisioning URI encodes issuer and username with fixed server parameters', () => {
  assert.equal(
    totpUri('user name+测试', 'ABC234', 'Deer Drive/本地'),
    'otpauth://totp/Deer%20Drive%2F%E6%9C%AC%E5%9C%B0:user%20name%2B%E6%B5%8B%E8%AF%95?secret=ABC234&issuer=Deer%20Drive%2F%E6%9C%AC%E5%9C%B0&algorithm=SHA1&digits=6&period=30',
  );
});

test('every signed-in user can replace MFA after password verification', async () => fixture(async f => {
  const admin = f.client(); await enroll(f, admin);
  const created = await admin.request('/api/admin/users', { username: 'reader', password, role: 'user' });
  assert.equal(created.status, 201);
  const reader = f.client('203.0.113.9');
  const firstLogin = await reader.request('/api/login', { username: 'reader', password });
  assert.equal(firstLogin.status, 200); assert.equal((await reader.request('/api/me')).result.user.mfaEnabled, false);
  const secondSession = f.client('203.0.113.9');
  assert.equal((await secondSession.request('/api/login', { username: 'reader', password })).status, 200);

  const denied = await reader.request('/api/identity/verify', { currentPassword: 'Wrong-password-123!', action: 'mfa' });
  assert.equal(denied.status, 400); assert.equal(denied.result.verification, undefined);
  const wrongAction = await reader.request('/api/identity/verify', { currentPassword: password, action: 'password' });
  assert.equal((await reader.request('/api/mfa/reset', { verification: wrongAction.result.verification })).status, 403,
    'identity proof is bound to the chosen operation');
  const identity = await reader.request('/api/identity/verify', { currentPassword: password, action: 'mfa' });
  const start = await reader.request('/api/mfa/reset', { verification: identity.result.verification });
  assert.equal(start.status, 202); assert.equal(start.result.enrollment, true);
  assert.equal(start.result.username, 'reader'); assert.match(start.result.secret, /^[A-Z2-7]+$/);
  assert.equal(JSON.stringify(start.result).includes('otpauth://'), false, 'provisioning URI is never sent or stored by the server');
  assert.equal((await reader.request('/api/mfa/reset/confirm', { challenge: start.result.challenge, code: '000000' })).status, 400);
  assert.equal((await reader.request('/api/mfa/reset/confirm', { challenge: start.result.challenge, code: f.code(start.result.secret) })).status, 200);
  const me = await reader.request('/api/me');
  assert.equal(me.status, 200, 'current verified session survives replacement');
  assert.equal(me.result.user.mfaEnabled, true, 'UI receives the account MFA state');
  assert.equal((await secondSession.request('/api/me')).status, 401, 'other sessions are revoked');

  await reader.request('/api/logout', {});
  const login = await reader.request('/api/login', { username: 'reader', password });
  assert.equal(login.status, 202); assert.equal(login.result.enrollment, false); assert.equal(login.result.secret, undefined);
  f.advance(30000);
  assert.equal((await reader.request('/api/auth/mfa', { challenge: login.result.challenge, code: f.code(start.result.secret) })).status, 200);
  assert.equal((await reader.request('/api/me')).status, 200);
}));

test('existing MFA secrets stay usable when enforcement is optional', async () => fixture(async f => {
  const admin = f.client();
  const { secret } = await enroll(f, admin);

  // Local and test launches may disable required enrollment, but accounts that already bound an
  // authenticator must still be able to log in. The encryption key therefore has to be loaded
  // whenever MFA rows exist, not only when this process is enforcing MFA.
  await f.restart({ requireMfa: false });
  const fresh = f.client();
  const pending = await fresh.request('/api/admin/login', { username: 'admin', password });
  assert.equal(pending.status, 202);
  assert.equal(pending.result.methods.includes('totp'), true);
  f.advance(30000);
  assert.equal((await fresh.request('/api/auth/mfa', { challenge: pending.result.challenge, code: f.code(secret) })).status, 200);
  assert.equal((await fresh.request('/api/admin/users')).status, 200);
}));

test('existing MFA stays valid until a replacement code is confirmed', async () => fixture(async f => {
  const admin = f.client(); const { secret: oldSecret } = await enroll(f, admin);
  const identity = await admin.request('/api/identity/verify', { currentPassword: password, action: 'mfa' });
  const start = await admin.request('/api/mfa/reset', { verification: identity.result.verification });
  assert.equal(start.status, 202); assert.equal(start.result.enrollment, false);
  assert.notEqual(start.result.secret, oldSecret);

  const oldLogin = f.client();
  const pending = await oldLogin.request('/api/admin/login', { username: 'admin', password });
  assert.equal(pending.status, 202);
  f.advance(30000);
  assert.equal((await oldLogin.request('/api/auth/mfa', { challenge: pending.result.challenge, code: f.code(oldSecret) })).status, 200,
    'starting a reset must not disable the current authenticator');

  assert.equal((await admin.request('/api/mfa/reset/confirm', { challenge: start.result.challenge, code: f.code(start.result.secret) })).status, 200);
  const fresh = f.client();
  const login = await fresh.request('/api/admin/login', { username: 'admin', password });
  assert.equal(login.status, 202);
  f.advance(30000);
  assert.equal((await fresh.request('/api/auth/mfa', { challenge: login.result.challenge, code: f.code(oldSecret) })).status, 400,
    'old authenticator stops working only after successful replacement');
  assert.equal((await fresh.request('/api/auth/mfa', { challenge: login.result.challenge, code: f.code(start.result.secret) })).status, 200);
}));

async function fixture(work, options = {}) {
  const dataDir = await createTestDirectory('deer-security-');
  let clock = 1800000000000;
  let app, origin = '';
  const start = async (extra = {}) => {
    app = await createApp({ dataDir, minFreeBytes: 0, setupToken, trustedProxies: '127.0.0.1', adminAllowedIps: '198.51.100.8', securityNow: () => clock, ...options, ...extra });
    await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
    // When a production origin is configured the app rejects any other Host, so tests
    // must address it by that host over plain HTTP rather than by the loopback address.
    origin = options.publicOrigin || extra.publicOrigin || '';
    return `http://127.0.0.1:${app.server.address().port}`;
  };
  let base = await start();
  const client = (ip = '198.51.100.8') => ({
    cookie: '', csrf: '', ip,
    // With a configured PUBLIC_ORIGIN the app requires a matching Host header; fetch
    // forbids overriding Host, so use the node HTTP client for that case.
    host: () => (origin ? new URL(origin).host : ''),
    // A session is only established once a session cookie is issued for this surface.
    hasSession() { return /(?:^|;\s*)deer_(?:admin_)?session=/.test(this.cookie); },
    async send(url, body, method, headers) {
      // Both transports return the same plain shape; fetch cannot set Host, so a
      // configured PUBLIC_ORIGIN routes through the node HTTP client instead.
      if (!origin) {
        const response = await fetch(base + url, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
        const text = await response.text();
        return {
          status: response.status, result: text ? JSON.parse(text) : {},
          headers: { get: name => response.headers.get(name) },
          cookies: typeof response.headers.getSetCookie === 'function'
            ? response.headers.getSetCookie()
            : [response.headers.get('set-cookie')].filter(Boolean),
        };
      }
      return new Promise((resolve, reject) => {
        const encoded = body === undefined ? null : JSON.stringify(body);
        const request = httpRequest(base + url, { method, headers: { ...headers, host: new URL(origin).host } }, response => {
          let text = ''; response.setEncoding('utf8'); response.on('data', part => { text += part; });
          response.on('end', () => resolve({
            status: response.statusCode, result: text ? JSON.parse(text) : {},
            headers: { get: name => (response.headers[name.toLowerCase()] ?? []).join(', ') || null },
            cookies: response.headers['set-cookie'] ?? [],
          }));
        });
        request.on('error', reject);
        request.end(encoded ?? undefined);
      });
    },
    async delayed(url, body, method = 'POST') {
      const encoded = JSON.stringify(body);
      const headers = {
        origin: origin || base, 'x-real-ip': this.ip, cookie: this.cookie, 'x-csrf-token': this.csrf,
        'content-type': 'application/json', 'content-length': Buffer.byteLength(encoded),
        ...(origin ? { host: new URL(origin).host } : {}),
      };
      let request;
      const result = new Promise((resolve, reject) => {
        request = httpRequest(base + url, { method, headers }, response => {
          let text = ''; response.setEncoding('utf8'); response.on('data', part => { text += part; });
          response.on('end', () => resolve({ status: response.statusCode, result: JSON.parse(text) }));
        });
        request.on('error', reject); request.write(encoded.slice(0, 1));
      });
      // Deliver headers/first body byte, then exercise revocation while body parsing waits.
      await new Promise(resolve => setTimeout(resolve, 50));
      return { finish() { request.end(encoded.slice(1)); return result; } };
    },
    async request(url, body, method = body === undefined ? 'GET' : 'POST', extra = {}) {
      // Every write needs an exact Origin; login also needs the RSA/AES envelope and the
      // challenge CSRF token, because plaintext credentials are no longer accepted.
      const headers = { origin: origin || base, 'x-real-ip': this.ip, ...(this.cookie ? { cookie: this.cookie } : {}) };
      let payload = body;
      if (body !== undefined) headers['content-type'] = 'application/json';
      if (['/api/login', '/api/admin/login'].includes(url) && body?.username && body?.password) {
        const challenge = await this.request('/api/auth/credential-challenge');
        payload = loginEnvelope(challenge.result, body.username, body.password);
        headers['x-csrf-token'] = challenge.result.csrfToken;
      } else if (method !== 'GET' && method !== 'HEAD' && this.csrf) {
        headers['x-csrf-token'] = this.csrf;
      }
      Object.assign(headers, extra);
      const path = await testAuthPath(url, JSON.stringify([base, headers['x-real-ip'], this.host()]), async endpoint =>
        (await this.send(endpoint, undefined, 'GET', headers)).result);
      const response = await this.send(path, payload, method, headers);
      // A browser keeps deer_session and deer_admin_session side by side; replacing the whole
      // jar would silently drop the admin cookie when the same client also uses /api/login.
      const jar = new Map((this.cookie ? this.cookie.split('; ') : []).filter(Boolean).map(pair => pair.split('=')));
      for (const raw of response.cookies ?? []) {
        const [name, value] = raw.split(';', 1)[0].split('=');
        if (!name) continue;
        if (value) jar.set(name, value); else jar.delete(name);
      }
      this.cookie = [...jar].map(([name, value]) => `${name}=${value}`).join('; ');
      if (response.result?.csrfToken) this.csrf = response.result.csrfToken;
      return { status: response.status, result: response.result, headers: response.headers, cookies: response.cookies };
    },
  });
  try {
    await work({ reauthMs: options.reauthMs ?? 24 * 60 * 60 * 1000, client, dataDir, advance: ms => { clock += ms; }, code: (secret, offset = 0) => totp(secret, Math.floor(clock / 30000) + offset), async restart(extra) { await app.close(); base = await start(extra); }, async stopped(work) { await app.close(); return work(); } });
  } finally { if (app) await app.close(); await rm(dataDir, { recursive: true, force: true }); }
}

async function enroll(f, admin) {
  const first = await admin.request('/api/setup', { username: 'admin', password, token: setupToken });
  assert.equal(first.status, 202); assert.equal(first.result.enrollment, true); assert.equal(admin.hasSession(), false);
  assert.equal((await admin.request('/api/admin/users')).status, 401);
  const secret = first.result.secret;
  const result = await admin.request('/api/auth/mfa', { challenge: first.result.challenge, code: f.code(secret) });
  assert.equal(result.status, 200); assert.ok(admin.cookie);
  return { secret, user: (await admin.request('/api/admin/session')).result.user };
}

test('MFA enrollment, step-up, role changes, password resets, and normal users over real HTTP', async () => fixture(async f => {
  const admin = f.client(), outsider = f.client('203.0.113.9');
  assert.equal((await outsider.request('/api/setup', {})).status, 403);
  const { secret } = await enroll(f, admin);
  assert.equal((await admin.request('/api/admin/users')).status, 200);
  const payload = { username: 'reader', password, role: 'user' };
  // A fresh MFA login grants recent-auth (reauthUntil = now + 24h), so the first
  // sensitive write is already authorized; see project.md "二次验证范围".
  const created = await admin.request('/api/admin/users', payload);
  assert.equal(created.status, 201); assert.ok(created.result.user?.id);
  const readerId = created.result.user.id;
  assert.equal((await admin.request('/api/admin/reauth', { password, code: f.code(secret) })).status, 400, 'enrollment OTP cannot be replayed');
  f.advance(30000);
  assert.equal((await admin.request('/api/admin/reauth', { password, code: f.code(secret) })).status, 200);
  assert.equal((await outsider.request('/api/login', { username: 'reader', password })).status, 200);
  assert.equal((await outsider.request('/api/me')).status, 200);
  assert.equal((await outsider.request('/api/admin/users')).status, 403);
  assert.equal((await outsider.request('/api/login', { username: 'admin', password })).status, 403, 'ordinary login cannot bypass admin IP rule');
  const stolen = f.client('203.0.113.9'); stolen.cookie = admin.cookie;
  assert.equal((await stolen.request('/api/me')).status, 403, 'existing admin cookies remain network restricted');
  const other = f.client(); const login = await other.request('/api/login', { username: 'admin', password });
  assert.equal(login.status, 202); assert.equal(other.hasSession(), false); assert.equal(login.result.secret, undefined);
  assert.equal((await other.request('/api/auth/mfa', { challenge: login.result.challenge, code: f.code(secret) })).status, 400);
  f.advance(30000);
  assert.equal((await other.request('/api/auth/mfa', { challenge: login.result.challenge, code: f.code(secret) })).status, 200);
  assert.equal((await other.request('/api/auth/mfa', { challenge: login.result.challenge, code: f.code(secret) })).status, 401);
  assert.equal((await admin.request(`/api/admin/users/${readerId}`, { role: 'admin' }, 'PATCH')).status, 200);
  assert.equal((await outsider.request('/api/me')).status, 401, 'promotion invalidates password-only sessions');
  f.advance(5 * 60 * 1000);
  // Only bulk user deletion requires recent-auth; PATCH (role/status/limits) does not,
  // and the 24h recent-auth window from the MFA login is still open here anyway.
  assert.equal((await admin.request(`/api/admin/users/${readerId}`, { enabled: false }, 'PATCH')).status, 200);
  assert.equal((await admin.request(`/api/admin/users/${readerId}`, { enabled: true }, 'PATCH')).status, 200);
  f.advance(30000);
  assert.equal((await admin.request('/api/admin/reauth', { password, code: f.code(secret) })).status, 200);
  const identity = await admin.request('/api/identity/verify', { currentPassword: password, action: 'password' });
  assert.equal((await admin.request('/api/password', { verification: identity.result.verification, newPassword: password + 'new', confirmPassword: password + 'new' })).status, 200);
  assert.equal((await other.request('/api/me')).status, 401);
  assert.equal((await admin.request('/api/me')).status, 200, 'password change preserves verified status in rotated session');
  // The rotated admin session is re-issued with a fresh 24h recent-auth window.
  assert.equal((await admin.request('/api/admin/users')).status, 200, 'rotated session keeps step-up privilege');
}));

test('MFA state survives restart, expired challenges fail, offline reset (when spawnable)', async t => fixture(async f => {
  const admin = f.client(); const { secret, user } = await enroll(f, admin);
  const cookie = admin.cookie;
  // A trusted cookie established at enrollment means the next /api/admin/login is
  // accepted without a new challenge; a fresh client is what proves MFA is enforced.
  const fresh = f.client();
  const login = await fresh.request('/api/admin/login', { username: 'admin', password });
  assert.equal(login.status, 202); assert.equal(login.result.enrollment, false);
  assert.equal((await fresh.request('/api/me')).status, 401, 'no session before MFA');
  f.advance(5 * 60 * 1000 + 1);
  assert.equal((await fresh.request('/api/auth/mfa', { challenge: login.result.challenge, code: f.code(secret) })).status, 401, 'expired challenge');
  await f.restart();
  assert.equal((await admin.request('/api/me')).status, 200, 'verified session survives restart');
  const relogin = await f.client().request('/api/admin/login', { username: 'admin', password });
  assert.equal(relogin.status, 202); assert.equal(relogin.result.enrollment, false);
  const verified = f.client();
  assert.equal((await verified.request('/api/auth/mfa', { challenge: relogin.result.challenge, code: f.code(secret) })).status, 200);
  await f.stopped(async () => {
    const db = openDatabase(path.join(f.dataDir, 'deer-drive.sqlite'));
    try {
      const stored = db.prepare('SELECT secret FROM admin_mfa WHERE userId=?').get(user.id);
      assert.notEqual(stored.secret, secret); assert.equal(stored.secret.includes(secret), false);
      const key = await readFile(path.join(f.dataDir, 'mfa-key'));
      assert.equal(unseal(stored.secret, key, user.id), secret);
    } finally { db.close(); }
  });
  // The offline reset helper is a separate process; this sandbox refuses to spawn one,
  // so exercise it only where spawning works and report it as skipped otherwise.
  let spawnable = true;
  try { await runFile(process.execPath, ['-e', 'process.exit(0)']); }
  catch (error) { spawnable = error.code !== 'EPERM'; }
  if (!spawnable) { t.diagnostic('offline reset needs a spawnable process (sandbox returned EPERM)'); t.skip('offline reset needs a spawnable process'); return; }
  await f.stopped(() => runFile(process.execPath, ['server/reset-mfa.mjs', 'admin', '--confirm'], { env: { ...process.env, DATA_DIR: f.dataDir } }));
  await f.restart(); admin.cookie = cookie;
  assert.equal((await admin.request('/api/me')).status, 401);
  const reset = await admin.request('/api/admin/login', { username: 'admin', password });
  assert.equal(reset.status, 202); assert.equal(reset.result.enrollment, true); assert.notEqual(reset.result.secret, secret);
}));

test('upgrade revokes password-only sessions and admin links without altering file metadata', async () => fixture(async f => {
  const admin = f.client();
  const setup = await admin.request('/api/setup', { username: 'admin', password, token: setupToken });
  assert.equal(setup.status, 201);
  const adminId = (await admin.request('/api/admin/session')).result.user.id;
  const oldCookie = admin.cookie;
  const fileId = '11111111-1111-4111-8111-111111111111';
  await f.stopped(async () => {
    const db = openDatabase(path.join(f.dataDir, 'deer-drive.sqlite'));
    try {
      assert.equal(db.prepare('SELECT mfaVerified FROM sessions WHERE token=?').get(digest(oldCookie.split('=')[1])).mfaVerified, 0);
      db.prepare("INSERT INTO files(id,name,size,sha256,folder,visibility,ownerId,createdAt) VALUES(?,'original.txt',4,?,'','private',?,?)").run(fileId, digest('data'), adminId, new Date().toISOString());
      db.prepare('INSERT INTO links(token,userId,fileId,expires) VALUES(?,?,?,?)').run(digest('old-link'), adminId, fileId, Date.now() + 60000);
      await writeFile(path.join(f.dataDir, 'files', fileId), 'data');
    } finally { db.close(); }
  });
  await f.restart({ requireMfa: true });
  assert.equal((await admin.request('/api/me')).status, 401);
  assert.equal((await admin.request('/api/login', { username: 'admin', password })).result.enrollment, true);
  await f.stopped(async () => {
    const db = openDatabase(path.join(f.dataDir, 'deer-drive.sqlite'));
    try {
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM links').get().n, 0);
      assert.equal(db.prepare('SELECT name FROM files WHERE id=?').get(fileId).name, 'original.txt');
      assert.equal(await readFile(path.join(f.dataDir, 'files', fileId), 'utf8'), 'data');
    } finally { db.close(); }
  });
}, { requireMfa: false }));

test('HTTP account throttling cannot be bypassed by changing trusted forwarded client IP', async () => fixture(async f => {
  const admin = f.client(); await enroll(f, admin);
  for (let i = 0; i < 10; i++) {
    const attacker = f.client(`203.0.113.${i + 1}`);
    assert.equal((await attacker.request('/api/login', { username: i % 2 ? 'ADMIN' : 'admin', password: 'incorrect' })).status, 401);
  }
  const blocked = await admin.request('/api/login', { username: 'admin', password });
  assert.equal(blocked.status, 429); assert.ok(blocked.headers.get('retry-after'));
  assert.equal((await admin.request('/api/admin/users')).status, 200, 'existing verified session is not blocked by login brute force');
}));

test('MFA challenge fails after administrator is disabled and cannot leak secrets through user APIs', async () => fixture(async f => {
  const admin = f.client(); const { secret } = await enroll(f, admin);
  f.advance(30000);
  assert.equal((await admin.request('/api/admin/reauth', { password, code: f.code(secret) })).status, 200);
  const added = await admin.request('/api/admin/users', { username: 'second', password, role: 'admin' });
  const second = f.client(); const pending = await second.request('/api/login', { username: 'second', password });
  assert.equal(pending.status, 202);
  assert.equal((await admin.request(`/api/admin/users/${added.result.user.id}`, { enabled: false }, 'PATCH')).status, 200);
  assert.equal((await second.request('/api/auth/mfa', { challenge: pending.result.challenge, code: f.code(pending.result.secret) })).status, 401);
  const users = await admin.request('/api/admin/users');
  assert.equal(JSON.stringify(users.result).includes(secret), false);
  assert.equal(Object.hasOwn(users.result.users[0], 'password'), false);
}));

test('Secure cookie and exact origin are applied; untrusted forwarding never grants network access', async () => fixture(async f => {
  const admin = f.client();
  const setup = await admin.request('/api/setup', { username: 'admin', password, token: setupToken });
  assert.equal(setup.status, 201); assert.match(setup.headers.get('set-cookie'), /; Secure/);
  assert.match(setup.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/);
  assert.equal((await admin.request('/api/login', { username: 'admin', password }, 'POST', { origin: 'https://evil.example' })).status, 403);
  assert.equal((await admin.request('/api/login', { username: 'admin', password }, 'POST', { origin: 'https://download.reversedeer.com' })).status, 200);
  await f.restart({ trustedProxies: '' });
  assert.equal((await admin.request('/api/admin/users')).status, 403);
  assert.equal((await admin.request('/api/login', { username: 'admin', password })).status, 403);
}, { requireMfa: false, secureCookie: true, publicOrigin: 'https://download.reversedeer.com' }));

test('production rejects insecure or missing configuration before opening a database', async () => {
  // In-process instead of spawning node, so the guard is verifiable without a subprocess.
  // createApp throws before mkdir/loadLoginKeys, so no key generation or data dir is needed.
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    await assert.rejects(
      () => createApp({ secureCookie: false, publicOrigin: 'http://example.test', trustedProxies: '', adminAllowedIps: '', requireMfa: true }),
      /Production requires/,
    );
    await assert.rejects(
      () => createApp({ secureCookie: true, publicOrigin: 'https://download.reversedeer.com', trustedProxies: '', adminAllowedIps: '', requireMfa: true }),
      /Production requires/,
    );
  } finally {
    if (previous === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = previous;
  }
});

test('production allows explicit MFA-only administrator access when client IPs are dynamic', async () => {
  const dataDir = await createTestDirectory('deer-mfa-only-');
  const previous = { NODE_ENV: process.env.NODE_ENV, COOKIE_SECURE: process.env.COOKIE_SECURE, PUBLIC_ORIGIN: process.env.PUBLIC_ORIGIN, TRUSTED_PROXIES: process.env.TRUSTED_PROXIES, ADMIN_ACCESS_MODE: process.env.ADMIN_ACCESS_MODE, ADMIN_ALLOWED_IPS: process.env.ADMIN_ALLOWED_IPS };
  Object.assign(process.env, {
    NODE_ENV: 'production', COOKIE_SECURE: 'true', PUBLIC_ORIGIN: 'https://download.reversedeer.com',
    TRUSTED_PROXIES: '127.0.0.1', ADMIN_ACCESS_MODE: 'mfa-only', ADMIN_ALLOWED_IPS: '',
  });
  try {
    // Succeeds only because mfa-only waives the IP allowlist while still enforcing MFA.
    const app = await createApp({ dataDir, setupToken: 'dynamic-ip-token-long-enough', minFreeBytes: 0 });
    await app.close();
  } finally {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('slow request bodies cannot outlive step-up or revive a disabled account through password change', async () => fixture(async f => {
  const admin = f.client(); const { secret } = await enroll(f, admin);
  f.advance(30000);
  assert.equal((await admin.request('/api/admin/reauth', { password, code: f.code(secret) })).status, 200);
  const created = await admin.request('/api/admin/users', { username: 'lateuser', password });
  assert.equal(created.status, 201);
  const before = (await admin.request('/api/admin/users')).result.users.length;
  // Bulk deletion is the only operation that re-checks recent-auth (app.mjs:745).
  const pendingDelete = await admin.delayed('/api/admin/users', { ids: [created.result.user.id] }, 'DELETE');
  // Exceed the shortened recent-auth window while staying inside the 60min session TTL,
  // so this proves the mid-request re-check rather than mere session expiry.
  f.advance(f.reauthMs + 1000);
  const denied = await pendingDelete.finish();
  assert.equal(denied.status, 403);
  assert.equal(denied.result.error?.code, 'REAUTH_REQUIRED');
  assert.equal((await admin.request('/api/admin/users')).result.users.length, before, 'revoked request must not delete');
  assert.equal((await admin.request('/api/admin/reauth', { password, code: f.code(secret) })).status, 200);
  const added = await admin.request('/api/admin/users', { username: 'reader', password });
  assert.equal(added.status, 201);
  const reader = f.client('203.0.113.4');
  assert.equal((await reader.request('/api/login', { username: 'reader', password })).status, 200);
  const identity = await reader.request('/api/identity/verify', { currentPassword: password, action: 'password' });
  const pendingPassword = await reader.delayed('/api/password', { verification: identity.result.verification, newPassword: password + 'changed', confirmPassword: password + 'changed' });
  assert.equal((await admin.request(`/api/admin/users/${added.result.user.id}`, { enabled: false }, 'PATCH')).status, 200);
  assert.equal((await pendingPassword.finish()).status, 401, 'disabled account cannot finish a password change');
  assert.equal((await admin.request(`/api/admin/users/${added.result.user.id}`, { enabled: true }, 'PATCH')).status, 200);
  assert.equal((await reader.request('/api/login', { username: 'reader', password })).status, 200, 'revoked request did not change password');
}, { reauthMs: 5 * 60 * 1000 }));

test('MFA challenge pool is bounded per account and auth failures omit credentials from logs', async () => fixture(async f => {
  const admin = f.client(); const { secret } = await enroll(f, admin);
  // A fresh client has no trust cookie, so each login really yields an MFA challenge.
  const pending = [];
  for (let i = 0; i < 6; i++) {
    const attempt = await f.client().request('/api/admin/login', { username: 'admin', password });
    assert.equal(attempt.status, 202);
    pending.push(attempt.result);
  }
  f.advance(30000);
  const expired = f.client();
  assert.equal((await expired.request('/api/auth/mfa', { challenge: pending[0].challenge, code: f.code(secret) })).status, 401, 'oldest challenge evicted');
  const verified = f.client();
  assert.equal((await verified.request('/api/auth/mfa', { challenge: pending[5].challenge, code: f.code(secret) })).status, 200, 'newest challenge accepted');
  const wrong = 'Never-write-this-password';
  assert.equal((await admin.request('/api/login', { username: 'admin', password: wrong })).status, 401);
  // Auth failures are telemetry: they live in request_logs, not in the key-operation trail.
  const requests = (await admin.request('/api/admin/requests')).result.requests;
  assert.ok(requests.some(row => row.path === '/api/login' && row.status === 401), 'failed login is in the request log');
  const logs = (await admin.request('/api/admin/logs')).result.logs;
  assert.equal(logs.some(row => row.action === 'auth_failed'), false, 'auth failures stay out of the operations log');
  // Whichever log we read, no credential, secret or challenge token may appear in it.
  const text = JSON.stringify([...logs, ...requests]);
  for (const sensitive of [wrong, password, secret, pending[5].challenge]) assert.equal(text.includes(sensitive), false, 'logs must not contain credentials');
}));

test('passkey verification issues a session and returns only success', async () => {
  const origin = 'https://download.example.test';
  await fixture(async f => {
    const admin = f.client();
    await admin.request('/api/setup', { username: 'admin', password, token: setupToken });
    const user = (await admin.request('/api/admin/session')).result.user;
    const id = randomBytes(32).toString('base64url');
    const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const { x, y } = publicKey.export({ format: 'jwk' });
    // COSE EC2 key with ES256, P-256, and the two 32-byte coordinates.
    const cose = Buffer.concat([Buffer.from('a5010203262001215820', 'hex'), Buffer.from(x, 'base64url'),
      Buffer.from('225820', 'hex'), Buffer.from(y, 'base64url')]);
    await f.stopped(async () => {
      const db = openDatabase(path.join(f.dataDir, 'deer-drive.sqlite'));
      try {
        db.prepare('INSERT INTO passkeys(id,userId,name,rpId,publicKey,createdAt) VALUES(?,?,?,?,?,?)')
          .run(id, user.id, 'test key', new URL(origin).hostname, cose, new Date().toISOString());
      } finally { db.close(); }
    });
    await f.restart();
    const client = f.client();
    const { result: start } = await client.request('/api/passkeys/login/options', {});
    assert.deepEqual(Object.keys(start).sort(), ['challengeId', 'csrfToken', 'options']);
    const clientData = Buffer.from(JSON.stringify({ type: 'webauthn.get', origin, challenge: start.options.challenge }));
    const sha = input => createHash('sha256').update(input).digest();
    const authenticatorData = Buffer.concat([sha(start.options.rpId), Buffer.from([5, 0, 0, 0, 1])]);
    const signature = sign('sha256', Buffer.concat([authenticatorData, sha(clientData)]), privateKey);
    const verified = await client.request('/api/passkeys/login/verify', { challengeId: start.challengeId,
      response: { id, rawId: id, type: 'public-key', clientExtensionResults: {}, response: {
        authenticatorData: authenticatorData.toString('base64url'), clientDataJSON: clientData.toString('base64url'),
        signature: signature.toString('base64url'), userHandle: Buffer.from(user.id).toString('base64url'),
      } } });
    assert.equal(verified.status, 200, JSON.stringify(verified.result));
    assert.deepEqual(verified.result, { ok: true });
    assert.ok(client.hasSession());
    const me = await client.request('/api/me');
    assert.equal(me.result.user.id, user.id);
    assert.ok(me.result.csrfToken);
  }, { publicOrigin: origin, requireMfa: false });
});

async function requestRecovery(client, payload) {
  const { result: challenge } = await client.request('/api/auth/credential-challenge');
  const body = sealEnvelope(challenge, payload.action === 'verify' ? { email: 'member@example.test', ...payload } : payload);
  return client.request('/api/auth/password-recovery', body, 'POST', { 'x-csrf-token': challenge.csrfToken });
}

test('authentication pages require a server-issued id for the original source', async () => fixture(async f => {
  const first = f.client('203.0.113.9');
  const another = f.client('203.0.113.10');
  const minted = await first.request('/api/auth/session');
  assert.equal(minted.status, 200);
  assert.match(minted.result.auth_page, /^[a-f0-9]{32}$/);
  const query = '?auth_page=' + minted.result.auth_page;
  assert.equal((await first.request('/api/auth/credential-challenge' + query)).status, 200);
  assert.equal((await another.request('/api/auth/credential-challenge' + query)).status, 401);
  f.advance(30 * 60_000);
  assert.equal((await first.request('/api/auth/credential-challenge' + query)).status, 401);
}));

test('password recovery stages require a live account and the bound email', async () => fixture(async f => {
  const admin = f.client();
  await enroll(f, admin);
  await admin.request('/api/admin/users', { username: 'recovery-user', password });
  await admin.request('/api/admin/users', { username: 'disabled-user', password, enabled: false });
  const reader = f.client('203.0.113.9');
  assert.equal((await reader.request('/api/login', { username: 'recovery-user', password })).status, 200);
  assert.equal((await reader.request('/api/me')).result.user.emailRequired, true);
  assert.equal((await reader.request('/api/account/email', { email: 'invalid' })).status, 400);
  assert.equal((await reader.request('/api/account/email', { email: 'Member@example.test' })).status, 200);
  const profile = (await reader.request('/api/me')).result.user;
  assert.equal(profile.emailRequired, false);
  assert.equal(profile.email, undefined);
  assert.equal((await reader.request('/api/account/email', { email: 'another@example.test' })).status, 409);
  const users = (await admin.request('/api/admin/users')).result.users;
  assert.equal(users.find(user => user.username === 'recovery-user').email, 'member@example.test');
  const visitor = f.client('203.0.113.9');
  for (const username of ['unknown-user', 'disabled-user']) {
    assert.equal((await requestRecovery(visitor, { action: 'start', username })).status, 401);
  }
  const canceled = await requestRecovery(visitor, { action: 'start', username: 'recovery-user' });
  const canceledVerified = await requestRecovery(visitor, { action: 'verify', ...canceled.result });
  assert.equal(canceledVerified.status, 200);
  assert.equal((await visitor.request('/api/auth/password-recovery/cancel', { cancelToken: canceled.result.flowToken })).status, 204);
  assert.equal((await requestRecovery(visitor, { action: 'reset', ...canceledVerified.result,
    newPassword: 'CanceledPassword1', confirmPassword: 'CanceledPassword1' })).status, 404);
  const started = await requestRecovery(visitor, { action: 'start', username: 'recovery-user' });
  assert.equal(started.status, 200);
  const flow = started.result;
  const newPassword = 'newpassword123';
  const reset = (replacement = newPassword, confirmPassword = replacement) =>
    requestRecovery(visitor, { action: 'reset', ...flow, newPassword: replacement, confirmPassword });
  assert.equal((await reset()).status, 403, 'the password step cannot be opened directly');
  const verify = { action: 'verify', ...flow };
  assert.equal((await requestRecovery(visitor, { ...verify, email: 'wrong@example.test' })).status, 401, 'email mismatch is rejected');
  assert.equal((await requestRecovery(f.client('203.0.113.10'), verify)).status, 404, 'the flow is bound to the source IP');
  assert.equal((await requestRecovery(visitor, { ...verify, flowToken: randomBytes(32).toString('base64url') })).status, 404);
  const verified = await requestRecovery(visitor, verify);
  assert.equal(verified.status, 200);
  assert.equal((await requestRecovery(visitor, verify)).status, 404);
  assert.equal((await reset()).status, 404, 'the pre-verification proof cannot reset a password');
  flow.flowToken = verified.result.flowToken;
  assert.equal((await requestRecovery(visitor, { ...verify, flowToken: flow.flowToken })).status, 409);
  assert.equal((await reset(newPassword, 'different123')).status, 400);
  assert.equal((await reset('lettersOnly')).status, 400);
  const samePassword = await reset(password);
  assert.equal(samePassword.status, 400);
  assert.equal(samePassword.result.error.message, '新密码不能与旧密码相同！');
  assert.equal((await reader.request('/api/me')).status, 200);
  assert.equal((await reset()).status, 200);
  assert.equal(visitor.hasSession(), false);
  assert.equal((await reader.request('/api/me')).status, 401);
  assert.equal((await reset()).status, 404, 'reset proof is single-use');
  assert.equal((await reader.request('/api/login', { username: 'recovery-user', password: newPassword })).status, 200);
}));

test('a user without a bound email needs an authenticated administrator to reset their password', async () => fixture(async f => {
  const admin = f.client();
  await enroll(f, admin);
  const created = await admin.request('/api/admin/users', { username: 'assisted-user', password });
  const visitor = f.client('203.0.113.9');
  const { result: flow } = await requestRecovery(visitor, { action: 'start', username: 'assisted-user' });
  assert.deepEqual(Object.keys(flow), ['flowToken']);
  assert.equal((await requestRecovery(visitor, { action: 'verify', ...flow })).status, 401, 'no bound email means verification always fails');
  const newPassword = 'Assisted1234';
  const change = { password: newPassword };
  const path = '/api/admin/users/' + created.result.user.id;
  assert.equal((await f.client().request(path, change, 'PATCH')).status, 401);
  assert.equal((await admin.request(path, change, 'PATCH', { 'x-csrf-token': 'invalid' })).status, 403);
  assert.equal((await admin.request(path, change, 'PATCH')).status, 200);
  assert.equal((await requestRecovery(visitor, { action: 'verify', ...flow })).status, 404);
  assert.equal((await visitor.request('/api/login', { username: 'assisted-user', password: newPassword })).status, 200);
}));

test('admin user actions change username, email and password independently', async () => fixture(async f => {
  const admin = f.client();
  await enroll(f, admin);
  const created = await admin.request('/api/admin/users', { username: 'original-user', password, downloadRate: 100, quotaBytes: 1234 });
  const id = created.result.user.id;
  const path = '/api/admin/users/' + id;
  const member = f.client('203.0.113.12');
  assert.equal((await member.request('/api/login', { username: 'original-user', password })).status, 200);
  assert.equal((await admin.request(path, { username: 'ADMIN' }, 'PATCH')).status, 409);
  assert.equal((await member.request('/api/me')).status, 200);
  assert.equal((await admin.request(path, { email: 'invalid' }, 'PATCH')).status, 400);
  assert.equal((await admin.request(path, { email: 'New@example.test' }, 'PATCH')).status, 200);
  assert.equal((await member.request('/api/me')).status, 401);
  assert.equal((await admin.request(path, { username: 'renamed-user' }, 'PATCH')).status, 200);
  assert.equal((await admin.request(path, { password: 'Replacement123' }, 'PATCH')).status, 200);
  assert.equal((await member.request('/api/login', { username: 'original-user', password: 'Replacement123' })).status, 401);
  assert.equal((await member.request('/api/login', { username: 'renamed-user', password: 'Replacement123' })).status, 200);
  const listed = (await admin.request('/api/admin/users')).result.users.find(user => user.id === id);
  assert.equal(listed.username, 'renamed-user');
  assert.equal(listed.email, 'new@example.test');
  assert.equal(listed.downloadRate, 100);
  assert.equal(listed.quotaBytes, 1234);
  assert.equal(listed.role, 'user');
  assert.equal(listed.enabled, true);
}));

test('recovery verification and reset grants expire independently', async () => fixture(async f => {
  const admin = f.client();
  await enroll(f, admin);
  await admin.request('/api/admin/users', { username: 'expiry-user', password });
  const reader = f.client('203.0.113.11');
  assert.equal((await reader.request('/api/login', { username: 'expiry-user', password })).status, 200);
  assert.equal((await reader.request('/api/account/email', { email: 'Member@example.test' })).status, 200);
  const visitor = f.client('203.0.113.11');
  const start = () => requestRecovery(visitor, { action: 'start', username: 'expiry-user' });
  const first = (await start()).result;
  f.advance(10 * 60_000);
  assert.equal((await requestRecovery(visitor, { action: 'verify', ...first })).status, 404);
  const flow = (await start()).result;
  const verified = await requestRecovery(visitor, { action: 'verify', ...flow });
  assert.equal(verified.status, 200);
  flow.flowToken = verified.result.flowToken;
  f.advance(5 * 60_000);
  assert.equal((await requestRecovery(visitor, { action: 'reset', ...flow, newPassword: 'Reset1234', confirmPassword: 'Reset1234' })).status, 404);
}));

test('ten failed reset verifications freeze the source and account for 24 hours, independently of sign-in', async () => fixture(async f => {
  const admin = f.client();
  await enroll(f, admin);
  const created = await admin.request('/api/admin/users', { username: 'freeze-user', password });
  assert.equal(created.status, 201);
  const source = f.client('203.0.113.22');
  const other = f.client('203.0.113.23');
  const start = (client, username) => requestRecovery(client, { action: 'start', username });
  const { result: flow } = await start(source, 'FREEZE-USER');
  const verify = () => requestRecovery(source, { action: 'verify', ...flow });
  for (let i = 0; i < 9; i++) assert.equal((await verify()).status, 401);
  const tenth = await verify();
  assert.equal(tenth.status, 429);
  assert.equal(tenth.headers.get('retry-after'), '86400');

  await f.restart();
  assert.equal((await start(other, 'freeze-user')).status, 429, 'another IP cannot bypass the account freeze');
  assert.equal((await start(source, 'other-user')).status, 429, 'the source lock also covers other submitted names');
  f.advance(30_000);
  const replacement = 'AdminReset1234';
  const reset = await admin.request(`/api/admin/users/${created.result.user.id}`,
    { password: replacement }, 'PATCH');
  assert.equal(reset.status, 200);
  assert.equal((await start(other, 'freeze-user')).status, 429, 'assisted reset alone does not lift the account freeze');
  assert.equal((await other.request('/api/login', { username: 'freeze-user', password: replacement })).status, 200);
  assert.equal((await start(other, 'freeze-user')).status, 200, 'successful login clears account protection');
  assert.equal((await start(source, 'freeze-user')).status, 429, 'source protection does not depend on the account');

  f.advance(24 * 60 * 60 * 1000);
  assert.equal((await start(source, 'other-user')).status, 401, 'source protection expires after 24 hours');
}));
