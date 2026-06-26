import { createFileRoute } from '@tanstack/react-router'
import {
  badRequest,
  forbidden,
  notFound,
  ok,
  readJson,
  resolveUser,
} from '#/lib/auth'
import { deletePayslip, setPayslipStatus } from '#/lib/db'
import { resolveUsers } from '#/lib/dootask-server'
import { notifyPayslipIssued } from '#/lib/notify'
import type { PayslipStatus } from '#/lib/types'

// 从路径末段取 id（独立于 params 类型，稳妥）。
function idFromUrl(url: string): number {
  const seg = new URL(url).pathname.split('/').filter(Boolean).pop()
  return parseInt(seg ?? '', 10)
}

// /apps/payslip/api/payslips/:id
// PATCH  → 管理员变更状态（发放 issued / 撤回 revoked / 转草稿 draft）
// DELETE → 管理员删除一条工资条
export const Route = createFileRoute('/api/payslips/$id')({
  server: {
    handlers: {
      PATCH: async ({ request }: { request: Request }) => {
        const user = resolveUser(request)
        if (!user.isAdmin) return forbidden('仅管理员可变更工资条状态')
        const id = idFromUrl(request.url)
        if (!Number.isFinite(id) || id <= 0) return badRequest('无效的 id')

        const body = await readJson<{ status?: string }>(request)
        const status = body?.status as PayslipStatus | undefined
        if (status !== 'draft' && status !== 'issued' && status !== 'revoked')
          return badRequest('无效的状态')

        const updated = setPayslipStatus(id, status)
        if (!updated) return notFound('工资条不存在')

        // 撤回→重新发放 / 草稿→发放：通知员工。撤回/转草稿不通知。
        if (status === 'issued') {
          const token = request.headers.get('x-user-token')
          const names = await resolveUsers([updated.userId], token)
          const nickname =
            names[updated.userId]?.nickname || `用户#${updated.userId}`
          await notifyPayslipIssued(updated, nickname, token)
        }

        return ok(updated)
      },

      DELETE: ({ request }: { request: Request }) => {
        const user = resolveUser(request)
        if (!user.isAdmin) return forbidden('仅管理员可删除工资条')
        const id = idFromUrl(request.url)
        if (!Number.isFinite(id) || id <= 0) return badRequest('无效的 id')
        return deletePayslip(id) ? ok({ id }) : notFound('工资条不存在')
      },
    },
  },
})
