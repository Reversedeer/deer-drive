# 管理站独立域名

下载站：https://download.reversedeer.com/
管理站：https://console.download.reversedeer.com/

1. 为 `console.download.reversedeer.com` 添加指向现有服务器的 DNS 记录。
2. 在 1Panel 创建此域名的 HTTPS 网站，申请覆盖该完整域名的证书。`*.reversedeer.com` 不覆盖此二级子域名。
3. 新网站沿用现有下载站的反向代理设置，转发到同一应用端口 `127.0.0.1:3100`，保留真实 Host、X-Real-IP、X-Forwarded-Proto。不要把根路径重写为 `/admin/`。
4. 在线上 `.env` 设置：

```dotenv
PUBLIC_ORIGIN=https://download.reversedeer.com
ADMIN_ORIGIN=https://console.download.reversedeer.com
```

5. 确认线上 Compose 的 environment 转发 `ADMIN_ORIGIN`，保留现有存储挂载与其他配置：

```yaml
ADMIN_ORIGIN: ${ADMIN_ORIGIN:-https://console.download.reversedeer.com}
```

6. 覆盖本次修改的 `server/app.mjs`、`public/app.js` 后重建：

```sh
cd /opt/deer-drive
docker compose up -d --build deer-drive
```

管理站在新域名根路径显示，旧下载站 `/admin/` 返回 404；新域名需要重新登录，Cookie 不跨域迁移。
**未配置 `ADMIN_ORIGIN` 时后台页面没有入口**：`/admin`、`/admin/`、`/admin.html` 恒为 404，管理页只在
`ADMIN_ORIGIN` 的 Host 根路径渲染。本地要开后台，配一个与 `PUBLIC_ORIGIN` Host 不同的 `ADMIN_ORIGIN`
（如 `PUBLIC_ORIGIN=http://127.0.0.1:3100` + `ADMIN_ORIGIN=http://localhost:3100`），再打开 `http://localhost:3100/`。

本轮按用户要求未测试或审查，部署由用户手动验收。

接口同步规则：后台 `/api/admin/*` 与初始化接口仅在管理域名可用；登录挑战、MFA、身份验证令牌均绑定域名。
共用文件、密码与 2FA 接口按 Host 使用对应会话，后台操作仍检查管理员角色。
后台生成的临时下载链接指向下载站域名。两个站点共享静态资源和数据库，不需要跨域 API 请求或共享 Cookie Domain。
同步更新 `deploy/openresty-http.conf.example` 中新增的身份验证与 2FA 限流匹配时，应合并到已有 http 配置，避免重复定义限流区。
