# DeerDrive

下载站 + 管理后台，支持上传下载、断点续传、按账号合计限速、目录层级浏览、临时下载链接与完整的账号权限管理。

---

## 特性

- **前台下载站（`/`）**：目录层级浏览、面包屑导航、目录大纲展开/收起、搜索当前目录及子目录、上传与下载、深浅主题。
- **独立管理后台（`/admin/`）**：运行概览、文件管理、用户管理（角色/配额/限速/并发）、操作记录、请求日志。
- **两本日志**：操作记录只保留关键操作（登录、上传、下载、删除、改密、用户与链接变更）；
  请求日志记录**全部 HTTP 请求**（含静态资源、未登录访问、404 与耗时）。两者同时按天落盘到
  `data/logs/YYYY-MM-DD.log`，并每 7 天打包为 `data/logs/archive/*.tar.gz`。
- **统一布局**：下载站与管理后台共用同一套「侧栏 + 顶栏 + 页面区」结构，滚动与间距行为一致。
- **账号合计限速**：按账号与方向共享同一带宽队列，跨会话、跨文件、跨 Range 连接均无法绕过。
- **全站总带宽封顶**：进程级共享预算（默认 100 Mbit/s），所有并发传输共用同一份配额，可用环境变量调整或关闭。
- **断点续传**：单区间 `Range`、`206/416`、`ETag`（SHA-256）、`If-Range`、`If-None-Match`。
- **临时下载链接**：文件级 bearer 凭据，默认 30 分钟有效，可撤销；持有人无需登录，速度计入签发账号。
- **权限模型**：`admin` / `user` 两种角色；文件 `public`（所有登录用户可见）/ `private`（仅上传者与管理员）。
- **本地第二存储（可选，`LOCAL_FILES_DIR`）**：服务器之间互传时，把文件按**原始文件名**放进
  指定目录（子目录即下载站的文件夹），启动或点后台「刷新」即自动登记；同一文件夹内同名文件一律
  拒绝，不会覆盖；存储没挂上时整轮不改动。网页上传仍然只写 OSS。
- **安全加固**：RSA + AES-GCM 加密登录信封、管理员强制 TOTP、双会话隔离、每会话 CSRF、严格 schema 校验、安全响应头与分类限流。

## 技术栈

| 项目 | 说明 |
| --- | --- |
| 运行时 | Node.js 24（`>=24.14.0 <25`），原生 `node:http`，单进程单实例 |
| 存储 | `node:sqlite`（账号、会话、文件元数据、链接、日志、MFA）+ UUID 命名的不可变文件；可选的本地第二存储 `LOCAL_FILES_DIR` |
| 依赖 | 服务端使用 `zod`、`busboy`、`@simplewebauthn/server`；开发依赖提供本地字体、图标、二维码和 SHA-256 WASM 资源 |
| 前端 | 原生 JavaScript / CSS，Manrope 本地字体，Tabler 图标，全部资源本地托管 |
| 部署 | Docker Compose + OpenResty 反向代理（HTTPS） |

## 环境要求

- Node.js **24.14.0 或以上（24 系列）**
- 首次使用执行 `pnpm install --frozen-lockfile` 安装依赖，静态资源已随仓库保存，无需构建

## 快速开始

```sh
pnpm install --frozen-lockfile               # 首次安装依赖
pnpm.cmd start        # Windows
pnpm start            # macOS / Linux
```

`pnpm start` 和 `pnpm run dev` 自动读取项目根目录 `.env`，配置会保存在文件中。已有环境变量优先于文件；从先前用 `$env:...` 配置的 PowerShell 切换时，建议新开窗口启动。修改配置后重启服务。

本地使用以下配置，数据直接保存在项目的 `data/`，不使用 `.qa` 测试夹具：

```dotenv
NODE_ENV=development
HOST=127.0.0.1
PORT=3100
DATA_DIR=./data
LOCAL_FILES_DIR=./data/local-files
PUBLIC_ORIGIN=http://127.0.0.1:3100
ADMIN_ORIGIN=http://localhost:3100
ACCOUNT_ORIGIN=http://account.localhost:3100
COOKIE_SECURE=false
TRUSTED_PROXIES=
ADMIN_ACCESS_MODE=ip
ADMIN_ALLOWED_IPS=127.0.0.1,::1
```

