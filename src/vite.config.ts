import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import { devtools } from '@tanstack/devtools-vite'

import { tanstackStart } from '@tanstack/react-start/plugin/vite'

import viteReact from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { nitro } from 'nitro/vite'

// 插件挂载在主程序的 /apps/payslip 前缀下，资源 URL 与路由都要带这个 base。
// 与 nginx.conf 的 location /apps/payslip/、menu_items.url 的 apps/payslip/ 必须完全一致。
const config = defineConfig({
  base: '/apps/payslip/',
  resolve: { tsconfigPaths: true },
  plugins: [
    devtools(),
    nitro({
      rollupConfig: { external: [/^@sentry\//] },
      // 定时工资条到期自动发放：每分钟扫描一次到期的 scheduled 工资条 → 转 issued + 通知。
      // node-server 预设启动时会拉起 croner 调度器执行 scheduledTasks（与 crm 同栈）。
      experimental: { tasks: true },
      tasks: {
        'payslip:scheduled-issue': {
          handler: fileURLToPath(
            new URL('./src/tasks/scheduled-issue.ts', import.meta.url),
          ),
          description: '定时工资条到期自动发放',
        },
        'payslip:daily-backup': {
          handler: fileURLToPath(
            new URL('./src/tasks/daily-backup.ts', import.meta.url),
          ),
          description: '每日自动备份数据库',
        },
      },
      // 每分钟扫描到期定时发放；每天 03:00 自动备份整库并保留最近 7 份。
      // 注意：croner 用容器本地时区，镜像 TZ=PRC（北京时间），故 '0 3' = 北京凌晨 3 点（业务低峰）。
      scheduledTasks: {
        '* * * * *': ['payslip:scheduled-issue'],
        '0 3 * * *': ['payslip:daily-backup'],
      },
    }),
    tailwindcss(),
    tanstackStart(),
    viteReact(),
  ],
})

export default config
