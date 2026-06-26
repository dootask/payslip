import { createFileRoute } from '@tanstack/react-router'
import { badRequest, forbidden, ok, readJson, resolveUser } from '#/lib/auth'
import { parseScheduledAt } from '#/lib/batch'
import { listPayslips, upsertPayslip } from '#/lib/db'
import { resolveUsers } from '#/lib/dootask-server'
import { notifyPayslipIssued } from '#/lib/notify'
import {
  isViewPasswordSet,
  redactPayslip,
  verifyViewPassword,
} from '#/lib/view-password'
import type { Payslip, PayslipInput, PayslipItem } from '#/lib/types'

// /apps/payslip/api/payslips
// GET  → 工资条列表（员工看自己，管理员看全部，附员工昵称）
// POST → 管理员录入/覆盖一条工资条
export const Route = createFileRoute('/api/payslips')({
  server: {
    handlers: {
      GET: async ({ request }: { request: Request }) => {
        const user = resolveUser(request)
        // 普通员工只看自己；管理员看全部。
        const rows = listPayslips(user.isAdmin ? undefined : user.userId)
        // 管理员视图补员工昵称（用前端透传的 token 调主程序解析）。
        if (user.isAdmin && rows.length) {
          const token = request.headers.get('x-user-token')
          const names = await resolveUsers(
            rows.map((r) => r.userId),
            token,
          )
          for (const r of rows) r.employeeName = names[r.userId]?.nickname
        }
        // 员工侧「查看密码」保护：已设密码且未随请求带对正确密码 → 脱敏（金额清零、locked=true）。
        // 管理员不受限。逐请求校验密码（明文经请求头 x-view-password 透传，同 x-user-id 轻量模型）。
        if (
          !user.isAdmin &&
          isViewPasswordSet() &&
          !verifyViewPassword(request.headers.get('x-view-password'))
        ) {
          return ok(rows.map((r) => redactPayslip(r)))
        }
        return ok(rows)
      },

      POST: async ({ request }: { request: Request }) => {
        const user = resolveUser(request)
        if (!user.isAdmin) return forbidden('仅管理员可发放工资条')

        const body = await readJson<Partial<PayslipInput>>(request)
        if (!body) return badRequest('请求体无效')

        const userId = Number(body.userId)
        const period = String(body.period ?? '').trim()
        if (!Number.isFinite(userId) || userId <= 0)
          return badRequest('请选择员工')
        if (!/^\d{4}-\d{2}$/.test(period))
          return badRequest('月份格式应为 YYYY-MM')

        // 金额一律为「分」整数，这里取整后再校验，避免前端传入小数。
        const gross = Math.round(Number(body.gross))
        const deduction = Math.round(Number(body.deduction))
        if (!Number.isFinite(gross) || gross < 0)
          return badRequest('应发金额无效')
        if (!Number.isFinite(deduction) || deduction < 0)
          return badRequest('扣除金额无效')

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
          const parsed = parseScheduledAt(body.scheduledAt)
          if (!parsed.ok) return badRequest(parsed.reason)
          scheduledAt = parsed.iso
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

        // 正式发放（含「修改后重发」）→ 给员工私信通知。失败仅留痕，不阻断发放。
        // 定时发放不在此刻通知：到期由调度任务转 issued 时再通知。
        if (status === 'issued') {
          const token = request.headers.get('x-user-token')
          const names = await resolveUsers([saved.userId], token)
          const nickname = names[saved.userId]?.nickname || `用户#${saved.userId}`
          await notifyPayslipIssued(saved, nickname, token)
        }

        return ok(saved, { status: 201 })
      },
    },
  },
})
