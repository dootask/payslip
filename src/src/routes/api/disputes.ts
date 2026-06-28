import { createFileRoute } from '@tanstack/react-router'
import { forbidden, ok, resolveUser } from '#/lib/auth'
import { listAllDisputes } from '#/lib/db'
import { resolveUsers } from '#/lib/dootask-server'
import { reqLang, st } from '#/lib/i18n-server'

// /apps/payslip/api/disputes
// GET → 管理员查看全部员工异议（可按 status=open|resolved 过滤），含员工昵称与工资条月份。
export const Route = createFileRoute('/api/disputes')({
  server: {
    handlers: {
      GET: async ({ request }: { request: Request }) => {
        const lang = reqLang(request)
        const user = await resolveUser(request)
        if (!user.isAdmin)
          return forbidden(
            st(lang, {
              zh: '仅管理员可查看异议清单',
              en: 'Only admins can view the dispute list',
            }),
          )

        const status = new URL(request.url).searchParams.get('status')
        const filter =
          status === 'open' || status === 'resolved' ? status : null
        const rows = listAllDisputes(filter)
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
