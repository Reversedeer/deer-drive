import { createTestDirectory } from './test-output.mjs';
/**
 * Sign-up: invitation management, the registration endpoint, and the host ownership rules that
 * keep the three surfaces apart.
 *
 * These tests talk to the application over raw HTTP rather than fetch, because the point of
 * several of them is the Host header — and fetch refuses to set it.
 */
import assert from 'node:assert/strict';
import { readFile, rm } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

import { createApp } from '../server/app.mjs';
import { openDatabase } from '../server/db.mjs';
import { testAuthPath, sealEnvelope } from './test-crypto.mjs';
import { passwordFieldError } from '../public/shared/presentation.js';

const SETUP_TOKEN = 'registration-setup-token-long-enough';
const PUBLIC_ORIGIN = 'https://site.example.test';
const ADMIN_ORIGIN = 'https://console.example.test';
const ACCOUNT_ORIGIN = 'https://account.example.test';
const PUBLIC_HOST = new URL(PUBLIC_ORIGIN).host;
const ADMIN_HOST = new URL(ADMIN_ORIGIN).host;
const ACCOUNT_HOST = new URL(ACCOUNT_ORIGIN).host;
const ADMIN_PASSWORD = 'Admin-pass-123!';
const USER_PASSWORD = 'User-pass-123!';

async function startApp(options = {}) {
  const dataDir = await createTestDirectory('deer-register-');
  const app = await createApp({
    requireMfa: false,
    dataDir,
    setupToken: SETUP_TOKEN,
    minFreeBytes: 0,
    // Trusting loopback lets each request carry its own X-Real-IP, so one test can vary the source
    // address instead of every case sharing a single rate-limit bucket. mfa-only keeps adminNetwork
    // out of the way without widening the allowlist to the whole internet.
    trustedProxies: '127.0.0.1',
    adminAccessMode: 'mfa-only',
    ...options,
  });
  await new Promise((resolve, reject) => {
    app.server.once('error', reject);
    app.server.listen(0, '127.0.0.1', resolve);
  });
  app.baseUrl = `http://127.0.0.1:${app.server.address().port}`;
  app.localHost = new URL(app.baseUrl).host;
  app.dataDir = dataDir;
  return app;
}

async function withApp(options, callback) {
  const app = await startApp(options);
  try { return await callback(app); } finally {
    await app.close();
    await rm(app.dataDir, { recursive: true, force: true });
  }
}

/**
 * One raw HTTP call with full control over Host, Origin, cookies and X-Real-IP.
 * `origin: undefined` uses the address this app is listening on; `origin: null` sends no Origin
 * header at all, which is how the cross-site check is exercised.
 */
async function raw(app, path, { host, method = 'GET', origin, csrf, cookie, ip = '203.0.113.7', body, headers = {} } = {}) {
  path = await testAuthPath(path, JSON.stringify([app.baseUrl, host, ip]), async endpoint =>
    (await raw(app, endpoint, { host, origin, ip, headers })).json || {});
  const url = new URL(app.baseUrl);
  const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
  const finalHeaders = { host: host ?? app.localHost, 'x-real-ip': ip, ...headers };
  if (origin !== null) finalHeaders.origin = origin ?? app.baseUrl;
  if (csrf) finalHeaders['x-csrf-token'] = csrf;
  if (cookie) finalHeaders.cookie = cookie;
  if (payload) { finalHeaders['content-type'] = 'application/json'; finalHeaders['content-length'] = String(payload.length); }
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: url.hostname, port: url.port, path, method, headers: finalHeaders }, res => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { text += chunk; });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(text); } catch { /* a static asset or a redirect */ }
        resolve({ status: res.statusCode, headers: res.headers, text, json, setCookie: res.headers['set-cookie'] ?? [] });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

const cookieOf = response => response.setCookie.map(value => value.split(';', 1)[0]).join('; ');

async function challengeFor(app, { host, origin, ip } = {}) {
  const response = await raw(app, '/api/auth/credential-challenge', { host, origin, ip });
  assert.equal(response.status, 200, `challenge should be issued on ${host ?? app.localHost}`);
  return response.json;
}

/** The full flow the sign-up page performs: challenge, seal, POST. */
async function registerWith(app, { code, username, password = USER_PASSWORD, host, origin, ip, csrf } = {}) {
  const challenge = await challengeFor(app, { host, origin, ip });
  return raw(app, '/api/register', {
    host, origin, ip, method: 'POST',
    csrf: csrf === undefined ? challenge.csrfToken : csrf,
    body: sealEnvelope(challenge, { code, username, password }),
  });
}

async function setupAdmin(app, { host, origin, ip, username = 'admin', password = ADMIN_PASSWORD } = {}) {
  const response = await raw(app, '/api/setup', { host, origin, ip, method: 'POST', body: { token: SETUP_TOKEN, username, password } });
  assert.equal(response.status, 201, `setup: ${response.text}`);
  return { ...response, cookie: cookieOf(response), csrf: response.json.csrfToken, host, origin, ip };
}

async function signIn(app, { host, origin, ip, username, password = ADMIN_PASSWORD, path = '/api/login' } = {}) {
  const challenge = await challengeFor(app, { host, origin, ip });
  const response = await raw(app, path, {
    host, origin, ip, method: 'POST', csrf: challenge.csrfToken,
    body: sealEnvelope(challenge, { username, password }),
  });
  assert.equal(response.status, 200, `sign-in: ${response.text}`);
  return { ...response, cookie: cookieOf(response), csrf: response.json.csrfToken, host, origin, ip };
}

const sessionArgs = session => ({ host: session.host, origin: session.origin, ip: session.ip, cookie: session.cookie, csrf: session.csrf });

async function createInvite(app, session, body = {}) {
  const response = await raw(app, '/api/admin/invites', {
    ...sessionArgs(session),
    method: 'POST',
    body: { note: 'test', maxUses: 1, expiresInHours: 24, ...body },
  });
  assert.equal(response.status, 201, `invite create: ${response.text}`);
  assert.deepEqual(Object.keys(response.json), ['code']);
  const invite = (await listInvites(app, session)).find(row => row.code === response.json.code);
  return { code: response.json.code, invite };
}