- 前台：<http://127.0.0.1:3100/>
- 后台：<http://localhost:3100/>，旧 `/admin/` 和 `/admin.html` 均为 404。
- 注册站：<http://account.localhost:3100/>，使用管理员生成的邀请码注册。

上传弹窗的“上传位置”默认是当前账号的文件夹。需要上传到根目录或其他可见文件夹时，在弹窗里明确选择目标目录；根目录上传和普通目录上传都支持同名自动编号与 hash 去重。页面上的文件夹导航不会替你更改弹窗的默认上传位置。

生产下载站为 `https://download.reversedeer.com/`，管理站为 `https://console.download.reversedeer.com/`，
注册站为 `https://account.download.reversedeer.com/`。三个站点保留各自的域名根入口，也分别支持下载域名的 `/download/`、管理域名的 `/console/` 和注册域名的 `/register/`。域名隔离继续生效。
部署步骤见 `deploy/admin-domain.md` 与 `deploy/account-domain.md`。切换域名后需重新登录。

默认只监听 `127.0.0.1`。

### 首次初始化

没有默认密码，也不开放注册。在一个**全新的数据目录**上首次启动会生成初始化令牌：

1. 打开 `data/setup-token`，复制其中的令牌。
2. 打开后台 <http://localhost:3100/>，填入令牌，并自行设定至少 8 位且包含字母、数字和特殊字符的管理员密码。
3. 若启用了 MFA，页面会在本地生成二维码供认证器扫描，同时保留手动密钥；不向第三方二维码服务发送任何内容。
4. 点击头像进入个人中心；“修改密码”和按账号状态显示的“创建/重置 2FA”都会先单独验证当前密码，再进入操作页面。
5. 初始化成功后令牌文件会被删除。

> 已初始化的数据目录请直接用既有账号登录，**不要重置**。

## 目录结构

```
.
├── data/                       运行数据（不入库）
│   ├── deer-drive.sqlite       SQLite：账号、会话、文件元数据、日志
│   ├── files/                  上传文件（UUID 命名；生产被 ossfs 挂载覆盖）
│   ├── local-files/            本地第二存储（LOCAL_FILES_DIR 默认值就在卷内，随 data/ 一起备份）
│   │   └── .objects/
│   │       └── <uuid>          登记进来的文件字节（原始名保存在数据库里）
│   ├── tmp/                    上传临时文件
│   ├── mfa-key                 密钥（0600）
│   ├── rsa-private.pem         密钥（0600）
│   └── logs/
│       ├── YYYY-MM-DD.log      每日事件日志（操作 + 请求，每行一条 JSON）
│       └── archive/
│           └── *.tar.gz        每 7 天归档的日志打包
├── server/                     后端
│   ├── index.mjs               启动、环境变量、优雅退出
│   ├── app.mjs                 路由、鉴权、上传下载、限速、审计、本地存储对账（核心）
│   ├── db.mjs                  SQLite 表结构与迁移、Argon2id/scrypt
│   ├── rate-limit.mjs          账号带宽队列 + 全站共享带宽封顶
│   ├── disk-usage.mjs          解析 /proc/mounts，区分 OSS 与本机分区
│   ├── event-log.mjs           日志按天落盘与 7 天 tar.gz 归档
│   ├── security.mjs            IP 解析、认证预算、TOTP、AES 封装
│   ├── login-crypto.mjs        RSA 密钥管理与登录信封解密
│   ├── validation.mjs          Zod 严格 schema 与原型污染防护
│   ├── security-headers.mjs    安全响应头
│   └── reset-mfa.mjs           离线 MFA 恢复（CLI，需先停服）
├── public/                     前端（按功能拆分，无构建步骤）
│   ├── download/               下载站入口和新手引导
│   ├── console/                管理站入口、管理页面和存储概览
│   ├── register/               邀请注册入口与表单
│   ├── workspace/              前后台共享文件工作区、导航和侧栏
│   ├── files/                  文件类型、目录查询与排序
│   ├── uploads/                上传哈希、预检和 Worker
│   ├── auth/                   登录加密、通行密钥与 MFA 对话框
│   ├── shared/                 页面配置、文本格式化与通用展示函数
│   ├── appearance/             样式表和主题切换
│   ├── images/                 SVG 图标与站标
│   ├── fonts/
│   ├── vendor/
│   └── licenses/
├── scripts/                    构建脚本
│   ├── build-assets.mjs        从锁定依赖生成 icons.svg / 字体
│   └── build-release.mjs       生成升级包目录与 SHA-256 校验文件
├── tests/                      测试与验收脚本
├── deploy/                     OpenResty 与安全配置示例
├── compose.yaml                容器部署
├── Dockerfile                  容器部署
├── .env.example                环境变量参考（不含真实配置）
├── project.md                  项目上下文与决策记录（唯一长期入口）
├── UPGRADE-0.4.2.md            当前版本升级教程（含本地第二存储、挂载分区、导航按钮）
├── UPGRADE-0.3.0.md            历史版本升级与回滚教程、源码变更记录
├── UPGRADE-0.4.0.md            历史版本升级与回滚教程、源码变更记录
└── UPGRADE-0.4.1.md            历史版本升级与回滚教程、源码变更记录
```

