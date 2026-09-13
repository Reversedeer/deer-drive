# DeerDrive · 下载站项目上下文

> 更新：2026-09-13。阶段：0.3.0 已部署生产；上传 400 故障已定位并修复源码（待重打包）；P1 全部完成；P2-6 全站 100 Mbit/s 总带宽封顶已实现；P3 除 P3-4 外全部修复。
> **源码状态：`server/` 含全部修复；发布包 `.release/deer-drive-0.3.0-security-upgrade-20260912.tar.gz` 仍为过期内容，禁止用于部署（按用户要求本次不重打包、不重算哈希）。**
> 本次新增：上传故障根因与证据、P1 修复记录、3 个真实服务端缺陷、全站带宽封顶、P3 清理、可复现测试结果。
> 测试现状：`app.test.mjs` 23/23、`security.test.mjs` 13/13、`catalog` 4/4、`theme` 2/2、`sidebar-resize` 3/3；事件日志验收 18 项通过。
> 本文件是唯一长期上下文入口；开始任务先读，完成后更新进度、测试结果及下一步。

> 2026-09-12 页面续修：下载站顶栏的“全部文件 / 我的文件”改为水平、垂直精确居中；公开文件列表恢复为统计文字在外、单层圆角行列表，根目录不再重复显示“全部文件”，侧栏不再重复显示同一统计。文件夹/文件行收紧到约 76px。根据最新反馈，前台改为固定顶栏与页尾，只有中间页面区跟随滚动；文件列表自身仍不设独立滚动，后台布局保持原样。仅涉及 `public/app.js`、`public/styles.css`。已在唯一测试站 `127.0.0.1:3100` 验收：桌面滚动后顶栏保持 0–70px、页尾保持视口底部，中间 `.client-page.scrollTop=842`，而窗口与 `#filesResult` 均为 0；768px 宽同样固定且无横向溢出，临时视口已恢复。

> 2026-09-13 日志续修：请求上下文会从仍有效且启用的前台/后台会话只读识别用户名，按同源 Referer 选择页面对应 Cookie；脚本、样式、图标及 `/api/status` 等启动请求会归属触发页面的用户，正式 API 认证结果仍会覆盖该标签，授权逻辑不变。操作记录与请求日志新增用户下拉筛选（位于刷新左侧）和固定每页 100 条分页；分页使用最大日志 ID 快照，避免查看请求日志本身插入新记录造成跨页重复或遗漏，刷新/切换用户会重建快照。`app.test.mjs` 22/22、事件日志检查 17 项、语法与 diff 检查通过；`127.0.0.1:3100` 浏览器实测两页筛选、100 条翻页、资源归属和刷新通过，未访问生产站。独立只读审查无阻断问题。

> 2026-09-13 日志身份、IP 与毫秒精度修正：操作记录和请求日志显示到三位毫秒；请求日志新增“客户端 IP”和“代理 / 对端 IP”，前者只接受 `clientIP()` 已验证的直连地址或受信反代覆盖的单个 `X-Real-IP`，后者保存实际 socket 对端。登录挑战、登录、初始化和 MFA 在验证完成前强制保持“未登录”；成功登录由验证后的账号覆盖用户名，失败会话认证也会清空旧 Cookie 带来的预归属，修复 `test1` 登录被写成 `deer`。VPN 不传递原始地址时，服务端只能得到 VPN 出口，无法还原 VPN 前公网 IP。数据库 `request_logs` 自动迁移 `peerIp` 字段。用户要求后由主 Agent 直接完成，已立即停止探索代理，未做独立审查；`app.test.mjs` 23/23、`security.test.mjs` 13/13、事件日志 18 项和语法检查通过，`127.0.0.1:3100` 浏览器确认毫秒与双 IP 列。

> 2026-09-13 文件删除入口调整：下载站与管理站的文件行不再直接显示删除按钮；有文件管理权限的用户只能在“文件详情”的下载器链接操作行看到“删除文件”，按钮紧随“撤销链接”并保持同一行，确认删除后详情弹窗会一并关闭。两站复用 `public/app.js` 同一实现，未修改删除权限与服务端接口。主 Agent 直接完成，未使用子代理或独立审查；`node --check public/app.js` 通过，`127.0.0.1:3100` 浏览器实测管理站 21 行、下载站 11 行均无删除按钮，两个详情弹窗各显示 1 个删除入口；“撤销链接”与“删除文件”顶部坐标完全一致（差值 0px），未执行真实删除。

> 2026-09-13 删除按钮居右（承接上一条）：上一条只做到“同行”，本轮补完“删除按钮居右对齐”。在 `.link-actions` 有管理权限时附加 `.link-actions-managed`，删除按钮附加 `.link-delete`，由 CSS `.link-actions-managed .link-delete{margin-left:auto}` 在同一 flex 行内把它推到最右，与可逆的“生成临时链接 / 撤销链接”在视觉上分开；窄屏（≤520px）行内换行时加 `row-gap`，删除按钮独占一行并保持右对齐。权限与服务端接口未改动：无管理权限时既不渲染按钮也不加容器类。仅改 `public/app.js`、`public/styles.css`。主 Agent 直接完成，未使用子代理或独立审查；`node --check` 通过，另用 `vm` 渲染 `fileInfo()` 断言 10 项（同行、源码顺序、右对齐类存在、无权限不渲染、CSS 契约），`app.test.mjs` 23/23 等全套通过。**未做真实浏览器验收**，未执行真实删除。

---

# 交接说明（给下一位维护者 / Codex）

本节是接手入口，其余章节是历史与细节。**先读本节，再按需下钻。**

## 0. 一分钟现状

- 项目：自研文件下载站 DeerDrive。Node.js 24 + 原生 HTTP + `node:sqlite`，无框架、无构建步骤。运行时依赖仅 `zod`、`busboy`。
- 仓库：`main`，远程 `main` → `https://github.com/Reversedeer/deer-drive.git`（**远程名是 `main`，不是 `origin`**）。
- 工作区**完全干净**，最新提交 `add8c21`，**本地领先远程 5 个提交，尚未 push**。
- 生产：0.3.0 已部署在 1Panel 主节点，`https://download.reversedeer.com`，ossfs 挂载 OSS 到 `/app/data/files`。
- 上一位维护者的收尾：修好了生产上传 400 故障、拆分了日志、实现了全站带宽封顶与日志落盘、统一了前后台布局。

## 1. 复现环境（重要，先看这里）

- 本机 Node **v24.18.0**，符合 `engines: >=24.14.0 <25`。
- **不要直接跑 `npm test`**：`node --test` 会为每个测试文件派生进程，在受限沙箱下 spawn 会被拒绝并报 `EPERM`。
  逐个文件直接执行等价且不派生进程，请用这个方式：

  ```sh
  node tests/app.test.mjs            # 21/21
  node tests/security.test.mjs       # 12 通过 / 0 失败 / 1 条件跳过
  node tests/catalog.test.mjs        # 4/4
  node tests/theme.test.mjs          # 2/2
  node tests/sidebar-resize.test.mjs # 3/3（注意：该文件未入库，见第 4 节）
  node tests/event-log-check.mjs     # 17 项断言，PASS（未入库）
  node tests/transfer-benchmark.mjs  # 约 64 秒，8 连接合计 ≈256 KiB/s
  node tests/large-file.mjs          # 256 MiB 流式上传下载 + SHA-256
  ```

- `git commit` 若要签名会失败：本机启用了 SSH 签名（`commit.gpgsign=true`、`gpg.format=ssh`），
  而 `ssh-keygen` 在沙箱下无法创建命名管道（`couldn't create signal pipe, Win32 error 5`）。
  上一位维护者用一次性参数绕过：`git -c commit.gpgsign=false commit ...`（**不改动全局或仓库配置**）。
  若需签名提交，请在普通终端执行 `git commit --amend --no-edit -S`。

## 2. 本轮（上一位维护者）改了什么

按时间倒序，均已提交：

| 提交 | 内容 |
| --- | --- |
| `add8c21` | 文档：记录「新增测试文件不会入库」这一约定 |
| `97e7663` | 顶栏标签垂直居中；搜索/上传移出文件列表卡片回到标题行；**侧栏可拖动改宽** |
| `396fbd2` | 前台范围切换回到顶栏、去掉侧栏「管理后台」链接 |
| `d775a8e` | 前后台统一布局；修「文件管理」列表无法滑动；**日志按天落盘 + 每 7 天 tar.gz 归档** |
| `76fd035` | **拆分为两本日志**（操作记录 / 请求日志）；修后台长表格无法滑动 |
| `48d7c5a` | 全站 100 Mbit/s 总带宽封顶；P3 清理（CSS 去重、图标裁剪、转义、CSRF、theme-color 等） |

### 2.1 修复的三个真实服务端缺陷（不是测试问题）

1. **认证失败无法跨来源锁定账号**（`server/security.mjs`）。
   `AuthBudget` 的桶键 `ip:${ip}` 与 `pair:${ip}:${account}` **都按来源 IP 划分**，
   `pair:` 与 `ip:` 完全重复，攻击者轮换 IP 即可绕过账号锁定，而文档一直声称存在账号维度限制。
   已补**与来源无关**的 `account:` 桶（阈值 10；`ip:`/`pair:` 维持 5）。
