# 通行密钥与旧后台入口

服务器现已由用户确认升级到 1.1.0，原网站文件与数据均存在，不需要执行恢复步骤。
本轮改动尚未测试、审查或部署，原发布包不包含本轮通行密钥功能。

## 入口

管理站仅使用 ADMIN_ORIGIN 配置的根地址，例如 https://console.download.reversedeer.com/。
`/admin`、`/admin/`、`/admin.html` 现在始终返回 404。`/api/admin/*` 是管理业务接口，继续保留。
启动日志显示 PUBLIC_ORIGIN 和 ADMIN_ORIGIN；未配置后台域名时打印“未配置 ADMIN_ORIGIN”，不再宣传旧路径。

## 通行密钥

- 个人中心 → 通行密钥：列表、创建、解绑。创建和解绑都必须先输入当前密码。
- 每账号最多 5 条凭据，前后台共享这个限制。同步型密钥可能出现在多台设备上，不能按物理设备数量计数。
- 浏览器需要 HTTPS，并支持 WebAuthn；用户使用系统指纹、面容、PIN 或安全密钥确认。
- 注册要求 residentKey 和 userVerification，使用 none attestation，不收集设备证明证书。
- 下载站和它的 console 子域名共享 RP ID `download.reversedeer.com`，挑战仍绑定精确 Origin。
- 如果配置中的后台不属于下载站子域，则各自使用自己的 RP ID，需要分别绑定。
- 通行密钥登录替代密码输入，账号原有 TOTP 及管理员信任周期规则继续执行。
- SQLite passkeys 表保存 credential ID、公钥、计数器、名称、RP ID 和时间。私钥不发送给服务器。
- 删除账号会通过外键级联移除其凭据。解绑后该凭据不能再次登录；已有会话沿用当前会话策略。

## 接口

| 方法和路径 | 作用 |
| --- | --- |
| GET /api/passkeys | 当前账号的凭据列表 |
| POST /api/passkeys/register/options | 消耗当前密码验证令牌，开始注册 |
| POST /api/passkeys/register/verify | 验证注册结果并保存公钥 |
| DELETE /api/passkeys | 消耗当前密码验证令牌，解绑当前账号凭据 |
| POST /api/passkeys/login/options | 发出一次性登录挑战和 CSRF token |
| POST /api/passkeys/login/verify | 验证断言，继续 TOTP 或签发会话 |

挑战在服务器内存中保存 5 分钟，单次使用，绑定 Host/IP；注册额外绑定账号、会话与密码状态。
服务端依赖新增固定版本 @simplewebauthn/server；浏览器使用原生 navigator.credentials。

部署时必须同时更新 server/、public/、package.json 和 package-lock.json，再重建镜像安装依赖：

```sh
docker compose up -d --build deer-drive
```

保留原 .env、Compose、数据库和密钥。启动自动新增 passkeys 表，不重建现有账号/文件表。
生产前由用户手动验收注册、登录、TOTP、解绑和数量上限。本轮未执行这些验收。