async function listInvites(app, session) {
  const response = await raw(app, '/api/admin/invites', sessionArgs(session));
  assert.equal(response.status, 200, response.text);
  return response.json.invites;
}

/** A single-domain deployment (no ADMIN_ORIGIN / ACCOUNT_ORIGIN), where /account.html is served on
    the public host. This is what local development looks like, and it keeps the functional cases
    free of host plumbing. */
async function withLocalApp(callback, options = {}) {
  return withApp(options, async app => callback(app, await setupAdmin(app)));
}

// ---------------------------------------------------------------------------------------------
// Invitation management
// ---------------------------------------------------------------------------------------------

test('invitation creation returns the code and the list keeps showing it', async () => {
  await withLocalApp(async (app, session) => {
    const created = await createInvite(app, session, { note: '给张三', maxUses: 3 });
    assert.match(created.code, /^[A-Za-z0-9_-]{43}$/, 'the code is a 32-byte base64url token');
    assert.equal(created.invite.code, created.code, 'the created invitation carries its own code');
    assert.equal(created.invite.note, '给张三');
    assert.equal(created.invite.maxUses, 3);
    assert.equal(created.invite.usedCount, 0);
    assert.equal(created.invite.state, 'active');

    const invites = await listInvites(app, session);
    assert.equal(invites.length, 1);
    // The code is deliberately retrievable so an administrator can re-send an invitation without
    // regenerating it; the hash stays out of responses because it is only a lookup key.
    assert.equal(invites[0].code, created.code, 'the list must show the same code');
    assert.ok(!('codeHash' in invites[0]), 'the lookup hash never leaves the server');
    assert.deepEqual({ used: invites[0].usedCount, total: invites[0].maxUses }, { used: 0, total: 3 });

    // Reloading the list (a fresh request) must still return it — the code is not a one-time secret.
    assert.equal((await listInvites(app, session))[0].code, created.code);
    // And it still works for registration after being read back.
    assert.equal((await registerWith(app, { code: invites[0].code, username: 'from_list' })).status, 201);
  });
});

test('an administrator can delete an account created through an invitation', async () => {
  await withLocalApp(async (app, session) => {
    const invite = await createInvite(app, session, { maxUses: 1 });
    const registered = await registerWith(app, { code: invite.code, username: 'invited_user' });
    assert.equal(registered.status, 201, registered.text);
    const before = await raw(app, '/api/admin/users', sessionArgs(session));
    const target = before.json.users.find(user => user.username === 'invited_user');
    assert.ok(target);
    const member = await signIn(app, { username: 'invited_user', password: USER_PASSWORD });
    const folder = await raw(app, '/api/folders', {
      ...sessionArgs(member), method: 'POST', body: { path: 'member-folder' },
    });
    assert.equal(folder.status, 201, folder.text);

    const removed = await raw(app, '/api/admin/users', {
      ...sessionArgs(session), method: 'DELETE', body: { ids: [target.id] },
    });
    assert.equal(removed.status, 200, removed.text);
    assert.equal(removed.json.deleted, 1);
    const after = await raw(app, '/api/admin/users', sessionArgs(session));
    assert.equal(after.json.users.some(user => user.id === target.id), false);
    const folders = await raw(app, '/api/folders', sessionArgs(session));
    assert.equal(folders.json.folders.find(item => item.path === 'member-folder').ownerName, 'admin');
    assert.equal((await listInvites(app, session))[0].usedCount, 1);
  });
});

test('registered users must finish onboarding once after their first login', async () => {
  await withLocalApp(async (app, admin) => {
    const invite = await createInvite(app, admin);
    assert.equal((await registerWith(app, { code: invite.code, username: 'newcomer' })).status, 201);
    const first = await signIn(app, { username: 'newcomer', password: USER_PASSWORD });
    assert.equal((await raw(app, '/api/me', sessionArgs(first))).json.onboardingRequired, true);
    const second = await signIn(app, { username: 'newcomer', password: USER_PASSWORD });
    assert.equal((await raw(app, '/api/onboarding/complete', {
      ...sessionArgs(second), method: 'POST', csrf: 'invalid', body: {},
    })).status, 403);
    assert.equal((await raw(app, '/api/me', sessionArgs(second))).json.onboardingRequired, true);
    const completed = await raw(app, '/api/onboarding/complete', {
      ...sessionArgs(second), method: 'POST', body: {},
    });
    assert.equal(completed.status, 200, completed.text);
    assert.equal((await raw(app, '/api/me', sessionArgs(second))).json.onboardingRequired, false);
    const third = await signIn(app, { username: 'newcomer', password: USER_PASSWORD });
    assert.equal((await raw(app, '/api/me', sessionArgs(third))).json.onboardingRequired, false);
  });
});

test('database migration treats preexisting accounts as already onboarded', async () => {
  const dataDir = await createTestDirectory('deer-onboarding-migration-');
  const filename = join(dataDir, 'deer-drive.sqlite');
  try {
    const seed = new DatabaseSync(filename);
    seed.exec(`CREATE TABLE users (
      id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE, password TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('admin','user')), enabled INTEGER NOT NULL DEFAULT 1,
      downloadRate INTEGER NOT NULL DEFAULT 5242880, uploadRate INTEGER NOT NULL DEFAULT 0,
      quotaBytes INTEGER NOT NULL DEFAULT 0, maxConnections INTEGER NOT NULL DEFAULT 8,
      createdAt TEXT NOT NULL
    )`);
    seed.prepare('INSERT INTO users(id,username,password,role,createdAt) VALUES(?,?,?,?,?)')
      .run('legacy-user', 'legacy', 'not-a-real-password', 'user', new Date().toISOString());
    seed.close();
    const db = openDatabase(filename);
    try {
      const user = db.prepare('SELECT loginCount,onboardingCompleted FROM users WHERE id=?').get('legacy-user');
      assert.deepEqual({ ...user }, { loginCount: 1, onboardingCompleted: 1 });
      assert.equal(db.prepare('PRAGMA user_version').get().user_version, 10);
    } finally { db.close(); }
  } finally { await rm(dataDir, { recursive: true, force: true }); }
});

