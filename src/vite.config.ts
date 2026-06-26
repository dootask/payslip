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
      },
      scheduledTasks: { '* * * * *': ['payslip:scheduled-issue'] },
    }),
    tailwindcss(),
    tanstackStart(),
    viteReact(),
  ],
})

export default config
