import { z } from 'zod';

const forbiddenKeys = new Set(['__proto__', 'constructor', 'prototype']);
const username = z.string().regex(/^[A-Za-z0-9_.-]{3,32}$/);
const password = z.string().min(8).max(128).regex(/[A-Za-z]/).regex(/[0-9]/).regex(/[^A-Za-z0-9]/);
const registrationUsername = z.string().regex(/^[A-Za-z0-9_]{3,32}$/);
const registrationPassword = z.string().min(8).max(128).regex(/[A-Za-z]/).regex(/[0-9]/);
const id = z.string().uuid();
const role = z.enum(['admin', 'user']);
const visibility = z.enum(['public', 'private']);
const boundedInteger = (min, max) => z.number().int().min(min).max(max);
const email = z.string().trim().max(254).email().transform(value => value.toLowerCase());
const encoded = z.string().regex(/^[A-Za-z0-9_-]+$/).max(1024);
// An invitation code is randomToken(): 32 random bytes, base64url, 43 characters. The bounds
// leave room for a re-generated length without ever accepting a guessable short string.
const inviteCode = z.string().regex(/^[A-Za-z0-9_-]{16,64}$/);
const inviteHours = boundedInteger(1, 24 * 365);

function hasForbiddenKey(value) {
  if (!value || typeof value !== 'object') return false;
  if (Array.isArray(value)) return value.some(hasForbiddenKey);
  return Object.keys(value).some(key => forbiddenKeys.has(key) || hasForbiddenKey(value[key]));
}

export function validate(schema, value, message = '请求参数不合法') {
  if (hasForbiddenKey(value)) throw Object.assign(new Error(message), { status: 400, code: 'INVALID_REQUEST' });
  const result = schema.safeParse(value);
  if (!result.success) throw Object.assign(new Error(message), { status: 400, code: 'INVALID_REQUEST' });
  return result.data;
}

