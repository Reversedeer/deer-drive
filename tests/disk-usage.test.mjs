// Verify mount parsing: real filesystems kept, kernel/pseudo and docker plumbing skipped.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMounts, classifyMounts, mountHolding, usageOf, capacityReliable } from '../server/disk-usage.mjs';

// A trimmed /proc/mounts resembling the production host (root disk + ossfs at DATA_DIR/files),
// including the bind mounts Docker injects into every container.
const SAMPLE = [
  'sysfs /sys sysfs rw,nosuid,nodev,noexec,relatime 0 0',
  'proc /proc proc rw,nosuid,nodev,noexec,relatime 0 0',
  'tmpfs /dev/shm tmpfs rw,nosuid,nodev 0 0',
  'devpts /dev/pts devpts rw,nosuid,noexec 0 0',
  'cgroup2 /sys/fs/cgroup cgroup2 rw,nosuid,nodev,noexec 0 0',
  'mqueue /dev/mqueue mqueue rw,nosuid,nodev,noexec 0 0',
  '/dev/vda1 / ext4 rw,relatime 0 0',
  '/dev/vdb1 /var/lib/docker ext4 rw,relatime 0 0',
  'overlay /var/lib/docker/overlay2/abc/merged overlay rw,relatime 0 0',
  'ossfs /mnt/oss/files fuse.ossfs rw,nosuid,nodev,relatime,user_id=0 0 0',
  'ossfs /app/data/files fuse.ossfs rw,nosuid,nodev,relatime 0 0',
  '//server/share /mnt/win cifs rw,relatime 0 0',
  '/dev/vda3 /etc/resolv.conf ext4 rw,relatime 0 0',
  '/dev/vda3 /etc/hostname ext4 rw,relatime 0 0',
  '/dev/vda3 /etc/hosts ext4 rw,relatime 0 0',
  '/dev/vda3 /dev/console ext4 rw,relatime 0 0',
  '/dev/vda3 /usr/sbin/docker-init ext4 rw,relatime 0 0',
  '/dev/vda3 /proc/acpi ext4 rw,relatime 0 0',
  '/dev/vda3 /sys/firmware ext4 rw,relatime 0 0',
].join('\n');

test('real filesystems are kept and kernel plumbing is dropped', () => {
  const mounts = parseMounts(SAMPLE);
  const points = mounts.map(m => m.mountPoint);
  assert.deepEqual(points, ['/', '/var/lib/docker', '/mnt/oss/files', '/app/data/files', '/mnt/win']);
  for (const skipped of ['/sys', '/proc', '/dev/shm', '/dev/pts', '/sys/fs/cgroup', '/dev/mqueue']) {
    assert.equal(points.includes(skipped), false, `${skipped} must be skipped`);
  }
});

test('bind mounts injected by the container runtime are not presented as partitions', () => {
  const points = parseMounts(SAMPLE).map(m => m.mountPoint);
  // These all report the HOST root filesystem's capacity, so listing them is pure noise.
  const noise = ['/etc/resolv.conf', '/etc/hostname', '/etc/hosts', '/dev/console',
    '/usr/sbin/docker-init', '/proc/acpi', '/sys/firmware'];
  for (const entry of noise) {
    assert.equal(points.includes(entry), false, `${entry} must not be listed as a partition`);
  }
  assert.equal(points.includes('/app/data/files'), true, 'the real OSS mount is unaffected');
});

test('the ossfs mount that stores uploads is reported with its type and source', () => {
  const oss = parseMounts(SAMPLE).find(m => m.mountPoint === '/app/data/files');
  assert.ok(oss, 'ossfs mount must be present');
  assert.equal(oss.type, 'fuse.ossfs');
  assert.equal(oss.source, 'ossfs');
});

test('docker overlay paths are not listed as user-visible mounts', () => {
  const points = parseMounts(SAMPLE).map(m => m.mountPoint);
  assert.equal(points.some(p => p.includes('/docker/overlay2/')), false);
});

test('octal escapes in mount paths are decoded', () => {
  const mounts = parseMounts('/dev/sdb1 /mnt/my\\040disk ext4 rw 0 0');
  assert.equal(mounts[0].mountPoint, '/mnt/my disk');
});

test('duplicate mount points are reported once', () => {
  const mounts = parseMounts('/dev/vda1 / ext4 rw 0 0\n/dev/vda1 / ext4 rw 0 0');
  assert.equal(mounts.length, 1);
});

