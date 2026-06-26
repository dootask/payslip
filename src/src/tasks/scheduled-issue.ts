import { defineTask } from 'nitro/task'
import { runScheduledIssue } from '#/lib/schedule-job'

// 定时工资条到期自动发放。由 vite.config 的 scheduledTasks 每分钟触发；
// 生产为 node-server 长驻进程，Nitro 的 croner 调度器在启动时即拉起（与 crm 同栈）。
// 开发期也可在 Nitro dev tasks 面板手动运行用于验证。
export default defineTask({
  meta: {
    name: 'payslip:scheduled-issue',
    description: '扫描到期的定时工资条并自动发放 + 通知员工',
  },
  async run() {
    const result = await runScheduledIssue()
    // 仅在有到期任务时打印，避免每分钟空跑刷日志。
    if (result.due) console.log('[payslip] scheduled-issue:', JSON.stringify(result))
    return { result }
  },
})
