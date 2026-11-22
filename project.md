# DeerDrive · 下载站项目上下文

> 2026-11-05：上传位置由弹窗明确选择，默认用户文件夹；可选根目录或其他可见目录。前端对明确选择的根目录发送 `root` 标记，服务端普通上传与免传提交均将它保存为 `folder=''`；没有选择路径的旧请求仍自动归入用户名文件夹。导航当前目录不改变上传默认值，已有记录不移动。详见 `CHANGELOG.md`。

> 2026-10-24 上传性能与同名规则：先按大小筛选候选，没有同大小上传对象时直接上传，跳过前端扫描；前端切换为本地 hash-wasm 4.12.0 + Worker、4 MiB 分块，替换手写 JS 双 SHA-256，服务端文件校验读块改为 1 MiB。500 MiB 双哈希同机 Node CPU 基准由 17.05 秒降至约 2.6 秒（不含读盘/网络/服务端耗时）。上传和免传提交事务内统一生成当前目录唯一名称，保留扩展名，例如 `资料.zip`、`资料（1）.zip`、`资料（2）.zip`；再次上传取现存最大编号加一，删除中间编号（2）而（3）仍在时下一条为（4），按 UTF-8 边界限制长度，历史记录不重命名。新增 `files_folder_name` / `blobs_size` 索引，schema 版本仍为 10；CSP 仅为本地 Worker/WASM 增加所需权限，不允许 JS eval。Worker/同名规则与 500 MiB 基准通过；仍为 1.3.2，不打包、不部署，更新日志已同步。

> 2026-10-24 本地环境说明：按用户要求，直接基于当前项目使用根目录 `.env` 和 `data/`，不再为手动测试建立 `.qa` 隔离环境。`npm start` / `npm run dev` 用 Node 原生参数自动加载 `.env`；已修正本机 HTTP Cookie、注册站 origin 和容器存储路径，既有环境变量仍优先。验证了文件加载、目录解析、环境覆盖和缺省文件回退，未启动服务或改动既有数据。配置修改后重启，具体说明见 README 与更新日志；仍不打包。

> 2026-10-24：源码定版 **1.3.2**。补齐文件删除、改可见性和分享链接写操作等待请求体后的身份/归属复核；免传挑战按任务独立保存，最多每用户 32 个待用挑战，过期或服务暂不可用时回退普通上传；增加 `files_blob` 索引；上传残留清理失败记日志并每分钟重试、退出时重试，重启由扫描重新发现。移除无授权作用的可信 Cookie 运行逻辑、重复 OSS 聚合、中间变量及不可达/重复判断。清理失效的旧文案断言后，全量测试 **147/147 通过**，语法及 diff 检查通过。更新日志见 `CHANGELOG.md`；按用户最新要求不打包、不写部署教程，未提交、未部署。

> 2026-10-09：定版 **1.3.0**。account 邀请注册用户首次登录下载站显示六步强制新手引导。`users.loginCount` 默认 0、成功登录递增，`onboardingCompleted` 完成后置 1；旧用户迁移为已完成，数据库 `user_version=10`。刷新或中断后仍需完成，接口为 `POST /api/onboarding/complete`。增量包从 1.2.2 升级，步骤见 `UPGRADE-1.3.0.md`。

> 2026-10-08：用户指定新版为 **1.2.1**。本版汇总邀请码注册站和后台管理、删除文件失败修复、根目录顶部勾选文件删除，以及下载站文件列表独立滚动；完整包部署步骤见 `UPGRADE-1.2.1.md`。源码和数据库结构随包升级，生产部署仍由用户执行。

> 2026-09-15：健康检查 `/api/health` 不再写入请求日志数据库或按日请求日志文件；后台列表、分页统计、用户筛选和匿名标识同步排除已有健康检查记录。历史数据库记录和日志文件未物理清理。按要求未测试、未审查。

> 2026-09-15 登录策略调整：WebAuthn 直接登录不再追加 TOTP；账密登录绑定任一两步验证方式时强制验证已开通方式之一，绑定两种则可选择，登录不再使用可信 Cookie 跳过第二步。成功登录记录站点与具体方式；增加 2FA 创建/删除、通行密钥创建/删除、管理员代改密码等记录。未测试、未审查、未打包或部署，待用户手动验收。

> 最新状态：用户确认原目录文件实际存在，并已顺利部署 1.1.0，无需数据恢复。后续本轮废弃旧 `/admin` 页面（含 `/admin/`、`/admin.html`），修正启动日志；新增个人中心通行密钥列表、创建、解绑及登录。每账号最多 5 条凭据，敏感管理操作要求当前密码；WebAuthn 登录保留原 TOTP 策略。新增 passkeys 表和 @simplewebauthn/server 依赖。未测试、未审查、未打包、未部署，现有 1.1.0 包不含本轮修改。详见 deploy/passkeys.md。

> 当前交付：因用户报告网站程序目录丢失，改为 v1.1.0 完整程序包 `deer-drive-v1.1.0-full-2026-09-14.tar.gz`。恢复步骤、完整 `.env` 和复用原外部数据卷/网络的 Compose 模板见 `RESTORE-1.1.0.md`。尚未确认服务器数据状态；未运行测试或审查。

> 2026-09-14：用户将后台域名升级指定为 **1.1.0**，生产基线为已部署的 **1.0.0**。交付增量包 `deer-drive-1.1.0-upgrade-2026-09-14.tar.gz`，包含两份运行代码、版本清单及 `UPGRADE-1.1.0.md`。域名/Compose/1Panel 配置由用户按教程手动合并；按要求未测试、未审查、未操作生产。

> 2026-09-14 后台独立域名：用户确认生产已部署 1.0.0。本轮将管理站入口改为 `https://console.download.reversedeer.com/`，通过 `ADMIN_ORIGIN` 选择根页面、静态资源与 API 的域名校验；下载站原 `/admin` 入口在配置独立域名后返回 404。同步前后台跳转链接与 Compose 默认值。按用户要求未审查、未测试、未打包、未操作生产；等待用户手动验收。

> 更新：2026-09-14（第九段）。阶段：源码为 **1.0.0**；生产版本在部署前需重新确认。
> **源码状态：`server/`、`public/` 含全部修复；当前交付物是完整包 `.release/deer-drive-1.0.0-upgrade-2026-09-14.tar.gz`，不依赖旧版本包。哈希见同名 `.sha256.txt`。**
> 本轮收尾（2026-09-14）：上一轮的 Agent 在生成 09-14 包时被账号额度中断，只留下暂存目录；已重新生成并归档
> `deer-drive-1.0.0-upgrade-2026-09-14.tar.gz`（46 个发布文件）。
> **哈希不写进包内文档**（文档本身在包里，写死会自我指涉）——以同名 `.sha256.txt` 与交付报告为准。
> 解包后与工作区逐字节一致、无禁用路径、杂散字符已清零，套件全部通过，
> `.qa/verify-package.mjs` 在解包树上实测 PASS。
> 收尾时另修掉一个真实缺陷：两个页面里混进了 diff 的 `+` 前缀，会渲染出孤立字符（详见第九段）。
> 本次新增：**0.4.3 = 3 处部署安全修复**（启动错误只留一行、存储没挂上时整轮不改动、概览标注本地存储）
> **+ 概览界面修复**（OSS 已用量与进度条、传输计数独立成卡、账号卡片不被拉伸、**页面可下滑**）；
> 新增可选变量 **`OSS_CAPACITY_BYTES`**：OSS 进度条按「本站 OSS 用量 ÷ 该上限」画，未配置则不画条；
> 2026-09-13 修正部署遗漏：线上 `compose.yaml` 必须在 `environment:` 显式转发该变量；此前 0.4.3 教程片段只转发 `LOCAL_FILES_DIR`，导致 `.env` 已填写但容器仍收到默认值 `0`。
> 2026-09-13 后台存储展示收紧：概览隐藏 `/app/data/files`、`/app/data` 等容器内部路径、容量来源说明及重复的 OSS/本地登记用量；账号存储配额只保留在下载站侧栏，管理站不显示。
> 2026-09-13 交互续修：用户删除按钮仅在勾选账号后显示；删除账号会撤销其会话与临时链接，文件转移给执行删除的管理员而不删字节；确认按钮统一为“删除”。未登录下载站精简装饰文案，错误统一为左上角红底白字堆叠卡片；登录后的前后台侧栏可折叠，桌面向左、移动端向上隐藏。
> 2026-09-13 视觉微调：侧栏折叠按钮改为 28px 的侧栏面板线框图标，位于顶栏最左侧；未登录错误卡片改从右上角出现，并增加淡入位移与淡出动效，多条仍向下排列。
> 2026-09-13 发布：用户指定版本号 **0.4.4** 并要求完整包；`package.json` 与 lockfile 已同步，使用 `build-release.mjs` 全量模式生成，不依赖 0.4.2 基线。
> 2026-09-13 TOTP/2FA 更新：首次绑定与重置时在浏览器内用本地 `qrcode-generator` 直接绘制 canvas，保留手动密钥；`otpauth` 对 issuer/用户名分别 URL 编码并固定 SHA-1、6 位、30 秒。所有登录用户可在修改密码窗口输入当前密码后设置/重置 2FA；普通用户绑定后登录也要求动态码。替换确认前旧密钥保持有效，确认后新密钥仅加密存于 SQLite，并撤销其他会话、临时链接和管理员可信凭据。安全测试 16/16、界面契约 16/16。
> 2026-09-13 版本定稿：用户将包含本地二维码与全用户 2FA 重置的完整版本改定为 **1.0.0**；0.4.4 包不再作为当前交付物。
> 2026-09-14 个人中心与凭据策略：头像改为个人中心，仅提供“修改密码”和按 `mfaEnabled` 显示的“创建/重置 2FA”。两项操作都必须先在独立页面验证当前密码，服务端签发一次性、5 分钟且绑定用户/会话/IP/操作类型的内存令牌，前端不保留当前密码。密码规则统一为至少 8 位且包含字母、数字和特殊字符；密码页只保留这一处规则提示。
> 教程按**用户最终确认的部署方式**写（0.4.2 已上生产；本地存储用卷内路径
> `LOCAL_FILES_DIR=/app/data/local-files`，宿主机
> `/var/lib/docker/volumes/index_deer-data/_data/local-files`，**不需要任何挂载**）；
> **打包方式变更：从 0.4.3 起每次只交付「本次变更文件」的增量包**（`build-release.mjs --since`）。
> 上一段（0.4.1/0.4.2 内容）：本地第二存储改为「保留原始文件名 + 子目录即文件夹 + 同文件夹同名一律拒绝」，
> `user_version` → 7，新增端到端探针 `tests/local-store.test.mjs`。
>
> **操作向的接手文档另见 `HANDOVER.md`**（环境陷阱、逐个测试与增量打包流程、生产拓扑、故障排查、
> 收尾清单）。本文件偏**历史与决策**：每一轮改了什么、为什么、需求原文、已知问题清单。
> 两份文件的分工写在 `HANDOVER.md` 开头。

