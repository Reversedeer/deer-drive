import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import test from 'node:test';
import { Worker as ThreadWorker } from 'node:worker_threads';
import { prepareUpload } from '../public/uploads/upload-hash.js';

test('shipped WASM SHA-256 matches Node at padding and chunk boundaries', async () => {
  for (const size of [0, 1, 55, 56, 63, 64, 65, 119, 120, 127, 128, 1024 * 1024 + 17]) {
    const bytes = randomBytes(size), hash = await globalThis.hashwasm.createSHA256();
    for (let offset = 0; offset < size; offset += 333) hash.update(bytes.subarray(offset, offset + 333));
    assert.equal(hash.digest(), createHash('sha256').update(bytes).digest('hex'), `size=${size}`);
  }
});

test('browser preflight reads bounded chunks once and sends only hash, proof and metadata', async () => {
  const bytes = randomBytes(8 * 1024 * 1024 + 19), slices = [], calls = [];
  const file = {
    size: bytes.length,
    slice(start, end) { slices.push([start, end]); return new Blob([bytes.subarray(start, end)]); },
  };
  const result = await prepareUpload(file, { name: 'large.bin', folder: 'demo', visibility: 'private' }, {
    request: async (url, { body }) => {
      calls.push(url);
      if (url.endsWith('upload-check')) return { nonce: 'test-nonce', challenge: 'test-challenge' };
      assert.equal(body.sha256, createHash('sha256').update(bytes).digest('hex'));
      assert.equal(body.proof, createHash('sha256').update('test-nonce').update(bytes).digest('hex'));
      assert.equal(body.name, 'large.bin');
      assert.ok(JSON.stringify(body).length < 1024, 'request must not contain file bytes');
      return { file: { id: 'reused' } };
    },
  });
  assert.deepEqual(result, { file: { id: 'reused' } });
  assert.deepEqual(calls, ['/api/files/upload-check', '/api/files/upload-reuse']);
  assert.equal(slices.length, 3);
  assert.ok(slices.every(([start, end]) => end - start <= 4 * 1024 * 1024));
});

test('cancelling local hashing prevents the index creation request', async () => {
  let cancelled = false, calls = 0;
  await assert.rejects(prepareUpload(new Blob(['cancel']), { name: 'cancel.txt' }, {
    request: async () => { calls++; return { nonce: 'nonce', challenge: 'challenge' }; },
    onProgress: () => { cancelled = true; }, isCancelled: () => cancelled,
  }), /已取消/);
  assert.equal(calls, 1);
});

test('expired or unavailable preflight falls back, but authorization and quota failures propagate', async () => {
  for (const stage of ['challenge', 'reuse']) {
    for (const error of [Object.assign(new Error('expired'), { status: 400, code: 'UPLOAD_CHALLENGE_EXPIRED' }),
      Object.assign(new Error('busy'), { status: 429 }), Object.assign(new Error('unavailable'), { status: 503 }), new Error('network')]) {
      const result = await prepareUpload(new Blob(['data']), { name: 'data.txt' }, {
        request: async url => {
          if (stage === 'reuse' && url.endsWith('upload-check')) return { nonce: 'nonce', challenge: 'challenge' };
          throw error;
        },
      });
      assert.deepEqual(result, { uploadRequired: true });
    }
    for (const status of [400, 401, 403, 413]) {
      await assert.rejects(prepareUpload(new Blob(['data']), { name: 'data.txt' }, {
        request: async url => {
          if (stage === 'reuse' && url.endsWith('upload-check')) return { nonce: 'nonce', challenge: 'challenge' };
          throw Object.assign(new Error('must stop'), { status });
        },
      }), error => error.status === status);
    }
  }
});

test('no same-size candidate skips local reading and hashing entirely', async () => {
  let requests = 0;
  const result = await prepareUpload({ size: 500 * 1024 * 1024, slice() { assert.fail('new file must not be scanned'); } },
    { name: 'new.zip' }, { request: async (url, options) => {
      requests++;
      assert.equal(url, '/api/files/upload-check');
      assert.equal(options.body.size, 500 * 1024 * 1024);
      return { uploadRequired: true };
    } });
  assert.deepEqual(result, { uploadRequired: true });
  assert.equal(requests, 1);
});

test('the actual hash worker returns correct hashes and terminates on success or cancellation', async () => {
  const originalWorker = globalThis.Worker;
  let terminated = 0;
  globalThis.Worker = class {
    constructor(url) {
      this.thread = new ThreadWorker(new URL('./upload-hash-worker-fixture.mjs', import.meta.url), { workerData: url.href });
      this.thread.on('message', data => this.onmessage?.({ data }));
      this.thread.on('error', error => this.onerror?.(error));
    }
    postMessage(data) { this.thread.postMessage(data); }
    terminate() { terminated++; this.thread.terminate(); }
  };
  try {
    const bytes = randomBytes(5 * 1024 * 1024 + 1);
    const request = async (url, options) => {
      if (url.endsWith('upload-check')) return { nonce: 'worker-nonce', challenge: 'worker-challenge' };
      assert.equal(options.body.sha256, createHash('sha256').update(bytes).digest('hex'));
      assert.equal(options.body.proof, createHash('sha256').update('worker-nonce').update(bytes).digest('hex'));
      return { file: { name: 'worker.bin' } };
    };
    assert.ok((await prepareUpload(new Blob([bytes]), { name: 'worker.bin' }, { request })).file);
    assert.equal(terminated, 1);
    let cancelled = false;
    await assert.rejects(prepareUpload(new Blob([bytes]), { name: 'cancel.bin' }, {
      request, onProgress: () => { cancelled = true; }, isCancelled: () => cancelled,
    }), /已取消/);
    assert.equal(terminated, 2);
  } finally { globalThis.Worker = originalWorker; }
});
