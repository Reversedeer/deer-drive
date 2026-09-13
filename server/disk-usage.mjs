// Disk usage for every real mounted filesystem.
//
// The overview used to report only the filesystem holding DATA_DIR. When uploaded files live on
// a separate mount (the production setup puts ossfs at /app/data/files), that mount was invisible
// and the reported figures described the wrong volume.
import { readFile, stat, statfs } from 'node:fs/promises';

// procfs mounts and other kernel-internal filesystems: never useful to an operator, and some
// report meaningless sizes.
const PSEUDO_TYPES = new Set([
  'proc', 'sysfs', 'devpts', 'devtmpfs', 'cgroup', 'cgroup2', 'tmpfs', 'securityfs', 'debugfs',
  'tracefs', 'pstore', 'bpf', 'configfs', 'fusectl', 'mqueue', 'hugetlbfs', 'binfmt_misc',
  'autofs', 'efivarfs', 'ramfs', 'rpc_pipefs', 'nsfs', 'overlay',
]);

// Docker injects these into every container. They are bind mounts of host files or of the
// runtime's own binaries, so they report the HOST root filesystem's capacity — pure noise that
// used to show up as extra "partitions" in the admin overview.
const RUNTIME_NOISE = [
  /^\/etc\/(resolv\.conf|hostname|hosts)$/,
  /^\/dev\/(console|terminals\/.*)$/,
  /^\/(usr\/)?s?bin\/(docker-init|pause)$/,
  /^\/proc\//,
  /^\/sys\//,
];

// A capacity above this is not a real disk (the largest filesystems today are single-digit PiB).
// Object/FUSE mounts commonly report a fabricated total with no usage at all.
const IMPLAUSIBLE_TOTAL_BYTES = 1024 ** 6;   // 1 EiB

// /proc/mounts escapes space, tab, newline and backslash as octal sequences.
const unescapeMount = value => value.replace(/\\([0-7]{3})/g, (_, octal) => String.fromCharCode(parseInt(octal, 8)));

/** Parse /proc/mounts into { source, mountPoint, type } records, skipping pseudo filesystems. */
export function parseMounts(text) {
  const seen = new Set();
  const mounts = [];
  for (const line of String(text || '').split('\n')) {
    const fields = line.trim().split(/\s+/);
    if (fields.length < 3) continue;
    const [source, mountPoint, type] = fields;
    if (PSEUDO_TYPES.has(type)) continue;
    // "none"/"nodev" are placeholder sources used by kernel-internal mounts; anything else is a
    // real backing store — a device path, a network share, or a FUSE helper such as "ossfs".
    if (source === 'none' || source === 'nodev' || source.startsWith('sunrpc')) continue;
    // Docker's own overlay layers are plumbing, not storage an operator should see.
    if (mountPoint.includes('/docker/overlay2/')) continue;
    const point = unescapeMount(mountPoint);
    if (RUNTIME_NOISE.some(pattern => pattern.test(point))) continue;
    if (seen.has(point)) continue;
    seen.add(point);
    mounts.push({ source: unescapeMount(source), mountPoint: point, type });
  }
  return mounts;
}

/**
 * Whether a reported total can be believed. Object/FUSE mounts answer statfs with a fabricated
 * astronomically large total (Aliyun ossfs reports 16,777,216 TiB), and some mounts report 0.
 * Neither may be rendered as a percentage — "0% of 16,777,216 TiB" is worse than "unknown".
 */
export function capacityReliable(total) {
  return Number.isFinite(total) && total > 0 && total <= IMPLAUSIBLE_TOTAL_BYTES;
}

/** Size of the filesystem holding `dir`, or null when it cannot be read. */
export async function usageOf(dir) {
  try {
    const info = await statfs(dir);
    const total = info.blocks * info.bsize;
    // bavail already excludes the root-reserved blocks, which is what a non-root process can use.
    const free = info.bavail * info.bsize;
    return { total, free, used: Math.max(0, total - free), reliable: capacityReliable(total) };
  } catch {
    return null;
  }
}

/**
 * Tag each mount with the role the application uses it for.
 *
 * Only the mount that ACTUALLY stores a directory gets its role. Being an ancestor is not enough:
 * "/" contains every path, and the volume holding DATA_DIR also "contains" <DATA_DIR>/files — but
 * neither of them stores those bytes, and tagging them put a misleading role on an unrelated card
 * (the data volume showed up as 上传文件 even though the OSS mount is what holds the uploads).
 * `inside(a, b)` means "b is a or lives beneath a"; the most specific enclosing mount wins.
 */
export function classifyMounts(mounts, { dataDir, filesDir, localFilesDir, inside }) {
  const owner = target => (target ? mountHolding(mounts, target, inside) : null);
  const data = owner(dataDir), files = owner(filesDir), local = owner(localFilesDir);
  const is = (mount, chosen) => Boolean(chosen) && mount === chosen;
  return mounts.map(mount => ({
    ...mount,
    holdsData: is(mount, data),
    holdsFiles: is(mount, files),
    holdsLocal: is(mount, local),
  }));
}

/**
 * The mount that actually stores `target`: the most specific (longest mount point) one that
 * contains it. Matching only on "is an ancestor" is not enough, because "/" is an ancestor of
 * everything and would otherwise win over the dedicated volume.
 */
export function mountHolding(mounts, target, inside) {
  let best = null;
  for (const mount of mounts) {
    if (!inside(mount.mountPoint, target)) continue;
    if (!best || mount.mountPoint.length > best.mountPoint.length) best = mount;
  }
  return best;
}

/**
 * @returns {Promise<Array<{source: string, mountPoint: string, type: string, total: number, free: number, used: number}>>}
 * Mounts whose size cannot be read (e.g. a FUSE/OSS mount that does not report capacity) are kept
 * with null sizes so the operator can still see that the mount exists.
 */
export async function listMounts(mountsFile = '/proc/mounts') {
  let mounts;
  try {
    mounts = parseMounts(await readFile(mountsFile, 'utf8'));
  } catch {
    return [];   // non-Linux or no /proc: the caller falls back to the data directory
  }
  const results = [];
  for (const mount of mounts) {
    const usage = await usageOf(mount.mountPoint);
    // A mount point that is a regular file is a runtime bind mount (docker-init, a config file
    // injected by the orchestrator), not a filesystem an operator can store data in.
    if (usage && await isRegularFile(mount.mountPoint)) continue;
    results.push({ ...mount, total: usage?.total ?? null, free: usage?.free ?? null, used: usage?.used ?? null, reliable: usage?.reliable ?? false });
  }
  return results;
}

async function isRegularFile(target) {
  try {
    return (await stat(target)).isFile();
  } catch {
    return false;
  }
}