2. **改密时对同一 Cookie 名下发两个冲突的会话值**（`POST /api/password`）。
   原实现先删除该账号**全部**会话（含当前会话）再新建，而 `authenticate()` 已为该响应追加过续期 Cookie，
   实测响应含 **5 个 `Set-Cookie`**，其中 `deer_admin_session` 出现两次且取值不同。
   按 RFC 6265 客户端只保留第一个，于是浏览器持有已被删除的会话，下一次请求即 401。
   已改为**在原会话上就地轮换**（只吊销其他会话）。
3. **`REAUTH_MS` 不可注入**，导致「二次验证过期」无法测试（会话 60 分钟、二次验证 24 小时，
   同进程内一个时钟无法分开验证）。已按 `linkTtlMs` 的既有做法新增 `reauthMs` 选项（仅测试用）。

### 2.2 生产上传 400 故障（已定位并修源码）

**根因**：发布包 `server/app.mjs` 把 Busboy 的 `parts` 上限设为 1。`parts` 限制的是**数据部分个数**，
浏览器一个 `FormData` 恰好用满这 1 个配额，Busboy 触发 `partsLimit`，代码把该事件标记为畸形，最终返回
`400 上传中断或文件大小不匹配`；**字节其实已完整收完**，与文件大小、网络、OSS 都无关。

```js
// 修复前
Busboy({ headers: req.headers, limits: { files: 1, fields: 0, parts: 1, fileSize: size } });
// 修复后（当前源码）
Busboy({ headers: req.headers, limits: { files: 1, fields: 0, parts: 2, fileSize: size + 1 } });
```

生产侧只需改宿主机 `server/app.mjs`（**不是 `public/app.js`**），然后
`docker compose build deer-drive && docker compose up -d deer-drive`——`Dockerfile` 在构建时
`COPY server`，只 `up -d` 不生效。详见 `UPGRADE-0.3.0.md` 第十二节。

## 3. 未完成 / 待办（按优先级）

| # | 事项 | 说明 |
| --- | --- | --- |
| P0 | **重新打包 0.3.0 并重算 SHA-256** | 现有发布包已过期且含上传缺陷；需同步更新 `UPGRADE-0.3.0.md` 第三节与 `.sha256.txt`。用户明确要求**留待下次**，故未做 |
| P0 | **push 到远程** | 本地领先 5 个提交。`git push main HEAD:main` |
| P1 | **补浏览器验收** | 见第 6 节，这是当前最大的验证缺口 |
| P2 | P3-4 前台分页 | 前台仍以 `pageSize=500` 循环拉取全部可见文件，文件量大时放大请求与内存 |
| P2 | P3-16 清理死 CSS | `.catalog-rail`、`.rail-bottom`、`.catalog-layout`、`.site-header`（除登录页）、`.client-nav` 的旧桌面规则已无宿主；删除需配浏览器验收 |
| P3 | 服务器侧人工项 | 核实 `TRUSTED_PROXIES` 与管理员出口 IP；合并 OpenResty 认证限流；收紧 XFF/`Connection`；HSTS 加 `always` |

## 4. 工作约定与陷阱（务必先读）

1. **`tests/` 被 `.gitignore` 忽略**（用户明确要求保留该规则）。
   后果：**新增测试文件不会入库**。仓库里只有 9 个更早被跟踪的文件（`git ls-files tests/`）；
   `tests/event-log-check.mjs` 与 `tests/sidebar-resize.test.mjs` **只在本地磁盘**。
   这带来一个真实风险：**从仓库 clone 后跑测试，`event-log.mjs` 与 `sidebar-resize.js` 两个新模块没有对应的自动化测试**。
   若要入库新测试，需显式 `git add -f`；这是刻意选择，**不要误判为漏提交**，改动前先与用户确认。
2. **`data/` 含真实密钥**：`rsa-private.pem`、`mfa-key`、SQLite、上传文件。`.gitignore` 已兜底
   （`*.pem`、`mfa-key`、`*.sqlite*` 等），但**任何提交前都要核对** `git diff --cached --name-only`。
   正式的本地实例数据在 `data/`，测试全部使用操作系统临时目录。
3. **单进程单实例**：账号限速与全站带宽封顶都是进程内状态，**不可启用 cluster 或多副本**。
4. **`X-Deer-Surface` 是客户端自述、可伪造**，安全边界只在服务端。文档不要写「前后台隔离」。
5. 本机是 Windows + PowerShell：`npm` 用 `npm.cmd` 也可，但 Node 命令直接 `node` 即可。
6. 编辑 `.md` 时曾多次遇到 `ReplaceFileW EIO` 偶发失败，重试或改用脚本重写即可。

## 5. 关键设计约束（改代码前请确认没破坏）

- 上传必须 `multipart/form-data` + `X-File-Size` 声明，服务端核验实际字节，失败不发布；物理名只用 UUID。
- 上传落盘走 `rename`，**`EXDEV` 时回退 `copyFile`**（ossfs 跨设备），失败/取消要清理两端。
- 日志分两处：`logs` 表只放**关键操作白名单**（`OPERATION_ACTIONS`），`request_logs` 表放**全部请求**；
  两者同时按天写入 `data/logs/YYYY-MM-DD.log`，早于 7 天保留窗口的日期打包为
  `data/logs/archive/*.tar.gz`（自带最小 ustar 写入器，无新增依赖）。
- 日期按 **UTC** 划分；当天即使无事件也要有文件。
- 生产启动有强制自检：缺 `COOKIE_SECURE=true`、HTTPS `PUBLIC_ORIGIN`、`TRUSTED_PROXIES`
  或管理员网络配置（或 `ADMIN_ACCESS_MODE=mfa-only`）会**拒绝启动**。

## 6. 验证边界（不得外推）

上一位维护者**已做**：全部 `server/` 与 `public/` 脚本 `node --check`；逐个直接执行五套测试；
两个验收脚本实跑；用 `vm` 抽取 `shell()` 渲染并断言 16 项结构；CSS 括号配平核对（576/576）。

**未做，请接手后补**：

- **真实浏览器验收**。以下都只有静态检查或单元测试，未经视觉确认：
  前后台统一布局后的间距与对齐、侧栏拖动改宽的实际手感与持久化、
  顶栏标签是否居中、长表格（操作记录 / 请求日志 / 文件管理）滚动行为、
  下载站目录大纲在侧栏内的呈现、移动端（≤768px）表现。
- `npm test` 未整体跑过（沙箱 `EPERM`，见第 1 节）。
- Docker 构建、OpenResty 语法与限流、任何服务器操作。
- **ossfs 路径未实测**：上传经临时文件 `rename`（失败回退 `copyFile`）这段在真实 OSS 挂载上的行为仍未经生产验证。

## 7. 建议的接手顺序

1. 先按第 1 节逐个跑测试，确认基线（应为 21 / 12+1skip / 4 / 2 / 3 / PASS）。
2. 起本地实例（`npm start`，前台 `http://127.0.0.1:3100/`、后台 `/admin/`），按第 6 节清单做一次浏览器验收。
3. 补 P3-4 前台分页，或先做 P2 的死 CSS 清理（配浏览器验收）。
4. 用户确认后再重新打包 0.3.0 并 push。
5. **每轮结束更新本文件**：进度、测试结果、下一步。

---

# 历史与细节


## 当前有效需求

- 完全自研下载站，不使用 SFTPGo，不使用 PHP。原 SFTPGo 方案已废弃。
- 自定义 Web、上传下载、管理后台、添加用户、权限控制、断点续传、多线程下载、用户合计限速。
- 部署已实际发生：0.3.0 运行在 1Panel 主节点，域名 `https://download.reversedeer.com` 已启用 HTTPS。
  当前部署事项见开头「交接说明」第 3 节（发布包待重打包、本地提交待 push）。
- ~~当前任务遵循用户随请求提供的 AGENTS.md：代码位置未知时使用 luna_scout，重要改动完成后使用 luna_critic~~
  已失效：用户其后明确要求不使用子代理，由主 Agent 直接完成实现与测试。
- 减少解释，直接交付；持续维护本文件，不另建重复上下文文档。
- 前台与后台使用独立地址、页面和入口脚本。前后台会话使用独立的 `deer_session` 与 `deer_admin_session` Cookie，均为空闲 1 小时过期并在每次请求后滑动续期。
- 前后台已统一为同一套「侧栏 + 顶栏 + 页面区」外壳（见后文），差别只在数据与导航内容。

## 技术与产品决策

- Node.js 24（本机 v24.18.0）原生 HTTP、node:sqlite、原生 JavaScript/CSS。无前端框架、无构建步骤、无 CDN。
  **运行时依赖有两个**：`zod`（校验）与 `busboy`（multipart 解析）；另有 `@fontsource-variable/manrope`、
  `@tabler/icons` 两个**开发**依赖，仅用于生成本地字体与图标。
