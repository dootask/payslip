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
import { checkAmount, parseScheduledAt } from '#/lib/batch'
import {
  archiveAckById,
  distinctPayslipUserIds,
  getPayslipByUserPeriod,
  listPayslips,
  upsertPayslip,
} from '#/lib/db'
import {
  evaluateIssueBreaches,
  formatBreachMessage,
} from '#/lib/cost-guard'
import { resolveUsers } from '#/lib/dootask-server'
import { reqLang, st } from '#/lib/i18n-server'
import { notifyPayslipIssued } from '#/lib/notify'
import { pushAdminBadges, pushUserBadge } from '#/lib/badge'
import {
  isViewPasswordSet,
  redactPayslip,
  verifyViewPassword,
} from '#/lib/view-password'
import type {
  Payslip,
  PayslipInput,
  PayslipItem,
  PayslipPage,
  PayslipStatus,
} from '#/lib/types'

const STATUSES: ReadonlyArray<PayslipStatus> = [
  'draft',
  'scheduled',
  'issued',
  'revoked',
]

/** 解析正整数 query 参数，非法/缺省返回 undefined。 */
function parsePositiveInt(raw: string | null): number | undefined {
  if (!raw) return undefined
  const n = Number(raw)
  return Number.isInteger(n) && n > 0 ? n : undefined
}

