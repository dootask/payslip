import { createFileRoute } from '@tanstack/react-router'
import { forbidden, ok, resolveUser } from '#/lib/auth'
import { listAuditLogs } from '#/lib/db'
import { reqLang, st } from '#/lib/i18n-server'
import { nicknamesOf } from '#/lib/notify'

// /apps/payslip/api/audit
// GET → 审计日志查询（仅管理员）。
// query: target_type、target_id、action（可选过滤）；limit（1~200，默认 50）、offset（默认 0）分页。
// 返回 { items, total, limit, offset }，items 按时间倒序。
export const Route = createFileRoute('/api/audit')({
  server: {
    handlers: {
      GET: async ({ request }: { request: Request }) => {
        const lang = reqLang(request)
        const user = await resolveUser(request)
        if (!user.isAdmin)
          return forbidden(
            st(lang, {
              zh: '仅管理员可查看审计日志',
              en: 'Only admins can view audit logs',
            }),
          )

        const url = new URL(request.url)
        const targetType = url.searchParams.get('target_type')
        const targetId = url.searchParams.get('target_id')
        const action = url.searchParams.get('action')
        const limit = parseInt(url.searchParams.get('limit') ?? '', 10)
        const offset = parseInt(url.searchParams.get('offset') ?? '', 10)

        const { items, total } = listAuditLogs({
          targetType: targetType || null,
          targetId: targetId || null,
          action: action || null,
          limit: Number.isFinite(limit) ? limit : undefined,
          offset: Number.isFinite(offset) ? offset : undefined,
        })

        // 附操作人昵称（actor>0 经主程序解析；0 表示系统/定时无操作人）。
        const token = request.headers.get('x-user-token')
        const actorIds = [
          ...new Set(items.map((i) => i.actorUserId).filter((id) => id > 0)),
        ]
        const names = actorIds.length ? await nicknamesOf(actorIds, token) : {}
        const withNames = items.map((i) => ({
          ...i,
          actorName:
            i.actorUserId === 0
              ? st(lang, { zh: '系统', en: 'System' })
              : names[i.actorUserId] || `用户#${i.actorUserId}`,
        }))

        return ok({
          items: withNames,
          total,
          limit: Number.isFinite(limit) ? Math.min(Math.max(limit, 1), 200) : 50,
          offset: Number.isFinite(offset) ? Math.max(offset, 0) : 0,
        })
      },
    },
  },
})
