// Legacy URL names remain the keys used by the existing host and session policies.
const files = new Map(Object.entries({
  "index.html": "download/index.html",
  "client.js": "download/download-entry.js",
  "admin.html": "console/index.html",
  "admin.js": "console/admin-console.js",
  "account.html": "register/index.html",
  "account.js": "register/invite-registration.js",
  "app.js": "workspace/file-workspace.js",
  "catalog.js": "files/file-catalog.js",
  "onboarding.js": "download/onboarding.js",
  "security-ui.js": "auth/security-dialogs.js",
  "login-envelope.js": "auth/login-envelope.js",
  "passkeys.js": "auth/passkeys.js",
  "upload-hash.js": "uploads/upload-hash.js",
  "upload-hash-worker.js": "uploads/upload-hash-worker.js",
  "site-config.js": "shared/site-config.js",
  "sidebar-resize.js": "workspace/sidebar-resize.js",
  "theme.js": "appearance/theme.js",
  "styles.css": "appearance/site.css",
  "icons.svg": "images/icons.svg",
  "web.ico": "images/web.ico"
}));
const aliases = new Map([...files].map(([old, current]) => ['/' + current, '/' + old]));

export function surfacePath(path, adminHost, accountHost) {
  if (/^\/download(?:\/(?:index\.html)?)?$/.test(path)) return adminHost || accountHost ? null : '/';
  if (/^\/console(?:\/(?:index\.html)?)?$/.test(path)) return adminHost ? '/' : null;
  if (/^\/register(?:\/(?:index\.html)?)?$/.test(path)) return adminHost ? null : '/account.html';
  return aliases.get(path) ?? path;
}

const unchangedAssets = new Set(['download/parallel.js', 'download/indicator.js', 'fonts/manrope-latin.woff2', 'images/web-dark.svg', 'vendor/qrcode.js', 'vendor/sha256.js', 'shared/presentation.js', 'shared/request-log-time.js', 'workspace/navigation.js', 'console/storage-overview.js', 'console/request-log-calendar.js']);
export function publicFile(name) {
  return files.get(name) ?? (unchangedAssets.has(name) ? name : null);
}