- 单进程单实例。SQLite EXCLUSIVE 操作系统锁阻止多个服务共用数据，崩溃自动释放，不使用 PID 锁文件；用户限速队列按用户 ID 和上传/下载方向共享，不能通过多个登录会话、文件或 Range 连接放大。
- SQLite 存账号、会话、文件元数据、临时链接和日志。文件以 UUID 命名不可变存储；原始文件名不参与磁盘路径。
- 前台 `/`：顶部导航、目录筛选、资源列表，保留全部文件、我的文件、上传下载、权限切换和个人账号设置；公开文件使用 `public` API 值，数据库兼容保留历史 `shared` 值。
- 后台 `/admin/`：独立 HTML 与管理员登录页、侧栏、运行概览、文件管理、用户管理和操作记录。`/admin`、`/admin.html` 308 跳转到 `/admin/`。普通账号不能登录后台，也不能调用后台会话与管理 API。
- 账号与会话数据复用，不另建一套后台账号库；管理员已有有效会话时可以直接打开后台。地址分离不等于独立域名或两个服务进程。前台不加载 `admin.js` 或用户编辑表单，后台入口由服务端角色权限保护。
- UI 使用银灰与森林绿，提供默认跟随系统及可手动切换的深浅色；Manrope 本地字体搭配系统中文字体，Tabler 图标，保留已有鹿形品牌标志。无运行时 CDN。
- 默认登录访问，不开放注册。管理员管理所有文件/用户；普通用户拥有上传、下载、删除自己文件和切换自己文件权限的能力。
- private 为上传者和管理员可见；shared 为所有登录用户可见。文件夹以路径元数据保存，前端按 `/` 构造层级目录，不映射宿主目录。
- 下载器链接有效 30 分钟，是文件级临时 bearer 凭据；持有人无需登录可下载指定文件，速度计入签发账号。UI 明示这一点，可撤销；账号禁用、改密、角色变化时链接失效。
- 原文件不能覆盖；同名文件可对应不同记录，以 UUID + SHA-256 ETag 防止续传混合版本。
- 默认单文件最大 2 GiB、保留磁盘 512 MiB；新用户下载 5 MiB/s、上传不限速、配额 10 GiB、并发 8，可在后台修改。首个管理员无速率及账号配额限制。
- 不在本轮实现：支付、在线预览/转码、分片续传上传、多节点。
  （原文此处还列了「MFA」，**已过期**：管理员 TOTP 已实现并在生产强制，见 `server/security.mjs` 与
  `deploy/security.md`；`createApp` 的 `requireMfa:false` 仅用于隔离测试。）
  浏览器普通下载不承诺自动多线程；下载器可并行发起 Range 请求。

## 已确认服务器背景

用户确认当前 1Panel 主节点就是目标服务器，已修正此前 Debian 描述。

| 项目 | 已知状态 |
| --- | --- |
| 系统 | Ubuntu 24.04.4 LTS，x86_64，内核 6.8.0-111-generic |
| CPU / 内存 | 2 核；用户称 4 GB，面板显示 3.42 GB，查看时已用约 929.5 MB |
| 带宽 | 用户称 200M，暂按 200 Mbps；理论 25 MB/s ≈ 23.84 MiB/s，未实测 |
| 磁盘 | 总计 39.01 GB、已用 9.32 GB，差额约 29.69 GB；挂载和可分配空间待核验 |
| 域名 | reversedeer.com；**`download.reversedeer.com` 已配置并上线 HTTPS**（早期「尚未配置」的说法已过期） |
| 面板 | https://console.reversedeer.com/，1Panel 社区版 v2.1.13，主节点 Deer |
| 容器 | 5 个运行中：Vaultwarden、RustDesk、OpenResty、frps、Redis |
| 网站 | 面板显示 4 个，具体路由、网络和证书未取得 |
| 部署原则 | 复用 Docker、1Panel/OpenResty；应用端口仅内部访问；不改变其他业务 |

浏览器读取曾反复超时，后来成功读取概览和容器列表。没有创建远程容器、文件、账号或修改配置。

## 目录与接口

| 文件 | 职责 |
| --- | --- |
| server/index.mjs | 启动、环境变量、退出 |
| server/app.mjs | 路由、权限、文件流、Range、账号管理 |
| server/db.mjs | SQLite、密码 scrypt、令牌摘要 |
| server/rate-limit.mjs | 用户维度共享带宽队列 |
| public/index.html / client.js | 前台独立文档与启动入口，不包含用户编辑表单 |
| public/admin.html / admin.js | 后台独立文档、管理员页面与用户表单代码 |
| public/app.js | 共用登录、文件传输、对话框与页面基础逻辑 |
| public/styles.css / theme.js | 统一设计变量、独立页面布局、深浅主题与响应式样式 |
| public/icons.svg / web.ico / fonts/ / licenses/ | 本地图标、站点图标、字体及其许可证 |
| scripts/build-assets.mjs / deer-mark.svg | 从锁定依赖构建本地静态资源，保留品牌标志 |
| tests/app.test.mjs | 使用临时目录的真实 HTTP 集成测试（当前唯一与源码契约一致的测试） |
| tests/security.test.mjs | 安全测试，**已失效**（无 Origin、明文登录、旧角色），待修 |
| tests/transfer-benchmark.mjs | 64 秒、8 连接合计限速验收 |
| tests/large-file.mjs | 256 MiB 流式上传下载及哈希校验 |
| tests/browser-fixture.mjs | 独立 .qa 临时账号/文件用于浏览器验证，非正式初始化 |
| Dockerfile / compose.yaml / .env.example | 后续容器部署文件，仅本地准备，尚未构建或远程使用 |
| deploy/openresty.conf.example | 后续新建 HTTPS 网站的代理片段，待核验网络后使用 |
| data/ | 正式本地运行数据，禁止提交；首次启动生成 setup-token |

写接口带 `X-CSRF-Token`（该会话的独立 token，来自 challenge 响应或 `/api/me`），并同时校验精确 Origin 与 Host；不再使用 `X-Requested-With`。会话 Cookie 为 HttpOnly、SameSite=Strict，空闲 1 小时滑动续期。HTTPS 部署设置 COOKIE_SECURE=true 和 PUBLIC_ORIGIN。

- GET /api/health：Docker 健康探针，无需认证，不暴露受保护状态。
- GET /api/status；POST /api/setup：校验初始化令牌，一次性创建管理员。
- GET /api/auth/challenge：发放一次性登录 challenge（60 秒、绑定来源 IP），返回 RSA 公钥、nonce、timestamp 与 csrfToken。
- POST /api/login、POST /api/admin/login：接收 RSA+AES-GCM 加密信封，不接受明文；管理员强制 TOTP。
- POST /api/auth/mfa：完成认证器绑定或校验动态码；POST /api/admin/reauth：管理员重新验证（密码 + 新动态码），换取 24 小时二次验证有效期。
- POST /api/logout、POST /api/sessions/revoke-all、GET /api/me、POST /api/password。
- GET /api/admin/session：校验管理员角色后返回当前账号信息。
- GET /api/files?scope=all|mine&q=&page=0&pageSize=200&sort=&direction=：可见文件分页，返回 files、total、hasMore；page 从 0 开始，pageSize 为 1–500（默认 200），每页沿用相同权限与搜索条件。`scope=shared` 已删除。
- POST /api/files?name=&folder=&visibility=public|private：multipart/form-data 单文件流，默认 public，必须带 `X-File-Size` 声明字节数，服务端核验实际字节，失败不发布。
- GET/HEAD /api/files/:id/download：登录下载，单区间 Range、206/416、ETag、If-Range、If-None-Match。
- PATCH /api/files/:id/visibility：文件所有者或管理员切换 public/private；DELETE /api/files/:id：删除；传输中返回 409。
- DELETE /api/admin/users：管理员批量删除用户及其文件、会话和临时链接，`{ids:[...]}`，始终保护当前管理员和最后一个启用管理员。
- POST /api/files/:id/link、DELETE /api/files/:id/links：生成/撤销链接；GET/HEAD /d/:token 下载。
- GET/POST /api/admin/users、PATCH /api/admin/users/:id：用户管理；保护最后一个启用管理员。
- GET /api/admin/stats、GET /api/admin/logs：统计及最近 200 条**关键操作**（`logs` 表）。
- GET /api/admin/requests?limit=：最近 N 条**全部 HTTP 请求**（`request_logs` 表，默认 500、上限 2000），返回 requests、total、limit。

## 本地运行与验收

需要 Node.js 24.14+（24 系列），无额外依赖。

    npm.cmd start

前台 http://127.0.0.1:3100/；后台 http://127.0.0.1:3100/admin/，只监听本机。
全新数据目录的首次初始化在后台完成：打开 data/setup-token，将令牌填入后台初始化页，自选管理员用户名和至少 12 位密码。没有默认密码，初始化成功后令牌文件删除。当前本地 data 已完成初始化，应使用已有账号登录，不能重置用户数据。

    npm.cmd test

`node --test` 会为每个测试文件派生进程；当前受限沙箱下 spawn 被拒绝（`EPERM`）。改为**逐文件直接执行**即可运行，结果见下文「本轮测试结果」。
全部 `server/` 与 `public/` 脚本 `node --check` 语法检查通过。
现成静态资源已随项目保存，运行仍无需安装依赖。修改图标/字体资源时运行 `npm.cmd ci` 和 `npm.cmd run build:assets`；两个 npm 开发依赖版本固定在 package-lock.json。
环境变量：HOST（127.0.0.1）、PORT（3100）、DATA_DIR（data）、MAX_FILE_BYTES、MIN_FREE_BYTES、COOKIE_SECURE、PUBLIC_ORIGIN、ADMIN_ORIGIN、TRUSTED_PROXIES、ADMIN_ALLOWED_IPS、ADMIN_ACCESS_MODE、GLOBAL_DOWNLOAD_RATE（默认 12500000 = 100 Mbit/s，0 关闭）、GLOBAL_UPLOAD_RATE（默认 0）、REQUEST_LOG_LIMIT（默认 50000，0 关闭请求日志）。
禁止把密码、令牌和私钥保存到本文件。

