import { audit } from '#/lib/audit'
import {
  evaluateIssueBreaches,
  formatBreachMessage,
} from '#/lib/cost-guard'
import {
  issueScheduledPayslip,
  listDueScheduledPayslips,
  markScheduledBlocked,
} from '#/lib/db'
import { notifyPayslipIssued, nicknamesOf } from '#/lib/notify'
import { pushAdminBadges, pushUserBadge } from '#/lib/badge'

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
  blocked: number
}> {
  const due = listDueScheduledPayslips()
  if (due.length === 0)
    return { due: 0, issued: 0, notified: 0, blocked: 0 }

  // 定时任务无操作人 token，nicknamesOf 内部回退机器人 token 解析昵称（失败为占位名）。
  const names = await nicknamesOf(
    due.map((p) => p.userId),
    null,
  )

  let issued = 0
  let notified = 0
  let blocked = 0
  for (const p of due) {
    // A2：无人值守发放前评估成本阈值。超限「绝不静默超发」——不发放，置 notify_status=failed 留痕 +
    // 写审计告警（markScheduledBlocked 去重，避免每分钟重复告警），保持 scheduled 待管理员处理。
    const breaches = evaluateIssueBreaches([
      { userId: p.userId, period: p.period, gross: p.gross, net: p.net },
    ])
    if (breaches.length > 0) {
      blocked++
      if (markScheduledBlocked(p.id)) {
        audit({
          actorUserId: 0,
          action: 'cost.block',
          targetType: 'payslip',
          targetId: p.id,
          detail: {
            period: p.period,
            reason: formatBreachMessage(breaches),
            breaches,
          },
        })
      }
      continue
    }

    const updated = issueScheduledPayslip(p.id)
    if (!updated) continue // 已被管理员改动（取消/手动发放）→ 跳过
    issued++
    // 定时到期自动发放留痕：actor=0 表示系统（无操作人），via=scheduled 标记来源，
    // 补齐审计链路里「最自动化的发放路径」此前的缺口。
    audit({
      actorUserId: 0,
      action: 'payslip.issue',
      targetType: 'payslip',
      targetId: p.id,
      detail: {
        userId: p.userId,
        period: p.period,
        gross: p.gross,
        deduction: p.gross - p.net,
        net: p.net,
        via: 'scheduled',
      },
    })
    const okSent = await notifyPayslipIssued(
      updated,
      names[p.userId] || `用户#${p.userId}`,
      null,
    )
    if (okSent) notified++
    // 该员工「未查看」+1 → 重算下推菜单角标。
    void pushUserBadge(p.userId)
  }
  // 本轮自动发放可能造成通知失败 → 重算下推管理员角标（仅一次）。
  if (issued > 0) void pushAdminBadges()
  return { due: due.length, issued, notified, blocked }
}
