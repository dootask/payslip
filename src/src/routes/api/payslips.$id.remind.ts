import { createFileRoute } from '@tanstack/react-router'
import { badRequest, forbidden, notFound, ok, resolveUser } from '#/lib/auth'
import { getPayslip } from '#/lib/db'
import { resolveUsers } from '#/lib/dootask-server'
import { notifyPayslipReminder } from '#/lib/notify'

function payslipIdFromUrl(url: string): number {
  const segs = new URL(url).pathname.split('/').filter(Boolean)
  const i = segs.lastIndexOf('payslips')
  return parseInt(i >= 0 ? (segs[i + 1] ?? '') : '', 10)
}

// /apps/payslip/api/payslips/:id/remind
// POST → 管理员对「已发放但未查看」的员工再发一条提醒私信（催办）。
export const Route = createFileRoute('/api/payslips/$id/remind')({
  server: {
    handlers: {
      POST: async ({ request }: { request: Request }) => {
        const user = await resolveUser(request)
        if (!user.isAdmin) return forbidden('仅管理员可催办')
        const id = payslipIdFromUrl(request.url)
        if (!Number.isFinite(id) || id <= 0) return badRequest('无效的 id')

        const p = getPayslip(id)
        if (!p) return notFound('工资条不存在')
        if (p.status !== 'issued')
          return badRequest('仅已发放的工资条可催办')

        const token = request.headers.get('x-user-token')
        const names = await resolveUsers([p.userId], token)
        const nickname = names[p.userId]?.nickname || `用户#${p.userId}`
        const sent = await notifyPayslipReminder(p, nickname, token)
        return ok({ id, sent })
      },
    },
  },
})