| 阶段 | 状态 |
| --- | --- |
| 自研范围、接口和后端 | 已实现 |
| 接口测试 | 已修并可运行：`app.test.mjs` 21/21、`security.test.mjs` 12 通过/1 条件跳过、`theme` 2/2（详见「本轮测试结果」） |
| 前端 | 已实现；本轮未做浏览器验收，不声称渲染结果 |
| 边界、大文件、持续限速 | **本轮已实跑复现**：256 MiB 哈希一致；64.04 秒 8 连接合计 255.84 KiB/s |
| 本地 UI 验收 | 历史完成（1440/390 像素）；本轮未复验 |
| Docker/代理文件 | 已准备；本机没有 Docker，未构建镜像或运行容器 |
| 服务器部署 | 0.3.0 已部署；生产上传 400 故障已定位，修复源码待重新构建镜像并实测 |

## 2026-09-12 生产上传 400 故障：根因、证据与修复

用户报告：用 `.release/deer-drive-0.3.0-security-upgrade-20260912` 部署到生产后，上传文件报 `上传中断或文件大小不匹配`。

### 根因

发布包 `server/app.mjs:386` 把 Busboy 的 `parts` 上限设为 1。`parts` 限制的是**数据部分个数**，浏览器一个 `FormData` 恰好用满这 1 个配额，Busboy 随即触发 `partsLimit`，而 `app.mjs:396` 将其标记为畸形：

    parser.on('partsLimit', () => { malformed = true; });

最终在发布包 `app.mjs:414` 判定失败，抛出用户看到的 400：

    if (malformed || source.truncated || bytes !== size || stream.signal.aborted) fail(400, '上传中断或文件大小不匹配');

与文件大小、网络、ossfs/OSS 均无关；字节其实已完整收完。

### 实测证据（本机复现，非推断）

用相同 multipart 报文分别驱动两套 limits：

| 组 | limits | 观察 | 判定 |
| --- | --- | --- | --- |
| A 发布包 | `parts:1, fileSize:size` | `bytes:66567`（**等于声明值**）、`truncated:false`、`malformed:true`，事件 `[partsLimit]` | 失败 400 |
| B 修复后 | `parts:2, fileSize:size+1` | `bytes:66567`、`truncated:false`、`malformed:false`，无事件 | 成功 201 |

再用真实 `createApp` 做进程内完整上传（FormData + `X-File-Size` + CSRF + Origin，与 `public/app.js` 一致）：

- `setup` → 201；`65 B` → 201；`66567 B`（跨多个 16 KiB 服务端分块）→ 201；`0 B` → 201
- `data/tmp` 残留 0 个；`data/files` 落盘 3 个

### 修复

`server/app.mjs:393`（本地源码已包含，**发布包缺失**）：

    // 修复前
    Busboy({ headers: req.headers, limits: { files: 1, fields: 0, parts: 1, fileSize: size } });
    // 修复后
    Busboy({ headers: req.headers, limits: { files: 1, fields: 0, parts: 2, fileSize: size + 1 } });

- `parts: 1 → 2`：根因修复，消除误报的 `partsLimit`。
- `fileSize: size → size + 1`：次要。原值使 Busboy 静默截断超限上报，再由 `app.mjs:405` 报 413；改后由 `app.mjs:414` 明确报 400。不影响正常文件。

### 生产部署步骤

宿主机只需改 `server/app.mjs`（**不是 `public/app.js`**），但必须重建镜像——`Dockerfile:6` 在构建时 `COPY server`，仅 `up -d` 不生效：

    cd /opt/deer-drive
    docker compose build deer-drive && docker compose up -d deer-drive
    docker compose logs --tail=50 deer-drive

不需要改动：compose、.env、数据卷、OSS 挂载、OpenResty；无需 `npm ci`；无数据库迁移。

### 验证边界

集成验证跑在本机文件系统上，**未覆盖 ossfs**。上传经临时文件 `rename`（失败回退 `copyFile`）这段在真实 OSS 挂载上的行为仍未实测。

### 源码与发布包已偏离（两条）

`server/app.mjs` 与发布包的全部差异只有 2 处，均在本地源码中已存在：

1. 上述 Busboy limits（本次生产故障根因）。
2. `authenticate()`：普通用户会话访问后台时返回 403 而非 401，消除会话存在性探测。发布包仍为 `if (!token) fail(401, '请先登录');`。

`tests/app.test.mjs` 的 mtime（00:31）晚于发布包（00:24），其断言正对应这两处修复。**结论：`.release/deer-drive-0.3.0-security-upgrade-20260912.tar.gz`（SHA-256 `59BF3BB6…`）已过期，重新部署前必须重新打包并重算哈希。**


## 已知问题清单（2026-09-12 核查）

严重度：P0 阻断部署或生产功能；P1 破坏验证能力或安全契约；P2 一致性/维护性；P3 体验与整洁。
状态：待修 / 已修（仅指本地源码）。

### P0

| # | 问题 | 证据 | 状态 |
| --- | --- | --- | --- |
| P0-1 | 发布包缺少上传修复，部署即导致全部上传 400 | 发布包 `app.mjs:386` 为 `parts:1`；实测 A 组失败 / B 组成功 | 源码已修；**已写入 `UPGRADE-0.3.0.md` 第十二节**，发布包待重打包 |
| P0-2 | 发布包缺少后台鉴权返回码修复，普通用户会话可被探测 | 发布包 `app.mjs:243` 直接 `fail(401)` | 源码已修；**已写入 `UPGRADE-0.3.0.md` 第十二节**，发布包待重打包 |
| P0-3 | `UPGRADE-0.3.0.md` 记录的部署包哈希对应过期内容 | `project.md` 与 `UPGRADE-0.3.0.md` 均引用 `59BF3BB6…` / `DA836DA8…` | **已加显著警告**，重打包时替换（用户已明确本次不做） |

### P1

| # | 问题 | 证据 | 状态 |
| --- | --- | --- | --- |
| P1-1 | `tests/security.test.mjs` 已失效：不发 `Origin`，非 GET/HEAD 一律 403 | `security.test.mjs:88` 无 Origin；`app.mjs:536-540` 强制校验。`:100` setup 断言 202 | **已修**（同时发现 setup token 短于 20 字符被 schema 拒绝，见下） |
| P1-2 | 同文件仍用明文 JSON 登录与已删除的 `downloader` 角色 | `security.test.mjs:100` / `:114`；契约见 `validation.mjs:28-31`、`:7` | **已修**（改为加密信封，角色改 `user`） |
| P1-3 | `transfer-benchmark.mjs`、`large-file.mjs`、`browser-fixture.mjs` 全部失效 | 各自的 setup 无 Origin；上传用 `application/octet-stream`（现要求 multipart，`app.mjs:367`）且未带 `X-File-Size`（`app.mjs:373`） | **已修**（新增共用 `tests/script-session.mjs`） |
| P1-4 | 失效测试使「限速/大文件」验收结论无法复现 | `npm run test:transfer` / `test:large` 当前必然失败 | **已修**：两脚本已实跑通过（见下） |
| P1-5 | `app.test.mjs` 未覆盖若干已实现端点 | 缺 `PATCH /files/:id/visibility`、`/api/sessions/revoke-all`、批量 `DELETE /api/admin/users`、`/api/health`、`/api/status` 的 siteName、`attackRisk` 审计、静态资源清单 | **已补 4 项测试**（16 → 20） |
| P1-6 | `deploy/security.md` 的二次验证范围与实现不符 | 文档称改密/用户管理/文件删除/链接需二次验证；实际 `requireRecentAuth` 仅在批量删除用户处调用（`app.mjs:750`） | **已修文档**，并把 `reauthMs` 改为可注入以便测试 |
| P1-7 | 前端 `X-Deer-Surface` 为客户端自述，安全边界完全依赖服务端 | `public/app.js:69`；后端 `/api/admin/*` 有角色校验，但该头可伪造 | **已修文档**：不再表述为「前后台隔离」 |

### 2026-09-12 修复 P1 时发现的三个真实代码缺陷（非测试问题）

修好失效测试后，暴露出三处服务端行为缺陷，均已修复并补测试：

1. **认证失败无法跨来源锁定账号**（`server/security.mjs`）。
   `AuthBudget.run` 的桶键为 `ip:${ip}` 与 `pair:${ip}:${account}`——**两者都按来源 IP 划分**，
   因此 `pair:` 与 `ip:` 完全重复，攻击者轮换来源 IP 即可绕过账号锁定，
   而 `deploy/security.md` 一直声称「账号维度限制会临时阻止遭攻击账号登录」。
   现补上与来源无关的 `account:` 桶（阈值 10 次，`ip:`/`pair:` 维持 5 次），计数器与 60 秒窗口共用。

2. **改密时对同一 Cookie 名下发两个互相冲突的会话值**（`server/app.mjs` `POST /api/password`）。
   原实现先 `DELETE FROM sessions WHERE userId=?`（连同当前会话一起删除），
   再 `loginSession(...)` 追加一个新的会话 Cookie；而此前 `authenticate()` 已经为该响应追加过一次
   滑动续期 Cookie。实测该响应包含 **5 个 `Set-Cookie`**，其中 `deer_admin_session` 出现两次且取值不同：

       deer_admin_session=HqQBAm…   ← 已被删除的旧会话（authenticate 的续期）
       deer_admin_session=dbBkHS4T… ← 真正的新会话

   RFC 6265 下客户端对同名 Cookie 只保留**第一个**，因此浏览器与测试客户端都会持有已删除的会话，
   下一次请求即 401——`project.md` 旧文所述「改密后当前会话保持可用」实际不成立。
   现改为在原会话上就地轮换：仅吊销**其他**会话（`DELETE ... AND token<>?`）、下载链接与可信凭据，
   更新 CSRF 与有效期，不再下发第二个同名 Cookie。

