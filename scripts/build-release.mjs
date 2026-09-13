// Build the DeerDrive release package.
//
//   node scripts/build-release.mjs <version> <yyyy-mm-dd>                 # full package
//   node scripts/build-release.mjs <version> <date> --since <baselineDir>  # incremental package
//   node scripts/build-release.mjs <version> <date> [--since <dir>] --hash # write the .sha256.txt
//
// Full package   : every application file, deployment template and doc.
// Incremental    : ONLY the files whose bytes differ from the extracted previous release in
//                  <baselineDir>. Files that are already identical there are deliberately left out
//                  — the operator already has them. Nothing is ever silently dropped: every source
//                  file must be either unchanged versus the baseline or present in the package, and
//                  a file that exists in the baseline but no longer in the source is reported as
//                  undeletable (an overlay cannot remove files).
//
//                  The baseline is the previous release tarball, extracted by the caller (spawning
//                  tar from Node is not permitted in restricted environments):
//                    mkdir -p .release/.baseline/0.4.2
//                    tar -xzf .release/deer-drive-0.4.2-upgrade-<date>.tar.gz \
//                        -C .release/.baseline/0.4.2 --strip-components=1
//
// Archiving is also left to the caller: `cd .release && tar -czf <name>.tar.gz <name>`.
//
// Never packaged: data/, .env, keys, node_modules, .qa/, .release/, tests/.
import { cp, mkdir, rm, readdir, stat, writeFile, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const argv = process.argv.slice(2);
const usage = 'usage: node scripts/build-release.mjs <x.y.z> <yyyy-mm-dd> [--since <baselineDir>] [--hash]';
const [version, date] = argv;
if (!/^\d+\.\d+\.\d+$/.test(version || '') || !/^\d{4}-\d{2}-\d{2}$/.test(date || '')) throw new Error(usage);

let sinceDir = null, hashOnly = false;
for (let index = 2; index < argv.length; index++) {
  const flag = argv[index];
  if (flag === '--hash') { hashOnly = true; continue; }
  if (flag === '--since') {
    sinceDir = path.resolve(argv[++index] || '');
    if (!argv[index]) throw new Error(`--since needs a directory.\n${usage}`);
    continue;
  }
  throw new Error(`unknown option ${flag}\n${usage}`);
}

const name = `deer-drive-${version}-upgrade-${date}`;
const releaseDir = path.join(root, '.release');
const target = path.join(releaseDir, name);

if (hashOnly) {
  const archive = path.join(releaseDir, `${name}.tar.gz`);
  const bytes = await readFile(archive);
  const sha256 = createHash('sha256').update(bytes).digest('hex').toUpperCase();
  await writeFile(path.join(releaseDir, `${name}.sha256.txt`), `${sha256}  ${path.basename(archive)}\n`);
  console.log(`archive : ${archive}`);
  console.log(`bytes   : ${bytes.length}`);
  console.log(`SHA-256 : ${sha256}`);
  process.exit(0);
}

if (sinceDir) {
  // Fail early and clearly rather than producing a wrongly "incremental" (i.e. tiny) package.
  const probe = await stat(path.join(sinceDir, 'server', 'app.mjs')).then(entry => entry.isFile()).catch(() => false);
  if (!probe) throw new Error(`--since ${sinceDir} does not look like an extracted release (no server/app.mjs)`);
}

// Everything that may be shipped, as [package-relative path, absolute source path] pairs.
// Every UPGRADE-*.md is in the list: a full package ships them all, an incremental one ships only
// the ones that changed (typically just the new release's own notes).
const upgradeDocs = (await readdir(root)).filter(entry => /^UPGRADE-.*\.md$/.test(entry)).sort();
const entries = [
  'server', 'public', 'deploy',
  'Dockerfile', 'package.json', 'package-lock.json',
  '.env.example', ...upgradeDocs, 'README.md', 'project.md',
];
const candidates = [];
const add = async (relative) => {
  const absolute = path.join(root, relative);
  const info = await stat(absolute);
  if (!info.isDirectory()) { candidates.push({ relative, from: absolute }); return; }
  for (const item of (await readdir(absolute, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    await add(`${relative}/${item.name}`);
  }
};
for (const entry of entries) await add(entry);
// compose.yaml ships under a non-overwriting name so it cannot clobber a real deployment.
candidates.push({ relative: 'compose.example.yaml', from: path.join(root, 'compose.yaml') });

await mkdir(releaseDir, { recursive: true });
// The freshly staged tree is sometimes still held by the file indexer/AV for a moment on Windows,
// and a failed rm used to leave a STALE package behind that was then archived — silently shipping
// old code. Retry, and if only the (now empty) directory itself refuses to go, reuse it: the
// byte-for-byte check at the end of this script turns any leftover into a hard failure.
try {
  await rm(target, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
} catch (error) {
  console.warn(`warning: could not remove ${path.basename(target)} (${error.code}); reusing the directory`);
}
await mkdir(target, { recursive: true });

const sameFile = async (left, right) => {
  const [a, b] = await Promise.all([readFile(left).catch(() => null), readFile(right).catch(() => null)]);
  return a !== null && b !== null && a.equals(b);
};

const staged = [], unchanged = [];
for (const { relative, from } of candidates) {
  if (sinceDir && await sameFile(path.join(sinceDir, relative), from)) { unchanged.push(relative); continue; }
  const to = path.join(target, relative);
  await mkdir(path.dirname(to), { recursive: true });
  await cp(from, to);
  staged.push(relative);
}

// Safety net: refuse to ship anything that looks like runtime state or a secret.
const forbidden = /(^|\/)(data|node_modules|\.qa|\.release|\.git)(\/|$)|\.pem$|^mfa-key$|^setup-token$|\.sqlite|^\.env$/;
const shipped = [];
const walk = async dir => {
  for (const item of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, item.name);
    const relative = path.relative(target, full).split(path.sep).join('/');
    if (forbidden.test(relative)) throw new Error(`refusing to package forbidden path: ${relative}`);
    if (item.isDirectory()) await walk(full); else shipped.push(relative);
  }
};
await walk(target);

// Guard against a silent stale package: every staged file must be byte-identical to the source it
// came from. (A failed rm above would otherwise leave the previous release in place and ship old
// code, and a broken --since comparison would stage the wrong revision.)
const sourceOf = new Map(candidates.map(({ relative, from }) => [relative, from]));
for (const relative of shipped) {
  const from = sourceOf.get(relative);
  if (!from) throw new Error(`staged file has no source: ${relative}`);
  if (!await sameFile(from, path.join(target, relative))) throw new Error(`staged file differs from the source: ${relative}`);
}

// An overlay cannot delete, so a file the previous release shipped and this source no longer has
// would linger on the operator's server. Report it instead of pretending the package is complete.
if (sinceDir) {
  const missing = [];
  const check = async (dir) => {
    for (const item of await readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, item.name);
      if (item.isDirectory()) { await check(full); continue; }
      const relative = path.relative(sinceDir, full).split(path.sep).join('/');
      if (!sourceOf.has(relative)) missing.push(relative);
    }
  };
  await check(sinceDir);
  if (missing.length) {
    console.warn(`warning: the baseline contains ${missing.length} file(s) this source no longer has,`);
    console.warn('         and an increment cannot delete them — remove them by hand after overlaying:');
    for (const relative of missing) console.warn(`           ${relative}`);
  }
}

console.log(`package : ${target}`);
console.log(`mode    : ${sinceDir ? `incremental since ${sinceDir}` : 'full'}`);
if (sinceDir) console.log(`unchanged: ${unchanged.length} file(s) already identical in the baseline — not shipped`);
console.log(`files   : ${shipped.length}`);
for (const relative of shipped) console.log(`  + ${relative}`);
console.log('verified: every staged file matches the working tree');
console.log('next    :');
console.log(`  cd .release && tar -czf ${name}.tar.gz ${name}`);
console.log(`  node scripts/build-release.mjs ${version} ${date} --hash`);
