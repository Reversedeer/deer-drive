import { publicFile, surfacePath } from './public-assets.mjs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { copyFile, mkdir, open, readFile, rename, unlink, readdir, lstat } from 'node:fs/promises';
import { randomUUID, createHash, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { performance } from 'node:perf_hooks';
import { finished } from 'node:stream/promises';
import { AsyncLocalStorage } from 'node:async_hooks';
import Busboy from 'busboy';
import { BandwidthLimiter, CHUNK_SIZE } from './rate-limit.mjs';
import { openDatabase, hashPassword, verifyPassword, passwordNeedsUpgrade, randomToken, digest, nowISO } from './db.mjs';
import { ipRules, clientIP, normalizeIP, AuthBudget, RequestLimiter, attackRisk, encodeSecret, verifyTotp, seal, unseal } from './security.mjs';
import { loadLoginKeys, decryptLoginEnvelope, loginNonce } from './login-crypto.mjs';
import { EventLog, dayKeyOf } from './event-log.mjs';
import { beijingTimestamp } from '../public/shared/request-log-time.js';
import { listMounts, usageOf, classifyMounts } from './disk-usage.mjs';
import { applySecurityHeaders } from './security-headers.mjs';
import { schemas, queryObject, validate } from './validation.mjs';
import { createPasskeyService } from './passkeys.mjs';
import { UploadCleanup } from './upload-cleanup.mjs';

const PUBLIC = fileURLToPath(new URL('../public/', import.meta.url));
const sessionErrorPage = await readFile(path.join(PUBLIC, 'error.html'));

function showSessionError(req, res) {
  res.writeHead(401, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': sessionErrorPage.length });
  res.end(req.method === 'HEAD' ? undefined : sessionErrorPage);
}

const SESSION_MS = 60 * 60 * 1000;
const RECOVERY_PROTECTION_MS = 24 * 60 * 60 * 1000;
const RECOVERY_FAILURE_LIMIT = 10;
const RECOVERY_REQUEST_MS = 10 * 60_000;
const RECOVERY_RESET_MS = 5 * 60_000;
const REAUTH_MS = 24 * 60 * 60 * 1000;
const USER_COOKIE = 'deer_session';
const ADMIN_COOKIE = 'deer_admin_session';
const LINK_MS = 30 * 60 * 1000;
const LOGIN_CHALLENGE_MS = 60 * 1000;
const ADMIN_LOG_PAGE_SIZE = 100;
const ANONYMOUS_ACTOR = '~anonymous~';
const AUTH_ENTRY_PATHS = new Set(['/api/auth/credential-challenge', '/api/login', '/api/admin/login', '/api/setup', '/api/register', '/api/register/available', '/api/auth/mfa', '/api/auth/password-recovery', '/api/auth/password-recovery/cancel', '/api/passkeys/login/options', '/api/passkeys/login/verify']);
const GiB = 1024 ** 3;
// Site-wide default aggregate cap: 100 Mbit/s ≈ 12.5 MB/s ≈ 11.92 MiB/s.
const SITE_RATE_100M = Math.round(100 * 1000 * 1000 / 8);
// A filesystem reporting less than this cannot be trusted to judge free space (FUSE/object
// mounts may report 0); the guard then fails loudly instead of silently allowing the upload.
const MIN_REPORTABLE_FS_BYTES = 1024 ** 2;
// Inside LOCAL_FILES_DIR, the application's own archive of adopted files. The drop area around it
// keeps whatever names the operator used, so the two can never collide.
const LOCAL_OBJECTS_DIR = '.objects';
// True when `child` is `parent` itself or lives beneath it.
const isInside = (parent, child) => {
  const from = path.resolve(parent), to = path.resolve(child);
  return to === from || to.startsWith(from.endsWith(path.sep) ? from : from + path.sep);
};
const SAFE_ID = /^[0-9a-f-]{36}$/;
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const sameSecret = (a, b) => timingSafeEqual(Buffer.from(digest(String(a))), Buffer.from(digest(String(b))));

function json(res, status, value) {
  if (res.destroyed) return;
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(value));
}

async function bodyJSON(req, schema) {
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(String(req.headers['content-type'] || ''))) fail(415, '请发送 JSON 数据');
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 16 * 1024) fail(413, '请求内容过大');
    chunks.push(chunk);
  }
  let result;
  try { result = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { fail(400, 'JSON 格式不正确'); }
  if (!result || typeof result !== 'object' || Array.isArray(result)) fail(400, '请求格式不正确');
  req.bodyRisk = attackRisk(JSON.stringify(result));
  return schema ? validate(schema, result) : result;
}

function passwordValid(value) {
  if (typeof value !== 'string' || value.length < 8 || value.length > 128
    || !/[A-Za-z]/.test(value) || !/[0-9]/.test(value) || !/[^A-Za-z0-9]/.test(value)) {
    fail(400, '密码至少 8 位，且必须包含字母、数字和特殊字符');
  }
}
function usernameValid(value) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_.-]{3,32}$/.test(value)) fail(400, '用户名需为 3–32 位字母、数字、点、下划线或短横线');
}
function integer(value, min, max, label) {
  if (!Number.isSafeInteger(value) || value < min || value > max) fail(400, `${label}超出允许范围`);
  return value;
}
function adminLogQuery(url) {
  const query = queryObject(url);
  if (Object.keys(query).some(key => !['username', 'page', 'snapshot'].includes(key))) fail(400, '日志查询参数不合法');
  const username = query.username ?? '';
  if (username !== '' && username !== ANONYMOUS_ACTOR) usernameValid(username);
  const rawPage = query.page ?? '0';
  if (!/^\d+$/.test(rawPage)) fail(400, '日志页码不合法');
  const requestedPage = Number(rawPage);
  integer(requestedPage, 0, 1_000_000, '日志页码');
  let snapshot = null;
  if (query.snapshot !== undefined) {
    if (!/^\d+$/.test(query.snapshot)) fail(400, '日志快照不合法');
    snapshot = Number(query.snapshot);
    integer(snapshot, 0, Number.MAX_SAFE_INTEGER, '日志快照');
  }
  return { username, requestedPage, snapshot };
}
function adminOperationPage(url, get, all) {
  const { username, requestedPage, snapshot: requestedSnapshot } = adminLogQuery(url);
  const snapshot = requestedSnapshot ?? get('SELECT COALESCE(MAX(id),0) AS n FROM logs').n;
  const filter = ` WHERE id<=?${username === '' ? '' : ' AND username=?'}`;
  const filterValue = username === ANONYMOUS_ACTOR ? '' : username;
  const args = [snapshot];
  if (username !== '') args.push(filterValue);
  const total = get(`SELECT COUNT(*) AS n FROM logs${filter}`, ...args).n;
  const totalPages = Math.ceil(total / ADMIN_LOG_PAGE_SIZE);
  const page = Math.min(requestedPage, Math.max(0, totalPages - 1));
  const logs = all(`SELECT id,createdAt,username,action,target,bytes,ip FROM logs${filter} ORDER BY id DESC LIMIT ? OFFSET ?`, ...args, ADMIN_LOG_PAGE_SIZE, page * ADMIN_LOG_PAGE_SIZE);
  const users = all("SELECT DISTINCT username FROM logs WHERE username<>'' ORDER BY username COLLATE NOCASE").map(row => row.username);
  const hasAnonymous = Boolean(get("SELECT 1 AS found FROM logs WHERE username='' LIMIT 1")?.found);
  return { logs, total, page, pageSize: ADMIN_LOG_PAGE_SIZE, totalPages, snapshot, users, hasAnonymous };
}
const visibleRequestLog = "path<>'/api/health' AND path NOT LIKE '/api/health?%' AND path<>'/api/admin/requests'";
function requestLogQuery(url) {
  const query = queryObject(url);
  if (Object.keys(query).some(key => !['date', 'after', 'level'].includes(key))) fail(400, '日志查询参数不合法');
  if (query.level !== undefined && query.level !== 'error') fail(400, '日志级别不合法');
  const date = query.date;
  if (date !== undefined) {
    const parsed = new Date(`${date}T00:00:00.000+08:00`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(parsed.getTime()) || dayKeyOf(parsed) !== date) fail(400, '日志日期不合法');
  }
  const rawCursor = query.after ?? '0';
  if (!/^\d+$/.test(rawCursor)) fail(400, '日志游标不合法');
  return { date, errorsOnly: query.level === 'error', after: integer(Number(rawCursor), 0, Number.MAX_SAFE_INTEGER, '日志游标') };
}
function adminRequestsForDay({ date: selectedDate, after, errorsOnly }, get, all) {
  const visible = errorsOnly ? `${visibleRequestLog} AND status>=400 AND status<600` : visibleRequestLog;
  const date = selectedDate ?? (get(`SELECT beijingDay FROM request_logs WHERE beijingDay<>'' AND ${visible} ORDER BY beijingDay DESC LIMIT 1`)?.beijingDay || dayKeyOf(new Date()));
  const rows = all(`SELECT id,createdAt AS start_date,username,ip,method,requestId AS request_id,
    CASE WHEN path LIKE '/d/%' THEN '/d/[redacted]' ELSE path END AS path,status,durationMs AS request_time
    FROM request_logs WHERE beijingDay=? AND id>? AND ${visible} ORDER BY id DESC`, date, after);
  const requests = rows.map(({ id, ...entry }) => ({ ...entry, start_date: beijingTimestamp(entry.start_date) }));
  return { date, requests, total: requests.length, cursor: rows[0]?.id ?? after };
}
function requestLogEvent({ date, requests, cursor }) {
  return `id: ${cursor}\ndata: ${JSON.stringify({ date, requests, cursor })}\n\n`;
}
function validateName(value) {
  if (typeof value !== 'string' || !value.trim() || value === '.' || value === '..' ||
    Buffer.byteLength(value) > 240 || /[\x00-\x1f\x7f/\\∕／＼]/.test(value) || /%(?:2e|2f|5c)/i.test(value)) fail(400, '文件名不合法');
  return value;
}
function validateFolder(value) {
  if (typeof value !== 'string' || value.length > 160 || /[\x00-\x1f\x7f\\∕／＼]/.test(value) || /%(?:2e|2f|5c)/i.test(value)) fail(400, '目录名称不合法');
  const parts = value.split('/').filter(Boolean);
  if (parts.some(p => p === '.' || p === '..' || p.length > 64)) fail(400, '目录名称不合法');
  return parts.join('/');
}

export function parseRange(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!match || (!match[1] && !match[2]) || size === 0) return null;
  let start, end;
  if (!match[1]) {
    const suffix = Number(match[2]);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return null;
    start = Math.max(0, size - suffix); end = size - 1;
  } else {
    start = Number(match[1]); end = match[2] ? Number(match[2]) : size - 1;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= size || end < start) return null;
    end = Math.min(size - 1, end);
  }
  return { start, end };
}

function allowedMethods(pathname) {
  const exact = {
    '/error': ['GET', 'HEAD'], '/api/health': ['GET'], '/api/status': ['GET'], '/api/auth/session': ['GET'], '/api/auth/credential-challenge': ['GET'], '/api/setup': ['POST'],
    '/api/login': ['POST'], '/api/admin/login': ['POST'], '/api/register': ['POST'], '/api/register/available': ['POST'], '/api/auth/mfa': ['POST'], '/api/admin/reauth': ['POST'],
    '/api/identity/verify': ['POST'], '/api/mfa/reset': ['POST'], '/api/mfa/reset/confirm': ['POST'],
    '/api/passkeys': ['GET', 'DELETE'], '/api/passkeys/register/options': ['POST'], '/api/passkeys/register/verify': ['POST'],
    '/api/passkeys/login/options': ['POST'], '/api/passkeys/login/verify': ['POST'],
    '/api/auth/password-recovery': ['POST'], '/api/auth/password-recovery/cancel': ['POST'], '/api/logout': ['POST'], '/api/password': ['POST'], '/api/onboarding/complete': ['POST'], '/api/me': ['GET'], '/api/account/email': ['POST'], '/api/admin/session': ['GET'],
    '/api/sessions/revoke-all': ['POST'],
    '/api/files': ['GET', 'POST'], '/api/files/upload-check': ['POST'], '/api/files/upload-reuse': ['POST'],
    '/api/files/paste': ['POST'], '/api/folders': ['GET', 'POST'], '/api/admin/users': ['GET', 'POST', 'DELETE'],
    '/api/admin/stats': ['GET'], '/api/admin/logs': ['GET'], '/api/admin/requests': ['GET', 'POST'],
    '/api/admin/reconcile': ['POST'], '/api/admin/invites': ['GET', 'POST', 'DELETE'],
  };
  if (exact[pathname]) return exact[pathname];
  if (/^\/api\/files\/[0-9a-f-]{36}\/download$/.test(pathname) || /^\/d\/[A-Za-z0-9_-]+$/.test(pathname)) return ['GET', 'HEAD'];
  if (/^\/api\/files\/[0-9a-f-]{36}\/(?:visibility|name)$/.test(pathname) || /^\/api\/admin\/users\/[0-9a-f-]{36}$/.test(pathname) || /^\/api\/admin\/invites\/[0-9a-f-]{36}$/.test(pathname)) return ['PATCH'];
  if (/^\/api\/folders\/.+$/.test(pathname)) return ['DELETE'];
  if (/^\/api\/files\/[0-9a-f-]{36}\/(?:link|copy)$/.test(pathname)) return ['POST'];
  if (/^\/api\/files\/[0-9a-f-]{36}$/.test(pathname)) return ['GET', 'DELETE'];
  if (/^\/api\/files\/[0-9a-f-]{36}\/links$/.test(pathname)) return ['DELETE'];
  return null;
}

