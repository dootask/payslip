import { issueScheduledPayslip, listDueScheduledPayslips } from '#/lib/db'
import { notifyPayslipIssued, nicknamesOf } from '#/lib/notify'

// 定时发放的执行体：扫描已到期（scheduled_at <= now）的 scheduled 工资条，逐条转 issued 并通知员工。
// 由 Nitro scheduledTasks 周期触发（见 vite.config.ts）。运行在服务端长驻进程中，
// 能拿到环境变量（PAYSLIP_ADMIN_USER_IDS 等）与持久化在 SQLite 的机器人 token（无操作人场景）。

/**
 * 扫描并发放所有到期的定时工资条。
 * - 状态流转：issueScheduledPayslip 仅在记录仍为 scheduled 时生效（防并发/重复发放）。
 * - 通知：以机器人 token（无操作人）私信员工；机器人未配置或连不上主程序则仅留痕 failed，不阻断发放。
 * 返回本次扫描/发放/通知成功的计数。
 */
export async function runScheduledIssue(): Promise<{
  due: number
  issued: number
  notified: number
}> {
  const due = listDueScheduledPayslips()
  if (due.length === 0) return { due: 0, issued: 0, notified: 0 }

  // 定时任务无操作人 token，nicknamesOf 内部回退机器人 token 解析昵称（失败为占位名）。
  const names = await nicknamesOf(
    due.map((p) => p.userId),
    null,
  )

  let issued = 0
  let notified = 0
  for (const p of due) {
    const updated = issueScheduledPayslip(p.id)
    if (!updated) continue // 已被管理员改动（取消/手动发放）→ 跳过
    issued++
    const okSent = await notifyPayslipIssued(
      updated,
      names[p.userId] || `用户#${p.userId}`,
      null,
    )
    if (okSent) notified++
  }
  return { due: due.length, issued, notified }
}
