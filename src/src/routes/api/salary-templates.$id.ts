import { createFileRoute } from '@tanstack/react-router'
import { badRequest, forbidden, notFound, ok, readJson, resolveUser } from '#/lib/auth'
import { audit } from '#/lib/audit'
import { deleteTemplate, updateTemplate } from '#/lib/db'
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
        const user = await resolveUser(request)
        if (!user.isAdmin) return forbidden('仅管理员可修改模板')
        const id = idFromUrl(request.url)
        if (!Number.isFinite(id) || id <= 0) return badRequest('无效的 id')
        const parsed = parseTemplateInput(
          await readJson<Partial<SalaryTemplateInput>>(request),
        )
        if ('error' in parsed) return badRequest(parsed.error)
        const updated = updateTemplate(id, parsed.input)
        if (!updated) return notFound('模板不存在')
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
        const user = await resolveUser(request)
        if (!user.isAdmin) return forbidden('仅管理员可删除模板')
        const id = idFromUrl(request.url)
        if (!Number.isFinite(id) || id <= 0) return badRequest('无效的 id')
        if (!deleteTemplate(id)) return notFound('模板不存在')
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
