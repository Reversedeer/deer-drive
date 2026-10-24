import assert from 'node:assert/strict';
import test from 'node:test';
import { UploadCleanup } from '../server/upload-cleanup.mjs';

test('failed artifact removal is logged, retained and retried without rejecting committed uploads', async () => {
  let fail = true;
  const attempts = [], errors = [];
  const cleanup = new UploadCleanup(async filename => {
    attempts.push(filename);
    if (fail) throw Object.assign(new Error('denied'), { code: 'EACCES' });
  }, (...args) => errors.push(args));
  await cleanup.remove('orphan');
  assert.equal(errors.length, 1);
  assert.deepEqual([...cleanup.pending], ['orphan']);
  fail = false;
  await cleanup.retry();
  await cleanup.retry();
  assert.deepEqual(attempts, ['orphan', 'orphan']);
  assert.equal(cleanup.pending.size, 0);
});

test('already absent artifacts do not remain queued or emit errors', async () => {
  let missing = false;
  const errors = [];
  const cleanup = new UploadCleanup(async () => {
    throw Object.assign(new Error('remove failed'), { code: missing ? 'ENOENT' : 'EPERM' });
  }, (...args) => errors.push(args));
  await cleanup.remove('gone');
  missing = true;
  await cleanup.retry();
  assert.equal(cleanup.pending.size, 0);
  assert.equal(errors.length, 1);
});
