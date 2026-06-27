import { createFileRoute } from '@tanstack/react-router'
import { badRequest, forbidden, notFound, ok, resolveUser } from '#/lib/auth'
import { getPayslipSignature } from '#/lib/db'

// 取 /api/payslips/:id/signature 路径里的工资条 id（id 在 payslips 段之后）。
function payslipIdFromUrl(url: string): number {
  const segs = new URL(url).pathname.split('/').filter(Boolean)
  const i = segs.lastIndexOf('payslips')
  return parseInt(i >= 0 ? (segs[i + 1] ?? '') : '', 10)
}

// /apps/payslip/api/payslips/:id/signature
// GET → 取某条工资条的手写签名图（PNG data URL）。仅本人或管理员可看，避免签名图随列表批量外泄。
export const Route = createFileRoute('/api/payslips/$id/signature')({
  server: {
    handlers: {
      GET: async ({ request }: { request: Request }) => {
        const user = await resolveUser(request)
        const id = payslipIdFromUrl(request.url)
        if (!Number.isFinite(id) || id <= 0) return badRequest('无效的 id')

        const row = getPayslipSignature(id)
        if (!row) return notFound('工资条不存在')
        if (!user.isAdmin && row.userId !== user.userId)
          return forbidden('无权查看该签名')
        return ok({ signature: row.signature })
      },
    },
  },
})