// A row left without its plaintext code (a `node --watch` restart landing between two edits once
// produced exactly that) can never be redeemed, so startup must clear it every time — not only on
// the run that happened to add the column.
test('startup clears invitations that have no stored code', async () => {
  const dataDir = await createTestDirectory('deer-register-stale-');
  const file = join(dataDir, 'deer-drive.sqlite');
  const stamp = new Date().toISOString();
  const far = Date.now() + 86400000;
  // Exactly the shape the first cut of this feature created: a hash, no plaintext column.
  const seed = new DatabaseSync(file);
  seed.exec('PRAGMA foreign_keys=OFF');
  seed.exec(`CREATE TABLE invites (
    id TEXT PRIMARY KEY, codeHash TEXT NOT NULL UNIQUE, createdBy TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '', maxUses INTEGER NOT NULL, usedCount INTEGER NOT NULL DEFAULT 0,
    exhaustedAt TEXT, expires INTEGER NOT NULL, createdAt TEXT NOT NULL,
    downloadRate INTEGER NOT NULL DEFAULT 0, uploadRate INTEGER NOT NULL DEFAULT 0,
    quotaBytes INTEGER NOT NULL DEFAULT 0, maxConnections INTEGER NOT NULL DEFAULT 8
  )`);
  seed.exec('CREATE TABLE invite_uses (inviteId TEXT NOT NULL, userId TEXT NOT NULL, ip TEXT NOT NULL DEFAULT \'\', createdAt TEXT NOT NULL, PRIMARY KEY (inviteId, userId))');
  seed.prepare('INSERT INTO invites(id,codeHash,createdBy,note,maxUses,usedCount,expires,createdAt) VALUES(?,?,?,?,?,?,?,?)')
    .run('11111111-1111-1111-1111-111111111111', 'hash-unused', 'admin', 'unused', 1, 0, far, stamp);
  seed.prepare('INSERT INTO invites(id,codeHash,createdBy,note,maxUses,usedCount,expires,createdAt) VALUES(?,?,?,?,?,?,?,?)')
    .run('22222222-2222-2222-2222-222222222222', 'hash-spent', 'admin', 'spent', 1, 1, far, stamp);
  seed.prepare('INSERT INTO invite_uses(inviteId,userId,ip,createdAt) VALUES(?,?,?,?)')
    .run('22222222-2222-2222-2222-222222222222', 'user-x', '', stamp);
  seed.exec('PRAGMA user_version=8');
  seed.close();

  const db = openDatabase(file);
  const rows = db.prepare('SELECT id,usedCount FROM invites ORDER BY id').all().map(row => ({ id: row.id, usedCount: row.usedCount }));
  const columns = db.prepare('PRAGMA table_info(invites)').all().map(column => column.name);
  const version = db.prepare('PRAGMA user_version').get().user_version;
  db.close();
  await rm(dataDir, { recursive: true, force: true });

  assert.ok(columns.includes('code'), 'the plaintext column is added');
  assert.equal(version, 10);
  assert.deepEqual(rows, [{ id: '22222222-2222-2222-2222-222222222222', usedCount: 1 }],
    'the unredeemable unused row goes; the one with a redemption record stays');
});

