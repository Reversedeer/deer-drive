// Shared login/upload helpers for the standalone acceptance scripts.
// Mirrors public/workspace/file-workspace.js: encrypted login envelope, same-origin writes, multipart upload
// with the X-File-Size declaration the server verifies against the real byte count.
import { testAuthPath, loginEnvelope, multipartFile } from './test-crypto.mjs';

export function createSession(base, ip = '127.0.0.1', pageKey = '') {
  const cookies = new Map();
  const session = {
    cookie: '',
    csrf: '',
    header() { return [...cookies].map(([name, value]) => `${name}=${value}`).join('; '); },
    absorb(response) {
      const values = typeof response.headers.getSetCookie === 'function'
        ? response.headers.getSetCookie()
        : [response.headers.get('set-cookie')].filter(Boolean);
      for (const raw of values) {
        const [name, value] = raw.split(';', 1)[0].split('=');
        if (!name) continue;
        if (value) cookies.set(name, value); else cookies.delete(name);
      }
      session.cookie = session.header();
    },
    async fetch(url, { method = 'GET', body, headers = {}, ...rest } = {}) {
      const requestHeaders = { origin: base, 'x-real-ip': ip, ...headers };
      if (session.cookie) requestHeaders.cookie = session.cookie;
      if (method !== 'GET' && method !== 'HEAD' && session.csrf) requestHeaders['x-csrf-token'] = session.csrf;
      let payload = body;
      // Only plain objects are treated as JSON. Streams, FormData and typed arrays keep
      // whatever Content-Type the caller supplied.
      if (body !== undefined && !(body instanceof FormData) && !(body instanceof Uint8Array) && typeof body !== 'string' && typeof body?.pipe !== 'function') {
        requestHeaders['content-type'] = 'application/json';
        payload = JSON.stringify(body);
      }
      const requestPath = await testAuthPath(url, JSON.stringify([base, ip, pageKey]), async endpoint =>
        (await fetch(base + endpoint, { headers: requestHeaders })).json());
      const response = await fetch(base + requestPath, { method, headers: requestHeaders, body: payload, ...rest });
      if (response.status === 415) console.log('DEBUG415', url, 'method=', method, 'ct=', requestHeaders['content-type'], 'isFormData=', payload instanceof FormData, 'payloadType=', typeof payload, 'isU8=', payload instanceof Uint8Array);
      session.absorb(response);
      return response;
    },
    async json(url, options = {}) {
      const response = await session.fetch(url, options);
      const value = await response.json().catch(() => ({}));
      if (value.csrfToken) session.csrf = value.csrfToken;
      return { response, value };
    },
    async setup(token, username, password) {
      const { response, value } = await session.json('/api/setup', { method: 'POST', body: { token, username, password } });
      if (response.status !== 201 && response.status !== 202) throw new Error(`setup failed: ${response.status} ${JSON.stringify(value)}`);
      if (value.csrfToken) session.csrf = value.csrfToken;
      return response.status === 201 ? (await session.json('/api/admin/session')).value.user : undefined;
    },
    async login(username, password) {
      const challenge = await session.json('/api/auth/credential-challenge');
      const envelope = loginEnvelope(challenge.value, username, password);
      const { response, value } = await session.json('/api/login', { method: 'POST', body: envelope, headers: { 'x-csrf-token': challenge.value.csrfToken } });
      if (response.status !== 200) throw new Error(`login failed: ${response.status} ${JSON.stringify(value)}`);
      return value;
    },
    async upload({ name, folder = '', root = false, visibility = 'public', content, filename = name }) {
      const query = new URLSearchParams({ name, folder, ...(root ? { root: '1' } : {}), visibility });
      const response = await session.fetch(`/api/files?${query}`, {
        method: 'POST',
        headers: { 'x-file-size': String(content.length) },
        body: multipartFile(content, filename),
      });
      const value = await response.json().catch(() => ({}));
      if (response.status !== 201) throw new Error(`upload failed: ${response.status} ${JSON.stringify(value)}`);
      return (await session.json(`/api/files/${value.file.id}`)).value.file;
    },
  };
  return session;
}
