import { createFileRoute } from '@tanstack/react-router'
import { badRequest, forbidden, ok, readJson, resolveUser } from '#/lib/auth'
import { resolveUsers } from '#/lib/dootask-server'
import { reqLang, st } from '#/lib/i18n-server'

// POST /apps/payslip/api/users/resolve
// 按 userid 批量解析真实昵称（仅管理员，只读，不写库）：发放/批量发放界面选完员工后用于展示真实昵称。
// 复用 dootask-server.resolveUsers（经 DooTask getUserBasic + 缓存），查不到的 id 回退占位昵称。
export const Route = createFileRoute('/api/users/resolve')({
  server: {
    handlers: {
      POST: async ({ request }: { request: Request }) => {
        const lang = reqLang(request)
        const user = await resolveUser(request)
        if (!user.isAdmin)
          return forbidden(
            st(lang, {
              zh: '仅管理员可解析员工',
              en: 'Only admins can resolve employees',
            }),
          )

        const body = await readJson<{ ids?: Array<number> }>(request)
        const ids = Array.isArray(body?.ids)
          ? body.ids
              .map((n) => Number(n))
              .filter((n) => Number.isFinite(n) && n > 0)
          : null
        if (!ids)
          return badRequest(
            st(lang, { zh: '请求体无效', en: 'Invalid request body' }),
          )
        if (ids.length === 0) return ok({})
        if (ids.length > 500)
          return badRequest(
            st(lang, {
              zh: '单次最多解析 500 个用户',
              en: 'At most 500 users can be resolved at once',
            }),
          )

        const token = request.headers.get('x-user-token')
        const names = await resolveUsers(ids, token)
        return ok(names)
      },
    },
  },
})
