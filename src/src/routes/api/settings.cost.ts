import { createFileRoute } from '@tanstack/react-router'
import { badRequest, forbidden, ok, readJson, resolveUser } from '#/lib/auth'
import { audit } from '#/lib/audit'
import { getCostConfig, setCostConfig } from '#/lib/cost'
import { reqLang, st } from '#/lib/i18n-server'

// /apps/payslip/api/settings/cost
// GET → 成本预警阈值 + 企业抬头。companyName 任意登录用户可读（薪资证明需要）；
//        阈值仅管理员可读（其余用户拿到 null）。
// PUT → 管理员设置阈值 / 抬头。金额入参单位「分」（前端把元 ×100）。空串/缺省语义见下。
export const Route = createFileRoute('/api/settings/cost')({
  server: {
    handlers: {
      GET: async ({ request }: { request: Request }) => {
        const user = await resolveUser(request)
        const cfg = getCostConfig()
        if (!user.isAdmin) {
          return ok({
            monthlyTotalCents: null,
            perPersonNetCents: null,
            companyName: cfg.companyName,
          })
        }
        return ok(cfg)
      },

      PUT: async ({ request }: { request: Request }) => {
        const lang = reqLang(request)
        const user = await resolveUser(request)
        if (!user.isAdmin)
          return forbidden(
            st(lang, {
              zh: '仅管理员可设置成本预警',
              en: 'Only admins can configure cost alerts',
            }),
          )
        const body = await readJson<{
          monthlyTotalCents?: number | null
          perPersonNetCents?: number | null
          companyName?: string | null
        }>(request)
        if (!body)
          return badRequest(
            st(lang, { zh: '请求体无效', en: 'Invalid request body' }),
          )
        const patch: {
          monthlyTotalCents?: number | null
          perPersonNetCents?: number | null
          companyName?: string | null
        } = {}
        const norm = (v: unknown): number | null => {
          if (v == null || v === '') return null
          const n = Math.round(Number(v))
          if (!Number.isFinite(n) || n < 0) throw new Error('金额无效')
          return n
        }
        try {
          if ('monthlyTotalCents' in body)
            patch.monthlyTotalCents = norm(body.monthlyTotalCents)
          if ('perPersonNetCents' in body)
            patch.perPersonNetCents = norm(body.perPersonNetCents)
        } catch {
          return badRequest(
            st(lang, { zh: '阈值金额无效', en: 'Invalid threshold amount' }),
          )
        }
        if ('companyName' in body) {
          if (body.companyName != null && typeof body.companyName !== 'string')
            return badRequest(
              st(lang, { zh: '企业抬头无效', en: 'Invalid company name' }),
            )
          if ((body.companyName?.length ?? 0) > 100)
            return badRequest(
              st(lang, {
                zh: '企业抬头过长（上限 100 字）',
                en: 'Company name is too long (max 100 characters)',
              }),
            )
          patch.companyName = body.companyName ?? null
        }
        const saved = setCostConfig(patch)
        audit({
          actorUserId: user.userId,
          action: 'settings.cost',
          targetType: 'settings',
          targetId: 'cost',
          detail: patch,
        })
        return ok(saved)
      },
    },
  },
})
