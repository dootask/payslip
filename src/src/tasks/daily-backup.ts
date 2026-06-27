import { defineTask } from 'nitro/task'
import { performBackup } from '#/lib/backup'

// 每日自动备份数据库（含手写签名/异议/审计/设置——全在库内）。
// 由 vite.config 的 scheduledTasks 每天触发一次；生成快照后只保留最近 7 份、超出删旧。
// 生产为 node-server 长驻进程，Nitro 的 croner 调度器启动即拉起（与 scheduled-issue 同栈）。
// 失败仅记错、不抛（旁路任务，不影响主进程）。
export default defineTask({
  meta: {
    name: 'payslip:daily-backup',
    description: '每日自动备份数据库并保留最近 7 份',
  },
  async run() {
    // 统一返回形状（ok+name），与 scheduled-issue 的 `return { result }` 一致，避免联合类型不被 defineTask 接受。
    let result: { ok: boolean; name: string }
    try {
      const entry = await performBackup(0, 'scheduled')
      console.log('[payslip] daily-backup:', entry.name, entry.size)
      result = { ok: true, name: entry.name }
    } catch (e) {
      console.error('[payslip] daily-backup failed:', (e as Error).message)
      result = { ok: false, name: '' }
    }
    return { result }
  },
})