export const schemas = {
  empty: z.object({}).strict(),
  setup: z.object({ token: z.string().min(20).max(128), username, password }).strict(),
  loginEnvelope: z.object({
    challengeId: encoded.max(64), encryptedKey: encoded, iv: encoded.max(32),
    ciphertext: encoded.max(2048), tag: encoded.max(32),
  }).strict(),
  loginPlain: z.object({ username, password: z.string().min(1).max(128), challengeId: encoded.max(64), nonce: encoded.max(64), timestamp: z.number().int() }).strict(),
  // Sign-up travels in the same sealed envelope as sign-in, so the invitation code and the
  // chosen password never appear in a request body in the clear.
  register: z.object({ code: inviteCode, username: registrationUsername, password: registrationPassword, challengeId: encoded.max(64), nonce: encoded.max(64), timestamp: z.number().int() }).strict(),
  // Same sealed envelope as register, without the password: the availability probe must not carry a
  // credential it has no use for.
  registerCheck: z.object({ code: inviteCode, username: registrationUsername, challengeId: encoded.max(64), nonce: encoded.max(64), timestamp: z.number().int() }).strict(),
  inviteCreate: z.object({
    note: z.string().trim().max(60).default(''),
    maxUses: boundedInteger(1, 10000).default(1),
    expiresInHours: inviteHours.default(24 * 7),
    // 0 quota means unrestricted, matching the account fields: an invitation is itself the
    // admission decision, so what the new account may consume is chosen when the code is issued.
    downloadRate: boundedInteger(0, 1024 ** 3).default(5 * 1024 ** 2),
    uploadRate: boundedInteger(0, 1024 ** 3).default(0),
    quotaBytes: boundedInteger(0, 1024 * 1024 ** 3).default(0),
    maxConnections: boundedInteger(1, 32).default(8),
  }).strict(),
  inviteUpdate: z.object({
    maxUses: boundedInteger(1, 10000).optional(),
    note: z.string().trim().max(60).optional(),
    expiresInHours: inviteHours.optional(),
  }).strict(),
  deleteInvites: z.object({ ids: z.array(id).min(1).max(100) }).strict(),
  mfa: z.object({ challenge: encoded.max(64), code: z.string().regex(/^\d{6}$/) }).strict(),
  identity: z.object({ currentPassword: z.string().min(1).max(128), action: z.enum(['password', 'mfa', 'passkey-create', 'passkey-delete']) }).strict(),
  passkeyCreate: z.object({ verification: encoded.max(64), name: z.string().trim().min(1).max(60) }).strict(),
  passkeyDelete: z.object({ verification: encoded.max(64), id: encoded }).strict(),
  passkeyResponse: z.object({ challengeId: encoded.max(64), response: z.record(z.string(), z.unknown()) }).strict(),
  passkeyLoginOptions: z.object({ challenge: encoded.max(64).optional() }).strict(),
  mfaReset: z.object({ verification: encoded.max(64) }).strict(),
  reauth: z.object({ password: z.string().min(1).max(128), code: z.string().regex(/^\d{6}$/) }).strict(),
  recoveryEnvelope: z.object({ challengeId: encoded.max(64), nonce: encoded.max(64), timestamp: z.number().int() }).passthrough(),
  accountEmail: z.object({ email }).strict(),
  recoveryCancel: z.object({ cancelToken: encoded.length(43) }).strict(),
  recoveryStart: z.object({ action: z.literal('start'), username }).strict(),
  recoveryVerify: z.object({ action: z.literal('verify'), flowToken: encoded.length(43), email }).strict(),
  recoveryReset: z.object({
    action: z.literal('reset'), flowToken: encoded.length(43),
    newPassword: registrationPassword, confirmPassword: registrationPassword,
  }).strict().refine(body => body.newPassword === body.confirmPassword),
  passwordChange: z.object({ verification: encoded.max(64), newPassword: registrationPassword, confirmPassword: registrationPassword })
    .strict().refine(body => body.newPassword === body.confirmPassword),
  visibility: z.object({ visibility }).strict(),
  fileLink: z.object({ expiresInMs: boundedInteger(1, 30 * 60 * 1000).optional() }).strict(),
  fileRename: z.object({ name: z.string().min(1).max(240) }).strict(),
  fileCopy: z.object({ destination: z.string().max(160).default('') }).strict(),
  deleteUsers: z.object({ ids: z.array(id).min(1).max(100) }).strict(),
  userCreate: z.object({
    username, password, role: role.default('user'), enabled: z.boolean().default(true),
    downloadRate: boundedInteger(0, 1024 ** 3).default(5 * 1024 ** 2),
    uploadRate: boundedInteger(0, 1024 ** 3).default(0),
    quotaBytes: boundedInteger(0, 1024 * 1024 ** 3).default(10 * 1024 ** 3),
    maxConnections: boundedInteger(1, 32).default(8),
  }).strict(),
  userUpdate: z.object({
    password: registrationPassword.optional(), username: username.optional(), email: email.optional(),
    role: role.optional(), enabled: z.boolean().optional(),
    downloadRate: boundedInteger(0, 1024 ** 3).optional(),
    uploadRate: boundedInteger(0, 1024 ** 3).optional(),
    quotaBytes: boundedInteger(0, 1024 * 1024 ** 3).optional(),
    maxConnections: boundedInteger(1, 32).optional(),
  }).strict(),
  fileList: z.object({
    scope: z.enum(['all', 'mine']).default('all'), q: z.string().max(200).default(''),
    page: z.coerce.number().int().min(0).max(1_000_000).default(0),
    pageSize: z.coerce.number().int().min(1).max(500).default(200),
    sort: z.enum(['name', 'size', 'createdAt']).default('createdAt'),
    direction: z.enum(['asc', 'desc']).default('desc'),
  }).strict(),
  upload: z.object({
    name: z.string().min(1).max(240), folder: z.string().max(160).default(''), root: z.literal('1').optional(), visibility: visibility.default('public'),
  }).strict(),
  uploadCheck: z.object({ size: boundedInteger(0, Number.MAX_SAFE_INTEGER).optional() }).strict(),
  uploadReuse: z.object({
    challenge: encoded.max(64), sha256: z.string().regex(/^[0-9a-f]{64}$/),
    proof: z.string().regex(/^[0-9a-f]{64}$/), size: boundedInteger(0, Number.MAX_SAFE_INTEGER),
    name: z.string().min(1).max(240), folder: z.string().max(160).default(''), root: z.literal(true).optional(), visibility: visibility.default('public'),
  }).strict(),
  folderCreate: z.object({ path: z.string().min(1).max(160) }).strict(),
  paste: z.object({
    fileIds: z.array(id).max(100).default([]),
    folderPaths: z.array(z.string().max(160)).max(100).default([]),
    destination: z.string().max(160).default(''),
  }).strict(),
};

export function queryObject(url) {
  const result = {};
  for (const [key, value] of url.searchParams) {
    if (Object.hasOwn(result, key)) throw Object.assign(new Error('查询参数不合法'), { status: 400, code: 'INVALID_REQUEST' });
    result[key] = value;
  }
  return result;
}