## 环境变量

本地 `pnpm start` / `pnpm run dev` 自动加载项目根目录 `.env`；文件不存在时使用默认值。容器部署可参考 `.env.example`，生产配置应使用 HTTPS 域名、容器内路径及受信代理地址，不能直接使用上面的本地配置。

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | 监听地址 |
| `PORT` | `3100` | 监听端口 |
| `DATA_DIR` | `data` | 数据目录（SQLite、密钥、上传文件） |
| `MAX_FILE_BYTES` | `2147483648` | 单文件上限（2 GiB） |
| `MIN_FREE_BYTES` | `536870912` | 保留磁盘空间（512 MiB） |
| `GLOBAL_DOWNLOAD_RATE` | `12500000` | **全站**下载总带宽（字节/秒），100 Mbit/s；`0` 关闭 |
| `GLOBAL_UPLOAD_RATE` | `0` | **全站**上传总带宽；`0` 表示不限 |
| `REQUEST_LOG_LIMIT` | `50000` | 请求日志保留条数；`0` 关闭请求日志 |
| `LOCAL_FILES_DIR` | `/app/data/local-files` | 可选的本地第二存储。默认值在 `deer-data` 卷里，**无需任何挂载**；若改用 `/app/local-files` 这类路径，必须在 `compose.yaml` 里绑定挂载且**值与挂载点完全一致**。留空 = 关闭 |
| `OSS_CAPACITY_BYTES` | `0` | OSS 卡片进度条的分母（字节）。ossfs 上报的容量是虚构的，填上你的存储包上限（如 1 TiB）后按**本站 OSS 用量**画进度；`0` = 只显示用量不画条 |
| `COOKIE_SECURE` | 关闭 | HTTPS 部署必须设为 `true` |
| `PUBLIC_ORIGIN` | 空 | 站点精确 Origin，如 `https://download.example.com`（无尾斜线） |
| `ADMIN_ORIGIN` | 空 | 可选，后台独立域名 |
| `TRUSTED_PROXIES` | 空 | Node 实际看到的紧邻代理 IP/CIDR，**不要写 `0.0.0.0/0`** |
| `ADMIN_ALLOWED_IPS` | 本地 `127.0.0.1,::1` | 管理员来源白名单 |
| `ADMIN_ACCESS_MODE` | `ip` | `ip` 或 `mfa-only`（管理员 IP 不固定时使用后者） |

生产模式下若缺少 `COOKIE_SECURE=true`、HTTPS `PUBLIC_ORIGIN`、`TRUSTED_PROXIES`
或管理员网络配置，服务会**拒绝启动**（这是刻意设计）。

## API 概览

