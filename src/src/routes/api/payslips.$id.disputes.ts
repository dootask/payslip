import { createFileRoute } from '@tanstack/react-router'
import {
  badRequest,
  forbidden,
  notFound,
  ok,
  readJson,
  resolveUser,
} from '#/lib/auth'
import { audit } from '#/lib/audit'
import { createDispute, getPayslip, listDisputesForPayslip } from '#/lib/db'

function payslipIdFromUrl(url: string): number {
  const segs = new URL(url).pathname.split('/').filter(Boolean)
  const i = segs.lastIndexOf('payslips')
  return parseInt(i >= 0 ? (segs[i + 1] ?? '') : '', 10)
}

const MAX_MESSAGE_LEN = 2000

// /apps/payslip/api/payslips/:id/disputes
// GET  → 当前用户对该工资条已提交的异议（含管理员回复）。员工只见自己的。
// POST → 员工对自己「已发放」的工资条提交一条异议（独立于签收，可多次）。body { message }
export const Route = createFileRoute('/api/payslips/$id/disputes')({
  server: {
    handlers: {
      GET: async ({ request }: { request: Request }) => {
        const user = await resolveUser(request)
        if (!user.userId) return forbidden('请先登录')
        const id = payslipIdFromUrl(request.url)
        if (!Number.isFinite(id) || id <= 0) return badRequest('无效的 id')

        const p = getPayslip(id)
        if (!p) return notFound('工资条不存在')
        // 员工只能看自己工资条的异议；管理员若查看他人工资条由全局 /api/disputes 负责，这里同样以归属过滤。
        if (p.userId !== user.userId && !user.isAdmin)
          return forbidden('只能查看自己工资条的异议')

        return ok(listDisputesForPayslip(id, p.userId))
      },

      POST: async ({ request }: { request: Request }) => {
        const user = await resolveUser(request)
        if (!user.userId) return forbidden('请先登录')
        const id = payslipIdFromUrl(request.url)
        if (!Number.isFinite(id) || id <= 0) return badRequest('无效的 id')

        const body = await readJson<{ message?: string }>(request)
        const message =
          typeof body?.message === 'string' ? body.message.trim() : ''
        if (!message) return badRequest('请填写异议内容')
        if (message.length > MAX_MESSAGE_LEN)
          return badRequest('异议内容过长，请精简后再提交')

        // 归属/状态校验：必须是本人、已发放的工资条才能提异议。
        const p = getPayslip(id)
        if (!p || p.userId !== user.userId)
          return forbidden('只能对自己的工资条提异议')
        if (p.status !== 'issued')
          return badRequest('该工资条尚未发放，无法提异议')

        const dispute = createDispute(id, user.userId, message)
        audit({
          actorUserId: user.userId,
          action: 'dispute.open',
          targetType: 'payslip',
          targetId: id,
          detail: {
            disputeId: dispute.id,
            period: p.period,
            messageLen: message.length,
          },
        })
        return ok(dispute, { status: 201 })
      },
    },
  },
})
