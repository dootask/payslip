import { createFileRoute } from '@tanstack/react-router'
import { badRequest, ok, resolveUser, tokenFrom } from '#/lib/auth'
import { markViewed } from '#/lib/db'
import { pushUserBadge } from '#/lib/badge'
import { reqLang, st } from '#/lib/i18n-server'

// 取 /api/payslips/:id/view 路径里的工资条 id（id 在 payslips 段之后）。
function payslipIdFromUrl(url: string): number {
  const segs = new URL(url).pathname.split('/').filter(Boolean)
  const i = segs.lastIndexOf('payslips')
  return parseInt(i >= 0 ? (segs[i + 1] ?? '') : '', 10)
}

// /apps/payslip/api/payslips/:id/view
// POST → 员工首次查看工资条时回写 viewed_at（仅本人、已发放、未查看过时写入一次）。
export const Route = createFileRoute('/api/payslips/$id/view')({
  server: {
    handlers: {
      POST: async ({ request }: { request: Request }) => {
        const lang = reqLang(request)
        const user = await resolveUser(request)
        const id = payslipIdFromUrl(request.url)
        if (!Number.isFinite(id) || id <= 0)
          return badRequest(st(lang, { zh: '无效的 id', en: 'Invalid id' }))
        // 仅本人能标记自己查看过；非本人/不存在则静默返回（不泄露存在性）。
        const res = markViewed(id, user.userId)
        // 查看后该员工「未查看」减少 → 重算下推菜单角标（fire-and-forget）。
        void pushUserBadge(user.userId, tokenFrom(request))
        return ok({ viewedAt: res?.viewedAt ?? null })
      },
    },
  },
})
