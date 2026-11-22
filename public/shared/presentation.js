export const $ = (selector, root = document) => root.querySelector(selector);
export const icon = name => `<svg class="icon" aria-hidden="true"><use href="/images/icons.svg#i-${name}"></use></svg>`;
export const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const formatSize = n => {
  const value = Number(n);
  if (!Number.isFinite(value) || value <= 0) return '0 B';
  const i = Math.min(4, Math.floor(Math.log(value) / Math.log(1024)));
  return `${(value / 1024 ** i).toLocaleString('zh-CN', { maximumFractionDigits: i > 0 ? 1 : 0 })} ${['B', 'KiB', 'MiB', 'GiB', 'TiB'][i]}`;
};
export const speed = n => n ? `${formatSize(n)}/s` : '不限速';
export const date = d => new Date(d).toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
