import { mountListMarkup } from '../public/console/storage-overview.js';
// The admin overview panel, checked without a browser: the render helpers are extracted from
// public/console/admin-console.js, fed the mount data production actually reports, and their output is asserted.
// This covers the rules an operator sees — which cards appear, what the object store shows instead
// of a fabricated capacity, and that the panels are not welded together.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = relative => readFileSync(new URL(`../${relative}`, import.meta.url), 'utf8');

function loadMountList() {
  const source = read('public/console/admin-console.js');
  return { mountListMarkup, source };
}

const GiB = 1024 ** 3;
// The OSS-mounted upload store plus a separate local store — the operator's current deployment.
const splitStats = {
  dataDir: '/app/data',
  filesDir: '/app/data/files',
  localFilesDir: '/app/local-files',
  ossCapacityBytes: 0,
  stores: { oss: { files: 1, bytes: 4506 }, local: { files: 0, bytes: 0 } },
  mounts: [
    { source: '/dev/vda1', mountPoint: '/app/data', type: 'ext4', total: 41e9, free: 30.7e9, used: 10.3e9, reliable: true, holdsData: true, holdsFiles: false, holdsLocal: false },
    { source: 'deer-cloud-oss.cn-wulanchabu-internal.aliyuncs.com', mountPoint: '/app/data/files', type: 'fuse.ossfs2', total: 2 ** 54, free: 2 ** 54, reliable: false, holdsData: false, holdsFiles: true, holdsLocal: false },
    { source: '/dev/vda1', mountPoint: '/app/local-files', type: 'ext4', total: 41e9, free: 30.7e9, used: 10.3e9, reliable: true, holdsData: false, holdsFiles: false, holdsLocal: true },
  ],
};
const cardFor = (html, needle) => (html.match(/<article class="mount-card">[\s\S]*?<\/article>/g) || [])
  .find(card => card.includes(needle)) || '';

test('只存数据库的数据卷不单独成卡，剩下 OSS 与本地存储两张', () => {
  const { mountListMarkup } = loadMountList();
  const html = mountListMarkup(splitStats);
  assert.ok(!html.includes('/app/data'), '后台概览不显示内部挂载路径');
  assert.ok(html.includes('deer-cloud-oss.cn-wulanchabu-internal.aliyuncs.com'), 'OSS 卡片');
  assert.equal((html.match(/mount-card/g) || []).length, 2);
  assert.ok(html.indexOf('deer-cloud-oss') < html.indexOf('/dev/vda1'), 'OSS 排在本地存储之前');
});

test('没有任何挂载承担存储角色时，退回显示全部挂载，面板不会空', () => {
  const { mountListMarkup } = loadMountList();
  const html = mountListMarkup({ ...splitStats, localFilesDir: '', mounts: [splitStats.mounts[0]], stores: { oss: { files: 0, bytes: 0 }, local: { files: 0, bytes: 0 } } });
  assert.ok(html.includes('/dev/vda1'), '没有 OSS/本地存储时不能什么都不显示');
  assert.equal((html.match(/mount-card/g) || []).length, 1);
});

test('未配置上限时，对象存储卡片不画进度条', () => {
  const { mountListMarkup } = loadMountList();
  const html = mountListMarkup(splitStats);
  const oss = cardFor(html, 'deer-cloud-oss');
  assert.ok(oss.includes('对象存储'), '未配置容量上限时标记为对象存储');
  assert.ok(!oss.includes('<progress'), '没有可信分母时不画进度条');
  assert.ok(!oss.includes('本站已用 4.4 KiB · 1 个文件'), '不显示重复的本站用量文字');
  const local = cardFor(html, '/dev/vda1');
  assert.ok(local.includes('<progress'), '本地存储是真实文件系统，保留容量条');
  assert.ok(!local.includes('本地已登记'), '不显示本地登记数量文字');
});

test('配置 OSS_CAPACITY_BYTES 后，进度按本站 OSS 用量画', () => {
  const { mountListMarkup } = loadMountList();
  const cap = 10 * GiB;
  const html = mountListMarkup({ ...splitStats, ossCapacityBytes: cap, stores: { oss: { files: 3, bytes: Math.round(2.5 * GiB) }, local: { files: 0, bytes: 0 } } });
  const oss = cardFor(html, 'deer-cloud-oss');
  assert.ok(oss.includes('<progress'), '配置上限后必须画进度条');
  assert.match(oss, /value="25\.0"/, `进度应为 25%：${oss}`);
  assert.ok(oss.includes('本站已用 2.5 GiB / 共 10 GiB'), '图例写清分子分母');
  assert.ok(oss.includes('25.0%'), '显示百分比');
  assert.ok(oss.includes('7.5 GiB 剩余'), '剩余量按上限计算');
  assert.ok(!oss.includes('上限由 OSS_CAPACITY_BYTES 配置'), '不显示容量来源说明');
  assert.ok(!oss.includes('class="mount-note"'), '配置上限后显示容量数据');
});

