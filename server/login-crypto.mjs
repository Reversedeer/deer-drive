import path from 'node:path';
import { chmod, open, readFile } from 'node:fs/promises';
import { constants, createDecipheriv, createPublicKey, generateKeyPair, privateDecrypt, randomBytes } from 'node:crypto';
import { promisify } from 'node:util';

const generate = promisify(generateKeyPair);
const from64 = value => Buffer.from(value, 'base64url');

export async function loadLoginKeys(dataDir) {
  const filename = path.resolve(dataDir, 'rsa-private.pem');
  let privateKey;
  try { privateKey = await readFile(filename, 'utf8'); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const pair = await generate('rsa', {
      modulusLength: 2048,
      publicExponent: 0x10001,
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    });
    const file = await open(filename, 'wx', 0o600);
    try { await file.writeFile(pair.privateKey, { encoding: 'utf8' }); await file.sync(); }
    finally { await file.close(); }
    privateKey = pair.privateKey;
  }
  await chmod(filename, 0o600);
  return { privateKey, publicKey: createPublicKey(privateKey).export({ type: 'spki', format: 'pem' }) };
}

export function decryptLoginEnvelope(envelope, privateKey) {
  const key = privateDecrypt({ key: privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, from64(envelope.encryptedKey));
  if (key.length !== 32) throw new Error('Invalid login key');
  let plaintext;
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, from64(envelope.iv));
    decipher.setAuthTag(from64(envelope.tag));
    plaintext = Buffer.concat([decipher.update(from64(envelope.ciphertext)), decipher.final()]);
    if (plaintext.length > 1024) throw new Error('Login payload too large');
    return JSON.parse(plaintext.toString('utf8'));
  } finally {
    key.fill(0); plaintext?.fill(0);
  }
}

export const loginNonce = () => randomBytes(24).toString('base64url');
