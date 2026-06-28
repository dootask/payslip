import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import type * as DooTaskTools from '@dootask/tools'
import { api, setAuth } from '#/lib/api'

export interface DooTaskUser {
  userid: number
  nickname?: string
  email?: string
  [key: string]: unknown
}

export type DooTaskStatus = 'loading' | 'ready' | 'standalone' | 'error'

// 握手时缓存是否运行在 DooTask 微前端里，供需要同步判断的地方（如返回/ESC 拦截）读取。
let microAppCached = false
/** 是否运行在 DooTask 微前端（同步，依赖握手已完成；未握手时按 false=独立模式）。 */
export function isMicroAppSync(): boolean {
  return microAppCached
}

export interface DooTaskState {
  status: DooTaskStatus
  user: DooTaskUser | null
  token: string | null
}

/**
 * 与主程序握手：appReady() 后取当前用户信息。
 * - 在 DooTask 微前端里：status=ready，user 为当前登录用户。
 * - 直接浏览器打开（脱离宿主）：捕获 UnsupportedError，status=standalone。
 * @dootask/tools 是浏览器侧库，动态 import 以避免 SSR 阶段触碰 window。
 */
export function useDooTask(): DooTaskState {
  const [state, setState] = useState<DooTaskState>({
    status: 'loading',
    user: null,
    token: null,
  })

  useEffect(() => {
    let cancelled = false

    async function boot() {
      try {
        const tools = await import('@dootask/tools')
        const micro = await tools.isMicroApp()
        microAppCached = micro
        if (!micro) {
          // 独立模式：不带身份头，服务端回退到种子用户便于离线查看。
          setAuth({ userId: null, token: null })
          if (!cancelled) setState((s) => ({ ...s, status: 'standalone' }))
          return
        }
        await tools.appReady()
        const [user, token] = await Promise.all([
          tools.getUserInfo(),
          tools.getUserToken().catch(() => null),
        ])
        // 同步主程序界面语言到 <html data-lang>，供日期/月份选择器本地化。
        try {
          const { setLang } = await import('#/lib/i18n')
          setLang(String(await tools.getLanguageName()))
        } catch {
          /* 语言获取失败保持默认（中文） */
        }
        // 同步主程序主题到 <html>
        try {
          const theme = await tools.getThemeName()
          const dark = String(theme).includes('dark')
          const root = document.documentElement
          root.classList.toggle('dark', dark)
          root.classList.toggle('light', !dark)
          root.style.colorScheme = dark ? 'dark' : 'light'
        } catch {
          /* 主题获取失败不影响主流程 */
        }
        // 同步移动端安全区域：主程序通过 getSafeArea() 注入 {top,bottom}（px，桌面宿主为 0）。
        try {
          const sa = await tools.getSafeArea()
          const top = Math.max(0, Number(sa.top) || 0)
          const bottom = Math.max(0, Number(sa.bottom) || 0)
          const root = document.documentElement
          root.style.setProperty('--safe-top', `${top}px`)
          root.style.setProperty('--safe-bottom', `${bottom}px`)
          root.style.setProperty('--capsule-reserve', top > 0 ? '48px' : '0px')
        } catch {
          /* 非移动端会抛 UnsupportedError，保持 CSS env() 兜底值即可 */
        }
        const typedUser = user as unknown as DooTaskUser
        // 写入全局鉴权状态，供 lib/api 的 api() 自动带上身份头。
        setAuth({ userId: typedUser.userid, token: token ?? null })
        if (!cancelled) {
          setState({ status: 'ready', user: typedUser, token: token ?? null })
        }
      } catch (e) {
        const tools = await import('@dootask/tools').catch(() => null)
        if (tools && e instanceof tools.UnsupportedError) {
          if (!cancelled) setState((s) => ({ ...s, status: 'standalone' }))
        } else if (!cancelled) {
          setState((s) => ({ ...s, status: 'error' }))
        }
      }
    }

    boot()
    return () => {
      cancelled = true
    }
  }, [])

  return state
}

export type PickUsersResult =
  | { status: 'picked'; ids: Array<number> }
  | { status: 'cancelled' }
  | { status: 'standalone' }

/**
 * 打开 DooTask 用户选择器（单选），返回判别式结果：
 * - picked：选了用户，ids 为所选。
 * - cancelled：关闭/取消选择器，调用方应「不做修改」。
 * - standalone：不在 DooTask 微前端环境，调用方应降级为手动输入用户 ID。
 */
export async function pickUser(
  value: Array<number> = [],
): Promise<PickUsersResult> {
  let tools: typeof DooTaskTools
  try {
    tools = await import('@dootask/tools')
  } catch {
    return { status: 'standalone' }
  }
  let micro = false
  try {
    micro = await tools.isMicroApp()
  } catch {
    micro = false
  }
  if (!micro) return { status: 'standalone' }
  try {
    const ids = await tools.selectUsers({ value, multipleMax: 1 })
    if (!Array.isArray(ids) || ids.length === 0) return { status: 'cancelled' }
    return { status: 'picked', ids }
  } catch {
    return { status: 'cancelled' }
  }
}

/**
 * 打开 DooTask 用户选择器（多选），返回判别式结果（语义同 {@link pickUser}）。
 * 用于批量发放一次性挑选多名员工。
 */
