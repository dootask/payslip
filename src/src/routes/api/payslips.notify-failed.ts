import { createFileRoute } from '@tanstack/react-router'
import { forbidden, ok, resolveUser } from '#/lib/auth'
import { listFailedNotifyPayslips } from '#/lib/db'
import { resolveUsers } from '#/lib/dootask-server'

// /apps/payslip/api/payslips/notify-failed
// GET → 管理员查看「已发放但通知发送失败」的工资条清单（含员工昵称），用于重发（B5）。
// 静态段 notify-failed 优先于动态 $id，与 unviewed/batch 同理。
export const Route = createFileRoute('/api/payslips/notify-failed')({
  server: {
    handlers: {
      GET: async ({ request }: { request: Request }) => {
        const user = await resolveUser(request)
        if (!user.isAdmin) return forbidden('仅管理员可查看通知失败清单')
        const rows = listFailedNotifyPayslips()
        if (rows.length) {
          const token = request.headers.get('x-user-token')
          const names = await resolveUsers(
            rows.map((r) => r.userId),
            token,
          )
          for (const r of rows) r.employeeName = names[r.userId]?.nickname
        }
        return ok(rows)
      },
    },
  },
})
