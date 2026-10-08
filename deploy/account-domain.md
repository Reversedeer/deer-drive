# 注册站独立域名

下载站：https://download.reversedeer.com/
管理站：https://console.download.reversedeer.com/
注册站：**https://account.download.reversedeer.com/**（就是根路径，没有 `/account.html` 这类后缀）

注册站只做一件事：用邀请码开通账号。它不提供登录，也不下发任何会话 Cookie。

## 0. 三个地址分别是什么（已实测，别再照旧文档猜）

应用**按 Host 归属 surface**，所以"哪个页面在哪个地址"完全由三个环境变量决定：

| 配置 | 下载站 | 管理站 | 注册站 |
| --- | --- | --- | --- |
| 什么都不配（`npm start` 原样） | `http://127.0.0.1:3100/` | **没有入口** | `http://127.0.0.1:3100/account.html`（开发回退） |
| 只配 `ADMIN_ORIGIN` | `http://127.0.0.1:3100/` | `http://localhost:3100/` | `http://127.0.0.1:3100/account.html` |
| 三个都配（≈生产） | `http://127.0.0.1:3100/` | `http://localhost:3100/` | `http://account.localhost:3100/` |

要点：

- **`/admin`、`/admin/`、`/admin.html` 在任何配置下都是 404**（路由顶部的无条件守卫），管理页只在
  `ADMIN_ORIGIN` 的 Host 根路径渲染。所以"本地用 `/admin/` 看后台"是**过期说法**：本地要开后台，
  必须配一个与 `PUBLIC_ORIGIN` **Host 不同**的 `ADMIN_ORIGIN`（`127.0.0.1` 与 `localhost` 就算不同 Host）。
- 配了 `ACCOUNT_ORIGIN` 之后，`/account.html` 在下载站上是 **404**，注册页只认注册域名的根路径。
- 只在"没配 `ACCOUNT_ORIGIN` 且非 production"时，`/account.html` 才作为开发回退在下载站上可用——
  集成测试用的就是这条回退，所以测试里的地址**不等于**线上地址。
- `/api/status` 会同时返回三个地址（`publicUrl` / `adminUrl` / `accountUrl`），排查时先看它。

## 1. DNS 与证书

1. 为 `account.download.reversedeer.com` 添加指向现有服务器的 DNS 记录。
2. 在 1Panel 创建此域名的 HTTPS 网站，申请覆盖该完整域名的证书。`*.reversedeer.com` **不覆盖**此二级子域名（`console` 当时也踩过这一点）。

## 2. 反向代理

新网站沿用下载站的代理设置，转发到同一应用端口 `127.0.0.1:3100`，保留真实 Host、`X-Real-IP`、`X-Forwarded-Proto`。

**不要把根路径重写**为 `/account/` 或任何其他路径：应用按 `Host` 判断 surface，路径被改写后 `/` 不再落到注册页。

限流无需新建 zone：`deploy/openresty-http.conf.example` 里的 `$deer_auth_key` map 已加入 `~^/api/register$`，注册与登录共用 `deer_auth`。

## 3. 线上配置

```dotenv
PUBLIC_ORIGIN=https://download.reversedeer.com
ADMIN_ORIGIN=https://console.download.reversedeer.com
ACCOUNT_ORIGIN=https://account.download.reversedeer.com
```

确认线上 Compose 的 environment 转发 `ACCOUNT_ORIGIN`，保留现有存储挂载与其他配置：

```yaml
ACCOUNT_ORIGIN: ${ACCOUNT_ORIGIN:-}
```

三个 origin 必须互不相同，否则应用启动即报错。生产环境下 `ACCOUNT_ORIGIN` 必须是 https。

**重要**：生产环境下，只有设置了 `ACCOUNT_ORIGIN` 才会存在 `POST /api/register`。未设置时该接口一律 404，这是刻意的失败关闭——避免升级了代码但还没配好域名时，在下载站上开出一个无需认证就能建账号的入口。

## 4. 更新与重启

```sh
cd /opt/deer-drive
docker compose up -d --build deer-drive
```

首次启动会把数据库 `user_version` 升到 **9**，建出 `invites`（含明文 `code` 列）与 `invite_uses` 两张表。
这两张表在 users 表之后创建，不受旧库 users 重建影响；启动时还会清掉 `code` 为空的邀请码行（那类行永远无法核销）。

## 5. 验收清单

- `https://account.download.reversedeer.com/` 显示注册表单（**根路径**）。
- 注册站上 `/account.html` 同样可用，`/index.html` 会 308 跳到 `/`。
- 同一域名下 `/api/login`、`/api/admin/users`、`/client.js`、`/admin.js` 全部 404。
- `https://download.reversedeer.com/api/register`、`https://download.reversedeer.com/account.html`
  与 `https://console.download.reversedeer.com/api/register` 均 404。
- 后台「邀请码」页每个邀请码一张卡：卡片上直接显示邀请码（纯文本）+ 复制按钮、`已使用 / 总数`、
  状态与有效期；行操作在 **⋯ 菜单**里（编辑 / 删除），没有勾选与批量删除。
- 用邀请码注册成功后，浏览器自动跳回下载站登录页；注册站在浏览器里**没有**留下任何会话 Cookie。
- 下载站登录页底部一行：左「忘记密码？联系管理员」（仅「忘记密码？」是 `mailto:reversedeer@gmail.com`
  链接，「联系管理员」是纯文本），右「注册？Sign up」指向注册站。
- 注册表单：密码框内的 placeholder 写明规则（≥8 位，数字 + 字母（大小写均可）+ 特殊字符）；
  用户名重复与两次密码不一致会在**填写过程中实时提示**（用户名探测需要先填对邀请码，见第 6 节）。
- 后台弹窗里的按钮尺寸一致（复制 / 关闭、解绑 / 创建通行密钥等不再一高一矮）。

## 6. 行为约定（改动时不要破坏）

| 约定 | 说明 |
| --- | --- |
| 邀请码明文入库 | `invites.code` 存明文，后台列表直接显示并可复制，便于重发而不必重新生成；`codeHash` 只作唯一索引与查找键，任何接口响应都不返回。**代价：库文件或备份被读到就等于拿到可用邀请码**，备份权限按此收紧。 |
| 用尽是终点 | 用尽瞬间写入 `exhaustedAt`，此后永久失效：不能加数量、不能复活，只能删除。 |
| 未用尽才可改数量 | `maxUses` 必须**严格大于** `usedCount`；改到不大于已使用数量会被拒绝。 |
| 注册不建会话 | 注册成功返回 201、不设 Cookie，用户回下载站正常登录，MFA / 通行密钥 / 限流 / 审计全部复用一个入口。 |
| 失败文案统一 | 邀请码不存在、过期、用尽对外都是同一句「邀请码无效或已失效」，避免被用来枚举有效码。 |
| 注册站是白名单 | `server/app.mjs` 里注册域名的可访问路径是显式白名单，新增路由不会自动对它开放。 |
| 用户名探测要凭邀请码 | `POST /api/register/available` 必须继续要求一个可核销的邀请码，并与注册共用密封信封 + 一次性挑战。**改成无需邀请码就等于开放账号枚举**。 |
| 弹窗按钮同尺寸 | `.modal-body .button` 会归一化尺寸；`-sm` 只用于表格与工具栏，不要用在弹窗里。 |
| 密码规则 | 至少 8 位，含字母、数字、特殊字符；**不要求**同时有大写和小写。服务端 `server/validation.mjs` 是唯一裁决者，前端强度条只是提示。 |
