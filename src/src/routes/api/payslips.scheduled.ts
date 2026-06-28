import { createFileRoute } from '@tanstack/react-router'
import { forbidden, ok, resolveUser, tokenFrom } from '#/lib/auth'
import { listScheduledPayslips } from '#/lib/db'
import { resolveUsers } from '#/lib/dootask-server'
import { reqLang, st } from '#/lib/i18n-server'

// /apps/payslip/api/payslips/scheduled
// GET → 管理员查看「定时发放」清单（含未到期，附员工昵称）；取消/立即发放复用 PATCH /payslips/:id。
// 静态段 scheduled 优先于动态 $id，与 batch / unviewed 同理。
export const Route = createFileRoute('/api/payslips/scheduled')({
  server: {
    handlers: {
      GET: async ({ request }: { request: Request }) => {
        const lang = reqLang(request)
        const user = await resolveUser(request)
        if (!user.isAdmin)
          return forbidden(
            st(lang, {
              zh: '仅管理员可查看定时发放清单',
              en: 'Only admins can view the scheduled issue list',
            }),
          )
        const rows = listScheduledPayslips()
        if (rows.length) {
          const token = tokenFrom(request)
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
