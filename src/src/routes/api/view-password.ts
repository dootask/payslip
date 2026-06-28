import { createFileRoute } from '@tanstack/react-router'
import { forbidden, ok, readJson, resolveUser } from '#/lib/auth'
import { audit } from '#/lib/audit'
import { reqLang, st } from '#/lib/i18n-server'
import { isViewPasswordSet, setViewPassword } from '#/lib/view-password'

// /apps/payslip/api/view-password
// GET → 当前是否启用了全局查看密码（仅返回布尔，绝不回传哈希）。
// PUT → 管理员设置/重置/清除查看密码。body: { password: string }；空字符串=清除（停用保护）。
export const Route = createFileRoute('/api/view-password')({
  server: {
    handlers: {
      GET: async ({ request }: { request: Request }) => {
        // 任意登录用户都可查询「是否启用」（前端据此决定是否弹密码门），但不泄露密码本身。
        await resolveUser(request)
        return ok({ configured: isViewPasswordSet() })
      },

      PUT: async ({ request }: { request: Request }) => {
        const lang = reqLang(request)
        const user = await resolveUser(request)
        if (!user.isAdmin)
          return forbidden(
            st(lang, {
              zh: '仅管理员可设置查看密码',
              en: 'Only admins can set the view password',
            }),
          )
        const body = await readJson<{ password?: string }>(request)
        const password = typeof body?.password === 'string' ? body.password : ''
        setViewPassword(password)
        const configured = isViewPasswordSet()
        // 仅记录「设置/清除」语义，绝不落库密码本身。
        audit({
          actorUserId: user.userId,
          action: 'settings.view-password',
          targetType: 'settings',
          targetId: 'view-password',
          detail: { configured },
        })
        return ok({ configured })
      },
    },
  },
})
