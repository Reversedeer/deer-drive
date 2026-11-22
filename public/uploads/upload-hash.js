import '../vendor/sha256.js';

export async function hashUploadContents(file, nonce, { onProgress = () => {}, isCancelled = () => false } = {}) {
  const [hash, proof] = await Promise.all([globalThis.hashwasm.createSHA256(), globalThis.hashwasm.createSHA256()]);
  proof.update(nonce);
  const chunkSize = 4 * 1024 * 1024;
  for (let offset = 0; offset < file.size; offset += chunkSize) {
    if (isCancelled()) throw new Error('已取消');
    const bytes = new Uint8Array(await file.slice(offset, offset + chunkSize).arrayBuffer());
    if (isCancelled()) throw new Error('已取消');
    hash.update(bytes); proof.update(bytes);
    onProgress(Math.min(file.size, offset + bytes.length) / file.size * 100);
  }
  if (isCancelled()) throw new Error('已取消');
  return { sha256: hash.digest(), proof: proof.digest() };
}

async function hashInWorker(file, nonce, options) {
  if (typeof Worker === 'undefined') return hashUploadContents(file, nonce, options);
  const worker = new Worker(new URL('../uploads/upload-hash-worker.js', import.meta.url), { type: 'module' });
  let timer;
  try {
    return await new Promise((resolve, reject) => {
      const checkCancelled = () => {
        if (!options.isCancelled()) return false;
        reject(new Error('已取消')); return true;
      };
      timer = setInterval(checkCancelled, 100);
      worker.onmessage = ({ data }) => {
        if (checkCancelled()) return;
        if (data.error) reject(new Error(data.error));
        else if (data.result) resolve(data.result);
        else options.onProgress(data.progress);
      };
      worker.onerror = () => reject(new Error('文件校验不可用'));
      worker.postMessage({ file, nonce });
    });
  } finally {
    clearInterval(timer);
    worker.terminate();
  }
}

export async function prepareUpload(file, metadata, { request, onProgress = () => {}, isCancelled = () => false }) {
  const checkCancelled = () => { if (isCancelled()) throw new Error('已取消'); };
  const preflight = async (url, options) => {
    try { return await request(url, options); }
    catch (error) {
      checkCancelled();
      // An optional optimization must not block normal uploading. Authorization,
      // validation and quota failures still propagate unchanged.
      if (!error.status || error.code === 'UPLOAD_CHALLENGE_EXPIRED' || [404, 408, 429].includes(error.status) || error.status >= 500) {
        return { uploadRequired: true };
      }
      throw error;
    }
  };
  checkCancelled();
  const challenge = await preflight('/api/files/upload-check', { method: 'POST', body: { size: file.size } });
  checkCancelled();
  if (challenge.uploadRequired) return challenge;
  let hashes;
  try { hashes = await hashInWorker(file, challenge.nonce, { onProgress, isCancelled }); }
  catch (error) { checkCancelled(); return { uploadRequired: true }; }
  checkCancelled();
  return preflight('/api/files/upload-reuse', { method: 'POST', body: {
    ...metadata, size: file.size, ...hashes, challenge: challenge.challenge,
  } });
}
