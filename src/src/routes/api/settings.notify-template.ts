import { createFileRoute } from '@tanstack/react-router'
import { badRequest, forbidden, ok, readJson, resolveUser } from '#/lib/auth'
import { audit } from '#/lib/audit'
import {
  DEFAULT_NOTIFY_TEMPLATE,
  PLACEHOLDERS,
  getNotifyTemplate,
  setNotifyTemplate,
} from '#/lib/notify'

// /apps/payslip/api/settings/notify-template
// GET → 当前发放通知模板 + 默认模板 + 可用变量（仅管理员）
// PUT → 保存模板（仅管理员）；传空或与默认一致则回落默认
export const Route = createFileRoute('/api/settings/notify-template')({
  server: {
    handlers: {
      GET: async ({ request }: { request: Request }) => {
        const user = await resolveUser(request)
        if (!user.isAdmin) return forbidden('仅管理员可查看通知模板')
        return ok({
          template: getNotifyTemplate(),
          defaultTemplate: DEFAULT_NOTIFY_TEMPLATE,
          placeholders: PLACEHOLDERS,
        })
      },

      PUT: async ({ request }: { request: Request }) => {
        const user = await resolveUser(request)
        if (!user.isAdmin) return forbidden('仅管理员可修改通知模板')
        const body = await readJson<{ template?: string }>(request)
        if (typeof body?.template !== 'string')
          return badRequest('模板内容无效')
        if (body.template.length > 4000)
          return badRequest('模板内容过长（上限 4000 字）')
        setNotifyTemplate(body.template)
        const template = getNotifyTemplate()
        audit({
          actorUserId: user.userId,
          action: 'settings.notify-template',
          targetType: 'settings',
          targetId: 'notify-template',
          detail: { length: template.length, isDefault: template === DEFAULT_NOTIFY_TEMPLATE },
        })
        return ok({ template })
      },
    },
  },
})
