import { createFileRoute } from '@tanstack/react-router'
import { badRequest, forbidden, ok, readJson, resolveUser } from '#/lib/auth'
import { normalizeItems, PERIOD_RE, totalsOf } from '#/lib/batch'
import { newKeyCache, resolveUserIdByKey, resolveUsers } from '#/lib/dootask-server'
import type { BatchRowInput, BatchValidatedRow } from '#/lib/types'

// /apps/payslip/api/payslips/batch/validate
// POST → 批量校验（仅管理员，不写库）：解析员工标识、规整明细、算合计，逐行返回错误原因供预览标红。
export const Route = createFileRoute('/api/payslips/batch/validate')({
  server: {
    handlers: {
      POST: async ({ request }: { request: Request }) => {
        const user = await resolveUser(request)
        if (!user.isAdmin) return forbidden('仅管理员可批量发放')

        const body = await readJson<{ rows?: Array<BatchRowInput> }>(request)
        const rows = Array.isArray(body?.rows) ? body.rows : null
        if (!rows) return badRequest('请求体无效')
        if (rows.length === 0) return badRequest('没有可校验的数据')
        if (rows.length > 500) return badRequest('单次最多校验 500 行')

        const token = request.headers.get('x-user-token')
        const cache = newKeyCache()

        // 第一轮：逐行解析员工标识 + 校验明细/月份，收集错误。
        const results: Array<BatchValidatedRow> = []
        // 直接用 userId 的行，待批量解析昵称用于展示。
        const directIds = new Set<number>()

        for (let i = 0; i < rows.length; i++) {
          const row = rows[i]
          const idx = Number.isFinite(row?.idx) ? row.idx : i
          const errors: Array<string> = []

          // 员工标识：userId 优先；否则 email；否则 name。
          let userId: number | null = null
          let employeeName: string | null = null
          const rawId = Number(row?.userId)
          if (Number.isFinite(rawId) && rawId > 0) {
            userId = rawId
            directIds.add(rawId)
          } else {
            const key =
              (typeof row?.email === 'string' && row.email.trim()) ||
              (typeof row?.name === 'string' && row.name.trim()) ||
              ''
            if (!key) {
              errors.push('缺少员工标识（用户ID/邮箱/姓名至少填一项）')
            } else {
              const r = await resolveUserIdByKey(key, token, cache)
              if (r.ok) {
                userId = r.userid
                employeeName = r.nickname
              } else {
                errors.push(r.reason)
              }
            }
          }

          // 月份。
          const period = String(row?.period ?? '').trim()
          if (!PERIOD_RE.test(period)) errors.push('月份格式应为 YYYY-MM')

          // 明细 → 合计。
          const items = normalizeItems(row?.items)
          if (items.length === 0) errors.push('至少需要一条有效明细')
          const { gross, deduction, net } = totalsOf(items)

          results.push({
            idx,
            userId,
            employeeName,
            period,
            gross,
            deduction,
            net,
            items,
            remark:
              typeof row?.remark === 'string' && row.remark.trim()
                ? row.remark.trim()
                : null,
            errors,
          })
        }

        // 第二轮：为「直接用 userId」的行补昵称（email/name 行已在解析时拿到昵称）。
        if (directIds.size) {
          const names = await resolveUsers(Array.from(directIds), token)
          for (const r of results) {
            if (r.userId != null && r.employeeName == null) {
              r.employeeName = names[r.userId]?.nickname ?? `用户#${r.userId}`
            }
          }
        }

        return ok(results)
      },
    },
  },
})