// /apps/payslip/api/payslips
// GET  → 工资条列表（员工看自己，管理员看全部，附员工昵称）；支持 period/status/search 过滤 + page/pageSize 分页
// POST → 管理员录入/覆盖一条工资条
export const Route = createFileRoute('/api/payslips')({
  server: {
    handlers: {
      GET: async ({ request }: { request: Request }) => {
        const user = await resolveUser(request)
        const url = new URL(request.url)
        const token = tokenFrom(request)
        const period = url.searchParams.get('period')?.trim() || null
        const search = url.searchParams.get('search')?.trim() || null
        const statusRaw = url.searchParams.get('status')?.trim() || null
        const status = STATUSES.includes(statusRaw as PayslipStatus)
          ? (statusRaw as PayslipStatus)
          : null
        const page = parsePositiveInt(url.searchParams.get('page'))
        const pageSize = parsePositiveInt(url.searchParams.get('pageSize'))

        let result: PayslipPage
        if (!user.isAdmin) {
          // 员工：DB 强制只看本人 issued；仅放行 period + 分页，status/search 一律忽略（防绕过）。
          result = listPayslips({ userId: user.userId, period, page, pageSize })
        } else if (search) {
          // 管理员按「员工 ID 或昵称」搜索：先取过滤范围内的去重 user_id，解析昵称，
          // 匹配 id 子串或昵称子串 → user_id 集合，再分页查询（昵称未入库，故在此层解析）。
          const candidates = distinctPayslipUserIds({ period, status })
          const names = await resolveUsers(candidates, token)
          const q = search.toLowerCase()
          const matched = candidates.filter(
            (id) =>
              String(id).includes(q) ||
              (names[id]?.nickname || '').toLowerCase().includes(q),
          )
          result = listPayslips({
            period,
            status,
            userIds: matched,
            page,
            pageSize,
          })
          for (const r of result.items)
            r.employeeName = names[r.userId]?.nickname
        } else {
          result = listPayslips({ period, status, page, pageSize })
          if (result.items.length) {
            const names = await resolveUsers(
              result.items.map((r) => r.userId),
              token,
            )
            for (const r of result.items)
              r.employeeName = names[r.userId]?.nickname
          }
        }

        // 员工侧「查看密码」保护：已设密码且未随请求带对正确密码 → 脱敏（金额清零、locked=true）。
        // 管理员不受限。逐请求校验密码（明文经请求头 x-view-password 透传，同 x-user-id 轻量模型）。
        let items = result.items
        if (
          !user.isAdmin &&
          isViewPasswordSet() &&
          !verifyViewPassword(request.headers.get('x-view-password'))
        ) {
          items = items.map((r) => redactPayslip(r))
        }
        return ok({
          items,
          total: result.total,
          page: result.page,
          pageSize: result.pageSize,
        })
      },

      POST: async ({ request }: { request: Request }) => {
        const lang = reqLang(request)
        const user = await resolveUser(request)
        if (!user.isAdmin)
          return forbidden(
            st(lang, { zh: '仅管理员可发放工资条', en: 'Only administrators can issue payslips' }),
          )

        const body = await readJson<Partial<PayslipInput> & { confirm?: boolean }>(
          request,
        )
        if (!body)
          return badRequest(st(lang, { zh: '请求体无效', en: 'Invalid request body' }))

        const userId = Number(body.userId)
        const period = String(body.period ?? '').trim()
        if (!Number.isFinite(userId) || userId <= 0)
          return badRequest(st(lang, { zh: '请选择员工', en: 'Please select an employee' }))
        if (!/^\d{4}-\d{2}$/.test(period))
          return badRequest(
            st(lang, { zh: '月份格式应为 YYYY-MM', en: 'Month must be in YYYY-MM format' }),
          )

        // 金额一律为「分」整数，这里取整后再校验，避免前端传入小数。
        const gross = Math.round(Number(body.gross))
        const deduction = Math.round(Number(body.deduction))
        // B7：与批量一致的金额校验——非负 + 合理上限（防天文数字溢出 MAX_SAFE_INTEGER）。
        const grossErr = checkAmount(gross, lang)
        if (grossErr)
          return badRequest(st(lang, { zh: `应发金额${grossErr}`, en: `Gross amount: ${grossErr}` }))
        const deductionErr = checkAmount(deduction, lang)
        if (deductionErr)
          return badRequest(
            st(lang, { zh: `扣除金额${deductionErr}`, en: `Deduction amount: ${deductionErr}` }),
          )

        const items: Array<PayslipItem> = Array.isArray(body.items)
          ? body.items
              .filter(
                (x): x is PayslipItem =>
                  !!x &&
                  typeof x.label === 'string' &&
                  x.label.trim() !== '' &&
                  Number.isFinite(Number(x.amount)) &&
                  (x.type === 'earning' || x.type === 'deduction'),
              )
              .map((x) => ({
                label: x.label.trim(),
                amount: Math.round(Number(x.amount)),
                type: x.type,
              }))
          : []

        // 发放意图：draft 存草稿 / scheduled 定时发放 / issued 正式发放（默认发放，兼容旧调用）。
        const status =
          body.status === 'draft'
            ? 'draft'
            : body.status === 'scheduled'
              ? 'scheduled'
              : 'issued'

        // 定时发放：校验定时时间（须晚于当前），转 ISO 入库。
        let scheduledAt: string | null = null
        if (status === 'scheduled') {
          const parsed = parseScheduledAt(body.scheduledAt, lang)
          if (!parsed.ok) return badRequest(parsed.reason)
          scheduledAt = parsed.iso
        }

        const net = gross - deduction
        const confirm = body.confirm === true

        // A2：发放前评估成本阈值。默认硬阻断，管理员显式 confirm=true 方可知情超发（写审计）。
        // 仅对正式发放（issued）拦截；草稿/定时不计入「已发放」成本，定时到期时再由调度任务把关。
        let overrideBreaches: ReturnType<typeof evaluateIssueBreaches> = []
        if (status === 'issued') {
          const breaches = evaluateIssueBreaches([{ userId, period, gross, net }])
          if (breaches.length > 0) {
            if (!confirm)
              return conflict(formatBreachMessage(breaches, lang), {
                needConfirm: true,
                breaches,
              })
            overrideBreaches = breaches
          }
        }

        // A3：若本次会覆盖一条「已签收」记录（issued/scheduled 会清空 ack/反馈/签名），先归档签收凭证。
        let archived: ReturnType<typeof archiveAckById> = null
        if (status === 'issued' || status === 'scheduled') {
          const existing = getPayslipByUserPeriod(userId, period)
          if (existing?.acknowledgedAt) {
            archived = archiveAckById(
              existing.id,
              status === 'scheduled' ? 'reschedule' : 'reissue',
              user.userId,
            )
          }
        }

        const saved: Payslip = upsertPayslip(
          {
            userId,
            period,
            gross,
            deduction,
            items,
            remark: typeof body.remark === 'string' ? body.remark : null,
          },
          user.userId,
          status,
          null,
          scheduledAt,
        )

        if (archived) {
          audit({
            actorUserId: user.userId,
            action: 'payslip.ack-archive',
            targetType: 'payslip',
            targetId: saved.id,
            detail: { ...archived, trigger: 'overwrite' },
          })
        }
        if (overrideBreaches.length > 0) {
          audit({
            actorUserId: user.userId,
            action: 'cost.override',
            targetType: 'payslip',
            targetId: saved.id,
            detail: { period, gross, net, breaches: overrideBreaches },
          })
        }

        audit({
          actorUserId: user.userId,
          action:
            status === 'issued'
              ? 'payslip.issue'
              : status === 'scheduled'
                ? 'payslip.schedule'
                : 'payslip.draft',
          targetType: 'payslip',
          targetId: saved.id,
          detail: {
            userId: saved.userId,
            period: saved.period,
            gross: saved.gross,
            deduction: saved.deduction,
            net: saved.net,
            status: saved.status,
            scheduledAt: saved.scheduledAt,
          },
        })

        // 正式发放（含「修改后重发」）→ 给员工私信通知。失败仅留痕，不阻断发放。
        // 定时发放不在此刻通知：到期由调度任务转 issued 时再通知。
        if (status === 'issued') {
          const token = request.headers.get('x-user-token')
          const names = await resolveUsers([saved.userId], token)
          const nickname = names[saved.userId]?.nickname || `用户#${saved.userId}`
          await notifyPayslipIssued(saved, nickname, token)
          // 该员工「未查看」+1；通知若失败则管理员「通知失败」也变 → 重算下推角标。
          void pushUserBadge(saved.userId)
          void pushAdminBadges()
        }

        return ok(saved, { status: 201 })
      },
    },
  },
})
