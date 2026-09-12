import { constants, createCipheriv, publicEncrypt, randomBytes } from 'node:crypto';

const encoded = value => Buffer.from(value).toString('base64url');

export function loginEnvelope(challenge, username, password) {
  const key = randomBytes(32), iv = randomBytes(12);
  const payload = Buffer.from(JSON.stringify({
    username, password, challengeId: challenge.challengeId,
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

export function multipartFile(content, filename = 'file.bin') {
  const form = new FormData();
  form.append('file', new Blob([content]), filename);
  return form;
}