test('malformed and empty input yields no mounts', () => {
  assert.deepEqual(parseMounts(''), []);
  assert.deepEqual(parseMounts(null), []);
  assert.deepEqual(parseMounts('garbage\n\nshort line'), []);
  // Placeholder sources mark kernel-internal mounts that carry no usable capacity.
  assert.deepEqual(parseMounts('none /run/user/0 tmpfs rw 0 0'), []);
  assert.deepEqual(parseMounts('nodev /mnt/x fuse.whatever rw 0 0'), []);
});

// Path containment exactly as app.mjs performs it: inside(ancestor, descendant).
const inside = (parent, child) => child === parent || child.startsWith(parent.endsWith('/') ? parent : `${parent}/`);

test('mounts are tagged with the role the application uses them for', () => {
  const mounts = [
    { source: '/dev/vda1', mountPoint: '/', type: 'ext4' },
    { source: 'ossfs', mountPoint: '/app/data/files', type: 'fuse.ossfs' },
    { source: '/dev/vdb1', mountPoint: '/var/lib/docker', type: 'ext4' },
  ];
  const tagged = classifyMounts(mounts, { dataDir: '/app/data', filesDir: '/app/data/files', inside });
  const root = tagged.find(m => m.mountPoint === '/');
  const oss = tagged.find(m => m.mountPoint === '/app/data/files');
  // This is the production shape: ossfs mounted exactly at the upload directory.
  assert.equal(oss.holdsFiles, true, 'the ossfs mount stores uploaded files');
  assert.equal(oss.holdsData, false, 'ossfs is a child of DATA_DIR, so it does not hold it');
  // Being an ancestor is NOT enough: "/" contains everything, but it does not store the bytes, and
  // tagging it would put 上传文件 on an unrelated card. Only the most specific mount gets the role.
  assert.equal(root.holdsFiles, false, 'the root filesystem does not store the uploads');
  assert.equal(root.holdsData, true, 'with no dedicated volume, / really does hold DATA_DIR');
  assert.equal(tagged.length, 3, 'every mount is reported, not just the matching one');
});

test('a mount that holds DATA_DIR also accounts for the files directory inside it', () => {
  // Docker volume shape: /app/data is its own mount, files live inside it.
  const mounts = [{ source: '/dev/vda1', mountPoint: '/app/data', type: 'ext4' }];
  const tagged = classifyMounts(mounts, { dataDir: '/app/data', filesDir: '/app/data/files', inside });
  assert.equal(tagged[0].holdsData, true);
  assert.equal(tagged[0].holdsFiles, true, 'a directory inside the volume is on the same filesystem');
});

test('the optional local store is tagged on its own mount', () => {
  // Inside the container the bind mount appears at the container path, which is what the process
  // reports; production binds /srv/deer-drive/local-files to /app/local-files.
  const mounts = [
    { source: '/dev/vda1', mountPoint: '/', type: 'ext4' },
    { source: '/dev/vdb1', mountPoint: '/app/local-files', type: 'ext4' },
  ];
  const tagged = classifyMounts(mounts, { dataDir: '/app/data', filesDir: '/app/data/files', localFilesDir: '/app/local-files', inside });
  const local = tagged.find(m => m.mountPoint === '/app/local-files');
  const root = tagged.find(m => m.mountPoint === '/');
  assert.equal(local.holdsLocal, true);
  assert.equal(local.holdsFiles, false, 'the local store is not the upload store');
  assert.equal(root.holdsLocal, false, 'the root filesystem only contains the path, it does not store it');
});

test('the local store inside the data volume tags that volume, not the root filesystem', () => {
  // Production shape: LOCAL_FILES_DIR=/app/data/local-files, i.e. inside the deer-data volume.
  const mounts = [
    { source: '/dev/vda1', mountPoint: '/', type: 'ext4' },
    { source: '/dev/vda1', mountPoint: '/app/data', type: 'ext4' },
    { source: 'ossfs', mountPoint: '/app/data/files', type: 'fuse.ossfs' },
  ];
  const tagged = classifyMounts(mounts, { dataDir: '/app/data', filesDir: '/app/data/files', localFilesDir: '/app/data/local-files', inside });
  const root = tagged.find(m => m.mountPoint === '/');
  const volume = tagged.find(m => m.mountPoint === '/app/data');
  const oss = tagged.find(m => m.mountPoint === '/app/data/files');
  assert.equal(volume.holdsData, true);
  assert.equal(volume.holdsLocal, true, 'the local store lives in the data volume, so it is worth showing');
  assert.equal(volume.holdsFiles, false, 'the upload bytes are on the ossfs mount, not in the volume');
  assert.equal(oss.holdsFiles, true);
  assert.equal(oss.holdsLocal, false);
  assert.equal(root.holdsData, false, 'the dedicated volume wins over the root filesystem');
  assert.equal(root.holdsLocal, false);
});

