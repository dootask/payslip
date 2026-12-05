import type { UserLite } from '#/lib/types'
import { SETTING_KEYS, getBotConfig, getSetting, setSetting } from '#/lib/settings'
import { st, type UiLang } from '#/lib/i18n-server'

// 服务端用 DooTask Node SDK 与主程序交互：解析员工昵称、维护插件机器人、以机器人身份私聊推送通知。
// 生产环境主程序地址为服务名 http://nginx；本地/独立模式无法连通时一律优雅降级，绝不抛错阻塞主流程。

const SERVER = process.env.DOOTASK_SERVER || 'http://nginx'
const cache = new Map<number, UserLite>()

// DooTaskClient 暴露通用 get/post（自动带 Token 头、解包 data）与部分类型化方法。
// 这里只声明用到的，避免与 SDK 类型耦合。
type DTClient = {
  get: <T = unknown>(api: string, params?: unknown) => Promise<T>
  post: <T = unknown>(api: string, body?: unknown) => Promise<T>
  getUserBasic: (userid: number) => Promise<{
    userid: number
    nickname?: string
    email?: string
  }>
  // 凭构造时的 token 调主程序 /api/users/info 取「当前登录用户」（鉴权加固用）。
  getUserInfo: (noCache?: boolean) => Promise<{
    userid: number
    identity?: Array<string>
    nickname?: string
    email?: string
  }>
}

async function makeClient(token: string): Promise<DTClient | null> {
  try {
    const mod = await import('@dootask/tools')
    const Ctor = (
      mod as unknown as { DooTaskClient: new (o: unknown) => DTClient }
    ).DooTaskClient
    return new Ctor({ token, server: SERVER, timeoutMs: 8000 })
  } catch {
    return null
  }
}

/** 用已配置的机器人 token 构造客户端；未配置返回 null。 */
async function botClient(): Promise<DTClient | null> {
  const { token } = getBotConfig()
  if (!token) return null
  return makeClient(token)
}

// ---- 鉴权：应用令牌 → 真实当前用户 ----
// 凭请求带的应用令牌调主程序 /api/users/info 反查真实 userid。
// 带短 TTL 缓存避免每请求都打主程序；任何失败安全降级为 null（= 未认证），绝不抛错。
export interface VerifiedUser {
  userid: number
  identity: Array<string>
}

const TOKEN_TTL_MS = 60_000
const tokenCache = new Map<string, { value: VerifiedUser; expiresAt: number }>()

export async function verifyUserToken(
  token: string | null,
): Promise<VerifiedUser | null> {
  if (!token) return null
  const now = Date.now()
  const hit = tokenCache.get(token)
  if (hit && hit.expiresAt > now) return hit.value
  try {
    const client = await makeClient(token)
    if (!client) return null
    const info = await client.getUserInfo()
    const userid = Number(info?.userid)
    if (!Number.isFinite(userid) || userid <= 0) return null
    const value: VerifiedUser = {
      userid,
      identity: Array.isArray(info?.identity) ? info.identity : [],
    }
    // 应用令牌会定期换新，顺手清掉过期条目，避免缓存一直增长。
    for (const [key, entry] of tokenCache) {
      if (entry.expiresAt <= now) tokenCache.delete(key)
    }
    tokenCache.set(token, { value, expiresAt: now + TOKEN_TTL_MS })
    return value
  } catch (e) {
    console.error('[payslip] verifyUserToken failed:', (e as Error).message)
    return null
  }
}

// 管理员名单留空时，按 identity=admin 反查 DooTask 系统管理员 ID（60s 缓存，用于异议通知与角标）。
let sysAdminsCache: { ids: Array<number>; expiresAt: number } | null = null

export async function resolveSystemAdminIds(
  token?: string | null,
): Promise<Array<number>> {
  const now = Date.now()
  if (sysAdminsCache && sysAdminsCache.expiresAt > now) {
    return sysAdminsCache.ids
  }
  const client = token ? await makeClient(token) : await botClient()
  if (!client) return []
  try {
    const res = await client.get<{ data?: Array<{ userid?: number }> }>(
      '/api/users/lists',
      { keys: { identity: 'admin' }, pagesize: 100 },
    )
    const rows = Array.isArray(res?.data) ? res.data : []
    const set = new Set<number>()
    for (const r of rows) {
      const uid = Number(r.userid)
      if (Number.isFinite(uid) && uid > 0) set.add(uid)
    }
    const ids = [...set]
    sysAdminsCache = { ids, expiresAt: now + TOKEN_TTL_MS }
    return ids
  } catch (e) {
    console.error('[payslip] resolveSystemAdminIds failed:', (e as Error).message)
    return []
  }
}

/**
 * 批量解析用户昵称。token 优先用请求带的应用令牌；
 * 缺失时退回机器人 token（无操作人场景，如定时通知）。
 * 任意失败项回退为占位昵称，绝不抛错阻塞主流程。
 */
