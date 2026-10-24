# Docker 安全配置与本地验收

本轮只修改本地文件。域名由用户确认为 `https://download.reversedeer.com`。
`8.130.47.185` 是已记录的服务器公网地址，不能据此当作管理员浏览器的出口地址。
1Panel 网站目录 `/www/sites/download.reversedeer.com/index` 不等于 Compose 目录或数据卷目录。
已通过已登录的 1Panel 只读核实部分生产配置，结果见文末；不要用仓库的 Compose 覆盖现有 ossfs 挂载和数据卷。

## 应用配置

- Docker 固定 `COOKIE_SECURE=true`，`PUBLIC_ORIGIN` 必须是准确 HTTPS origin，无尾斜线。
- 生产后台设置 `ADMIN_ORIGIN=https://console.download.reversedeer.com`，将根路径反代到同一应用；Cookie 保持 Host-only。后台 API 仅在该域名开放，共用 API 按 Host 选择会话，认证挑战绑定域名。**未配置 `ADMIN_ORIGIN` 时后台页面没有入口**（`/admin`、`/admin/`、`/admin.html` 恒为 404），本地要开后台需另配一个与 `PUBLIC_ORIGIN` Host 不同的 `ADMIN_ORIGIN`。
- `TRUSTED_PROXIES`：填写 **Node socket 实际看到的紧邻代理源 IP**，支持逗号分隔 IP/CIDR。
  Docker host/bridge 网络与端口转发会改变这个地址，必须先核实，不猜测网关地址。
  不使用 `0.0.0.0/0`、整个 RFC1918 网段或所有 Docker 网段。
- `ADMIN_ACCESS_MODE=ip` 时，`ADMIN_ALLOWED_IPS` 是管理员客户端固定公网 IP 或 VPN CIDR；生产下不能为空。
  如果客户端 IP 会变化，显式设置 `ADMIN_ACCESS_MODE=mfa-only` 并留空 `ADMIN_ALLOWED_IPS`；此模式不做网络白名单，
  但管理员登录仍强制密码 + TOTP，管理写操作仍需要密码 + 新动态码，且继续受代理层和应用层限流保护。
  默认模式仍为 `ip`，防止忘记配置时意外开放管理入口。不要使用 `0.0.0.0/0` 代替白名单。
  非 Docker 本地开发默认只允许 `127.0.0.1,::1` 管理，不信任转发头。
- Node 只接受可信直接代理重写的单个 `X-Real-IP`。不解析任意客户端提供的 X-Forwarded-For 链。
  可信代理未发送有效 X-Real-IP 时请求被拒绝，避免静默回退到共享代理地址。
- 生产若存在可直接访问应用的其他容器，限制 Docker 网络成员；尤其不要信任所有共享网关流量。
- `127.0.0.1:3100:3100` 保持不变。若 OpenResty 是独立容器，先核实其访问宿主 loopback 的方式；
  如需专用 Docker 网络，只允许相关代理加入且不要改为公网发布 3100。

## OpenResty

1. `openresty-http.conf.example` 放在 `http {}` 上下文，定义认证限流共享区。
2. `openresty.conf.example` 合并进此站点 HTTPS server，保留 1Panel 的证书、监听、ACME 和日志配置。
3. 公网客户端直接连接 OpenResty 时，不信任访客提交的 real-IP 头。
   若前面还有 CDN/LB，只有在明确其真实源 CIDR 后使用 `set_real_ip_from`，并限制绕过 CDN/LB 的直连。
4. OpenResty 用最终 `$remote_addr` 按 IP 限制认证请求（10 次/分钟、突发 5 次），
   覆盖普通登录、管理员登录、MFA、重新验证、初始化和改密；超过返回 429。
   代理重写 X-Real-IP/X-Forwarded-For，不能使用 `$http_x_real_ip` 透传访客值。
5. 后台白名单在应用层统一执行，覆盖 `/admin`、`/admin.html`、`/admin/`、管理 API、初始化、MFA，
   以及 `/api/login` 登录的管理员和所有已登录管理员 API 请求。普通下载账号保持可用。
