import { createFileRoute } from '@tanstack/react-router'
import { badRequest, forbidden, ok, readJson, resolveUser } from '#/lib/auth'
import { acknowledgePayslip, getPayslip } from '#/lib/db'
import { reqLang, st } from '#/lib/i18n-server'

// 取 /api/payslips/:id/ack 路径里的工资条 id（id 在 payslips 段之后）。
function payslipIdFromUrl(url: string): number {
  const segs = new URL(url).pathname.split('/').filter(Boolean)
  const i = segs.lastIndexOf('payslips')
  return parseInt(i >= 0 ? (segs[i + 1] ?? '') : '', 10)
}

// 签名图大小上限：手写 canvas 的 PNG data URL 通常几十 KB，留足余量并防滥用。
const MAX_SIGNATURE_BYTES = 600_000

// /apps/payslip/api/payslips/:id/ack
// POST → 员工签收确认：记录签收时间 + 可选反馈 + 可选手写签名（仅本人、已发放、未签收过时写入一次）。
// body: { feedback?: string, signature?: string(PNG data URL) }
export const Route = createFileRoute('/api/payslips/$id/ack')({
  server: {
    handlers: {
      POST: async ({ request }: { request: Request }) => {
        const lang = reqLang(request)
        const user = await resolveUser(request)
        const id = payslipIdFromUrl(request.url)
        if (!Number.isFinite(id) || id <= 0)
          return badRequest(st(lang, { zh: '无效的 id', en: 'Invalid id' }))

        const body = await readJson<{
          feedback?: string
          signature?: string
        }>(request)
        const feedback =
          typeof body?.feedback === 'string' ? body.feedback : null
        const signature =
          typeof body?.signature === 'string' ? body.signature.trim() : ''
        if (signature) {
          if (!signature.startsWith('data:image/png;base64,'))
            return badRequest(
              st(lang, { zh: '签名图格式不正确', en: 'Invalid signature image format' }),
            )
          if (signature.length > MAX_SIGNATURE_BYTES)
            return badRequest(
              st(lang, {
                zh: '签名图过大，请重写后再提交',
                en: 'Signature image is too large, please redraw and resubmit',
              }),
            )
        }

        // 归属/状态校验：必须是本人、已发放、且尚未签收。
        const p = getPayslip(id)
        if (!p || p.userId !== user.userId)
          return forbidden(
            st(lang, { zh: '只能签收自己的工资条', en: 'You can only acknowledge your own payslip' }),
          )
        if (p.status !== 'issued')
          return badRequest(
            st(lang, {
              zh: '该工资条尚未发放，无法签收',
              en: 'This payslip has not been issued and cannot be acknowledged',
            }),
          )
        if (p.acknowledgedAt)
          return badRequest(
            st(lang, {
              zh: '该工资条已签收，无需重复签收',
              en: 'This payslip has already been acknowledged',
            }),
          )

        const updated = acknowledgePayslip(
          id,
          user.userId,
          feedback,
          signature || null,
        )
        if (!updated)
          return badRequest(
            st(lang, { zh: '签收失败，请刷新后重试', en: 'Acknowledgement failed, please refresh and retry' }),
          )
        return ok(updated)
      },
    },
  },
})
