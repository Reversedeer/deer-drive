import { esc, icon } from './presentation.js';

// Public copyright owner and optional website link.
// Text is rendered as text, not HTML. Only http(s) author links are accepted.
export const authorInfo = {
  name: 'Reversedeer',
  description: '',
  url: '',
};

function safeHttpUrl(value) {
  const candidate = String(value ?? '').trim();
  if (!candidate) return '';
  try {
    const url = new URL(candidate);
    return /^https?:$/.test(url.protocol) ? url.href : '';
  } catch {
    return '';
  }
}

export function authorMarkup(esc) {
  const name = esc(authorInfo.name || 'Reversedeer');
  const url = safeHttpUrl(authorInfo.url);
  const owner = url ? `<a href="${esc(url)}" rel="noopener noreferrer" target="_blank">${name}</a>` : name;
  return `<span class="copyright">© ${new Date().getFullYear()} ${owner}. All rights reserved.</span>`;
}

export function downloadFooterMarkup({ siteBrand, isAdmin = false, siteUrl = '/', clientRouting = false } = {}) {
  const profileUrl = siteUrl === '/' ? '/settings' : new URL('/settings', siteUrl).href;
  const brand = siteBrand || `<a class="brand" href="${esc(siteUrl)}"><img class="brand-logo" src="/web.ico" alt="" aria-hidden="true"><span>DeerDrive</span></a>`;
  return `<footer class="download-footer"><div class="download-footer-inner"><div class="download-footer-grid"><div class="download-footer-brand">${brand}<p>DeerDrive ${isAdmin ? '管理站' : '下载站'}</p></div><nav aria-label="项目链接"><h2>PROJECT</h2><a href="https://github.com/Reversedeer/deer-drive" target="_blank" rel="noopener noreferrer">GitHub ${icon('external')}</a></nav><nav aria-label="账户与支持"><h2>SUPPORT</h2><a href="${esc(profileUrl)}"${clientRouting ? ' data-route' : ''}>个人中心</a><a href="mailto:reversedeer@gmail.com">联系站长</a></nav><nav class="download-blogroll" aria-label="友情链接"><h2>友情链接</h2><a href="https://reversedeer.com" target="_blank" rel="noopener noreferrer">倒走的鹿的小站 ${icon('external')}</a></nav></div><div class="download-footer-legal">Copyright ${authorMarkup(esc)}${isAdmin ? '' : '<p class="download-footer-filing"><a href="https://beian.miit.gov.cn/" target="_blank" rel="noopener noreferrer">陕ICP备2021012255号</a></p>'}</div></div></footer>`;
}
