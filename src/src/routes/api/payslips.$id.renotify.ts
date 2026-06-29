import { createFileRoute } from '@tanstack/react-router'
import { badRequest, forbidden, notFound, ok, resolveUser } from '#/lib/auth'
import { audit } from '#/lib/audit'
import { getPayslip } from '#/lib/db'
import { resolveUsers } from '#/lib/dootask-server'
import { reqLang, st } from '#/lib/i18n-server'
import { notifyPayslipIssued } from '#/lib/notify'
import { pushAdminBadges } from '#/lib/badge'

function payslipIdFromUrl(url: string): number {
  const segs = new URL(url).pathname.split('/').filter(Boolean)
  const i = segs.lastIndexOf('payslips')
  return parseInt(i >= 0 ? (segs[i + 1] ?? '') : '', 10)
}

// /apps/payslip/api/payslips/:id/renotify
// POST → 管理员对「已发放」的工资条重发「已发放」通知（B5，主要针对 notify_status='failed' 的记录）。
// 复用 notifyPayslipIssued（幂等：重发即再 markNotified，成功转 sent / 失败仍 failed）。仅管理员，写审计。
export const Route = createFileRoute('/api/payslips/$id/renotify')({
  server: {
    handlers: {
      POST: async ({ request }: { request: Request }) => {
        const lang = reqLang(request)
        const user = await resolveUser(request)
        if (!user.isAdmin)
          return forbidden(
            st(lang, { zh: '仅管理员可重发通知', en: 'Only administrators can resend notifications' }),
          )
        const id = payslipIdFromUrl(request.url)
        if (!Number.isFinite(id) || id <= 0)
          return badRequest(st(lang, { zh: '无效的 id', en: 'Invalid id' }))

        const p = getPayslip(id)
        if (!p) return notFound(st(lang, { zh: '工资条不存在', en: 'Payslip not found' }))
        if (p.status !== 'issued')
          return badRequest(
            st(lang, {
              zh: '仅已发放的工资条可重发通知',
              en: 'Only issued payslips can have notifications resent',
            }),
          )

        const token = request.headers.get('x-user-token')
        const names = await resolveUsers([p.userId], token)
        const nickname = names[p.userId]?.nickname || `用户#${p.userId}`
        const sent = await notifyPayslipIssued(p, nickname, token)

        audit({
          actorUserId: user.userId,
          action: 'payslip.renotify',
          targetType: 'payslip',
          targetId: id,
          detail: {
            userId: p.userId,
            period: p.period,
            prevNotifyStatus: p.notifyStatus,
            sent,
          },
        })
        // 重发成功会使「通知失败」减少 → 重算下推管理员角标。
        if (sent) void pushAdminBadges()
        return ok({ id, sent })
      },
    },
  },
})