export async function createApp(options = {}) {
  const dataDir = path.resolve(options.dataDir || process.env.DATA_DIR || 'data');
  // Web uploads always land in filesDir (in production this is the ossfs mount).
  const filesDir = path.join(dataDir, 'files');
  const tempDir = path.join(dataDir, 'tmp');
  // Optional SECOND storage, kept at a different path so it is not masked by the ossfs mount.
  // Files placed here by hand are registered by the reconcile pass; web uploads never use it.
  const localFilesDir = options.localFilesDir ?? (process.env.LOCAL_FILES_DIR ? path.resolve(process.env.LOCAL_FILES_DIR) : null);
  const maxFileBytes = options.maxFileBytes ?? Number(process.env.MAX_FILE_BYTES || 2 * GiB);
  const minFreeBytes = options.minFreeBytes ?? Number(process.env.MIN_FREE_BYTES || 512 * 1024 ** 2);
  // The object store cannot report a usable capacity (ossfs answers statfs with a fabricated total),
  // so the overview can only show a percentage against an upper bound the operator declares.
  // 0 = not configured: the card then shows this site's own usage without a progress bar.
  const ossCapacityBytes = options.ossCapacityBytes ?? Number(process.env.OSS_CAPACITY_BYTES || 0);
  const linkMs = options.linkTtlMs ?? LINK_MS;
  integer(maxFileBytes, 1, 1024 * GiB, '文件上限');
  integer(minFreeBytes, 0, 1024 * GiB, '剩余磁盘保留量');
  integer(ossCapacityBytes, 0, 1024 * GiB, 'OSS 容量上限');
  integer(linkMs, 1, LINK_MS, '下载链接有效期');
  // Injectable so tests can exercise recent-auth expiry without exceeding the session TTL.
  const reauthMs = options.reauthMs ?? REAUTH_MS;
  integer(reauthMs, 1, REAUTH_MS, '二次验证有效期');
  // Site-wide aggregate cap, shared by every transfer in this process (default 100 Mbit/s).
  // 0 disables the cap; uploads are unlimited unless GLOBAL_UPLOAD_RATE is set.
  const globalDownloadRate = options.globalDownloadRate ?? Number(process.env.GLOBAL_DOWNLOAD_RATE || SITE_RATE_100M);
  const globalUploadRate = options.globalUploadRate ?? Number(process.env.GLOBAL_UPLOAD_RATE || 0);
  integer(globalDownloadRate, 0, GiB, '全站下载总带宽');
  integer(globalUploadRate, 0, GiB, '全站上传总带宽');
  const secureCookie = options.secureCookie ?? process.env.COOKIE_SECURE === 'true';
  const publicOrigin = options.publicOrigin || process.env.PUBLIC_ORIGIN || '';
  if (publicOrigin && new URL(publicOrigin).origin !== publicOrigin) throw new Error('PUBLIC_ORIGIN must be an origin without a trailing slash');
  const adminOrigin = options.adminOrigin || process.env.ADMIN_ORIGIN || '';
  if (adminOrigin && new URL(adminOrigin).origin !== adminOrigin) throw new Error('ADMIN_ORIGIN must be an origin without a trailing slash');
  const adminHostname = adminOrigin ? new URL(adminOrigin).host : '';
  if (adminOrigin && (!publicOrigin || new URL(publicOrigin).host === adminHostname)) throw new Error('ADMIN_ORIGIN requires a distinct PUBLIC_ORIGIN');
  // The sign-up surface gets its own origin. Keeping it off the download host means a visitor who
  // only ever registers never touches a host that also serves a session, and the two share no
  // cookie: registration deliberately returns no session at all.
  const accountOrigin = options.accountOrigin || process.env.ACCOUNT_ORIGIN || '';
  if (accountOrigin && new URL(accountOrigin).origin !== accountOrigin) throw new Error('ACCOUNT_ORIGIN must be an origin without a trailing slash');
  const accountHostname = accountOrigin ? new URL(accountOrigin).host : '';
  if (accountOrigin && publicOrigin && new URL(publicOrigin).host === accountHostname) throw new Error('ACCOUNT_ORIGIN requires a distinct PUBLIC_ORIGIN');
  if (accountOrigin && adminOrigin && new URL(adminOrigin).host === accountHostname) throw new Error('ACCOUNT_ORIGIN requires a distinct ADMIN_ORIGIN');
  const onAdminHost = req => Boolean(adminHostname && req.headers.host === adminHostname);
  const onAccountHost = req => Boolean(accountHostname && req.headers.host === accountHostname);
  const production = process.env.NODE_ENV === 'production';
  const trustedProxies = ipRules(options.trustedProxies ?? process.env.TRUSTED_PROXIES ?? '');
  const adminNetworks = ipRules(options.adminAllowedIps ?? process.env.ADMIN_ALLOWED_IPS ?? (production ? '' : '127.0.0.1,::1'));
  const adminAccessMode = options.adminAccessMode ?? process.env.ADMIN_ACCESS_MODE ?? 'ip';
  if (!['ip', 'mfa-only'].includes(adminAccessMode)) throw new Error('ADMIN_ACCESS_MODE must be ip or mfa-only');
  if (production && (!secureCookie || !publicOrigin.startsWith('https://') || (adminOrigin && !adminOrigin.startsWith('https://')) || (accountOrigin && !accountOrigin.startsWith('https://')) || !trustedProxies.size || (adminAccessMode === 'ip' && !adminNetworks.size))) {
    throw new Error('Production requires COOKIE_SECURE=true, HTTPS PUBLIC_ORIGIN, TRUSTED_PROXIES and an IP allowlist (or ADMIN_ACCESS_MODE=mfa-only)');
  }
  // Self-service sign-up stays closed on a production download host: without a dedicated
  // ACCOUNT_ORIGIN the endpoint does not exist, so a half-finished deployment cannot expose an
  // unauthenticated account-creation route on the host that also issues session cookies.
  // Outside production it falls back to the public host, the way /admin/ already does locally.
  const registrationUrl = accountOrigin ? `${accountOrigin}/` : production ? null : '/account.html';
  // Only isolated test fixtures may opt out; production always enforces MFA.
  const requireMfa = production || options.requireMfa !== false;
  const securityNow = options.securityNow || Date.now;
  await mkdir(filesDir, { recursive: true, mode: 0o700 });
  await mkdir(tempDir, { recursive: true, mode: 0o700 });
  const loginKeys = await loadLoginKeys(dataDir);

  // SQLite owns the exclusive OS lock: a crash releases it, including PID reuse in Docker.
  const db = openDatabase(path.join(dataDir, 'deer-drive.sqlite'));
  const get = (sql, ...args) => db.prepare(sql).get(...args);
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  let mfaKey;
  const hasStoredMfa = Boolean(get('SELECT 1 FROM admin_mfa LIMIT 1'));
  const keyPath = path.join(dataDir, 'mfa-key');
  try { mfaKey = await readFile(keyPath); }
  catch (error) {
    if (error.code !== 'ENOENT') { db.close(); throw error; }
    if (hasStoredMfa) { db.close(); throw new Error('MFA key missing: restore data/mfa-key from backup'); }
    mfaKey = Buffer.from(randomToken(), 'base64url');
    const file = await open(keyPath, 'wx', 0o600);
    try { await file.writeFile(mfaKey); await file.sync(); } finally { await file.close(); }
  }
  if (mfaKey.length !== 32) { db.close(); throw new Error('Invalid MFA key file'); }
  if (requireMfa) {
    // Existing password-only administrator sessions/links cannot survive the upgrade.
    run("DELETE FROM sessions WHERE userId IN (SELECT id FROM users WHERE role='admin') AND mfaVerified=0");
    if (!get("SELECT name FROM security_state WHERE name='mfa_enforced'")) {
      db.exec("BEGIN IMMEDIATE; DELETE FROM links WHERE userId IN (SELECT id FROM users WHERE role='admin'); INSERT INTO security_state(name) VALUES('mfa_enforced'); COMMIT;");
    }
  }
  const setupRequired = () => get('SELECT COUNT(*) AS n FROM users').n === 0;
  const tokenPath = path.join(dataDir, 'setup-token');
  let setupToken = options.setupToken;
  if (setupRequired() && !setupToken) {
    try { setupToken = (await readFile(tokenPath, 'utf8')).trim(); }
    catch (error) {
      if (error.code !== 'ENOENT') throw error;
      setupToken = randomToken();
      const file = await open(tokenPath, 'wx', 0o600);
      await file.writeFile(setupToken); await file.close();
    }
  }
  const uploadCleanup = new UploadCleanup();
  // A crashed upload never becomes a listed file. Only clean our own temporary names.
  for (const entry of await readdir(tempDir)) {
    if (/^[0-9a-f-]{36}\.part$/.test(entry)) await uploadCleanup.remove(storagePath(tempDir, entry));
  }
  // Reconcile an interrupted commit/delete in the UPLOAD store only. Local-store records are
  // never touched here: their bytes live elsewhere, and deleting by upload-store absence would
  // destroy every record for a file that is merely stored locally.
  // 上传库里"该有什么"由 blobs 说了算，files 只是索引。退休（refCount<=0）的 blob 行在 db 层
  // 开库时已被清掉，它留下的字节因此也在这里被收走。
  for (const entry of await readdir(filesDir)) {
    if (SAFE_ID.test(entry) && !get("SELECT id FROM blobs WHERE id=? AND source='oss'", entry)) await uploadCleanup.remove(storagePath(filesDir, entry));
  }
  // Creating this directory may be the first sign that LOCAL_FILES_DIR was configured without the
  // matching bind mount: with a read-only root filesystem mkdir fails with EROFS, and without one
  // every local record would look "missing" the moment an administrator pressed refresh.
  if (localFilesDir) {
    try {
      await mkdir(localFilesDir, { recursive: true, mode: 0o700 });
    } catch (error) {
      throw new Error(`无法创建本地文件目录 ${localFilesDir}（${error.code || error.message}）。`
        + '若设置了 LOCAL_FILES_DIR，必须在 compose.yaml 里同时把它绑定挂载到容器内（例如 '
        + `- /srv/deer-drive/local-files:${localFilesDir}` + '），并在宿主机上先建好该目录、'
        + '把属主改成容器内的 node 用户（uid 1000）。', { cause: error });
    }
  }

  const limiter = new BandwidthLimiter();
  // One shared budget per direction, with byte-based scheduling by download account.
  const globalLimiter = new BandwidthLimiter();
  const requestLogLimit = options.requestLogLimit ?? Number(process.env.REQUEST_LOG_LIMIT ?? 50000);
  integer(requestLogLimit, 0, 1_000_000, '请求日志单卷最大条数');
  const eventLog = new EventLog(dataDir, { requestLogLimit });
  await eventLog.init();
  const requestLogSubscribers = new Set();
  const requestLogHeartbeats = new Map();
  const active = new Map();
  const downloading = new Map();
  const reservations = new Map();
  const authBudget = new AuthBudget();
  const requestLimiter = new RequestLimiter(securityNow);
  const challenges = new Map();
  const loginChallenges = new Map();
  const authPages = new Map();
  const identityChallenges = new Map();
  const recoveryRequests = new Map();
  const passkeys = createPasskeyService({ get, all, run, now: securityNow, publicOrigin });
  const fakePassword = await hashPassword(randomToken());
  const requestContext = new AsyncLocalStorage();
  const SORT_FIELDS = { name: 'f.name', size: 'f.size', createdAt: 'f.createdAt' };
  function storagePath(base, name) {
    const root = path.resolve(base), target = path.resolve(root, name);
    if (target !== root && !target.startsWith(root + path.sep)) fail(400, '文件路径不合法');
    return target;
  }
  /**
   * Absolute path of the bytes for a file record.
   *   oss   -> <DATA_DIR>/files/<blobId>（blobId 就是"第一个写入这份字节的 files 行 id"）
   *   local -> <LOCAL_FILES_DIR>/.objects/<localName>
   * Local bytes live in an archive directory so the drop area can keep user-supplied names
   * without colliding with what the application writes.
   */
  function storedPath(file) {
    if (file.source === 'local' && localFilesDir) {
      return storagePath(path.join(localFilesDir, LOCAL_OBJECTS_DIR), file.localName || file.id);
    }
    return storagePath(filesDir, file.blobId || file.id);
  }
  // Actions that belong in the operations view. Everything else (auth failures, denied or
  // suspicious requests, MFA events) is telemetry and lives in request_logs instead, so the
  // audit trail the admin reads stays limited to meaningful state changes.
  const OPERATION_ACTIONS = new Set([
    'setup', 'login', 'login_trusted', 'login_mfa', 'logout_all', 'password_change',
    'upload', 'upload_cancelled', 'download', 'download_range', 'download_interrupted',
    'delete', 'visibility_update', 'file_rename', 'file_copy', 'folder_create', 'folder_delete', 'paste', 'user_create', 'user_update', 'user_delete',
    'register', 'invite_create', 'invite_update', 'invite_delete',
    'link_create', 'link_revoke',
    'login_password', 'login_passkey', 'login_password_totp', 'login_password_passkey',
    'mfa_enroll', 'mfa_delete', 'mfa_reset', 'passkey_create', 'passkey_delete',
  ]);
  function audit(user, action, target = '', bytes = 0) {
    const context = requestContext.getStore();
    const req = context?.req;
    if (context) { context.audited = true; if (user?.username) context.username = user.username; }
    if (!OPERATION_ACTIONS.has(action)) return;
    const entry = {
      at: nowISO(), kind: 'operation', action, username: user?.username || 'system',
      target: String(target).slice(0, 240), bytes, ip: req?.clientIp || '',
      route: context?.route || '', method: req?.method || '', requestId: context?.requestId || '',
      riskScore: (context?.riskScore || 0) + (req?.bodyRisk || 0),
    };
    run('INSERT INTO logs(username,action,target,bytes,createdAt,userId,ip,route,method,result,requestId,riskScore) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
      entry.username, action, entry.target, bytes, entry.at, user?.id || '', entry.ip,
      entry.route, entry.method, action.includes('failed') || action.includes('denied') ? 'denied' : 'ok', entry.requestId, entry.riskScore);
    eventLog.append(entry);
  }
  function recordRequest(context, status) {
    if (requestLogLimit === 0 || context.logged) return;
    context.logged = true;
    const req = context.req;
    const requestPath = context.route || String(req.url || '').split('?')[0];
    if (onAdminHost(req) || requestPath === '/api/health' || requestPath === '/api/admin/requests') return;
    const durationMs = Math.max(0, Math.round(performance.now() - context.startedAt));
    let ip = req.clientIp;
    if (!ip) {
      try { ip = clientIP(req, trustedProxies); }
      catch { ip = normalizeIP(req.socket.remoteAddress) || ''; }
    }
    const recordedAt = new Date();
    const logDay = dayKeyOf(recordedAt);
    const startedAt = context.proxyStartedAt || recordedAt.toISOString();
    const entry = {
      start_date: beijingTimestamp(startedAt),
      username: context.username || '',
      ip,
      method: String(req.method || '').slice(0, 10),
      request_id: context.requestId || '',
      path: requestPath.startsWith('/d/') ? '/d/[redacted]' : requestPath.slice(0, 300),
      status: Number(status) || 0,
      request_time: durationMs,
    };
    let cursor;
    try {
      cursor = Number(run('INSERT INTO request_logs(method,path,status,durationMs,username,ip,peerIp,requestId,createdAt,beijingDay) VALUES(?,?,?,?,?,?,?,?,?,?)',
        entry.method, entry.path, entry.status, entry.request_time, entry.username, entry.ip, normalizeIP(req.socket.remoteAddress) || '', entry.request_id, startedAt, logDay).lastInsertRowid);
    } catch (error) {
      // Never let telemetry break the response path.
      console.error('Request log insert failed:', error.code || error.message);
    }
    eventLog.append(entry, logDay);
    if (cursor && requestLogSubscribers.size) {
      const message = requestLogEvent({ date: logDay, requests: [entry], cursor });
      for (const notify of requestLogSubscribers) notify(logDay, entry.status, message);
    }
  }

  function watchRequestLogs(req, res, { date, after, errorsOnly }) {
    const lastEventId = Number(req.headers['last-event-id']);
    if (Number.isSafeInteger(lastEventId) && lastEventId > after) after = lastEventId;
    const missed = adminRequestsForDay({ date, after, errorsOnly }, get, all);
    const sessionHash = digest(sessionToken(req, 'admin'));
    const sessionQuery = db.prepare(`SELECT s.mfaVerified FROM sessions s JOIN users u ON u.id=s.userId
      WHERE s.token=? AND s.expires>? AND u.enabled=1 AND u.role='admin'`);
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no' });
    function send(message) {
      if (res.destroyed || res.writableEnded) return;
      if (res.writableNeedDrain) { res.destroy(); return; }
      try {
        const session = sessionQuery.get(sessionHash, securityNow());
        if (!session || (requireMfa && !session.mfaVerified)) {
          res.end('event: expired\ndata: 1\n\n');
          return;
        }
        res.write(message);
      } catch { res.destroy(); }
    }
    const notify = (logDay, status, message) => {
      if ((!date || date === logDay) && (!errorsOnly || (status >= 400 && status < 600))) send(message);
    };
    let pendingHeartbeat;
    const heartbeat = setInterval(() => {
      if (requestLogHeartbeats.delete(pendingHeartbeat)) {
        res.destroy();
        return;
      }
      pendingHeartbeat = randomUUID();
      requestLogHeartbeats.set(pendingHeartbeat, sessionHash);
      send(`event: heartbeat\ndata: ${pendingHeartbeat}\n\n`);
    }, 5000);
    heartbeat.unref();
    res.once('close', () => {
      clearInterval(heartbeat);
      requestLogHeartbeats.delete(pendingHeartbeat);
      requestLogSubscribers.delete(notify);
    });
    requestLogSubscribers.add(notify);
    send(`: connected\n\n${missed.requests.length ? requestLogEvent(missed) : ''}`);
  }
  const usedBytes = id => get('SELECT COALESCE(SUM(size),0) AS n FROM files WHERE ownerId=?', id).n;

  /** SHA-256 of a file, read in 1 MiB pieces so memory stays flat. */
  async function hashFile(full, prefix = '') {
    const hash = createHash('sha256');
    hash.update(prefix);
    const handle = await open(full, 'r');
    try {
      const buffer = Buffer.alloc(1024 * 1024);
      let position = 0, read;
      while ((read = (await handle.read(buffer, 0, buffer.length, position)).bytesRead) > 0) {
        hash.update(buffer.subarray(0, read));
        position += read;
      }
    } finally { await handle.close(); }
    return hash.digest('hex');
  }

  /** Every regular file under the local drop directory, as { folder, name, full }. */
  async function walkLocalFiles(base = localFilesDir, folder = '') {
    const found = [];
    const entries = await readdir(path.join(base, ...(folder ? folder.split('/') : [])), { withFileTypes: true });
    for (const entry of entries) {
      // The archive directory is the application's own storage, never a drop target.
      if (!folder && entry.name === LOCAL_OBJECTS_DIR) continue;
      const relative = folder ? `${folder}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) continue;              // never follow links out of the drop zone
      if (entry.isDirectory()) { found.push(...await walkLocalFiles(base, relative)); continue; }
      if (!entry.isFile()) continue;                     // sockets, fifos, devices
      found.push({ folder, name: entry.name, full: storagePath(base, relative) });
    }
    return found;
  }

  /**
   * Adopt files that were placed in the local drop directory, and drop records whose file is gone.
   *
   * Rules, as specified:
   *   - a NEW file keeps its original name in files.name AND on disk; a record id (UUID) is
   *     generated for it, so the catalogue shows 季度报表.zip rather than a UUID;
   *   - within one folder a given name may exist only once — a second file with the same
   *     folder+name is always refused (reported as `duplicate-name` when the bytes are identical
   *     and `content-changed` when they differ), never silently overwritten;
   *   - sub-directories become folders, matching the download site's directory tree.
   *
   * Only this directory is scanned — never the object store, which is expensive to list and may
   * hold objects this application does not own. Records for uploads are never removed here.
   *
   * `mode: 'startup'` adopts but never removes: a storage that failed to mount would otherwise
   * look like "every file is missing" and the catalogue would be destroyed on boot.
   */
  async function reconcileLocalFiles({ mode = 'manual' } = {}) {
    if (!localFilesDir) fail(400, '未配置本地文件目录（LOCAL_FILES_DIR）');
    let found;
    try {
      found = await walkLocalFiles();
    } catch (error) {
      fail(500, `无法读取本地文件目录：${error.code || error.message}`);
    }

    // files.ownerId has a foreign key to users, so nothing can be adopted before the first
    // administrator exists (a brand-new install). Report it instead of failing the whole pass.
    const owner = get("SELECT id,username FROM users WHERE role='admin' AND enabled=1 ORDER BY createdAt LIMIT 1");
    const registered = [];
    const removed = [];
    const skipped = [];
    const conflicts = [];
    if (!owner) {
      return { mode, scanned: found.length, registered, removed, skipped, conflicts, owner: null, pending: found.length };
    }

    const objectsDir = path.join(localFilesDir, LOCAL_OBJECTS_DIR);
    const byName = new Map(all("SELECT id,name,folder,sha256,size FROM files WHERE source='local'").map(row => [`${row.folder}\u0000${row.name}`, row]));
    // A manual pass may delete records whose bytes are gone — but ONLY when it can trust that
    // "gone" means gone. The archive directory must already exist for that: records plus a missing
    // archive means the store is not mounted (or was replaced), and every record would look
    // deleted while the real bytes sit on an unmounted disk. In that state the pass changes
    // nothing at all — no removal, and no adoption either, because a file moved into an archive
    // that is not backed by storage would only live in the container's own layer.
    const archiveExisted = await lstat(objectsDir).then(entry => entry.isDirectory()).catch(() => false);
    if (mode === 'manual' && !archiveExisted && byName.size) {
      return { mode, scanned: found.length, registered, removed, skipped, conflicts, owner: owner.username, pending: 0, unmounted: true };
    }
    await mkdir(objectsDir, { recursive: true, mode: 0o700 });
    // Newly adopted files in this pass, so two identical paths inside one scan also conflict.
    const claimed = new Set();

    for (const entry of found) {
      const key = `${entry.folder}\u0000${entry.name}`;
      let size, digest;
      try {
        // One unreadable file (permissions, a truncated copy) must not abort the whole pass.
        size = (await lstat(entry.full)).size;
        digest = await hashFile(entry.full);
      } catch (error) {
        skipped.push({ folder: entry.folder, name: entry.name, reason: error.code || 'unreadable' });
        continue;
      }
      const existing = byName.get(key);
      if (existing) {
        // A name that already has a record is always refused — the earlier copy was moved into the
        // archive, so finding it in the drop directory again means a second file was placed there.
        // Identical bytes are still refused (the operator copied the same file back), and the
        // reason tells the two cases apart. The drop copy is left in place for inspection.
        conflicts.push({ folder: entry.folder, name: entry.name, reason: existing.sha256 === digest ? 'duplicate-name' : 'content-changed' });
        continue;
      }
      if (claimed.has(key)) { conflicts.push({ folder: entry.folder, name: entry.name, reason: 'duplicate-in-scan' }); continue; }
      claimed.add(key);

      // Move the bytes into the archive under a generated id so the physical name is decoupled
      // from user-supplied names, then record where they went.
      const id = randomUUID();
      const stored = path.join(objectsDir, id);
      try {
        await rename(entry.full, stored);
      } catch (error) {
        if (error.code !== 'EXDEV') { skipped.push({ folder: entry.folder, name: entry.name, reason: error.code || 'move-failed' }); continue; }
        await copyFile(entry.full, stored); await unlink(entry.full);
      }
      const created = new Date().toISOString();
      try {
        run('INSERT INTO files(id,name,size,sha256,mime,folder,visibility,ownerId,createdAt,source,localName,localFolder) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
          id, entry.name, size, digest, 'application/octet-stream', entry.folder, 'private', owner.id, created, 'local', id, entry.folder);
      } catch (error) {
        // Never leave bytes in the archive without a catalogue row: put the file back where it was
        // (best effort) so the next pass can try again.
        await rename(stored, entry.full).catch(() => {});
        skipped.push({ folder: entry.folder, name: entry.name, reason: error.code || 'index-failed' });
        continue;
      }
      // Give the adopted directory its own record straight away, so it shows a creator and a
      // creation time without waiting for the next startup backfill.
      for (const ancestor of pathAncestors(entry.folder)) {
        run('INSERT OR IGNORE INTO folders(path,ownerId,createdAt) VALUES(?,?,?)', ancestor, owner.id, created);
      }
      registered.push({ id, name: entry.name, folder: entry.folder, size });
    }

    // Drop local records whose archived bytes are gone. Skipped at startup (see above).
    if (mode === 'manual') {
      const live = new Set();
      for (const row of all("SELECT id,name,localName,localFolder FROM files WHERE source='local'")) {
        const target = path.join(objectsDir, row.localName || row.id);
        const present = await lstat(target).then(() => true).catch(() => false);
        if (present) { live.add(path.basename(target)); continue; }
        run('DELETE FROM links WHERE fileId=?', row.id);
        run('DELETE FROM files WHERE id=?', row.id);
        removed.push({ id: row.id, name: row.name });
      }
      // Bytes in the archive with no catalogue row (a pass interrupted between the move and the
      // insert) can never be downloaded. Only a manual pass cleans them: at startup a storage or
      // database problem must never authorise deletions.
      for (const name of await readdir(objectsDir).catch(() => [])) {
        if (live.has(name)) continue;
        await unlink(path.join(objectsDir, name)).catch(() => {});
      }
    }
    return { mode, scanned: found.length, registered, removed, skipped, conflicts, owner: owner.username, pending: 0, unmounted: false };
  }

  // Startup pass: register files placed in the local directory (no removals — see above).
  // A failure here must never stop the service from starting.
  if (localFilesDir) {
    try {
      const summary = await reconcileLocalFiles({ mode: 'startup' });
      if (summary.registered.length) {
        console.log(`Local store: registered ${summary.registered.length} file(s) from ${localFilesDir}`);
      }
    } catch (error) {
      console.error('Local store reconcile failed:', error.code || error.message, '|', error.message);
    }
  }
  // Runs after the reconcile so directories adopted just now are seen as already recorded.
  try {
    const filled = backfillFolders();
    if (filled) console.log(`Folders: recorded ${filled} director${filled === 1 ? 'y' : 'ies'} implied by existing files`);
  } catch (error) {
    console.error('Folder backfill failed:', error.code || error.message);
  }

  function publicUser(user) {
    const { id, username, role, quotaBytes } = user;
    return { id, username, role, quotaBytes, emailRequired: !user.email, usedBytes: usedBytes(id),
      mfaEnabled: Boolean(get('SELECT userId FROM admin_mfa WHERE userId=?', id)) };
  }
  function managedUser(user) {
    const { id, username, role, quotaBytes, downloadRate, uploadRate, maxConnections } = user;
    return { id, username, role, email: user.email, quotaBytes, downloadRate, uploadRate, maxConnections,
      enabled: Boolean(user.enabled), usedBytes: usedBytes(id) };
  }
  function userById(id) { return get('SELECT * FROM users WHERE id=?', id); }
  /**
   * An invitation as the administrator sees it. The plaintext `code` is included on purpose so the
   * list can show and copy it; `codeHash` stays out of every response, because it is the lookup key
   * and nothing on the client has any use for it.
   *
   * `state === 'used'` and a non-null `exhaustedAt` are kept equivalent: exhaustion is written only
   * by the registration that consumes the last use, and the quantity can never be edited down to
   * the used count (that would leave a code that reads as spent while still being revivable).
   */
  function inviteView(invite) {
    const { id, code, note, maxUses, usedCount, expires, exhaustedAt, downloadRate, uploadRate, quotaBytes, maxConnections } = invite;
    const used = invite.usedCount >= invite.maxUses;
    return { id, code, note, maxUses, usedCount, expires, exhaustedAt, downloadRate, uploadRate, quotaBytes, maxConnections, state: used ? 'used' : invite.expires <= securityNow() ? 'expired' : 'active' };
  }
  const INVITE_SELECT = 'SELECT i.* FROM invites i';
  const inviteById = id => get(`${INVITE_SELECT} WHERE i.id=?`, id);
  const allInvites = () => all(`${INVITE_SELECT} ORDER BY i.createdAt DESC`);
  function adminNetwork(req) {
    if (adminAccessMode === 'mfa-only') return;
    if (!adminNetworks.has(req.clientIp)) fail(403, '当前网络不允许管理员访问');
  }
  const cookieToken = (req, name) => new RegExp(`(?:^|;\\s*)${name}=([A-Za-z0-9_-]+)`).exec(req.headers.cookie || '')?.[1];
  function authKind(req) {
    if (adminOrigin) return onAdminHost(req) ? 'admin' : 'user';
    if (req.headers['x-deer-surface'] === 'admin' || req.url?.startsWith('/api/admin/') || req.url?.startsWith('/admin')) return 'admin';
    if (req.headers['x-deer-surface'] === 'client') return 'user';
    return cookieToken(req, USER_COOKIE) ? 'user' : 'admin';
  }
  const sessionToken = (req, kind = authKind(req)) => cookieToken(req, kind === 'admin' ? ADMIN_COOKIE : USER_COOKIE);
  function sessionUsernameForLog(req, kind) {
    const token = cookieToken(req, kind === 'admin' ? ADMIN_COOKIE : USER_COOKIE);
    if (!token) return '';
    return get('SELECT u.username FROM users u JOIN sessions s ON s.userId=u.id WHERE s.token=? AND s.expires>? AND u.enabled=1 AND (?=\'user\' OR u.role=\'admin\')', digest(token), securityNow(), kind)?.username || '';
  }
  function requestUsernameForLog(req) {
    if (adminOrigin) return sessionUsernameForLog(req, authKind(req));
    const source = req.headers.referer;
    let sourceKind = null;
    if (source) {
      try {
        const parsed = new URL(source);
        if (parsed.host === req.headers.host) {
          sourceKind = (adminOrigin && parsed.origin === adminOrigin) || parsed.pathname === '/admin' || parsed.pathname === '/admin.html' || parsed.pathname.startsWith('/admin/') ? 'admin' : 'user';
        }
      } catch { /* Ignore malformed or cross-origin referrers. */ }
    }
    if (!sourceKind && ['admin', 'client'].includes(req.headers['x-deer-surface'])) sourceKind = req.headers['x-deer-surface'] === 'admin' ? 'admin' : 'user';
    const sessions = { user: sessionUsernameForLog(req, 'user'), admin: sessionUsernameForLog(req, 'admin') };
    if (sourceKind && sessions[sourceKind]) return sessions[sourceKind];
    if (sourceKind && sessions[sourceKind === 'admin' ? 'user' : 'admin']) return sessions[sourceKind === 'admin' ? 'user' : 'admin'];
    if (!sourceKind && sessions.user && sessions.user === sessions.admin) return sessions.user;
    if (!sourceKind && sessions.user && !sessions.admin) return sessions.user;
    if (!sourceKind && sessions.admin && !sessions.user) return sessions.admin;
    return '';
  }
  const appendCookie = (res, value) => {
    const current = res.getHeader('Set-Cookie');
    res.setHeader('Set-Cookie', current ? [...(Array.isArray(current) ? current : [current]), value] : value);
  };
  function setSessionCookie(res, token, kind) {
    const name = kind === 'admin' ? ADMIN_COOKIE : USER_COOKIE;
    appendCookie(res, `${name}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_MS / 1000}${secureCookie ? '; Secure' : ''}`);
  }
  function requireLogin(message) {
    throw Object.assign(new Error(message), { status: 401, sessionExpired: true });
  }
  function authenticate(req, res) {
    const context = requestContext.getStore();
    if (context) context.username = '';
    const kind = authKind(req);
    const token = sessionToken(req, kind);
    if (!token) {
      if (kind === 'admin') {
        const userToken = sessionToken(req, 'user');
        const ordinary = userToken && get('SELECT u.id FROM users u JOIN sessions s ON s.userId=u.id WHERE s.token=? AND s.expires>? AND u.enabled=1', digest(userToken), securityNow());
        if (ordinary) fail(403, '需要管理员权限');
      }
      requireLogin('请先登录');
    }
    const user = get('SELECT u.*,s.csrf AS sessionCsrf,s.mfaVerified AS sessionMfaVerified FROM users u JOIN sessions s ON s.userId=u.id WHERE s.token=? AND s.expires>?', digest(token), securityNow());
    if (!user || !user.enabled) requireLogin('登录已过期或账号已停用');
    // Administrator privileges belong to the management surface only. The same account can sign
    // in to the download site with a normal user session, where it must follow the ordinary
    // owner-or-public visibility rules rather than seeing every account's private files.
    req.isAdminSurface = kind === 'admin';
    if (kind === 'admin') admin(user);
    if (!user.sessionCsrf) {
      user.sessionCsrf = randomToken();
      run('UPDATE sessions SET csrf=? WHERE token=?', user.sessionCsrf, digest(token));
    }
    run('UPDATE sessions SET expires=? WHERE token=?', securityNow() + SESSION_MS, digest(token));
    setSessionCookie(res, token, kind);
    if (user.role === 'admin') {
      adminNetwork(req);
      if (requireMfa && !user.sessionMfaVerified) requireLogin('请重新登录并完成管理员验证');
    }
    req.sessionCsrf = user.sessionCsrf;
    req.csrfPlain = user.sessionCsrf;
    // Record the acting account on the request context so request_logs can attribute the call.
    if (context) context.username = user.username;
    return user;
  }
  function loginSession(res, user, verified = false, kind = 'user') {
    const token = randomToken(), csrf = randomToken();
    run('INSERT INTO sessions(token,userId,expires,mfaVerified,reauthUntil,csrf) VALUES(?,?,?,?,?,?)', digest(token), user.id, securityNow() + SESSION_MS, verified ? 1 : 0, verified ? securityNow() + reauthMs : 0, csrf);
    setSessionCookie(res, token, kind);
    return csrf;
  }
  function requireCsrf(req, token = req.sessionCsrf) {
    const supplied = req.headers['x-csrf-token'];
    if (typeof supplied !== 'string' || !token || !sameSecret(supplied, token)) fail(403, '请求验证失败，请刷新页面');
  }
  function admin(user) { if (user.role !== 'admin') fail(403, '需要管理员权限'); }
  function canUseAdminPrivileges(req, user) {
    return user.role === 'admin' && req.isAdminSurface === true;
  }
  function fileById(id) {
    const file = get('SELECT f.*,u.username AS ownerName FROM files f JOIN users u ON u.id=f.ownerId WHERE f.id=?', id);
    if (!file) fail(404, '文件不存在');
    return file;
  }
  function fileView(file) {
    return { ...fileListItem(file), sha256: file.sha256 };
  }
  function fileListItem(file) {
    const { id, name, folder, size, ownerId, ownerName, visibility, createdAt } = file;
    return { id, name, folder, size, ownerId, ownerName, visibility, createdAt, modifiedAt: file.modifiedAt || createdAt };
  }
  function folderAncestors(folder) {
    const parts = validateFolder(folder).split('/').filter(Boolean);
    const paths = [];
    for (let index = 1; index <= parts.length; index += 1) paths.push(parts.slice(0, index).join('/'));
    return paths;
  }
  function ensureFolderPath(folder, ownerId) {
    for (const ancestor of folderAncestors(folder)) {
      run('INSERT OR IGNORE INTO folders(path,ownerId,createdAt) VALUES(?,?,?)', ancestor, ownerId, nowISO());
    }
  }
  /**
   * Ancestors of a metadata folder path, derived by splitting and never validating.
   * `folderAncestors` validates, which is right for user input but wrong for a path taken from the
   * filesystem: a local-store directory may legitimately contain characters the metadata validator
   * rejects, and a scan or a boot must never fail over that.
   */
  function pathAncestors(folder) {
    const parts = String(folder || '').split('/').filter(Boolean);
    return parts.map((_, index) => parts.slice(0, index + 1).join('/'));
  }
  /**
   * Every directory the catalogue can show should have its own record, or a folder that exists only
   * because a file lives inside it has no creator and no creation time to display. Data written
   * before this existed — and files adopted from the local store — can be missing records, so fill
   * them in from the files that imply them, taking the earliest file as the folder's birthday.
   */
  function backfillFolders() {
    const known = new Set(all('SELECT path FROM folders').map(row => row.path));
    const pending = new Map();
    for (const row of all("SELECT folder,ownerId,createdAt FROM files WHERE folder<>'' ORDER BY createdAt ASC")) {
      for (const path of pathAncestors(row.folder)) {
        if (!known.has(path) && !pending.has(path)) pending.set(path, [path, row.ownerId, row.createdAt]);
      }
    }
    if (!pending.size) return 0;
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const [path, ownerId, createdAt] of pending.values()) run('INSERT OR IGNORE INTO folders(path,ownerId,createdAt) VALUES(?,?,?)', path, ownerId, createdAt);
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
    return pending.size;
  }
  function visibleFolders(user, _scope, files, adminAccess = false) {
    // A folder record carries its creator and creation time. The administrator sees every folder
    // on the management surface; on the download site a user only sees their own folders plus the
    // ancestors of files they are allowed to read. Keeping the record for implied folders lets the
    // UI show the creator even when another user's public file is what makes that folder visible.
    // Keyed by path because the outline is path-addressed.
    const folderRows = new Map(all('SELECT f.path,f.ownerId,f.createdAt,u.username AS ownerName FROM folders f LEFT JOIN users u ON u.id=f.ownerId')
      .map(row => [row.path, row]));
    const rows = new Map();
    for (const row of folderRows.values()) {
      if (adminAccess || row.ownerId === user.id) rows.set(row.path, row);
    }
    // A directory that exists only because a file lives inside it still belongs in the outline. If
    // a record exists, retain its creator; legacy data with no record reports an empty creator.
    for (const file of files) for (const ancestor of folderAncestors(file.folder)) {
      if (!rows.has(ancestor)) rows.set(ancestor, folderRows.get(ancestor) || { path: ancestor, ownerId: '', createdAt: '', ownerName: '' });
    }
    return [...rows.values()]
      .map(row => ({ path: row.path, ownerName: row.ownerName || '', createdAt: row.createdAt || '' }))
      .sort((a, b) => a.path.localeCompare(b.path, 'zh-CN', { numeric: true, sensitivity: 'base' }));
  }
  function folderByPath(folder) {
    const pathValue = validateFolder(folder);
    const row = get('SELECT * FROM folders WHERE path=?', pathValue);
    if (!row) fail(404, '文件夹不存在');
    return row;
  }
  function canManageFolder(user, folder, adminAccess = false) {
    if (!adminAccess && folder.ownerId !== user.id) fail(403, '没有管理此文件夹的权限');
  }
  function canRead(user, file, adminAccess = false) {
    if (!adminAccess && file.ownerId !== user.id && file.visibility !== 'public') fail(404, '文件不存在');
  }
  function canManage(user, file, adminAccess = false) {
    if (!adminAccess && file.ownerId !== user.id) fail(403, '没有管理此文件的权限');
  }
  /** Moving is shared: every signed-in user may move a file they can read and a folder they can
      see — their own, an administrator's, or one that only shows up because a public file lives
      inside it. Deleting and visibility changes stay owner/administrator only. */
  function canMoveFolder(user, folder, adminAccess = false) {
    if (adminAccess || folder.ownerId === user.id) return;
    const inside = get("SELECT 1 FROM files WHERE (ownerId=? OR visibility='public') AND (folder=? OR substr(folder,1,length(?)+1)=?||'/') LIMIT 1",
      user.id, folder.path, folder.path, folder.path);
    if (!inside) fail(403, '没有管理此文件夹的权限');
  }
  function abortUser(id) {
    clearRecoveryRequests(id);
    passkeys.revoke(id);
    for (const [key, item] of challenges) if (item.userId === id) challenges.delete(key);
    for (const [key, item] of identityChallenges) if (item.userId === id) identityChallenges.delete(key);
    for (const transfer of active.get(id) || []) transfer.controller.abort(new Error('账号权限已更新'));
  }
  const transferRates = db.prepare('SELECT downloadRate,uploadRate FROM users WHERE id=?');
  function transfer(user, req, res, direction, fileId = null, linkToken = null) {
    let group = active.get(user.id);
    if (!group) { group = new Set(); active.set(user.id, group); }
    if (group.size >= user.maxConnections) fail(429, '已达到账号的同时传输数量上限');
    const controller = new AbortController();
    const item = { controller, direction, fileId, linkToken, userId: user.id };
    const rateField = direction === 'download' ? 'downloadRate' : 'uploadRate';
    const accountRate = () => transferRates.get(user.id)?.[rateField] ?? 0;
    const siteRate = direction === 'download' ? globalDownloadRate : globalUploadRate;
    group.add(item);
    if (direction === 'download') downloading.set(user.id, (downloading.get(user.id) ?? 0) + 1);
    const cancel = () => { if (!res.writableFinished) controller.abort(new Error('传输已取消')); };
    const abort = () => { req.destroy(); res.destroy(); };
    controller.signal.addEventListener('abort', abort, { once: true });
    req.on('aborted', cancel); res.on('close', cancel);
    return {
      signal: controller.signal,
      // Both budgets must be satisfied: the account's own limit and the site-wide aggregate.
      // The account queue is entered first, then the shared budget is charged, so a site-wide
      // wait never holds a position that would block another account's queued bytes.
      accountRate,
      consume: async (size, accountLimited = true) => {
        if (accountLimited) await limiter.consume(`${user.id}:${direction}`, size, accountRate, controller.signal);
        if (siteRate) await globalLimiter.consume(direction, size, () => siteRate, controller.signal, direction === 'download' ? user.id : null);
      },
      finish: () => {
        if (direction === 'download') {
          const count = downloading.get(user.id);
          if (count === 1) downloading.delete(user.id);
          else downloading.set(user.id, count - 1);
        }
        group.delete(item); if (!group.size) active.delete(user.id);
        req.off('aborted', cancel); res.off('close', cancel);
        controller.signal.removeEventListener('abort', abort);
      },
    };
  }

  async function withAuthBudget(req, work, account = '', queueLogin = false) {
    try { return await authBudget.run(req.clientIp, account, work, queueLogin ? req.socket : null); }
    catch (error) {
      // Throttled traffic is not logged per request, preventing audit amplification.
      if ([400, 401, 403].includes(error.status)) audit(null, 'auth_failed', `${account.slice(0, 32)} @ ${req.clientIp}; ua=${String(req.headers['user-agent'] || '').slice(0, 120)}`);
      throw error;
    }
  }
  function mfaChallenge(req, res, user, kind = 'admin', replacement = false) {
    if (user.role === 'admin') adminNetwork(req);
    for (const [key, item] of challenges) if (item.expires <= securityNow()) challenges.delete(key);
    // A password holder cannot fill the global challenge pool with a single account.
    const own = [...challenges.entries()].filter(([, item]) => item.userId === user.id);
    if (own.length >= 5) challenges.delete(own[0][0]);
    if (challenges.size >= 1000) fail(429, '认证繁忙，请稍后重试');
    const token = randomToken();
    const hasTotp = Boolean(get('SELECT userId FROM admin_mfa WHERE userId=?', user.id));
    const hasPasskey = passkeys.available(req, onAdminHost(req) ? adminOrigin : publicOrigin, user.id).length > 0;
    const hasAnyPasskey = Boolean(get('SELECT id FROM passkeys WHERE userId=? LIMIT 1', user.id));
    const enrollment = !hasTotp && (replacement || !hasAnyPasskey);
    if (!replacement && !enrollment && !hasTotp && !hasPasskey) fail(403, '当前站点没有可用的两步验证，请从绑定通行密钥的站点登录');
    const secret = enrollment || replacement ? encodeSecret() : null;
    challenges.set(digest(token), {
      userId: user.id, password: user.password, role: user.role, ip: req.clientIp, host: req.headers.host, authPage: req.authPage, secret, kind,
      methods: replacement || enrollment ? ['totp'] : [...(hasTotp ? ['totp'] : []), ...(hasPasskey ? ['passkey'] : [])],
      session: replacement ? digest(sessionToken(req)) : null,
      expires: securityNow() + 5 * 60 * 1000,
    });
    return json(res, 202, { mfaRequired: true, enrollment, methods: challenges.get(digest(token)).methods, challenge: token, ...(secret ? { username: user.username, secret } : {}) });
  }
  function passwordFactor(req, token) {
    const value = challenges.get(digest(token));
    const user = value && userById(value.userId);
    if (!value || value.kind === 'reset' || value.expires <= securityNow() || value.ip !== req.clientIp || value.host !== req.headers.host || value.authPage !== req.authPage
      || !user?.enabled || user.password !== value.password || user.role !== value.role) fail(401, '验证已过期，请重新登录');
    return { value, user };
  }
  function requireRecoveryAccess(ip, account = '') {
    const now = securityNow();
    const lock = get(`SELECT MAX(until) AS until FROM password_recovery_locks
      WHERE (scope='ip' AND subject=?) OR (scope='account' AND subject=?)`, ip, account);
    if (lock.until > now) {
      throw Object.assign(new Error('密码重置暂时锁定，请正常登录或联系管理员'), {
        status: 429, retryAfter: Math.ceil((lock.until - now) / 1000),
      });
    }
  }

  function recordRecoveryFailure(ip, account, message) {
    const now = securityNow();
    for (const [scope, subject] of [['ip', ip], ['account', account]]) {
      run('INSERT INTO password_recovery_failures(scope,subject,failedAt) VALUES(?,?,?)', scope, subject, now);
      const { count } = get('SELECT COUNT(*) AS count FROM password_recovery_failures WHERE scope=? AND subject=? AND failedAt>?',
        scope, subject, now - RECOVERY_PROTECTION_MS);
      if (count >= RECOVERY_FAILURE_LIMIT) {
        run(`INSERT INTO password_recovery_locks(scope,subject,until) VALUES(?,?,?)
          ON CONFLICT(scope,subject) DO UPDATE SET until=excluded.until`, scope, subject, now + RECOVERY_PROTECTION_MS);
      }
    }
    requireRecoveryAccess(ip, account);
    fail(401, message);
  }

  function clearRecoveryRequests(userId) {
    for (const [id, flow] of recoveryRequests) if (flow.userId === userId) recoveryRequests.delete(id);
  }

  function cleanRecoveryRequests() {
    const now = securityNow();
    for (const [id, flow] of recoveryRequests) if (flow.expires <= now) recoveryRequests.delete(id);
  }

  function currentRecoveryAccount(flow) {
    if (!flow || flow.expires <= securityNow()) fail(404, '重置请求已失效，请重新验证用户名');
    const target = userById(flow.userId);
    if (!target?.enabled || target.password !== flow.password || target.role !== flow.role || target.email !== flow.email) {
      fail(404, '重置请求已失效，请重新验证用户名');
    }
    return target;
  }

  function recoveryRequest(req, flowToken) {
    const key = digest(flowToken);
    const flow = recoveryRequests.get(key);
    if (!flow || flow.host !== req.headers.host || flow.ip !== req.clientIp || flow.authPage !== req.authPage) {
      fail(404, '重置请求已失效，请重新验证用户名');
    }
    const target = currentRecoveryAccount(flow);
    requireRecoveryAccess(req.clientIp, target.username.toLowerCase());
    return { flow, target, key };
  }

  function finishLogin(req, res, user, kind, method) {
    const verified = method !== 'password';
    run('UPDATE users SET loginCount=loginCount+1 WHERE id=?', user.id);
    const csrfToken = loginSession(res, user, verified, kind);
    clearRecoveryRequests(user.id);
    const account = user.username.toLowerCase();
    run("DELETE FROM password_recovery_locks WHERE scope='ip' AND subject=?", req.clientIp);
    run("DELETE FROM password_recovery_failures WHERE scope='ip' AND subject=?", req.clientIp);
    run("DELETE FROM password_recovery_locks WHERE scope='account' AND subject=?", account);
    run("DELETE FROM password_recovery_failures WHERE scope='account' AND subject=?", account);
    audit(user, `login_${method}`, kind === 'admin' ? '管理站' : '下载站');
    return json(res, 200, method === 'passkey' || method === 'password_passkey' ? { ok: true } : { ok: true, csrfToken });
  }
  function checkMfa(user, code) {
    const row = get('SELECT * FROM admin_mfa WHERE userId=?', user.id);
    if (!row) fail(401, '请重新登录并绑定认证器');
    const step = verifyTotp(unseal(row.secret, mfaKey, user.id), code, row.lastStep, securityNow());
    if (step === null) fail(400, '动态码无效或已使用，请等待下一组动态码');
    run('UPDATE admin_mfa SET lastStep=? WHERE userId=?', step, user.id);
  }
  function consumeIdentity(req, user, verification, action) {
    const key = digest(verification), challenge = identityChallenges.get(key);
    identityChallenges.delete(key);
    if (!challenge || challenge.expires <= securityNow() || challenge.userId !== user.id
      || challenge.password !== user.password || challenge.ip !== req.clientIp
      || challenge.host !== req.headers.host || challenge.session !== digest(sessionToken(req)) || challenge.action !== action) {
      fail(403, '身份验证已过期，请重新验证');
    }
    return challenge;
  }
  function requireRecentAuth(req, user) {
    if (!requireMfa || user.role !== 'admin') return;
    const row = get('SELECT reauthUntil FROM sessions WHERE token=?', digest(sessionToken(req)));
    if (!row || row.reauthUntil <= securityNow()) throw Object.assign(new Error('此操作需要再次验证管理员身份'), { status: 403, code: 'REAUTH_REQUIRED' });
  }

  function userFields(body, old = {}) {
    const merged = { role: 'user', enabled: true, downloadRate: 5 * 1024 ** 2, uploadRate: 0, quotaBytes: 10 * GiB, maxConnections: 8, ...old, ...body };
    if (!['admin', 'user'].includes(merged.role)) fail(400, '角色不合法');
    if (typeof merged.enabled !== 'boolean' && merged.enabled !== 0 && merged.enabled !== 1) fail(400, '账号状态不合法');
    return {
      role: merged.role, enabled: merged.enabled ? 1 : 0,
      downloadRate: integer(merged.downloadRate, 0, GiB, '下载速率'),
      uploadRate: integer(merged.uploadRate, 0, GiB, '上传速率'),
      quotaBytes: integer(merged.quotaBytes, 0, 1024 * GiB, '配额'),
      maxConnections: integer(merged.maxConnections, 1, 32, '并发数'),
    };
  }

  /**
   * 一条可以直接复用的 blob id，没有则返回空串。
   * 只认"磁盘上确实还躺着一份完整普通文件"的候选：库里可能有行指向已经消失的字节（挂载掉线、
   * 上一次删除只走完一半），复用那样的索引等于凭空造出一个下载 404。
   */
  async function reusableBlobId(sha256, size) {
    const rows = all("SELECT id FROM blobs WHERE sha256=? AND size=? AND source='oss' AND refCount>0 ORDER BY createdAt,id", sha256, size);
    for (const row of rows) {
      try {
        const info = await lstat(storagePath(filesDir, row.id));
        if (info.isFile() && info.size === size) return row.id;
      } catch (error) {
        // 确认不了就当不可复用：宁可多存一份字节，也不能让索引指向不存在的东西。
        if (error.code !== 'ENOENT') console.error('Blob probe failed:', error.code || error.message);
      }
    }
    return '';
  }

  // Challenges disclose nothing about stored content. A hash alone is never a read credential:
  // possession is proved with SHA-256(nonce || complete file), bound to one authenticated session.
  const uploadChallenges = new Map();
  function uploadQuota(user, size) {
    if (size > maxFileBytes) fail(413, '文件超过单文件大小限制');
    const reserved = reservations.get(user.id) || 0;
    if (user.quotaBytes && usedBytes(user.id) + reserved + size > user.quotaBytes) fail(413, '上传超过账号存储配额');
  }
  // Called inside the synchronous commit transaction, so parallel uploads cannot
  // choose the same name. Existing duplicate records are left untouched.
  function uploadName(original, folder) {
    const occupied = new Set(all('SELECT name FROM files WHERE folder=?', folder).map(row => row.name));
    if (!occupied.has(original)) return original;
    const extension = path.extname(original);
    const stem = original.slice(0, original.length - extension.length);
    const numberedName = count => {
      const suffix = `（${count}）`;
      let base = stem, ext = extension;
      while (Buffer.byteLength(base + suffix + ext) > 240) {
        if (base) base = [...base].slice(0, -1).join('');
        else ext = [...ext].slice(0, -1).join('');
      }
      return base + suffix + ext;
    };
    let highest = 0;
    for (const existing of occupied) {
      if (extension && !existing.endsWith(extension)) continue;
      const withoutExtension = extension ? existing.slice(0, -extension.length) : existing;
      const match = /（([1-9]\d*)）$/.exec(withoutExtension);
      if (!match) continue;
      const count = Number(match[1]);
      if (Number.isSafeInteger(count) && count > highest && numberedName(count) === existing) highest = count;
    }
    for (let count = highest + 1; ; count++) {
      const name = numberedName(count);
      if (!occupied.has(name)) return name;
    }
  }

  function uploadFolder(input, user) {
    const requested = validateFolder(input.folder);
    if (input.root) {
      if (requested) fail(400, '根目录上传不能同时指定其他目录');
      return '';
    }
    return requested || validateFolder(user.username);
  }

  async function copyStoredFile(req, res, user, sourceId) {
    requestLimiter.check('file-copy', user.id, 30, 60_000);
    const { destination } = await bodyJSON(req, schemas.fileCopy);
    const folder = validateFolder(destination);
    user = authenticate(req, res);
    const source = fileById(sourceId);
    canRead(user, source, canUseAdminPrivileges(req, user));
    uploadQuota(user, source.size);
    const id = randomUUID();
    const sourcePath = storedPath(source);
    const target = source.blobId ? null : storagePath(filesDir, id);
    let reserved = false, committed = false;
    const releaseReservation = () => {
      if (!reserved) return;
      const remaining = (reservations.get(user.id) || 0) - source.size;
      if (remaining > 0) reservations.set(user.id, remaining);
      else reservations.delete(user.id);
      reserved = false;
    };
    try {
      const info = await lstat(sourcePath).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
      if (!info?.isFile() || info.size !== source.size) fail(409, '源文件不可用');
      if (target) {
        const disk = await usageOf(filesDir);
        user = authenticate(req, res);
        canRead(user, fileById(sourceId), canUseAdminPrivileges(req, user));
        uploadQuota(user, source.size);
        const reservedTotal = [...reservations.values()].reduce((sum, size) => sum + size, 0);
        if (!disk || disk.total < MIN_REPORTABLE_FS_BYTES || disk.free - reservedTotal - source.size < minFreeBytes) fail(507, '存储空间不足或无法读取');
        reservations.set(user.id, (reservations.get(user.id) || 0) + source.size);
        reserved = true;
        await copyFile(sourcePath, target);
        if (await hashFile(target) !== source.sha256) fail(409, '源文件内容已变更，请同步后重试');
      }
      user = authenticate(req, res);
      const current = fileById(sourceId);
      canRead(user, current, canUseAdminPrivileges(req, user));
      if (current.sha256 !== source.sha256 || storedPath(current) !== sourcePath) fail(409, '源文件已变更，请重试');
      releaseReservation();
      uploadQuota(user, source.size);
      const blobId = source.blobId || id;
      const createdAt = nowISO();
      let name;
      db.exec('BEGIN IMMEDIATE');
      try {
        if (target) run("INSERT INTO blobs(id,sha256,size,source,localName,refCount,createdAt) VALUES(?,?,?,'oss','',1,?)", blobId, source.sha256, source.size, createdAt);
        else if (!run('UPDATE blobs SET refCount=refCount+1 WHERE id=? AND refCount>0', blobId).changes) fail(409, '源文件不可用');
        ensureFolderPath(folder, user.id);
        name = uploadName(current.name, folder);
        run("INSERT INTO files(id,name,size,sha256,mime,folder,visibility,ownerId,createdAt,blobId) VALUES(?,?,?,?,?,?,'private',?,?,?)",
          id, name, source.size, source.sha256, source.mime, folder, user.id, createdAt, blobId);
        db.exec('COMMIT');
        committed = true;
      } catch (error) { db.exec('ROLLBACK'); throw error; }
      audit(user, 'file_copy', name);
      return json(res, 201, { file: { id, name } });
    } finally {
      releaseReservation();
      if (target && !committed) await uploadCleanup.remove(target);
    }
  }

  async function reuseUpload(req, res, user) {
    const input = await bodyJSON(req, schemas.uploadReuse);
    const key = digest(input.challenge), challenge = uploadChallenges.get(key);
    if (!challenge || challenge.expires <= securityNow()) {
      uploadChallenges.delete(key);
      throw Object.assign(new Error('文件校验已过期，请正常上传'), { status: 400, code: 'UPLOAD_CHALLENGE_EXPIRED' });
    }
    if (challenge.userId !== user.id || challenge.session !== digest(sessionToken(req))) fail(403, '文件校验不属于当前会话');
    uploadChallenges.delete(key);
    let name = validateName(input.name);
    const folder = uploadFolder(input, user);
    user = authenticate(req, res);
    uploadQuota(user, input.size);
    const blobId = await reusableBlobId(input.sha256, input.size);
    if (!blobId) return json(res, 200, { uploadRequired: true });
    let proof;
    try { proof = await hashFile(storagePath(filesDir, blobId), challenge.nonce); }
    catch { return json(res, 200, { uploadRequired: true }); }
    // Recheck after asynchronous I/O. A deleted/retired blob must never gain a new reference.
    if (!sameSecret(proof, input.proof) || await reusableBlobId(input.sha256, input.size) !== blobId) {
      return json(res, 200, { uploadRequired: true });
    }
    user = authenticate(req, res);
    uploadQuota(user, input.size);
    if (!get('SELECT id FROM blobs WHERE id=? AND refCount>0', blobId)) return json(res, 200, { uploadRequired: true });
    const id = randomUUID();
    db.exec('BEGIN IMMEDIATE');
    try {
      ensureFolderPath(folder, user.id);
      name = uploadName(name, folder);
      run('INSERT INTO files(id,name,size,sha256,mime,folder,visibility,ownerId,createdAt,blobId) VALUES(?,?,?,?,?,?,?,?,?,?)',
        id, name, input.size, input.sha256, 'application/octet-stream', folder, input.visibility, user.id, nowISO(), blobId);
      run('UPDATE blobs SET refCount=refCount+1 WHERE id=?', blobId);
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
    audit(user, 'upload', name, 0);
    return json(res, 201, { file: { id, name } });
  }

  async function upload(req, res, user, url) {
    if (!String(req.headers['content-type'] || '').toLowerCase().startsWith('multipart/form-data;')) fail(415, '上传请使用 multipart/form-data');
    const input = validate(schemas.upload, queryObject(url), '上传参数不合法');
    let name = validateName(input.name);
    // An omitted destination uses the uploader's folder; an explicit root choice uses ''.
    const folder = uploadFolder(input, user);
    const visibility = input.visibility;
    if (!/^\d+$/.test(req.headers['x-file-size'] || '')) fail(411, '上传需要明确文件大小');
    const size = Number(req.headers['x-file-size']);
    if (!Number.isSafeInteger(size) || size > maxFileBytes) fail(413, '文件超过单文件大小限制');
    // Check the filesystem that will actually receive the bytes, not just DATA_DIR: the final
    // file can live on a separate mount (production uses ossfs at <DATA_DIR>/files) while the
    // upload streams into <DATA_DIR>/tmp, which is a different mount with its own free space.
    const reservedTotal = [...reservations.values()].reduce((a, b) => a + b, 0);
    for (const directory of [tempDir, filesDir]) {
      const disk = await usageOf(directory);
      // A filesystem that cannot report usable capacity must not silently skip the guard;
      // that is a broken mount and the operator has to hear about it.
      if (!disk || disk.total < MIN_REPORTABLE_FS_BYTES) fail(507, `无法读取存储容量（${directory}），请检查挂载状态`);
      if (disk.free - reservedTotal - size < minFreeBytes) fail(507, '磁盘可用空间不足');
    }
    // Revalidate after the filesystem await, then reserve synchronously to prevent quota races.
    user = userById(user.id);
    if (!user?.enabled) fail(403, '账号已失去上传权限');
    const reserved = reservations.get(user.id) || 0;
    if (user.quotaBytes && usedBytes(user.id) + reserved + size > user.quotaBytes) fail(413, '上传超过账号存储配额');
    const stream = transfer(user, req, res, 'upload');
    reservations.set(user.id, reserved + size);
    const id = randomUUID();
    const temporary = storagePath(tempDir, `${id}.part`);
    const stored = storagePath(filesDir, id);
    let fileHandle, bytes = 0, committed = false;
    const hash = createHash('sha256');
    let parser;
    try {
      try { parser = Busboy({ headers: req.headers, limits: { files: 1, fields: 0, parts: 2, fileSize: size + 1 } }); }
      catch { fail(400, '上传格式不正确'); }
      let source, malformed = false;
      const ready = new Promise((resolve, reject) => {
        parser.once('file', (_field, file) => { source = file; resolve(file); });
        parser.once('error', reject);
        parser.once('close', () => { if (!source) reject(Object.assign(new Error('未找到上传文件'), { status: 400 })); });
        parser.on('field', () => { malformed = true; });
        parser.on('filesLimit', () => { malformed = true; });
        parser.on('fieldsLimit', () => { malformed = true; });
        parser.on('partsLimit', () => { malformed = true; });
      });
      req.pipe(parser);
      source = await ready;
      fileHandle = await open(temporary, 'wx', 0o600);
      for await (const chunk of source) {
        for (let offset = 0; offset < chunk.length; offset += CHUNK_SIZE) {
          const piece = chunk.subarray(offset, offset + CHUNK_SIZE);
          bytes += piece.length;
          if (bytes > size) fail(413, '上传大小不匹配');
          await stream.consume(piece.length);
          if (stream.signal.aborted) throw stream.signal.reason;
          let written = 0;
          while (written < piece.length) written += (await fileHandle.write(piece, written, piece.length - written)).bytesWritten;
          hash.update(piece);
        }
      }
      await finished(parser);
      if (malformed || source.truncated || bytes !== size || stream.signal.aborted) fail(400, '上传中断或文件大小不匹配');
      await fileHandle.sync(); await fileHandle.close(); fileHandle = null;
      const sha256 = hash.digest('hex');
      ensureFolderPath(folder, user.id);
      // 先问"这份内容是不是已经躺在库里"，命中就不必再写第二份字节。最多两轮：第一轮命中的
      // blob 可能在事务开始前被并发删除清掉，那一轮改为落盘重来。
      let storedWritten = false;
      for (let attempt = 0; attempt < 2 && !committed; attempt += 1) {
        let reusable = attempt === 0 ? await reusableBlobId(sha256, size) : '';
        if (!reusable && !storedWritten) {
          try {
            await rename(temporary, stored);
          } catch (error) {
            if (error.code !== 'EXDEV') throw error;
            await copyFile(temporary, stored);
            await unlink(temporary);
          }
          storedWritten = true;
          // Another upload may have committed while these bytes were being written.
          // Recheck storage as well as SQL; never resurrect a rejected, missing blob.
          reusable = await reusableBlobId(sha256, size);
        }
        if (stream.signal.aborted) throw stream.signal.reason;
        // 事务体内禁止 await：DatabaseSync 是全进程共享的唯一连接，跨 await 的事务会把别的
        // 请求的写入卷进来。所有磁盘动作都在事务外，事务只负责"索引 + 引用计数"的原子变更。
        let target = '';
        db.exec('BEGIN IMMEDIATE');
        try {
          target = reusable ? get("SELECT id FROM blobs WHERE id=? AND source='oss' AND refCount>0", reusable)?.id || '' : '';
          if (!target) {
            // 没有可复用的 blob，而这份字节也还没落盘：回滚，下一轮改为新写一份。
            if (!storedWritten) { db.exec('ROLLBACK'); continue; }
            run("INSERT INTO blobs(id,sha256,size,source,localName,refCount,createdAt) VALUES(?,?,?,'oss','',0,?)", id, sha256, size, nowISO());
            target = id;
          }
          name = uploadName(name, folder);
          run('INSERT INTO files(id,name,size,sha256,mime,folder,visibility,ownerId,createdAt,blobId) VALUES(?,?,?,?,?,?,?,?,?,?)', id, name, size, sha256, 'application/octet-stream', folder, visibility, user.id, nowISO(), target);
          run('UPDATE blobs SET refCount=refCount+1 WHERE id=?', target);
          db.exec('COMMIT');
          committed = true;
        } catch (error) {
          try { db.exec('ROLLBACK'); } catch { }
          throw error;
        }
        // 提交之后才动磁盘：复用了别人的 blob 时，这份刚写下（或早先写下）的字节已经多余。
        if (storedWritten && target !== id) await uploadCleanup.remove(stored);
        if (!storedWritten) await uploadCleanup.remove(temporary);
      }
      if (!committed) fail(500, '上传提交冲突，请重试');
      audit(user, 'upload', name, bytes);
      json(res, 201, { file: { id, name } });
    } finally {
      stream.finish();
      reservations.set(user.id, Math.max(0, (reservations.get(user.id) || 0) - size));
      if (fileHandle) await fileHandle.close().catch(() => { });
      if (parser && !parser.destroyed) parser.destroy();
      if (!committed) {
        for (const artifact of [temporary, stored]) {
          await uploadCleanup.remove(artifact);
        }
        audit(user, 'upload_cancelled', name, bytes);
      }
    }
  }

  async function download(req, res, user, file, linkToken = null, adminAccess = false) {
    canRead(user, file, adminAccess);
    const etag = `"${file.sha256}"`;
    const modified = new Date(file.createdAt).toUTCString();
    res.setHeader('X-Accel-Buffering', 'no');
    res.setHeader('Accept-Ranges', 'bytes');
    const readers = downloading.size + (downloading.has(user.id) ? 0 : 1);
    const available = user.maxConnections - (active.get(user.id)?.size ?? 0);
    const suggested = readers > 20 ? 1 : readers > 5 ? 2 : 4;
    res.setHeader('X-Download-Concurrency', Math.max(1, Math.min(suggested, available)));
    res.setHeader('ETag', etag);
    res.setHeader('Last-Modified', modified);
    res.setHeader('Content-Disposition', `attachment; filename="download"; filename*=UTF-8''${encodeURIComponent(file.name).replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16))}`);
    res.setHeader('Content-Type', 'application/octet-stream');
    if (req.headers['if-none-match']?.split(',').map(s => s.trim().replace(/^W\//, '')).some(s => s === etag || s === '*')) {
      res.writeHead(304); res.end(); return;
    }
    let rangeHeader = req.headers.range;
    const ifRange = req.headers['if-range'];
    if (ifRange && ifRange !== etag && ifRange !== modified) rangeHeader = null;
    const range = rangeHeader ? parseRange(rangeHeader, file.size) : { start: 0, end: file.size - 1 };
    if (!range) { res.setHeader('Content-Range', `bytes */${file.size}`); res.writeHead(416); res.end(); return; }
    const size = Math.max(0, range.end - range.start + 1);
    if (rangeHeader) res.setHeader('Content-Range', `bytes ${range.start}-${range.end}/${file.size}`);
    res.setHeader('Content-Length', size);
    if (req.method === 'HEAD') { res.writeHead(rangeHeader ? 206 : 200); res.end(); return; }
    const stream = transfer(user, req, res, 'download', file.id, linkToken);
    let handle, sent = 0;
    try {
      const filename = storedPath(file);
      const st = await lstat(filename);
      if (!st.isFile() || st.size !== file.size) fail(409, '文件存储状态异常');
      handle = await open(filename, 'r');
      res.writeHead(rangeHeader ? 206 : 200);
      res.flushHeaders();
      const chunkSize = user.downloadRate ? CHUNK_SIZE : 128 * 1024;
      const buffer = Buffer.alloc(Math.min(chunkSize, size));
      while (sent < size) {
        if (stream.signal.aborted) throw stream.signal.reason;
        const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, size - sent), range.start + sent);
        if (!bytesRead) throw new Error('Unexpected end of file');
        // A new account limit can take effect while a larger read is in flight.
        // Keep throttled writes within the minimum bucket capacity.
        const accountLimited = Boolean(stream.accountRate());
        const siteChunk = globalDownloadRate >= 10 * 64 * 1024 ? 64 * 1024 : CHUNK_SIZE;
        const step = accountLimited ? CHUNK_SIZE : globalDownloadRate ? siteChunk : bytesRead;
        for (let offset = 0; offset < bytesRead; offset += step) {
          const piece = buffer.subarray(offset, Math.min(offset + step, bytesRead));
          await stream.consume(piece.length, accountLimited);
          if (stream.signal.aborted) throw stream.signal.reason;
          // Refill the buffer only after the response has released this view.
          await new Promise((resolve, reject) => {
            res.write(piece, error => error ? reject(error) : resolve());
          });
          sent += piece.length;
        }
      }
      const finished = once(res, 'finish', { signal: stream.signal });
      res.end();
      await finished;
      if (range.end === file.size - 1) run('UPDATE files SET downloadCount=downloadCount+1 WHERE id=?', file.id);
      audit(user, rangeHeader ? 'download_range' : 'download', file.name, sent);
    } catch (error) {
      audit(user, 'download_interrupted', file.name, sent);
      if (res.headersSent && !stream.signal.aborted) {
        console.error('Download stream failed:', {
          requestId: requestContext.getStore()?.requestId, fileId: file.id, offset: range.start + sent,
          error: error.code || error.message,
        });
      }
      throw error;
    } finally {
      if (handle) await handle.close();
      stream.finish();
    }
  }

  async function route(req, res) {
    applySecurityHeaders(req, res, secureCookie);
    if (Buffer.byteLength(req.url || '') > 4096) fail(414, '请求地址过长');
    const url = new URL(req.url, 'http://localhost');
    const adminHost = onAdminHost(req);
    const accountHost = onAccountHost(req);
    const p = surfacePath(url.pathname, adminHost, accountHost);
    if (p === null) fail(404, '页面不存在');
    if (p === '/admin' || p === '/admin.html' || p.startsWith('/admin/')) fail(404, '页面不存在');
    const method = req.method;
    const context = requestContext.getStore();
    if (context) context.route = p;
    if (context && AUTH_ENTRY_PATHS.has(p)) context.username = '';
    const adminPath = p === '/admin' || p === '/admin.html' || p.startsWith('/admin/') || p.startsWith('/api/admin/') || p === '/api/setup';
    const accountPath = p === '/account.html' || p === '/account.js' || p === '/api/register' || p === '/api/register/available';
    // Host decides the surface whenever its origin is configured; without ADMIN_ORIGIN or
    // ACCOUNT_ORIGIN (local development, and the single-domain layout) each falls back to its
    // paths on the public host, exactly as /admin/ always has.
    const adminSurface = adminOrigin ? adminHost : req.headers['x-deer-surface'] === 'admin' || adminPath;
    const accountSurface = accountOrigin ? accountHost : accountPath;
    const expectedOrigin = adminSurface && adminOrigin ? adminOrigin : accountSurface && accountOrigin ? accountOrigin : publicOrigin;
    // Container health probes use loopback rather than either public hostname.
    if (method === 'GET' && p === '/api/health') return json(res, 200, { ok: true });
    // A Host that matches no configured origin resolves to the public one and is refused here, so
    // an unexpected Host header can never be treated as the download site.
    if (expectedOrigin && req.headers.host !== new URL(expectedOrigin).host) fail(404, '页面不存在');
    if ((!adminHost && (p === '/admin.js' || p === '/console/storage-overview.js')) || ((adminOrigin || production) && !adminHost && adminPath)) fail(404, '页面不存在');
    if (accountOrigin && !accountHost && accountPath) fail(404, '页面不存在');
    if (accountHost) {
      // The sign-up origin serves one page and its one endpoint, plus exactly the static files
      // that page needs. An explicit allowlist rather than a denylist: a route added elsewhere in
      // this file must never become reachable on the origin every visitor who signs up can reach.
      const accountAssets = new Set([
        '/', '/index.html', '/account.html', '/account.js', '/login-envelope.js', '/site-config.js',
        '/styles.css', '/theme.js', '/icons.svg', '/web.ico', '/images/web-dark.svg', '/fonts/manrope-latin.woff2', '/shared/presentation.js',
      ]);
      const accountApi = new Set(['/api/status', '/api/auth/session', '/api/auth/credential-challenge', '/api/register', '/api/register/available']);
      if (!accountAssets.has(p) && !accountApi.has(p)) fail(404, '页面不存在');
    }
    if (adminHost && ['/api/login', '/api/register', '/client.js', '/account.js', '/account.html'].includes(p)) fail(404, '页面不存在');
    const methods = allowedMethods(p);
    if (methods && !methods.includes(method)) {
      res.setHeader('Allow', methods.join(', '));
      fail(405, '不支持的请求方式');
    }
    req.clientIp = clientIP(req, trustedProxies);
    if (production && req.headers['x-forwarded-proto'] !== 'https') fail(400, '只允许通过 HTTPS 访问');
    const risk = attackRisk(req.url);
    if (context) context.riskScore = risk;
    if (risk) {
      audit(null, 'suspicious_request', `${method} ${p}`, 0);
      requestLimiter.check('risk', req.clientIp, risk >= 4 ? 5 : 20, 60_000);
    }
    if (adminHost || p === '/admin' || p === '/admin.html' || p.startsWith('/admin/') || p.startsWith('/api/admin/') || p === '/api/setup') adminNetwork(req);
    if (p === '/error') return showSessionError(req, res);
    const pageIds = url.searchParams.getAll('auth_page');
    if (AUTH_ENTRY_PATHS.has(p) || pageIds.length && ['/api/auth/session', '/api/status'].includes(p)) {
      const page = pageIds.length === 1 && authPages.get(pageIds[0]);
      if (!page || page.expires <= securityNow() || page.host !== req.headers.host || page.ip !== req.clientIp) {
        fail(401, '会话无效');
      }
      req.authPage = pageIds[0];
    }
    if (method === 'GET' && p === '/api/auth/session') {
      if (req.authPage) return json(res, 200, { auth_page: req.authPage });
      requestLimiter.check('auth-page', req.clientIp, 50, 60_000);
      const now = securityNow();
      for (const [id, page] of authPages) if (page.expires <= now) authPages.delete(id);
      if (authPages.size >= 10000) fail(429, '认证繁忙，请稍后重试');
      const id = randomUUID().replaceAll('-', '');
      authPages.set(id, { host: req.headers.host, ip: req.clientIp, expires: now + 30 * 60_000 });
      return json(res, 200, { auth_page: id });
    }
    if (!['GET', 'HEAD'].includes(method)) {
      const origin = req.headers.origin;
      const expected = expectedOrigin || `http${secureCookie ? 's' : ''}://${req.headers.host}`;
      if (!origin || origin !== expected) fail(403, '不允许跨站请求');
    }
    if (method === 'POST' && p === '/api/admin/requests') {
      const heartbeat = req.headers['x-deer-log-heartbeat'];
      const session = sessionToken(req, 'admin');
      if (!session || requestLogHeartbeats.get(heartbeat) !== digest(session)) fail(403, '日志心跳无效');
      requestLogHeartbeats.delete(heartbeat);
      res.writeHead(204); res.end(); return;
    }
    if (method === 'GET' && p === '/api/status') {
      if (adminHost) return json(res, 200, { setupRequired: setupRequired(), publicUrl: publicOrigin || '/', accountUrl: registrationUrl });
      if (accountHost) return json(res, 200, { publicUrl: publicOrigin || '/' });
      return json(res, 200, { accountUrl: registrationUrl });
    }
    if (method === 'POST' && p === '/api/passkeys/login/options') {
      const body = await bodyJSON(req, schemas.passkeyLoginOptions);
      requestLimiter.check('passkey-login', req.clientIp, 20, 60_000);
      if (body.challenge) {
        const { value, user } = passwordFactor(req, body.challenge);
        if (!value.methods.includes('passkey')) fail(400, '未开通通行密钥验证');
        if (user.role === 'admin') adminNetwork(req);
        return json(res, 200, await passkeys.loginOptions(req, expectedOrigin, value.kind,
          { userId: user.id, password: user.password, challenge: body.challenge }));
      }
      return json(res, 200, await passkeys.loginOptions(req, expectedOrigin, authKind(req)));
    }
    if (method === 'POST' && p === '/api/passkeys/login/verify') {
      requestLimiter.check('passkey-login', req.clientIp, 20, 60_000);
      const body = await bodyJSON(req, schemas.passkeyResponse);
      const result = await passkeys.loginVerify(req, body, requireCsrf);
      const user = userById(result.userId);
      if (!user?.enabled) fail(401, '通行密钥验证失败');
      if (result.kind === 'admin') admin(user);
      if (user.role === 'admin') adminNetwork(req);
      if (result.secondFactor) {
        const { value } = passwordFactor(req, result.secondFactor.challenge);
        if (value.userId !== user.id || value.kind !== result.kind) fail(401, '通行密钥验证失败');
        challenges.delete(digest(result.secondFactor.challenge));
      }
      return finishLogin(req, res, user, result.kind, result.secondFactor ? 'password_passkey' : 'passkey');
    }
    if (method === 'GET' && p === '/api/auth/credential-challenge') {
      requestLimiter.check('challenge', req.clientIp, 50, 60_000);
      for (const [key, item] of loginChallenges) if (item.expires <= securityNow()) loginChallenges.delete(key);
      if (loginChallenges.size >= 5000) fail(429, '认证繁忙，请稍后重试');
      const challengeId = loginNonce(), nonce = loginNonce(), timestamp = securityNow(), csrf = randomToken();
      loginChallenges.set(digest(challengeId), { nonce, timestamp, csrf, authPage: req.authPage, expires: timestamp + LOGIN_CHALLENGE_MS, ip: req.clientIp, host: req.headers.host });
      return json(res, 200, { challengeId, nonce, timestamp, rsaPublicKey: loginKeys.publicKey, csrfToken: csrf });
    }
    if (method === 'POST' && p === '/api/auth/password-recovery/cancel') {
      requestLimiter.check('recovery-cancel', req.clientIp, 30, 60_000);
      const { cancelToken } = await bodyJSON(req, schemas.recoveryCancel);
      const proof = digest(cancelToken);
      for (const [key, flow] of recoveryRequests) {
        if (flow.host === req.headers.host && flow.ip === req.clientIp && flow.authPage === req.authPage && flow.cancelProof === proof) {
          recoveryRequests.delete(key);
          break;
        }
      }
      res.writeHead(204); res.end(); return;
    }
    if (method === 'POST' && p === '/api/auth/password-recovery') {
      requireRecoveryAccess(req.clientIp);
      requestLimiter.check('password-recovery', req.clientIp, 20, 60_000);
      const envelope = await bodyJSON(req, schemas.loginEnvelope);
      const key = digest(envelope.challengeId);
      const challenge = loginChallenges.get(key);
      loginChallenges.delete(key);
      if (!challenge || challenge.expires <= securityNow() || challenge.ip !== req.clientIp || challenge.host !== req.headers.host || challenge.authPage !== req.authPage) {
        fail(401, '验证已过期，请重新提交');
      }
      requireCsrf(req, challenge.csrf);
      let proof;
      try { proof = validate(schemas.recoveryEnvelope, decryptLoginEnvelope(envelope, loginKeys.privateKey)); }
      catch { fail(400, '密码重置请求无效'); }
      const { challengeId, nonce, timestamp, ...payload } = proof;
      if (challengeId !== envelope.challengeId || nonce !== challenge.nonce || timestamp !== challenge.timestamp) {
        fail(401, '验证已过期，请重新提交');
      }
      if (payload.action === 'start') {
        const { username } = validate(schemas.recoveryStart, payload, '请输入有效的用户名');
        const account = username.toLowerCase();
        requireRecoveryAccess(req.clientIp, account);
        const target = get('SELECT * FROM users WHERE username=?', username);
        if (!target?.enabled || (target.role === 'admin') !== adminHost) {
          recordRecoveryFailure(req.clientIp, account, '用户名不存在或账号未启用');
        }
        if (target.role === 'admin') adminNetwork(req);
        cleanRecoveryRequests();
        if (recoveryRequests.size >= 2000) fail(429, '密码重置服务繁忙，请稍后重试');
        const flowToken = randomToken();
        recoveryRequests.set(digest(flowToken), { userId: target.id, role: target.role, password: target.password, email: target.email,
          cancelProof: digest(flowToken), authPage: req.authPage, host: req.headers.host, ip: req.clientIp, expires: securityNow() + RECOVERY_REQUEST_MS });
        return json(res, 200, { flowToken });
      }

      if (payload.action === 'verify') {
        const body = validate(schemas.recoveryVerify, payload, '请输入绑定的邮箱');
        const { flow, target, key: flowKey } = recoveryRequest(req, body.flowToken);
        if (flow.verified) fail(409, '已通过邮箱验证，请继续设置新密码');
        // 邮箱暂不做真实性校验（绑定时不发送验证邮件），重置时按填写内容比对。
        // 未绑定邮箱的账号（历史账号）永远无法通过比对，只能由管理员协助重置。
        if (!target.email || !sameSecret(target.email, body.email)) {
          recordRecoveryFailure(req.clientIp, target.username.toLowerCase(), '绑定邮箱不匹配');
        }
        flow.verified = true;
        flow.expires = securityNow() + RECOVERY_RESET_MS;
        const flowToken = randomToken();
        recoveryRequests.delete(flowKey);
        recoveryRequests.set(digest(flowToken), flow);
        return json(res, 200, { flowToken });
      }

      const body = validate(schemas.recoveryReset, payload, '请填写符合要求且一致的新密码');
      const { flow, target, key: flowKey } = recoveryRequest(req, body.flowToken);
      if (!flow.verified) fail(403, '请先完成邮箱验证');
      if (flow.resetting) fail(409, '密码重置正在处理');
      flow.resetting = true;
      try {
        await withAuthBudget(req, async () => {
          if (await verifyPassword(body.newPassword, target.password)) fail(400, '新密码不能与旧密码相同！');
          const password = await hashPassword(body.newPassword);
          recoveryRequest(req, body.flowToken);
          db.exec('BEGIN IMMEDIATE');
          try {
            run('UPDATE users SET password=? WHERE id=?', password, target.id);
            run('DELETE FROM sessions WHERE userId=?', target.id);
            run('DELETE FROM links WHERE userId=?', target.id);
            db.exec('COMMIT');
          } catch (error) { db.exec('ROLLBACK'); throw error; }
          abortUser(target.id);
          audit(target, 'password_change');
          // 密码已变更，password 比对足以保证单次有效；这里直接清掉流程记录。
          recoveryRequests.delete(flowKey);
        }, target.username);
      } finally { flow.resetting = false; }
      return json(res, 200, { ok: true });
    }
    if (method === 'POST' && p === '/api/setup') {
      if (!setupRequired()) fail(409, '初始化已完成');
      const body = await bodyJSON(req, schemas.setup);
      if (!sameSecret(body.token || '', setupToken || randomToken())) fail(403, '初始化令牌不正确');
      usernameValid(body.username); passwordValid(body.password);
      const password = await withAuthBudget(req, () => hashPassword(body.password));
      if (!setupRequired()) fail(409, '初始化已完成');
      const id = randomUUID();
      run('INSERT INTO users(id,username,password,role,downloadRate,quotaBytes,loginCount,onboardingCompleted,createdAt) VALUES(?,?,?,?,?,?,?,?,?)', id, body.username, password, 'admin', 0, 0, 1, 1, nowISO());
      const user = userById(id);
      audit(user, 'setup');
      setupToken = null; await unlink(tokenPath).catch(() => { });
      if (requireMfa) return mfaChallenge(req, res, user, 'admin');
      const csrfToken = loginSession(res, user, false, 'admin');
      return json(res, 201, { csrfToken });
    }
    if (method === 'POST' && p === '/api/register') {
      // Three independent bounds, because this is the one endpoint that writes an account with no
      // credential at all: a per-source bucket against bulk sign-up, the shared auth budget around
      // the argon2id hash (64 MiB per attempt would otherwise be free work for an attacker), and
      // the single-use challenge below, which binds the sealed payload to this exact host.
      if (!registrationUrl) fail(404, '页面不存在');
      requestLimiter.check('register', req.clientIp, 3, 60 * 60 * 1000);
      const envelope = await bodyJSON(req, schemas.loginEnvelope);
      const key = digest(envelope.challengeId), challenge = loginChallenges.get(key);
      loginChallenges.delete(key);
      if (!challenge || challenge.expires <= securityNow() || challenge.ip !== req.clientIp || challenge.host !== req.headers.host || challenge.authPage !== req.authPage) fail(401, '注册验证已过期，请重新打开页面');
      requireCsrf(req, challenge.csrf);
      let body;
      try { body = validate(schemas.register, decryptLoginEnvelope(envelope, loginKeys.privateKey), '注册数据不合法'); }
      catch { fail(400, '注册数据不合法'); }
      if (body.challengeId !== envelope.challengeId || body.nonce !== challenge.nonce || body.timestamp !== challenge.timestamp || Math.abs(securityNow() - body.timestamp) > LOGIN_CHALLENGE_MS) fail(401, '注册验证已过期，请重新打开页面');
      await withAuthBudget(req, async () => {
        const invite = get('SELECT * FROM invites WHERE codeHash=?', digest(body.code));
        // One message for every rejection. Telling "no such code" apart from "used up" would turn
        // this endpoint into an oracle for finding live codes.
        // `!invite.code` covers a row left behind without its plaintext (see the db migration): with
        // no stored code it can never be matched again, so it must not be honoured here either.
        if (!invite || !invite.code || invite.exhaustedAt || invite.expires <= securityNow() || invite.usedCount >= invite.maxUses) fail(400, '邀请码无效或已失效');
        if (get('SELECT id FROM users WHERE username=?', body.username)) fail(409, '用户名已存在');
        const password = await hashPassword(body.password);
        const id = randomUUID();
        db.exec('BEGIN IMMEDIATE');
        try {
          // Consume the invitation with one conditional UPDATE so two sign-ups racing on a
          // maxUses=1 code cannot both succeed: the second sees changes===0 and is refused.
          const claimed = run('UPDATE invites SET usedCount=usedCount+1, exhaustedAt=CASE WHEN usedCount+1>=maxUses THEN ? ELSE exhaustedAt END WHERE id=? AND exhaustedAt IS NULL AND expires>? AND usedCount<maxUses',
            nowISO(), invite.id, securityNow());
          if (Number(claimed.changes) !== 1) fail(400, '邀请码无效或已失效');
          run('INSERT INTO users(id,username,password,role,enabled,downloadRate,uploadRate,quotaBytes,maxConnections,loginCount,onboardingCompleted,createdAt) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
            id, body.username, password, 'user', 1, invite.downloadRate, invite.uploadRate, invite.quotaBytes, invite.maxConnections, 0, 0, nowISO());
          run('INSERT INTO invite_uses(inviteId,userId,ip,createdAt) VALUES(?,?,?,?)', invite.id, id, req.clientIp, nowISO());
          db.exec('COMMIT');
        } catch (error) { db.exec('ROLLBACK'); throw error; }
        audit(null, 'register', body.username);
      }, body.username);
      // No session and no cookie: the new account signs in on the download site, so MFA, passkeys,
      // the auth budget and every audit trail keep running through the one path that already works.
      return json(res, 201, { ok: true });
    }
    if (method === 'POST' && p === '/api/register/available') {
      // Live "is this username taken" probe for the sign-up form. It is deliberately gated on a
      // redeemable invitation: ungated it would be a free account-enumeration oracle for anyone who
      // can reach the sign-up origin, which the register endpoint itself is not (it needs a code).
      // It therefore shares every gate the real submission has — sealed envelope, single-use
      // challenge bound to this host, Origin check, and the unified invitation rejection.
      if (!registrationUrl) fail(404, '页面不存在');
      requestLimiter.check('register-check', req.clientIp, 60, 60_000);
      const envelope = await bodyJSON(req, schemas.loginEnvelope);
      const key = digest(envelope.challengeId), challenge = loginChallenges.get(key);
      loginChallenges.delete(key);
      if (!challenge || challenge.expires <= securityNow() || challenge.ip !== req.clientIp || challenge.host !== req.headers.host || challenge.authPage !== req.authPage) fail(401, '注册验证已过期，请重新打开页面');
      requireCsrf(req, challenge.csrf);
      let body;
      try { body = validate(schemas.registerCheck, decryptLoginEnvelope(envelope, loginKeys.privateKey), '注册数据不合法'); }
      catch { fail(400, '注册数据不合法'); }
      if (body.challengeId !== envelope.challengeId || body.nonce !== challenge.nonce || body.timestamp !== challenge.timestamp || Math.abs(securityNow() - body.timestamp) > LOGIN_CHALLENGE_MS) fail(401, '注册验证已过期，请重新打开页面');
      // Checked with the same predicate as the real submission, and answered with the same message,
      // so the probe can never say "available" for a username the submission would then reject.
      const invite = get('SELECT * FROM invites WHERE codeHash=?', digest(body.code));
      if (!invite || !invite.code || invite.exhaustedAt || invite.expires <= securityNow() || invite.usedCount >= invite.maxUses) fail(400, '邀请码无效或已失效');
      return json(res, 200, { available: !get('SELECT id FROM users WHERE username=?', body.username) });
    }
    if (method === 'POST' && (p === '/api/login' || p === '/api/admin/login')) {
      const envelope = await bodyJSON(req, schemas.loginEnvelope);
      const key = digest(envelope.challengeId), challenge = loginChallenges.get(key);
      loginChallenges.delete(key);
      if (!challenge || challenge.expires <= securityNow() || challenge.ip !== req.clientIp || challenge.host !== req.headers.host || challenge.authPage !== req.authPage) fail(401, '登录验证已过期');
      requireCsrf(req, challenge.csrf);
      let body;
      try { body = validate(schemas.loginPlain, decryptLoginEnvelope(envelope, loginKeys.privateKey), '登录数据不合法'); }
      catch { fail(400, '登录数据不合法'); }
      if (body.challengeId !== envelope.challengeId || body.nonce !== challenge.nonce || body.timestamp !== challenge.timestamp || Math.abs(securityNow() - body.timestamp) > LOGIN_CHALLENGE_MS) fail(401, '登录验证已过期');
      const user = await withAuthBudget(req, async () => {
        const candidate = get('SELECT * FROM users WHERE username=?', body.username);
        const encoded = candidate?.password || fakePassword;
        const ok = await verifyPassword(body.password, encoded);
        if (passwordNeedsUpgrade(encoded)) await verifyPassword(body.password, fakePassword);
        const current = candidate && userById(candidate.id);
        if (!ok || !current?.enabled || candidate.password !== current.password) fail(401, '用户名或密码不正确');
        if (passwordNeedsUpgrade(current.password)) {
          const upgraded = await hashPassword(body.password);
          run('UPDATE users SET password=? WHERE id=? AND password=?', upgraded, current.id, current.password);
          current.password = upgraded;
        }
        if (current.role === 'admin') adminNetwork(req);
        return current;
      }, body.username, true);
      if (p === '/api/admin/login') admin(user);
      const kind = p === '/api/admin/login' ? 'admin' : 'user';
      const hasMfa = Boolean(get('SELECT userId FROM admin_mfa WHERE userId=?', user.id));
      const hasPasskey = Boolean(get('SELECT id FROM passkeys WHERE userId=? LIMIT 1', user.id));
      if (hasMfa || hasPasskey || (user.role === 'admin' && requireMfa)) return mfaChallenge(req, res, user, kind);
      return finishLogin(req, res, user, kind, 'password');
    }

    if (method === 'POST' && p === '/api/auth/mfa') {
      const body = await bodyJSON(req, schemas.mfa);
      const key = digest(typeof body.challenge === 'string' ? body.challenge : '');
      const { value: challenge, user } = passwordFactor(req, body.challenge);
      if (!challenge.methods.includes('totp')) fail(400, '未开通认证器验证');
      if (user.role === 'admin') adminNetwork(req);
      await withAuthBudget(req, () => {
        if (challenge.secret) {
          if (get('SELECT userId FROM admin_mfa WHERE userId=?', user.id)) fail(409, '认证器已绑定，请重新登录');
          const step = verifyTotp(challenge.secret, body.code, -1, securityNow());
          if (step === null) fail(400, '动态码无效');
          run('INSERT INTO admin_mfa(userId,secret,lastStep) VALUES(?,?,?)', user.id, seal(challenge.secret, mfaKey, user.id), step);
          run('DELETE FROM sessions WHERE userId=?', user.id);
          audit(user, 'mfa_enroll');
        } else checkMfa(user, body.code);
      }, user.username);
      passwordFactor(req, body.challenge);
      challenges.delete(key);
      return finishLogin(req, res, user, challenge.kind, 'password_totp');
    }

    if ((method === 'GET' || method === 'HEAD') && p.startsWith('/d/')) {
      const token = p.slice(3);
      if (!/^[A-Za-z0-9_-]{43}$/.test(token)) fail(404, '下载链接无效或已过期');
      const link = get('SELECT * FROM links WHERE token=? AND expires>?', digest(token), Date.now());
      const user = link && userById(link.userId);
      if (!user?.enabled) fail(404, '下载链接无效或已过期');
      requestLimiter.check('download-link', user.id, 240, 60_000);
      // The link itself proves authorisation granted when it was minted. Preserve an administrator's
      // existing links to other users' files without re-granting general visibility on the client.
      return download(req, res, user, fileById(link.fileId), link.token, user.role === 'admin');
    }
    if (p.startsWith('/api/')) {
      const user = authenticate(req, res);
      requestLimiter.check('api', user.id, 600, 60_000);
      if (!['GET', 'HEAD'].includes(method)) requireCsrf(req);
      if (p === '/api/account/email' && method === 'POST') {
        const { email } = await bodyJSON(req, schemas.accountEmail);
        const current = authenticate(req, res); requireCsrf(req);
        if (!run("UPDATE users SET email=? WHERE id=? AND email=''", email, current.id).changes) fail(409, '邮箱已填写');
        return json(res, 200, { ok: true });
      }
      if (p === '/api/passkeys' && method === 'GET') return json(res, 200, { passkeys: passkeys.list(user.id) });
      if (p === '/api/passkeys' && method === 'DELETE') {
        const body = await bodyJSON(req, schemas.passkeyDelete);
        const current = authenticate(req, res);
        consumeIdentity(req, current, body.verification, 'passkey-delete');
        const name = passkeys.remove(current.id, body.id);
        audit(current, 'passkey_delete', name);
        return json(res, 200, { ok: true });
      }
      if (p === '/api/passkeys/register/options' && method === 'POST') {
        const body = await bodyJSON(req, schemas.passkeyCreate);
        const current = authenticate(req, res);
        consumeIdentity(req, current, body.verification, 'passkey-create');
        return json(res, 200, await passkeys.registerOptions(req, current, body.name, expectedOrigin, digest(sessionToken(req))));
      }
      if (p === '/api/passkeys/register/verify' && method === 'POST') {
        const body = await bodyJSON(req, schemas.passkeyResponse);
        const current = authenticate(req, res);
        const name = await passkeys.registerVerify(req, current, body, digest(sessionToken(req)), () => authenticate(req, res));
        audit(current, 'passkey_create', name);
        return json(res, 200, { ok: true });
      }
      if (method === 'POST' && p === '/api/admin/reauth') {
        admin(user);
        requestLimiter.check('admin-reauth', `${req.clientIp}:${user.id}`, 5, 60_000);
        const body = await bodyJSON(req, schemas.reauth);
        await withAuthBudget(req, async () => {
          if (!await verifyPassword(body.password, user.password)) fail(400, '密码不正确');
          const current = authenticate(req, res);
          if (current.password !== user.password) fail(401, '账号已更新，请重新登录');
          checkMfa(current, body.code);
        }, user.username);
        run('UPDATE sessions SET reauthUntil=? WHERE token=?', securityNow() + reauthMs, digest(sessionToken(req)));
        audit(user, 'reauth'); return json(res, 200, { ok: true });
      }
      if (method === 'POST' && p === '/api/logout') {
        await bodyJSON(req, schemas.empty);
        const kind = authKind(req);
        const token = sessionToken(req, kind);
        run('DELETE FROM sessions WHERE token=?', digest(token));
        const name = kind === 'admin' ? ADMIN_COOKIE : USER_COOKIE;
        res.setHeader('Set-Cookie', `${name}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secureCookie ? '; Secure' : ''}`);
        res.writeHead(204); res.end(); return;
      }
      if (method === 'POST' && p === '/api/onboarding/complete') {
        await bodyJSON(req, schemas.empty);
        run('UPDATE users SET onboardingCompleted=1 WHERE id=?', user.id);
        return json(res, 200, { ok: true });
      }
      if (method === 'POST' && p === '/api/sessions/revoke-all') {
        await bodyJSON(req, schemas.empty);
        run('DELETE FROM sessions WHERE userId=?', user.id); run('DELETE FROM links WHERE userId=?', user.id);
        abortUser(user.id); audit(user, 'logout_all');
        const name = authKind(req) === 'admin' ? ADMIN_COOKIE : USER_COOKIE;
        res.setHeader('Set-Cookie', `${name}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secureCookie ? '; Secure' : ''}`);
        res.writeHead(204); res.end(); return;
      }
      if (method === 'POST' && p === '/api/identity/verify') {
        requestLimiter.check('identity', `${req.clientIp}:${user.id}`, 5, 60_000);
        const body = await bodyJSON(req, schemas.identity);
        await withAuthBudget(req, async () => {
          if (!await verifyPassword(body.currentPassword, user.password)) fail(400, '当前密码不正确');
        }, user.username);
        const current = authenticate(req, res);
        if (current.password !== user.password) fail(409, '账号已更新，请重新登录');
        for (const [key, value] of identityChallenges) {
          if (value.expires <= securityNow() || value.userId === current.id) identityChallenges.delete(key);
        }
        const verification = randomToken();
        identityChallenges.set(digest(verification), {
          userId: current.id, password: current.password, ip: req.clientIp, host: req.headers.host,
          session: digest(sessionToken(req)), action: body.action, expires: securityNow() + 5 * 60 * 1000,
        });
        return json(res, 200, { verification });
      }
      if (method === 'POST' && p === '/api/password') {
        requestLimiter.check('password', `${req.clientIp}:${user.id}`, 5, 60_000);
        const body = await bodyJSON(req, schemas.passwordChange);
        let current = authenticate(req, res);
        const identity = consumeIdentity(req, current, body.verification, 'password');
        const password = await hashPassword(body.newPassword);
        current = authenticate(req, res);
        if (current.password !== identity.password) fail(409, '账号已更新，请重新登录');
        run('UPDATE users SET password=? WHERE id=?', password, user.id);
        // Rotate onto the SAME session instead of issuing a second Set-Cookie: emitting a
        // new deer_session/deer_admin_session value alongside the one authenticate() just
        // renewed gives clients two conflicting tokens for one cookie name (RFC 6265 stores
        // only the first), which leaves them holding a deleted session. The caller's own
        // session survives; every other session and download link is revoked.
        run('DELETE FROM sessions WHERE userId=? AND token<>?', user.id, digest(sessionToken(req)));
        run('DELETE FROM links WHERE userId=?', user.id);
        abortUser(user.id);
        const csrfToken = randomToken();
        const hasMfa = Boolean(get('SELECT userId FROM admin_mfa WHERE userId=?', user.id)
          || get('SELECT id FROM passkeys WHERE userId=? LIMIT 1', user.id));
        run('UPDATE sessions SET csrf=?,expires=?,mfaVerified=?,reauthUntil=? WHERE token=?',
          csrfToken, securityNow() + SESSION_MS, hasMfa ? 1 : 0,
          user.role === 'admin' && requireMfa ? securityNow() + reauthMs : 0, digest(sessionToken(req)));
        audit(user, 'password_change');
        return json(res, 200, { csrfToken });
      }
      if (method === 'POST' && p === '/api/mfa/reset') {
        requestLimiter.check('mfa-reset', `${req.clientIp}:${user.id}`, 5, 60_000);
        const body = await bodyJSON(req, schemas.mfaReset);
        const current = authenticate(req, res);
        consumeIdentity(req, current, body.verification, 'mfa');
        return mfaChallenge(req, res, current, 'reset', true);
      }
      if (method === 'POST' && p === '/api/mfa/reset/confirm') {
        requestLimiter.check('mfa-reset-confirm', `${req.clientIp}:${user.id}`, 5, 60_000);
        const body = await bodyJSON(req, schemas.mfa);
        const key = digest(body.challenge), challenge = challenges.get(key);
        if (!challenge || challenge.kind !== 'reset' || challenge.expires <= securityNow()
          || challenge.ip !== req.clientIp || challenge.host !== req.headers.host || challenge.userId !== user.id
          || challenge.session !== digest(sessionToken(req))) fail(401, '验证已过期，请重新开始');
        const current = authenticate(req, res);
        if (current.password !== challenge.password) { challenges.delete(key); fail(401, '账号已更新，请重新开始'); }
        const step = verifyTotp(challenge.secret, body.code, -1, securityNow());
        if (step === null) fail(400, '动态码无效');
        const replacingTotp = Boolean(get('SELECT userId FROM admin_mfa WHERE userId=?', current.id));
        db.exec('BEGIN IMMEDIATE');
        try {
          run(`INSERT INTO admin_mfa(userId,secret,lastStep) VALUES(?,?,?)
            ON CONFLICT(userId) DO UPDATE SET secret=excluded.secret,lastStep=excluded.lastStep`,
          current.id, seal(challenge.secret, mfaKey, current.id), step);
          run('DELETE FROM sessions WHERE userId=? AND token<>?', current.id, digest(sessionToken(req)));
          run('DELETE FROM links WHERE userId=?', current.id);

          run('UPDATE sessions SET mfaVerified=1,reauthUntil=? WHERE token=?',
            current.role === 'admin' ? securityNow() + reauthMs : 0, digest(sessionToken(req)));
          db.exec('COMMIT');
        } catch (error) { db.exec('ROLLBACK'); throw error; }
        challenges.delete(key);
        abortUser(current.id);
        if (replacingTotp) audit(current, 'mfa_delete', '替换原认证器');
        audit(current, 'mfa_enroll', replacingTotp ? '绑定新认证器' : '首次绑定');
        return json(res, 200, { ok: true });
      }
      if (method === 'GET' && (p === '/api/me' || p === '/api/admin/session')) {
        if (p === '/api/admin/session') admin(user);
        return json(res, 200, { user: publicUser(user), csrfToken: req.csrfPlain,
          ...(!canUseAdminPrivileges(req, user) && { onboardingRequired: !Boolean(user.onboardingCompleted) }),
          limits: { maxFileBytes, linkTtlMs: linkMs } });
      }
      if (method === 'POST' && p === '/api/files/upload-check') {
        requestLimiter.check('upload-check', user.id, 30, 60_000);
        const input = await bodyJSON(req, schemas.uploadCheck);
        const current = authenticate(req, res);
        if (input.size !== undefined) {
          uploadQuota(current, input.size);
          if (!get("SELECT 1 FROM blobs WHERE size=? AND source='oss' AND refCount>0 LIMIT 1", input.size)) {
            return json(res, 200, { uploadRequired: true });
          }
        }
        const challenge = randomToken(), nonce = randomToken();
        for (const [key, value] of uploadChallenges) if (value.expires <= securityNow()) uploadChallenges.delete(key);
        if ([...uploadChallenges.values()].filter(value => value.userId === current.id).length >= 32) return json(res, 200, { uploadRequired: true });
        uploadChallenges.set(digest(challenge), { userId: current.id, nonce, session: digest(sessionToken(req)), expires: securityNow() + 10 * 60_000 });
        return json(res, 200, { challenge, nonce });
      }
      if (method === 'POST' && p === '/api/files/upload-reuse') {
        requestLimiter.check('upload-reuse', user.id, 30, 60_000);
        return reuseUpload(req, res, user);
      }
      if (p === '/api/files/paste' && method === 'POST') {
        const body = await bodyJSON(req, schemas.paste);
        const current = authenticate(req, res);
        const adminAccess = canUseAdminPrivileges(req, current);
        const destination = validateFolder(body.destination);
        const fileIds = [...new Set(body.fileIds)];
        const requestedFolders = [...new Set(body.folderPaths.map(validateFolder))].filter(Boolean);
        if (!fileIds.length && !requestedFolders.length) fail(400, '请选择要剪切的文件或文件夹');
        const folders = requestedFolders.filter(folder => !requestedFolders.some(parent => folder !== parent && folder.startsWith(`${parent}/`)));
        if (folders.some(folder => destination === folder || destination.startsWith(`${folder}/`))) fail(409, '不能粘贴到自身或子目录');
        const folderRows = folders.map(folderByPath);
        folderRows.forEach(folder => canMoveFolder(current, folder, adminAccess));
        const allFolders = all('SELECT path,ownerId,createdAt FROM folders');
        const within = (value, root) => value === root || value.startsWith(`${root}/`);
        const movedFolderRows = allFolders.filter(row => folders.some(folder => within(row.path, folder)));
        const movedOldPaths = new Set(movedFolderRows.map(row => row.path));
        const folderChanges = movedFolderRows.map(row => {
          const source = folders.find(folder => within(row.path, folder));
          const relative = row.path === source ? '' : row.path.slice(source.length + 1);
          const movedRoot = destination ? `${destination}/${source.split('/').at(-1)}` : source.split('/').at(-1);
          return { ...row, nextPath: relative ? `${movedRoot}/${relative}` : movedRoot };
        });
        const targetPaths = new Set();
        for (const change of folderChanges) {
          if (targetPaths.has(change.nextPath) || (get('SELECT path FROM folders WHERE path=?', change.nextPath) && !movedOldPaths.has(change.nextPath))) fail(409, '目标文件夹已存在');
          targetPaths.add(change.nextPath);
        }
        const filesToMove = new Map();
        for (const id of fileIds) {
          const file = fileById(id);
          canRead(current, file, adminAccess);
          filesToMove.set(file.id, file);
        }
        const descendantFiles = folders.length ? all('SELECT * FROM files').filter(file => folders.some(folder => within(file.folder, folder))) : [];
        for (const file of descendantFiles) {
          if (!adminAccess && file.ownerId !== current.id && file.visibility !== 'public') fail(403, '子目录里有你不可见的文件，无法整体移动');
          filesToMove.set(file.id, file);
        }
        const fileChanges = [...filesToMove.values()].map(file => {
          const source = folders.find(folder => within(file.folder, folder));
          if (!source) return { file, nextFolder: destination };
          const relative = file.folder === source ? '' : file.folder.slice(source.length + 1);
          const movedRoot = destination ? `${destination}/${source.split('/').at(-1)}` : source.split('/').at(-1);
          return { file, nextFolder: relative ? `${movedRoot}/${relative}` : movedRoot };
        });
        db.exec('BEGIN IMMEDIATE');
        try {
          if (destination) ensureFolderPath(destination, current.id);
          for (const row of movedFolderRows) run('DELETE FROM folders WHERE path=?', row.path);
          for (const change of folderChanges) run('INSERT INTO folders(path,ownerId,createdAt) VALUES(?,?,?)', change.nextPath, change.ownerId, change.createdAt);
          for (const change of fileChanges) {
            if (change.nextFolder !== change.file.folder) run('UPDATE files SET folder=?,modifiedAt=? WHERE id=?', change.nextFolder, nowISO(), change.file.id);
          }
          db.exec('COMMIT');
        } catch (error) { db.exec('ROLLBACK'); throw error; }
        audit(current, 'paste', `${fileChanges.length} 个文件，${folderChanges.length} 个文件夹`);
        return json(res, 200, { movedFiles: fileChanges.length, movedFolders: folders.length });
      }
      if (p === '/api/files') {
        if (method === 'POST') { requestLimiter.check('upload', user.id, 30, 60_000); return upload(req, res, user, url); }
        if (method === 'GET') {
          requestLimiter.check('file-list', user.id, 120, 60_000);
          const { q, scope, page, pageSize: limit, sort, direction } = validate(schemas.fileList, queryObject(url), '文件列表参数不合法');
          const adminAccess = canUseAdminPrivileges(req, user);
          const where = `WHERE (?=1 OR ownerId=? OR visibility='public') AND (?!='mine' OR ownerId=?)
            AND (instr(lower(name),lower(?))>0 OR instr(lower(folder),lower(?))>0)`;
          const params = [adminAccess ? 1 : 0, user.id, scope, user.id, q, q];
          const files = all(`SELECT f.id,f.name,f.folder,f.size,f.ownerId,f.visibility,f.createdAt,f.modifiedAt,u.username AS ownerName FROM files f JOIN users u ON u.id=f.ownerId
            ${where} ORDER BY ${SORT_FIELDS[sort]} ${direction.toUpperCase()},f.id ${direction.toUpperCase()} LIMIT ? OFFSET ?`, ...params, limit + 1, page * limit);
          const resultFiles = files.slice(0, limit).map(fileListItem);
          return json(res, 200, { files: resultFiles, folders: visibleFolders(user, scope, resultFiles, adminAccess), hasMore: files.length > limit });
        }
      }
      if (p === '/api/folders') {
        if (method === 'GET') return json(res, 200, { folders: visibleFolders(user, 'all', [], canUseAdminPrivileges(req, user)) });
        const body = await bodyJSON(req, schemas.folderCreate);
        const folder = validateFolder(body.path);
        if (!folder) fail(400, '文件夹路径不能为空');
        if (get('SELECT path FROM folders WHERE path=?', folder)) fail(409, '文件夹已存在');
        ensureFolderPath(folder, user.id);
        audit(user, 'folder_create', folder);
        return json(res, 201, { folder: { path: folder } });
      }
      const folderRoute = /^\/api\/folders\/(.+)$/.exec(p);
      if (folderRoute && method === 'DELETE') {
        let folderPath;
        try { folderPath = decodeURIComponent(folderRoute[1]); } catch { fail(400, '文件夹路径不合法'); }
        const folder = folderByPath(folderPath);
        canManageFolder(user, folder, canUseAdminPrivileges(req, user));
        const descendantFiles = get(`SELECT 1 FROM files
          WHERE folder=? OR (length(folder)>length(?) AND substr(folder,1,length(?) + 1)=? || '/')
          LIMIT 1`, folder.path, folder.path, folder.path, folder.path);
        if (descendantFiles) fail(409, '文件夹或子目录中仍有文件');
        run(`DELETE FROM folders
          WHERE path=? OR (length(path)>length(?) AND substr(path,1,length(?) + 1)=? || '/')`,
        folder.path, folder.path, folder.path, folder.path);
        audit(user, 'folder_delete', folder.path);
        res.writeHead(204); res.end(); return;
      }
      const fileRoute = /^\/api\/files\/([0-9a-f-]{36})(?:\/(download|link|links|visibility|name|copy))?$/.exec(p);
      if (fileRoute) {
        let adminAccess = canUseAdminPrivileges(req, user);
        let file = fileById(fileRoute[1]); canRead(user, file, adminAccess);
        const refreshManagement = () => {
          const current = authenticate(req, res);
          adminAccess = canUseAdminPrivileges(req, current);
          file = fileById(fileRoute[1]);
          canRead(current, file, adminAccess);
          canManage(current, file, adminAccess);
          return current;
        };
        const action = fileRoute[2];
        if (method === 'GET' && !action) {
          requestLimiter.check('file-list', user.id, 120, 60_000);
          return json(res, 200, { file: fileView(file) });
        }
        if ((method === 'GET' || method === 'HEAD') && action === 'download') { requestLimiter.check('download', user.id, 240, 60_000); return download(req, res, user, file, null, adminAccess); }
        if (method === 'POST' && action === 'copy') return copyStoredFile(req, res, user, fileRoute[1]);
        if (method === 'PATCH' && action === 'name') {
          canManage(user, file, adminAccess);
          const body = await bodyJSON(req, schemas.fileRename);
          const current = refreshManagement();
          const name = validateName(body.name);
          if (name !== file.name) {
            if (get('SELECT id FROM files WHERE folder=? AND name=?', file.folder, name)) fail(409, '当前目录已有同名文件');
            run('UPDATE files SET name=?,modifiedAt=? WHERE id=?', name, nowISO(), file.id);
            audit(current, 'file_rename', `${file.name} → ${name}`);
          }
          return json(res, 200, { ok: true });
        }
        if (method === 'POST' && action === 'link') {
          canManage(user, file, adminAccess);
          requestLimiter.check('link', user.id, 30, 60_000);
          const { expiresInMs = linkMs } = await bodyJSON(req, schemas.fileLink);
          const current = refreshManagement();
          if (expiresInMs > linkMs) fail(400, '有效期超过服务端允许的上限');
          const token = randomToken(), expires = Date.now() + expiresInMs;
          run('DELETE FROM links WHERE userId=? AND fileId=?', current.id, file.id);
          run('INSERT INTO links(token,userId,fileId,expires) VALUES(?,?,?,?)', digest(token), current.id, file.id, expires);
          audit(current, 'link_create', file.name);
          return json(res, 200, { url: `/d/${token}`, expiresAt: new Date(expires).toISOString() });
        }
        if (method === 'DELETE' && action === 'links') {
          canManage(user, file, adminAccess);
          await bodyJSON(req, schemas.empty);
          const current = refreshManagement();
          run('DELETE FROM links WHERE fileId=?', file.id);
          for (const group of active.values()) for (const item of group) {
            if (item.fileId === file.id && item.linkToken) item.controller.abort(new Error('下载链接已撤销'));
          }
          audit(current, 'link_revoke', file.name); res.writeHead(204); res.end(); return;
        }
        if (method === 'PATCH' && action === 'visibility') {
          canManage(user, file, adminAccess);
          const body = await bodyJSON(req, schemas.visibility);
          const current = refreshManagement();
          if (body.visibility !== file.visibility) run('UPDATE files SET visibility=?,modifiedAt=? WHERE id=?', body.visibility, nowISO(), file.id);
          audit(current, 'visibility_update', file.name);
          return json(res, 200, { ok: true });
        }
        if (method === 'DELETE' && !action) {
          await bodyJSON(req, schemas.empty);
          const current = refreshManagement();
          if ([...active.values()].some(group => [...group].some(t => t.fileId === file.id))) fail(409, '文件正在传输，请稍后删除');
          // 没有 blob 的记录（source='local'）字节随记录走，顺序仍是"先删字节再删记录"：挂载拒绝
          // 删除时留下记录和链接，管理员修好权限后可以原样重试。
          if (!file.blobId) {
            try {
              await unlink(storedPath(file)).catch(error => { if (error.code !== 'ENOENT') throw error; });
            } catch (error) {
              fail(500, `无法删除存储文件（${error.code || error.message}），请检查挂载状态、文件权限和 OSS 删除权限`);
            }
            run('DELETE FROM files WHERE id=?', file.id);
            audit(current, 'delete', file.name); res.writeHead(204); res.end(); return;
          }
          // 有 blob 时删除只是摘索引：先同步地摘掉索引并减引用，只有最后一个引用才碰字节。
          // 事务里不许 await，unlink 放到事务之后 —— 期间这条 blob 已退休（refCount=0），
          // 上传的复用查询带 refCount>0 过滤，不会选中它。
          const row = file;
          // 分享链接挂在 files 上（ON DELETE CASCADE）且外键是开着的：删索引会连带清掉它们。
          // 先抓一份，补偿时原样写回，否则"字节删不掉"这一次失败会把链接永久烧掉。
          const linkRows = all('SELECT token,userId,fileId,expires FROM links WHERE fileId=?', file.id);
          let retirePath = '';
          db.exec('BEGIN IMMEDIATE');
          try {
            run('DELETE FROM files WHERE id=?', file.id);
            run('UPDATE blobs SET refCount=refCount-1 WHERE id=?', file.blobId);
            const left = get('SELECT refCount FROM blobs WHERE id=?', file.blobId);
            if (left && left.refCount <= 0) retirePath = storagePath(filesDir, file.blobId);
            db.exec('COMMIT');
          } catch (error) {
            try { db.exec('ROLLBACK'); } catch { }
            throw error;
          }
          if (retirePath) {
            try {
              await unlink(retirePath).catch(error => { if (error.code !== 'ENOENT') throw error; });
            } catch (error) {
              // 字节没删掉，索引就不能算删掉：把原记录整行写回、引用计数加回去，管理员修好挂载后
              // 还能看到并重试这次删除。
              db.exec('BEGIN IMMEDIATE');
              try {
                run('INSERT INTO files(id,name,size,sha256,mime,folder,visibility,ownerId,createdAt,source,localName,localFolder,blobId,modifiedAt,downloadCount) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)', row.id, row.name, row.size, row.sha256, row.mime, row.folder, row.visibility, row.ownerId, row.createdAt, row.source, row.localName, row.localFolder, row.blobId, row.modifiedAt, row.downloadCount);
                // 外键要求 files 行先回来，链接才有落点。
                for (const link of linkRows) run('INSERT OR IGNORE INTO links(token,userId,fileId,expires) VALUES(?,?,?,?)', link.token, link.userId, link.fileId, link.expires);
                run('UPDATE blobs SET refCount=refCount+1 WHERE id=?', row.blobId);
                db.exec('COMMIT');
              } catch (rollbackError) {
                try { db.exec('ROLLBACK'); } catch { }
                throw rollbackError;
              }
              fail(500, `无法删除存储文件（${error.code || error.message}），请检查挂载状态、文件权限和 OSS 删除权限`);
            }
            try { run('DELETE FROM blobs WHERE id=?', row.blobId); } catch (error) { console.error('Retired blob row cleanup failed:', error.code || error.message); }
          }
          audit(current, 'delete', file.name); res.writeHead(204); res.end(); return;
        }
      }
      if (p.startsWith('/api/admin/')) {
        admin(user);
        requestLimiter.check(method === 'GET' ? 'admin-read' : 'admin-write', user.id, method === 'GET' ? 120 : 30, 60_000);
        if (method === 'DELETE' && p === '/api/admin/users') {
          const body = await bodyJSON(req, schemas.deleteUsers);
          const current = authenticate(req, res); admin(current); requireRecentAuth(req, current);
          const targetIds = [...new Set(body.ids)];
          const targets = targetIds.map(id => userById(id)).filter(Boolean);
          if (!targets.length) return json(res, 200, { deleted: 0 });
          if (targets.some(target => target.id === current.id)) fail(400, '不能删除当前登录的管理员');
          const enabledAdmins = get("SELECT COUNT(*) AS n FROM users WHERE role='admin' AND enabled=1").n;
          const removedAdmins = targets.filter(target => target.role === 'admin' && target.enabled).length;
          if (enabledAdmins - removedAdmins < 1) fail(409, '必须保留至少一个启用的管理员');
          const fileRows = targets.flatMap(target => all('SELECT id,name FROM files WHERE ownerId=?', target.id));
          if (fileRows.some(file => [...active.values()].some(group => [...group].some(item => item.fileId === file.id)))) fail(409, '所选用户有文件正在传输，请稍后重试');
          const removedCredentials = targets.flatMap(target => [
            ...(get('SELECT userId FROM admin_mfa WHERE userId=?', target.id) ? [{ action: 'mfa_delete', target: target.username }] : []),
            ...all('SELECT name FROM passkeys WHERE userId=?', target.id).map(key => ({ action: 'passkey_delete', target: `${target.username} · ${key.name}` })),
          ]);
          db.exec('BEGIN IMMEDIATE');
          try {
            for (const target of targets) audit(current, 'user_delete', target.username);
            for (const target of targets) {
              run('DELETE FROM links WHERE userId=?', target.id);
              run('DELETE FROM links WHERE fileId IN (SELECT id FROM files WHERE ownerId=?)', target.id);
              run('DELETE FROM admin_mfa WHERE userId=?', target.id);
              run('DELETE FROM sessions WHERE userId=?', target.id);
              run('DELETE FROM invite_uses WHERE userId=?', target.id);
              run('UPDATE files SET ownerId=? WHERE ownerId=?', current.id, target.id);
              run('UPDATE folders SET ownerId=? WHERE ownerId=?', current.id, target.id);
              run('UPDATE invites SET createdBy=? WHERE createdBy=?', current.id, target.id);
              run('DELETE FROM users WHERE id=?', target.id);
            }
            db.exec('COMMIT');
          } catch (error) { db.exec('ROLLBACK'); throw error; }
          for (const target of targets) abortUser(target.id);
          for (const entry of removedCredentials) audit(current, entry.action, entry.target);
          return json(res, 200, { deleted: targets.length });
        }
        if (method === 'GET' && p === '/api/admin/users') return json(res, 200, { users: all('SELECT * FROM users ORDER BY createdAt').map(managedUser) });
        if (method === 'POST' && p === '/api/admin/users') {
          const body = await bodyJSON(req, schemas.userCreate);
          const fields = userFields(body);
          const password = await withAuthBudget(req, () => hashPassword(body.password));
          const current = authenticate(req, res); admin(current);
          if (get('SELECT id FROM users WHERE username=?', body.username)) fail(409, '用户名已存在');
          const id = randomUUID();
          run('INSERT INTO users(id,username,password,role,enabled,downloadRate,uploadRate,quotaBytes,maxConnections,loginCount,onboardingCompleted,createdAt) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)', id, body.username, password, fields.role, fields.enabled, fields.downloadRate, fields.uploadRate, fields.quotaBytes, fields.maxConnections, 0, 1, nowISO());
          audit(user, 'user_create', body.username); return json(res, 201, { user: { id } });
        }
        const userRoute = /^\/api\/admin\/users\/([0-9a-f-]{36})$/.exec(p);
        if (method === 'PATCH' && userRoute) {
          const body = await bodyJSON(req, schemas.userUpdate);
          let password;
          if (body.password !== undefined) {
            password = await withAuthBudget(req, () => hashPassword(body.password), user.username);
          }
          const current = authenticate(req, res); admin(current); requireCsrf(req);
          const target = userById(userRoute[1]); if (!target) fail(404, '用户不存在');
          const fields = userFields(body, target);
          const username = body.username ?? target.username;
          const email = body.email ?? target.email;
          if (username !== target.username && get('SELECT id FROM users WHERE username=? AND id<>?', username, target.id)) fail(409, '用户名已存在');
          if (target.role === 'admin' && target.enabled && (fields.role !== 'admin' || !fields.enabled) && get("SELECT COUNT(*) AS n FROM users WHERE role='admin' AND enabled=1").n <= 1) fail(409, '必须保留至少一个启用的管理员');
          run('UPDATE users SET username=?,email=?,role=?,enabled=?,downloadRate=?,uploadRate=?,quotaBytes=?,maxConnections=?,password=? WHERE id=?', username, email, fields.role, fields.enabled, fields.downloadRate, fields.uploadRate, fields.quotaBytes, fields.maxConnections, password ?? target.password, target.id);
          if (password || username !== target.username || email !== target.email || !fields.enabled || fields.role !== target.role) {
            run('DELETE FROM sessions WHERE userId=?', target.id); run('DELETE FROM links WHERE userId=?', target.id); abortUser(target.id);
          }
          audit(user, 'user_update', target.username);
          if (password) audit(current, 'password_change', target.username);
          return json(res, 200, { ok: true });
        }
        if (method === 'GET' && p === '/api/admin/invites') {
          return json(res, 200, { invites: allInvites().map(inviteView) });
        }
        if (method === 'POST' && p === '/api/admin/invites') {
          const body = await bodyJSON(req, schemas.inviteCreate);
          const current = authenticate(req, res); admin(current);
          const code = randomToken(), id = randomUUID();
          run('INSERT INTO invites(id,code,codeHash,createdBy,note,maxUses,usedCount,expires,createdAt,downloadRate,uploadRate,quotaBytes,maxConnections) VALUES(?,?,?,?,?,?,0,?,?,?,?,?,?)',
            id, code, digest(code), current.id, body.note, body.maxUses, securityNow() + body.expiresInHours * 3600 * 1000, nowISO(),
            body.downloadRate, body.uploadRate, body.quotaBytes, body.maxConnections);
          audit(current, 'invite_create', body.note || id);
          // The code stays readable from the list afterwards; returning it here just saves a fetch.
          return json(res, 201, { code });
        }
        const inviteRoute = /^\/api\/admin\/invites\/([0-9a-f-]{36})$/.exec(p);
        if (method === 'PATCH' && inviteRoute) {
          const body = await bodyJSON(req, schemas.inviteUpdate);
          const current = authenticate(req, res); admin(current);
          const invite = inviteById(inviteRoute[1]);
          if (!invite) fail(404, '邀请码不存在');
          if (body.maxUses !== undefined) {
            // Exhaustion is terminal: raising the total never revives a used-up code. And the total
            // must stay STRICTLY above the used count, so that editing is never the thing that makes
            // a code run out — exhaustion has exactly one cause, a registration taking the last use.
            if (invite.exhaustedAt) fail(409, '邀请码已用完，无法再次启用');
            if (body.maxUses <= invite.usedCount) fail(400, '总数必须大于已使用数量');
          }
          run('UPDATE invites SET maxUses=?,note=?,expires=? WHERE id=?',
            body.maxUses ?? invite.maxUses,
            body.note ?? invite.note,
            body.expiresInHours === undefined ? invite.expires : securityNow() + body.expiresInHours * 3600 * 1000,
            invite.id);
          audit(current, 'invite_update', invite.note || invite.id);
          return json(res, 200, { ok: true });
        }
        if (method === 'DELETE' && p === '/api/admin/invites') {
          const body = await bodyJSON(req, schemas.deleteInvites);
          const current = authenticate(req, res); admin(current); requireRecentAuth(req, current);
          const ids = [...new Set(body.ids)];
          let deleted = 0;
          db.exec('BEGIN IMMEDIATE');
          try {
            for (const id of ids) {
              const invite = inviteById(id);
              if (!invite) continue;
              // The row goes for good; the operations log keeps what it was and how much of it had
              // been handed out, so deleting a code never erases the fact that it existed.
              audit(current, 'invite_delete', `${invite.note || id} (${invite.usedCount}/${invite.maxUses})`);
              run('DELETE FROM invite_uses WHERE inviteId=?', id);
              run('DELETE FROM invites WHERE id=?', id);
              deleted += 1;
            }
            db.exec('COMMIT');
          } catch (error) { db.exec('ROLLBACK'); throw error; }
          return json(res, 200, { deleted });
        }
        if (method === 'POST' && p === '/api/admin/reconcile') {
          await bodyJSON(req, schemas.empty);
          const summary = await reconcileLocalFiles();
          audit(user, 'reconcile', `registered=${summary.registered.length} removed=${summary.removed.length}`);
          return json(res, 200, {
            scanned: summary.scanned,
            registered: summary.registered.length,
            removed: summary.removed.length,
            skipped: summary.skipped.length,
            conflicts: summary.conflicts,
            // Files found but not adopted because no administrator exists yet (fresh install).
            pending: summary.pending || 0,
            // True when removals were refused because the store does not look mounted.
            unmounted: Boolean(summary.unmounted),
          });
        }
        if (method === 'GET' && p === '/api/admin/stats') {
          const transfers = [...active.values()].flatMap(group => [...group]);
          // Report EVERY real mount, not just the one holding DATA_DIR: uploads may live on a
          // separate volume (production mounts ossfs at <DATA_DIR>/files).
          let mounts = await listMounts();
          if (!mounts.length) {
            // Non-Linux (no /proc/mounts): report the one filesystem we can measure.
            const disk = await usageOf(dataDir);
            mounts = disk ? [{ source: dataDir, mountPoint: dataDir, type: 'unknown', ...disk }] : [];
          }
          // Mark which mounts the application actually writes to.
          mounts = classifyMounts(mounts, { dataDir, filesDir, localFilesDir, inside: isInside });
          // How much of the site's own data sits in each store. The object store cannot report a
          // usable capacity through statfs (ossfs answers with a fabricated total), so the panel
          // shows this instead — a number that is actually true.
          const stores = { local: get("SELECT COUNT(*) AS files,COALESCE(SUM(size),0) AS bytes FROM files WHERE source='local'") };
          // Store capacity counts bytes once per live object. Per-account quota intentionally
          // still counts each file index; those two quantities differ after deduplication.
          stores.oss = get("SELECT COUNT(*) AS files,COALESCE(SUM(size),0) AS bytes FROM blobs WHERE source='oss' AND refCount>0");
          return json(res, 200, {
            users: get('SELECT COUNT(*) AS n FROM users').n,
            files: get('SELECT COUNT(*) AS n FROM files').n,
            bytes: stores.oss.bytes + stores.local.bytes,
            stores,
            // 0 = the operator has not declared an upper bound for the object store.
            ossCapacityBytes,
            mounts,
            activeDownloads: transfers.filter(t => t.direction === 'download').length,
            activeUploads: transfers.filter(t => t.direction === 'upload').length,
          });
        }
        if (method === 'GET' && p === '/api/admin/logs') return json(res, 200, adminOperationPage(url, get, all));
        if (method === 'GET' && p === '/api/admin/requests') {
          const query = requestLogQuery(url);
          if (req.headers.accept === 'text/event-stream') return watchRequestLogs(req, res, query);
          return json(res, 200, adminRequestsForDay(query, get, all));
        }
      }
      fail(404, '接口不存在');
    }

    if (!['GET', 'HEAD'].includes(method)) fail(405, '不支持的请求方式');
    if (adminHost && p === '/index.html') {
      res.writeHead(308, { Location: '/' }); res.end(); return;
    }
    if (accountHost && p === '/index.html') {
      res.writeHead(308, { Location: '/' }); res.end(); return;
    }
    const fileListView = /^\/files(?:\/.*)?$/.test(p) || (!adminHost && /^\/my-files(?:\/.*)?$/.test(p));
    const settingsView = /^\/settings(?:\/(?:password|two-factor|passkeys))?\/?$/.test(p);
    const adminView = adminHost && /^\/(?:overview|users|invites|logs|requests(?:\/(?:site|errors))?)\/?$/.test(p);
    const fileDetailView = /^\/file\/[0-9a-f-]{36}\/?$/.test(p);
    const recoveryView = /^\/(?:username-verication|email-verification|reset-password|forgot-password(?:\/(?:verify|reset|done))?)$/.test(p);
    const appView = !accountHost && (p === '/auth/log-in' || recoveryView || fileListView || fileDetailView || settingsView || adminView);
    const asset = p === '/' || appView ? (accountHost ? 'account.html' : adminHost ? 'admin.html' : 'index.html') : p.slice(1);
    if (!/^[a-zA-Z0-9_/-]+\.(?:html|js|css|svg|ico|woff2)$/.test(asset) || asset.includes('..')) fail(404, '页面不存在');
    const relativeFile = publicFile(asset);
    if (!relativeFile) fail(404, '页面不存在');
    const filename = storagePath(PUBLIC, relativeFile);
    let content;
    try {
      const st = await lstat(filename); if (!st.isFile()) fail(404, '页面不存在');
      content = await readFile(filename);
    } catch (error) { if (error.code === 'ENOENT') fail(404, '页面不存在'); throw error; }
    const bootMessage = !accountHost && (recoveryView ? '正在准备重置密码...' : p === '/auth/log-in' ? '正在准备登录...' : '');
    if (bootMessage) {
      content = Buffer.from(content.toString('utf8')
        .replace(/(<section class="boot-screen" aria-label=")[^"]*(")/, '$1' + bootMessage + '$2')
        .replace(/(<p class="boot-copy">)[^<]*(<\/p>)/, '$1' + bootMessage + '$2'));
    }
    const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff2': 'font/woff2' };
    // Static assets carried neither a validator nor a cache directive, so a browser was allowed to
    // keep an old stylesheet or bundle after a deploy — the reported "改完页面没变化". no-cache
    // (store, but always revalidate) plus an ETag keeps refreshes correct and still answers 304.
    const etag = `"${createHash('sha256').update(content).digest('base64url').slice(0, 27)}"`;
    if (recoveryView) res.setHeader('Referrer-Policy', 'no-referrer');
    const cacheControl = recoveryView || p === '/auth/log-in' ? 'no-store' : 'no-cache';
    if (req.headers['if-none-match']?.split(',').map(value => value.trim()).includes(etag)) {
      res.writeHead(304, { ETag: etag, 'Cache-Control': cacheControl }); res.end(); return;
    }
    res.writeHead(200, { 'Content-Type': types[path.extname(filename)], 'Content-Length': content.length, ETag: etag, 'Cache-Control': cacheControl });
    res.end(method === 'HEAD' ? undefined : content);
  }

  const pending = new Set();
  const server = http.createServer({ maxHeaderSize: 16 * 1024 }, (req, res) => {
    const fromTrustedProxy = trustedProxies.has(req.socket.remoteAddress);
    const proxyId = fromTrustedProxy ? req.headers['x-deer-request-id'] : undefined;
    const proxyTime = fromTrustedProxy ? req.headers['x-deer-request-start'] : undefined;
    const context = {
      req, route: '', riskScore: 0, audited: false, username: requestUsernameForLog(req), startedAt: performance.now(),
      requestId: typeof proxyId === 'string' && /^[0-9a-f]{32}$/.test(proxyId) ? proxyId : randomUUID(),
      proxyStartedAt: typeof proxyTime === 'string' && /^\d{10}\.\d{3}$/.test(proxyTime)
        ? new Date(Number(proxyTime.replace('.', ''))).toISOString() : '',
    };
    // Every HTTP request is recorded once the response is finished, so request_logs holds the
    // full picture (including static assets and unauthenticated calls) while the operations
    // trail in `logs` stays limited to key actions. Logging also happens for aborted responses.
    res.once('finish', () => recordRequest(context, res.statusCode));
    res.once('close', () => { if (!res.writableFinished) recordRequest(context, 499); });
    const task = requestContext.run(context, () => route(req, res)).catch(error => {
      if (res.destroyed) return;
      if (res.headersSent) { res.destroy(); return; }
      // A failed download must not retain its file Content-Length on the JSON error.
      for (const name of ['Content-Length', 'Content-Range', 'Content-Disposition']) res.removeHeader(name);
      const status = error.status || (error.code === 'ENOSPC' ? 507 : 500);
      if (status === 500) console.error('Request failed:', error.code || error.message);
      // Denied requests are telemetry: they are captured by recordRequest in request_logs and
      // deliberately kept out of the key-operation trail.
      context.audited = true;
      if (error.sessionExpired) {
        res.setHeader('X-Deer-Session', 'expired');
        if (req.headers['sec-fetch-mode'] === 'navigate' || req.headers.accept?.includes('text/html')) {
          return showSessionError(req, res);
        }
      }
      if (status === 429) res.setHeader('Retry-After', String(error.retryAfter || 60));
      const codes = { 400: 'INVALID_REQUEST', 401: 'UNAUTHENTICATED', 403: 'FORBIDDEN', 404: 'NOT_FOUND', 405: 'METHOD_NOT_ALLOWED', 409: 'CONFLICT', 411: 'LENGTH_REQUIRED', 413: 'PAYLOAD_TOO_LARGE', 414: 'URI_TOO_LONG', 415: 'UNSUPPORTED_MEDIA_TYPE', 416: 'RANGE_NOT_SATISFIABLE', 429: 'RATE_LIMITED', 507: 'INSUFFICIENT_STORAGE' };
      const code = ['REAUTH_REQUIRED', 'UPLOAD_CHALLENGE_EXPIRED'].includes(error.code) ? error.code : codes[status] || 'INTERNAL_ERROR';
      const message = error.status ? error.message : status === 507 ? '磁盘空间不足' : '服务暂时无法完成请求';
      json(res, status, { error: { code, message }, requestId: context.requestId });
    }).finally(() => pending.delete(task));
    pending.add(task);
  });
  server.requestTimeout = 30 * 60 * 1000;
  server.headersTimeout = 15 * 1000;
  server.keepAliveTimeout = 5000;
  server.maxHeadersCount = 60;
  let cleanupRetry = null;
  const cleanup = setInterval(() => {
    if (!cleanupRetry) cleanupRetry = uploadCleanup.retry().finally(() => { cleanupRetry = null; });
    const now = Date.now();
    for (const [key, challenge] of uploadChallenges) if (challenge.expires <= securityNow()) uploadChallenges.delete(key);
    run('DELETE FROM sessions WHERE expires<=?', now); run('DELETE FROM links WHERE expires<=?', now);
    run('DELETE FROM logs WHERE id NOT IN (SELECT id FROM logs ORDER BY id DESC LIMIT 10000)');
    run('DELETE FROM password_recovery_failures WHERE failedAt<=?', securityNow() - RECOVERY_PROTECTION_MS);
    run('DELETE FROM password_recovery_locks WHERE until<=?', securityNow());
    cleanRecoveryRequests();
    authBudget.cleanup();
    requestLimiter.cleanup();
    for (const [key, value] of challenges) if (value.expires <= securityNow()) challenges.delete(key);
    for (const [id, page] of authPages) if (page.expires <= securityNow()) authPages.delete(id);
    for (const [key, value] of loginChallenges) if (value.expires <= securityNow()) loginChallenges.delete(key);
    for (const [key, value] of identityChallenges) if (value.expires <= securityNow()) identityChallenges.delete(key);
    // Roll completed log periods into archives without creating an empty daily file.
    eventLog.maintain();
  }, 60 * 1000);
  cleanup.unref();
  let closed = false;
  return {
    server, setupRequired, async close() {
      if (closed) return; closed = true;
      clearInterval(cleanup);
      for (const id of active.keys()) abortUser(id);
      limiter.close();
      globalLimiter.close();
      await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
      // Let aborted transfer handlers finish their file cleanup before closing SQLite.
      await Promise.allSettled([...pending]);
      if (cleanupRetry) await cleanupRetry;
      await uploadCleanup.retry();
      await eventLog.close();
      db.close();
    }
  };
}
