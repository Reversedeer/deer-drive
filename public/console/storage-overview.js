import { esc, formatSize } from '../shared/presentation.js';

// Disk figures use a fixed GiB/TiB scale so several mounts stay comparable, unlike formatSize
// which picks a unit per value.
function formatDisk(bytes) {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const TiB = 1024 ** 4, GiB = 1024 ** 3, MiB = 1024 ** 2;
  if (bytes >= TiB) return `${(bytes / TiB).toLocaleString('zh-CN', { maximumFractionDigits: 2 })} TiB`;
  if (bytes >= GiB) return `${(bytes / GiB).toLocaleString('zh-CN', { maximumFractionDigits: 1 })} GiB`;
  return `${(bytes / MiB).toLocaleString('zh-CN', { maximumFractionDigits: 1 })} MiB`;
}

/** The store a mount serves, with the label and the site's own usage in it; null when it serves none. */
function storeOf(mount, stats) {
  const stores = stats && stats.stores ? stats.stores : null;
  if (!stores) return null;
  if (mount.holdsFiles) return stores.oss;
  if (mount.holdsLocal) return stores.local;
  return null;
}

/**
 * Upper bound for the object store, as declared by the operator (OSS_CAPACITY_BYTES).
 * ossfs reports a fabricated capacity (2^54 bytes), so a percentage against the filesystem's own
 * numbers would be meaningless; against a declared bound it is exactly what an operator wants.
 */
function declaredCapacityOf(mount, stats) {
  if (!mount.holdsFiles) return 0;
  const cap = Number(stats && stats.ossCapacityBytes);
  return Number.isFinite(cap) && cap > 0 ? cap : 0;
}

function progressMarkup(mount, { used, total, label }) {
  const percent = Math.min(100, Math.max(0, used / total * 100));
  const full = percent >= 90 ? ' mount-full' : '';
  const aria = mount.holdsFiles ? '上传文件使用率' : mount.holdsLocal ? '本地文件使用率' : '存储使用率';
  return `<progress class="mount-bar${full}" max="100" value="${percent.toFixed(1)}" aria-label="${aria}"></progress><div class="mount-legend"><span>${label} ${formatSize(used)} / 共 ${formatDisk(total)}</span><span>${percent.toFixed(1)}%</span></div>`;
}

function mountCardMarkup(mount, stats) {
  const roles = [];
  if (mount.holdsFiles) roles.push('上传文件');
  if (mount.holdsLocal) roles.push('本地文件');
  if (mount.holdsData) roles.push('站点数据');
  const roleTags = roles.length
    ? `<span class="mount-roles">${roles.map(role => `<span class="pill">${role}</span>`).join('')}</span>`
    : '';
  const detail = `<span class="mount-source mono break-word">${esc(mount.source)} · ${esc(mount.type)}</span>`;
  const store = storeOf(mount, stats);
  const head = right => `<div class="mount-head">${roleTags}${right}</div>`;
  // Two cases where a percentage would be meaningless: the filesystem cannot be measured at all,
  // or it reports a fabricated capacity (object stores answer with an astronomically large total).
  const measurable = typeof mount.total === 'number' && mount.total > 0 && mount.reliable !== false;
  if (measurable) {
    const used = typeof mount.used === 'number' ? mount.used : Math.max(0, mount.total - mount.free);
    return `<article class="mount-card">${head(`<span class="mount-free">${formatDisk(mount.free)} 可用</span>`)}${progressMarkup(mount, { used, total: mount.total, label: '已用' })}${detail}</article>`;
  }
  const cap = declaredCapacityOf(mount, stats);
  if (cap && store) {
    // The operator declared an upper bound, so show this site's own usage against it. The
    // filesystem's fabricated capacity stays ignored.
    return `<article class="mount-card">${head(`<span class="mount-free">${formatDisk(Math.max(0, cap - store.bytes))} 剩余</span>`)}${progressMarkup(mount, { used: store.bytes, total: cap, label: '本站已用' })}${detail}</article>`;
  }
  const known = typeof mount.total === 'number' && mount.total > 0;
  return `<article class="mount-card">${head(`<span class="mount-note">${known ? '对象存储' : '容量不可读'}</span>`)}${detail}</article>`;
}

export function mountListMarkup(stats) {
  const all = Array.isArray(stats.mounts) ? stats.mounts : [];
  // Only mounts that actually store something the site serves. A volume that merely holds SQLite
  // and this application's own logs is not a storage location an operator manages, and showing it
  // next to the OSS and local stores invited the wrong conclusion — unless it IS where the local
  // store lives (LOCAL_FILES_DIR=/app/data/local-files), in which case it carries the 本地文件 role
  // and stays. If nothing carries a role, fall back to the full list rather than an empty panel.
  const relevant = all.filter(mount => mount.holdsFiles || mount.holdsLocal);
  const mounts = relevant.length ? relevant : all;
  // Uploads first, then the local store, then the rest by size.
  const ordered = [...mounts].sort((a, b) =>
    (b.holdsFiles - a.holdsFiles) || (b.holdsLocal - a.holdsLocal) || (b.holdsData - a.holdsData) || ((b.total || 0) - (a.total || 0)));
  const list = ordered.length
    ? ordered.map(mount => mountCardMarkup(mount, stats)).join('')
    : '<p class="muted">未能读取挂载信息。</p>';
  return list;
}

