# 工资条 — DooTask 插件

在 DooTask 中发放与查看每月工资条。appid `payslip`，TanStack Start 单镜像全栈（页面 + `src/routes/api/**` 后端同进程，端口 3000），数据存容器内 SQLite（挂载卷 `payslip-data:/app/data`）。

> **产品定位**：本插件是「工资条发放 / 展示 / 签收」工具，**不含算薪引擎**——不代算个税、社保、累计预扣等。所有金额（gross/deduction/items）均由管理员**手工算好后录入或导入**，系统只做存储、展示、通知、签收与导出。录入表单与批量导入界面已标注此免责声明（B1）。

## 本地参考：先读本地，别联网

查 DooTask API / 约定 / 主程序行为时优先读本机源码，**别上网搜 DooTask**（线上文档会过时/不准）。下表代表词（`ref:xxx`）按「**本地路径存在就读 → 否则 `git clone --depth=1 https://github.com/<在线仓库> ${DOOTASK_REFS:-/tmp/dootask-refs}/<repo>` 后读**」获取：

| 代表词 | 用途 | 本机本地路径 | 在线仓库（clone 源） |
| --- | --- | --- | --- |
| `ref:dootask` | 主程序源码 | `/home/coder/workspaces/dootask` | `kuaifan/dootask`（公开） |
| `ref:tools` | `@dootask/tools` 前端库 + Go/Node/Python SDK | `/home/coder/workspaces/dootask-tools` | `dootask/tools`（公开） |
| `ref:crm` | 同栈样板·TanStack Start（本插件 1:1 参照，权限/握手/SQLite 写法都源自它） | `/home/coder/workspaces/dootask-plugins/crm` | `dootask/crm`（公开） |

> 上表取自技能 `dootask:create-plugin` 的 `references/samples.md`（按本插件栈已裁剪）；用到表外的样板时从该文件补对应 `ref:` 行。

## 雷区（踩了就 404 / 装不上）

- **basePath 四处必须一致**，全是 `/apps/payslip`：`src/vite.config.ts` 的 `base`、`src/src/router.tsx` 的 `basepath`、`0.1.0/nginx.conf` 的 `location`、`0.1.0/config.yml` 的 `menu_items.url`、前端内部链接（交给 router 自动加前缀，别手写裸路径）。
- nginx 需**两个 location**：先 `/apps/payslip/assets/`（剥前缀 → `http://payslip:3000/assets/`），再 `/apps/payslip/`（不剥前缀 → `http://payslip:3000`）。上游必须写**显式端口** `:3000`（漏端口 → 502）。
- 容器监听 **3000**、不对外暴露端口。
- `appid` = 镜像名 `dootask/payslip` = 路径前缀，三者同源别分叉。
- 顶层 `config.yml` 只放元数据；`fields`/`menu_items` 放 `0.1.0/config.yml`。
- `@dootask/tools` 分两侧别混用：**前端侧**(`appReady`/`getUserInfo`/`selectUsers`，依赖 window，SSR 下必须动态 `import()`，见 `src/src/lib/dootask.ts`)、**后端侧**(`DooTaskClient`，调主程序 `http://nginx`，见 `src/src/lib/dootask-server.ts`)。
- 管理员 = 安装时 `fields.type=user_select` 选的人（环境变量 `PAYSLIP_ADMIN_USER_IDS`），**不是** DooTask 系统管理员；为空时所有人按管理员处理。鉴权：前端每次请求带应用令牌 `Authorization: Bearer`（`@dootask/tools` 2.x 的 `getAppToken`，`lib/api.ts`），服务端 `src/src/lib/auth.ts` 的 `resolveUser`（async）凭它经 `dootask-server.verifyUserToken` → 主程序 `/api/users/info` **反查真实 userid**（60s TTL 缓存）再判身份与管理员；服务端用到的主程序接口须登记在 `config.yml` 的 `permissions`。无有效 token：生产=未认证访客（看不到数据、管理操作 403），本地开发回退种子管理员。查看密码仍走 `x-view-password`。所有管理写操作落 `audit_log`（A4，`lib/audit.ts`），管理界面「操作记录」可查。
- **定时任务靠 Nitro experimental tasks**：`src/vite.config.ts` 的 `nitro()` 里配 `experimental.tasks` + `scheduledTasks`，node-server 预设启动即拉起 croner 跑调度。两个任务：`payslip:scheduled-issue`（`* * * * *` 每分钟，定时发放到期 → `lib/schedule-job.ts`）、`payslip:daily-backup`（`0 3 * * *` 每天 03:00，croner 用容器本地时区、镜像 `TZ=PRC` 故为北京凌晨 3 点低峰，整库备份 → `lib/backup.performBackup`）。改调度别动这处配置，否则定时不触发。
- **数据备份**（`lib/backup.ts`，仿 `ref:crm` 裁剪）：产物是 better-sqlite3 在线 `db.backup()` 出的**纯 `.db` 一致性快照**——签名/异议/审计/设置全在库内、无独立附件，故不打 zip（CRM 才需打包 uploads）。落 `data/backups/`，手动（API `routes/api/backups.ts`+`backups.$name.ts`，仅管理员）与每日自动共用，`pruneBackups` 保留最近 7 份。**还原**=`closeDb`→覆盖主库→`fsync`→重试重开（不可逆，覆盖当前库）；下载：`GET backups/$name` 校验管理员后返回 60 秒有效的短时链接（`lib/download-link.ts` + `routes/api/downloads.$id.ts`），前端 `lib/dootask.ts` 的 `downloadFile` 交给 DooTask 下载。**重大避坑（已修，别回退）**：Rollup 把 `db.ts` 分别打进「路由」(`_ssr/router-*`) 与「定时任务」(`_chunks/audit.mjs`) 两个 chunk，**各一份模块实例**。若 `getDb` 的连接用模块级 `let _db`，dev 和**生产都会**有**两条** better-sqlite3 连接连同一个 `payslip.db`：还原时路由侧 `closeDb()` 关不掉任务侧那条，重叠导致覆盖后重开 `SQLITE_IOERR_SHORT_READ`（还原 500），且任务侧连接会变成指向旧 inode 的陈旧句柄。**修法**：`db.ts` 把连接挂 `globalThis[Symbol.for('payslip.db.singleton')]`，两份模块共享同一条连接；`restoreBackup` 再加重开重试兜底卷 settle 延迟。已在真实容器端到端验证还原成功、零短读。**别把连接改回模块级变量。**
- **重客户端库只在事件回调里动态 `import()`**（`xlsx`/`jspdf`/`html2canvas`，见 `lib/import.ts`、`lib/pdf.ts`），绝不顶层 import——否则进 SSR/主包，构建体积爆且 SSR 触达 window。
- **PDF 渲染避坑**：Tailwind v4 的 oklch 颜色会让 html2canvas 抛错；导出 HTML 走干净隐藏 iframe + 全 hex 配色（见 `lib/export-doc.ts`/`lib/pdf.ts`）。

