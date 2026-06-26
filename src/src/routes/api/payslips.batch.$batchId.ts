import { createFileRoute } from '@tanstack/react-router'
import { badRequest, forbidden, notFound, ok, resolveUser } from '#/lib/auth'
import { getBatch, getBatchRows } from '#/lib/db'
import { resolveUsers } from '#/lib/dootask-server'

// 从路径末段取 batchId。
function idFromUrl(url: string): number {
  const seg = new URL(url).pathname.split('/').filter(Boolean).pop()
  return parseInt(seg ?? '', 10)
}

// /apps/payslip/api/payslips/batch/:batchId
// GET → 某批次的明细：批次信息 + 各行工资条（含当前状态、员工昵称）。仅管理员。
export const Route = createFileRoute('/api/payslips/batch/$batchId')({
  server: {
    handlers: {
      GET: async ({ request }: { request: Request }) => {
        const user = resolveUser(request)
        if (!user.isAdmin) return forbidden('仅管理员可查看批次明细')
        const id = idFromUrl(request.url)
        if (!Number.isFinite(id) || id <= 0) return badRequest('无效的批次 id')

        const batch = getBatch(id)
        if (!batch) return notFound('批次不存在')

        const rows = getBatchRows(id)
        if (rows.length) {
          const token = request.headers.get('x-user-token')
          const names = await resolveUsers(
            rows.map((r) => r.userId),
            token,
          )
          for (const r of rows) r.employeeName = names[r.userId]?.nickname
        }
        return ok({ batch, rows })
      },
    },
  },
})
