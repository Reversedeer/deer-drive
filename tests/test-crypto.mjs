import { constants, createCipheriv, publicEncrypt, randomBytes } from 'node:crypto';

const encoded = value => Buffer.from(value).toString('base64url');

/**
 * Seal arbitrary fields into the challenge's envelope. Sign-in and sign-up share one shape, so
 * both go through here rather than each maintaining its own copy of the crypto.
 */
export function sealEnvelope(challenge, fields) {
  const key = randomBytes(32), iv = randomBytes(12);
  const payload = Buffer.from(JSON.stringify({
    ...fields, challengeId: challenge.challengeId,
    nonce: challenge.nonce, timestamp: challenge.timestamp,
  }));
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(payload), cipher.final()]);
  const tag = cipher.getAuthTag();
  const encryptedKey = publicEncrypt({
    key: challenge.rsaPublicKey,
    padding: constants.RSA_PKCS1_OAEP_PADDING,
    oaepHash: 'sha256',
  }, key);
  key.fill(0); payload.fill(0);
  return {
    challengeId: challenge.challengeId,
    encryptedKey: encoded(encryptedKey), iv: encoded(iv),
    ciphertext: encoded(ciphertext), tag: encoded(tag),
  };
}

export const loginEnvelope = (challenge, username, password) => sealEnvelope(challenge, { username, password });

export function multipartFile(content, filename = 'file.bin') {
  const form = new FormData();
  form.append('file', new Blob([content]), filename);
  return form;
}

// Test clients keep one page identifier even when a challenge is deliberately handed to another client.
const testPages = new Map();

export async function testAuthPath(path, key, probe) {
  const [pathname] = path.split('?');
  if (!/^\/api\/(?:login|admin\/login|setup|register(?:\/available)?|auth\/(?:credential-challenge|mfa|password-recovery(?:\/cancel)?)|passkeys\/login\/(?:options|verify))$/.test(pathname)) return path;
  if (/[?&]auth_page=/.test(path)) return path;
  let id = testPages.get(key);
  if (id && !(await probe('/api/auth/session?auth_page=' + id)).auth_page) id = undefined;
  if (!id) {
    id = (await probe('/api/auth/session')).auth_page;
    if (!id) return path;
    testPages.set(key, id);
  }
  return path + (path.includes('?') ? '&' : '?') + 'auth_page=' + id;
}