> 2026-09-12 页面续修：下载站顶栏的“全部文件 / 我的文件”改为水平、垂直精确居中；公开文件列表恢复为统计文字在外、单层圆角行列表，根目录不再重复显示“全部文件”，侧栏不再重复显示同一统计。文件夹/文件行收紧到约 76px。根据最新反馈，前台改为固定顶栏与页尾，只有中间页面区跟随滚动；文件列表自身仍不设独立滚动，后台布局保持原样。仅涉及 `public/app.js`、`public/styles.css`。已在唯一测试站 `127.0.0.1:3100` 验收：桌面滚动后顶栏保持 0–70px、页尾保持视口底部，中间 `.client-page.scrollTop=842`，而窗口与 `#filesResult` 均为 0；768px 宽同样固定且无横向溢出，临时视口已恢复。

> 2026-09-13 日志续修：请求上下文会从仍有效且启用的前台/后台会话只读识别用户名，按同源 Referer 选择页面对应 Cookie；脚本、样式、图标及 `/api/status` 等启动请求会归属触发页面的用户，正式 API 认证结果仍会覆盖该标签，授权逻辑不变。操作记录与请求日志新增用户下拉筛选（位于刷新左侧）和固定每页 100 条分页；分页使用最大日志 ID 快照，避免查看请求日志本身插入新记录造成跨页重复或遗漏，刷新/切换用户会重建快照。`app.test.mjs` 22/22、事件日志检查 17 项、语法与 diff 检查通过；`127.0.0.1:3100` 浏览器实测两页筛选、100 条翻页、资源归属和刷新通过，未访问生产站。独立只读审查无阻断问题。

> 2026-09-13 日志身份、IP 与毫秒精度修正：操作记录和请求日志显示到三位毫秒；请求日志新增“客户端 IP”和“代理 / 对端 IP”，前者只接受 `clientIP()` 已验证的直连地址或受信反代覆盖的单个 `X-Real-IP`，后者保存实际 socket 对端。登录挑战、登录、初始化和 MFA 在验证完成前强制保持“未登录”；成功登录由验证后的账号覆盖用户名，失败会话认证也会清空旧 Cookie 带来的预归属，修复 `test1` 登录被写成 `deer`。VPN 不传递原始地址时，服务端只能得到 VPN 出口，无法还原 VPN 前公网 IP。数据库 `request_logs` 自动迁移 `peerIp` 字段。用户要求后由主 Agent 直接完成，已立即停止探索代理，未做独立审查；`app.test.mjs` 23/23、`security.test.mjs` 13/13、事件日志 18 项和语法检查通过，`127.0.0.1:3100` 浏览器确认毫秒与双 IP 列。

> 2026-09-13 文件删除入口调整：下载站与管理站的文件行不再直接显示删除按钮；有文件管理权限的用户只能在“文件详情”的下载器链接操作行看到“删除文件”，按钮紧随“撤销链接”并保持同一行，确认删除后详情弹窗会一并关闭。两站复用 `public/app.js` 同一实现，未修改删除权限与服务端接口。主 Agent 直接完成，未使用子代理或独立审查；`node --check public/app.js` 通过，`127.0.0.1:3100` 浏览器实测管理站 21 行、下载站 11 行均无删除按钮，两个详情弹窗各显示 1 个删除入口；“撤销链接”与“删除文件”顶部坐标完全一致（差值 0px），未执行真实删除。

> 2026-09-13 删除按钮居右（承接上一条）：上一条只做到“同行”，本轮补完“删除按钮居右对齐”。在 `.link-actions` 有管理权限时附加 `.link-actions-managed`，删除按钮附加 `.link-delete`，由 CSS `.link-actions-managed .link-delete{margin-left:auto}` 在同一 flex 行内把它推到最右，与可逆的“生成临时链接 / 撤销链接”在视觉上分开；窄屏（≤520px）行内换行时加 `row-gap`，删除按钮独占一行并保持右对齐。权限与服务端接口未改动：无管理权限时既不渲染按钮也不加容器类。仅改 `public/app.js`、`public/styles.css`。主 Agent 直接完成，未使用子代理或独立审查；`node --check` 通过，另用 `vm` 渲染 `fileInfo()` 断言 10 项（同行、源码顺序、右对齐类存在、无权限不渲染、CSS 契约），`app.test.mjs` 23/23 等全套通过。**未做真实浏览器验收**，未执行真实删除。

> 2026-09-13 本地第二存储重做（`LOCAL_FILES_DIR`）：按用户澄清的最终意图推翻上一版设计——
> 放进去的文件**保留原始文件名**（列表显示原名，不再要求自己按 UUID 命名），
> **子目录映射为下载站文件夹**，**同一文件夹内同名文件一律拒绝**（`duplicate-name` / `content-changed`，
> 被拒文件留在落地区等人工处理，原记录与字节不动），登记时把字节 `rename` 进
> `<LOCAL_FILES_DIR>/.objects/<随机ID>`（`EXDEV` 回退 `copyFile`）。
> 启动扫描只增不删（无管理员时返回 `pending`）；后台刷新（手动）才删除缺失记录的条目并清理
> `.objects/` 里无记录的孤儿字节。`server/db.mjs` 的 `user_version` 5 → 7，新增
> `files.source`/`localName`/`localFolder`（对已有库 `ALTER TABLE` 就地补列，不重建表）。
> `server/app.mjs` 新增 `walkLocalFiles()`、`hashFile()`，重写 `reconcileLocalFiles()` 与 `storedPath()`；
> `public/app.js` 刷新按钮改调 `POST /api/admin/reconcile` 并提示「已同步本地目录：新增 N 条，移除 N 条，拒绝 N 个同名/内容冲突」。
> 新增端到端探针 `tests/local-store.test.mjs`（2/2：原始中文名入库、子目录建文件夹、SHA-256 与下载内容比对、
> 同名同内容与同名改内容均被拒且原记录不变、幂等重跑、删物理文件后记录被移除、启动模式只增不删、
> OSS 上传与其记录不受影响）。全套测试重跑通过（23/12+1/4/2/3/15/2）。该设计随后编号为 0.4.2，
> 说明见 `UPGRADE-0.4.2.md` 第十节第 1 条。
> **未做真实浏览器验收**，未接触生产站。

---

# 交接说明（给下一位维护者 / Codex）

本节是接手入口，其余章节是历史与细节。**先读本节，再按需下钻。**

## 0. 一分钟现状

- 项目：自研文件下载站 DeerDrive。Node.js 24 + 原生 HTTP + `node:sqlite`，无框架、无构建步骤。
  运行时依赖仅 `zod`、`busboy`。中文界面与中文文档。
- 仓库：分支 `main`，远程名为 **`main`**（不是 `origin`）→ `https://github.com/Reversedeer/deer-drive.git`。
- **提交由用户负责。助手不得执行任何 `git add/commit/push/amend/reset`，只改文件并验证。**
  工作区当前有未提交改动（1.0.0 全部内容 + 新增文件），等用户提交。
- 源码状态：**1.0.0**（= 0.4.4 的全部内容 + 本地二维码 TOTP + 全用户 2FA 重置 + 个人中心两步身份验证）。
  发布包在 `.release/`（`build-release.mjs` 生成，见第 7 节）。**0.4.1/0.4.4 的包已作废；0.4.2 是唯一全量基线。**
- 生产：**0.4.2 已部署**在 1Panel 主节点，`https://download.reversedeer.com`，
  ossfs 把 OSS 挂到 `/app/data/files`；`/app/data` 是 Docker 卷 `index_deer-data`（约 39 GiB 系统盘）。
  **本地第二存储已启用**：`LOCAL_FILES_DIR=/app/data/local-files`（`deer-data` 卷内，
  **不需要任何挂载**；被 ossfs 遮住的只有 `/app/data/files`）。
  宿主机投递目录 `/var/lib/docker/volumes/index_deer-data/_data/local-files`，随 `data/` 一起备份。
  **1.0.0 待升级**（完整包已归档，说明见 `UPGRADE-1.0.0.md`）。
- 本轮之后**仍未做真实浏览器验收**（历史遗留，见第 6 节）。

## 1. 复现环境（重要，先看这里）

