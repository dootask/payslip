import { createFileRoute } from '@tanstack/react-router'
import {
  badRequest,
  forbidden,
  notFound,
  ok,
  readJson,
  resolveUser,
  tokenFrom,
} from '#/lib/auth'
import { audit } from '#/lib/audit'
import {
  deleteDraftOnlyBatch,
  getBatch,
  getBatchRows,
  setBatchPayslipsStatus,
} from '#/lib/db'
import { resolveUsers } from '#/lib/dootask-server'
import { reqLang, st } from '#/lib/i18n-server'
import type { PayslipStatus } from '#/lib/types'

// 从路径末段取 batchId。
function idFromUrl(url: string): number {
  const seg = new URL(url).pathname.split('/').filter(Boolean).pop()
  return parseInt(seg ?? '', 10)
}

// /apps/payslip/api/payslips/batch/:batchId
// GET    → 某批次的明细：批次信息 + 各行工资条（含当前状态、员工昵称）。仅管理员。
// POST   → 整批操作（B3）：body { action: 'revoke' | 'draft' }，把批次内 issued/scheduled 行整批转 revoked/draft。
// DELETE → 删除「仅含草稿」的批次及其草稿行（B3）。批次内有已发放/定时/撤回行则拒绝。
// 均仅管理员；写操作走审计；整批转发放属敏感不在此提供（避免无差别批量重发）。
export const Route = createFileRoute('/api/payslips/batch/$batchId')({
  server: {
    handlers: {
      GET: async ({ request }: { request: Request }) => {
        const lang = reqLang(request)
        const user = await resolveUser(request)
        if (!user.isAdmin)
          return forbidden(
            st(lang, {
              zh: '仅管理员可查看批次明细',
              en: 'Only admins can view batch details',
            }),
          )
        const id = idFromUrl(request.url)
        if (!Number.isFinite(id) || id <= 0)
          return badRequest(
            st(lang, { zh: '无效的批次 id', en: 'Invalid batch id' }),
          )

        const batch = getBatch(id)
        if (!batch)
          return notFound(
            st(lang, { zh: '批次不存在', en: 'Batch does not exist' }),
          )

        const rows = getBatchRows(id)
        if (rows.length) {
          const token = tokenFrom(request)
          const names = await resolveUsers(
            rows.map((r) => r.userId),
            token,
          )
          for (const r of rows) r.employeeName = names[r.userId]?.nickname
        }
        return ok({ batch, rows })
      },

      POST: async ({ request }: { request: Request }) => {
        const lang = reqLang(request)
        const user = await resolveUser(request)
        if (!user.isAdmin)
          return forbidden(
            st(lang, {
              zh: '仅管理员可批量操作批次',
              en: 'Only admins can perform batch operations',
            }),
          )
        const id = idFromUrl(request.url)
        if (!Number.isFinite(id) || id <= 0)
          return badRequest(
            st(lang, { zh: '无效的批次 id', en: 'Invalid batch id' }),
          )

        const body = await readJson<{ action?: string }>(request)
        const action = body?.action
        if (action !== 'revoke' && action !== 'draft')
          return badRequest(
            st(lang, { zh: '无效的操作', en: 'Invalid operation' }),
          )

        const batch = getBatch(id)
        if (!batch)
          return notFound(
            st(lang, { zh: '批次不存在', en: 'Batch does not exist' }),
          )

        // 整批撤回 / 转草稿都只动「仍生效」的 issued/scheduled 行（draft/revoked 保持不变）。
        const toStatus: PayslipStatus = action === 'revoke' ? 'revoked' : 'draft'
        const affected = setBatchPayslipsStatus(
          id,
          toStatus,
          ['issued', 'scheduled'],
          user.userId,
        )
        if (affected.length === 0)
          return badRequest(
            st(lang, {
              zh: '该批次没有可操作的已发放/定时工资条',
              en: 'This batch has no issued/scheduled payslips to operate on',
            }),
          )

        // A3：转 issued 才会清空 ack 并归档；本端点仅 revoke/draft，archiveId 恒为 null。
        // 但仍逐条留痕归档（若未来扩展整批重发），保持与单条路径一致的审计形态。
        for (const a of affected) {
          if (a.archiveId != null) {
            audit({
              actorUserId: user.userId,
              action: 'payslip.ack-archive',
              targetType: 'payslip',
              targetId: a.id,
              detail: { archiveId: a.archiveId, trigger: 'batch-reissue' },
            })
          }
        }

        audit({
          actorUserId: user.userId,
          action: action === 'revoke' ? 'batch.revoke' : 'batch.draft',
          targetType: 'batch',
          targetId: id,
          detail: {
            period: batch.period,
            count: affected.length,
            payslipIds: affected.map((a) => a.id),
            fromStatuses: affected.reduce<Record<string, number>>((m, a) => {
              m[a.fromStatus] = (m[a.fromStatus] ?? 0) + 1
              return m
            }, {}),
            toStatus,
          },
        })

        return ok({ batchId: id, action, count: affected.length })
      },

      DELETE: async ({ request }: { request: Request }) => {
        const lang = reqLang(request)
        const user = await resolveUser(request)
        if (!user.isAdmin)
          return forbidden(
            st(lang, {
              zh: '仅管理员可删除批次',
              en: 'Only admins can delete batches',
            }),
          )
        const id = idFromUrl(request.url)
        if (!Number.isFinite(id) || id <= 0)
          return badRequest(
            st(lang, { zh: '无效的批次 id', en: 'Invalid batch id' }),
          )

        const batch = getBatch(id)
        if (!batch)
          return notFound(
            st(lang, { zh: '批次不存在', en: 'Batch does not exist' }),
          )

        const res = deleteDraftOnlyBatch(id)
        if (!res)
          return badRequest(
            st(lang, {
              zh: '该批次仍有已发放/定时/撤回的工资条，无法删除；请先撤回或单独处理。',
              en: 'This batch still has issued/scheduled/revoked payslips and cannot be deleted; please revoke or handle them individually first.',
            }),
          )

        audit({
          actorUserId: user.userId,
          action: 'batch.delete',
          targetType: 'batch',
          targetId: id,
          detail: { period: batch.period, deletedDrafts: res.deletedDrafts },
        })
        return ok({ batchId: id, deletedDrafts: res.deletedDrafts })
      },
    },
  },
})