test('上限已满时进度条封顶并转为警示色', () => {
  const { mountListMarkup } = loadMountList();
  const cap = 4 * GiB;
  const html = mountListMarkup({ ...splitStats, ossCapacityBytes: cap, stores: { oss: { files: 9, bytes: cap * 2 }, local: { files: 0, bytes: 0 } } });
  const oss = cardFor(html, 'deer-cloud-oss');
  assert.match(oss, /value="100\.0"/, '超过上限时进度封顶 100%');
  assert.ok(oss.includes('mount-full'), '≥90% 用警示色');
  assert.ok(oss.includes('0 B 剩余'), '剩余量不显示负数');
});

test('本地存储放在数据卷里时，那张卡片必须显示并带上本地文件标签', () => {
  const { mountListMarkup } = loadMountList();
  // The deployment this repository recommends: LOCAL_FILES_DIR=/app/data/local-files.
  const html = mountListMarkup({
    ...splitStats,
    localFilesDir: '/app/data/local-files',
    mounts: [
      { source: '/dev/vda1', mountPoint: '/app/data', type: 'ext4', total: 41e9, free: 30.7e9, used: 10.3e9, reliable: true, holdsData: true, holdsFiles: false, holdsLocal: true },
      { source: 'oss', mountPoint: '/app/data/files', type: 'fuse.ossfs2', total: 2 ** 54, free: 2 ** 54, reliable: false, holdsData: false, holdsFiles: true, holdsLocal: false },
    ],
  });
  assert.ok(html.includes('/dev/vda1'), '本地存储在该卷里，卡片不能隐藏');
  assert.ok(html.includes('本地文件'), '并带上本地文件标签');
  assert.ok(!html.includes('/app/data'), '卡片和底部不显示内部路径');
  assert.equal((html.match(/mount-card/g) || []).length, 2);
});

test('没有任何挂载数据时显示空状态而不是空白', () => {
  const { mountListMarkup } = loadMountList();
  const html = mountListMarkup({ mounts: [] });
  assert.ok(html.includes('未能读取挂载信息'), '没有挂载点时给出说明');
});