- 本机 Node **v24.18.0**，符合 `engines: >=24.14.0 <25`。
- **不要直接跑 `npm test`**：`node --test` 会为每个测试文件派生进程，受限沙箱下 spawn 被拒并报 `EPERM`。
  逐个文件直接执行等价且不派生进程，请用这个方式（2026-09-14 收尾时全部重跑通过）：

  ```sh
  node tests/app.test.mjs            # 23/23
  node tests/security.test.mjs       # 15 通过 / 0 失败 / 1 条件跳过（离线重置需可派生进程）
  node tests/catalog.test.mjs        # 4/4
  node tests/theme.test.mjs          # 2/2
  node tests/sidebar-resize.test.mjs # 3/3
  node tests/disk-usage.test.mjs     # 18/18
  node tests/local-store.test.mjs    # 2/2（本地第二存储端到端：原始名、子目录、同名拒绝、未挂载不删、启动只增不删）
  node tests/overview.test.mjs       # 18/18（无浏览器：概览、登录错误、删除按钮、侧栏、QR 契约、接口清单、diff 标记行）
  node tests/event-log-check.mjs     # 18 项断言，PASS
  node tests/transfer-benchmark.mjs  # 约 64 秒，8 连接合计 ≈256 KiB/s（限速 256 KiB/s）
  node tests/large-file.mjs          # 256 MiB 流式上传下载 + SHA-256 校验
  ```

  > `app.test.mjs` 与 `security.test.mjs` 各自约 60 秒，两者串在一条命令里会碰到 120 秒的执行超时；
  > 分开跑，或给命令单独放宽超时。

- 其它沙箱事实（都踩过）：
  - 从 Node 里 `spawn('tar', ...)` 会 `EPERM`；打包请直接用 pwsh 的 `tar`。
  - `Get-CimInstance` 在受限 shell 中不可用。
  - 只读模式下 PowerShell 处于 ConstrainedLanguage，`[System.Security.Cryptography.SHA256]::Create()`
    之类会失败，用 `Get-FileHash`。
  - **不要批量杀 node 进程**：DSH 的 Web GUI 本身就是 node。
  - 编辑 `.md`/`.css`/`package.json` 偶发 `ReplaceFileW EIO (Win32 1175)`，重试或用 Node 脚本重写。

## 2. 本轮（2026-09-13 第三、四段）改了什么

**（三）本地第二存储（`LOCAL_FILES_DIR`）按用户澄清的需求重做**，上一版设计已废弃：

| 项 | 旧设计（已废弃） | 现在 |
| --- | --- | --- |
| 放进去的文件名 | 必须自己命名成 UUID | **任意原始文件名**（可含中文、空格） |
| 列表里显示的名字 | UUID（原始名无法恢复） | **原始文件名** |
| 子目录 | 不处理 | **子目录 = 下载站文件夹**（可多层） |
| 同文件夹同名 | 后放的覆盖/被当作已存在 | **一律拒绝**（`duplicate-name` / `content-changed`），原记录与字节都不动 |
| 物理位置 | 文件留在原地当对象 | 登记时 `rename` 进 `<LOCAL_FILES_DIR>/.objects/<随机ID>` |
| 启动扫描 | 只增不删 | 只增不删（不变），无管理员时返回 `pending` |
| 手动刷新 | 删记录 + 清链接 | 同上，另清理 `.objects/` 里无记录的孤儿字节 |

配套改动：`server/db.mjs` 的 `user_version` → **7**（`files` 新增 `source`、`localName`、`localFolder`，
对已有库用 `ALTER TABLE` 就地补列，不重建表）；`server/app.mjs` 新增
`walkLocalFiles()`（递归、跳过符号链接/`.objects`/非常规文件）、`hashFile()`、
重写 `reconcileLocalFiles({mode:'startup'|'manual'})` 与 `storedPath()`；
`public/app.js` 的刷新按钮改为调用 `POST /api/admin/reconcile` 并提示
「已同步本地目录：新增 N 条，移除 N 条，拒绝 N 个同名/内容冲突」。
详见 `UPGRADE-0.4.2.md` 第十节第 1 条（0.4.1 的同名条目已作废）。

**（四）版本与交付物：0.4.1 → 0.4.2**

- 0.4.1 的升级包在本地存储被推翻重做前就已生成交付，为避免运维拿到两个同名不同内容的包，
  当前状态统一编号为 **0.4.2**，并在 `UPGRADE-0.4.1.md` 顶部明确标注**该版本已作废**。
- 新增 **`UPGRADE-0.4.2.md`**：面向「从生产 0.3.0 直接升到 0.4.2」的完整教程
  （包内容、备份、覆盖、`compose.yaml`、`user_version` 4→7 的自动迁移说明、13 条人工验收、
  回滚、以及分条列的源码变更说明）。
- `package.json` 与 `package-lock.json` 的版本同步为 0.4.2（lock 此前一直停留在 0.3.0，一并修好）。
- 交付包：`.release/deer-drive-0.4.2-upgrade-2026-09-13.tar.gz` + 同名 `.sha256.txt`。

**（五）部署前发现的三个真实缺口，已修**

起因是拿到用户**真实的 `compose.yaml`**（`read_only: true`、ossfs 以 `/mnt/oss/files:/app/data/files`
绑定挂载、`LOCAL_FILES_DIR: ${LOCAL_FILES_DIR:-}` 已存在但缺少对应挂载）后逐条核对：

1. **只设 `LOCAL_FILES_DIR` 而忘了挂载 ⇒ 容器崩溃重启循环，且原因埋在堆栈里**。
   根文件系统是只读的，`mkdir` 直接 `EROFS`；`index.mjs` 没有兜住 `createApp` 的异常。
   现在启动期失败统一打印一行 `启动失败：<原因>`（加 `DEBUG=1` 才打堆栈），
   且本地目录创建失败会给出可操作的提示（补绑定挂载、先建目录并 `chown 1000:1000`）。
2. **挂载失效时手动刷新会清空本地账目**。删记录的判据是「`.objects/<id>` 不存在」，
   而挂载没生效时整个 `.objects` 都不存在 ⇒ 所有 `source='local'` 记录被删、字节还在盘上却再也认不回来。
   现在：若 `.objects` 目录在本轮**之前**就不存在、而库里还有本地记录，则**整轮不做任何改动**，
   接口返回 `unmounted: true`，界面提示「本地目录未挂载，已跳过删除」。
   （实现细节：这个判据必须用**本轮开始时**的记录数——第一版把计数放在登记循环之后，
   结果新库第一次对账就被误判成"未挂载"、登记结果却已经写进去了；已改为登记前早退。）
3. **概览不标注本地存储所在分区**。`classifyMounts` 只认 `dataDir`/`filesDir`，
   本地目录所在的挂载点会是一张没有角色的卡片。现在多了 `holdsLocal` 与 `localFilesDir`，
   界面标签为「本地文件」，并在挂载路径下方列出该目录。
   （用卷内路径时它与数据卷同盘，所以那张卡片上会同时有「站点数据」和「本地文件」两个标签。）

新增/更新测试：`tests/disk-usage.test.mjs` 15 → **17**（`holdsLocal` 标注、无本地存储时不误标），
`tests/local-store.test.mjs` 增加「`.objects` 缺失时拒绝删除、目录恢复后才允许删除」的断言。
全套测试重跑通过（23/12+1/4/2/3/**17**/2）。

**（六）编号 0.4.3 + 打包方式改为增量**

- 用户拍板：这三处修复编号为 **0.4.3**。
- **从 0.4.3 起，每次只交付「本次变更文件」的增量包**（用户要求）。
  `scripts/build-release.mjs` 新增 `--since <已解压的上一版包>`：
  逐文件与上一版比字节，只有不同的才进包；进包的每个文件都要与工作区逐字节一致否则构建失败；
  上一版有、现在源码没有的文件会明确警告"增量包删不掉，请覆盖后手工清理"。
  0.4.3 增量包当前为 **17 个文件**，基线是 0.4.2 全量包。
- 交付物：`.release/deer-drive-0.4.3-upgrade-2026-09-13.tar.gz`（增量）+
  `.release/deer-drive-0.4.2-upgrade-2026-09-13.tar.gz`（全量基线，0.3.0 起步必须先上它）。

**（七）按用户最终确认的部署方式重写教程：本地存储用卷内路径**

用户明确：**不要**绑定挂载 `/srv/deer-drive/local-files`，改用
**`LOCAL_FILES_DIR=/app/data/local-files`**（`deer-data` 卷内，宿主机
`/var/lib/docker/volumes/index_deer-data/_data/local-files`）。据此修正：

- `UPGRADE-0.4.3.md` 第〇节改为「切到卷内路径」三步：改 `.env`、删掉 compose 里那行绑定挂载、
  （若已用过旧目录）把 `.objects/` 里的字节按原随机 ID 搬进卷内并 `chown -R 1000:1000`。
- 权限那节从"chown 宿主机目录"改成"卷内不需要 chown"（`deer-data` 卷继承镜像里 `/app/data`
  的 `node` 属主），只保留容器内 `WRITABLE` 自检。
- 备份结论反转：卷内方案**随 `data/` 一起备份**，不需要单独一条。
- `.env.example` 默认值恢复为 `/app/data/local-files`（A 方案），B 方案（绑定挂载）作为注释里的备选；
  `compose.example.yaml` 把本地目录挂载改回**注释状态**并说明"默认值不需要挂载"。
- `UPGRADE-0.4.2.md` 6.2 两种配法的顺序与标注对齐（A = 默认/卷内）。
- 两次改方向的原因写在本文档：先按用户第一版 compose（含绑定挂载）写，用户随后澄清要卷内方案。

**（八）概览界面修复（用户截图反馈，升级前修）**

用户看到 0.4.2 后台概览后连续提了三轮，最终形态：

1. **对象存储卡片的进度条**：ossfs 通过 statfs 报的容量是虚构的（2⁵⁴ 字节），
   拿它当分母只会是 0%。新增可选环境变量 **`OSS_CAPACITY_BYTES`**（0 = 未配置，
   范围 0–1024 TiB），填了就按**本站 OSS 用量 ÷ 该上限**画条并显示剩余量（≥90% 警示色）；
   没填就只显示「本站已用 X · N 个文件」，不画条。数字来自 stats 新增的
   `stores:{oss:{files,bytes},local:{files,bytes}}` 与 `ossCapacityBytes`。
2. **只承担「站点数据」的挂载点不显示**（用户先要求隐藏、中途改口保留、最后又改回隐藏）。
   筛选规则：该挂载点是否承担「上传文件」或「本地文件」角色；都没有才隐藏。
   于是把本地存储放进数据卷（`/app/data/local-files`）时，那张卡片会保留并带「本地文件」标签
   ——符合"本地存储路径继续显示"。若没有任何承担角色的挂载点，退回显示全部，面板不会空。
