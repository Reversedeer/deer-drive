// Release-only packaging: a positive allowlist, independent of local recovery/upgrade docs.
// Usage: node scripts/package-release.mjs v1.2.3
import { readFile, writeFile, mkdir, readdir, copyFile, appendFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const tag = process.argv[2] || '';
const match = /^v?((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?)$/.exec(tag);
if (!match) throw new Error('Use a version tag such as v1.2.3 or v1.2.3-beta.1');
const version = match[1];
const name = `deer-drive-v${version}-full`;
const target = path.join(root, '.release', name);
await mkdir(path.dirname(target), { recursive: true });
// Refuse to reuse a stale staging directory. GitHub Actions uses a fresh checkout per job.
await mkdir(target);

const excludedDirectory = /^(?:tests?|__tests__|fixtures?|data(?:-.*)?|logs?|node_modules|coverage|dist|build)$/i;
const excludedFile = /(?:^|[._-])(?:tests?|spec|changelog|changes|handover|upgrade|restore)(?:[._-]|$)/i;
async function stageDirectory(relative, extensions) {
  for (const entry of await readdir(path.join(root, relative), { withFileTypes: true })) {
    if (entry.name.startsWith('.') || excludedDirectory.test(entry.name) || excludedFile.test(entry.name)) continue;
    const next = path.join(relative, entry.name);
    if (entry.isSymbolicLink()) throw new Error(`Release cannot contain a symlink: ${next}`);
    if (entry.isDirectory()) await stageDirectory(next, extensions);
    else if (entry.isFile() && extensions.has(path.extname(entry.name).toLowerCase())) {
      await mkdir(path.dirname(path.join(target, next)), { recursive: true });
      await copyFile(path.join(root, next), path.join(target, next));
    }
  }
}

await stageDirectory('server', new Set(['.mjs', '.js']));
await stageDirectory('public', new Set(['.html', '.js', '.css', '.svg', '.ico', '.woff2', '.woff', '.png', '.jpg', '.jpeg', '.webp', '.txt']));
await mkdir(path.join(target, 'deploy'));
for (const file of ['openresty-http.conf.example', 'openresty.conf.example']) {
  await copyFile(path.join(root, 'deploy', file), path.join(target, 'deploy', file));
}
for (const file of ['Dockerfile', '.env.example']) await copyFile(path.join(root, file), path.join(target, file));
// Never overwrite a server's existing Compose file while extracting an upgrade.
await copyFile(path.join(root, 'compose.yaml'), path.join(target, 'compose.example.yaml'));

// Tag is the release version; synchronize only the packaged manifests, not the repository.
for (const file of ['package.json', 'package-lock.json']) {
  const manifest = JSON.parse(await readFile(path.join(root, file), 'utf8'));
  manifest.version = version;
  if (manifest.packages?.['']) manifest.packages[''].version = version;
  await writeFile(path.join(target, file), `${JSON.stringify(manifest, null, 2)}\n`);
}
if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, `name=${name}\n`);
console.log(`Full deployment package staged: ${name}`);
