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
 * 提取用户登录令牌，兼容两条来源（Headers.get 大小写不敏感）：
 * - `x-user-token`：前端 api()（页面/iframe 内）透传，来自 @dootask/tools 的 getUserToken。
 * - `Token`：AppStore `doo app call` 应用指令注入的标准头（主程序当前用户登录令牌）。
 * 两者同语义——均为主程序登录令牌，统一交给 verifyUserToken 反查真实 userid，不信任前端自报 ID。
 */
export function tokenFrom(request: Request): string | null {
  return request.headers.get('x-user-token') || request.headers.get('token')
}

/**
 * 解析当前请求用户（已鉴权）。
 *
 * 身份以「token 反查」为准，**不信任**前端自报的 `x-user-id`（或 doo app call 注入的 `X-Doo-User-*`）：
 * - token 来源见 tokenFrom：前端透传的 `x-user-token`，或 `doo app call` 注入的标准 `Token` 头。
 *   服务端凭它调主程序 `/api/users/info` 反查真实 userid（见 dootask-server.verifyUserToken，带短 TTL 缓存）。
 *   反查成功即以该 userid 判定归属与管理员身份；`x-user-id` 仅作前端展示用，服务端不据其授权。
 * - 管理员 = 真实 userid 在 PAYSLIP_ADMIN_USER_IDS 名单内；名单为空时所有已认证用户按管理员处理。
 *
 * 无有效 token（脱离 DooTask 直连 API / 伪造 x-user-id / token 失效）：
 * - 生产环境（NODE_ENV=production）一律「未认证访客」——userId=0、isAdmin=false：看不到任何数据、
 *   所有管理操作 403。仅凭 `curl -H 'x-user-id:任意'` 无法再冒充任何人。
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
