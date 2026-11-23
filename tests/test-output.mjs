import { readFile, mkdir, mkdtemp, realpath } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const outputRoot = resolve(fileURLToPath(new URL('../.qa/', import.meta.url)));
const runVariable = 'DEER_TEST_RUN_DIRECTORY';
let run;

export function getTestRunDirectory() {
  return run ??= createRun();
}

async function createRun() {
  const inherited = process.env[runVariable];
  if (inherited) {
    const directory = resolve(inherited);
    if (dirname(dirname(directory)) !== outputRoot || !/^\d{4}-\d{2}-\d{2}-v\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.+-]+)?$/.test(basename(dirname(directory))) ||
        !/^run-[A-Za-z0-9]{6}$/.test(basename(directory)) || await realpath(directory) !== directory) {
      throw new Error('Test run directory must be a run inside the project .qa directory');
    }
    return directory;
  }

  const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  if (!/^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.+-]+)?$/.test(version)) throw new Error('Invalid project version');
  const parts = new Intl.DateTimeFormat('en', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts();
  const date = ['year', 'month', 'day'].map(type => parts.find(part => part.type === type).value).join('-');
  const directory = join(outputRoot, `${date}-v${version}`);
  await mkdir(directory, { recursive: true });
  if (await realpath(directory) !== directory) throw new Error('Test output directory must not be a symbolic link');
  return mkdtemp(join(directory, 'run-'));
}

export async function createTestDirectory(prefix) {
  return mkdtemp(join(await getTestRunDirectory(), prefix));
}

export async function testRunEnvironment() {
  return { ...process.env, [runVariable]: await getTestRunDirectory() };
}