3. **「进行中的下载 / 上传」从磁盘卡片分离**，成为右列独立的「进行中的传输」面板。
4. **「账号与权限」卡片不再被拉高**：栅格项默认 `stretch`；现在 `.overview-layout`
   加 `align-items:start`，右列用 `.overview-column` 容器。
5. **概览不能下滑、卡片被裁掉**（用户第二轮反馈）：`html,body{overflow:hidden}` +
   `.page>#pageContent{overflow:hidden}` + 子元素 `min-height:0`，只有表格页能滚
   （滚动交给 `.table-scroll`）；概览没有那个容器，超过一屏就被压扁裁掉。
   现在面板区包在 `.overview-scroll{flex:1;min-height:0;overflow:auto;scrollbar-gutter:stable}`，
   指标行留在滚动区外。

**顺带修掉一个误导标注**：角色标签以前按"祖先"判定，`/` 与数据卷都会拿到「上传文件」，
而它们并不存上传字节（截图里 `/app/data` 就带着「上传文件 + 站点数据」两个标签）。
`classifyMounts()` 现在用 `mountHolding()`（最长匹配）选出唯一归属挂载点。

**踩到的真实 bug**：范围校验写成 `1024 * TiB`，而 `app.mjs` 只定义了 `GiB`——
`node --check` 过得去，运行到 `createApp` 直接 `ReferenceError`，服务起不来。
是"把增量包覆盖回基线再实跑"这一步抓到的（语法检查抓不到），已改成 `1024 * GiB`。

新增测试 `tests/overview.test.mjs`（**10 项，无需浏览器**）：从 `public/admin.js` 抽出渲染函数，
按两种真实拓扑断言卡片数量与排序、数据卷的显隐（含"没有任何承担角色的挂载点"的退回分支）、
OSS 已用量/进度条/百分比/剩余量/警示色、未配置与非法 `OSS_CAPACITY_BYTES` 时不画条、
传输面板分离、滚动容器与 CSS 不拉伸规则；`tests/disk-usage.test.mjs` 的角色断言改为
"最具体挂载点"（15 → 18）。全套测试重跑通过（23/12+1/4/2/3/**18**/2 + overview **10**）。

## 3. 未完成 / 待办（按优先级）

| 优先级 | 事项 | 说明 |
| --- | --- | --- |
| P1 | **补浏览器验收** | 见第 6 节，这是当前最大的验证缺口（UI 改动只有静态/渲染断言，没有视觉确认；1.0.0 的二维码与个人中心两步流程也一样） |
| — | ~~重新打包并重算 SHA-256~~ | **已完成**：1.0.0 完整包 `deer-drive-1.0.0-upgrade-2026-09-14.tar.gz`（46 个文件）+ `.sha256.txt`（09-13 的同名包已由 09-14 取代） |
| P2 | 用户提交 | 助手不提交；改动已就绪，等用户 `git add/commit/push` |
| P2 | P3-4 前台分页 | 前台仍以 `pageSize=500` 循环拉取全部可见文件，文件量大时放大请求与内存 |
| P2 | P3-16 清理死 CSS | `.catalog-rail`、`.rail-bottom`、`.catalog-layout`、`.site-header`（除登录页）、旧 `.client-nav` 规则已无宿主；删除需配浏览器验收 |
| P3 | 重新打包 0.3.0 发布包 | 用户明确「留待下次」，未做 |
| P3 | 服务器侧人工项 | 核实 `TRUSTED_PROXIES` 与管理员出口 IP；合并 OpenResty 认证限流；收紧 XFF/`Connection`；HSTS 加 `always` |

## 4. 工作约定与陷阱（务必先读）

1. **用户负责提交**：不要执行任何 git 写操作（`add`/`commit`/`push`/`amend`/`reset`/`checkout`）。
   需要看状态时 `git status --short`、`git diff` 只读命令可以。
   （历史备注：本机 `commit.gpgsign=true` 且 `gpg.format=ssh`，沙箱下 `ssh-keygen` 建不了命名管道，
   手工提交需 `git -c commit.gpgsign=false`。现在这条只对用户自己有用。）
2. **`tests/` 正常入库，没有被忽略**：`git ls-files tests/` 有 11 个文件，
   `event-log-check.mjs`、`sidebar-resize.test.mjs` 都在库里。
   （早前文档写过「`tests/` 被 `.gitignore` 忽略」——那是**错的**，已核对 `.gitignore` 无该规则。）
3. **`data/` 含真实密钥**：`rsa-private.pem`、`mfa-key`、SQLite（含 `-wal`/`-shm`）、上传文件。
   `.gitignore` 已兜底（`data/`、`*.pem`、`mfa-key`、`*.sqlite*` 等），但用户提交前仍应核对
   `git status`。测试一律使用操作系统临时目录。
4. **单进程单实例**：按账号限速、全站带宽封顶、本地存储对账都是进程内状态，**不可 cluster / 多副本**。
   SQLite `locking_mode=EXCLUSIVE` 会阻止第二个实例（报 `database is locked`）。
5. **`X-Deer-Surface` 是客户端自述、可伪造**，安全边界只在服务端。文档不要写「前后台隔离」。
6. 本机是 Windows + PowerShell，Node 命令直接 `node` 即可。

## 5. 关键设计约束（改代码前请确认没破坏）

- 上传必须 `multipart/form-data` + `X-File-Size` 声明，服务端核验实际字节，失败不发布。
- 上传落盘走 `rename`，**`EXDEV` 时回退 `copyFile`**（ossfs 跨设备），失败/取消要清理两端。
- 网页上传的物理名只用 UUID（`<DATA_DIR>/files/<uuid>`）；原始文件名只是元数据。
- **本地第二存储**（`LOCAL_FILES_DIR`，留空 = 关闭）：
  - 只扫描 `LOCAL_FILES_DIR`，**绝不列对象存储**；`source='oss'` 的记录永远不由本地扫描删除。
  - 登记 = 保留原始名 + 移动字节到 `.objects/<uuid>` + 写 `source='local'`/`localName`/`localFolder`。
  - **同文件夹同名一律拒绝**，绝不覆盖；被拒文件留在落地区等人工处理。
  - `mode='startup'` 只增不删（挂载失败不能清空账目）；`mode='manual'`（后台刷新）才删记录、清孤儿。
  - **删除的前提是 `.objects` 目录在本轮之前就存在**：否则视为「存储未挂载」，一律不删，
    返回 `unmounted: true`（挂载失效时"字节不见了"是假的，删了就再也认不回来）。
  - 可见性默认 `private`，归属「第一个启用的管理员」（`files.ownerId` 有外键，没有管理员时返回 `pending`）。
  - `LOCAL_FILES_DIR` 指向的目录必须**可写**：容器根文件系统只读，创建失败会让服务
    **拒绝启动**（`启动失败：无法创建本地文件目录 …`），不允许静默降级。
    默认值 `/app/data/local-files` 在数据卷内，本来就存在且可写，**不需要任何挂载**；
    只有改用卷外路径（B 方案）时才必须补绑定挂载。
- 日志分两处：`logs` 只放**关键操作白名单**（`OPERATION_ACTIONS`），`request_logs` 放**全部请求**；
  两者同时按天写入 `data/logs/YYYY-MM-DD.log`，早于 7 天的日期打包为 `data/logs/archive/*.tar.gz`。
- 日期按 **UTC** 划分；当天即使无事件也要有文件。
- 生产启动有强制自检：缺 `COOKIE_SECURE=true`、HTTPS `PUBLIC_ORIGIN`、`TRUSTED_PROXIES`
  或管理员网络配置（或 `ADMIN_ACCESS_MODE=mfa-only`）会**拒绝启动**。

## 6. 验证边界（不得外推）

**已做**：全部 `server/` 与 `public/` 脚本 `node --check`；逐个直接执行 8 套测试（结果见第 1 节）；
本地第二存储的端到端探针（`tests/local-store.test.mjs`：原始中文文件名、子目录映射、SHA-256、
下载内容比对、同名/改内容拒绝、幂等重跑、缺文件删记录、**未挂载时拒绝删除**、启动只增不删、
OSS 上传不受影响）；`tests/disk-usage.test.mjs` 覆盖挂载解析与角色标注；
启动期配置错误的**真实退出码实测**（`LOCAL_FILES_DIR` 指向不可创建路径 → 一行中文错误 + `exit 1`）；
带宽基准 64.03 s / 255.89 KiB/s（上限 256 KiB/s）；256 MiB 大文件 SHA-256 一致。

**未做，请接手后补**：

- **真实浏览器验收**。以下都只有静态检查或单元测试，从未视觉确认：前后台布局的间距与对齐、
  侧栏拖动改宽、路径行「后退/前进/返回上一级」三按钮、概览的挂载分区卡片、
  长表格滚动、移动端（≤768px）表现、文件详情弹窗里「删除文件」的右对齐。
- 本地存储的**生产路径**未实测：`rename` 跨设备回退、ossfs 与本地目录同时存在时的行为。
- **用户的真实 `compose.yaml` 未在服务器上试跑**：本地只验证了「未挂载时报错退出」这条路径，
  没有验证绑定挂载生效后的登记流程在 Linux + Docker 下的表现。
- Docker 构建、OpenResty 语法与限流、任何服务器操作。
- `npm test` 未整体跑过（沙箱 `EPERM`，见第 1 节）。

## 7. 打包与交付（从 0.4.3 起：增量包）

用户要求：**每次打包只包含本次更新的文件，不包含之前版本的旧文件。**
`scripts/build-release.mjs` 因此支持两种模式（都只写 `.release/`，不碰 git）：

