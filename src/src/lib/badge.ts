import { getAdminUserIds } from '#/lib/auth'
import {
  countFailedNotify,
  countOpenDisputes,
  countUnviewedForUser,
} from '#/lib/db'

// DooTask 菜单角标：在侧边栏 /apps/payslip 入口上显示数字（按「应用+菜单+用户」维度，应用没打开也生效）。
// 角标值（每用户聚合为一个数）= 本人未查看的已发放工资条 +（该用户是管理员时再加 未处理异议数 + 通知失败数）。
// 采用计数语义（badge_clear_on_open 默认 false）：由本应用在相关事件后重算并下推，count=0 即清除。
//
// 以「应用身份」(APP_ID/APP_SECRET) 调主程序 api/apps/badge/set，独立于用户/机器人 token。
// 重要：appstore 实际注入的是 APP_SECRET + DOOTASK_APP_ID（APP_ID 为空），故 appid 显式取 DOOTASK_APP_ID 兜底。
// 单菜单应用不传 menuKey（默认定位第一个菜单）。所有调用 fire-and-forget，失败只记日志，绝不阻断主流程。

const SERVER = process.env.DOOTASK_SERVER || 'http://nginx'

type BadgeClient = {
  setAppBadge: (
    userid: number | Array<number>,
    options?: { count?: number; dot?: boolean; menuKey?: string },
  ) => Promise<void>
}

async function badgeClient(): Promise<BadgeClient | null> {
  const appid = process.env.APP_ID || process.env.DOOTASK_APP_ID || ''
  const secret = process.env.APP_SECRET || ''
  // 平台未注入密钥（旧版主程序 / 本地独立模式）→ 跳过，不报错。
  if (!appid || !secret) return null
  try {
    const mod = await import('@dootask/tools')
    const Ctor = (
      mod as unknown as { DooTaskClient: new (o: unknown) => BadgeClient }
    ).DooTaskClient
    return new Ctor({ appid, secret, server: SERVER, timeoutMs: 8000 })
  } catch {
    return null
  }
}

function isAdmin(userId: number, admins: Array<number>): boolean {
  return admins.length === 0 || admins.includes(userId)
}

/** 计算某用户的菜单角标数：本人未查看 +（管理员则加 未处理异议 + 通知失败）。 */
function computeBadge(userId: number, admin: boolean): number {
  let n = countUnviewedForUser(userId)
  if (admin) n += countOpenDisputes() + countFailedNotify()
  return n
}

/** 给单个用户重算并下推菜单角标（count=0 即清除）。失败不抛错。 */
export async function pushUserBadge(userId: number): Promise<void> {
  if (!userId) return
  try {
    const client = await badgeClient()
    if (!client) return
    const admins = getAdminUserIds()
    const count = computeBadge(userId, isAdmin(userId, admins))
    await client.setAppBadge(userId, { count })
  } catch (e) {
    console.error('[payslip] pushUserBadge failed:', (e as Error).message)
  }
}

/**
 * 管理员侧待办（异议/通知失败）变化时，给每个配置的管理员重算下推。
 * 名单为空（试用：所有人皆管理员）时无法枚举全部用户，跳过全局管理员推送。
 */
export async function pushAdminBadges(): Promise<void> {
  const admins = getAdminUserIds()
  if (admins.length === 0) return
  try {
    const client = await badgeClient()
    if (!client) return
    for (const adminId of admins) {
      await client.setAppBadge(adminId, { count: computeBadge(adminId, true) })
    }
  } catch (e) {
    console.error('[payslip] pushAdminBadges failed:', (e as Error).message)
  }
}
