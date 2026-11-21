import type { AuthUser } from '#/lib/types'
import { verifyUserToken } from '#/lib/dootask-server'

function adminIds(): Array<number> {
  return (process.env.PAYSLIP_ADMIN_USER_IDS || '')
    .split(',')
    .map((s) => parseInt(s.trim(), 10))
    .filter((n) => Number.isFinite(n))
}

/** 管理员 userid 名单（PAYSLIP_ADMIN_USER_IDS）。为空表示未配置名单（所有已认证用户按管理员处理）。 */
export function getAdminUserIds(): Array<number> {
  return adminIds()
}

/** 管理员判定：在 PAYSLIP_ADMIN_USER_IDS 名单内；名单为空时所有「已认证」用户按管理员处理（试用场景）。 */
function isAdminId(userId: number, admins: Array<number>): boolean {
  return admins.length === 0 || admins.includes(userId)
}

/**
 * 取请求里的应用令牌（`Authorization: Bearer <token>`）。
 * 来源：插件页面经 SDK getAppToken() 取得后带上；`doo app call` / AI 调用由应用商店为当前用户签发后转发。
 * 令牌统一交给 verifyUserToken 向主程序反查真实 userid。
 */
export function tokenFrom(request: Request): string | null {
  const m = /^Bearer\s+(\S+)$/i.exec(request.headers.get('authorization') ?? '')
  return m ? m[1] : null
}

/**
 * 解析当前请求用户（已鉴权）。
 *
 * 身份以「令牌反查」为准：服务端凭应用令牌调主程序 `/api/users/info` 反查真实 userid
 * （见 dootask-server.verifyUserToken，带短 TTL 缓存），据此判定归属与管理员身份。
 * 管理员 = 真实 userid 在 PAYSLIP_ADMIN_USER_IDS 名单内；名单为空时所有已认证用户按管理员处理。
 *
 * 无有效令牌（脱离 DooTask 直连 API / 令牌失效）：
 * - 生产环境（NODE_ENV=production）一律「未认证访客」——userId=0、isAdmin=false：看不到任何数据、所有管理操作 403。
 * - 仅本地开发（非 production，如 `pnpm dev` 独立模式）回退到管理员名单首个用户，便于离线查看种子数据。
 *
 * 校验失败一律安全降级为未认证（verifyUserToken 内部吞错），绝不抛未捕获异常。
 */
export async function resolveUser(request: Request): Promise<AuthUser> {
  const token = tokenFrom(request)
  const admins = adminIds()

  // 以 token 反查主程序确认真实身份（权威来源）。
  const verified = await verifyUserToken(token)
  if (verified) {
    return {
      userId: verified.userid,
      isAdmin: isAdminId(verified.userid, admins),
    }
  }

  // 无有效 token：本地开发回退种子管理员；生产环境一律未认证访客。
  if (process.env.NODE_ENV !== 'production') {
    const fallback = admins[0] ?? 1
    return { userId: fallback, isAdmin: isAdminId(fallback, admins) }
  }
  return { userId: 0, isAdmin: false }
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
/**
 * 409 冲突：用于「成本超阈值 / 已签收重发等」需管理员二次确认的拦截。
 * 除 error 外可附 extra（如 needConfirm:true、breaches 明细），前端据此弹确认框并带 confirm/force 重试。
 */
export const conflict = (error: string, extra?: Record<string, unknown>) =>
  Response.json({ error, ...extra }, { status: 409 })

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
