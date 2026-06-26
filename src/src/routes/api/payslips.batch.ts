import { createFileRoute } from '@tanstack/react-router'
import { badRequest, forbidden, ok, readJson, resolveUser } from '#/lib/auth'
import {
  normalizeItems,
  parseScheduledAt,
  PERIOD_RE,
  totalsOf,
} from '#/lib/batch'
import {
  createBatch,
  listBatches,
  setBatchTotal,
  upsertPayslip,
} from '#/lib/db'
import { notifyPayslipIssued, nicknamesOf } from '#/lib/notify'
import type { BatchCommitRow, BatchRowInput, Payslip } from '#/lib/types'

// /apps/payslip/api/payslips/batch
// GET  → 批次列表（仅管理员）
// POST → 批量提交：逐行 upsert 到同一批次（仅管理员，复用工资条状态机：draft 存草稿 / issued 直接发放）
export const Route = createFileRoute('/api/payslips/batch')({
  server: {
    handlers: {
      GET: ({ request }: { request: Request }) => {
        const user = resolveUser(request)
        if (!user.isAdmin) return forbidden('仅管理员可查看批次')
        return ok(listBatches())
      },

      POST: async ({ request }: { request: Request }) => {
        const user = resolveUser(request)
        if (!user.isAdmin) return forbidden('仅管理员可批量发放')

        const body = await readJson<{
          period?: string
          status?: string
          scheduledAt?: string
          rows?: Array<BatchRowInput>
        }>(request)
        if (!body) return badRequest('请求体无效')

        const batchPeriod = String(body.period ?? '').trim()
        if (!PERIOD_RE.test(batchPeriod))
          return badRequest('批次月份格式应为 YYYY-MM')
        const status =
          body.status === 'draft'
            ? 'draft'
            : body.status === 'scheduled'
              ? 'scheduled'
              : 'issued'

        // 定时发放：整批共用一个定时时间，到期由调度任务逐条转 issued + 通知。
        let scheduledAt: string | null = null
        if (status === 'scheduled') {
          const parsed = parseScheduledAt(body.scheduledAt)
          if (!parsed.ok) return badRequest(parsed.reason)
          scheduledAt = parsed.iso
        }

        const rows = Array.isArray(body.rows) ? body.rows : null
        if (!rows || rows.length === 0) return badRequest('没有可提交的数据')
        if (rows.length > 500) return badRequest('单次最多提交 500 行')

        // 先建批次，用其 id 标记每行 batch_id。
        const batch = createBatch(batchPeriod, status, rows.length, user.userId)

        // 提交阶段服务端再次轻量校验（不信任前端）：员工已应在校验阶段解析为 userId，这里只认 userId。
        const out: Array<BatchCommitRow> = []
        const issuedSaved: Array<Payslip> = [] // 成功发放的行，循环后统一通知员工
        let okCount = 0
        for (let i = 0; i < rows.length; i++) {
          const row = rows[i]
          const idx = Number.isFinite(row?.idx) ? row.idx : i
          const userId = Number(row?.userId)
          const period = String(row?.period ?? batchPeriod).trim()
          const items = normalizeItems(row?.items)

          if (!Number.isFinite(userId) || userId <= 0) {
            out.push({ idx, userId: 0, ok: false, error: '员工无效' })
            continue
          }
          if (!PERIOD_RE.test(period)) {
            out.push({ idx, userId, ok: false, error: '月份无效' })
            continue
          }
          if (items.length === 0) {
            out.push({ idx, userId, ok: false, error: '无有效明细' })
            continue
          }

          const { gross, deduction } = totalsOf(items)
          try {
            const saved = upsertPayslip(
              {
                userId,
                period,
                gross,
                deduction,
                items,
                remark:
                  typeof row?.remark === 'string' ? row.remark : null,
              },
              user.userId,
              status,
              batch.id,
              scheduledAt,
            )
            if (status === 'issued') issuedSaved.push(saved)
            okCount++
            out.push({ idx, userId, ok: true })
          } catch (e) {
            out.push({
              idx,
              userId,
              ok: false,
              error: (e as Error).message || '写入失败',
            })
          }
        }

        // 回填实际成功行数。
        setBatchTotal(batch.id, okCount)

        // 批量发放后逐个私信通知员工（顺序发送，天然限流；失败仅留痕，不影响已写入的数据）。
        let notified = 0
        if (issuedSaved.length) {
          const token = request.headers.get('x-user-token')
          const names = await nicknamesOf(
            issuedSaved.map((p) => p.userId),
            token,
          )
          for (const p of issuedSaved) {
            const okSend = await notifyPayslipIssued(
              p,
              names[p.userId] || `用户#${p.userId}`,
              token,
            )
            if (okSend) notified++
          }
        }

        return ok(
          {
            batchId: batch.id,
            period: batchPeriod,
            status,
            total: okCount,
            notified,
            results: out,
          },
          { status: 201 },
        )
      },
    },
  },
})