写请求需带 `X-CSRF-Token`（来自 `/api/auth/challenge` 或 `/api/me`），并校验精确 `Origin` 与 `Host`。

| 分类 | 端点 |
| --- | --- |
| 状态与初始化 | `GET /api/health`、`GET /api/status`、`POST /api/setup` |
| 认证 | `GET /api/auth/challenge`、`POST /api/login`、`POST /api/admin/login`、`POST /api/auth/mfa`、`POST /api/admin/reauth`、`POST /api/logout`、`POST /api/sessions/revoke-all`、`GET /api/me`、`GET /api/admin/session`、`POST /api/password` |
| 文件 | `GET /api/files`、`POST /api/files`、`GET/HEAD /api/files/:id/download`、`PATCH /api/files/:id/visibility`、`DELETE /api/files/:id` |
| 下载链接 | `POST /api/files/:id/link`、`DELETE /api/files/:id/links`、`GET/HEAD /d/:token` |
| 管理 | `GET/POST/DELETE /api/admin/users`、`PATCH /api/admin/users/:id`、`GET /api/admin/stats`、`GET /api/admin/logs`、`GET /api/admin/requests`、`POST /api/admin/reconcile` |

上传使用 `multipart/form-data`（单文件，字段名 `file`），并**必须**带 `X-File-Size` 声明字节数；
服务端会核验实际字节数，不一致则不发布。

`POST /api/admin/reconcile` 对账本地第二存储，返回
`{localDir, scanned, registered, removed, skipped, conflicts, owner, pending, unmounted}`；
未配置 `LOCAL_FILES_DIR` 时返回 400。启动时也会自动跑一次（**只登记、不删除**）；
当存档目录不存在（挂载失效）时返回 `unmounted: true` 并拒绝删除任何记录。

## 容器部署

```sh
cp .env.example .env      # 填写 PUBLIC_ORIGIN、TRUSTED_PROXIES 等
docker compose build deer-drive
docker compose up -d deer-drive
docker compose logs --tail=100 deer-drive
```

容器默认以非 root 用户运行、只读根文件系统、丢弃全部 capabilities，并仅发布 `127.0.0.1:3100`。
HTTPS 由 OpenResty 终止，示例见 `deploy/openresty.conf.example` 与 `deploy/openresty-http.conf.example`。

首次启动后获取初始化令牌：

```sh
docker compose exec deer-drive cat /app/data/setup-token
```

> 应用必须**单副本**运行。SQLite 独占锁、账号限速与并发控制都按单进程设计。

## 安全设计要点

- **登录加密**：浏览器用 AES-256-GCM 加密登录载荷，再用 RSA-2048-OAEP/SHA-256 包装一次性 AES 密钥；
  challenge 60 秒有效、绑定来源 IP、只允许使用一次。
- **密码存储**：Argon2id（64 MiB、3 轮）；历史 scrypt 哈希仅在成功登录后透明升级。
- **管理员 MFA**：强制 TOTP，密钥以 AES-256-GCM 密封存入独立表；生产环境无法通过环境变量关闭。
- **会话隔离**：前台与后台使用不同的会话 Cookie，空闲 1 小时滑动过期；每个会话有独立 CSRF token。
- **上传安全**：物理文件名只用 UUID，原始文件名不参与磁盘路径；所有路径经 `path.resolve` 边界校验，
  下载统一以 `attachment` 返回。
- **离线恢复**：丢失认证器时使用 `node server/reset-mfa.mjs <用户名> --confirm`（**需先停服**）。

## 重要：请勿提交运行数据

本仓库**只包含源码与部署模板**。以下内容由 `.gitignore` 排除，请勿手动加入版本控制：

- `data/`：SQLite、`mfa-key`、`rsa-private.pem`、`setup-token`、全部上传文件
- `.env`：真实环境变量与凭据（`.env.example` 需要提交）
- `.qa/`：本地验收的账号密码与浏览器数据
- `.release/`：本地打包产物

提交前建议确认：

```sh
git status --ignored --short | grep -E 'data/|\.env$|\.qa/|\.release/'
```