export async function pickUsers(
  value: Array<number> = [],
): Promise<PickUsersResult> {
  let tools: typeof DooTaskTools
  try {
    tools = await import('@dootask/tools')
  } catch {
    return { status: 'standalone' }
  }
  let micro = false
  try {
    micro = await tools.isMicroApp()
  } catch {
    micro = false
  }
  if (!micro) return { status: 'standalone' }
  try {
    const ids = await tools.selectUsers({ value })
    if (!Array.isArray(ids) || ids.length === 0) return { status: 'cancelled' }
    return { status: 'picked', ids }
  } catch {
    return { status: 'cancelled' }
  }
}

/**
 * 按 userid 批量向后端解析真实昵称（后端经 DooTask getUserBasic）。
 * 返回 id → 昵称映射；查不到的 id 回退占位「用户#id」。整体失败也回退占位，绝不抛错。
 * selectUsers 只返回 userid，发放/批量界面选完员工后调用本函数取真实昵称用于展示。
 */
export async function resolveUserNames(
  ids: Array<number>,
): Promise<Record<number, string>> {
  const out: Record<number, string> = {}
  for (const id of ids) out[id] = `用户#${id}`
  if (ids.length === 0) return out
  try {
    const res = await api<Record<number, { userid: number; nickname: string }>>(
      '/users/resolve',
      { method: 'POST', json: { ids } },
    )
    for (const id of ids) {
      const n = res?.[id]?.nickname
      if (n) out[id] = n
    }
  } catch {
    /* 解析失败保持占位昵称 */
  }
  return out
}

// ---- 统一交互封装（前端侧，SSR 安全）----
// 在 DooTask 微前端里走 @dootask/tools 的原生消息/弹层；脱离宿主（独立模式）回退到 sonner / window。
// 这些函数都在浏览器事件回调里调用，动态 import('@dootask/tools') 避免 SSR 阶段触碰 window。

/** 取得 @dootask/tools 模块（仅当处于微前端时返回，否则 null）。 */
async function microTools(): Promise<typeof DooTaskTools | null> {
  try {
    const tools = await import('@dootask/tools')
    if (await tools.isMicroApp()) return tools
  } catch {
    /* 取不到模块或非微前端 */
  }
  return null
}

// ---- 返回键拦截：弹窗打开时拦截 DooTask 返回（移动端返回 / 滑动手势 / ESC / 返回按钮），
//      用于关闭栈顶弹窗而非关闭整个应用。脱离宿主（独立模式）下拦截器为空操作，回退浏览器默认。----
const backStack: Array<() => void> = []
let backDispose: (() => void) | null = null
let backWiring = false

async function ensureBackInterceptor(): Promise<void> {
  if (backDispose || backWiring) return
  if (typeof window === 'undefined') return
  backWiring = true
  try {
    const tools = await import('@dootask/tools')
    // interceptBack 回调必须同步返回 boolean：true=拦截（阻止应用关闭），false=放行。
    backDispose = await tools.interceptBack(() => {
      const top = backStack[backStack.length - 1]
      if (top) {
        top() // 关闭栈顶弹窗
        return true
      }
      return false // 无弹窗在栈：放行，按 DooTask 默认（返回上一页/关闭应用）
    })
    // 注册期间若弹窗已全部关闭，立即注销避免悬挂。
    if (backStack.length === 0 && backDispose) {
      backDispose()
      backDispose = null
    }
  } catch {
    /* 非 DooTask 环境或取不到模块：忽略，返回键走默认 */
  } finally {
    backWiring = false
  }
}

/**
 * 弹窗打开时登记一个「关闭器」，返回注销函数（弹窗关闭/卸载时调用）。
 * 多弹窗叠加按后进先出关闭；只要栈非空，DooTask 返回键就被拦截用于关栈顶弹窗。
 * 仅在浏览器侧调用（SSR 安全：window 缺失时静默忽略）。
 */
export function pushBackGuard(close: () => void): () => void {
  backStack.push(close)
  void ensureBackInterceptor()
  return () => {
    const i = backStack.indexOf(close)
    if (i >= 0) backStack.splice(i, 1)
    if (backStack.length === 0 && backDispose) {
      backDispose()
      backDispose = null
    }
  }
}

/** 成功提示（轻量 toast）。 */
export async function toastSuccess(text: string): Promise<void> {
  const tools = await microTools()
  if (tools) await tools.messageSuccess(text)
  else toast.success(text)
}

/** 错误提示（轻量 toast）。 */
export async function toastError(text: string): Promise<void> {
  const tools = await microTools()
  if (tools) await tools.messageError(text)
  else toast.error(text)
}

/** 普通信息提示（轻量 toast）。 */
export async function toastInfo(text: string): Promise<void> {
  const tools = await microTools()
  if (tools) await tools.messageInfo(text)
  else toast(text)
}

/** 错误弹层（需用户确认的强提示）。独立模式回退为 toast。 */
export async function alertError(opts: {
  title: string
  content?: string
}): Promise<void> {
  const tools = await microTools()
  if (tools) {
    await tools.modalError({ title: opts.title, content: opts.content })
    return
  }
  toast.error(opts.content ? `${opts.title}：${opts.content}` : opts.title)
}

/** 二次确认对话框，返回是否确认。独立模式回退到 window.confirm。 */
export async function confirm(opts: {
  title: string
  content?: string
}): Promise<boolean> {
  const tools = await microTools()
  if (tools) return await tools.modalConfirm(opts)
  try {
    return window.confirm(
      opts.content ? `${opts.title}\n${opts.content}` : opts.title,
    )
  } catch {
    return false
  }
}

/** @deprecated 用 {@link confirm} 代替；保留向后兼容。 */
export const confirmDialog = confirm
