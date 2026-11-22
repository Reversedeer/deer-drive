import { hashUploadContents } from '../uploads/upload-hash.js';

self.onmessage = async ({ data: { file, nonce } }) => {
  try {
    const result = await hashUploadContents(file, nonce, {
      onProgress: progress => self.postMessage({ progress }),
    });
    self.postMessage({ result });
  } catch (error) { self.postMessage({ error: error.message }); }
};
