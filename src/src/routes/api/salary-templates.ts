import { createFileRoute } from '@tanstack/react-router'
import { badRequest, forbidden, ok, readJson, resolveUser } from '#/lib/auth'
import { audit } from '#/lib/audit'
import { createTemplate, listTemplates } from '#/lib/db'
import { reqLang, st, type UiLang } from '#/lib/i18n-server'
import type { SalaryTemplateInput, SalaryTemplateItem } from '#/lib/types'

/** 校验并规整模板入参；返回 { input } 或 { error }。default_amount 为可空「分」整数。 */
export function parseTemplateInput(
  body: Partial<SalaryTemplateInput> | null,
  lang: UiLang = 'zh',
): { input: SalaryTemplateInput } | { error: string } {
  if (!body)
    return { error: st(lang, { zh: '请求体无效', en: 'Invalid request body' }) }
  const name = String(body.name ?? '').trim()
  if (!name)
    return {
      error: st(lang, { zh: '请填写模板名', en: 'Please enter a template name' }),
    }
  if (!Array.isArray(body.items) || body.items.length === 0)
    return {
      error: st(lang, {
        zh: '至少添加一条明细',
        en: 'Add at least one line item',
      }),
    }

  const items: Array<SalaryTemplateItem> = []
  for (const x of body.items) {
    const label = typeof x?.label === 'string' ? x.label.trim() : ''
    if (!label)
      return {
        error: st(lang, {
          zh: '明细项名不能为空',
          en: 'Line item name cannot be empty',
        }),
      }
    if (x.type !== 'earning' && x.type !== 'deduction')
      return {
        error: st(lang, {
          zh: '明细类型无效',
          en: 'Invalid line item type',
        }),
      }
    let defaultAmount: number | null = null
    if (x.defaultAmount != null && x.defaultAmount !== ('' as unknown)) {
      const n = Math.round(Number(x.defaultAmount))
      if (!Number.isFinite(n) || n < 0)
        return {
          error: st(lang, {
            zh: '预设金额无效',
            en: 'Invalid preset amount',
          }),
        }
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
        const lang = reqLang(request)
        const user = await resolveUser(request)
        if (!user.isAdmin)
          return forbidden(
            st(lang, {
              zh: '仅管理员可查看模板',
              en: 'Only admins can view templates',
            }),
          )
        return ok(listTemplates())
      },

      POST: async ({ request }: { request: Request }) => {
        const lang = reqLang(request)
        const user = await resolveUser(request)
        if (!user.isAdmin)
          return forbidden(
            st(lang, {
              zh: '仅管理员可新增模板',
              en: 'Only admins can add templates',
            }),
          )
        const parsed = parseTemplateInput(
          await readJson<Partial<SalaryTemplateInput>>(request),
          lang,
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