export async function resolveUsers(
  ids: Array<number>,
  token: string | null,
): Promise<Record<number, UserLite>> {
  const result: Record<number, UserLite> = {}
  const missing: Array<number> = []
  for (const id of new Set(ids)) {
    if (cache.has(id)) result[id] = cache.get(id)!
    else missing.push(id)
  }

  let token2 = token
  if (missing.length && !token2) token2 = getBotConfig().token

  if (missing.length && token2) {
    const client = await makeClient(token2)
    if (client) {
      await Promise.all(
        missing.map(async (id) => {
          try {
            const u = await client.getUserBasic(id)
            const lite: UserLite = {
              userid: id,
              nickname: u.nickname || `用户#${id}`,
              email: u.email,
            }
            cache.set(id, lite)
            result[id] = lite
          } catch {
            result[id] = { userid: id, nickname: `用户#${id}` }
          }
        }),
      )
    }
  }

  for (const id of missing) {
    if (!(id in result)) result[id] = { userid: id, nickname: `用户#${id}` }
  }
  return result
}

/** 员工标识解析结果：成功带 userid+nickname，失败带原因（用于预览标红）。 */
export type ResolveKeyResult =
  | { ok: true; userid: number; nickname: string }
  | { ok: false; reason: string }

// 同一次请求内对相同 key 的解析做缓存，避免重复打主程序。
type KeyCache = Map<string, ResolveKeyResult>
export function newKeyCache(): KeyCache {
  return new Map()
}

interface SearchUser {
  userid: number
  nickname?: string
  email?: string
}

/**
 * 用「邮箱或姓名」经主程序解析为唯一 userid（批量导入时匹配员工）。
 * - 走 `GET /api/users/search`（keys.key：含 @ → 按邮箱模糊，否则按昵称/拼音模糊）。
 * - 邮箱：取忽略大小写的精确相等项。
 * - 姓名：取昵称精确相等项；命中 0 个 → 未匹配；命中 ≥2 个 → 提示改用用户ID/邮箱（避免误发）。
 * - token 缺失或连不上主程序（独立模式）→ ok:false，调用方据此标错该行，绝不抛错。
 */
export async function resolveUserIdByKey(
  rawKey: string,
  token: string | null,
  keyCache?: KeyCache,
  lang: UiLang = 'zh',
): Promise<ResolveKeyResult> {
  const key = rawKey.trim()
  if (!key)
    return {
      ok: false,
      reason: st(lang, { zh: '员工标识为空', en: 'Employee identifier is empty' }),
    }
  const memoKey = key.toLowerCase()
  if (keyCache?.has(memoKey)) return keyCache.get(memoKey)!

  const run = async (): Promise<ResolveKeyResult> => {
    if (!token)
      return {
        ok: false,
        reason: st(lang, {
          zh: '无法解析（缺少操作人凭据）',
          en: 'Cannot resolve (missing operator credentials)',
        }),
      }
    const client = await makeClient(token)
    if (!client)
      return {
        ok: false,
        reason: st(lang, {
          zh: '无法连接主程序解析员工',
          en: 'Cannot connect to the main app to resolve the employee',
        }),
      }
    let list: Array<SearchUser>
    try {
      const res = await client.get<Array<SearchUser> | { data?: unknown }>(
        '/api/users/search',
        { keys: { key, bot: 0 }, take: 50 },
      )
      // SDK 一般已解包 data；兜底再取一层。
      list = Array.isArray(res)
        ? res
        : Array.isArray((res).data)
          ? ((res as { data: Array<SearchUser> }).data)
          : []
    } catch (e) {
      console.error('[payslip] user search failed:', (e as Error).message)
      return {
        ok: false,
        reason: st(lang, {
          zh: '解析员工失败，请稍后重试',
          en: 'Failed to resolve the employee, please try again later',
        }),
      }
    }

    const isEmail = key.includes('@')
    const lower = key.toLowerCase()
    const exact = isEmail
      ? list.filter((u) => (u.email ?? '').toLowerCase() === lower)
      : list.filter((u) => (u.nickname ?? '').trim() === key)

    if (exact.length === 1) {
      const u = exact[0]
      return {
        ok: true,
        userid: u.userid,
        nickname: u.nickname || `用户#${u.userid}`,
      }
    }
    if (exact.length > 1) {
      return {
        ok: false,
        reason: isEmail
          ? st(lang, {
              zh: `邮箱「${key}」匹配到多个用户`,
              en: `Email "${key}" matched multiple users`,
            })
          : st(lang, {
              zh: `姓名「${key}」匹配到多个用户，请改用用户ID或邮箱`,
              en: `Name "${key}" matched multiple users, please use the user ID or email instead`,
            }),
      }
    }
    return {
      ok: false,
      reason: isEmail
        ? st(lang, {
            zh: `邮箱「${key}」未匹配到用户`,
            en: `Email "${key}" matched no user`,
          })
        : st(lang, {
            zh: `姓名「${key}」未精确匹配到用户，请改用用户ID或邮箱`,
            en: `Name "${key}" did not exactly match a user, please use the user ID or email instead`,
          }),
    }
  }

  const result = await run()
  keyCache?.set(memoKey, result)
  return result
}

