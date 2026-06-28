import { createFileRoute } from '@tanstack/react-router'
import { forbidden, ok, resolveUser } from '#/lib/auth'
import { listBackups, performBackup } from '#/lib/backup'
import { reqLang, st } from '#/lib/i18n-server'

// /apps/payslip/api/backups
// GET  → 备份列表（仅管理员）。
// POST → 立即生成一份数据库备份（仅管理员），生成后裁剪到最近 7 份并写审计。
export const Route = createFileRoute('/api/backups')({
  server: {
    handlers: {
      GET: async ({ request }: { request: Request }) => {
        const lang = reqLang(request)
        const user = await resolveUser(request)
        if (!user.isAdmin)
          return forbidden(
            st(lang, {
              zh: '仅管理员可管理备份',
              en: 'Only admins can manage backups',
            }),
          )
        return ok({ items: listBackups() })
      },

      POST: async ({ request }: { request: Request }) => {
        const lang = reqLang(request)
        const user = await resolveUser(request)
        if (!user.isAdmin)
          return forbidden(
            st(lang, {
              zh: '仅管理员可管理备份',
              en: 'Only admins can manage backups',
            }),
          )
        const entry = await performBackup(user.userId, 'manual')
        return ok(entry)
      },
    },
  },
})