3. **`REAUTH_MS` 不可注入导致二次验证过期无法被测试**（`server/app.mjs`）。
   会话 60 分钟过期、二次验证 24 小时过期，二者无法在同一进程内用一个时钟分开验证。
   现按 `linkTtlMs` 的既有做法新增 `reauthMs` 选项（上限仍为 24 小时），仅用于测试收敛窗口。

### 本轮测试结果（可复现）

沙箱内 `node --test` 会因派生进程被拒（`EPERM`）而无法启动，改为**逐文件直接执行**（等价且不派生进程）：

    node tests/app.test.mjs        # 20 / 20 通过（原 16，新增 4）
    node tests/security.test.mjs   # 12 通过 / 0 失败 / 1 条件跳过
    node tests/catalog.test.mjs    # 4 / 4 通过
    node tests/theme.test.mjs      # 1 / 1 通过
    node tests/large-file.mjs      # 256 MiB 上传下载，SHA-256 一致
    node tests/transfer-benchmark.mjs  # 64.04 秒，8 连接合计 255.84 KiB/s（限 256）

- `security.test.mjs` 的 1 项条件跳过：「离线 `reset-mfa.mjs`」需要派生独立进程，沙箱返回 `EPERM`；
  该项在可派生的正常环境会自动执行，不再伪装成通过。
- 原两项靠派生 node 进程验证生产配置的测试已改为**进程内**调用 `createApp`，因此在任何环境都可运行。
- 限速基准实跑数据：`{"result":"PASS","bytes":16777216,"parallelConnections":8,"seconds":64.04,"KiBPerSecond":255.84}`。
- 大文件实跑数据：`{"result":"PASS","bytes":268435456,"permanentHashMatch":true,"peakProcessMiB":358.8}`。

### 2026-09-12 全站总带宽封顶（100 Mbit/s）

原实现只有账号维度限速，`rate-limit.mjs` 自述「无全站总带宽封顶」。现补上进程级共享预算：

- 新增 `GlobalBandwidthLimiter`（`server/rate-limit.mjs`），每个方向一个共享桶，**所有传输共用**，
  因此并发连接共享这一份配额，而不是各自获得一份。
- 与账号限速串联：`transfer().consume()` 先过账号队列，再向共享预算扣费。顺序很关键——
  先入账号队列、后等全站预算，可避免某个账号在等待全站预算时占住队列位置、阻塞其他账号的字节。
- 等待方式为「睡到够用再重试」，**不排队**：额度按真实时间补回且从不替等待者预留，
  因此不可能死锁。取 `max(CHUNK_SIZE, rate/10)` 作为突发上限，使单连接仍可跑满链路。
- 配置：`GLOBAL_DOWNLOAD_RATE` 默认 `12500000`（100 Mbit/s ≈ 11.92 MiB/s），`GLOBAL_UPLOAD_RATE` 默认 `0`（不限）。
  两者设为 `0` 即关闭。已同步 `.env.example` 与 `compose.yaml`。
- 账号额度仍然生效：全站封顶与账号上限同时约束，取更严者。

实测（`globalDownloadRate` 设为 256 KiB/s，文件 512 KiB）：

    单路下载      ：2.03 秒 → 252.6 KiB/s
    两路并发      ：3.99 秒 → 合计 256.4 KiB/s（传输总量 1 MiB）

两路并发耗时约为单路的两倍、合计速率仍贴近限额，证明封顶是全站共享而非按连接发放。
回归测试见 `app.test.mjs` 的「the site-wide bandwidth cap is shared across accounts, not given to each」。
默认 100 Mbit/s 对既有测试不构成约束（测试用速率最大 32 KiB/s，基准脚本合计约 2 MiB/s）。

**限制未变**：仍为单进程；启用 cluster 或多副本会各自持有一份配额，需改为共享调度。



### 测试设施变更

- 新增 `tests/script-session.mjs`：三个独立验收脚本共用的会话助手（加密登录信封、
  `Origin`/CSRF/multipart 上传、能同时保存 `deer_session` 与 `deer_admin_session` 的 Cookie jar）。
- setup token 必须满足 `schemas.setup.token` 的 20–128 字符；原 `'test-setup'`、`'dynamic-ip'` 等
  短字面量会被判 400，已统一加长。这是此前 `security.test.mjs` 大面积失败的**第二个**独立原因。
- 静态资源可达性断言已覆盖 `catalog.js`/`security-ui.js`/`site-config.js`/`web.ico`；
  `logo.svg` 已删除，改为断言请求它返回 404。



### 2026-09-12 日志拆分与后台长表格滚动

按用户要求把「请求日志」与「关键操作记录」拆开，并修好后台长表格无法下滑的问题。

**1. 两本日志（`server/db.mjs`、`server/app.mjs`、`public/admin.js`）**

- 新增 `request_logs` 表（method、path、status、durationMs、username、ip、requestId、createdAt），
  在响应 `finish` 时记录**每一个 HTTP 请求**，含静态资源、未登录访问与 404；中断的响应记为 499。
- `logs` 表只保留关键操作白名单（`OPERATION_ACTIONS`）：初始化、登录（含可信/双重验证）、
  退出所有设备、改密、上传（含中断）、下载（含分段/中断）、删除、改可见性、
  用户增/改/删、生成/撤销下载链接。
- 移出操作记录的条目：`auth_failed`、`request_denied`、`permission_denied`、`suspicious_request`、
  `mfa_enroll`、`reauth`、`mfa_offline_reset`——它们属请求/安全遥测，只出现在请求日志。
- 侧边栏新增「请求日志」；`GET /api/admin/requests?limit=`（默认 500、上限 2000）读取，
  返回 requests/total/limit。两表独立保留：操作记录 10000 条，请求日志 `REQUEST_LOG_LIMIT`（默认 50000）。
- 请求日志按用户要求记录**全部**请求。注意量级：一次后台页面加载会产生约 10 条请求记录。

**2. 长表格滚动（`public/styles.css`）**

根因：`.page` 是普通块级元素且 `overflow:hidden`，其下没有任何一层给 `.table-scroll` 一个确定高度，
于是 `.table-scroll` 的 `overflow:auto` 永远不触发，长表格直接被 `.page` 裁掉——表现为「显示满后无法下滑」。

修复：把 `.page` 变为有界 flex 列，`.page>#pageContent` 与**含 `.table-scroll` 的** `.table-card` 依次传递
`flex:1; min-height:0`，最终 `.table-scroll{flex:1;min-height:0;overflow:auto}`。用 `:has(>.table-scroll)`
限定范围，避免影响文件列表页（它用 `#filesResult` 自己滚动）与短表格页面的布局。

**未做浏览器验收**：以上 CSS 改动仅经静态检查（括号 557/557 配平、选择器核对），未在真实浏览器中确认滚动行为。

- **测试**
  - `npm test`（`node --test tests/*.test.mjs`）覆盖 app / security / catalog / theme / sidebar-resize 五个套件。
  - **注意**：`.gitignore` 末尾有 `tests/` 规则（用户在 `48d7c5a` 前后加入），
    因此**新增测试文件不会入库**——已有 9 个测试文件是更早被跟踪的，仍留在仓库；
    `tests/sidebar-resize.test.mjs`、`tests/event-log-check.mjs` 只在本地。
    往仓库添加新测试需显式 `git add -f`。这是刻意选择，不要误判为漏提交。


### 2026-09-12 前后台统一布局、长表格滚动与日志按天落盘

**1. 统一前后台布局**

下载站原先用 `.site-header + .client-page + .catalog-layout`，与管理站结构不同，滚动与间距行为也不一致。
现两处共用同一套外壳：**侧栏 + 顶栏 + 页面区**。导航项由新增的 `sidebarNav()` 统一生成；
目录大纲（含「全部文件」根项）移入侧栏 `#folderTreeNav`，容量显示移入侧栏，`#catalogCount` 留在列表上方；
`.page` 与 `.client-page` 共享同一组 flex 规则。

- 修复本次改动引入的回归：`.page` 上多余的 `align-items:center` 会让 `.page-heading` 收缩并居中，
  表现为标题与右上角按钮跑到中间；已移除，标题左对齐、按钮回到右侧。
- 后台「文件管理」的列表此前**也无法滑动**：`#filesResult` 缺 `flex:1;min-height:0;overflow:auto`，
  表格被卡片裁掉。现与桌面视图共用规则，并把 `N 份文件` 的底栏移到滚动区之外（`#filesFooter`）。
- 副作用：`public/index.html` 里不再使用的 `.catalog-rail`、`.rail-bottom`、`.client-nav` 等选择器
  仍留在 `styles.css` 中，属可清理的死规则。
