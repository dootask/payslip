import { createFileRoute } from '@tanstack/react-router'
import {
  badRequest,
  conflict,
  forbidden,
  notFound,
  ok,
  readJson,
  resolveUser,
  tokenFrom,
} from '#/lib/auth'
import { audit } from '#/lib/audit'
import {
  archiveAckById,
  deletePayslip,
  getPayslip,
  setPayslipStatus,
} from '#/lib/db'
import {
  evaluateIssueBreaches,
  formatBreachMessage,
} from '#/lib/cost-guard'
import { resolveUsers } from '#/lib/dootask-server'
import { reqLang, st } from '#/lib/i18n-server'
import { notifyPayslipIssued } from '#/lib/notify'
import { pushAdminBadges, pushUserBadge } from '#/lib/badge'
import type { UiLang } from '#/lib/i18n-server'
import type { PayslipStatus } from '#/lib/types'

// 从路径末段取 id（独立于 params 类型，稳妥）。
function idFromUrl(url: string): number {
  const seg = new URL(url).pathname.split('/').filter(Boolean).pop()
  return parseInt(seg ?? '', 10)
}

const STATUS_LABEL: Record<UiLang, Record<PayslipStatus, string>> = {
  zh: {
    draft: '草稿',
    scheduled: '定时发放',
    issued: '已发放',
    revoked: '已撤回',
  },
  en: {
    draft: 'Draft',
    scheduled: 'Scheduled',
    issued: 'Issued',
    revoked: 'Revoked',
  },
}

// A3：合法状态流转白名单（PATCH 目标仅 draft/issued/revoked；当前态可为任意四态）。
// issued→issued 即「重发」允许；同态的 draft→draft / revoked→revoked 等无意义流转被拒。
const ALLOWED_TRANSITIONS: Record<PayslipStatus, Array<PayslipStatus>> = {
  draft: ['issued', 'revoked'],
  scheduled: ['issued', 'draft', 'revoked'],
  issued: ['issued', 'revoked', 'draft'],
  revoked: ['issued', 'draft'],
}

