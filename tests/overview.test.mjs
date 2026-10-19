// The admin overview panel, checked without a browser: the render helpers are extracted from
// public/admin.js, fed the mount data production actually reports, and their output is asserted.
// This covers the rules an operator sees — which cards appear, what the object store shows instead
// of a fabricated capacity, and that the panels are not welded together.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = relative => readFileSync(new URL(`../${relative}`, import.meta.url), 'utf8');

function loadMountList() {
  const source = read('public/admin.js');
  const start = source.indexOf('// Disk figures use');
  const end = source.indexOf('async function render(page)', start);
  if (start < 0 || end < 0) throw new Error('could not extract the mount render helpers');
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  // Mirrors public/app.js's formatSize, which admin.js imports.
  const formatSize = n => {
    const value = Number(n);
    if (!Number.isFinite(value) || value <= 0) return '0 B';
    const i = Math.min(4, Math.floor(Math.log(value) / Math.log(1024)));
    return `${(value / 1024 ** i).toLocaleString('zh-CN', { maximumFractionDigits: i > 0 ? 1 : 0 })} ${['B', 'KiB', 'MiB', 'GiB', 'TiB'][i]}`;
  };
  const factory = new Function('esc', 'formatSize', `${source.slice(start, end)}\nreturn { mountListMarkup };`);
  return { mountListMarkup: factory(esc, formatSize).mountListMarkup, source };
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
  assert.ok(oss.includes('对象存储，容量由服务商管理'), 'ossfs 的容量不可信，未配置上限时保持说明文字');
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
  assert.ok(!oss.includes('对象存储，容量由服务商管理'), '配置上限后不再显示那句说明');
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

test('传输计数已从磁盘面板分离，账号面板不再被拉伸', () => {
  const { source } = loadMountList();
  assert.ok(source.includes('<h2>进行中的传输</h2>'), '传输计数应有自己的面板');
  assert.ok(source.includes('<div class="overview-column">'), '右列需要自己的容器');
  const diskPanel = source.slice(source.indexOf('磁盘与分区'), source.indexOf('账号与权限'));
  assert.ok(!diskPanel.includes('进行中的下载'), '磁盘与分区面板里不应再出现进行中的下载');
  assert.ok(!diskPanel.includes('进行中的上传'));
  const css = read('public/styles.css');
  // Grid items stretch by default, which is what made 账号与权限 as tall as 磁盘与分区.
  assert.ok(css.includes('.overview-layout{display:grid;grid-template-columns:1.2fr 1fr;gap:24px;align-items:start}'), '栅格必须 align-items:start');
  assert.ok(css.includes('.overview-column{display:grid;gap:24px;align-content:start}'), '右列容器需要间距规则');
  assert.ok(!css.includes('.mount-usage{'), '已隐藏的重复用量文字不保留死样式');
});

test('概览可以下滑：面板区有自己的滚动容器，内容不再被裁掉', () => {
  const { source } = loadMountList();
  // #pageContent is overflow:hidden and its children are min-height:0, so without a scroll region
  // the overview was squeezed and clipped — the reported "卡片显示不全".
  assert.ok(/<div class="overview-scroll"><div class="overview-layout">/.test(source), '概览必须把面板区包进 .overview-scroll');
  const css = read('public/styles.css');
  assert.ok(css.includes('.page>#pageContent>.overview-scroll{flex:1;min-height:0;overflow:auto'), '滚动容器必须撑满可用高度并 overflow:auto');
  assert.ok(css.includes('scrollbar-gutter:stable'), '保留滚动条槽位，出现/消失滚动条时版面不跳');
  // The metrics row must stay outside the scroll region so it behaves like a toolbar.
  assert.ok(source.includes('${metrics}<div class="overview-scroll">'), '指标行留在滚动区之外');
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
  const guide = read('deploy/security.md');
  assert.ok(guide.includes(mapping), '部署文档里修改线上 compose 的片段不能漏掉 OSS_CAPACITY_BYTES');
  assert.ok(guide.includes('printenv OSS_CAPACITY_BYTES'), '部署文档必须给出验证变量确实进入容器的命令');
});

test('账号存储配额只出现在下载站，不出现在管理站', () => {
  const app = read('public/app.js');
  assert.equal((app.match(/\$\{storageMarkup\(\)\}/g) || []).length, 1, '配额组件只能渲染一次');
  const shellStart = app.indexOf('function shell()');
  const clientStart = app.indexOf('\n  } else {', shellStart);
  const adminShell = app.slice(shellStart, clientStart);
  assert.ok(!adminShell.includes('${storageMarkup()}'), '管理站侧栏不渲染用户配额');
  const clientShell = app.slice(clientStart, app.indexOf('initSidebarResize', clientStart));
  assert.ok(clientShell.includes('${storageMarkup()}'), '下载站侧栏保留用户配额');
});

test('未登录下载站精简文案，错误使用右上角红底白字卡片', () => {
  const app = read('public/app.js');
  const css = read('public/styles.css');
  assert.ok(!app.includes('你的文件空间'));
  assert.ok(!app.includes('浏览公开资源，保存自己的文件。'));
  assert.ok(!app.includes("'账号登录'"), '下载站登录卡片不显示账号登录标题');
  assert.ok(!app.includes('文件由本站独立存储'));
  assert.ok(app.includes("toast(error.message, true)"), '登录错误进入浮窗卡片');
  assert.ok(app.includes('if (dialog && state.user)'), '未登录 MFA 错误不能被困在模态框里');
  assert.ok(css.includes('body.auth-active .toast-region{top:24px;right:24px;left:auto;bottom:auto}'));
  assert.ok(css.includes('body.auth-active .toast-error{background:#c62828;color:#fff}'));
  assert.ok(css.includes('@keyframes toast-enter'));
  assert.ok(css.includes('@keyframes toast-leave'));
  assert.ok(app.includes("item.classList.add('toast-leaving')"));
});

test('用户删除按钮按选择显隐，确认按钮使用通用删除文字', () => {
  const admin = read('public/admin.js');
  const app = read('public/app.js');
  for (const page of ['public/index.html', 'public/admin.html']) assert.ok(read(page).includes('<span>删除</span>'));
  assert.match(admin, /data-action="delete-users" hidden>删除<\/button>/);
  assert.ok(admin.includes("event.target.matches('[data-user-select]')"));
  assert.ok(admin.includes("hidden = !document.querySelector('[data-user-select]:checked')"));
  assert.ok(app.includes('上传文件会保留并转移给当前管理员'));
});

test('禁用的按钮显示普通光标，未选中的剪切 / 粘贴不再像在加载', () => {
  const app = read('public/app.js');
  const css = read('public/styles.css');
  // Both file actions are rendered disabled until there is something to act on.
  assert.ok(app.includes("data-action=\"cut\"${state.selectedItems.size ? '' : ' disabled'}"), '未选中文件时剪切保持禁用');
  assert.ok(app.includes("data-action=\"paste\"${state.cutItems.length ? '' : ' disabled'}"), '没有剪切内容时粘贴保持禁用');
  // cursor:wait made every disabled button — these two included — look busy on hover instead of
  // unavailable, so the shared rule must stay on the plain arrow and no patch may reintroduce it.
  const rules = css.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(!/cursor:\s*(wait|progress)/.test(rules), '禁用状态不得使用加载光标');
  assert.ok(rules.includes('button:disabled{cursor:default}'), '禁用的按钮统一使用普通箭头光标');
});

test('侧边栏开关同时支持桌面向左和移动端向上收起', () => {
  const app = read('public/app.js');
  const css = read('public/styles.css');
  assert.equal((app.match(/\$\{sidebarToggle\(\)\}/g) || []).length, 2, '前后台各有一个侧栏开关');
  assert.ok(app.includes("data-action=\"toggle-sidebar\""));
  assert.ok(app.includes('sidebar-toggle-glyph'), '使用紧凑的侧栏面板线框图标');
  assert.ok(css.includes('.sidebar-toggle{width:28px;min-width:28px;height:28px'), '按钮保持小尺寸');
  assert.ok(app.includes("workspace.classList.toggle('sidebar-collapsed')"));
  assert.ok(css.includes('.admin-workspace.sidebar-collapsed>.sidebar{transform:translateX(-100%)'), '桌面向左收起');
  assert.ok(css.includes('.admin-workspace.sidebar-collapsed>.sidebar{transform:translateY(-100%)'), '移动端向上收起');
});

test('MFA 二维码完全本地生成，个人中心按账号状态提供创建或重置入口', () => {
  const ui = read('public/security-ui.js');
  const assets = read('scripts/build-assets.mjs');
  assert.ok(ui.includes("otpauth://totp/${encodedIssuer}:${encodedUsername}"));
  for (const parameter of ['algorithm=SHA1', 'digits=6', 'period=30']) assert.ok(ui.includes(parameter));
  assert.ok(ui.includes("document.createElement('canvas')"), '二维码直接绘制到内存 canvas');
  assert.ok(!ui.includes('localStorage') && !ui.includes('sessionStorage') && !ui.includes('location.href'));
  assert.ok(!ui.includes('createDataURL') && !ui.includes('toDataURL'), '不生成可缓存的图片 URL');
  assert.ok(assets.includes("qrcode-generator/qrcode.js"), '本地构建复制二维码生成器');
  for (const page of ['public/index.html', 'public/admin.html']) {
    const html = read(page);
    assert.ok(html.includes('/vendor/qrcode.js'));
    assert.ok(html.includes('id="accountDialog"') && html.includes('id="identityDialog"'));
    assert.ok(html.includes('data-action="account-password"') && html.includes('data-action="account-mfa"'));
    assert.equal((html.match(/密码至少 8 位，且必须包含字母、数字和特殊字符。/g) || []).length, 1, '密码页只有一处规则提示');
    assert.ok(!html.includes('mfa-reset-section'));
  }
  const app = read('public/app.js');
  assert.ok(app.includes("state.user.mfaEnabled ? '重置 2FA' : '创建 2FA'"), '按账号状态切换入口文字');
  assert.ok(app.includes("api('/api/identity/verify'"));
  assert.ok(app.includes("action: identityAction"));
  assert.ok(
    app.indexOf("if (action === 'account-password' || action === 'account-mfa')")
      < app.indexOf("openDialog('passwordDialog')"),
    '头像先进入个人中心，两个入口都必须经过身份验证页',
  );
  assert.ok(
    app.indexOf("const { verification } = await api('/api/identity/verify'")
      < app.indexOf("api('/api/mfa/reset'"),
    '重置 2FA 的挑战只在身份验证成功后请求',
  );
});

// A shipped route that reaches nobody is worse than a missing one, and a route that exists but
// appears in no line of the project context is how "验证当前密码接口不存在" gets reported against a
// working endpoint. Keep the route table and the API section of project.md in step.
// The administrator's file view is a list of individual cards: one frame around the whole list made
// the rows read as a table, and the footer repeated a count the header already carries.
test('管理后台文件管理页没有整页外框，也不在底部重复文件总数', () => {
  const app = read('public/app.js');
  const styles = read('public/styles.css');
  assert.doesNotMatch(app, /<section class="table-card">\$\{summary\}/, '管理员文件页不再用 table-card 包住整页');
  assert.doesNotMatch(app, /filesFooter/, '底部不再重复文件总数');
  assert.match(app, /class="files-pane"/, '改用不自带外框的容器');
  // The pane still has to own the scroll region: #pageContent is overflow:hidden, so without one the
  // list would be squeezed and clipped instead of scrolling (第 7.7 条).
  assert.match(styles, /\.page>#pageContent>\.files-pane>#filesResult\{[^}]*overflow:auto/, '列表自己持有滚动容器');

  // Folders show their creator and creation time in the administrator's view.
  assert.match(app, /function folderRowMarkup\(node, options = \{\}\)/, '文件夹行接受 showOwner');
  assert.match(app, /node\.ownerName/, '文件夹行显示创建者');
  assert.match(app, /上传者：\$\{node\.ownerName \|\| '未知'\}/, '文件夹创建者使用上传者格式');
  assert.match(app, /上传者：\$\{esc\(file\.ownerName\)\}/, '文件创建者显示在路径后面');
  assert.match(app, /node\.createdAt/, '文件夹行显示创建时间');
  assert.match(app, /childFolders\.map\(folder => folderRowMarkup\(folder, \{ showOwner: true \}\)\)/, '管理端传入 showOwner');
});

test('管理后台文件列表按当前目录展示直属文件，根目录不重复整站文件', () => {
  const app = read('public/app.js');
  assert.match(app, /folder: isAdmin \? '__root__' : ROOT_FOLDER/, '管理端默认进入根目录');
  assert.match(app, /<option value="__root__">根目录<\/option>/, '目录筛选以根目录为起点');
  assert.doesNotMatch(app, /<option value="">全部文件夹<\/option>/, '不再提供会混排整站文件的伪根目录选项');
  assert.match(app, /directFiles\(state\.files, folderPath\)/, '普通浏览只显示当前目录直属文件');
  assert.match(app, /searchCatalogFiles\(state\.files, folderPath, state\.q\)/, '搜索才覆盖当前目录及子目录');
});

test('上传对话框展示待上传文件与进度，并支持页面拖放上传到当前目录', () => {
  const app = read('public/app.js');
  const css = read('public/styles.css');
  assert.match(app, /function renderSelectedUploads\(files\)/, '选择文件后渲染待上传列表');
  assert.match(app, /待上传文件/, '开始上传前显示待上传文件');
  assert.match(app, /上传进度/, '开始上传后显示进度列表');
  assert.match(app, /progress max="100" value="0"/, '每个文件有独立进度条');
  assert.match(app, /上传完成，关闭并返回文件列表/, '完成后按钮切换为上传完成并可返回列表');
  assert.match(app, /state\.uploadComplete/, '上传完成状态驱动按钮行为');
  assert.match(app, /document\.addEventListener\('drop'/, '文件页面监听拖放');
  assert.match(app, /openUploadDialog\(files\)/, '拖放的文件进入上传对话框');
  assert.match(app, /文件将保存到：\$\{uploadDestinationLabel\(\)\}/, '拖放提示明确目标目录');
  assert.match(app, /function uploadFolderPath\(\)[\s\S]*state\.user\?\.username/, '根目录上传自动落到个人文件夹');
  assert.match(app, /\$\('#filesResult'\) \|\| \$\('#pageContent'\)[\s\S]*getBoundingClientRect/, '虚线框按文件列表区域定位');
  assert.match(css, /\.upload-queue\{[^}]*max-height:[^}]*overflow-y:auto/, '文件较多时队列可上下滚动');
  assert.match(css, /\.page-drop-overlay\{[^}]*border:2px dashed/, '拖放虚线框覆盖整个文件列表区域');
});

test('文件路径地址栏使用反斜杠格式，根目录显示反斜杠', () => {
  const app = read('public/app.js');
  assert.match(app, /function normalizeFolderPath\(value\)/, '输入路径兼容反斜杠');
  assert.ok(app.includes("replace(/\\\\/g, '/')"), '反斜杠输入会归一化为内部路径分隔符');
  assert.match(app, /function formatFolderPath\(value\)/, '存在统一的路径显示格式');
  assert.ok(app.includes("normalized.split('/').join('\\\\')"), '子目录使用反斜杠连接');
  assert.ok(app.includes(": '\\\\';"), '根目录显示单个反斜杠');
  assert.match(app, /input\.value = formatFolderPath\(currentHistoryLabel\(\)\)/, '地址栏显示格式化后的当前路径');
  assert.match(app, /const value = parseFolderPath\(input\.value\)/, '地址栏输入会解析回内部路径');
});

test('新建文件夹路径使用反斜杠显示并提交内部路径', () => {
  const app = read('public/app.js');
  assert.ok(app.includes("formatFolderPath(parent).slice(1) + '\\\\'"), '父目录后缀使用反斜杠');
  assert.ok(app.includes("placeholder=\"例如：学习资料\\\\2026\""), '占位示例使用反斜杠');
  assert.ok(app.includes("支持使用“\\\\”创建多级文件夹"), '提示文案使用反斜杠');
  assert.match(app, /parseFolderPath\(event\.target\.elements\.path\.value\.trim\(\)\)/, '提交前转换回内部路径');
});

test('下载站只滚动文件列表，顶部工具栏和路径栏保持固定', () => {
  const app = read('public/app.js');
  const css = read('public/styles.css');
  assert.match(app, /class="catalog-results"><div id="catalogSummary"[\s\S]*?<div id="filesResult"><\/div><\/section>/);
  assert.match(css, /\.catalog-results\{[^}]*flex:1;min-height:0/);
  assert.match(css, /\.catalog-results>#filesResult\{[^}]*overflow:auto/);
  assert.doesNotMatch(css, /\.client-page\{overflow:auto/);
  assert.doesNotMatch(css, /\.catalog-results>#filesResult\{overflow:visible/);
});

// The confirmation dialog is one shared <dialog> with one shared submit button. A <dialog> dismissed
// with Esc fires `close` WITHOUT running closeDialog(), so if opening it does not set the button's
// action, the next open inherits whatever the previous one left behind. That is exactly how deleting
// a file silently ran the invite-deletion action and left the file in place.
// The file toolbar is rebuilt on every loadPage, so its listeners are delegated from #app instead of
// attached per branch. Attaching per branch is how the download site's search box ended up with no
// listener at all — the administrator's branch had one and the public branch did not.
test('搜索与文件夹筛选由 #app 委托，不随工具栏重建丢失', () => {
  const app = read('public/app.js');
  assert.match(app, /app\.addEventListener\('input'[\s\S]{0,120}searchFiles/, '搜索监听挂在 #app 上');
  assert.match(app, /app\.addEventListener\('change'[\s\S]{0,120}folderFilter/, '文件夹筛选也挂在 #app 上');
  // No branch may attach its own search listener again: that is the drift this replaced.
  const direct = (app.match(/\$\('#searchFiles'\)\.addEventListener/g) ?? []).length;
  assert.equal(direct, 0, `不应再逐个分支挂 #searchFiles 监听（发现 ${direct} 处）`);
  // Both surfaces must actually render the search box.
  assert.match(app, /function publicToolbarMarkup\(\)[\s\S]*?id="searchFiles"/, '下载站工具栏有搜索框');
  assert.match(app, /const toolbar = `<div class="file-toolbar">[\s\S]*?id="searchFiles"/, '管理端工具栏有搜索框');
});

test('确认框每次打开都必须显式声明意图', () => {
  const app = read('public/app.js');
  assert.match(app, /function confirmAction\(action, message\)/, '存在统一的 confirmAction()');
  // Opened in exactly one place, so no caller can forget to arm it.
  const opens = (app.match(/openDialog\('confirmDialog'\)/g) ?? []).length;
  assert.equal(opens, 1, `确认框应只在 confirmAction() 里打开一次，实际 ${opens} 处`);
  for (const action of ['confirm-delete', 'confirm-delete-selected-files', 'confirm-delete-users', 'confirm-delete-invites', 'confirm-delete-folder']) {
    assert.match(app, new RegExp(`confirmAction\\('${action}'`), `${action} 必须显式声明意图`);
  }
  // Deleting a file must name its own action rather than relying on a reset elsewhere.
  const deleteFile = /if \(action === 'delete-file'\)[\s\S]*?\n    \}/.exec(app)?.[0] ?? '';
  assert.ok(deleteFile.length > 0, "delete-file 分支存在");
  assert.match(deleteFile, /confirmAction\('confirm-delete'/, '删除文件必须自己声明 confirm-delete');
  // And a stale intent is cleared on every dismissal path.
  assert.match(app, /addEventListener\('close'/, '确认框关闭时复位动作');
});

test('顶部删除图标按选中文件切换动作，根目录无选择时给出准确提示', () => {
  const source = read('public/app.js');
  const markup = source.slice(source.indexOf('function folderDeleteMarkup()'), source.indexOf('function publicToolbarMarkup()'));
  const state = { files: [], selectedItems: new Map(), user: { id: 'owner', role: 'user' }, catalog: { path: '', children: [], files: [] } };
  const render = adminSurface => new Function('state', 'isAdmin', 'selectionEntries', 'currentFolderPath', 'getCatalogNode', 'countFiles', 'esc', 'icon', `${markup}; return folderDeleteMarkup()`)
    (state, adminSurface, () => [...state.selectedItems.values()], () => '', () => state.catalog, node => node.files.length, value => value, () => '');
  const html = (adminSurface = false) => render(adminSurface);
  assert.match(html(), /title="请先选择文件" disabled/);
  state.files = [{ id: 'own-file', ownerId: 'owner' }];
  state.selectedItems.set('file:own-file', { type: 'file', value: 'own-file' });
  assert.match(html(), /data-action="delete-selected-files"[^>]*title="删除选中的 1 个文件"/);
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

test('每个对外路由都写进了 project.md 的接口清单', () => {
  const app = read('server/app.mjs');
  const table = app.slice(app.indexOf('function allowedMethods'), app.indexOf('export async function createApp'));
  const routes = [...new Set([...table.matchAll(/'(\/api\/[A-Za-z0-9/_:.-]+)'/g)].map(match => match[1]))];
  assert.ok(routes.length > 15, `route table unexpectedly small: ${routes.length}`);
  const project = read('project.md');
  const undocumented = routes.filter(route => !project.includes(route));
  assert.deepEqual(undocumented, [], `这些路由没有写进 project.md：${undocumented.join(', ')}`);
});

// A patch applied as raw diff text once put a leading "+" into both shipped pages; the resulting
// text node renders as a stray character at the top of the page, and every existing assertion
// still passed. Fail on any such artifact in the files whose text becomes markup or CSS.
test('发布的标记文件中没有误入的 diff 标记行', () => {
  const files = [
    'public/index.html', 'public/admin.html', 'public/account.html', 'public/styles.css',
    'public/app.js', 'public/admin.js', 'public/account.js', 'public/login-envelope.js',
    'public/security-ui.js', 'public/catalog.js',
  ];
  for (const file of files) {
    for (const [index, line] of read(file).split('\n').entries()) {
      assert.ok(!/^\s*\+/.test(line), `${file}:${index + 1} 以 '+' 开头，像是误粘贴的 diff 标记`);
    }
  }
});
