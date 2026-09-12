# DeerDrive 0.3.0 安全升级部署教程

本包用于从现有 DeerDrive 0.2.x 升级到 0.3.0。升级会自动迁移 SQLite 表结构，但不会迁移或复制 OSS 中的物理文件。

> **注意（2026-09-12 复核）：** 现有发布包
> `.release/deer-drive-0.3.0-security-upgrade-20260912.tar.gz`（SHA-256 `59BF3BB6…`）
> **早于下述修复，内容已过期**，其中包含会导致「所有上传都返回 400」的缺陷（见「十二、0.3.0 源码变更记录」第 1 条）。
> 重新打包时必须重算哈希并替换第三节与 `project.md` 中的数值。按用户指示，本次暂不重打包。

## 一、升级包内容

- `server/`：Node.js 后端和安全模块
- `public/`：前台与后台静态资源
- `Dockerfile`：Node 24.18.0 生产镜像
- `package.json`、`package-lock.json`：锁定的运行依赖
- `compose.example.yaml`：部署结构参考，不能直接覆盖线上 Compose
- `deploy/`：OpenResty 与安全配置示例
- `.env.example`：环境变量参考，不包含真实配置

升级包不包含 `data/`、SQLite、上传文件、OSS 数据、`.env`、Session、RSA/MFA 密钥、账号密码、测试文件或 `node_modules`。

## 二、升级前必须确认

1. 找到当前真实 Compose 项目目录，以下教程以 `/opt/deer-drive` 为例，必须按实际路径替换。
2. 记录当前服务名。示例使用 `deer-drive`，可先运行 `docker compose config --services` 查看。
3. 保留现有生产 Compose 中的全部卷挂载，尤其是 `/app/data` 和现有 `/app/data/files` OSS/ossfs 挂载。
4. 确认 `.env` 至少包含正确的 `PUBLIC_ORIGIN`、`TRUSTED_PROXIES`、`ADMIN_ACCESS_MODE` 和对应的管理员网络配置。
5. 不要同时运行两个 DeerDrive 实例。SQLite 独占锁、账号限速和并发控制均按单实例设计。

## 三、上传并校验升级包

将压缩包上传到服务器，例如：

```sh
/root/deer-drive-0.3.0-security-upgrade-20260912.tar.gz
```

在服务器计算 SHA-256，并与交付信息中的哈希逐字比较：

```sh
sha256sum /root/deer-drive-0.3.0-security-upgrade-20260912.tar.gz
```

哈希不一致时停止升级。

## 四、停止服务并进行一致性备份

```sh
cd /opt/deer-drive
docker compose config --services
docker compose ps
docker compose stop deer-drive
```

先备份现有部署文件：

```sh
sudo mkdir -p /opt/deer-drive-backups/0.2-before-security-upgrade
sudo cp -a Dockerfile server public package.json package-lock.json .env compose.yaml /opt/deer-drive-backups/0.2-before-security-upgrade/
docker compose config > /opt/deer-drive-backups/0.2-before-security-upgrade/compose.resolved.yaml
```

找出 `/app/data` 的真实挂载来源：

```sh
docker inspect index-deer-drive-1 --format '{{json .Mounts}}'
```

如果实际容器名不同，用 `docker compose ps` 显示的名称替换。将 SQLite、`mfa-key`、`setup-token`（若存在）以及数据卷中的其他小型状态文件复制到备份目录。不要在服务运行时只复制 SQLite 单文件。

若 `/app/data/files` 是独立 OSS/ossfs 挂载，只需确认对象仍在并另外保存对象清单；不要把整个 OSS 内容打入本地升级备份包。

## 五、解压新版源码

先在临时目录检查内容：

```sh
sudo mkdir -p /opt/deer-drive-upgrade-0.3.0
sudo tar -xzf /root/deer-drive-0.3.0-security-upgrade-20260912.tar.gz -C /opt/deer-drive-upgrade-0.3.0 --strip-components=1
find /opt/deer-drive-upgrade-0.3.0 -maxdepth 2 -type f -print
```

