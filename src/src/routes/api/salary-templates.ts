import { createFileRoute } from '@tanstack/react-router'
import { badRequest, forbidden, ok, readJson, resolveUser } from '#/lib/auth'
import { audit } from '#/lib/audit'
import { createTemplate, listTemplates } from '#/lib/db'
import type { SalaryTemplateInput, SalaryTemplateItem } from '#/lib/types'

/** 校验并规整模板入参；返回 { input } 或 { error }。default_amount 为可空「分」整数。 */
export function parseTemplateInput(
  body: Partial<SalaryTemplateInput> | null,
): { input: SalaryTemplateInput } | { error: string } {
  if (!body) return { error: '请求体无效' }
  const name = String(body.name ?? '').trim()
  if (!name) return { error: '请填写模板名' }
  if (!Array.isArray(body.items) || body.items.length === 0)
    return { error: '至少添加一条明细' }

  const items: Array<SalaryTemplateItem> = []
  for (const x of body.items) {
    const label = typeof x?.label === 'string' ? x.label.trim() : ''
    if (!label) return { error: '明细项名不能为空' }
    if (x.type !== 'earning' && x.type !== 'deduction')
      return { error: '明细类型无效' }
    let defaultAmount: number | null = null
    if (x.defaultAmount != null && x.defaultAmount !== ('' as unknown)) {
      const n = Math.round(Number(x.defaultAmount))
      if (!Number.isFinite(n) || n < 0) return { error: '预设金额无效' }
      defaultAmount = n
    }
    items.push({ label, type: x.type, defaultAmount })
  }
  return { input: { name, items } }
}

// /apps/payslip/api/salary-templates
// GET  → 模板列表（仅管理员）
// POST → 管理员新增模板
export const Route = createFileRoute('/api/salary-templates')({
  server: {
    handlers: {
      GET: async ({ request }: { request: Request }) => {
        const user = await resolveUser(request)
        if (!user.isAdmin) return forbidden('仅管理员可查看模板')
        return ok(listTemplates())
      },

      POST: async ({ request }: { request: Request }) => {
        const user = await resolveUser(request)
        if (!user.isAdmin) return forbidden('仅管理员可新增模板')
        const parsed = parseTemplateInput(
          await readJson<Partial<SalaryTemplateInput>>(request),
        )
        if ('error' in parsed) return badRequest(parsed.error)
        const created = createTemplate(parsed.input, user.userId)
        audit({
          actorUserId: user.userId,
          action: 'template.create',
          targetType: 'template',
          targetId: created.id,
          detail: { name: created.name, itemCount: created.items.length },
        })
        return ok(created, { status: 201 })
      },
    },
  },
})