test('the invite list is a card per invitation with a ⋯ menu and no hint copy', async () => {
  const admin = await readFile(new URL('../public/console/admin-console.js', import.meta.url), 'utf8');
  const page = await readFile(new URL('../public/console/index.html', import.meta.url), 'utf8');
  const styles = await readFile(new URL('../public/appearance/site.css', import.meta.url), 'utf8');

  const invitePage = /if \(page === 'invites'\)[\s\S]*?\n  \}/.exec(admin)?.[0] ?? '';
  assert.ok(invitePage.length > 0, 'the invites page must still exist');

  // One card per invitation, and no frame around the page itself.
  assert.match(invitePage, /class="invite-card"/, 'each invitation is its own card');
  assert.match(invitePage, /class="invite-list"/, 'invitation cards share the page layout');
  assert.doesNotMatch(invitePage, /table-card|table-scroll|<table|<thead|<tr>/, 'the page is no longer a table');
  assert.match(styles, /\.admin-workspace\{grid-template-rows:[^}]*overflow:auto/, 'the shared workspace scrolls');
  // The code is plain text — no box drawn around it.
  const codeRule = /\.invite-code\{([^}]*)\}/.exec(styles)?.[1] ?? '';
  assert.ok(codeRule.length > 0, 'the code has a style rule');
  assert.doesNotMatch(codeRule, /border|background/, 'the code must not be drawn as a box');

  // Usage is the bare count; the progress bar is gone.
  assert.doesNotMatch(invitePage, /<progress/, 'no progress bar');
  assert.match(invitePage, /usedCount\} \/ \$\{invite\.maxUses\}/, 'usage is the 已使用 / 总数 count');

  // Row actions live behind ⋯, deletion included, and do not depend on a selection.
  assert.match(invitePage, /data-action="invite-menu"/, 'each row has a ⋯ menu');
  assert.match(invitePage, /data-menu-panel/, 'the menu panel is rendered per row');
  assert.match(invitePage, /data-action="edit-invite"/, 'edit is inside the menu');
  assert.match(invitePage, /data-action="delete-invite"/, 'delete is inside the menu');
  assert.doesNotMatch(invitePage, /data-invite-select|<input/, 'no selection checkboxes remain');
  assert.doesNotMatch(admin, /delete-invites/, 'the bulk-delete action is gone');
  assert.match(admin, /closeInviteMenus/, 'menus are closed by a shared helper');

  // Every button in a dialog is the same size, whatever classes a caller picks.
  assert.match(styles, /\.modal-body \.button\{[^}]*min-height:42px/, 'dialog buttons are normalised to one size');
  // The code dialog puts 复制 and 关闭 in one action row rather than mixing -sm with a default.
  const dialog = /<dialog\s+id="inviteCodeDialog"[\s\S]*?<\/dialog>/.exec(page)?.[0] ?? '';
  const dialogButtons = [...dialog.matchAll(/<button[^>]*class="([^"]+)"/g)].map(match => match[1]);
  assert.ok(dialogButtons.length >= 2, 'the dialog has its buttons');
  assert.ok(dialogButtons.every(classes => !classes.includes('button-sm')), `no -sm button in the dialog: ${dialogButtons.join(' | ')}`);

  // Tag balance in the generated card markup: one unclosed element silently nests the rest of the
  // page, and no other assertion here (or in any render check) would notice.
  for (const tag of ['article', 'div', 'button', 'span', 'code']) {
    const opens = (invitePage.match(new RegExp(`<${tag}[\\s>]`, 'g')) ?? []).length;
    const closes = (invitePage.match(new RegExp(`</${tag}>`, 'g')) ?? []).length;
    assert.equal(opens, closes, `<${tag}> must be balanced in the card template (${opens} open, ${closes} close)`);
  }

  // No hint copy anywhere in the list, the edit dialog, or the code dialog.
  assert.doesNotMatch(invitePage, /<small>|class="muted"/, 'the list must not carry hint text');
  assert.doesNotMatch(invitePage, /note\s*\|\||id\.slice\(0, 8\)/, 'an empty note must render nothing');
  assert.match(invitePage, /invite\.note \?/, 'the note is only rendered when present');

  const inviteForm = /function showInvite[\s\S]*?openDialog\('inviteDialog'\)/.exec(admin)?.[0] ?? '';
  assert.ok(inviteForm.length > 0, 'showInvite must still exist');
  assert.doesNotMatch(inviteForm, /<small>/, 'the edit dialog must not carry hint text');

  assert.match(admin, /openDialog\('inviteCodeDialog'\)/, 'generating opens the code dialog');
  assert.match(dialog, /id="inviteCodeValue"/, 'it shows the code');
  assert.match(dialog, /data-action="copy-invite-code"/, 'it offers a copy button');
  assert.doesNotMatch(dialog, /<small>|class="muted"|auth-note|modal-message/, 'it carries no hint text');
});

