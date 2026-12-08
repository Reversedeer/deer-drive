export const pagePaths = {
  overview: '/overview', all: '/files', mine: '/my-files', users: '/users',
  invites: '/invites', logs: '/logs', requests: '/requests', errors: '/requests/errors',
  settings: '/settings', password: '/settings/password', mfa: '/settings/two-factor',
  passkeys: '/settings/passkeys',
};
export const requestLogSitePath = `${pagePaths.requests}/site`;
export const settingsPages = ['settings', 'password', 'mfa', 'passkeys'];
export const filePage = page => page === 'all' || page === 'mine';
export const filePath = id => `/file/${encodeURIComponent(id)}`;

export function pagePath(page, folder = '') {
  return filePage(page) && folder
    ? pagePaths[page] + '/' + folder.split('/').map(encodeURIComponent).join('/')
    : pagePaths[page];
}

export function readRoute(isAdmin, location, entry) {
  const allowedPages = [...(isAdmin ? ['overview', 'all', 'users', 'invites', 'logs', 'requests', 'errors'] : ['all', 'mine']), ...settingsPages];
  const defaultPage = isAdmin ? 'overview' : 'all';
  const path = location.pathname.replace(/\/$/, '') || '/';
  if (isAdmin && path === requestLogSitePath) return { page: 'requests', folder: '' };
  const file = /^\/file\/([0-9a-f-]{36})$/.exec(path);
  if (file) {
    const page = !isAdmin && entry?.from === 'mine' ? 'mine' : 'all';
    return { page, folder: entry?.folder || '', fileId: file[1] };
  }
  const page = allowedPages.find(key => path === pagePaths[key] || (filePage(key) && path.startsWith(pagePaths[key] + '/')));
  if (!page) {
    const legacy = location.hash.slice(1);
    return { page: allowedPages.includes(legacy) ? legacy : defaultPage, folder: '' };
  }
  const tail = path.slice(pagePaths[page].length + 1);
  try {
    const segments = tail ? tail.split('/').map(decodeURIComponent) : [];
    if (segments.some(segment => !segment || /[\\/]/.test(segment))) return { page, folder: null };
    return { page, folder: segments.join('/') };
  } catch {
    return { page, folder: null };
  }
}