6. :80 站点保留 ACME 校验位置，其余位置用固定域名 308 跳转：

   ```nginx
   location / {
       return 308 https://download.reversedeer.com$request_uri;
   }
   ```

   不把该段放进 HTTPS server；不要与已有 location 重复。
7. 在服务器运行 OpenResty 配置语法检查，再验证证书和跳转。
   验证通过前 **不启用 HSTS**；通过后只在 HTTPS server 启用模板内注释的 `max-age=86400`，
   稳定后延长到 `31536000`。不默认加 includeSubDomains/preload。

应用另按真实 IP 和大小写归一后的账号限制认证失败（15 分钟 30/10 次），
成功操作不消耗失败额度，并限制最多 4 个并行认证工作。失败额度为单进程内存状态，重启会清空。
认证预算分三类桶，共用同一计数器与 60 秒窗口：`ip:`（单个来源 5 次）、`pair:`（来源×账号 5 次）、
`account:`（**与来源无关**，10 次）。`account:` 桶不可省略：否则攻击者轮换来源 IP 即可绕过账号锁定。
账号维度限制会临时阻止遭攻击账号登录，但不会把同一代理后的所有正常登录累计为失败。

## 管理员 MFA 与二次验证

- 默认强制管理员 TOTP；生产无法通过环境变量关闭。既有功能测试可通过 createApp 的测试选项隔离 MFA。
- 新管理员或升级后的管理员先校验密码，再在允许网络绑定认证器；绑定前不签发登录 Cookie。
- 认证器设置：页面使用随包发布的本地脚本直接绘制二维码，同时保留手动密钥；TOTP 固定 SHA-1、6 位、30 秒，不向第三方二维码服务发送密钥，也不写入浏览器 URL 或持久化存储。
- 所有登录用户从头像进入个人中心；“修改密码”和按状态显示的“创建/重置 2FA”均先用当前密码换取绑定用户、会话、IP 与具体操作的一次性 5 分钟身份令牌。新动态码确认前旧密钥仍有效；确认后新密钥加密写入 SQLite，并撤销其他会话和临时链接。
- 从 1.3.2 起不再签发或检查 `deer_admin_trust` Cookie，也不再维护其后台清理逻辑；旧 `trusted_auth` 表仅保留数据库兼容，不参与授权。管理员高风险操作的最近验证状态继续使用当前会话的 `reauthUntil`，登录 MFA 规则不变。
- 新密码至少 8 位，且必须同时包含字母、数字和特殊字符。
- 挑战 5 分钟有效、绑定来源 IP，只能完成一次；动态码允许前后一个时间步偏差，成功码不可重放。
- 管理员登录（含绑定认证器）成功后，当前会话立即获得 24 小时二次验证有效期，不会刚登录就重复要求动态码。
- 在有效期内，**只有批量删除用户**（`DELETE /api/admin/users`）会在写入前重新校验该有效期
  （`app.mjs` 的 `requireRecentAuth`，全库唯一调用点）；其余管理写操作——创建/编辑用户、改角色或配额、
  修改密码、文件删除、创建/撤销下载链接——不触发二次验证，仅受会话、角色、网络白名单与限流约束。
  有效期以 24 小时为上限，`createApp` 的 `reauthMs` 选项只用于测试收敛该窗口。
- 有效期结束后，需要重新输入当前密码 + **新的** 动态码（`POST /api/admin/reauth`）才能继续批量删除用户；
  通过后仅当前会话获得新的 24 小时有效期。上传及只读查看不额外弹窗。
- 修改密码会在原会话上就地轮换（吊销同一账号的其余会话、下载链接和可信凭据），
  当前会话保持已通过验证的状态并重新计算有效期；实现上不得对同一 Cookie 名先后下发两个不同的会话值。