只覆盖应用源码和镜像文件，保留线上 `.env`、`compose.yaml`、数据卷和 OSS 挂载：

```sh
cd /opt/deer-drive
sudo cp -a /opt/deer-drive-upgrade-0.3.0/server ./
sudo cp -a /opt/deer-drive-upgrade-0.3.0/public ./
sudo cp -a /opt/deer-drive-upgrade-0.3.0/deploy ./
sudo cp -a /opt/deer-drive-upgrade-0.3.0/Dockerfile ./Dockerfile
sudo cp -a /opt/deer-drive-upgrade-0.3.0/package.json ./package.json
sudo cp -a /opt/deer-drive-upgrade-0.3.0/package-lock.json ./package-lock.json
```

不要复制 `compose.example.yaml` 到线上 `compose.yaml`。

## 六、更新生产环境变量

编辑现有 `.env`，不要从示例文件覆盖：

```dotenv
PUBLIC_ORIGIN=https://download.reversedeer.com
COOKIE_SECURE=true
TRUSTED_PROXIES=填写 Node 实际看到的紧邻 OpenResty 地址或精确 CIDR
ADMIN_ACCESS_MODE=ip
ADMIN_ALLOWED_IPS=填写管理员固定出口 IP 或 VPN CIDR
ADMIN_ORIGIN=
MAX_FILE_BYTES=2147483648
MIN_FREE_BYTES=536870912
```

如果管理员没有固定出口 IP，可显式使用：

```dotenv
ADMIN_ACCESS_MODE=mfa-only
ADMIN_ALLOWED_IPS=
```

不要把 `TRUSTED_PROXIES` 或管理员白名单设置为 `0.0.0.0/0`。如需独立后台域名，再把 `ADMIN_ORIGIN` 设置为真实 HTTPS Origin；在 DNS、证书和反向代理完成前保持为空。

## 七、确认生产 Compose

现有 Compose 必须继续满足：

- 只发布 `127.0.0.1:3100:3100`
- `/app/data` 使用原数据卷
- 现有 `/app/data/files` OSS/ossfs 挂载完全保留
- 只运行一个副本
- `read_only: true`、`cap_drop: [ALL]`、`no-new-privileges:true`
- 将 `ADMIN_ORIGIN: ${ADMIN_ORIGIN-}` 传给容器

修改后先查看最终配置：

```sh
docker compose config
```

特别检查 `volumes`、`PUBLIC_ORIGIN`、`TRUSTED_PROXIES`、`ADMIN_ACCESS_MODE` 和端口绑定。

## 八、重建并启动

0.3.0 增加了锁定版本的 Zod 和 Busboy，构建镜像时需要访问 npm registry：

```sh
cd /opt/deer-drive
docker compose build --pull --no-cache deer-drive
docker compose up -d deer-drive
docker compose ps
docker compose logs --tail=200 deer-drive
```

首次启动 0.3.0 会：

- 为新密码启用 Argon2id；旧 scrypt 密码在用户成功登录后逐个升级
- 把数据库中的 `shared` 可见性迁移为 `public`
- 建立 `trusted_auth` 和新增索引/安全日志字段
- 在数据卷生成权限 0600 的 `rsa-private.pem`

不得把 `rsa-private.pem` 放入网站目录、OSS 公共目录、镜像或 Git。

## 九、OpenResty 配置

把包内 `deploy/openresty-http.conf.example` 的 `map` 和 `limit_req_zone` 合并到 OpenResty 的 `http {}`，再把 `deploy/openresty.conf.example` 中适用内容合并到该站点 HTTPS `server {}`。

必须保留 1Panel 管理的证书与监听配置，并确认：

