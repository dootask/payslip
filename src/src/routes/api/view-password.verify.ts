import { createFileRoute } from '@tanstack/react-router'
import { ok, readJson, resolveUser } from '#/lib/auth'
import { verifyViewPassword } from '#/lib/view-password'

// /apps/payslip/api/view-password/verify
// POST → 校验员工输入的查看密码是否正确。body: { password: string } → { ok: boolean }
// 通过后前端缓存密码（sessionStorage）并随后续请求头 x-view-password 透传，服务端逐请求复核才返金额。
// 静态段 verify 优先于其它动态路由（与 batch/unviewed 同理）。
export const Route = createFileRoute('/api/view-password/verify')({
  server: {
    handlers: {
      POST: async ({ request }: { request: Request }) => {
        await resolveUser(request)
        const body = await readJson<{ password?: string }>(request)
        const password = typeof body?.password === 'string' ? body.password : ''
        return ok({ ok: verifyViewPassword(password) })
      },
    },
  },
})