## 命令

```bash
cd src && pnpm install && pnpm dev                                 # 本地开发（脱离宿主自动降级为独立模式）
docker build -t dootask/payslip:0.1.0 -f src/Dockerfile src        # 构建：tag 必须 = 安装版本号
# 上传+安装+验证全在 doo 内闭环（前置：sudo npm i -g @dootask/cli + doo auth login）：
# 1. 技能 dootask:create-plugin 的 scripts/upload_to_appstore.sh <本目录> 0.1.0 kuaifan
# 2. doo app fields    community_kuaifan_payslip
# 3. doo app install   community_kuaifan_payslip --param PAYSLIP_ADMIN_USER_IDS=<userid>
# 4. doo app containers/logs community_kuaifan_payslip               # 验证
```

验证：打开 `/apps/payslip` 应显示当前用户名 + 角色（握手成功）。回滚：`doo app uninstall community_kuaifan_payslip [--delete-data] --yes` 再 `doo app remove community_kuaifan_payslip --yes`。

## 目录

`src/` 源码 + Dockerfile；`0.1.0/` 版本目录（config.yml/docker-compose.yml/nginx.conf/CHANGELOG）；`.build.yml` 构建配置。

**数据模型**见 `src/src/lib/db.ts`，4 张表（均按需幂等迁移 `addColumnIfMissing`/`CREATE TABLE IF NOT EXISTS`）：
- `payslips`：核心表。金额 `gross/deduction/net` + items JSON 内 `amount` 均为**分**整数。状态机 `status`(draft/scheduled/issued/revoked) + `issued_at`/`scheduled_at`(UTC)；批次 `batch_id`；通知 `notify_status`/`notified_at`；查看 `viewed_at`；签收 `acknowledged_at`/`feedback`/`signature`(base64 PNG)。
- `salary_templates`：工资项模板（items JSON 键 `default_amount` 分，可空）。
- `payslip_batches`：批量发放批次（period/intent_status/total）。
- `sys_settings`(key,value)：机器人 token、通知模板、查看密码哈希、成本阈值、公司抬头等（键见 `lib/settings.ts` 的 `SETTING_KEYS`）。

接口在 `src/src/routes/api/`（TanStack 文件路由，静态段优先于 `$id`），权限在 `src/src/lib/auth.ts`，通知/调度/导出等在 `src/src/lib/`。新增依赖：`xlsx`(导入/CSV)、`jspdf`+`html2canvas`(PDF)、`croner`(随 Nitro tasks)、`scrypt`(node 内置，查看密码哈希)。
