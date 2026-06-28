import { createFileRoute } from '@tanstack/react-router'
import { forbidden, ok, resolveUser, tokenFrom } from '#/lib/auth'
import { listUnviewedPayslips } from '#/lib/db'
import { resolveUsers } from '#/lib/dootask-server'
import { reqLang, st } from '#/lib/i18n-server'

// /apps/payslip/api/payslips/unviewed
// GET → 管理员查看「已发放但员工尚未查看」的工资条清单（含员工昵称），用于催办。
// 静态段 unviewed 优先于动态 $id，与 batch 同理。
export const Route = createFileRoute('/api/payslips/unviewed')({
  server: {
    handlers: {
      GET: async ({ request }: { request: Request }) => {
        const lang = reqLang(request)
        const user = await resolveUser(request)
        if (!user.isAdmin)
          return forbidden(
            st(lang, {
              zh: '仅管理员可查看未查看清单',
              en: 'Only admins can view the unviewed list',
            }),
          )
        const rows = listUnviewedPayslips()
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
