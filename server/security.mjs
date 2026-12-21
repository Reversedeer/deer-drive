import { BlockList, isIP } from 'node:net';
import { createHmac, randomBytes, timingSafeEqual, createCipheriv, createDecipheriv } from 'node:crypto';

export function normalizeIP(value) {
  if (typeof value !== 'string' || value.includes('%') || !isIP(value)) return null;
  // URL canonicalization also handles hex-form IPv4-mapped IPv6 addresses.
  if (isIP(value) === 6) {
    const canonical = new URL(`http://[${value}]/`).hostname.slice(1, -1);
    const mapped = /^::ffff:([0-9a-f]+):([0-9a-f]+)$/.exec(canonical);
    if (mapped) {
      const n = parseInt(mapped[1], 16) * 65536 + parseInt(mapped[2], 16);
      return [24, 16, 8, 0].map(shift => (n >>> shift) & 255).join('.');
    }
    return canonical;
  }
  return value;
}

export function ipRules(value = '') {
  const rules = new BlockList();
  const entries = value.split(',').map(s => s.trim()).filter(Boolean);
  for (const entry of entries) {
    const parts = entry.split('/');
    const ip = normalizeIP(parts[0]);
    if (!ip || parts.length > 2) throw new Error(`Invalid IP/CIDR: ${entry}`);
    const family = isIP(ip) === 4 ? 'ipv4' : 'ipv6';
    if (parts.length === 1) rules.addAddress(ip, family);
    else {
      const prefix = Number(parts[1]);
      if (!/^\d+$/.test(parts[1]) || prefix < 0 || prefix > (family === 'ipv4' ? 32 : 128)) throw new Error(`Invalid CIDR: ${entry}`);
      rules.addSubnet(ip, prefix, family);
    }
  }
  return {
    size: entries.length, has(value) {
      const ip = normalizeIP(value);
      return Boolean(ip && rules.check(ip, isIP(ip) === 4 ? 'ipv4' : 'ipv6'));
    }
  };
}

export function clientIP(req, trusted) {
  const peer = normalizeIP(req.socket.remoteAddress);
  if (!peer) throw Object.assign(new Error('客户端地址无效'), { status: 400 });
  if (!trusted.has(peer)) return peer;
  // The immediate trusted proxy must overwrite this header with ONE resolved IP.
  const forwarded = normalizeIP(req.headers['x-real-ip']);
  if (!forwarded) throw Object.assign(new Error('可信代理缺少有效的客户端地址'), { status: 400 });
  return forwarded;
}

export class AuthBudget {
  // Failures allowed per bucket inside one 60s window. The account-wide bucket is
  // wider so a shared proxy cannot lock an account out from a single busy host.
  static THRESHOLD = { ip: 5, pair: 5, account: 10 };
  records = new Map();
  jobs = 0;
  loginQueue = [];
  constructor(clock = Date.now) { this.clock = clock; }
  cleanup() { for (const [key, row] of this.records) if (row.until <= this.clock()) this.records.delete(key); }
  async run(ip, account, work, loginSocket = null) {
    if (this.jobs >= 4) {
      if (!loginSocket) throw Object.assign(new Error('认证尝试过多，请稍后重试'), { status: 429 });
      if (this.loginQueue.length >= 128) throw Object.assign(new Error('登录繁忙，请稍后重试'), { status: 503 });
      await new Promise(resolve => this.loginQueue.push(resolve));
    } else {
      this.jobs++;
    }
    try {
      if (loginSocket?.destroyed) throw Object.assign(new Error('登录请求已断开'), { status: 408 });
      return await this.check(ip, account, work);
    } finally {
      // Transfer the slot directly. Waiting logins do not count as failed attempts.
      if (this.loginQueue.length) this.loginQueue.shift()();
      else this.jobs--;
    }
  }
  async check(ip, account, work) {
    // 'ip' bounds one source, 'pair' bounds one source against one account, and
    // 'account' is deliberately source-independent so rotating source addresses
    // cannot outrun the account lockout. All three share one counter and window,
    // but the account-wide bucket gets a wider allowance (see THRESHOLD).
    const normalized = account ? account.toLowerCase() : '';
    const keys = [`ip:${ip}`, ...(account ? [`pair:${ip}:${normalized}`, `account:${normalized}`] : [])];
    const rows = keys.map(key => {
      let row = this.records.get(key);
      if (!row || row.until <= this.clock()) {
        if (this.records.size >= 10000) this.cleanup();
        if (this.records.size >= 10000 && !row) throw Object.assign(new Error('认证繁忙，请稍后重试'), { status: 429 });
        row = { count: 0, until: this.clock() + 60 * 1000 };
        this.records.set(key, row);
      }
      return row;
    });
    if (rows.some((row, index) => row.count >= AuthBudget.THRESHOLD[keys[index].split(':')[0]])) {
      throw Object.assign(new Error('认证尝试过多，请稍后重试'), { status: 429 });
    }
    // Reserve before awaiting; successful requests release only their own reservation.
    rows.forEach(row => row.count++);
    try {
      const result = await work(); rows.forEach(row => row.count--); return result;
    } catch (error) {
      const failures = Math.max(...rows.map(row => row.count));
      await new Promise(resolve => setTimeout(resolve, Math.min(2000, failures * 250)));
      throw error;
    }
  }
}

