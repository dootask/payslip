import { createFileRoute } from '@tanstack/react-router'
import { notFound } from '#/lib/auth'
import { serveDownloadLink } from '#/lib/download-link'
import { reqLang, st } from '#/lib/i18n-server'

// GET /apps/payslip/api/downloads/:id → 短时下载链接（见 lib/download-link）。
// 不校验身份：链接由已鉴权的备份下载接口签发，随机且 60 秒过期。
export const Route = createFileRoute('/api/downloads/$id')({
  server: {
    handlers: {
      GET: ({ request, params }: { request: Request; params: { id: string } }) =>
        serveDownloadLink(params.id) ??
        notFound(
          st(reqLang(request), {
            zh: '下载链接已失效，请重新下载',
            en: 'The download link has expired, please download again',
          }),
        ),
    },
  },
})