test('invitation links round-trip the code and lock registration to it', async () => {
  const admin = await readFile(new URL('../public/console/admin-console.js', import.meta.url), 'utf8');
  const account = await readFile(new URL('../public/register/invite-registration.js', import.meta.url), 'utf8');
  const html = await readFile(new URL('../public/console/index.html', import.meta.url), 'utf8');
  const linkFunction = admin.slice(admin.indexOf('function inviteLink('), admin.indexOf('\nconst OPERATION_LABELS'));
  const code = 'A_b-'.repeat(10) + 'xyz';
  const makeLink = accountUrl => runInNewContext(`${linkFunction}\ninviteLink(code)`, {
    URL, URLSearchParams, code, siteLinks: () => ({ accountUrl }),
  });
  const link = makeLink(ACCOUNT_ORIGIN + '/');
  assert.equal(new URL(link).origin, ACCOUNT_ORIGIN);
  assert.equal(new URL(link).search, '', 'the code stays out of HTTP request URLs');
  assert.equal(new URLSearchParams(new URL(link).hash.slice(1)).get('code'), code);
  assert.equal(makeLink(null), '', 'do not invent a registration address when disabled');
  assert.match(admin, /data-action="copy-invite-link" data-code=/, 'existing invitations can copy links');
  assert.match(html, /id="inviteLinkValue" readonly/, 'the generated link can also be copied manually');
  assert.match(html, /data-action="copy-invite-link"/, 'the generated invitation offers link copying');
  const styles = await readFile(new URL('../public/appearance/site.css', import.meta.url), 'utf8');
  assert.match(styles, /#registerForm input\[name=code\]:disabled\{[^}]*background:#eef0f3[^}]*user-select:none;pointer-events:none/, 'locked codes have an explicit grey background and block pointer selection');

  const presentation = await readFile(new URL('../public/shared/presentation.js', import.meta.url), 'utf8');
  const field = presentation.slice(presentation.indexOf('function registerField('));
  const screen = account.slice(account.indexOf('function registerScreen('), account.indexOf("\napp.addEventListener('click'"));
  for (const hash of [new URL(link).hash, '', '#code=', '#code=%3Cscript%3E']) {
    let focused;
    let submit;
    let payload;
    const elements = Object.fromEntries(['code', 'username', 'password', 'confirm'].map(name => [name, {
      value: '', disabled: false, addEventListener() {}, setAttribute() {}, focus() { focused = name; },
    }]));
    const form = { elements, addEventListener(type, handler) { if (type === 'submit') submit = handler; } };
    const error = { textContent: '' };
    const codeMessage = { textContent: '' };
    const markup = { innerHTML: '' };
    const context = {
      URL, URLSearchParams, window: { location: { hash, origin: ACCOUNT_ORIGIN } }, document: { body: { classList: { add() {} } } },
      app: markup, publicUrl: PUBLIC_ORIGIN, authHeader: () => '', downloadFooterMarkup: () => '',
      esc: value => value, icon: () => '', meterMarkup: () => '',
      $: selector => selector === '#registerForm' ? form : selector === '.form-error' ? error : selector === '[data-message="code"]' ? codeMessage : {},
      passwordFieldError,
      clearTimeout() {}, paintStrength() {},
      sealedRequest: async (_api, body) => { payload = body; return {}; },
      api: async () => {}, successScreen() {},
    };
    runInNewContext(`${field}\n${screen}\nregisterScreen();`, context);
    assert.ok(markup.innerHTML.includes(`href="${PUBLIC_ORIGIN}/auth/log-in" data-page-transition>返回登录</a>`));
    const expectedCode = hash ? new URLSearchParams(hash.slice(1)).get('code') : '';
    assert.equal(elements.code.value, expectedCode);
    assert.equal(elements.code.disabled, Boolean(hash));
    assert.equal(focused, hash ? 'username' : 'code');
    assert.ok(!markup.innerHTML.includes('<script>'), 'link text is assigned as a value, never HTML');
    elements.code.value = 'B'.repeat(43);
    elements.username.value = 'invited_user';
    elements.password.value = elements.confirm.value = USER_PASSWORD;
    await submit({ preventDefault() {} });
    if (hash && !/^[A-Za-z0-9_-]{16,64}$/.test(expectedCode)) {
      assert.equal(codeMessage.textContent, '邀请码不存在或格式错误');
      assert.equal(payload, undefined);
    } else {
      assert.equal(payload.code, hash ? code : 'B'.repeat(43), 'linked registrations keep the original code');
    }
  }
});

test('sign-up uses floating labels and validates when a field loses focus', async () => {
  const script = await readFile(new URL('../public/register/invite-registration.js', import.meta.url), 'utf8');
  const fields = await readFile(new URL('../public/shared/presentation.js', import.meta.url), 'utf8');
  assert.match(fields, /class="field register-input"/);
  assert.match(fields, /class="register-help"/);
  assert.match(fields, /class="register-error" data-message="\$\{name\}" role="status" hidden/);
  assert.match(script, /addEventListener\('blur', \(\) => \{\s*const valid = validateField\(field\)/);
  assert.match(script, /只保留英文字母、数字和下划线/);
  assert.match(passwordFieldError('lettersOnly'), /密码中必须包含数字/);
  assert.match(passwordFieldError('12345678'), /密码中必须包含英文字母/);
  assert.equal(passwordFieldError('Ab123456'), '');
  assert.match(script, /meterMarkup\(\)/);
  assert.match(script, /该用户名已被占用/);
  assert.equal(passwordFieldError('Ab123456', { password: 'Ab654321' }), '两次输入的密码不一致');
  assert.match(script, /api\/register\/available/);
});

// The probe answers one bit — "is this username taken" — so it must be unreachable without an
// invitation, or it becomes a free account-enumeration oracle on the sign-up origin.
test('the username probe needs a valid invitation and a sealed, single-use challenge', async () => {
  await withLocalApp(async (app, session) => {
    const invite = await createInvite(app, session, { maxUses: 5 });
    await raw(app, '/api/admin/users', { ...sessionArgs(session), method: 'POST', body: { username: 'taken', password: USER_PASSWORD } });

    const probe = async ({ code = invite.code, username, csrf, origin, ip } = {}) => {
      const challenge = await challengeFor(app, { ip });
      return raw(app, '/api/register/available', {
        method: 'POST', origin, ip, csrf: csrf === undefined ? challenge.csrfToken : csrf,
        body: sealEnvelope(challenge, { code, username }),
      });
    };

    assert.deepEqual((await probe({ username: 'free_name' })).json, { available: true });
    assert.deepEqual((await probe({ username: 'taken' })).json, { available: false });

    // An unknown code is refused with the same message the registration itself uses.
    const badCode = await probe({ code: 'Z'.repeat(43), username: 'free_name', ip: '203.0.113.71' });
    assert.equal(badCode.status, 400);
    assert.equal(badCode.json.error.message, '邀请码无效或已失效');
    // An exhausted code cannot be used to keep probing either.
    const oneShot = await createInvite(app, session, { maxUses: 1 });
    assert.equal((await registerWith(app, { code: oneShot.code, username: 'eater', ip: '203.0.113.72' })).status, 201);
    const spent = await probe({ code: oneShot.code, username: 'free_name', ip: '203.0.113.77' });
    assert.equal(spent.status, 400);
    assert.equal(spent.json.error.message, '邀请码无效或已失效');
    // A wrong CSRF token, a missing Origin and a foreign host are all refused.
    assert.equal((await probe({ username: 'free_name', csrf: 'nope', ip: '203.0.113.73' })).status, 403);
    assert.equal((await probe({ username: 'free_name', origin: null, ip: '203.0.113.74' })).status, 403);
    assert.equal((await probe({ username: 'free_name', origin: 'https://evil.example', ip: '203.0.113.75' })).status, 403);
    // The probe never returns a session.
    assert.equal((await probe({ username: 'free_name', ip: '203.0.113.76' })).setCookie.length, 0);
  });
});

test('invitation endpoints reject a signed-in non-administrator', async () => {
  await withLocalApp(async (app, session) => {
    const invite = await createInvite(app, session, { maxUses: 1 });
    const created = await raw(app, '/api/admin/users', { ...sessionArgs(session), method: 'POST', body: { username: 'member', password: USER_PASSWORD } });
    assert.equal(created.status, 201, created.text);
    const member = await signIn(app, { username: 'member', password: USER_PASSWORD });

    for (const [method, body] of [['GET', undefined], ['POST', { maxUses: 1, expiresInHours: 1 }], ['DELETE', { ids: [invite.invite.id] }]]) {
      const response = await raw(app, '/api/admin/invites', { method, cookie: member.cookie, csrf: member.csrf, body });
      assert.equal(response.status, 403, `${method} should be refused for a member: ${response.text}`);
    }
  });
});

test('invitation quantity is editable while active and locked once exhausted', async () => {
  await withLocalApp(async (app, session) => {
    const invite = await createInvite(app, session, { maxUses: 2 });
    const id = invite.invite.id;
    const patch = body => raw(app, `/api/admin/invites/${id}`, { ...sessionArgs(session), method: 'PATCH', body });

    const raised = await patch({ maxUses: 5 });
    assert.equal(raised.status, 200, raised.text);
    assert.equal((await listInvites(app, session))[0].maxUses, 5);

    assert.equal((await registerWith(app, { code: invite.code, username: 'first' })).status, 201);
    assert.equal((await listInvites(app, session))[0].usedCount, 1);

    // The total must stay strictly above what was already handed out, so an edit can never be the
    // thing that runs a code out — only a registration can.
    assert.equal((await patch({ maxUses: 1 })).status, 400);
    assert.equal((await patch({ maxUses: 0 })).status, 400);
    const exactlyOneLeft = await patch({ maxUses: 2 });
    assert.equal(exactlyOneLeft.status, 200, exactlyOneLeft.text);

    assert.equal((await registerWith(app, { code: invite.code, username: 'second', ip: '203.0.113.8' })).status, 201);

    // usedCount now equals maxUses: the code is exhausted and stays exhausted.
    const [row] = await listInvites(app, session);
    assert.equal(row.state, 'used');
    assert.equal(row.usedCount, 2);
    assert.ok(row.exhaustedAt, 'exhaustion is recorded as a permanent timestamp');

    const revive = await patch({ maxUses: 10 });
    assert.equal(revive.status, 409, 'raising the total must not revive a used-up code');
    assert.match(revive.json.error.message, /已用完/);

    // A note stays editable; the quantity does not.
    const noteOnly = await patch({ note: '归档' });
    assert.equal(noteOnly.status, 200, noteOnly.text);
    assert.equal((await listInvites(app, session))[0].note, '归档');
    assert.equal((await listInvites(app, session))[0].maxUses, 2, 'an omitted quantity stays put');
  });
});

test('deleting an invitation removes it and it can no longer register anyone', async () => {
  await withLocalApp(async (app, session) => {
    const invite = await createInvite(app, session, { maxUses: 1 });
    const removed = await raw(app, '/api/admin/invites', { ...sessionArgs(session), method: 'DELETE', body: { ids: [invite.invite.id] } });
    assert.equal(removed.status, 200, removed.text);
    assert.equal(removed.json.deleted, 1);
    assert.equal((await listInvites(app, session)).length, 0);

    assert.equal((await registerWith(app, { code: invite.code, username: 'nobody' })).status, 400);
  });
});

// ---------------------------------------------------------------------------------------------
// The registration endpoint
// ---------------------------------------------------------------------------------------------

test('registration creates a user with the invitation grant and no session', async () => {
  await withLocalApp(async (app, session) => {
    const invite = await createInvite(app, session, { maxUses: 1, quotaBytes: 2 * 1024 ** 3, downloadRate: 1024 ** 2, maxConnections: 3 });
    const response = await registerWith(app, { code: invite.code, username: 'newbie' });
    assert.equal(response.status, 201, response.text);
    assert.deepEqual(response.json, { ok: true });
    const users = await raw(app, '/api/admin/users', sessionArgs(session));
    const user = users.json.users.find(row => row.username === 'newbie');
    assert.equal(user.username, 'newbie');
    assert.equal(user.role, 'user');
    assert.equal(user.enabled, true);
    // The grant travels with the invitation rather than from the 10 GiB default.
    assert.equal(user.quotaBytes, 2 * 1024 ** 3);
    assert.equal(user.downloadRate, 1024 ** 2);
    assert.equal(user.maxConnections, 3);
    assert.equal(response.setCookie.length, 0, 'registration must not establish a session');

    const me = await raw(app, '/api/me');
    assert.equal(me.status, 401, 'the new account is not signed in anywhere');

    // And it signs in normally afterwards.
    const login = await signIn(app, { username: 'newbie', password: USER_PASSWORD, ip: '203.0.113.8' });
    assert.equal(login.status, 200);
  });
});

test('registration rejects a duplicate username and a password below the policy', async () => {
  await withLocalApp(async (app, session) => {
    const invite = await createInvite(app, session, { maxUses: 5 });
    let ip = 10;
    const attempt = (username, password = USER_PASSWORD) => registerWith(app, { code: invite.code, username, password, ip: `203.0.113.${ip++}` });

    assert.equal((await attempt('taken')).status, 201);
    assert.equal((await attempt('TAKEN')).status, 409, 'usernames are unique case-insensitively');

    for (const password of ['short1!', 'allletters!', '12345678!']) {
      assert.equal((await attempt(`weak_${password.length}`, password)).status, 400, `password ${password} must be refused`);
    }
    assert.equal((await attempt('invalid-name')).status, 400);
    assert.equal((await attempt('invalid.name')).status, 400);
    assert.equal((await attempt('lowercase_only', 'lowercase123')).status, 201);
  });
});

test('every failed invitation answers with one indistinguishable message', async () => {
  let clock = Date.now();
  await withLocalApp(async (app, session) => {
    const expired = await createInvite(app, session, { maxUses: 5, expiresInHours: 1 });
    const spent = await createInvite(app, session, { maxUses: 1 });
    assert.equal((await registerWith(app, { code: spent.code, username: 'once' })).status, 201);
    // Move the application clock past the short invitation instead of waiting an hour for it.
    clock += 2 * 3600 * 1000;

    const outcomes = await Promise.all([
      registerWith(app, { code: 'A'.repeat(43), username: 'unknown', ip: '203.0.113.20' }),
      registerWith(app, { code: expired.code, username: 'expired', ip: '203.0.113.21' }),
      registerWith(app, { code: spent.code, username: 'reused', ip: '203.0.113.22' }),
    ]);
    for (const outcome of outcomes) {
      assert.equal(outcome.status, 400, outcome.text);
      assert.equal(outcome.json.error.message, '邀请码无效或已失效', 'the reason must not be distinguishable');
    }
  }, { securityNow: () => clock });
});

test('two sign-ups racing on a one-use invitation produce exactly one account', async () => {
  await withLocalApp(async (app, session) => {
    const invite = await createInvite(app, session, { maxUses: 1 });
    const [a, b] = await Promise.all([
      registerWith(app, { code: invite.code, username: 'racer_a', ip: '203.0.113.31' }),
      registerWith(app, { code: invite.code, username: 'racer_b', ip: '203.0.113.32' }),
    ]);
    assert.deepEqual([a.status, b.status].sort(), [201, 400], `exactly one must win: ${a.status}/${b.status}`);
    const [row] = await listInvites(app, session);
    assert.equal(row.usedCount, 1);
    assert.equal(row.state, 'used');
  });
});

test('registration is rate limited per source address', async () => {
  await withLocalApp(async (app, session) => {
    const invite = await createInvite(app, session, { maxUses: 10 });
    const statuses = [];
    for (let index = 0; index < 4; index += 1) {
      // One address throughout: the third attempt is the last allowed inside the window.
      statuses.push((await registerWith(app, { code: invite.code, username: `bulk_${index}` })).status);
    }
    assert.deepEqual(statuses.slice(0, 3), [201, 201, 201], `statuses: ${statuses}`);
    assert.equal(statuses[3], 429, `the fourth attempt from one address must be throttled: ${statuses}`);
    // A different source address is unaffected.
    assert.equal((await registerWith(app, { code: invite.code, username: 'elsewhere', ip: '203.0.113.99' })).status, 201);
  });
});

test('registration enforces the challenge: CSRF, Origin, single use', async () => {
  await withLocalApp(async (app, session) => {
    const invite = await createInvite(app, session, { maxUses: 5 });
    assert.equal((await registerWith(app, { code: invite.code, username: 'csrf', csrf: 'not-the-token', ip: '203.0.113.41' })).status, 403);
    assert.equal((await registerWith(app, { code: invite.code, username: 'origin', origin: null, ip: '203.0.113.42' })).status, 403);
    assert.equal((await registerWith(app, { code: invite.code, username: 'cross', origin: 'https://evil.example', ip: '203.0.113.43' })).status, 403);

    // A challenge is single-use: replaying the same sealed body cannot create a second account.
    const challenge = await challengeFor(app, { ip: '203.0.113.44' });
    const sealed = sealEnvelope(challenge, { code: invite.code, username: 'replay', password: USER_PASSWORD });
    const first = await raw(app, '/api/register', { method: 'POST', csrf: challenge.csrfToken, ip: '203.0.113.44', body: sealed });
    assert.equal(first.status, 201, first.text);
    const replay = await raw(app, '/api/register', { method: 'POST', csrf: challenge.csrfToken, ip: '203.0.113.44', body: sealed });
    assert.equal(replay.status, 401, 'a spent challenge must not be reusable');
  });
});

// ---------------------------------------------------------------------------------------------
// Host ownership
// ---------------------------------------------------------------------------------------------

async function withThreeOrigins(callback) {
  return withApp({
    publicOrigin: PUBLIC_ORIGIN, adminOrigin: ADMIN_ORIGIN, accountOrigin: ACCOUNT_ORIGIN,
  }, async app => {
    // The administrator is created on the console host; the session the tests drive comes from the
    // console sign-in, so the admin surface is reached exactly the way an operator reaches it.
    await setupAdmin(app, { host: ADMIN_HOST, origin: ADMIN_ORIGIN });
    const session = await signIn(app, { host: ADMIN_HOST, origin: ADMIN_ORIGIN, username: 'admin', path: '/api/admin/login' });
    return callback(app, session);
  });
}

test('the account host serves the sign-up page and nothing else', async () => {
  await withThreeOrigins(async app => {
    const page = await raw(app, '/', { host: ACCOUNT_HOST, origin: ACCOUNT_ORIGIN });
    assert.equal(page.status, 200);
    assert.match(page.headers['content-type'], /text\/html/);
    assert.match(page.text, /register\/invite-registration\.js/, 'the root path serves the sign-up page');

    const index = await raw(app, '/index.html', { host: ACCOUNT_HOST, origin: ACCOUNT_ORIGIN });
    assert.equal(index.status, 308);
    assert.equal(index.headers.location, '/');

    assert.equal((await raw(app, '/account.js', { host: ACCOUNT_HOST, origin: ACCOUNT_ORIGIN })).status, 200);
    assert.equal((await raw(app, '/login-envelope.js', { host: ACCOUNT_HOST, origin: ACCOUNT_ORIGIN })).status, 200);

    // One page, one endpoint, plus the assets it needs. Everything else is refused here.
    for (const path of ['/api/login', '/api/admin/users', '/api/setup', '/client.js', '/admin.js', '/admin.html', '/api/files', '/api/me', '/api/passkeys']) {
      const response = await raw(app, path, { host: ACCOUNT_HOST, origin: ACCOUNT_ORIGIN });
      assert.equal(response.status, 404, `${path} must not exist on the sign-up host (got ${response.status})`);
    }
  });
});

test('the download and admin hosts refuse the sign-up route', async () => {
  await withThreeOrigins(async app => {
    for (const [host, origin] of [[PUBLIC_HOST, PUBLIC_ORIGIN], [ADMIN_HOST, ADMIN_ORIGIN]]) {
      for (const path of ['/api/register', '/account.html', '/account.js']) {
        const response = await raw(app, path, { host, origin });
        assert.equal(response.status, 404, `${path} must not exist on ${host} (got ${response.status})`);
      }
    }
    // An unknown Host resolves to no surface at all.
    assert.equal((await raw(app, '/api/status', { host: 'attacker.example', origin: 'https://attacker.example' })).status, 404);
  });
});

test('a challenge minted for one host cannot be spent on another', async () => {
  await withThreeOrigins(async (app, session) => {
    const invite = await createInvite(app, session, { maxUses: 1 });
    const consoleChallenge = await challengeFor(app, { host: ADMIN_HOST, origin: ADMIN_ORIGIN });
    const body = sealEnvelope(consoleChallenge, { code: invite.code, username: 'cross-host', password: USER_PASSWORD });
    const response = await raw(app, '/api/register', {
      host: ACCOUNT_HOST, origin: ACCOUNT_ORIGIN, method: 'POST', csrf: consoleChallenge.csrfToken, body,
    });
    assert.equal(response.status, 401, 'the challenge is bound to the host that requested it');
  });
});

test('sign-up works end to end on the account host and leaves no cookie behind', async () => {
  await withThreeOrigins(async (app, session) => {
    const invite = await createInvite(app, session, { maxUses: 1, note: '端到端' });
    const response = await registerWith(app, { code: invite.code, username: 'endtoend', host: ACCOUNT_HOST, origin: ACCOUNT_ORIGIN });
    assert.equal(response.status, 201, response.text);
    assert.deepEqual(response.json, { ok: true });
    assert.equal(response.setCookie.length, 0, 'the sign-up host sets no cookie');

    const [row] = await listInvites(app, session);
    assert.equal(row.usedCount, 1);
    assert.equal(row.maxUses, 1);
    assert.equal(row.state, 'used');
    assert.equal((await registerWith(app, { code: invite.code, username: 'second', host: ACCOUNT_HOST, origin: ACCOUNT_ORIGIN, ip: '203.0.113.55' })).status, 400);
  });
});

// ---------------------------------------------------------------------------------------------
// Deployment safety
// ---------------------------------------------------------------------------------------------

// The account host serves an explicit allowlist. A new module imported by the page, or a new icon
// reference, is exactly what that allowlist would silently break — so walk what the page actually
// asks for instead of trusting a hand-maintained list.
test('every asset the sign-up page loads is served on the account host', async () => {
  const page = await readFile(new URL('../public/register/index.html', import.meta.url), 'utf8');
  const script = await readFile(new URL('../public/register/invite-registration.js', import.meta.url), 'utf8');
  const styles = await readFile(new URL('../public/appearance/site.css', import.meta.url), 'utf8');
  const paths = new Set();
  for (const match of page.matchAll(/(?:src|href)="(\/[^"]+)"/g)) paths.add(match[1]);
  for (const match of script.matchAll(/from '(\.[^']+)'/g)) paths.add(new URL(match[1], ACCOUNT_ORIGIN + '/register/invite-registration.js').pathname);
  for (const match of script.matchAll(/(\/[A-Za-z0-9_./-]+\.(?:js|css|svg|ico|woff2))/g)) paths.add(match[1]);
  for (const match of styles.matchAll(/content:url\("(\/images\/[^"]+)"\)/g)) paths.add(match[1]);
  assert.ok(paths.size >= 6, `expected the page to reference several assets: ${[...paths].join(', ')}`);

  await withThreeOrigins(async app => {
    for (const path of paths) {
      const response = await raw(app, path, { host: ACCOUNT_HOST, origin: ACCOUNT_ORIGIN });
      assert.equal(response.status, 200, `${path} must be served on the sign-up host (got ${response.status})`);
    }
  });
});

test('the sign-in page offers password recovery and sign-up in one row', async () => {
  const source = await readFile(new URL('../public/workspace/file-workspace.js', import.meta.url), 'utf8');
  const styles = await readFile(new URL('../public/appearance/site.css', import.meta.url), 'utf8');
  assert.match(source, /href="\/username-verication">忘记密码？/);
  assert.match(source, /注册？Sign up/, 'the sign-up link text');
  assert.match(source, /data-signup/, 'the link must be addressable so the sign-up origin can be applied to it');
  assert.match(source, /auth-note-row/, 'the two hints share one row');
  assert.match(source, /<span>密码<\/span><\/label\s*>\s*\$\{loginNote\}\s*<div class="login-actions">/);
  assert.match(source, /class="login-actions">\s*\$\{passkey \? loginPasskeyButton : ''\}\s*<button[^>]*type="submit"/);
  assert.match(styles, /\.login-actions\{[^}]*display:flex/);
  assert.match(styles, /\.login-page \.login-actions>\.button\{[^}]*width:auto[^}]*min-width:99px[^}]*min-height:44px[^}]*border-radius:22px[^}]*corner-shape:round/);
});

