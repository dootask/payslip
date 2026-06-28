import { createFileRoute } from '@tanstack/react-router'
import { badRequest, forbidden, notFound, ok, readJson, resolveUser } from '#/lib/auth'
import { audit } from '#/lib/audit'
import { deleteTemplate, updateTemplate } from '#/lib/db'
import { reqLang, st } from '#/lib/i18n-server'
import type { SalaryTemplateInput } from '#/lib/types'
import { parseTemplateInput } from './salary-templates'

function idFromUrl(url: string): number {
  const seg = new URL(url).pathname.split('/').filter(Boolean).pop()
  return parseInt(seg ?? '', 10)
}

// /apps/payslip/api/salary-templates/:id
// PUT    → 管理员修改模板
// DELETE → 管理员删除模板
export const Route = createFileRoute('/api/salary-templates/$id')({
  server: {
    handlers: {
      PUT: async ({ request }: { request: Request }) => {
        const lang = reqLang(request)
        const user = await resolveUser(request)
        if (!user.isAdmin)
          return forbidden(
            st(lang, {
              zh: '仅管理员可修改模板',
              en: 'Only admins can edit templates',
            }),
          )
        const id = idFromUrl(request.url)
        if (!Number.isFinite(id) || id <= 0)
          return badRequest(st(lang, { zh: '无效的 id', en: 'Invalid id' }))
        const parsed = parseTemplateInput(
          await readJson<Partial<SalaryTemplateInput>>(request),
          lang,
        )
        if ('error' in parsed) return badRequest(parsed.error)
        const updated = updateTemplate(id, parsed.input)
        if (!updated)
          return notFound(
            st(lang, { zh: '模板不存在', en: 'Template does not exist' }),
          )
        audit({
          actorUserId: user.userId,
          action: 'template.update',
          targetType: 'template',
          targetId: updated.id,
          detail: { name: updated.name, itemCount: updated.items.length },
        })
        return ok(updated)
      },

      DELETE: async ({ request }: { request: Request }) => {
        const lang = reqLang(request)
        const user = await resolveUser(request)
        if (!user.isAdmin)
          return forbidden(
            st(lang, {
              zh: '仅管理员可删除模板',
              en: 'Only admins can delete templates',
            }),
          )
        const id = idFromUrl(request.url)
        if (!Number.isFinite(id) || id <= 0)
          return badRequest(st(lang, { zh: '无效的 id', en: 'Invalid id' }))
        if (!deleteTemplate(id))
          return notFound(
            st(lang, { zh: '模板不存在', en: 'Template does not exist' }),
          )
        audit({
          actorUserId: user.userId,
          action: 'template.delete',
          targetType: 'template',
          targetId: id,
        })
        return ok({ id })
      },
    },
  },
})
