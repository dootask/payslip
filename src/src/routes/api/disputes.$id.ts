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
import { getDispute, getPayslip, replyDispute } from '#/lib/db'
import { nicknamesOf, notifyDisputeReplied } from '#/lib/notify'
import { pushAdminBadges } from '#/lib/badge'
import { reqLang, st } from '#/lib/i18n-server'

function idFromUrl(url: string): number {
  const seg = new URL(url).pathname.split('/').filter(Boolean).pop()
  return parseInt(seg ?? '', 10)
}

const MAX_REPLY_LEN = 2000

// /apps/payslip/api/disputes/:id
// PATCH → 管理员处理异议：写回复（reply）并可标记解决（resolve=true）。body { reply?, resolve? }
export const Route = createFileRoute('/api/disputes/$id')({
  server: {
    handlers: {
      PATCH: async ({ request }: { request: Request }) => {
        const lang = reqLang(request)
        const user = await resolveUser(request)
        if (!user.isAdmin)
          return forbidden(
            st(lang, {
              zh: '仅管理员可处理异议',
              en: 'Only admins can handle disputes',
            }),
          )
        const id = idFromUrl(request.url)
        if (!Number.isFinite(id) || id <= 0)
          return badRequest(st(lang, { zh: '无效的 id', en: 'Invalid id' }))

        const body = await readJson<{ reply?: string; resolve?: boolean }>(
          request,
        )
        const reply =
          typeof body?.reply === 'string' ? body.reply.trim() : null
        const resolve = body?.resolve === true
        if (reply && reply.length > MAX_REPLY_LEN)
          return badRequest(
            st(lang, {
              zh: '回复内容过长，请精简后再提交',
              en: 'Reply is too long, please shorten it and try again',
            }),
          )
        if (!reply && !resolve)
          return badRequest(
            st(lang, {
              zh: '请填写回复或标记解决',
              en: 'Please enter a reply or mark as resolved',
            }),
          )

        const before = getDispute(id)
        if (!before)
          return notFound(
            st(lang, { zh: '异议不存在', en: 'Dispute not found' }),
          )

        const updated = replyDispute(id, reply, resolve)
        if (!updated)
          return notFound(
            st(lang, { zh: '异议不存在', en: 'Dispute not found' }),
          )

        if (reply) {
          audit({
            actorUserId: user.userId,
            action: 'dispute.reply',
            targetType: 'dispute',
            targetId: id,
            detail: { payslipId: updated.payslipId, replyLen: reply.length },
          })
        }
        if (resolve && before.status !== 'resolved') {
          audit({
            actorUserId: user.userId,
            action: 'dispute.resolve',
            targetType: 'dispute',
            targetId: id,
            detail: { payslipId: updated.payslipId },
          })
        }

        // 通知员工：管理员已处理其异议（私信，失败不阻断处理流程）。
        try {
          const p = getPayslip(updated.payslipId)
          if (p) {
            const token = tokenFrom(request)
            const names = await nicknamesOf([updated.userId], token)
            await notifyDisputeReplied(
              { userId: updated.userId, period: p.period },
              names[updated.userId] || `用户#${updated.userId}`,
              reply,
              resolve,
              token,
            )
          }
        } catch (e) {
          console.error(
            '[payslip] notifyDisputeReplied failed:',
            (e as Error).message,
          )
        }
        // 异议被处理/解决 → 管理员「待处理异议」可能减少 → 重算下推管理员角标。
        void pushAdminBadges(tokenFrom(request))
        return ok(updated)
      },
    },
  },
})