test('磁盘独占一行，账号和传输在同一层级排列', () => {
  const { source } = loadMountList();
  assert.ok(source.includes('<h2>进行中的传输</h2>'));
  assert.ok(source.includes('overview-panel overview-storage'));
  assert.ok(source.includes('${mounts}${accounts}${transfers}'));
  const diskPanel = source.slice(source.indexOf('磁盘与分区'), source.indexOf('账号与权限'));
  assert.doesNotMatch(diskPanel, /activeDownloads|activeUploads/);
  const css = read('public/appearance/site.css');
  assert.match(css, /\.overview-storage\{grid-column:1\/-1\}/);
  assert.match(css, /\.overview-layout\{display:grid;grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
});

test('概览和概览指标使用工作区的页面滚动', () => {
  const { source } = loadMountList();
  assert.ok(source.includes('${metrics}<div class="overview-layout">'), '指标和面板在同一页面内');
  const css = read('public/appearance/site.css');
  assert.match(css, /\.admin-workspace\{grid-template-rows:[^}]*overflow:auto[^}]*scrollbar-gutter:stable/);
  assert.doesNotMatch(css, /\.overview-scroll\{[^}]*overflow:auto/);
});

test('OSS_CAPACITY_BYTES 由服务端下发，非法值不会画出错误的进度条', () => {
  const { mountListMarkup } = loadMountList();
  const app = read('server/app.mjs');
  assert.ok(app.includes('OSS_CAPACITY_BYTES'), '服务端读取该变量');
  assert.ok(app.includes("integer(ossCapacityBytes, 0, 1024 * GiB, 'OSS 容量上限')"), '并做范围校验');
  assert.ok(app.includes('ossCapacityBytes,'), 'stats 响应里下发该值');
  for (const value of [undefined, 0, -1, 'nope', NaN]) {
    const html = mountListMarkup({ ...splitStats, ossCapacityBytes: value });
    const oss = cardFor(html, 'deer-cloud-oss');
    assert.ok(!oss.includes('<progress'), `ossCapacityBytes=${String(value)} 时不应画进度条`);
  }
});

test('部署配置会把 OSS_CAPACITY_BYTES 从 .env 转发到容器', () => {
  const compose = read('compose.yaml');
  const mapping = 'OSS_CAPACITY_BYTES: ${OSS_CAPACITY_BYTES:-0}';
  assert.ok(compose.includes(mapping), 'Compose 模板必须转发 OSS_CAPACITY_BYTES');

  // The operator-facing half of this guard has to live in a file that is actually tracked:
  // HANDOVER.md and UPGRADE-*.md are gitignored, so asserting against them made this test fail
  // as soon as those files were absent (they are absent from a fresh clone and from CI).
  const guide = read('README.md');
  assert.ok(guide.includes(mapping), '部署文档里修改线上 compose 的片段不能漏掉 OSS_CAPACITY_BYTES');
  assert.ok(guide.includes('printenv OSS_CAPACITY_BYTES'), '部署文档必须给出验证变量确实进入容器的命令');
});

test('账号存储配额只出现在下载站，不出现在管理站', () => {
  const app = read('public/workspace/file-workspace.js');
  assert.equal((app.match(/\$\{storageMarkup\(\)\}/g) || []).length, 1, '配额组件只能渲染一次');
  assert.ok(!app.includes('<span>账号存储配额</span>'), '隐藏配额标题，保留使用量和进度');
  const adminStart = app.indexOf('function adminWorkspaceMarkup()');
  const clientStart = app.indexOf('function downloadWorkspaceMarkup()');
  const adminShell = app.slice(adminStart, clientStart);
  assert.ok(!adminShell.includes('${storageMarkup()}'), '管理站侧栏不渲染用户配额');
  const clientShell = app.slice(clientStart, app.indexOf('function shell()', clientStart));
  assert.ok(clientShell.includes('${storageMarkup()}'), '下载站侧栏保留用户配额');
});

test('共用认证模板按入口渲染字段，提交逻辑仍独立', async () => {
  const app = read('public/workspace/file-workspace.js');
  assert.equal((app.match(/<form id="authForm"/g) || []).length, 1);
  const source = app.slice(app.indexOf('const loginPasskeyButton ='), app.indexOf('const newPasswordAttributes'));
  const view = {};
  const loginEndpoints = [];
  const setupCalls = [];
  const button = {};
  const form = { elements: { password: { value: 'Password123!' } }, addEventListener(_type, submit) { this.submit = submit; } };
  const screens = new Function('app', 'brand', 'themeButton', 'downloadFooterMarkup',
    'publicUrl', 'updateSiteLinks', 'bindPasswordLogin', 'prepareAuthenticationScreen', '$', 'api', 'FormData', 'enter',
    `${source}; return { renderDownloadLogin, renderAdminLogin, showInitialSetup };`)(
    view, () => '', () => '', () => '', '/', () => {},
    endpoint => loginEndpoints.push(endpoint), async () => true, selector => selector === '#authForm' ? form : button,
    async (path, options) => { setupCalls.push({ path, options }); return {}; },
    function FormData() { return [['token', 'fixture-setup-token']]; }, async () => {});
  screens.renderDownloadLogin();
  assert.match(view.innerHTML, /注册？Sign up/);
  assert.doesNotMatch(view.innerHTML, /name="token"/);
  screens.renderAdminLogin();
  assert.match(view.innerHTML, /登录管理后台/);
  assert.doesNotMatch(view.innerHTML, /name="token"|注册？Sign up/);
  assert.deepEqual(loginEndpoints, ['/api/login', '/api/admin/login']);
  await screens.showInitialSetup();
  assert.match(view.innerHTML, /name="token"/);
  assert.doesNotMatch(view.innerHTML, /passkey-login|忘记密码/);
  await form.submit({ currentTarget: form, preventDefault() {} });
  assert.deepEqual(setupCalls, [{ path: '/api/setup', options: { method: 'POST', body: { token: 'fixture-setup-token' } } }]);
});

test('未登录下载站精简文案，错误使用右上角红底白字卡片', () => {
  const app = read('public/workspace/file-workspace.js');
  const css = read('public/appearance/site.css');
  assert.ok(!app.includes('你的文件空间'));
  assert.ok(!app.includes('浏览公开资源，保存自己的文件。'));
  assert.ok(!app.includes("'账号登录'"), '下载站登录卡片不显示账号登录标题');
  assert.ok(!app.includes('文件由本站独立存储'));
  assert.ok(app.includes("toast(error.message, true)"), '登录错误进入浮窗卡片');
  assert.ok(app.includes('if (dialog && state.user)'), '未登录 MFA 错误不能被困在模态框里');
  assert.ok(css.includes('body.auth-active .toast-region{top:24px;right:24px;left:auto;bottom:auto}'));
  assert.ok(css.includes('body.auth-active .toast-error{background:#c62828;color:#fff}'));
  assert.ok(css.includes('@keyframes toast-enter'));
  assert.match(css, /\.toast-error:not\(\.toast-leaving\)\{animation:toast-error-enter \.14s /);
  assert.match(css, /\.toast-error\.toast-leaving\{animation:toast-error-leave \.14s /);
  assert.match(css, /@keyframes toast-error-enter\{from\{[^}]*translateY\(-24px\)\}to\{[^}]*translateY\(0\)\}\}/);
  assert.match(css, /@keyframes toast-error-leave\{from\{opacity:1;transform:translateY\(0\)\}to\{opacity:0;transform:translateY\(-24px\)\}\}/);
  assert.ok(css.includes('@keyframes toast-leave'));
  assert.ok(app.includes("item.classList.add('toast-leaving')"));
});

test('用户通过更多菜单单独删除，确认按钮使用通用删除文字', () => {
  const admin = read('public/console/admin-console.js');
  const app = read('public/workspace/file-workspace.js');
  for (const page of ['public/download/index.html', 'public/console/index.html']) assert.ok(read(page).includes('<span>删除</span>'));
  assert.doesNotMatch(admin, /data-user-select|data-action="delete-users"/);
  assert.match(admin, /data-action="user-more"/);
  assert.match(admin, /data-action="delete-user"/);
  assert.ok(app.includes('ids: [pendingUserId]'));
  assert.ok(app.includes('上传文件会保留并转移给当前管理员'));
});

test('禁用的按钮显示普通光标，未选中的剪切 / 粘贴不再像在加载', () => {
  const app = read('public/workspace/file-workspace.js');
  const css = read('public/appearance/site.css');
  // Both file actions are rendered disabled until there is something to act on.
  assert.ok(app.includes("data-action=\"cut\"${state.selectedItems.size ? '' : ' disabled'}"), '未选中文件时剪切保持禁用');
  assert.ok(app.includes("data-action=\"paste\"${state.cutItems.length || state.copyFileId ? '' : ' disabled'}"), '没有复制或剪切内容时粘贴保持禁用');
  // cursor:wait made every disabled button — these two included — look busy on hover instead of
  // unavailable, so the shared rule must stay on the plain arrow and no patch may reintroduce it.
  const rules = css.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(!/cursor:\s*(wait|progress)/.test(rules), '禁用状态不得使用加载光标');
  assert.ok(rules.includes('button:disabled{cursor:default}'), '禁用的按钮统一使用普通箭头光标');
});

test('桌面侧栏常驻，移动端通过左右箭头展开和收起', () => {
  const app = read('public/workspace/file-workspace.js');
  const css = read('public/appearance/site.css');
  assert.equal((app.match(/\$\{sidebarToggle\(\)\}/g) || []).length, 2, '前后台各有一个侧栏开关');
  assert.ok(app.includes("data-action=\"toggle-sidebar\""));
  assert.match(app, /class="sidebar-toggle-triangle" aria-hidden="true"/);
  assert.match(css, /\.sidebar-toggle\[aria-expanded=true\] \.sidebar-toggle-triangle\{transform:scaleX\(-1\)\}/);
  assert.match(app, /let mobileSidebarOpen = false/);
  assert.match(app, /const open = !settings && \(!mobileSidebar\.matches \|\| mobileSidebarOpen\)/);
  assert.match(app, /button\.hidden = settings \|\| !mobileSidebar\.matches/);
  assert.match(app, /workspace\.classList\.toggle\('sidebar-collapsed', !open\)/);
  assert.match(css, /@media\(max-width:768px\)\{\s*\.admin-workspace,\.admin-workspace\.settings-open\{display:grid;[^}]+\}[\s\S]*?\.admin-workspace\.sidebar-collapsed>\.sidebar-column>\.sidebar\{transform:translateX\(-100%\)/, '移动抽屉横向收起');
});

test('前后台品牌位于横跨目录及内容区的顶栏左侧', () => {
  const app = read('public/workspace/file-workspace.js');
  assert.match(app, /const siteBrand = brand\(authorInfo\.name \|\| 'Reversedeer'\)/);
  assert.match(app, /const siteBrand = brand\('DeerDrive'\)/);
  assert.equal((app.match(/class="topbar-leading">\$\{siteBrand\}/g) || []).length, 2);
  assert.match(read('public/appearance/site.css'), /\.admin-workspace > \.admin-topbar\{grid-area:1 \/ 1 \/ 2 \/ -1(?:;|\})/);
});

test('账户入口在顶栏，退出登录仅在个人中心内', () => {
  const app = read('public/workspace/file-workspace.js');
  assert.equal((app.match(/<div class="header-actions">\$\{themeButton\(\)\}\$\{accountMarkup\(\)\}/g) || []).length, 2);
  assert.match(app, /<span class="account-name">\$\{esc\(state\.user\.username\)\}/);
  assert.equal((app.match(/data-action="logout"/g) || []).length, 1);
  assert.match(app, /class="button button-quiet settings-logout" type="button" data-action="logout"/);
  assert.match(read('public/appearance/site.css'), /\.admin-workspace\.settings-open>\.sidebar-column\{display:none\}/);
});

test('MFA 二维码完全本地生成，个人中心按账号状态提供创建或重置入口', () => {
  const ui = read('public/auth/security-dialogs.js');
  const assets = read('scripts/build-assets.mjs');
  assert.ok(ui.includes("otpauth://totp/${encodedIssuer}:${encodedUsername}"));
  for (const parameter of ['algorithm=SHA1', 'digits=6', 'period=30']) assert.ok(ui.includes(parameter));
  assert.ok(ui.includes("document.createElement('canvas')"), '二维码直接绘制到内存 canvas');
  assert.ok(!ui.includes('localStorage') && !ui.includes('sessionStorage') && !ui.includes('location.href'));
  assert.ok(!ui.includes('createDataURL') && !ui.includes('toDataURL'), '不生成可缓存的图片 URL');
  assert.ok(assets.includes("qrcode-generator/qrcode.js"), '本地构建复制二维码生成器');
  for (const page of ['public/download/index.html', 'public/console/index.html']) {
    const html = read(page);
    assert.ok(html.includes('/vendor/qrcode.js'));
    assert.ok(html.includes('id="identityDialog"'));
    assert.ok(!html.includes('mfa-reset-section'));
  }
  const app = read('public/workspace/file-workspace.js');
  assert.ok(app.includes("href=\"/settings\"") && read('public/workspace/navigation.js').includes("password: '/settings/password', mfa: '/settings/two-factor'"));
  assert.ok(app.includes("state.user.mfaEnabled ? '验证身份并重置' : page === 'mfa' ? '验证身份并设置'"), '按账号状态切换入口文字');
  assert.equal((app.slice(app.indexOf('设置新密码')).match(/至少 8 个字符，包含字母和数字。/g) || []).length, 1, '密码页只有一处规则提示');
  assert.ok(
    app.indexOf("const { verification } = await api('/api/identity/verify'")
      < app.indexOf('id="passwordForm"'),
    '验证身份后才提供修改密码表单',
  );
  assert.ok(
    app.indexOf("const { verification } = await api('/api/identity/verify'")
      < app.indexOf("api('/api/mfa/reset'"),
    '重置 2FA 的挑战只在身份验证成功后请求',
  );
});

// A shipped route that reaches nobody is worse than a missing one, and a route that exists but
// appears in no line of the project context is how "验证当前密码接口不存在" gets reported against a
// working endpoint. Keep the route table and the API section of README.md in step.
// The administrator's file view is a list of individual cards: one frame around the whole list made
// the rows read as a table, and the footer repeated a count the header already carries.
test('管理后台文件管理页没有整页外框，也不在底部重复文件总数', () => {
  const app = read('public/workspace/file-workspace.js');
  const styles = read('public/appearance/site.css');
  assert.doesNotMatch(app, /<section class="table-card">\$\{summary\}/, '管理员文件页不再用 table-card 包住整页');
  assert.doesNotMatch(app, /filesFooter/, '底部不再重复文件总数');
  assert.match(app, /class="catalog-results"/, '管理站和下载站复用列表容器');
  assert.match(styles, /\.admin-workspace\{grid-template-rows:[^}]*overflow:auto/, '文件页由整个工作区滚动');

  // Folders show their creator and creation time in the administrator's view.
  assert.match(app, /function folderRowMarkup\(node\)/, '文件夹使用独立的行模板');
  assert.match(app, /node\.ownerName/, '文件夹行显示创建者');
  assert.match(app, /class="file-table-author">\$\{esc\(node\.ownerName \|\| '未知'\)\}/, '文件夹创建者显示在作者列');
  assert.match(app, /class="file-table-author">\$\{esc\(file\.ownerName \|\| '未知'\)\}/, '文件上传者显示在作者列');
  assert.match(app, /class="file-table-size"><\/td><td class="file-table-date"><\/td>/, '文件夹的大小和修改时间保持空白');
  assert.match(app, /folders\.map\(folderRowMarkup\)/, '前后台复用文件夹行');
});

test('管理后台文件列表按当前目录展示直属文件，根目录不重复整站文件', () => {
  const app = read('public/workspace/file-workspace.js');
  assert.match(app, /folder: isAdmin \? '__root__' : ROOT_FOLDER/, '管理端默认进入根目录');
  assert.doesNotMatch(app, /id="folderFilter"/, '目录导航使用列表和路径栏');
  assert.doesNotMatch(app, /<option value="">全部文件夹<\/option>/, '不再提供会混排整站文件的伪根目录选项');
  assert.match(app, /getCatalogNode\(state\.catalog, currentFolderPath\(\)\)/, '列表使用当前目录');
  assert.match(app, /searchCatalogFiles\(state\.files, node\.path, query\)/, '目录查询使用现有的直属文件和子目录搜索逻辑');
});

test('连续选择和拖放会追加待上传文件，保留原有队列', () => {
  const app = read('public/workspace/file-workspace.js');
  const appendSource = app.slice(app.indexOf('function appendPendingUploads'), app.indexOf('function renderSelectedUploads'));
  const pickerSource = app.slice(app.indexOf("$('#uploadFiles').addEventListener('change'"), app.indexOf("$('#uploadDestination').addEventListener('change'"));
  const state = { uploading: false, pendingUploads: [] };
  let onChoose, rendered;
  const picker = { files: [], value: '', addEventListener(_type, handler) { onChoose = handler; } };
  const append = new Function('state', '$', 'setUploadSubmitMode', 'renderSelectedUploads',
    `${appendSource}${pickerSource} return appendPendingUploads;`)(state, () => picker, () => {}, files => { rendered = [...files]; });
  const choose = (...files) => { picker.files = files; picker.value = 'selection'; onChoose({ currentTarget: picker }); };
  const first = { name: 'a.txt' }, second = { name: 'b.txt' }, dropped = { name: 'c.txt' };
  choose(first);
  append([dropped]);
  choose(second);
  choose();
  assert.deepEqual(state.pendingUploads, [first, dropped, second]);
  assert.deepEqual(rendered, [first, dropped, second]);
  assert.equal(picker.value, '');
  state.uploading = true;
  append([{ name: 'during-upload.txt' }]);
  assert.deepEqual(state.pendingUploads, [first, dropped, second]);
});

test('上传过程中取消会中止传输并保留未完成的文件', async () => {
  const source = read('public/workspace/file-workspace.js');
  const cancelSource = source.slice(source.indexOf('function cancelUpload()'), source.indexOf('function closeDialog('));
  const submitSource = source.slice(source.indexOf("$('#uploadForm').addEventListener('submit'"), source.indexOf('async function boot('));
  const files = [{ name: 'first', size: 1 }, { name: 'second', size: 1 }];
  const state = { pendingUploads: files, me: { limits: { maxFileBytes: 20 } } };
  const submit = {};
  const cancel = { hidden: true };
  const status = {};
  const queue = {};
  const field = {};
  const messages = [];
  let handleSubmit;
  let notifyStarted;
  let prepared = 0;
  const started = new Promise(resolve => { notifyStarted = resolve; });
  const form = {
    elements: { visibility: { value: 'public' } },
    querySelectorAll: () => [field],
    addEventListener: (_, handler) => { handleSubmit = handler; },
  };
  const elements = new Map([
    ['#uploadForm', form], ['[data-upload-submit]', submit], ['#uploadForm [data-upload-cancel]', cancel],
    ['#uploadQueue', queue], ['#queue-0', { classList: { add() {} } }], ['progress', {}], ['.queue-status', status],
  ]);
  class FakeXHR {
    upload = {};
    open() {}
    setRequestHeader() {}
    send() { notifyStarted(); }
    abort() { this.onabort(); }
  }
  const cancelUpload = new Function('$', 'state', 'uploadTarget', 'setUploadSubmitMode', 'setButtonLoading',
    'uploadCancel', 'esc', 'prepareUpload', 'XMLHttpRequest', 'FormData', 'isAdmin', 'toast', 'loadPage', 'api',
    `${cancelSource}\n${submitSource}\nreturn cancelUpload;`)(
    selector => elements.get(selector), state, () => ({ folder: '' }), () => {},
    (button, loading) => { button.disabled = loading; }, cancel, name => name, async () => { prepared++; return {}; },
    FakeXHR, class { append() {} }, false, message => messages.push(message),
    () => assert.fail('no file finished uploading'), () => assert.fail('preflight is mocked'),
  );
  const completion = handleSubmit({ target: form, preventDefault() {} });
  await started;
  assert.equal(cancel.hidden, false);
  assert.equal(submit.disabled, true);
  cancelUpload();
  await completion;
  assert.equal(status.textContent, '已取消');
  assert.equal(prepared, 1);
  assert.deepEqual(state.pendingUploads, files);
  assert.equal(cancel.hidden, true);
  assert.equal(submit.disabled, false);
  assert.equal(field.disabled, false);
  assert.deepEqual(messages, ['已取消上传']);
});

test('上传对话框展示待上传文件与进度，并支持页面拖放上传到当前目录', () => {
  const app = read('public/workspace/file-workspace.js');
  const css = read('public/appearance/site.css');
  assert.match(app, /function renderSelectedUploads\(files\)/, '选择文件后渲染待上传列表');
  assert.match(app, /待上传文件/, '开始上传前显示待上传文件');
  assert.match(app, /上传进度/, '开始上传后显示进度列表');
  assert.match(app, /progress max="100" value="0"/, '每个文件有独立进度条');
  assert.match(app, /上传完成，关闭并返回文件列表/, '完成后按钮切换为上传完成并可返回列表');
  assert.match(app, /state\.uploadComplete/, '上传完成状态驱动按钮行为');
  assert.match(app, /document\.addEventListener\('drop'/, '文件页面监听拖放');
  assert.match(app, /openUploadDialog\(files\)/, '拖放的文件进入上传对话框');
  assert.match(app, /文件将保存到：\$\{uploadDestinationLabel\(\)\}/, '拖放提示明确目标目录');
  const uploadTargetSource = app.slice(app.indexOf('function uploadDefaultDestination()'), app.indexOf('function uploadDestinationLabel()'));
  const resolve = (value, open = true, folder = '') => new Function('$', 'state', 'currentFolderPath', `${uploadTargetSource}; return uploadTarget()`)(
    selector => selector === '#uploadDialog' ? { open } : { value }, { user: { username: 'alice' } }, () => folder);
  assert.deepEqual(resolve('personal'), { folder: 'alice', root: false }, '未选路径默认个人目录');
  assert.deepEqual(resolve('root'), { folder: '', root: true }, '明确选择根目录');
  assert.deepEqual(resolve('folder:%E5%9B%A2%E9%98%9F%2F%E8%B5%84%E6%96%99'), { folder: '团队/资料', root: false }, '手选其他目录');
  assert.deepEqual(resolve('root', false), { folder: 'alice', root: false }, '在根目录拖放默认个人目录');
  assert.deepEqual(resolve('personal', false, '团队/资料'), { folder: '团队/资料', root: false }, '在子目录拖放默认当前目录');
  assert.match(app, /\$\('#uploadDestination'\)\.value = uploadDefaultDestination\(\)/, '弹窗沿用当前目录默认值');
  for (const page of ['public/download/index.html', 'public/console/index.html']) {
    const html = read(page);
    assert.match(html, /<select id="uploadDestination" name="destination">/);
    assert.match(html, /<option value="root">根目录<\/option>/);
    assert.match(html, /文件将上传到个人文件夹内，根目录需手动指定路径。/);
  }
  assert.match(app, /\$\('#filesResult'\) \|\| \$\('#pageContent'\)[\s\S]*getBoundingClientRect/, '虚线框按文件列表区域定位');
  assert.match(css, /\.upload-queue\{[^}]*max-height:[^}]*overflow-y:auto/, '文件较多时队列可上下滚动');
  assert.match(css, /\.page-drop-overlay\{[^}]*border:2px dashed/, '拖放虚线框覆盖整个文件列表区域');
});

test('文件路径地址栏使用反斜杠格式，根目录显示反斜杠', () => {
  const app = read('public/workspace/file-workspace.js');
  assert.match(app, /function normalizeFolderPath\(value\)/, '输入路径兼容反斜杠');
  assert.ok(app.includes("replace(/\\\\/g, '/')"), '反斜杠输入会归一化为内部路径分隔符');
  assert.match(app, /function formatFolderPath\(value\)/, '存在统一的路径显示格式');
  assert.ok(app.includes("normalized.split('/').join('\\\\')"), '子目录使用反斜杠连接');
  assert.ok(app.includes(": '\\\\';"), '根目录显示单个反斜杠');
  assert.match(app, /input\.value = formatFolderPath\(currentFolderPath\(\)\)/, '地址栏显示格式化后的当前路径');
  assert.match(app, /const value = parseFolderPath\(input\.value\)/, '地址栏输入会解析回内部路径');
});

test('新建文件夹路径使用反斜杠显示并提交内部路径', () => {
  const app = read('public/workspace/file-workspace.js');
  assert.ok(app.includes("formatFolderPath(parent).slice(1) + '\\\\'"), '父目录后缀使用反斜杠');
  assert.ok(app.includes("placeholder=\"例如：学习资料\\\\2026\""), '占位示例使用反斜杠');
  assert.match(app, /parseFolderPath\(event\.target\.elements\.path\.value\.trim\(\)\)/, '提交前转换回内部路径');
});

test('文件页整体滚动，目录和文件表头在顶部吸附', () => {
  const app = read('public/workspace/file-workspace.js');
  const css = read('public/appearance/site.css');
  assert.match(app, /class="catalog-results">\$\{filePathMarkup\(\)\}\$\{fileList\}<\/section>/);
  assert.match(app, /class="file-list-frame"><div id="filesResult"><\/div><\/div>/);
  assert.match(app, /\$\{folderDeleteMarkup\(\)\}\$\{navButton\('refresh', 'refresh', '刷新文件'\)\}/);
  assert.match(css, /\.catalog-results\{[^}]*flex:1;min-height:0/);
  assert.match(css, /\.file-list-frame\{[^}]*border-radius:var\(--radius\)[^}]*overflow:clip/);
  assert.match(css, /\.admin-workspace\{grid-template-rows:[^}]*overflow:auto/);
  assert.match(css, /\.sidebar\{position:sticky;top:0/);
  assert.match(css, /\.admin-workspace>\.sidebar-column>\.sidebar\{height:calc\(100dvh - 70px\)/, '目录高度按视口计算');
  assert.match(css, /\.file-table thead th\{position:sticky;top:0/);
  assert.doesNotMatch(css, /\.file-table thead th:(?:first|last)-child\{[^}]*radius/);
  assert.doesNotMatch(css, /\.file-list-frame\{[^}]*overflow:hidden/);
  assert.doesNotMatch(css, /\.file-list-frame>#filesResult\{[^}]*overflow:auto/);
});

// The confirmation dialog is one shared <dialog> with one shared submit button. A <dialog> dismissed
// with Esc fires `close` WITHOUT running closeDialog(), so if opening it does not set the button's
// action, the next open inherits whatever the previous one left behind. That is exactly how deleting
// a file silently ran the invite-deletion action and left the file in place.
// The file toolbar is rebuilt on every loadPage, so its listeners are delegated from #app instead of
// attached per branch. Attaching per branch is how the download site's search box ended up with no
// listener at all — the administrator's branch had one and the public branch did not.
test('共享文件工具栏的搜索由 #app 委托，不随工具栏重建丢失', () => {
  const app = read('public/workspace/file-workspace.js');
  assert.match(app, /app\.addEventListener\('input'[\s\S]{0,120}searchFiles/, '搜索监听挂在 #app 上');
  // No branch may attach its own search listener again: that is the drift this replaced.
  const direct = (app.match(/\$\('#searchFiles'\)\.addEventListener/g) ?? []).length;
  assert.equal(direct, 0, `不应再逐个分支挂 #searchFiles 监听（发现 ${direct} 处）`);
  // Both surfaces must actually render the search box.
  assert.match(app, /function fileToolbarMarkup\(\)[\s\S]*?id="searchFiles"/, '共享工具栏有搜索框');
  assert.match(app, /pageActions\.innerHTML = fileToolbarMarkup\(\)/, '管理端和下载站都挂载共享工具栏');
});

test('确认框每次打开都必须显式声明意图', () => {
  const app = read('public/workspace/file-workspace.js');
  assert.match(app, /function confirmAction\(action, message, title = '确认操作'\)/, '存在统一的 confirmAction()');
  // Opened in exactly one place, so no caller can forget to arm it.
  const opens = (app.match(/openDialog\('confirmDialog'\)/g) ?? []).length;
  assert.equal(opens, 1, `确认框应只在 confirmAction() 里打开一次，实际 ${opens} 处`);
  for (const action of ['confirm-delete', 'confirm-delete-selected-files', 'confirm-delete-users', 'confirm-delete-invites', 'confirm-delete-folder']) {
    assert.match(app, new RegExp(`confirmAction\\('${action}'`), `${action} 必须显式声明意图`);
  }
  // Deleting a file must name its own action rather than relying on a reset elsewhere.
  const deleteFile = /if \(action === 'share-file' \|\| action === 'delete-file'\)[\s\S]*?\n    \}/.exec(app)?.[0] ?? '';
  assert.ok(deleteFile.length > 0, "delete-file 分支存在");
  assert.match(deleteFile, /confirmAction\('confirm-delete'/, '删除文件必须自己声明 confirm-delete');
  // And a stale intent is cleared on every dismissal path.
  assert.match(app, /addEventListener\('close'/, '确认框关闭时复位动作');
});

test('顶部删除图标按选中文件切换动作，根目录无选择时给出准确提示', () => {
  const source = read('public/workspace/file-workspace.js');
  const markup = source.slice(source.indexOf('function folderDeleteMarkup()'), source.indexOf('function fileToolbarMarkup()'));
  const state = { files: [], selectedItems: new Map(), user: { id: 'owner', role: 'user' }, catalog: { path: '', children: [], files: [] } };
  const render = adminSurface => new Function('state', 'isAdmin', 'selectionEntries', 'currentFolderPath', 'getCatalogNode', 'countFiles', 'esc', 'icon', `${markup}; return folderDeleteMarkup()`)
    (state, adminSurface, () => [...state.selectedItems.values()], () => '', () => state.catalog, node => node.files.length, value => value, () => '');
  const html = (adminSurface = false) => render(adminSurface);
  assert.match(html(), /aria-label="请先选择文件" disabled/);
  state.files = [{ id: 'own-file', ownerId: 'owner' }];
  state.selectedItems.set('file:own-file', { type: 'file', value: 'own-file' });
  assert.match(html(), /data-action="delete-selected-files"[^>]*aria-label="删除选中的 1 个文件"/);
  assert.doesNotMatch(html(), / disabled/);
  state.files[0].ownerId = 'someone-else';
  assert.match(html(), /无权删除选中的文件[^>]* disabled/);
  state.user.role = 'admin';
  assert.match(html(), /无权删除选中的文件[^>]* disabled/, '管理员在下载站也不能删除其他用户的文件');
  assert.doesNotMatch(html(true), / disabled/, '管理员在管理后台仍可删除任意文件');
  state.selectedItems.set('folder:empty', { type: 'folder', value: 'empty' });
  assert.match(html(), /请只选择文件[^>]* disabled/);
  assert.match(source, /if \(action === 'confirm-delete-selected-files'\)[\s\S]*?api\(`\/api\/files\/\$\{id\}`/, '选中文件走现有删除接口');
});

test('每个对外路由都写进了 README.md 的接口清单', () => {
  const app = read('server/app.mjs');
  const table = app.slice(app.indexOf('function allowedMethods'), app.indexOf('export async function createApp'));
  const routes = [...new Set([...table.matchAll(/'(\/api\/[A-Za-z0-9/_:.-]+)'/g)].map(match => match[1]))];
  assert.ok(routes.length > 15, `route table unexpectedly small: ${routes.length}`);
  const readme = read('README.md');
  const undocumented = routes.filter(route => !readme.includes(`\`${route}\``));
  assert.deepEqual(undocumented, [], `这些路由没有写进 README.md：${undocumented.join(', ')}`);
});

// A patch applied as raw diff text once put a leading "+" into both shipped pages; the resulting
// text node renders as a stray character at the top of the page, and every existing assertion
// still passed. Fail on any such artifact in the files whose text becomes markup or CSS.
test('发布的标记文件中没有误入的 diff 标记行', () => {
  const files = [
    'public/download/index.html', 'public/console/index.html', 'public/register/index.html', 'public/appearance/site.css',
    'public/workspace/file-workspace.js', 'public/console/admin-console.js', 'public/register/invite-registration.js', 'public/auth/login-envelope.js',
    'public/auth/security-dialogs.js', 'public/files/file-catalog.js',
  ];
  for (const file of files) {
    for (const [index, line] of read(file).split('\n').entries()) {
      assert.ok(!/^\s*\+(?!\+)/.test(line), `${file}:${index + 1} 以 '+' 开头，像是误粘贴的 diff 标记`);
    }
  }
});
