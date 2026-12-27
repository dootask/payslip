## 架构升级
- 后端由 TanStack Start / Node.js SSR 全面迁移至 **MoonBit 1.0 Native** 单二进制原生服务端（`src/backend/`），内置 SQLite3、OpenSSL `EVP_PBE_scrypt`（与原 Node.js `crypto.scryptSync` 查看密码哈希 100% 字节级兼容）以及 `gcr.io/distroless/cc-debian12` 极简运行镜像
- 前端迁移为纯 **React 19 + Vite + Tailwind CSS v4 SPA**（`src/frontend/`），构建期自动产出 `.br` / `.gz` 预压缩静态资源
- 在 100% 兼容原有 API 契约、SQLite 数据表、备份还原及界面功能的前提下，镜像体积大幅降至 40 MB 以内（原 209 MB）、常驻内存降至 8 MB 以内（原 40.2 MB）

## 安全与稳定性
- 强化接口鉴权：除 `/api/ping`、`/healthz`、`/api/me` 及 60 秒随机短链下载接口 `/api/downloads/:id` 外，其余所有 `/api/*` 业务读写接口无有效 Token 一律严格返回 `401`
- 新增 `/healthz` 健康检查端点，并规范静态资源缓存头（HTML `no-cache`、`/assets/*` `immutable`、缺失静态资源 `404` + `no-store`）
