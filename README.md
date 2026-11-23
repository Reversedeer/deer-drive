# DeerDrive

DeerDrive 是一个自托管的文件存储站

支持用户注册，管理后台

## 本地运行

> [!CAUTION]
>
> Node.js >= 24.x

.env配置参考：

```dotenv
PUBLIC_ORIGIN=http://127.0.0.1:3100
ADMIN_ORIGIN=http://localhost:3100
COOKIE_SECURE=false
```

```sh
pnpm install --frozen-lockfile
pnpm start
```

| 入口 | 地址 |
| --- | --- |
| 下载站 | <http://127.0.0.1:3100/> |
| 管理站 | <http://localhost:3100/> |

## Docker

以 [.env.example](.env.example) 和 [compose.yaml](compose.yaml) 为参考，配置项目根目录的 `.env` 和存储挂载。

```sh
docker compose up -d --build deer-drive
```

首次部署时，在管理站创建管理员，然后按页面提示绑定认证器。执行 

`docker compose exec deer-drive cat /app/data/setup-token` 获取初始化令牌。

部署完成后可以通过"反向代理"发布到公网