- **按用户反馈修正**：先前把前台导航整体搬进侧栏是过度改动。现在的分工是——
  顶栏保留「全部文件 / 我的文件」范围切换，侧栏只放**目录大纲**（含「全部文件」根项）、
  存储配额与账号/退出，并且**移除管理后台链接**（普通用户本就进不去）。
  文件列表仍用改动前的呈现（文件夹行 + 文件行），未改成管理站的表格样式。
  移动端旧规则会给 `.client-nav` 加上边框与独立一行，已用 `.client-topbar .client-nav` 覆盖。
- **第三轮修正**（用户再次反馈）：① 顶栏文字未垂直居中 → `.client-topbar .nav-item` 设 `line-height:1`
  与固定高度；② 搜索框与上传按钮被放进文件列表卡片内 → 移回页面标题行（`#pageActions`），
  卡片只留面包屑与列表；③ 新增侧栏拖动改宽（`public/sidebar-resize.js`）。

**2. 日志按天落盘并每 7 天打包（`server/event-log.mjs`）**

- `data/logs/YYYY-MM-DD.log`：每天一个文件，每行一个 JSON 事件，字段 `kind` 区分 `operation` 与 `request`。
  文件首行是 `day-open` 头；**当天没有任何事件也会创建文件**（含启动时）。
- 事件同时写入数据库（供后台页面展示）与当日文件：操作写 `logs` 表，请求写 `request_logs` 表。
- `data/logs/archive/YYYY-MM-DD_YYYY-MM-DD.tar.gz`：保留窗口为 7 天，
  **早于窗口的已完成日期**会按每 7 天一组打包（`gzip` + 自带的最小 ustar 写入器，无新增依赖），
  打包成功后删除源文件；当天与最近 7 个已完成日期保持为独立 `.log`。
  归档在启动时与每分钟维护任务中检查，`archiving` 标志防止重入。
- 日期按 **UTC** 划分，避免宿主时区与夏令时导致边界漂移。
- 写入经单一 promise 链串行化，且记录进 `pending` 之外的失败路径只打日志、不影响请求响应。
- 新增验收脚本 `npm run test:logs`（`tests/event-log-check.mjs`，17 项断言，含 tar.gz 成员回读）。

### P2

| # | 问题 | 证据 | 状态 |
| --- | --- | --- | --- |
| P2-1 | 路由章节的 `/api/files` 参数名与范围错误 | 原文写 `limit`/1–2000/默认 2000；实际 `pageSize`/`max(500)`/默认 200（`validation.mjs:52-58`） | **本次已修文档** |
| P2-2 | 文档称写接口带 `X-Requested-With: DeerDrive` | 全库无该头处理，已改为 `X-CSRF-Token` | **本次已修文档** |
| P2-3 | 路由章节缺已实现端点 | 已补 `/api/health`、`/api/auth/challenge`、`/api/auth/mfa`、`/api/admin/reauth`、`/api/sessions/revoke-all` | **本次已修文档** |
| P2-4 | 项目无版本控制 | 非 Git 仓库，历史仅靠 `.release/` 与本文档，无法 diff/回滚 | 待改进 |
| P2-5 | `.qa/` 存有测试账号密码与浏览器数据目录 | `.qa/browser-login.json`、`.qa/reset-admin.mjs`；已列入 `.gitignore` | 建议清理 |
| P2-6 | 全站总带宽封顶：原为未实现 | `rate-limit.mjs` 曾自述「无全站封顶」 | **已实现**：新增 `GlobalBandwidthLimiter` 与 `GLOBAL_DOWNLOAD_RATE`（默认 100 Mbit/s）/`GLOBAL_UPLOAD_RATE`；实测两路并发合计 256.4 KiB/s（限额 256 KiB/s）。仍限单进程，多副本需共享调度 |

### P3

| # | 问题 | 证据 | 状态 |
| --- | --- | --- | --- |
| P3-1 | `styles.css` 整块重复 | 原 `:51-60` 与 `:64-72` 两份滚动模型，另有一行 `@media(max-width:768px)` 逐字重复 | **已清理**：92 → 82 行，括号 551/551 配平，规则全部保留 |
| P3-2 | `${file.sha256}` 未转义 | 同模板其余字段均 `esc()`；值恒为服务端十六进制，不可利用 | **已修**（`esc(file.sha256)`） |
| P3-3 | `REAUTH_REQUIRED` 重试丢失 CSRF | 重试分支未转发本次 `csrfToken` | **已修**（透传 `csrfToken`） |
| P3-4 | 前台无分页 UI，全量拉取所有可见文件 | 以 `pageSize=500` 循环拉全量；大站请求/内存放大 | **本轮未改**：属功能改动，需单独设计分页 UI |
| P3-5 | `public/logo.svg` 全项目无引用 | 页面统一用 `/web.ico` | **已删除**该文件与对应构建步骤；`scripts/deer-mark.svg` 保留为品牌源；测试改为断言其返回 404 |
| P3-6 | `icons.svg` 中 7 个 symbol 未见调用 | `check`/`clock`/`key`/`menu`/`monitor`/`settings` + 品牌 `i-deer` | **已移除**：40 → 33 个 symbol。注意 `fileKind()` 的值是动态拼接的，不能用字面量扫描判断 |
| P3-7 | 错误 toast 在弹窗打开时脱离 `aria-live` 区域 | 挂到 `<dialog>` 内（`.toast` 必须留在弹窗内才可见） | **已修**：在弹窗内创建 `aria-live` 容器，同时保留可见性 |
| P3-8 | `theme-color` 不随深浅主题切换 | 原固定 `#ffffff` | **已修**：`theme.js` 按主题同步；测试 1 → 2 项 |
| P3-9 | `formatSize` 对负数/NaN 无防护 | 原实现对非有限值会产出 NaN/负值 | **已修**（非有限或 ≤0 一律 `0 B`） |
| P3-10 | 后台长表格**无法下滑**（操作记录显示满即被裁掉） | `.page` 是普通块且 `overflow:hidden`，`.table-scroll` 没有可滚动的高度 | **已修**：`.page` 改为有界 flex 列，把剩余高度传到 `.table-scroll`（仅作用于含 `.table-scroll` 的卡片） |
| P3-11 | 操作记录混入大量请求级条目（`auth_failed`/`request_denied`/`permission_denied`/`suspicious_request`） | 全部写在 `logs` 表 | **已拆分**：新增 `request_logs` 表与「请求日志」页，`logs` 只保留关键操作白名单 |
| P3-12 | 后台「文件管理」列表也无法滑动 | `#filesResult` 缺 `flex:1;min-height:0;overflow:auto`，被 `.table-card` 裁掉 | **已修**：与操作记录/请求日志共用同一组 flex 规则 |
| P3-13 | 修 P3-10 时引入的回归：标题与按钮被居中 | `.page{align-items:center}` 让 `.page-heading` 收缩并居中 | **已修**：移除该属性，标题左对齐、按钮回右侧 |
| P3-14 | 前后台布局不一致（前台用 site-header + catalog-layout） | 两套结构导致滚动与间距行为不同 | **已统一**：前台改用与管理站相同的侧栏/顶栏/页面结构 |
| P3-15 | 日志只存在 SQLite，未按天留档 | 无 `data/logs/` 目录 | **已实现**：按天 `.log` + 每 7 天 `.tar.gz` 归档（详见「日志按天落盘」小节） |
| P3-16 | `styles.css` 中 `.catalog-rail`/`.rail-bottom`/`.client-nav` 等已无宿主 | 统一布局后这些选择器不再被任何标记使用 | 待清理（本轮保留，删除需单独验证） |
| P3-17 | 顶栏范围切换文字未垂直居中 | `.nav-item` 的 `line-height:1.6` 在 70px 顶栏内偏下 | **已修**：`.client-topbar .nav-item{line-height:1;height:36px}` |
| P3-18 | 搜索框与上传按钮被放进文件列表卡片内部 | 统一布局时误把 `#pageActions` 的工具栏移入卡片 | **已修**：工具栏回到页面标题行，卡片只留面包屑与列表 |
| P3-19 | 侧栏宽度固定 232px，无法按需调整 | 栅格写死 `232px` | **已实现**：`--sidebar-w` + 可拖动把手（`public/sidebar-resize.js`），宽度记入 localStorage，180–480px 夹取，支持方向键 |

### 建议修复顺序

1. P0-1~P0-3：重打包、重算哈希、更新两份升级文档 —— 解除部署阻断。
2. P1-1~P1-4：修复四个失效测试脚本的 Origin / 加密登录 / multipart 上传 / 角色取值，恢复可验证性。
3. P2-1~P2-3：同步本文档路由章节到实际实现。
4. P1-6：修正 `deploy/security.md` 的二次验证范围。
5. 其余按 P2/P3 优先级排期。

### 本轮验证边界（不得外推）

- 只读核查后端 9 模块、前端 12 文件、测试 8 文件，并交叉比对文档与代码。
- 已执行：全部 `server/`+`public/` 脚本 `node --check`（通过）；上传故障本机复现与修复验证（进程内真实应用，见上文）。
- 未执行：`npm test` 全套（沙箱拒绝派生进程 `EPERM`）、浏览器验收、Docker 构建、OpenResty 语法检查、任何服务器操作、ossfs 路径实测。



- 2026-09-10：生产将 `/app/data/files` 单独挂载到 ossfs 后，`/app/data/tmp` 到文件目录的 `rename()` 返回 `EXDEV`。服务端现仅在该错误下回退为 `copyFile()` 后删除临时文件；失败/取消会同时清理两端。本次未新增或运行回归测试；服务器镜像尚待重新构建并实际上传验证。