test('without a local store no mount is tagged as one', () => {
  const mounts = [{ source: '/dev/vda1', mountPoint: '/', type: 'ext4' }];
  for (const localFilesDir of [undefined, '']) {
    const tagged = classifyMounts(mounts, { dataDir: '/app/data', filesDir: '/app/data/files', localFilesDir, inside });
    assert.equal(tagged[0].holdsLocal, false, `holdsLocal must stay false for ${JSON.stringify(localFilesDir)}`);
  }
});

test('the upload volume is resolved to the most specific mount, not the root filesystem', () => {
  const mounts = [
    { source: '/dev/vda1', mountPoint: '/', type: 'ext4' },
    { source: '/dev/vdb1', mountPoint: '/app/data', type: 'ext4' },
    { source: 'ossfs', mountPoint: '/app/data/files', type: 'fuse.ossfs' },
  ];
  // "/" contains everything, so a naive "first match" would report the 40 GB server disk.
  const primary = mountHolding(mounts, '/app/data/files', inside);
  assert.equal(primary.mountPoint, '/app/data/files', 'the ossfs mount is the upload volume');
  const dataVolume = mountHolding(mounts, '/app/data/tmp', inside);
  assert.equal(dataVolume.mountPoint, '/app/data', 'tmp resolves to the data volume');
});

test('mountHolding returns null when nothing contains the target', () => {
  assert.equal(mountHolding([{ mountPoint: '/other' }], '/app/data', inside), null);
  assert.equal(mountHolding([], '/app/data', inside), null);
});

test('a real filesystem reports a reliable capacity', async () => {
  // The repository's own directory always exists and is a real filesystem.
  const usage = await usageOf(new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
  assert.ok(usage, 'usageOf must succeed for an existing directory');
  assert.equal(usage.reliable, true, 'an ordinary filesystem is reliable');
  assert.ok(usage.total > 0 && usage.free >= 0 && usage.used >= 0);
});

test('an unreadable path yields null instead of throwing', async () => {
  assert.equal(await usageOf('/definitely/not/here/at/all'), null);
});

test('fabricated capacities are rejected so no bogus percentage is shown', () => {
  // Exactly what Aliyun ossfs reported in production: 16,777,216 TiB with zero usage.
  const ossReported = 16777216 * 1024 ** 4;
  assert.equal(capacityReliable(ossReported), false, 'ossfs fake capacity must be rejected');
  assert.equal(capacityReliable(0), false, 'a zero total is not usable');
  assert.equal(capacityReliable(Number.NaN), false);
  assert.equal(capacityReliable(Number.POSITIVE_INFINITY), false);
  assert.equal(capacityReliable(-1), false);
  // Real disks stay reliable, right up to plausible large volumes.
  assert.equal(capacityReliable(39 * 1024 ** 3), true, 'a 39 GiB root disk');
  assert.equal(capacityReliable(16 * 1024 ** 4), true, 'a 16 TiB disk');
  assert.equal(capacityReliable(1024 ** 5), true, 'a 1 PiB volume is still plausible');
});

test('a sibling mount whose name shares a prefix is not mistaken for the data volume', () => {
  const mounts = [
    { source: '/dev/vda1', mountPoint: '/app/data', type: 'ext4' },
    { source: 'ossfs', mountPoint: '/app/data-files', type: 'fuse.ossfs' },
  ];
  const tagged = classifyMounts(mounts, { dataDir: '/app/data', filesDir: '/app/data/files', inside });
  assert.equal(tagged[0].holdsData, true);
  assert.equal(tagged[0].holdsFiles, true);
  // "/app/data-files" is a sibling of the volume, not a child of it: prefix != path segment.
  assert.equal(tagged[1].holdsData, false);
  assert.equal(tagged[1].holdsFiles, false);
});