- 从刚完成登录的认证器取码时，需等到下一组动态码；页面会明确提示。
- 初次启用撤销旧管理员下载链接，未完成 MFA 的管理员会话无法继续使用；普通用户不受 MFA 强制绑定影响。
- TOTP 密钥用 AES-256-GCM 加密存入独立表，绑定用户 ID；加密主密钥位于本地 `data/mfa-key`，
  Unix 文件模式 0600。必须与 SQLite 一起安全备份，勿公开或放进 OSS 公共对象/镜像。
  这保护单独的数据库泄露，不能抵御已能同时读取数据库及密钥的宿主机入侵。
- 现有管理员首次绑定依赖其现有密码和网络白名单；上线前应确保这两项可信。
- `/d/` 仍是显式生成的可分享下载令牌，不是管理员登录通道；不强制下载者处于管理员白名单。

## 登录加密与密钥

- 登录前先请求 `GET /api/auth/challenge`；challenge 最多 60 秒、绑定来源 IP、只允许使用一次。
- 浏览器使用 AES-256-GCM 加密含账号、密码、challengeId、nonce、timestamp 的 payload，并用 RSA-2048-OAEP/SHA-256 加密一次性 AES 密钥。RSA 只作为 HTTPS 之外的附加保护。
- RSA 私钥位于数据卷 `rsa-private.pem`，权限 0600，不进入 public、镜像或 Git。备份数据卷时必须同时保护该文件；泄露后应离线轮换并撤销所有 Session。
- 所有已有 scrypt 密码只会在一次成功登录后升级为 Argon2id；不要通过导出或日志处理明文密码。

## 丢失认证器时离线恢复

仅有服务器维护权限的人可操作；没有公开的“跳过 MFA”接口。以下为人工恢复步骤，本轮未执行：

1. 在真实 Compose 项目目录停掉 deer-drive，备份 SQLite、mfa-key 及文件元数据对应的数据。
2. 用相同镜像和同一数据卷运行（替换实际用户名）：

   ```sh
   docker compose run --rm --no-deps deer-drive node server/reset-mfa.mjs ACTUAL_ADMIN --confirm
   ```

3. 恢复服务。该用户旧 MFA、会话和下载链接已撤销，密码保持原值；
   从允许的网络重新用密码登录并绑定新认证器。

SQLite 独占锁阻止服务运行时执行恢复；不要通过删除数据库或 mfa-key 来恢复。

## 可选环境变量：必须同时改 `.env` 与 `compose.yaml`

**只写 `.env` 不生效**：Compose 只把 `environment:` 里列出的变量注入容器。
`.env` 里填了、`compose.yaml` 没转发，容器收到的仍是默认值。
每次新增可调参数，两处都要改，并在重建容器后用 `printenv` 确认变量真的进去了。

当前需要转发的两个可选变量：

```yaml
environment:
  LOCAL_FILES_DIR: ${LOCAL_FILES_DIR:-}
  OSS_CAPACITY_BYTES: ${OSS_CAPACITY_BYTES:-0}
```

重建与验证：

```sh
cd /opt/deer-drive
docker compose up -d deer-drive
docker compose exec deer-drive printenv OSS_CAPACITY_BYTES
docker compose exec deer-drive printenv LOCAL_FILES_DIR
```

- `OSS_CAPACITY_BYTES`：后台概览里 OSS 进度条的分母（字节）。ossfs 通过 statfs 上报的容量是虚构值
  （16,777,216 TiB），拿它当分母只会显示 0%，所以只按运维声明的存储包上限画条。
  **未配置或为 `0` 时不画进度条**，只显示本站已用量。
- 症状对照：**OSS 卡片没有进度条** → 先跑 `printenv OSS_CAPACITY_BYTES`。
  为空或 `0` 时，确认 `.env` 已填写、且 `compose.yaml` 的 `environment:` 里有上面那行，再重建容器。
- `LOCAL_FILES_DIR` 为空表示本地第二存储被静默关闭；默认 `/app/data/local-files` 在数据卷内，
  不需要额外挂载。
- 只改 `compose.yaml` 后 `docker compose up -d` 即可重建容器；
  **改动 `server/`、`public/` 必须带 `--build`**——它们是构建期 `COPY` 进镜像的。