test('password recovery uses floating fields, inline email feedback and compact actions', async () => {
  const source = await readFile(new URL('../public/workspace/file-workspace.js', import.meta.url), 'utf8');
  const styles = await readFile(new URL('../public/appearance/site.css', import.meta.url), 'utf8');
  const recovery = source.slice(source.indexOf('function recoveryScreen('), source.indexOf('\nfunction collectAccountEmail('));
  assert.match(recovery, /registerField\('username', '用户名'/);
  assert.match(recovery, /registerField\('email', '电子邮件地址'/);
  assert.match(recovery, /绑定的电子邮件地址/);
  assert.match(recovery, /请输入电子邮件地址。/);
  assert.doesNotMatch(recovery, />验证<\/button>/);
  assert.match(styles, /body\.auth-active \.button-primary\{[^}]*border-radius:999px/);
  assert.match(styles, /:is\(#recoveryForm,#registerForm\)>\.auth-submit\{[^}]*justify-self:end[^}]*border-radius:22px/);
  assert.match(styles, /\.recovery-page \.register-input input\[aria-invalid=true\]\{[^}]*border-color:var\(--delete-ink\)/);
});

test('production without ACCOUNT_ORIGIN has no registration route at all', async () => {
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    await withApp({
      publicOrigin: PUBLIC_ORIGIN, adminOrigin: ADMIN_ORIGIN,
      secureCookie: true, trustedProxies: '127.0.0.1', adminAllowedIps: '127.0.0.1',
      adminAccessMode: 'ip', requireMfa: false,
    }, async app => {
      const headers = { 'x-forwarded-proto': 'https' };
      const status = await raw(app, '/api/status', { host: PUBLIC_HOST, origin: PUBLIC_ORIGIN, headers });
      assert.equal(status.status, 200, status.text);
      assert.equal(status.json.accountUrl, null, 'no sign-up address is advertised');

      const response = await raw(app, '/api/register', { host: PUBLIC_HOST, origin: PUBLIC_ORIGIN, method: 'POST', headers, body: {} });
      assert.equal(response.status, 404, 'an unfinished deployment must fail closed');
    });
  } finally {
    if (previous === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = previous;
  }
});
