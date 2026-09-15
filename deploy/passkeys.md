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
- 通行密钥直接登录通过设备用户验证后签发会话，不再要求 TOTP。
- 账密登录时，只要绑定 TOTP 或通行密钥，就必须再验证已绑定方式之一；两者都有时可选择。管理员可信 Cookie 不再跳过此登录步骤。
- 未绑定任何方式的普通用户仍可账密登录；管理员保留首次绑定要求。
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

## 操作记录

成功登录记录“账密”“通行密钥”“账密 + 2FA”或“账密 + 通行密钥”，对象列标明下载站/管理站。
未完成验证的登录不记为成功。原有历史登录条目保留原文，无法从缺失信息推断登录方式。
补齐首次创建 2FA、重置时删除旧 2FA/创建新 2FA、通行密钥创建/解绑，以及删除用户时级联删除凭据的记录。
用户自行改密和管理员为用户改密均显示“修改密码”；离线重置删除 2FA 也写入数据库操作记录。
日志只记录动作、账号与设备名称等必要信息，不写入密码、TOTP 密钥、验证码或 WebAuthn 响应。