- HTTP 仅保留 ACME 校验，其余请求 308 跳转到准确 HTTPS 地址
- `ssl_protocols TLSv1.2 TLSv1.3`
- `proxy_set_header X-Real-IP $remote_addr`
- `proxy_set_header X-Forwarded-For $remote_addr`
- `proxy_set_header X-Forwarded-Proto $scheme`
- `proxy_set_header Connection ""`
- `proxy_buffering off` 和 `proxy_request_buffering off`
- HSTS 使用 `always`

保存前执行 OpenResty/Nginx 配置语法检查，再平滑重载。具体命令以 1Panel 容器内实际二进制路径为准。

## 十、上线后人工验收

按顺序确认：

1. `https://download.reversedeer.com/api/health` 返回 `{"ok":true}`。
2. HTTP 自动跳转到 HTTPS，HTTPS 响应包含 HSTS 和安全 Header。
3. 普通用户可以完成 RSA challenge 登录。
4. 管理员登录仍要求 TOTP，可信状态退出后仍有效。
5. 上传一个小文件，确认接口成功、数据库新增记录、OSS 中出现随机 UUID 文件。
   **必须确认返回 201**：若返回 `400 上传中断或文件大小不匹配`，说明镜像里的
   `server/app.mjs` 仍是 `parts: 1` 的旧版本（见第十二节第 1 条）。
6. 下载公开文件、自己的私有文件和 Range 请求正常。
7. 普通用户调用 `/api/admin/users` 返回 403。
   **已登录的普通用户会话调用后台入口也应返回 403**（而不是 401），否则见第十二节第 2 条。
8. 普通用户读取、删除或修改其他用户私有文件失败。
9. 重放相同登录 challenge 失败。
10. 错误响应中没有 SQL、磁盘路径、堆栈或 Session 值。
11. 管理员修改密码后：当前会话仍可继续使用，其他设备的会话被登出；
    响应里同一个会话 Cookie 名不应出现两个不同取值（见第十二节第 4 条）。

## 十一、回滚

如果容器无法启动或关键功能异常：

```sh
cd /opt/deer-drive
docker compose stop deer-drive
sudo cp -a /opt/deer-drive-backups/0.2-before-security-upgrade/server ./
sudo cp -a /opt/deer-drive-backups/0.2-before-security-upgrade/public ./
sudo cp -a /opt/deer-drive-backups/0.2-before-security-upgrade/Dockerfile ./Dockerfile
sudo cp -a /opt/deer-drive-backups/0.2-before-security-upgrade/package.json ./package.json
sudo cp -a /opt/deer-drive-backups/0.2-before-security-upgrade/package-lock.json ./package-lock.json
sudo cp -a /opt/deer-drive-backups/0.2-before-security-upgrade/compose.yaml ./compose.yaml
sudo cp -a /opt/deer-drive-backups/0.2-before-security-upgrade/.env ./.env
```

恢复升级前的一致性 SQLite/密钥备份，然后重新构建并启动旧版本。不要只恢复旧源码却继续使用已经迁移的数据库；完整回滚必须让源码和数据备份来自同一升级前时间点。

## 十二、0.3.0 源码变更记录

本节记录打包**之后**才在源码中完成、因此**不在当前发布包内**的修复。重新打包前必须确认这些改动都在包里，
否则部署后会立即出现第 1 条的故障。

### 1. 上传全部失败：Busboy `parts` 上限设为 1（严重）

- 现象：任意文件上传都返回 `400 上传中断或文件大小不匹配`，与文件大小、网络和 OSS 无关。
- 原因：`server/app.mjs` 的 `Busboy({ limits: { files: 1, fields: 0, parts: 1, ... } })`。
  `parts` 限制的是**数据部分个数**，浏览器一个 `FormData` 恰好用满这 1 个配额，Busboy 随即触发
  `partsLimit`，而代码把该事件标记为畸形（`malformed = true`），最终判定失败。字节其实已经收齐。