## 验收边界

本地运行 `npm test`，测试使用操作系统临时目录，不修改正式 data。
专门安全测试覆盖代理头伪造、IPv4/IPv6、账号限流、RFC 6238 向量、OTP 重放、MFA 绑定、
管理员普通入口绕过、二次验证过期、密码会话撤销、离线恢复、升级以及 Cookie/Origin。

生产已只读核实的项目见下文。仍需确认实际 Compose 文件位置、Node socket 源地址和管理员出口 IP；
当前机器没有 Docker，本地测试不包含 Docker 构建或 OpenResty 语法检查。

参考：[NGINX real-IP](https://nginx.org/en/docs/http/ngx_http_realip_module.html)、
[NGINX 请求限流](https://nginx.org/en/docs/http/ngx_http_limit_req_module.html)、
[RFC 6238](https://www.rfc-editor.org/rfc/rfc6238.html)。

## 2026-09-11 生产只读核实结果

- 1Panel 容器 `index-deer-drive-1` 健康运行；环境变量 COOKIE_SECURE=true，PUBLIC_ORIGIN=https://download.reversedeer.com。
- 应用网络 index_default，IPv4 172.20.0.2，网关 172.20.0.1；端口映射 127.0.0.1:3100->3100/tcp。
- OpenResty 容器 `1Panel-openresty-TyB3` 使用 host 网络，因此可访问宿主机回环 upstream。
- 挂载：/var/lib/docker/volumes/index_deer-data/_data -> /app/data；/mnt/oss/files -> /app/data/files，均读写。
- HTTPS 已启用，TLS 1.2/1.3，HSTS 一年，未含子域；面板显示证书到期 2026-12-08。
- 无登录凭据的公网 HEAD 实测：HTTP 首页 301 到准确 HTTPS URL；HTTPS 首页 200 且携带 Strict-Transport-Security: max-age=31536000，正常校验证书；/api/me 返回 401 且没有 HSTS。
- 站点的真实 IP 功能关闭；站点与 root 代理均使用 X-Real-IP $remote_addr。未读取全局配置，不能据此排除全局 real-IP 规则。
- root 代理含 X-Forwarded-For $proxy_add_x_forwarded_for、Connection $http_connection、Upgrade $http_upgrade；location 自身的 proxy_set_header 覆盖外层设置。
- 已查的站点/root 片段未见认证 limit_req；容器环境变量未见新应用需要的 TRUSTED_PROXIES、ADMIN_ALLOWED_IPS。本地新版本尚未部署。
- 后续应在 root 代理位置将 XFF 改为 $remote_addr、Connection 改为空，去掉本站无需使用的 Upgrade 透传；HSTS 在实际定义的 server 和 location 位置加 always，避免只改外层而被内层覆盖。
- TRUSTED_PROXIES 仍需观察 Node 实际 socket peer，不能单凭网关 172.20.0.1 就认定；后台白名单仍缺管理员客户端出口 IP。
- 本次没有保存、重载、重启或修改生产服务。仅更新本地记录；OSS endpoint、凭据和 Bucket 策略未在本轮检查。

## 后续代码边界修正

- 改密及用户管理在读取请求体/密码运算后、实际写入前重新验证会话、账号状态和二次验证有效期，防止慢请求沿用已撤销权限。
- 每账号最多保留 5 个 MFA 挑战；第 6 个淘汰最旧挑战，避免一个账号耗尽全站挑战容量。
- 认证失败记录账号和经可信代理规则解析的 IP；不记录密码、动态码、绑定密钥或挑战令牌。已限流请求不逐条入库，避免日志放大。
- 拒绝带 zone ID 的 IPv6 转发值，按无效地址处理，不进入 URL 解析异常路径。
- 服务器配置仍由用户最后手动完成：保留原数据/OSS 挂载，先核实两个 IP 配置值，再合并代理限流、转发头及 HSTS always，最后更新应用并验证 MFA。
