import { createFileRoute } from '@tanstack/react-router'
import { forbidden, ok, resolveUser } from '#/lib/auth'
import { listScheduledPayslips } from '#/lib/db'
import { resolveUsers } from '#/lib/dootask-server'

// /apps/payslip/api/payslips/scheduled
// GET → 管理员查看「定时发放」清单（含未到期，附员工昵称）；取消/立即发放复用 PATCH /payslips/:id。
// 静态段 scheduled 优先于动态 $id，与 batch / unviewed 同理。
export const Route = createFileRoute('/api/payslips/scheduled')({
  server: {
    handlers: {
      GET: async ({ request }: { request: Request }) => {
        const user = await resolveUser(request)
        if (!user.isAdmin) return forbidden('仅管理员可查看定时发放清单')
        const rows = listScheduledPayslips()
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
