import '../vendor/sha256.js';
import { handleSessionExpiry } from '../shared/presentation.js';

export async function downloadRequest(url, options) {
  const response = await fetch(url, options);
  if (handleSessionExpiry(response)) throw new DOMException('请重新登录', 'AbortError');
  return response;
}

const MiB = 1024 ** 2;
export const memoryLimit = 64 * MiB;

export function isParallelDownloadSize(size) {
  return size >= 20 * MiB;
}

function lanes(response) {
  const value = Number(response.headers.get('X-Download-Concurrency'));
  return Number.isInteger(value) && value > 0 ? Math.min(4, value) : 1;
}

async function readPart(url, start, end, size, tag, control, progress) {
  const { signal } = control;
  const bytes = new Uint8Array(end - start + 1);
  let received = 0, retries = 0, concurrency = 1;
  while (received < bytes.length) {
    await control.ready();
    signal.throwIfAborted();
    const request = control.requestSignal();
    const from = start + received;
    let release;
    let response;
    try {
      release = await control.acquire?.(request);
      request.throwIfAborted();
      response = await downloadRequest(url, {
        headers: { Range: `bytes=${from}-${end}`, 'If-Range': tag },
        cache: 'no-store', signal: request,
      });
      if (response.status !== 206 || response.headers.get('ETag') !== tag ||
          response.headers.get('Content-Range') !== `bytes ${from}-${end}/${size}` ||
          Number(response.headers.get('Content-Length')) !== end - from + 1) {
        await response.body?.cancel();
        throw new Error('分片信息不匹配，请刷新文件列表');
      }
      concurrency = lanes(response);
      const reader = response.body.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes.set(value, received);
        received += value.length;
        progress(received);
      }
      if (received !== bytes.length) throw new TypeError('分片不完整');
    } catch (error) {
      signal.throwIfAborted();
      if (request.aborted) continue; // Pause keeps the received prefix in memory.
      const transient = error instanceof TypeError || response?.status === 429 || response?.status >= 500;
      if (!transient || ++retries > 2) throw error;
    } finally {
      release?.();
    }
    if (received < bytes.length) await new Promise(resolve => setTimeout(resolve, 350 * retries));
  }
  return { bytes, concurrency };
}

// Commit in file order so hashing and disk writes never require a second full copy.
export async function transferParts(url, size, head, control, write, report) {
  const tag = head.headers.get('ETag');
  if (!head.ok || !/^"[a-f0-9]{64}"$/.test(tag) || Number(head.headers.get('Content-Length')) !== size ||
      head.headers.get('Accept-Ranges') !== 'bytes') throw new Error('文件已变更或不支持分片');
  const hash = await globalThis.hashwasm.createSHA256();
  const partSize = size <= memoryLimit ? 4 * MiB : 8 * MiB;
  let limit = lanes(head);
  for (let offset = 0; offset < size;) {
    const count = Math.min(limit, Math.ceil((size - offset) / partSize));
    const progress = Array(count).fill(0);
    const parts = await Promise.all(progress.map((_, i) => {
      const start = offset + i * partSize;
      return readPart(url, start, Math.min(start + partSize, size) - 1, size, tag, control, received => {
        progress[i] = received;
        report(offset + progress.reduce((a, b) => a + b), count);
      });
    }));
    limit = Math.min(...parts.map(part => part.concurrency));
    for (const { bytes } of parts) {
      await control.ready();
      control.signal.throwIfAborted();
      hash.update(bytes);
      await write(bytes);
      offset += bytes.length;
    }
  }
  if (hash.digest() !== tag.slice(1, -1)) throw new Error('文件校验失败，请重新下载');
}