```sh
# ① 全量包（只在需要给「落后很多版本」的服务器一个起点时用）
node scripts/build-release.mjs <版本> <日期>

# ② 增量包：只收与上一版包内容不同的文件（日常都用这个）
mkdir -p .release/.baseline/<上一版>
tar -xzf .release/deer-drive-<上一版>-upgrade-<日期>.tar.gz \
    -C .release/.baseline/<上一版> --strip-components=1
node scripts/build-release.mjs <新版本> <日期> --since .release/.baseline/<上一版>

# ③ 归档与哈希（从 Node 里 spawn tar 会 EPERM，所以 tar 由 pwsh 执行）
cd .release && tar -czf deer-drive-<版本>-upgrade-<日期>.tar.gz deer-drive-<版本>-upgrade-<日期>
node scripts/build-release.mjs <版本> <日期> --hash
```

脚本的三道保险（缺一个就可能发出错包）：

1. **进包的每个文件都与工作区逐字节比对**，不一致就构建失败——
   挡住「暂存目录没删干净 → 发出去的是上一版内容」，这个坑在 Windows 上真实发生过
   （`.release` 里的暂存目录被文件索引/杀软短暂占用，`rm` 报 `EBUSY`；现在会重试，
   仍失败则复用该目录，靠字节比对兜底）。
2. **`--since` 会先校验基线目录像不像一个解压好的包**（必须有 `server/app.mjs`），
   避免把基线写错导致"增量包"变成几乎空包。
3. **基线里有、当前源码已经没有的文件会告警**：`cp` 覆盖式升级删不掉旧文件，
   必须由运维手工清理（历史上没有这种情况，但要说清楚）。

包内**永远不含**：`data/`、`.env`、密钥、`node_modules/`、`.qa/`、`.release/`、`tests/`。

**交付物**（2026-09-14 收尾时核对）：

| 包 | 作用 |
| --- | --- |
| `deer-drive-0.4.2-upgrade-2026-09-13.tar.gz` | **全量基线**，0.3.0 → 0.4.2（已部署到生产），哈希 `4C234599…`，不要再重打 |
| `deer-drive-0.4.3-upgrade-2026-09-13.tar.gz` | 增量包（17 个文件），0.4.2 → 0.4.3，历史件 |
| `deer-drive-0.4.4-upgrade-2026-09-13.tar.gz` | 历史完整包，已由 1.0.0 取代 |
| `deer-drive-1.0.0-upgrade-2026-09-13.tar.gz` | 09-13 的完整包，**已由 09-14 包取代，不要再交付** |
| `deer-drive-1.0.0-upgrade-2026-09-14.tar.gz` | **当前正式完整包**（46 个文件），不依赖任何旧包 |

1.0.0 是完整包，服务器不管停在哪个版本都直接覆盖安装；
升级前可用 `PRAGMA user_version` 确认（必须是 **7**，否则说明 0.4.2 没上）。
完整包内只有 `compose.example.yaml`，**不会**覆盖线上 `compose.yaml`。

## 8. 建议的接手顺序

1. 按第 1 节逐个跑测试，确认基线（23 / 15+1跳过 / 4 / 2 / 3 / 18 / 2 / 17 / 18 项 / PASS）。
2. 起本地实例（`npm start`，前台 `http://127.0.0.1:3100/`、后台 `/admin/`），按第 6 节清单做浏览器验收。
3. 改过源码后按第 7 节重新打包（完整包或增量包）并重算 SHA-256。
4. 补 P3-4 前台分页，或先做 P2 的死 CSS 清理（配浏览器验收）。
5. **每轮结束更新本文件**：进度、测试结果、下一步。

---

## 2026-09-14 第九段：1.0.0 交付收尾（上一轮 Agent 被额度中断后续做）

**背景**：上一轮 Agent 在把 1.0.0 完整包重新生成为 `2026-09-14` 日期时被账号额度打断。
它已经把**暂存目录**写到最终状态，但**没有归档**：`.release/` 下只有
`deer-drive-1.0.0-upgrade-2026-09-14/` 这个目录，既没有 `.tar.gz`，也没有 `.sha256.txt`。
而 `README.md`、`project.md`、`HANDOVER.md` 都已按 09-14 包名写好——**文档指向一个不存在的交付物**。
本轮只做收尾，没有改任何 `server/` 或 `public/` 代码。

**做了什么**：

1. 用 `node scripts/build-release.mjs 1.0.0 2026-09-14` 重出暂存目录，脚本自校验
   「每个进包文件与工作区逐字节一致」通过，**46 个发布文件**。
2. `tar -czf` 归档 + `--hash` 写 `.sha256.txt`。
3. **交付前验证**（HANDOVER 第 4 节要求的两步，完整包只做 B 与解包核对）：
   - 解包 46 个文件，与工作区逐字节比对 **0 处不一致**；禁用路径扫描无命中；包内版本号 `1.0.0`。
   - 把包解到 `.qa/reconstruct` 后跑 `node .qa/verify-package.mjs` → `{"result":"PASS","version":7,"columns":12,"files":2}`。
   - 记录哈希与实际文件哈希一致。
4. **全套测试重跑**（逐个文件，2026-09-14）：`app` 23/23、`security` 15 通过 + 1 条件跳过、
   `catalog` 4/4、`theme` 2/2、`sidebar-resize` 3/3、`disk-usage` 18/18、`local-store` 2/2、
   `overview` 16/16、事件日志 18 项 PASS、限速基准 64.09 s / 255.64 KiB/s（上限 256）、
   256 MiB 大文件 SHA-256 一致（`0edcea15…`，同进程峰值 366.3 MiB）。
5. 同步文档：`project.md` 第 0~8 节从「0.4.3 状态」改为 1.0.0 现状（含交付物表与测试基线），
   `HANDOVER.md` 第 2 节交付物表与收尾清单。

**踩到的坑（本机环境）**：`app.test.mjs`（约 62 s）和 `security.test.mjs`（约 60 s）串在一条命令里
跑会撞上 120 秒执行超时，看起来像卡死——分开跑就好，已写进第 1 节。

**核对用户需求时发现并修掉一个真实缺陷（HTML 里混进了 diff 标记行）**：

- `public/index.html:150,179` 与 `public/admin.html:172,201` 各有一行以 **`+ `** 开头
  （`+    <dialog id="accountDialog" …>`、`+    <dialog` 换行写法）。
  这是把「带 `+` 前缀的 diff 片段」当补丁粘贴留下的残渣：浏览器把那个 `+` 解析成 `<body>` 里的
  一个文本节点，**会在页面顶部渲染出一个孤立的「+」**。
- 前面所有断言都没抓到它——`html.includes('id="accountDialog"')` 这类子串匹配对多余前缀不敏感，
  这正是「无浏览器验收」的盲区被暴露出来的一次。
- 已删掉这 4 处前缀；`127.0.0.1:3100` 实测 `/`、`/index.html`、`/admin/`、`/admin.html`
  四个响应里的杂散 `+` 行归零。
- 新增回归断言 `tests/overview.test.mjs`「发布的标记文件中没有误入的 diff 标记行」，
  对 `index.html`/`admin.html`/`styles.css`/`app.js`/`admin.js`/`security-ui.js`/`catalog.js`
  逐行拒绝 `^\s*\+`；并用**旧包里的坏副本**反证过这条断言确实会失败（不是空跑）。
  另把个人中心的两条顺序契约也补进同一测试（两个入口都必须经过身份验证页；
  `/api/mfa/reset` 的挑战只在 `/api/identity/verify` 成功之后请求）。概览测试 16 → **17**。

**"验证当前密码接口不存在"的核查结论（2026-09-14 追加）**：接口存在且可用，缺的是**文档**。

- 代码实证（`.qa/identity-probe-authed.mjs`，真实会话，三个状态码成一组的证伪风格）：
  `POST /api/identity/verify` 传 `action:"bogus"` → **400 参数不合法**；
  传对形状但错密码 → **400 当前密码不正确**；传对密码 → **200 `{verification}`**；
  用该令牌去 `/api/mfa/reset` → **403**（绑定 action，改密令牌不能重置 2FA）；
  重放同一令牌 → **403**（一次性）。对照组：未知路由 → **404 接口不存在**。
  两个状态码集合互不重叠，能证明路由**存在**，不是靠读代码推断。
- `127.0.0.1:3100` 上正在跑的实例与工作区**逐字节同版本**（`/app.js`、`/admin.js`、
  `/security-ui.js`、`/index.html`、`/admin.html` 五个响应全部 `identical=true`），
  页面里 `accountDialog`/`identityDialog`/`passwordDialog` 等 id 齐全 → 浏览器可正常走到该接口。
- **真实缺口**：`project.md` 的接口清单里**从来没有** `/api/identity/verify`、
  `/api/mfa/reset`、`/api/mfa/reset/confirm` 三条路由（同一清单列了其它所有路由），
  所以才像"接口不存在"。已补全三条的契约说明（参数、状态码、令牌的 action 绑定与一次性）。
- 新增回归断言 `tests/overview.test.mjs`「每个对外路由都写进了 project.md 的接口清单」：
  从 `allowedMethods()` 抽出全部 22 条路由，逐条要求在 `project.md` 中出现。
  用**旧包里的 project.md** 反证过它会失败（当时报出 `/api/mfa/reset/confirm` 未记录）。
  概览测试 17 → **18**。

**用户那轮需求的逐条复核结论**（全部已实现，均在包内）：

