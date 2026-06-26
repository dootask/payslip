import type { AuthUser } from '#/lib/types'

function adminIds(): Array<number> {
  return (process.env.PAYSLIP_ADMIN_USER_IDS || '')
    .split(',')
    .map((s) => parseInt(s.trim(), 10))
    .filter((n) => Number.isFinite(n))
}

/**
 * 解析当前请求用户。
 * - 前端 api() 会带上 `x-user-id`（来自 @dootask/tools 的 getUserInfo），服务端据此判定身份与归属。
 * - 管理员 = 用户 ID 在 PAYSLIP_ADMIN_USER_IDS 中；未配置管理员时所有「已认证」用户按管理员处理（试用场景）。
 * - 缺少 `x-user-id`（脱离 DooTask 直接打开 URL / 直连 API）：
 *   · 生产环境（NODE_ENV=production）一律视为「未认证访客」——userId=0（不归属任何工资条）、isAdmin=false，
 *     即看不到任何数据、所有管理操作 403。避免任何人凭 URL 即获管理员视角。
 *   · 仅本地开发（非 production，如 `pnpm dev`）回退到管理员配置里的第一个用户，便于离线查看种子数据。
 *
 * 注：插件运行在 DooTask iframe 内、已由主程序鉴权，这里采用「信任前端传入 user-id」的轻量模型
 * （与官方 crm/asset-hub 一致）。如需更强校验，可在此用 dootask-server 的 DooTaskClient 以
 * x-user-token 反查主程序确认身份。
 */
export function resolveUser(request: Request): AuthUser {
  const raw = request.headers.get('x-user-id')
  const parsed = raw ? parseInt(raw, 10) : NaN
  const admins = adminIds()

  if (!Number.isFinite(parsed)) {
    // 仅本地开发回退到种子管理员；生产环境无身份头 = 未认证访客。
    if (process.env.NODE_ENV !== 'production') {
      const fallback = admins[0] ?? 1
      return {
        userId: fallback,
        isAdmin: admins.length === 0 || admins.includes(fallback),
      }
    }
    return { userId: 0, isAdmin: false }
  }

  const userId = parsed
  const isAdmin = admins.length === 0 || admins.includes(userId)
  return { userId, isAdmin }
}

// ---- 响应助手 ----
export const ok = (data: unknown, init?: ResponseInit) =>
  Response.json({ data }, init)
export const created = (data: unknown) =>
  Response.json({ data }, { status: 201 })
export const badRequest = (error: string) =>
  Response.json({ error }, { status: 400 })
export const forbidden = (error = '无权操作') =>
  Response.json({ error }, { status: 403 })
export const notFound = (error = '未找到') =>
  Response.json({ error }, { status: 404 })

/** 安全解析 JSON body，失败返回 null。 */
export async function readJson<T = Record<string, unknown>>(
  request: Request,
): Promise<T | null> {
  try {
    return (await request.json()) as T
  } catch {
    return null
  }
}
