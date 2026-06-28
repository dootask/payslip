import { createFileRoute } from '@tanstack/react-router'
import {
  badRequest,
  forbidden,
  notFound,
  ok,
  readJson,
  resolveUser,
} from '#/lib/auth'
import { audit } from '#/lib/audit'
import { getPayslip, updatePayslipRemark } from '#/lib/db'
import { resolveUsers } from '#/lib/dootask-server'
import { reqLang, st } from '#/lib/i18n-server'
import { notifyPayslipRemark } from '#/lib/notify'

function payslipIdFromUrl(url: string): number {
  const segs = new URL(url).pathname.split('/').filter(Boolean)
  const i = segs.lastIndexOf('payslips')
  return parseInt(i >= 0 ? (segs[i + 1] ?? '') : '', 10)
}

// /apps/payslip/api/payslips/:id/note
// POST → 管理员追加/更新备注，并可选「通知员工」（走同一私信通道）。
// body: { remark: string, append?: boolean, notify?: boolean }
//   append=true（默认）→ 在原备注后换行追加；false → 整体替换。
export const Route = createFileRoute('/api/payslips/$id/note')({
  server: {
    handlers: {
      POST: async ({ request }: { request: Request }) => {
        const lang = reqLang(request)
        const user = await resolveUser(request)
        if (!user.isAdmin)
          return forbidden(
            st(lang, { zh: '仅管理员可修改备注', en: 'Only administrators can edit remarks' }),
          )
        const id = payslipIdFromUrl(request.url)
        if (!Number.isFinite(id) || id <= 0)
          return badRequest(st(lang, { zh: '无效的 id', en: 'Invalid id' }))

        const body = await readJson<{
          remark?: string
          append?: boolean
          notify?: boolean
        }>(request)
        const note = String(body?.remark ?? '').trim()
        if (!note)
          return badRequest(
            st(lang, { zh: '备注内容不能为空', en: 'Remark content cannot be empty' }),
          )

        const p = getPayslip(id)
        if (!p) return notFound(st(lang, { zh: '工资条不存在', en: 'Payslip not found' }))

        // 默认追加到原备注末尾（保留历史）；append=false 时整体替换。
        const append = body?.append !== false
        const nextRemark =
          append && p.remark ? `${p.remark}\n${note}` : note
        const updated = updatePayslipRemark(id, nextRemark)
        if (!updated)
          return notFound(st(lang, { zh: '工资条不存在', en: 'Payslip not found' }))

        audit({
          actorUserId: user.userId,
          action: 'payslip.note',
          targetType: 'payslip',
          targetId: updated.id,
          detail: {
            userId: updated.userId,
            period: updated.period,
            append,
            note,
            notify: !!body?.notify,
          },
        })

        let notified: boolean | null = null
        if (body?.notify) {
          const token = request.headers.get('x-user-token')
          const names = await resolveUsers([updated.userId], token)
          const nickname =
            names[updated.userId]?.nickname || `用户#${updated.userId}`
          // 通知里只展示本次追加的备注内容（note），而非整段历史。
          notified = await notifyPayslipRemark(updated, nickname, note, token, lang)
        }

        return ok({ payslip: updated, notified })
      },
    },
  },
})
