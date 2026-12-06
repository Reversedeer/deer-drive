/**
 * The sealed-credential envelope, shared by the sign-in form (download / admin surface) and the
 * sign-up form (account surface).
 *
 * Credentials never travel as readable JSON. One single-use challenge is fetched, the payload is
 * sealed with a fresh AES-GCM key, and that key is wrapped to the server's RSA key. The server
 * consumes the challenge exactly once and binds it to the requesting host, so a sealed body cannot
 * be replayed against a different surface even if it is captured.
 *
 * `request` is the caller's own JSON fetcher: each surface keeps its own error handling and its
 * own CSRF bookkeeping, and this module stays free of either one's state.
 */

const toBase64Url = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const pemBytes = pem => Uint8Array.from(atob(pem.replace(/-----(?:BEGIN|END) PUBLIC KEY-----|\s/g, '')), char => char.charCodeAt(0));

/**
 * Seal `fields` for a single submission.
 * Resolves to `{ csrfToken, body }`, ready to spread into a POST: `api(url, { method: 'POST', ...sealed })`.
 */
export async function sealedRequest(request, fields) {
  const challenge = await request('/api/auth/credential-challenge');
  const publicKey = await crypto.subtle.importKey('spki', pemBytes(challenge.rsaPublicKey), { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['encrypt']);
  const aesKey = crypto.getRandomValues(new Uint8Array(32));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plaintext = new TextEncoder().encode(JSON.stringify({
    ...fields,
    challengeId: challenge.challengeId, nonce: challenge.nonce, timestamp: challenge.timestamp,
  }));
  const key = await crypto.subtle.importKey('raw', aesKey, 'AES-GCM', false, ['encrypt']);
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, tagLength: 128 }, key, plaintext));
  const encryptedKey = await crypto.subtle.encrypt({ name: 'RSA-OAEP' }, publicKey, aesKey);
  const envelope = {
    csrfToken: challenge.csrfToken,
    body: {
      challengeId: challenge.challengeId,
      encryptedKey: toBase64Url(encryptedKey),
      iv: toBase64Url(iv),
      ciphertext: toBase64Url(sealed.slice(0, -16)),
      tag: toBase64Url(sealed.slice(-16)),
    },
  };
  aesKey.fill(0); plaintext.fill(0);
  return envelope;
}
