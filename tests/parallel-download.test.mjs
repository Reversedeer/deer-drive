import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { BandwidthLimiter, CHUNK_SIZE } from '../server/rate-limit.mjs';
import { isParallelDownloadSize, transferParts } from '../public/download/parallel.js';
import { createSlots, transferSingle } from '../public/download/indicator.js';

test('single-request downloads report cumulative bytes and release their slot on truncation', async t => {
  const control = { signal: new AbortController().signal, ready: () => {}, acquire: createSlots(1) };
  const progress = [], bytes = [];
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response('abc', { headers: { 'Content-Length': 6 } }));
  await assert.rejects(transferSingle('/file', 6, control, () => {}, () => {}), /不完整/);
  fetch.mock.mockImplementation(async () => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(Uint8Array.of(1, 2));
      controller.enqueue(Uint8Array.of(3, 4, 5, 6));
      controller.close();
    },
  }), { headers: { 'Content-Length': 6 } }));
  await transferSingle('/file', 6, control, chunk => bytes.push(...chunk), count => progress.push(count));
  assert.deepEqual(bytes, [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(progress, [2, 6]);
});

test('downloads share slots and pausing a queued request frees its place', async () => {
  const acquire = createSlots(2);
  const { signal } = new AbortController();
  const first = await acquire(signal);
  const second = await acquire(signal);
  const paused = new AbortController();
  const cancelled = assert.rejects(acquire(paused.signal), { name: 'AbortError' });
  let acquired = false;
  const next = acquire(signal).then(release => { acquired = true; return release; });
  paused.abort();
  await cancelled;
  assert.equal(acquired, false);
  first();
  const third = await next;
  assert.equal(acquired, true);
  second();
  third();
});

test('parallel downloads start at exactly 20 MiB', () => {
  assert.equal(isParallelDownloadSize(20_971_519), false);
  assert.equal(isParallelDownloadSize(20_971_520), true);
  assert.equal(isParallelDownloadSize(20_971_521), true);
});

test('four connections do not get four times a backlogged account’s share', async () => {
  const limiter = new BandwidthLimiter();
  const { signal } = new AbortController();
  const order = [];
  const queue = account => limiter.consume('download', CHUNK_SIZE, () => CHUNK_SIZE * 50, signal, account)
    .then(() => order.push(account));
  const jobs = ['a', 'a', 'a', 'a', 'b', 'b', 'b', 'b'].map(queue);
  await Promise.all(jobs);
  assert.equal(order.join(''), 'abababab');
  limiter.close();
});

test('a single connection can rejoin during a burst of available credit', async () => {
  const limiter = new BandwidthLimiter();
  const { signal } = new AbortController();
  const next = account => limiter.consume('download', CHUNK_SIZE, () => 12500000, signal, account);
  await next('warmup');
  // Simulate a late timer without depending on platform timer resolution.
  const group = limiter.groups.get('download');
  group.last = performance.now();
  group.tokens = 0;
  const order = [];
  const worker = async id => {
    for (let i = 0; i < 8; i++) {
      await next(id);
      order.push(id);
    }
  };
  const jobs = ['a', 'a', 'a', 'a', 'b'].map(worker);
  group.last -= 100;
  await Promise.all(jobs);
  assert.equal(order.slice(0, 16).join(''), 'ab'.repeat(8));
  limiter.close();
});

function fixture(size) {
  const content = randomBytes(size);
  const tag = '"' + createHash('sha256').update(content).digest('hex') + '"';
  const headers = { ETag: tag, 'Accept-Ranges': 'bytes', 'Content-Length': size, 'X-Download-Concurrency': '4' };
  const head = new Response(null, { headers });
  const { signal } = new AbortController();
  const control = { signal, requestSignal: () => signal, ready: () => {} };
  const parts = [];
  const run = () => transferParts('/download', size, head, control, bytes => parts.push(bytes), () => {});
  return { content, tag, run, parts };
}

test('ordered assembly retries only the interrupted suffix and verifies SHA-256', async t => {
  const size = 20 * 1024 ** 2 + 17;
  const { content, tag, run, parts } = fixture(size);
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (_, { headers }) => {
    assert.equal(headers['If-Range'], tag);
    const [start, end] = headers.Range.slice(6).split('-').map(Number);
    requests.push(start);
    return new Response(content.subarray(start, start === 0 ? 1024 : end + 1), {
      status: 206, headers: {
        ETag: tag, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1,
      },
    });
  });
  await run();
  assert.deepEqual(requests, [0, 4194304, 8388608, 12582912, 1024, 16777216, 20971520]);
  assert.ok(Buffer.concat(parts).equals(content));
});

test('a changed version or wrong range never reaches the output', async t => {
  const { run, parts, tag } = fixture(10);
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response('new file'));
  await assert.rejects(run(), /分片信息/);
  fetch.mock.mockImplementation(async () => new Response('abcdefghij', {
    status: 206, headers: { ETag: tag, 'Content-Range': 'bytes 1-10/11', 'Content-Length': 10 },
  }));
  await assert.rejects(run(), /分片信息/);
  assert.equal(parts.length, 0);
});

test('corrupt content prevents a successful commit', async t => {
  const { run, tag } = fixture(10);
  t.mock.method(globalThis, 'fetch', async () => new Response('abcdefghij', {
    status: 206, headers: { ETag: tag, 'Content-Range': 'bytes 0-9/10', 'Content-Length': 10 },
  }));
  await assert.rejects(run(), /校验失败/);
});