const DEFAULT_BOT_NAME = '工资条机器人'

/** 机器人名称：优先用设置里的自定义名，否则默认名。 */
function botName(): string {
  return getSetting(SETTING_KEYS.botName) || DEFAULT_BOT_NAME
}

/** 异步等待（机器人回复 /token 是异步的，需轮询）。 */
function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

/**
 * 用操作人 token 向机器人私聊发 `/token` 指令并轮询取回机器人 token。
 * 机器人回复模板消息：{ type:'template', msg:{ type:'/token', data:{ token } } }。
 * 机器人 token 永久有效，取到后由调用方持久化、之后复用。
 */
async function fetchBotToken(
  client: DTClient,
  botUserId: number,
): Promise<string | null> {
  try {
    const dlg = await client.post<{ id?: number }>('/api/dialog/open/user', {
      userid: botUserId,
    })
    const dialogId = Number(dlg.id) || null
    if (!dialogId) return null
    await client.post('/api/dialog/msg/sendtext', {
      dialog_id: dialogId,
      text: '/token',
    })
    for (let i = 0; i < 6; i++) {
      await delay(1500)
      const res = await client.get<{
        list?: Array<{
          type?: string
          msg?: { type?: string; data?: { token?: string } }
        }>
      }>('/api/dialog/msg/list', { dialog_id: dialogId, take: 10 })
      const list = Array.isArray(res.list) ? res.list : []
      for (const m of list) {
        if (
          m.type === 'template' &&
          m.msg?.type === '/token' &&
          m.msg.data?.token
        ) {
          return String(m.msg.data.token)
        }
      }
    }
    return null
  } catch (e) {
    console.error('[payslip] fetchBotToken failed:', (e as Error).message)
    return null
  }
}

/**
 * 确保存在一个可用的「工资条机器人」并返回其 userid + token。
 * 首次调用（用操作人 token）：复用同名机器人或新建 → 取 token → 持久化到 sys_settings；
 * 之后命中持久化配置直接返回。失败返回 null（调用方据此降级，不阻断主流程）。
 */
export async function ensureBot(
  operatorToken: string | null,
): Promise<{ userid: number; token: string } | null> {
  const cfg = getBotConfig()
  if (cfg.token && cfg.userid) return { userid: cfg.userid, token: cfg.token }
  if (!operatorToken) return null
  try {
    const client = await makeClient(operatorToken)
    if (!client) return null
    const name = botName()
    // 复用优先：同名机器人已存在则取其 id（DooTask 不按 name 去重，避免重复创建）。
    let botId: number | null = null
    try {
      const list = await client.get<{
        list?: Array<{ id?: number; name?: string }>
      }>('/api/users/bot/list')
      const found = (list.list ?? []).find((b) => b.name === name)
      if (found) botId = Number(found.id) || null
    } catch {
      /* 列表取不到则走新建 */
    }
    if (!botId) {
      const bot = await client.post<{ id?: number }>('/api/users/bot/edit', {
        name,
      })
      botId = Number(bot.id) || null
    }
    if (!botId) return null
    const token = await fetchBotToken(client, botId)
    if (!token) return null
    setSetting(SETTING_KEYS.botUserId, String(botId))
    setSetting(SETTING_KEYS.botToken, token)
    setSetting(SETTING_KEYS.botName, name)
    return { userid: botId, token }
  } catch (e) {
    console.error('[payslip] ensureBot failed:', (e as Error).message)
    return null
  }
}

/**
 * 以机器人身份给某 userid 私聊发一条文本（markdown）。
 * 机器人不存在时用 operatorToken 现场创建（首次发通知的管理员即操作人）。
 * 任何失败只记日志返回 false，绝不抛错。
 */
export async function notifyUser(
  userid: number,
  text: string,
  operatorToken: string | null = null,
): Promise<boolean> {
  if (!userid || !text) return false
  try {
    const bot = await ensureBot(operatorToken)
    if (!bot) return false
    const client = await botClient()
    if (!client) return false
    // 以机器人身份打开与目标用户的私聊（机器人即发起方），取得 dialog_id。
    const dlg = await client.post<{ id?: number }>('/api/dialog/open/user', {
      userid,
    })
    const dialogId = Number(dlg.id) || null
    if (!dialogId) return false
    await client.post('/api/dialog/msg/sendtext', {
      dialog_id: dialogId,
      text,
      text_type: 'md',
    })
    return true
  } catch (e) {
    console.error('[payslip] notifyUser failed:', (e as Error).message)
    return false
  }
}