export class RequestLimiter {
  records = new Map();
  constructor(clock = Date.now) { this.clock = clock; }
  check(bucket, key, limit, windowMs) {
    const id = `${bucket}:${key}`, now = this.clock();
    let row = this.records.get(id);
    if (!row || row.until <= now) { row = { count: 0, until: now + windowMs }; this.records.set(id, row); }
    row.count++;
    if (row.count > limit) throw Object.assign(new Error('请求过于频繁'), { status: 429, code: 'RATE_LIMITED', retryAfter: Math.max(1, Math.ceil((row.until - now) / 1000)) });
    if (this.records.size > 20000) for (const [recordKey, value] of this.records) if (value.until <= now) this.records.delete(recordKey);
  }
  cleanup() { const now = this.clock(); for (const [key, row] of this.records) if (row.until <= now) this.records.delete(key); }
}

export function attackRisk(value) {
  const text = String(value || '').toLowerCase();
  let score = 0;
  for (const pattern of [/union\s+select/, /\bor\s+1\s*=\s*1/, /\bsleep\s*\(/, /\bbenchmark\s*\(/, /information_schema/, /<\s*script/, /javascript\s*:/, /(?:\.\.\/|%2e%2e)/]) {
    if (pattern.test(text)) score += 2;
  }
  return score;
}

const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function encodeSecret(bytes = randomBytes(20)) {
  let bits = 0, value = 0, result = '';
  for (const byte of bytes) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { bits -= 5; result += alphabet[(value >>> bits) & 31]; }
  }
  if (bits) result += alphabet[(value << (5 - bits)) & 31];
  return result;
}
function decodeSecret(secret) {
  let bits = 0, value = 0; const bytes = [];
  for (const char of secret) {
    const n = alphabet.indexOf(char); if (n < 0) throw new Error('Invalid TOTP secret');
    value = (value << 5) | n; bits += 5;
    if (bits >= 8) { bits -= 8; bytes.push((value >>> bits) & 255); }
  }
  return Buffer.from(bytes);
}
export function totp(secret, step, digits = 6) {
  const counter = Buffer.alloc(8); counter.writeBigUInt64BE(BigInt(step));
  const hash = createHmac('sha1', decodeSecret(secret)).update(counter).digest();
  const offset = hash[hash.length - 1] & 15;
  return String((hash.readUInt32BE(offset) & 0x7fffffff) % (10 ** digits)).padStart(digits, '0');
}
export function verifyTotp(secret, code, lastStep = -1, now = Date.now()) {
  if (typeof code !== 'string' || !/^\d{6}$/.test(code)) return null;
  const current = Math.floor(now / 30000);
  for (const step of [current, current - 1, current + 1]) {
    if (step >= 0 && step > lastStep && timingSafeEqual(Buffer.from(totp(secret, step)), Buffer.from(code))) return step;
  }
  return null;
}
export function seal(secret, key, userId) {
  const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(userId));
  const bytes = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), bytes]).toString('base64');
}
export function unseal(encoded, key, userId) {
  const bytes = Buffer.from(encoded, 'base64'), decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
  decipher.setAAD(Buffer.from(userId)); decipher.setAuthTag(bytes.subarray(12, 28));
  return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8');
}