- 修复：

  ```js
  // 修复前
  Busboy({ headers: req.headers, limits: { files: 1, fields: 0, parts: 1, fileSize: size } });
  // 修复后
  Busboy({ headers: req.headers, limits: { files: 1, fields: 0, parts: 2, fileSize: size + 1 } });
  ```

  `fileSize: size → size + 1` 为次要修正：原值让 Busboy 静默截断超限上报，再由 `bytes > size` 判成 413；
  改为 `+1` 后由既有的 `bytes !== size` 分支明确返回 400。两者都不影响正常文件。
- 实测：同一份 multipart 报文下，`parts:1` 得到 `bytes` 与声明值相等、`truncated:false`、`malformed:true`
  并失败；`parts:2` 无事件且返回 201。

### 2. 普通用户会话可被探测：后台鉴权返回码

- 原因：`server/app.mjs` 的 `authenticate()` 在后台入口无管理员 Cookie 时直接 `fail(401)`，
  与「未登录」无法区分，可用于判断某个普通用户会话是否有效。
- 修复：若同一请求带有有效的普通用户会话，后台入口改为返回 `403 需要管理员权限`，其余情况仍为 401。

### 3. 认证失败无法跨来源锁定账号（安全）

- 原因：`server/security.mjs` 的 `AuthBudget.run` 桶键为 `ip:${ip}` 与 `pair:${ip}:${account}`，
  **两者都按来源 IP 划分**，`pair:` 与 `ip:` 完全重复。攻击者轮换来源 IP 即可绕过账号锁定，
  而 `deploy/security.md` 一直声称存在账号维度限制。
- 修复：新增与来源无关的 `account:` 桶（阈值 10 次；`ip:`、`pair:` 维持 5 次），共用同一计数器与 60 秒窗口。
- 效果：同一账号跨多个来源 IP 累计失败达到阈值后即返回 429；单个繁忙代理不会把正常登录累计为失败。

### 4. 修改密码时下发两个冲突的会话 Cookie

- 原因：`POST /api/password` 原先先删除该账号**全部**会话（含当前会话），再创建一个新会话并追加 Cookie；
  而此前 `authenticate()` 已经为该响应追加过一次滑动续期 Cookie。实测响应包含 5 个 `Set-Cookie`，
  其中 `deer_admin_session` 出现两次且取值不同。
- 后果：按 RFC 6265，客户端对同名 Cookie 只保留**第一个**，因此浏览器会持有一个已被服务端删除的会话，
  下一次请求即 401。即「改密后当前会话仍可用」在旧实现下并不成立。
- 修复：在原会话上就地进行轮换——只吊销**其他**会话（`DELETE FROM sessions WHERE userId=? AND token<>?`）、
  下载链接与可信凭据，更新 CSRF 与有效期，不再下发第二个同名 Cookie。
  当前会话保持已通过验证状态；其他设备需要重新登录。
- 部署提示：升级后已登录的管理员不会被登出；若观察到为每个响应重复出现两个同名 `Set-Cookie`，说明镜像里仍是旧代码。

### 5. `REAUTH_MS` 支持注入（仅测试用）

- 会话 60 分钟过期、二次验证 24 小时过期，两者无法在同一进程内用同一个时钟分别验证。
- `createApp` 新增 `reauthMs` 选项（沿用 `linkTtlMs` 的既有做法，取值上限仍为 24 小时）。
  **生产不需要配置该项**，默认值即 24 小时。

### 打包与验收提示

- 重新打包后必须重算 SHA-256，并同步更新第三节、`project.md` 与 `.sha256.txt` 中的数值。
- 重新打包前可先跑一遍验收（受限环境下 `node --test` 可能因无法派生进程而报 `EPERM`，
  此时逐个文件直接执行即可）：

  ```sh
  node tests/app.test.mjs           # 期望 20/20
  node tests/security.test.mjs      # 期望 12 通过、0 失败、1 条件跳过
  node tests/catalog.test.mjs       # 期望 4/4
  node tests/theme.test.mjs         # 期望 1/1
  ```

- 上线后按第十节逐条人工验收，其中第 5 条（上传小文件）正是第 1 条的回归点，必须确认返回 201。
