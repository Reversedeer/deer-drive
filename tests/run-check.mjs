import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createWriteStream } from 'node:fs';
import { join } from 'node:path';
import { finished } from 'node:stream/promises';
import { getTestRunDirectory, testRunEnvironment } from './test-output.mjs';

const directory = await getTestRunDirectory();
console.log(`Test output: ${directory}`);

const log = createWriteStream(join(directory, 'run.log'));
const logFinished = finished(log);
const child = spawn(process.execPath, process.argv.slice(2), {
  env: await testRunEnvironment(),
  stdio: ['inherit', 'pipe', 'pipe'],
});
child.stdout.pipe(process.stdout, { end: false });
child.stderr.pipe(process.stderr, { end: false });
child.stdout.pipe(log, { end: false });
child.stderr.pipe(log, { end: false });

try {
  const [code] = await once(child, 'close');
  process.exitCode = code ?? 1;
} finally {
  log.end();
  await logFinished;
}
