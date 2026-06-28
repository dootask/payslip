import { createFileRoute } from '@tanstack/react-router'
import { badRequest, forbidden, ok, readJson, resolveUser } from '#/lib/auth'
import { reqLang, st } from '#/lib/i18n-server'
import { audit } from '#/lib/audit'
import {
  defaultNotifyTemplate,
  getNotifyTemplate,
  getPlaceholders,
  setNotifyTemplate,
} from '#/lib/notify'

// /apps/payslip/api/settings/notify-template
// GET → 当前发放通知模板 + 默认模板 + 可用变量（仅管理员）
// PUT → 保存模板（仅管理员）；传空或与默认一致则回落默认
export const Route = createFileRoute('/api/settings/notify-template')({
  server: {
    handlers: {
      GET: async ({ request }: { request: Request }) => {
        const lang = reqLang(request)
        const user = await resolveUser(request)
        if (!user.isAdmin)
          return forbidden(
            st(lang, {
              zh: '仅管理员可查看通知模板',
              en: 'Only admins can view the notification template',
            }),
          )
        return ok({
          template: getNotifyTemplate(lang),
          defaultTemplate: defaultNotifyTemplate(lang),
          placeholders: getPlaceholders(lang),
        })
      },

      PUT: async ({ request }: { request: Request }) => {
        const lang = reqLang(request)
        const user = await resolveUser(request)
        if (!user.isAdmin)
          return forbidden(
            st(lang, {
              zh: '仅管理员可修改通知模板',
              en: 'Only admins can edit the notification template',
            }),
          )
        const body = await readJson<{ template?: string }>(request)
        if (typeof body?.template !== 'string')
          return badRequest(
            st(lang, { zh: '模板内容无效', en: 'Invalid template content' }),
          )
        if (body.template.length > 4000)
          return badRequest(
            st(lang, {
              zh: '模板内容过长（上限 4000 字）',
              en: 'Template too long (4000 characters max)',
            }),
          )
        setNotifyTemplate(body.template)
        const template = getNotifyTemplate(lang)
        audit({
          actorUserId: user.userId,
          action: 'settings.notify-template',
          targetType: 'settings',
          targetId: 'notify-template',
          detail: {
            length: template.length,
            isDefault:
              template === defaultNotifyTemplate('zh') ||
              template === defaultNotifyTemplate('en'),
          },
        })
        return ok({ template })
      },
    },
  },
})
