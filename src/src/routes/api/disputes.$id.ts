import { createFileRoute } from '@tanstack/react-router'
import {
  badRequest,
  forbidden,
  notFound,
  ok,
  readJson,
  resolveUser,
} from '#/lib/auth'
import { audit } from '#/lib/audit'
import { getDispute, replyDispute } from '#/lib/db'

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
        const user = await resolveUser(request)
        if (!user.isAdmin) return forbidden('仅管理员可处理异议')
        const id = idFromUrl(request.url)
        if (!Number.isFinite(id) || id <= 0) return badRequest('无效的 id')

        const body = await readJson<{ reply?: string; resolve?: boolean }>(
          request,
        )
        const reply =
          typeof body?.reply === 'string' ? body.reply.trim() : null
        const resolve = body?.resolve === true
        if (reply && reply.length > MAX_REPLY_LEN)
          return badRequest('回复内容过长，请精简后再提交')
        if (!reply && !resolve) return badRequest('请填写回复或标记解决')

        const before = getDispute(id)
        if (!before) return notFound('异议不存在')

        const updated = replyDispute(id, reply, resolve)
        if (!updated) return notFound('异议不存在')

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
        return ok(updated)
      },
    },
  },
})
