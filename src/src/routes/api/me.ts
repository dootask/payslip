import { createFileRoute } from '@tanstack/react-router'
import { resolveUser } from '#/lib/auth'

// GET /apps/payslip/api/me → 当前用户身份与是否管理员
export const Route = createFileRoute('/api/me')({
  server: {
    handlers: {
      GET: async ({ request }: { request: Request }) => {
        const user = await resolveUser(request)
        return Response.json({ data: user })
      },
    },
  },
})
