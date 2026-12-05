import { createFileRoute } from '@tanstack/react-router'
import {
  badRequest,
  conflict,
  forbidden,
  ok,
  readJson,
  resolveUser,
  tokenFrom,
} from '#/lib/auth'
import { audit } from '#/lib/audit'
import { parseBatchRow, parseScheduledAt, PERIOD_RE } from '#/lib/batch'
import {
  archiveAckById,
  createBatch,
  getPayslipByUserPeriod,
  listBatches,
  setBatchTotal,
  upsertPayslip,
} from '#/lib/db'
import {
  evaluateIssueBreaches,
  formatBreachMessage,
} from '#/lib/cost-guard'
import { notifyPayslipIssued, nicknamesOf } from '#/lib/notify'
import { pushAdminBadges, pushUserBadge } from '#/lib/badge'
import { reqLang, st } from '#/lib/i18n-server'
import type { BatchCommitRow, BatchRowInput, Payslip } from '#/lib/types'

// /apps/payslip/api/payslips/batch
// GET  → 批次列表（仅管理员）
// POST → 批量提交：逐行 upsert 到同一批次（仅管理员，复用工资条状态机：draft 存草稿 / issued 直接发放）
export const Route = createFileRoute('/api/payslips/batch')({
  server: {
    handlers: {
      GET: async ({ request }: { request: Request }) => {
        const lang = reqLang(request)
        const user = await resolveUser(request)
        if (!user.isAdmin)
          return forbidden(
            st(lang, {
              zh: '仅管理员可查看批次',
              en: 'Only admins can view batches',
            }),
          )
        return ok(listBatches())
      },

      POST: async ({ request }: { request: Request }) => {
        const lang = reqLang(request)
        const user = await resolveUser(request)
        if (!user.isAdmin)
          return forbidden(
            st(lang, {
              zh: '仅管理员可批量发放',
              en: 'Only admins can issue payslips in batch',
            }),
          )

        const body = await readJson<{
          period?: string
          status?: string
          scheduledAt?: string
          confirm?: boolean
          rows?: Array<BatchRowInput>
        }>(request)
        if (!body)
          return badRequest(
            st(lang, { zh: '请求体无效', en: 'Invalid request body' }),
          )

        const batchPeriod = String(body.period ?? '').trim()
        if (!PERIOD_RE.test(batchPeriod))
          return badRequest(
            st(lang, {
              zh: '批次月份格式应为 YYYY-MM',
              en: 'Batch month format should be YYYY-MM',
            }),
          )
        const status =
          body.status === 'draft'
            ? 'draft'
            : body.status === 'scheduled'
              ? 'scheduled'
              : 'issued'

        // 定时发放：整批共用一个定时时间，到期由调度任务逐条转 issued + 通知。
        let scheduledAt: string | null = null
        if (status === 'scheduled') {
          const parsed = parseScheduledAt(body.scheduledAt, lang)
          if (!parsed.ok) return badRequest(parsed.reason)
          scheduledAt = parsed.iso
        }

        const rows = Array.isArray(body.rows) ? body.rows : null
        if (!rows || rows.length === 0)
          return badRequest(
            st(lang, { zh: '没有可提交的数据', en: 'No data to submit' }),
          )
        if (rows.length > 500)
          return badRequest(
            st(lang, {
              zh: '单次最多提交 500 行',
              en: 'At most 500 rows can be submitted at once',
            }),
          )

        // 提交阶段服务端再次校验（不信任前端）：逐行解析 + B7 金额校验（非负 / 上限），不整批失败。
        const parsed = rows.map((row, i) =>
          parseBatchRow(row, i, batchPeriod, lang),
        )
        const valid = parsed.filter((p) => p.ok)

        // A2：正式发放前对「本批将发放的有效行」整体评估成本阈值（按 period 投影：库内现有 issued 覆盖 + 本批新增）。
        // 月总上限是聚合口径，故超限时整批闸门拦截；管理员显式 confirm=true 方可知情超发（写审计）。
        let overrideBreaches: ReturnType<typeof evaluateIssueBreaches> = []
        if (status === 'issued' && valid.length > 0) {
          const breaches = evaluateIssueBreaches(
            valid.map((p) => ({
              userId: p.userId,
              period: p.period,
              gross: p.gross,
              net: p.net,
            })),
          )
          if (breaches.length > 0) {
            if (body.confirm !== true)
              return conflict(formatBreachMessage(breaches, lang), {
                needConfirm: true,
                breaches,
              })
            overrideBreaches = breaches
          }
        }

        // 先建批次，用其 id 标记每行 batch_id。
        const batch = createBatch(batchPeriod, status, rows.length, user.userId)

        const out: Array<BatchCommitRow> = []
        const issuedSaved: Array<Payslip> = [] // 成功发放的行，循环后统一通知员工
        const archivedAcks: Array<NonNullable<ReturnType<typeof archiveAckById>>> =
          []
        let okCount = 0
        for (const p of parsed) {
          if (!p.ok) {
            out.push({ idx: p.idx, userId: p.userId, ok: false, error: p.error })
            continue
          }
          try {
            // A3：覆盖一条「已签收」记录前先归档其签收凭证（issued/scheduled 会清空 ack/反馈/签名）。
            if (status === 'issued' || status === 'scheduled') {
              const existing = getPayslipByUserPeriod(p.userId, p.period)
              if (existing?.acknowledgedAt) {
                const a = archiveAckById(
                  existing.id,
                  status === 'scheduled' ? 'reschedule' : 'reissue',
                  user.userId,
                )
                if (a) archivedAcks.push(a)
              }
            }
            const saved = upsertPayslip(
              {
                userId: p.userId,
                period: p.period,
                gross: p.gross,
                deduction: p.deduction,
                items: p.items,
                remark: p.remark,
              },
              user.userId,
              status,
              batch.id,
              scheduledAt,
            )
            if (status === 'issued') issuedSaved.push(saved)
            okCount++
            out.push({ idx: p.idx, userId: p.userId, ok: true })
          } catch (e) {
            out.push({
              idx: p.idx,
              userId: p.userId,
              ok: false,
              error:
                (e as Error).message ||
                st(lang, { zh: '写入失败', en: 'Write failed' }),
            })
          }
        }

        // 回填实际成功行数。
        setBatchTotal(batch.id, okCount)

        audit({
          actorUserId: user.userId,
          action: 'batch.commit',
          targetType: 'batch',
          targetId: batch.id,
          detail: {
            period: batchPeriod,
            status,
            requested: rows.length,
            committed: okCount,
            failed: rows.length - okCount,
            scheduledAt,
          },
        })
        for (const a of archivedAcks) {
          audit({
            actorUserId: user.userId,
            action: 'payslip.ack-archive',
            targetType: 'payslip',
            targetId: a.payslipId,
            detail: { ...a, trigger: 'batch-overwrite', batchId: batch.id },
          })
        }
        if (overrideBreaches.length > 0) {
          audit({
            actorUserId: user.userId,
            action: 'cost.override',
            targetType: 'batch',
            targetId: batch.id,
            detail: { period: batchPeriod, breaches: overrideBreaches },
          })
        }

        // 批量发放后逐个私信通知员工（顺序发送，天然限流；失败仅留痕，不影响已写入的数据）。
        let notified = 0
        if (issuedSaved.length) {
          const token = tokenFrom(request)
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
          // 批量发放后：每个员工「未查看」+1、管理员「通知失败」可能变 → 重算下推角标。
          for (const p of issuedSaved) void pushUserBadge(p.userId, token)
          void pushAdminBadges(token)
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