| 需求 | 实现位置 | 复核 |
| --- | --- | --- |
| 普通用户没有 2FA 要显示「创建 2FA」而不是「重置 2FA」 | `public/app.js:593` 按 `state.user.mfaEnabled` 切换文字；`server/app.mjs:522` 在 `/api/me`/`/api/admin/session` 下发该布尔值 | 一致；无 2FA 用户拿到 `false` → 「创建 2FA」 |
| 头像打开个人中心，给出「修改密码」与按状态的「创建/重置 2FA」 | `public/index.html`/`admin.html` 的 `accountDialog`；`app.js` 的 `account` 分支 | 一致 |
| 无论哪种操作都要先验证当前密码再进下一页 | `identityDialog` → `POST /api/identity/verify` 签发一次性、5 分钟、绑定用户/会话/IP/**操作类型**的内存令牌；`consumeIdentity()` 校验 `action` | 一致，且改密令牌不能拿去重置 2FA |
| 密码 ≥8 位且必须含字母、数字、特殊字符 | `server/validation.mjs` 与 `server/app.mjs` 的 `passwordValid()`；前端 `pattern` 同步 | 一致 |
| 除这一句规则提示外不要别处加文字提示 | 全库只有 `admin.html:231` 与 `index.html:209` 两处，各自都只在密码页内 | 一致 |

**未做**：真实浏览器验收（第 6 节）依旧没做；我试过用本机 Chrome 无头截图，沙箱下
Chromium 的 mojo 进程通信要开命名管道，直接 `拒绝访问 (0x5)`，`--single-process` 也一样，
所以那个孤立的「+」是靠**服务端真实响应文本**抓到的，不是靠眼睛。本轮**没有**触碰生产、
没有执行任何 git 写操作。

---

# 历史与细节

## 2026-09-13 本地第二存储（`LOCAL_FILES_DIR`）设计与验证

**需求（用户逐条确认的最终意图）**：服务器之间互传文件时，把文件（**原始文件名**）放进一个
挂载到容器里的宿主机目录，网站必须自动登记并出现在下载站；**不要做导入按钮**，服务器内部互传
应在内部解决；本地目录本身也是一个**文件目录**（不是 APP 数据目录）；同一文件夹内**只允许一个
同名文件**；子目录对应下载站的文件夹。

**为什么需要它**：生产把 ossfs 挂在 `<DATA_DIR>/files`，挂载语义是「盖住这个路径」，
所以宿主机 `/var/lib/docker/volumes/index_deer-data/_data/files` 被遮蔽——放进去的文件容器看不到，
重启后还会被当成孤儿删掉；而手动拷进文件目录也不会出现在列表里，因为**列表由数据库记录决定**。
同一挂载点无法同时承载 OSS 与本地文件，所以必须用**另一个路径**（`LOCAL_FILES_DIR`）而不是复用。

**数据模型**（`server/db.mjs`，`user_version` 5 → 7，就地 `ALTER TABLE`，不重建表）：

| 列 | 含义 |
| --- | --- |
| `files.source` | `'oss'` = 网页上传（字节在 `<DATA_DIR>/files/<uuid>`）；`'local'` = 本地目录登记（字节在 `<LOCAL_FILES_DIR>/.objects/<uuid>`） |
| `files.localName` | 仅 `source='local'`：字节在 `.objects/` 下的物理名（= 记录 id） |
| `files.localFolder` | 仅 `source='local'`：登记时所在的子目录 |

已有记录迁移时补为 `'oss'` / `''` / `''`。`storedPath(file)` 按 `source` 决定读写哪个存储，
所以删除、下载、限速都不用关心文件来自哪里。

**登记（对账）规则**（`server/app.mjs` 的 `reconcileLocalFiles({mode})`）：

1. `walkLocalFiles()` 递归遍历 `LOCAL_FILES_DIR`：跳过顶层 `.objects/`、符号链接与非常规文件
   （socket/FIFO/设备），普通文件记下 `{folder, name, full}`。
2. 逐文件算大小与 SHA-256（`hashFile()`，`CHUNK_SIZE` 分块，内存恒定）；**单个文件读不了只跳过**，
   不会中止整轮。
3. 若 `folder + name` 已有 `source='local'` 记录：**一律拒绝**并计入 `conflicts`
   （同内容 `duplicate-name`，不同内容 `content-changed`），**原记录与原字节都不动**，
   被拒文件留在落地区等人工处理。
4. 新文件：`randomUUID()` 作记录 id 与物理名，`rename` 到 `.objects/<id>`（`EXDEV` 回退
   `copyFile` + `unlink`，ossfs 跨设备时用得上），然后写记录：
   `name` = 原始文件名，`folder` = 子目录，`visibility='private'`，
   `ownerId` = 第一个启用的管理员。**插入失败会把文件 `rename` 回落地区**，不让账目与字节脱节。
5. `mode='manual'`（后台刷新）才做删除：记录在但 `.objects/<localName>` 不在 → 删记录与链接；
   另清理 `.objects/` 里**没有记录**的孤儿字节（上一轮在「移动完成、写库之前」被中断留下的）。
   `mode='startup'`（进程启动）**只增不删**——挂载失败时目录会看起来"全空"，删除会把账目清空。
6. 数据库里还没有启用的管理员（全新安装）时返回 `pending: <发现数>`，不登记也不删除，
   下一次对账补上（`files.ownerId` 有外键，没有管理员根本无法插入）。

**安全边界**：只扫 `LOCAL_FILES_DIR`，**从不列举对象存储**（代价大，且会把不属于本站的对象收编）；
`source='oss'` 的记录不会因为本地目录没有同名文件而被删；未配置 `LOCAL_FILES_DIR` 时该功能整体关闭，
`POST /api/admin/reconcile` 返回 400。

**接口与界面**：`POST /api/admin/reconcile`（已加入方法白名单）返回
`{localDir, scanned, registered, removed, skipped, conflicts, owner, pending}`；
后台「文件管理」与下载站的刷新按钮都调用它，提示文案为
「已同步本地目录：新增 N 条，移除 N 条，拒绝 N 个同名/内容冲突」，有冲突时用错误色提示。

**验证（`tests/local-store.test.mjs`，2/2 通过）**：
原始中文文件名 `季度报表.zip` 与子目录 `客户资料/合同.pdf` 被登记为原始名/正确文件夹/正确 SHA-256，
下载字节与源文件一致，落地区被清空且字节出现在 `.objects/<id>`；同名同内容 → `duplicate-name`、
同名不同内容 → `content-changed`，两种情况下原记录与下载内容都不变，被拒文件仍在原地；
空目录重跑幂等（0 新增 / 0 移除）；同名不同文件夹互不影响；删掉 `.objects/<id>` 后手动对账删记录；
重启（启动模式）登记新文件但**不**删除字节缺失的记录；OSS 上传的记录与字节在整个过程中不受影响。
另有 `tests/disk-usage.test.mjs` 覆盖挂载解析，全套测试见开头「交接说明」第 1 节。

**未验证**：真实浏览器操作、真实 ossfs 挂载上的 `rename`/`EXDEV` 回退、生产环境。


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
- SQLite 存账号、会话、文件元数据、临时链接和日志。网页上传的字节以 UUID 命名不可变存储，原始文件名只是元数据（不参与磁盘路径）；本地第二存储登记进来的文件保留原始文件名，字节放在 `<LOCAL_FILES_DIR>/.objects/<uuid>`（见上文「本地第二存储」一节）。
- 前台 `/`：顶部导航、目录筛选、资源列表，保留全部文件、我的文件、上传下载、权限切换和个人账号设置；公开文件使用 `public` API 值，数据库兼容保留历史 `shared` 值。
- 后台：管理站已迁到 `ADMIN_ORIGIN` 配置的独立域名（生产为 `https://console.download.reversedeer.com/`），
  根路径即管理站。**旧路径 `/admin`、`/admin/`、`/admin.html` 现在一律返回 404**（不再 308 跳转），
  `/api/admin/*` 仍保留为管理业务接口。**未配置 `ADMIN_ORIGIN` 时后台页面完全不可达**：`/admin`、`/admin/`、
  `/admin.html` 一律 404（路由顶部的无条件守卫），而管理页只在 `ADMIN_ORIGIN` 那个 Host 的根路径渲染。
  本地要看后台必须配一个与 `PUBLIC_ORIGIN` **Host 不同**的 `ADMIN_ORIGIN`，例如
  `PUBLIC_ORIGIN=http://127.0.0.1:3100` + `ADMIN_ORIGIN=http://localhost:3100`，然后打开 `http://localhost:3100/`。
  普通账号不能登录后台，也不能调用后台会话与管理 API。详见 `deploy/admin-domain.md` 与 `deploy/passkeys.md`。
  注册站是第三个域名（`ACCOUNT_ORIGIN`），根路径即注册页，详见 `deploy/account-domain.md`。
  三个 origin 必须互不相同，注册域名的可访问路径在 `server/app.mjs` 里是**显式白名单**：新增路由不会自动对它开放。
- 账号与会话数据复用，不另建一套后台账号库；管理员已有有效会话时可以直接打开后台。地址分离不等于独立域名或两个服务进程。前台不加载 `admin.js` 或用户编辑表单，后台入口由服务端角色权限保护。
- UI 使用银灰与森林绿，提供默认跟随系统及可手动切换的深浅色；Manrope 本地字体搭配系统中文字体，Tabler 图标，保留已有鹿形品牌标志。无运行时 CDN。
- 账号默认由管理员发放：后台「用户管理」可直接建号，或在「邀请码」页生成**注册邀请码**交给用户自助注册。
  **注册站是第三个独立域名**（`ACCOUNT_ORIGIN`，生产为 `https://account.download.reversedeer.com/`），只提供注册：
  不提供登录、不下发任何会话 Cookie，注册成功后自动返回下载站登录。注册站按 Host 归属 surface，与其他两个域名零 Cookie 共享。
  **生产环境未配置 `ACCOUNT_ORIGIN` 时 `POST /api/register` 一律 404**（失败关闭），避免代码已升级但域名未配好时在下载站开出免认证建号入口。
  邀请码在库里保存**明文 `code`**（后台列表直接显示并可复制，便于重发，不必重新生成）外加一份 `codeHash`
  作为唯一索引与查找键；这是刻意的取舍——库或备份被读到就等于拿到可用邀请码。用尽即写入永久失效时间戳，
  数量只能上调且必须大于已使用数量，用尽后只能删除。
  管理员管理所有文件/用户；普通用户拥有上传、下载、删除自己文件和切换自己文件权限的能力。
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
| public/admin.html / admin.js | 后台独立文档、管理员页面与用户 / 邀请码表单代码 |
| public/account.html / account.js | 注册站独立文档与注册逻辑（密码强度检测、成功后重定向下载站），不加载 `app.js` |
| public/login-envelope.js | 登录与注册共用的「挑战 + RSA/AES 密封信封」模块，两侧都只经它提交凭据 |
| public/app.js | 共用登录、文件传输、对话框与页面基础逻辑 |
| public/upload-hash.js | 分块 SHA-256、文件持有证明与上传免传预检 |
| public/upload-hash-worker.js / vendor/sha256.js | 上传校验 Worker 与本地 hash-wasm SHA-256 资源 |
| public/styles.css / theme.js | 统一设计变量、独立页面布局、深浅主题与响应式样式 |
| public/icons.svg / web.ico / fonts/ / licenses/ | 本地图标、站点图标、字体及其许可证 |
| scripts/build-assets.mjs / deer-mark.svg | 从锁定依赖构建本地静态资源，保留品牌标志 |
| tests/app.test.mjs | 使用临时目录的真实 HTTP 集成测试（当前唯一与源码契约一致的测试） |
| tests/registration.test.mjs | 注册与邀请码端到端测试：核销并发、限流、统一失败文案、三域名 Host 归属、生产失败关闭 |
| tests/security.test.mjs | 安全测试，**已失效**（无 Origin、明文登录、旧角色），待修 |
| tests/transfer-benchmark.mjs | 64 秒、8 连接合计限速验收 |
| tests/large-file.mjs | 256 MiB 流式上传下载及哈希校验 |
| tests/browser-fixture.mjs | 独立 .qa 临时账号/文件用于浏览器验证，非正式初始化 |
| Dockerfile / compose.yaml / .env.example | 后续容器部署文件，仅本地准备，尚未构建或远程使用 |
| deploy/openresty.conf.example | 后续新建 HTTPS 网站的代理片段，待核验网络后使用 |
| data/ | 正式本地运行数据，禁止提交；首次启动生成 setup-token |

写接口带 `X-CSRF-Token`（该会话的独立 token，来自 challenge 响应或 `/api/me`），并同时校验精确 Origin 与 Host；不再使用 `X-Requested-With`。会话 Cookie 为 HttpOnly、SameSite=Strict，空闲 1 小时滑动续期。HTTPS 部署设置 COOKIE_SECURE=true 和 PUBLIC_ORIGIN。

- GET /api/health：Docker 健康探针，无需认证，不暴露受保护状态。
- POST /api/files/upload-check：请求体为 `{size?}`。已登录用户可先按大小筛选上传存储的候选；没有同大小对象则返回 `{uploadRequired:true}`，跳过客户端扫描。有候选或未提供 size 时签发一次性持有挑战，绑定当前会话、10 分钟有效，不接收文件 hash。客户端仍须提交完整内容的持有证明才能复用私有文件。
- POST /api/files/upload-reuse：提交 `{challenge, sha256, proof, size, name, folder, visibility}`；`proof=SHA-256(UTF-8(nonce) || 完整文件字节)`。验证通过且存储有效时返回 201 并创建用户文件索引；未命中或证明不符时返回 `{uploadRequired:true}`，客户端走原 multipart 上传。沿用 Origin、CSRF、账号状态、单文件上限和账号配额校验。
- GET /api/status；POST /api/setup：校验初始化令牌，一次性创建管理员。
- GET /api/auth/challenge：发放一次性登录 challenge（60 秒、绑定来源 IP），返回 RSA 公钥、nonce、timestamp 与 csrfToken。
- POST /api/login、POST /api/admin/login：接收 RSA+AES-GCM 加密信封，不接受明文；管理员强制 TOTP。
- POST /api/auth/mfa：完成认证器绑定或校验动态码；POST /api/admin/reauth：管理员重新验证（密码 + 新动态码），换取 24 小时二次验证有效期。
- POST /api/logout、POST /api/sessions/revoke-all、GET /api/me、POST /api/onboarding/complete。
- **POST /api/identity/verify**：个人中心两步流程的入口。请求体 `{currentPassword, action}`，
  `action` 只能是 `'password'` 或 `'mfa'`。密码错误返回 400「当前密码不正确」，
  成功返回一次性 `verification` 令牌。令牌 5 分钟有效，绑定**用户 / 会话 / 客户端 IP / action**，
  用掉即失效；`action='password'` 的令牌**不能**用于重置 2FA，反之亦然。
  （1.0.0 之前不存在此接口；个人中心的「修改密码」「创建/重置 2FA」两个入口都必须先过它。）
- **POST /api/mfa/reset**：请求体 `{verification}`（`action='mfa'` 的令牌），返回 202 与
  `{mfaRequired, enrollment, challenge, username, secret}`。`enrollment` 由服务端按账号
  **是否已绑定**计算，普通用户无 2FA 时为 `true`，界面据此显示「设置双重验证」；
  `secret` **仅在此次挑战中返回**，确认后只以加密形式存入 SQLite。
- **POST /api/mfa/reset/confirm**：请求体 `{challenge, code}`，校验动态码后写入新密钥，
  并撤销其他会话、临时链接与管理员可信凭据；**确认成功前旧认证器一直有效**。
- POST /api/password：请求体 `{verification, newPassword}`（`action='password'` 的令牌），
  新密码至少 8 位且必须含字母、数字和特殊字符；成功后仅保留调用者本会话，其余会话与链接全部失效。
- **通行密钥（WebAuthn）**：个人中心 → 通行密钥，列表、创建、解绑；创建与解绑都必须先用当前密码
  换取身份令牌（`/api/identity/verify`，`action='passkey-create'` 或 `'passkey-delete'`）。
  每账号最多 **5** 条凭据，前后台共享该上限；浏览器需 HTTPS 且支持 WebAuthn。
  注册要求 `residentKey` + `userVerification`，使用 `none` attestation，不收集设备证明证书。
  RP ID 取 `ADMIN_ORIGIN`/`PUBLIC_ORIGIN` 的公共可注册域（生产为 `download.reversedeer.com`，
  console 子域共享同一 RP ID），但每个挑战仍绑定**精确 Origin**。
  - `GET /api/passkeys`：列出当前账号的凭据（不含公钥等敏感字段）。
  - `DELETE /api/passkeys`：请求体 `{verification, id}`，解绑指定凭据。
  - `POST /api/passkeys/register/options`：请求体 `{verification, name}`，返回注册挑战与选项。
  - `POST /api/passkeys/register/verify`：请求体 `{challengeId, response}`，校验并保存凭据。
  - `POST /api/passkeys/login/options`：请求体 `{challenge?}`，未登录时签发登录挑战。
  - `POST /api/passkeys/login/verify`：请求体 `{challengeId, response}`，通过设备用户验证后直接签发会话，
    不再要求 TOTP。详见 `deploy/passkeys.md`。
- GET /api/admin/session：校验管理员角色后返回当前账号信息。
- GET /api/files?scope=all|mine&q=&page=0&pageSize=200&sort=&direction=：可见文件分页，返回 files、total、hasMore；page 从 0 开始，pageSize 为 1–500（默认 200），每页沿用相同权限与搜索条件。`scope=shared` 已删除。
- POST /api/files?name=&folder=&visibility=public|private：multipart/form-data 单文件流，默认 public，必须带 `X-File-Size` 声明字节数，服务端核验实际字节，失败不发布。
- GET/POST /api/folders：列出当前账号可见的文件夹，或创建文件夹（支持多级路径，空文件夹会保留）；DELETE /api/folders/:path：仅可删除目录树内没有文件的本人文件夹或管理员文件夹，并会一并删除其空子文件夹。
  **`folders` 返回的是记录而不是路径字符串**：`{path, ownerName, createdAt}`。`/api/files` 的响应同形。
  文件夹的创建者与创建时间存在 `folders.ownerId` / `folders.createdAt`；**启动时会为"只因为里面有权文件才存在"的目录补记录**
  （取该目录下最早文件的属主与时间），所以每个能显示出来的目录都有创建者与创建时间可显示。
  管理员文件页对文件夹行显示这两项，下载站**不显示**（避免向普通用户暴露他人用户名）。
- POST /api/files/paste：文件所有者或管理员将剪切的 `fileIds` / `folderPaths` 粘贴到 `destination`，支持目录树整体移动，实际文件字节不移动。
- GET/HEAD /api/files/:id/download：登录下载，单区间 Range、206/416、ETag、If-Range、If-None-Match。
- PATCH /api/files/:id/visibility：文件所有者或管理员切换 public/private；DELETE /api/files/:id：删除；传输中返回 409。
- PATCH /api/files/:id/name：文件所有者或管理员重命名；POST /api/files/:id/copy：将可读文件复制到指定目录，副本归当前用户且默认私有。
- DELETE /api/admin/users：管理员批量删除用户及其文件、会话和临时链接，`{ids:[...]}`，始终保护当前管理员和最后一个启用管理员。
- POST /api/files/:id/link、DELETE /api/files/:id/links：生成/撤销链接。生成时可传 `expiresInMs`，省略时采用服务端上限；GET/HEAD /d/:token 下载。
- GET/POST /api/admin/users、PATCH /api/admin/users/:id：用户管理；保护最后一个启用管理员。
- GET /api/admin/stats、GET /api/admin/logs：统计及最近 200 条**关键操作**（`logs` 表）。
- GET /api/admin/requests?limit=：最近 N 条**全部 HTTP 请求**（`request_logs` 表，默认 500、上限 2000），返回 requests、total、limit。
- **POST /api/register**：注册站专用，是唯一一个无需任何凭据即可写入账号的接口。请求体是与登录相同的加密信封，
  解密后为 `{code, username, password, challengeId, nonce, timestamp}`；校验一次性挑战（绑定精确 Host）、CSRF 头与 Origin 后，
  在**同一个 `BEGIN IMMEDIATE` 事务**内以条件 UPDATE 核销邀请码并建号，**不签发会话、不设 Cookie**。
  三重成本约束：按来源地址 3 次/小时、全局认证预算（`withAuthBudget`）包住 argon2id 哈希、一次性挑战不可重放。
  邀请码不存在 / 已过期 / 已用尽对外统一返回「邀请码无效或已失效」，避免被用来枚举有效码。
  密码规则与建号一致：至少 8 位且含字母、数字、特殊字符（**不要求**同时有大写和小写）。
- **POST /api/register/available**：注册页"用户名是否被占用"的实时探测。与注册走**同一套密封信封**，
  明文只含 `{code, username, challengeId, nonce, timestamp}`（**不带密码**）；挑战一次性、绑定精确 Host，
  Origin 与 CSRF 校验同注册。**必须凭一个可核销的邀请码**才能使用——否则它就是一个无需邀请码的
  账号枚举预言机；邀请码无效/过期/用尽一律返回与注册相同的「邀请码无效或已失效」。
  返回 `{available}`，**不签发会话**；独立限流桶 `register-check`（60 次/分钟/IP）。
- **GET/POST/DELETE /api/admin/invites、PATCH /api/admin/invites/:id**：邀请码管理，仅管理员，`/api/admin/*` 只在管理域名可用。
  GET 列表返回**明文 `code`**、备注、`已使用 / 总数`、状态（`active` / `used` / `expired`）、有效期与创建者；
  `codeHash` 只作查找键，**任何响应都不返回**。后台「邀请码」页是**每个邀请码一张卡**的列表（无整页外框、
  邀请码为不带边框的纯文本、使用量不带进度条、行操作收敛到 ⋯ 菜单里的编辑与删除，没有勾选与批量删除）；
  POST 请求体 `{note, maxUses, expiresInHours, downloadRate, uploadRate, quotaBytes, maxConnections}`；
  PATCH 可改备注与有效期，未用尽时可上调数量（**必须严格大于已使用数量**），已用尽返回 409；
  DELETE 请求体 `{ids:[...]}` 物理删除，删除记录写入关键操作日志（含删除时的 `已使用/总数`）。

## 本地运行与验收

需要 Node.js 24.14+（24 系列），无额外依赖。

    npm.cmd start

前台 http://127.0.0.1:3100/；注册页（未配 `ACCOUNT_ORIGIN` 时的开发回退）http://127.0.0.1:3100/account.html，只监听本机。
**后台没有路径入口**：`/admin/` 与 `/admin.html` 恒为 404。本地要打开后台，必须按上一节配 `ADMIN_ORIGIN`
（与 `PUBLIC_ORIGIN` 的 Host 不同），再从该 Host 的根路径进入；只配 `PUBLIC_ORIGIN` 时后台**页面**不可达，
但 `/api/admin/*` 仍可用（集成测试就是这样直接打接口的）。
全新数据目录的首次初始化在后台完成：打开 data/setup-token，将令牌填入后台初始化页，自选管理员用户名以及至少 8 位、同时包含字母/数字/特殊字符的密码。没有默认密码，初始化成功后令牌文件删除。当前本地 data 已完成初始化，应使用已有账号登录，不能重置用户数据。

    npm.cmd test

`node --test` 会为每个测试文件派生进程；当前受限沙箱下 spawn 被拒绝（`EPERM`）。改为**逐文件直接执行**即可运行，结果见下文「本轮测试结果」。
全部 `server/` 与 `public/` 脚本 `node --check` 语法检查通过。
现成静态资源已随项目保存，运行仍无需安装依赖。修改图标/字体资源时运行 `npm.cmd ci` 和 `npm.cmd run build:assets`；两个 npm 开发依赖版本固定在 package-lock.json。
环境变量：HOST（127.0.0.1）、PORT（3100）、DATA_DIR（data）、MAX_FILE_BYTES、MIN_FREE_BYTES、COOKIE_SECURE、PUBLIC_ORIGIN、ADMIN_ORIGIN、ACCOUNT_ORIGIN（注册站；留空即关闭自助注册，生产留空时 `POST /api/register` 返回 404）、TRUSTED_PROXIES、ADMIN_ALLOWED_IPS、ADMIN_ACCESS_MODE、GLOBAL_DOWNLOAD_RATE（默认 12500000 = 100 Mbit/s，0 关闭）、GLOBAL_UPLOAD_RATE（默认 0）、REQUEST_LOG_LIMIT（默认 50000，0 关闭请求日志）。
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

### 2026-10-22 上传按 sha256 去重（blob 引用计数）

- `server/db.mjs` 新增 `blobs`（`id`/`sha256`/`size`/`source`/`refCount`）+ `blobs_sha256` 索引，`files` 新增 `blobId TEXT NOT NULL DEFAULT ''`。每条 files 行只是一条索引；blob 的 id 就是"第一个写入这份字节的 files 行 id"，所以物理文件名仍是 `<DATA_DIR>/files/<files.id>`，目录布局不变、历史文件一个都不用搬。
- 上传（`server/app.mjs` 的 `upload`）：算完 sha256 后由新的 `reusableBlobId()` 找一条"库里有行、磁盘上确实还躺着同尺寸普通文件"的 blob。命中就不落盘，只插索引并 `refCount+1`；没命中才把 `tmp/<id>.part` rename 到 `files/<id>`（保留 EXDEV → copyFile+unlink 分支）。最多两轮，覆盖"命中的 blob 在事务开始前被并发删掉"的窗口。
- 同一个 `DatabaseSync` 连接被全进程共享，事务跨 `await` 会把别的请求卷进来，因此 `BEGIN IMMEDIATE` 块里只有同步语句；落盘、`unlink` 全部在事务外。
- 删除：`blobId` 为空的记录（`source='local'`）行为完全不变；`blobId` 非空的记录先同步摘索引 + `refCount-1`，只有最后一个引用消失才在事务外 `unlink` 字节。`unlink` 失败则把原记录整行写回、`refCount+1`，返回原来那条 500 文案，修好挂载后可以重试。分享链接是 `ON DELETE CASCADE` 挂在 files 上的，删索引会连带清掉它们，所以删除失败时的补偿会连同 `links` 行一起写回——一次删不掉字节不会把链接永久烧掉。
- 退休而不是立刻删：`refCount=0` 的 blob 行先留着（上传的复用查询带 `refCount>0`，不会选中它），字节删掉后才整行删除；进程如果崩在两者之间，下次开库的 `DELETE FROM blobs WHERE refCount<=0` 加上启动对账会收拾干净。
- 每次 `openDatabase` 都跑一遍幂等回填（纯同步 SQL，在既有迁移事务内）：旧库 oss 行 `blobId=id`、缺的 blob 行补齐、`refCount` 由 `files` 重算、`refCount<=0` 的行清掉。启动对账改为"filesDir 里的条目在 `blobs` 里查不到就删"，注释同步改写，孤儿 blob 由 db 层负责。
- 配额口径不变（决策 A）：`usedBytes` 仍是按 `ownerId` 的 `SUM(files.size)`，索引也计入上传者配额——复用别人的字节不等于白拿配额，账号配额满时第二次同内容上传照样 413。
- 不暴露去重：`fileView` 原本直接返回记录对象，加上 `blobId` 后会随 `SELECT f.*` 泄漏"两条记录是不是同一份字节"，因此改为剔除该字段，其余保持原样；上传响应不加任何命中标记。
- `user_version` 保持 **10**：既有 `tests/registration.test.mjs` 断言 10，`db.mjs` 的迁移阶梯末尾已经是 10，设计稿里写的"提到 4"与现状不符，按现状不变更。
- 新增 `tests/dedup.test.mjs`（7 个用例）：同用户/跨用户复用与引用计数、删一条留一条、删最后一条后同内容重新落盘、`unlink` 失败补偿并可重试（含分享链接在失败与重试中的存亡）、共享 blob 上删一条不影响另一条及其链接、缺 `blobId` 列的老库回填（`ALTER TABLE … DROP COLUMN` 造老库，重启回填后可复用）、启动对账清孤儿字节与退休 blob。`npm test` 全量通过，两个服务端文件 `node --check` 通过。

### 2026-10-22 上传去重核查后的三项修复

- 修复丢失 blob 被再次复用：删除上传提交事务里未经磁盘检查的 hash 备用查询；新字节落盘后重新检查可复用对象，只有通过检查且仍有引用的 blob 才能复用。底层文件丢失后再上传相同内容，会保留新上传的有效字节。
- 浏览器上传先请求一次性随机挑战，再以 1 MiB 分块同时计算 SHA-256 与 `SHA-256(nonce || 完整文件字节)`。`POST /api/files/upload-check` 发挑战，`POST /api/files/upload-reuse` 验证文件持有证明；命中后只建用户索引，不发送 multipart 文件、不创建临时文件；未命中则走原上传。校验阶段支持取消，不整份读取大文件到内存。
- 挑战绑定登录会话、单次使用、10 分钟有效，每用户最多保留一个；接口限流并沿用 Origin/CSRF。服务端在异步读取后重查会话、账号配额和 blob 可用性；仅有别人的文件 hash 无法建立可下载索引。免传记录仍计入用户配额。
- 后台 `stores.oss` 按活跃 blob 统计物理对象数与字节数，概览 `bytes` 为 OSS 与本地存储之和；文件总数仍为索引条数，用户配额仍为本人索引大小之和。
- 回归覆盖：丢失物理文件后重传、跨用户私有内容免传、错误证明/重放/跨会话/过期/丢失文件、配额与 CSRF、存储用量去重；浏览器 SHA-256 与 Node 对照覆盖填充边界和跨块，校验读取分块上限与取消行为。
- 本轮 `npm test`：142 项中 141 通过、1 项失败；唯一失败为 `tests/overview.test.mjs:333` 要求新建文件夹提示文案「支持使用“\\”创建多级文件夹」，本轮修改前的 Git 基线同样缺少该文案，未改动该无关界面。去重 11/11、浏览器 hash/预检 3/3 全部通过；服务端和前端语法及 `git diff --check` 通过。本地修改，未提交、未部署。
