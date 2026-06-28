import { createFileRoute } from '@tanstack/react-router'
import { badRequest, forbidden, ok, readJson, resolveUser } from '#/lib/auth'
import { reqLang, st } from '#/lib/i18n-server'
import { audit } from '#/lib/audit'
import {
  NOTIFY_TYPES,
  listNotifyConfigs,
  setNotifyConfig,
} from '#/lib/notify-templates'
import type { NotifyMode, NotifyType } from '#/lib/notify-templates'

const MAX_LEN = 4000

// /apps/payslip/api/settings/notify-template
// GET → 全部通知类型的配置（内置双语 + 当前模式/自定义 + 变量），仅管理员。
// PUT → 保存某一类通知的模式与自定义文本，body { type, mode, custom? }，仅管理员。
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
              en: 'Only admins can view notification templates',
            }),
          )
        return ok({ items: listNotifyConfigs(lang) })
      },

      PUT: async ({ request }: { request: Request }) => {
        const lang = reqLang(request)
        const user = await resolveUser(request)
        if (!user.isAdmin)
          return forbidden(
            st(lang, {
              zh: '仅管理员可修改通知模板',
              en: 'Only admins can edit notification templates',
            }),
          )
        const body = await readJson<{
          type?: string
          mode?: string
          custom?: string
        }>(request)

        const type = body?.type as NotifyType | undefined
        if (!type || !NOTIFY_TYPES.includes(type))
          return badRequest(
            st(lang, { zh: '无效的通知类型', en: 'Invalid notification type' }),
          )
        const mode = body?.mode as NotifyMode | undefined
        if (mode !== 'zh' && mode !== 'en' && mode !== 'custom')
          return badRequest(st(lang, { zh: '无效的模式', en: 'Invalid mode' }))
        const custom = typeof body?.custom === 'string' ? body.custom : null
        if (mode === 'custom') {
          if (!custom || !custom.trim())
            return badRequest(
              st(lang, {
                zh: '自定义模式下模板内容不能为空',
                en: 'Custom template content cannot be empty',
              }),
            )
          if (custom.length > MAX_LEN)
            return badRequest(
              st(lang, {
                zh: '模板内容过长（上限 4000 字）',
                en: 'Template too long (4000 characters max)',
              }),
            )
        }

        setNotifyConfig(type, mode, custom)
        audit({
          actorUserId: user.userId,
          action: 'settings.notify-template',
          targetType: 'settings',
          targetId: `notify-template:${type}`,
          detail: {
            type,
            mode,
            customLen: mode === 'custom' ? custom!.length : 0,
          },
        })
        return ok({ items: listNotifyConfigs(lang) })
      },
    },
  },
})