额外验收命令与结果：

    npm.cmd run test:transfer
    npm.cmd run test:large

- 16 MiB、8 个 Range 并行、限制 256 KiB/s：64.02 秒，合计 255.93 KiB/s，SHA-256 一致。
- 256 MiB 流式上传/下载：268435456 字节，SHA-256 一致。测试客户端和服务同进程峰值 RSS 约 342.2 MiB，不将此数字当作独立服务内存占用。
- 浏览器实际操作：登录测试账号、搜索中文文件、后台把下载上限改为 2 MiB/s 并保存、上传 65 字节测试文件到指定目录、页面显示完成、点击下载收到浏览器 download 事件、查看详情哈希。
- 1440×960 桌面及 390×844 手机布局检查；手机文件列表改为卡片，下载按钮无需横向滚动；读取到的前端 error/warn 日志为空。
- 正式本地实例 3100 使用原有 data，当前已初始化；本轮重启加载新版路由，未重置账号或文件。

### v0.2.0 本轮设计与验证

- 已读取用户给定的 `C:/Users/Administrator/.cc-switch/skills/frontend-design/SKILL.md` 和本机当前 taste-skill（`C:/Users/Administrator/.agents/skills/design-taste-frontend/SKILL.md`）。taste-skill 明确不针对后台/数据表格，本轮采用其适用的视觉、排版、主题与交互原则，不把营销页结构套入后台。
- 旧界面：单入口侧栏混合前台与后台、蓝灰底色、12px 数据为主、较多英文装饰标签。保留品牌、表单字段、真实文件数据及权限；移除混合导航和装饰性标签，按用户明确要求调整路由。
- 设计参数：DESIGN_VARIANCE=5、MOTION_INTENSITY=3、VISUAL_DENSITY=5。主色 #24604a，纸面 #f4f6f5，表面 #fcfdfc，正文 #202e27，辅助文字 #5f7167；深色另有完整变量。面板圆角12px、控件8px、标签4px。仅交互反馈动画，尊重减少动态效果设置。
- HTTP 测试：前台与后台 HTML/脚本互相独立，普通用户后台登录返回403且不签发会话，普通用户前台会话不能访问后台会话接口，管理员正常登录成功，本地字体/图标等资源返回200；其余上传下载、权限及限速测试全部通过。
- 浏览器实测：前台登录、搜索、共享导航、选择本地文件并上传成功；后台概览、用户管理、将测试账号下载限额改为3 MiB/s并保存、退出后显示独立后台登录页。
- 已检查桌面前台/后台深浅主题和390px手机布局，未出现页面水平溢出；表格自身允许横向滚动。前后台读取到的 error/warn 日志为空。未运行独立审查或 Lighthouse 审查。
- 256 MiB 与64秒持续限速结果来自v0.1.0，本轮未重复：文件流和调速算法未修改，基础限速回归测试仍通过。

## 维护限制与下一步

- 带宽限制仅单进程有效，不可启用 cluster 或多个副本。全站总带宽封顶尚未实现。
- 文件不可执行或直接静态公开；下载通过同一权限/限速通路，以附件返回。
- 配额包含正在上传的预留量；临时文件失败清理。程序启动时清理崩溃留下的临时文件和无元数据文件。
- 停服备份整个 data 是一致性备份方案；恢复到隔离副本核对账号与文件哈希。当前只验证本地重启持久化，服务器恢复演练未完成。
- node:sqlite 在 Node 24 仍带实验性 API 标记；固定主版本，升级运行测试。
- 当前主 Agent 负责需求、实现集成和最终验收；按当前 AGENTS.md 使用只读探索与独立审查代理。
- 停止前的代理产出：tests/app.test.mjs 初版、public/index.html 初版；已由主 Agent 接手。
- 下一步（按顺序）：
  1. 在服务器改 `server/app.mjs` 的 Busboy limits，然后 `docker compose build deer-drive && docker compose up -d deer-drive`，网页上传小文件确认 201、OSS 可见、日志无 EXDEV。
  2. 重新打包 0.3.0 并重算 SHA-256，更新 `UPGRADE-0.3.0.md` 与本文档中的哈希（解决 P0-1~P0-3）。**用户已明确本次先不做，留待下次更新。**
  3. 服务器侧人工完成：核实 TRUSTED_PROXIES 与管理员出口 IP，合并 OpenResty 认证限流、收紧 XFF/Connection、HSTS 加 always。
  4. 剩余 P2/P3 按优先级排期（P2-4 无版本控制建议优先）。
  5. 本轮未做浏览器验收；前端改动后需补一次真实浏览器确认。

### 部署文件使用边界

- Compose 默认仅发布 127.0.0.1:3100，使用具名持久化卷、非 root 用户、只读根目录、1 GiB 内存上限和日志轮转。不要增加多个副本。
- 生产前复制 .env.example 为 .env，并确认其中的 HTTPS 域名已经配置。本地 npm start 默认无需 .env。
- 初次容器启动后可用 docker compose exec deer-drive cat /app/data/setup-token 获取初始化令牌，完成管理员创建后令牌删除。
- OpenResty 片段只用于新站点，需保留 1Panel 管理的证书和监听配置。若代理容器不是 host 网络，127.0.0.1 不一定指向宿主机，必须先核实网络，不能直接粘贴并声称已可用。
- 初始化令牌文件、SQLite、上传数据和 .qa 均在忽略范围；不要把运行数据或测试凭据加入镜像。

## 决策记录

### 当前部署进度

- 用户已授权部署。目标仍为此前确认的 Ubuntu / 1Panel 主节点，不使用子代理或独立审查。
- 当前浏览器会话没有 Chrome 连接；已打开 https://console.reversedeer.com/，面板显示登录页，正在等待用户登录；尚未修改服务器。
- DNS 实测：download.reversedeer.com 与 console.reversedeer.com 均解析到 8.130.47.185。还需面板核实站点占用、证书和代理网络。
- 已生成 `.release/deer-drive-0.2.0.tar.gz`，64969 字节；只包含服务源码、前台静态资源、Docker/Compose 与代理示例，不含本地 data、.qa、账号凭据或 node_modules。
- 部署包 SHA-256：`DA836DA875ED0D88677A3DF9F8E1AE57B9A65009DBAC6FC6643324C59C5051E1`。服务器上传后应比对。
- 下一步：登录 1Panel 后只读检查现有网站、证书、Docker/Compose 和端口，再创建独立部署目录与容器；内部验证成功后接入 HTTPS 域名。

本地维护：2026-09-08 应用户要求重置唯一启用管理员的密码，撤销该管理员旧会话与下载链接，真实管理员登录验证通过并重新启动服务。文件元数据保持一致；新密码仅告知用户，不保存到本文件。

| 日期 | 决策 |
| --- | --- |
| 2026-09-08 | 确认目标为面板内 Ubuntu 主节点 |
| 2026-09-08 | 用户明确自研，不要 SFTPGo；先本地后部署 |
| 2026-09-08 | 非 PHP，采用 Node.js 24 + SQLite |
| 2026-09-08 | 用户要求停止子代理与独立审查，主 Agent 继续直接开发测试 |
| 2026-09-08 | 用户要求前后台地址分离并重设计UI；实现 `/` 与 `/admin/`，使用指定 frontend-design 和当前 taste-skill 的适用原则 |

