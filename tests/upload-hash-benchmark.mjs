// Pure dual-hash CPU benchmark; excludes disk, HTTP and server-side proof reads.
// Run: node tests/upload-hash-benchmark.mjs [MiB]
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import '../public/vendor/sha256.js';

const sizeMiB = Number(process.argv[2] || 500);
assert.ok(Number.isSafeInteger(sizeMiB) && sizeMiB > 0 && sizeMiB <= 10240);
const total = sizeMiB * 1024 * 1024, nonce = 'benchmark-nonce';
const chunk = new Uint8Array(4 * 1024 * 1024).fill(37);
const expected = createHash('sha256'), expectedProof = createHash('sha256').update(nonce);
for (let offset = 0; offset < total; offset += chunk.length) {
  const bytes = chunk.subarray(0, Math.min(chunk.length, total - offset));
  expected.update(bytes); expectedProof.update(bytes);
}
const [hash, proof] = await Promise.all([globalThis.hashwasm.createSHA256(), globalThis.hashwasm.createSHA256()]);
proof.update(nonce);
const start = performance.now();
for (let offset = 0; offset < total; offset += chunk.length) {
  const bytes = chunk.subarray(0, Math.min(chunk.length, total - offset));
  hash.update(bytes); proof.update(bytes);
}
const seconds = (performance.now() - start) / 1000;
assert.equal(hash.digest(), expected.digest('hex'));
assert.equal(proof.digest(), expectedProof.digest('hex'));
console.log(JSON.stringify({ result: 'PASS', sizeMiB, seconds, fileMiBPerSecond: sizeMiB / seconds, mode: 'WASM dual SHA-256, CPU only' }));