// /apps/payslip/api/payslips/:id
// PATCH  → 管理员变更状态（发放 issued / 撤回 revoked / 转草稿 draft）
// DELETE → 管理员删除一条工资条
export const Route = createFileRoute('/api/payslips/$id')({
  server: {
    handlers: {
      PATCH: async ({ request }: { request: Request }) => {
        const lang = reqLang(request)
        const user = await resolveUser(request)
        if (!user.isAdmin)
          return forbidden(
            st(lang, {
              zh: '仅管理员可变更工资条状态',
              en: 'Only administrators can change payslip status',
            }),
          )
        const id = idFromUrl(request.url)
        if (!Number.isFinite(id) || id <= 0)
          return badRequest(st(lang, { zh: '无效的 id', en: 'Invalid id' }))

        const body = await readJson<{ status?: string; force?: boolean }>(
          request,
        )
        const status = body?.status as PayslipStatus | undefined
        if (status !== 'draft' && status !== 'issued' && status !== 'revoked')
          return badRequest(st(lang, { zh: '无效的状态', en: 'Invalid status' }))

        const before = getPayslip(id)
        if (!before)
          return notFound(st(lang, { zh: '工资条不存在', en: 'Payslip not found' }))

        // A3：合法流转校验——拒绝无意义/非法的状态变更。
        if (!ALLOWED_TRANSITIONS[before.status]?.includes(status))
          return badRequest(
            st(lang, {
              zh: `不支持从「${STATUS_LABEL.zh[before.status]}」变更为「${STATUS_LABEL.zh[status]}」`,
              en: `Cannot change from "${STATUS_LABEL.en[before.status]}" to "${STATUS_LABEL.en[status]}"`,
            }),
          )

        // A3：已签收（含手写签名凭证）的工资条做「重发 / 撤回」属敏感操作，要求显式 force=true 二次确认，
        // 避免管理员误操作不可逆地销毁/隐藏签收回执。
        const isAckedSensitive =
          !!before.acknowledgedAt &&
          (status === 'issued' || status === 'revoked')
        if (isAckedSensitive && body?.force !== true)
          return conflict(
            status === 'issued'
              ? st(lang, {
                  zh: '该工资条已签收（含手写签名凭证）。重发将归档原签收回执并要求员工重新查看/签收，请确认后重试。',
                  en: 'This payslip has been acknowledged (with a handwritten signature). Reissuing will archive the original acknowledgement and require the employee to review/acknowledge again. Please confirm and retry.',
                })
              : st(lang, {
                  zh: '该工资条已签收（含手写签名凭证）。撤回将对员工隐藏该条，请确认后重试。',
                  en: 'This payslip has been acknowledged (with a handwritten signature). Revoking it will hide the payslip from the employee. Please confirm and retry.',
                }),
            { needConfirm: true },
          )

        // A2：PATCH→issued（草稿/撤回/定时 转为发放、或重发）同属「发放」路径，必须同样过成本闸门，
        // 否则可「先存草稿再 PATCH 发放」绕过 POST 上的拦截。超限默认硬阻断，force=true 知情放行（写审计）。
        let overrideBreaches: ReturnType<typeof evaluateIssueBreaches> = []
        if (status === 'issued') {
          const breaches = evaluateIssueBreaches([
            {
              userId: before.userId,
              period: before.period,
              gross: before.gross,
              net: before.net,
            },
          ])
          if (breaches.length > 0) {
            if (body?.force !== true)
              return conflict(formatBreachMessage(breaches, lang), {
                needConfirm: true,
                breaches,
              })
            overrideBreaches = breaches
          }
        }

        // A3：仅「重发（→issued）」会清空 ack/反馈/签名——清空前先归档签收凭证；撤回不清空、无需归档。
        let archived: ReturnType<typeof archiveAckById> = null
        if (before.acknowledgedAt && status === 'issued') {
          archived = archiveAckById(id, 'reissue', user.userId)
        }

        const updated = setPayslipStatus(id, status)
        if (!updated)
          return notFound(st(lang, { zh: '工资条不存在', en: 'Payslip not found' }))

        if (overrideBreaches.length > 0) {
          audit({
            actorUserId: user.userId,
            action: 'cost.override',
            targetType: 'payslip',
            targetId: updated.id,
            detail: {
              period: updated.period,
              net: updated.net,
              breaches: overrideBreaches,
            },
          })
        }
        if (archived) {
          audit({
            actorUserId: user.userId,
            action: 'payslip.ack-archive',
            targetType: 'payslip',
            targetId: updated.id,
            detail: { ...archived, trigger: 'reissue' },
          })
        }

        audit({
          actorUserId: user.userId,
          action:
            status === 'issued'
              ? 'payslip.issue'
              : status === 'revoked'
                ? 'payslip.revoke'
                : 'payslip.draft',
          targetType: 'payslip',
          targetId: updated.id,
          detail: {
            userId: updated.userId,
            period: updated.period,
            net: updated.net,
            fromStatus: before?.status ?? null,
            toStatus: status,
          },
        })

        // 撤回→重新发放 / 草稿→发放：通知员工。撤回/转草稿不通知。
        if (status === 'issued') {
          const token = tokenFrom(request)
          const names = await resolveUsers([updated.userId], token)
          const nickname =
            names[updated.userId]?.nickname || `用户#${updated.userId}`
          await notifyPayslipIssued(updated, nickname, token)
        }
        // 状态变化会影响员工「未查看」与管理员「通知失败」计数 → 重算下推角标。
        const reqToken = tokenFrom(request)
        void pushUserBadge(updated.userId, reqToken)
        void pushAdminBadges(reqToken)

        return ok(updated)
      },

      DELETE: async ({ request }: { request: Request }) => {
        const lang = reqLang(request)
        const user = await resolveUser(request)
        if (!user.isAdmin)
          return forbidden(
            st(lang, { zh: '仅管理员可删除工资条', en: 'Only administrators can delete payslips' }),
          )
        const id = idFromUrl(request.url)
        if (!Number.isFinite(id) || id <= 0)
          return badRequest(st(lang, { zh: '无效的 id', en: 'Invalid id' }))
        const before = getPayslip(id)
        if (!deletePayslip(id))
          return notFound(st(lang, { zh: '工资条不存在', en: 'Payslip not found' }))
        audit({
          actorUserId: user.userId,
          action: 'payslip.delete',
          targetType: 'payslip',
          targetId: id,
          detail: before
            ? {
                userId: before.userId,
                period: before.period,
                gross: before.gross,
                deduction: before.deduction,
                net: before.net,
                status: before.status,
              }
            : null,
        })
        // 删除已发放/失败工资条会影响该员工与管理员计数 → 重算下推角标。
        const reqToken = tokenFrom(request)
        if (before?.userId) void pushUserBadge(before.userId, reqToken)
        void pushAdminBadges(reqToken)
        return ok({ id })
      },
    },
  },
})