技术参考：[Node SQLite](https://nodejs.org/docs/latest-v24.x/api/sqlite.html)、[Node Crypto](https://nodejs.org/docs/latest-v24.x/api/crypto.html)。

## 2026-09-11 前台目录列表优化

- 前台改为目录层级列表：根目录和每级目录仅展示直属子目录与文件；目录大纲支持独立展开/收起、当前项高亮、面包屑导航。搜索范围为当前目录及其子目录，显示完整路径。目录名的有效空格原样保留。
- `public/catalog.js` 提供纯目录逻辑；`public/app.js` 负责交互和页面渲染。分页读取完整可访问文件集合，原权限条件不变；物理文件仍为 UUID 存储，不迁移现有数据。空目录仍不独立持久化。
- 搜索栏缩小并与上传按钮同排；标题保留“全部文件”等原导航名称，移除前台标题的装饰文案。
- 侧栏显示“已使用空间/账号总配额”，无限配额显示“不限额”，私有文件提示通过 flex 自动占满剩余空间后沉底；移动端保留目录区，并提供目录滚动。
- `public/styles.css` 增加 240ms 深浅主题颜色过渡、目录展开的轻微位移与透明度动效；系统减少动态效果时不启用。`public/theme.js` 继续负责系统偏好和 localStorage 记忆。
- `public/site-config.js` 的 authorInfo.name、description、url 配置作者信息；用户尚未提供真实内容，当前为空，不显示模板占位符。文本转义，链接仅接受 HTTP(S)。配置是公开静态资源，不放入秘密信息。
- `public/logo.svg` 为沿用鹿形图案的森林绿圆角徽章，顶部及 favicon 使用；运行 `npm run build:assets` 可重新生成，字体和图标全部本地提供。
- 主 Agent 完成需求解释、后端分页、Logo、最终交互接线、样式和本地测试；先前 Luna scout 完成只读定位，Luna worker 提供目录与列表逻辑。用户随后要求不使用智能体、不需要审查和浏览器验收，已停止子代理审查，后续由主 Agent 直接完成。没有完成优化后浏览器验收，不声称已验证实际渲染。
- 本轮只修改本地代码；未部署服务器，未操作正式 data。运行要求 Node.js 24.14+ 的 24 系列，使用 `npm start`。
- 本轮验证：`npm test` 21/21 通过（16 项原 HTTP 集成测试含分页断言、4 项目录测试、1 项主题记忆测试）；修改的 JavaScript 语法检查通过，`npm run build:assets` 通过。未进行浏览器或独立审查。
- 2026-09-11 后续规则验证：独立行为检查覆盖 public 上传、权限 PATCH、独立 admin/user Cookie、Max-Age=3600、普通用户创建及批量删除用户，均通过。旧测试文件仍含历史 `uploader`/`downloader` 角色和 `visibility=shared` 输入，完整旧套件会因契约变化失败，未伪造为通过。

## 2026-09-11 会话、角色与公开文件规则

- 管理后台和下载站使用独立会话 Cookie，下载站退出不会删除管理会话；Cookie `Max-Age=3600`，服务端会在每次认证请求后将数据库会话和 Cookie 重新延长 1 小时。
- 角色收敛为 `admin` 与 `user`。旧数据库中的 `uploader`/`downloader` 会迁移为 `user`，普通用户获得上传和下载能力。
- 上传默认 `public`，数据库内部将其兼容存储为历史 `shared` 值；前端和 API 输出统一为 `public`。共享空间导航与 scope 接口已删除，文件所有者或管理员可通过 `/api/files/:id/visibility` 修改权限。
- 页面外层固定视口，目录树和文件列表各自滚动；站点图标使用 `public/web.ico`（来源 `E:/图片/web.ico`）。
- 本次直接行为检查：新建管理员/普通用户、独立管理 Cookie、`Max-Age=3600`、前台退出不影响管理会话、默认 public 上传、public/private 权限切换及旧角色拒绝均通过。

## 2026-09-11 二次验证范围

- 管理员登录继续要求密码和认证器动态码。登录验证成功后，当前管理会话的二次验证有效期为 24 小时。
- 只有批量删除用户会在 24 小时有效期结束后要求再次输入管理员密码和动态码。文件上传、文件权限修改、创建用户、编辑用户和修改密码不再触发二次验证。
- 管理会话本身仍按空闲 1 小时过期并随请求续期；持续操作时二次验证状态最长保留 24 小时。
- 24 小时免验证状态通过独立的 HttpOnly `deer_admin_trust` Cookie 和数据库 `trusted_auth` 表保存，并绑定管理员账号与来源 IP。退出登录只删除管理会话，不删除尚未到期的可信凭据；改密、角色变更、停用账号、退出所有设备或离线重置 MFA 会撤销可信凭据。

## 2026-09-12 应用安全架构加固

- 保留原生 HTTP、SQLite 和现有 UI；新增统一 Zod 校验、安全 Header、RSA 登录加密模块。运行时仅增加 Zod 与 Busboy 两个小型成熟依赖。
- 新密码使用 Node 24 内置 Argon2id（64 MiB、3 轮）的标准 PHC 字符串；旧 scrypt 哈希只在成功登录后透明迁移，不保存明文。
- 登录 challenge 最多 60 秒、绑定 IP、单次使用并校验 nonce/timestamp。浏览器用 AES-256-GCM 加密登录 payload，再用 RSA-2048-OAEP/SHA-256 包装随机 AES 密钥；私钥只保存于 data/rsa-private.pem（0600），不进入 public 或镜像。
- 前后台 Session Cookie 分离，生产强制 HttpOnly、Secure、SameSite=Strict、Path=/；服务端空闲 1 小时滑动过期。每个 Session 有独立 CSRF token，写请求同时校验精确 Origin、Host 和 CSRF。
- JSON body、查询和管理员写入使用严格 schema，拒绝未知字段与 prototype pollution 字段。SQL 值全部参数绑定，排序列和方向仅由服务端白名单映射。
- 数据库把历史 shared 迁移为 public，visibility CHECK 仅允许 public/private；trusted_auth 持久化 24 小时管理员可信状态。
- 上传改为单文件流式 multipart/form-data；服务端核验声明和实际字节，物理名只用 UUID。所有文件路径用 path.resolve 验证数据根边界，下载统一 attachment/octet-stream。
- 文件读取、改权限、删除和分享链接全部按服务端 ownerId/visibility/currentUser.role 授权；非所有者不能再为公开文件签发匿名链接。
- 增加分类限流、并发下载限制、Range 校验、请求大小/超时、统一错误对象、requestId、安全日志字段、风险评分与临时 429。
- 可选 ADMIN_ORIGIN 支持后台 Host/API 与公站分离；生产仍要求 HTTPS、可信反代以及管理员 IP 白名单或 MFA-only 模式。
- 遵从用户最新指示，改造后未运行测试、未执行独立审查、未部署生产；当前仅声明源代码改造完成，不声明运行验收通过。
- 已有的 MFA 管理会话访问后台时会自动补发可信凭据，因此升级后无需先退出再重新完成一次动态码验证。

### 2026-09-11 白色界面与目录大纲调整

- 浅色背景与列表表面改为纯白，保留深色模式；页面标题与搜索、上传、刷新放在同一 header 行，小屏空间不足时换行。
- 移除面包屑下重复目录标题、配额解释、侧栏私有提示及页脚下载上限。容量仍显示已用/配额。
- 共享/私有标记独立作为文件行的居中列；页脚使用 `© 当前年份 Reversedeer. All rights reserved.`，作者配置已填入 Reversedeer。
- 左侧目录展开后同时显示子目录和文件，根目录文件也显示；文件项打开现有详情窗口。目录区独立滚动，重绘保留滚动位置。
- 主 Agent 直接完成；未使用智能体、审查或浏览器验收。JavaScript 语法检查和四项目录逻辑测试通过；未改后端或正式数据。

### 2026-09-11 淡蓝色主题
- 全站共用配色改为淡蓝色：页面背景、表面、按钮、选中态、边框、文字、提示及 Logo；深色模式同步使用蓝色系。Logo 构建源和前后台 theme-color 同步更新。仅调整视觉配色，未改变交互与后端。未使用智能体、审查或浏览器验收。

### 2026-09-11 白底蓝色控件调整
- 浅色模式的页面、侧栏、列表、表单及弹窗表面恢复纯白；主要按钮和当前选中导航/目录使用蓝底白字，普通按钮为蓝色文字或图标，前后台 theme-color 同步纯白。保留原有深色模式。仅修改 CSS 配色和页面主题色，不改变功能；未使用智能体、审查或浏览器验收。

### 2026-09-11 安全加固与生产只读检查

- 主 Agent 完成本地可信代理/IP 与账号限流、管理员 TOTP MFA、5 分钟二次验证、会话迁移和离线 MFA 重置；未调用子代理。此前 npm test 31/31 通过，JavaScript 语法检查通过，测试使用临时目录。详见 deploy/security.md。
- 本地修改涉及 server/app.mjs、server/db.mjs、新增 server/security.mjs 与 server/reset-mfa.mjs，前端 app.js 与新增 security-ui.js，Docker 环境约束、OpenResty 示例和安全测试；未部署到生产。
- 通过 Codex 内置浏览器只读核实：生产 COOKIE_SECURE=true、PUBLIC_ORIGIN=https://download.reversedeer.com；应用 index_default 网络 172.20.0.2、网关 172.20.0.1，127.0.0.1:3100->3100/tcp；OpenResty host 网络。
- 数据挂载 /var/lib/docker/volumes/index_deer-data/_data -> /app/data；OSS 挂载 /mnt/oss/files -> /app/data/files，部署时必须保留。
- 公网 HEAD 实测 HTTP 301 跳 HTTPS、HTTPS 200 带一年 HSTS，401 不带 HSTS。生产已开 TLS 1.2/1.3；root 代理的 XFF/Connection 仍应收紧，HSTS 的 server 与 location 定义均应加 always。
- 仍缺 Node 实际 socket peer 和管理员客户端出口 IP；服务器公网 IP 8.130.47.185 不能充当管理员客户端白名单。没有保存或重载生产配置；新安全功能仍仅在本地。

### 安全代码边界补强

- 用户要求继续本地完善，服务器最后提供人工配置指导；本轮未访问或修改服务器，未调用智能体。
- server/app.mjs 在改密/用户管理写入前重新检查会话与二次验证有效期，阻止请求体等待期间失效的权限继续写入；每账号 MFA 挑战上限 5 个；认证失败日志仅记账号与 IP，排除秘密与限流日志放大。
- server/security.mjs 拒绝带 zone ID 的 IPv6；tests/security.test.mjs 增加真实 HTTP 慢请求撤销/过期、挑战淘汰及日志不泄密测试。
- 本轮 npm test 33/33 通过，修改的服务端 JavaScript 语法检查通过。测试使用临时数据，不包含浏览器界面验收或 Docker 构建；deploy/security.md 已更新。
- 由于管理员客户端没有固定公网 IP，新增显式 `ADMIN_ACCESS_MODE=mfa-only`：生产可留空 `ADMIN_ALLOWED_IPS`，但管理员登录仍强制密码 + TOTP，高风险操作仍需新动态码；默认模式仍为 `ip`，不会因漏配而开放。
- 本地 npm test 更新为 34/34 通过；新升级包 `.release/deer-drive-mfa-only-upgrade-20260911-172937.zip`，SHA-256 `721B427777C978CF011AE1824235925AC3DFDC540FA48961CE5C5443156E9184`。
