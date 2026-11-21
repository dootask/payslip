import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import type * as DooTaskTools from '@dootask/tools'
import { api } from '#/lib/api'
import { setLang } from '#/lib/i18n'

// @dootask/tools（2.x）适配。SDK 是浏览器侧库，一律动态 import，避免 SSR 阶段触碰 window。
// 在 DooTask 里走它的原生提示 / 弹窗 / 选人；直接用浏览器打开（独立模式）时回退到 sonner / window。

export interface DooTaskUser {
  userid: number
  nickname?: string
  email?: string
}

export type DooTaskStatus = 'loading' | 'ready' | 'standalone' | 'error'

export interface DooTaskState {
  status: DooTaskStatus
  user: DooTaskUser | null
}

let hostedPromise: Promise<typeof DooTaskTools | null> | null = null

/** 在 DooTask 里时返回 SDK 模块，否则 null（只握手一次）。 */
function hostedTools(): Promise<typeof DooTaskTools | null> {
  hostedPromise ??= import('@dootask/tools')
    .then(async (tools) => ((await tools.isHosted()) ? tools : null))
    .catch(() => null)
  return hostedPromise
}

function applyTheme(theme: string): void {
  const dark = theme === 'dark'
  const root = document.documentElement
  root.classList.toggle('dark', dark)
  root.classList.toggle('light', !dark)
  root.style.colorScheme = dark ? 'dark' : 'light'
}

// 移动端安全区域（px，桌面为 0）
let safeTop = 0
// 胶囊下边离页面顶部的距离（含安全区），没有胶囊（非沉浸式、独立打开）为 0
let capsuleBottom = 0

// 顶部安全区之下被胶囊占去的高度，弹窗据此避开胶囊
function applyCapsuleReserve(): void {
  document.documentElement.style.setProperty(
    '--capsule-reserve',
    `${Math.max(0, capsuleBottom - safeTop)}px`,
  )
}

function applySafeArea(area: { top: number; bottom: number }): void {
  const top = Math.max(0, Number(area.top) || 0)
  const bottom = Math.max(0, Number(area.bottom) || 0)
  const root = document.documentElement.style
  root.setProperty('--safe-top', `${top}px`)
  root.setProperty('--safe-bottom', `${bottom}px`)
  safeTop = top
  applyCapsuleReserve()
}

// 胶囊位置（--capsule-top 含安全区）：顶栏据此和胶囊上下居中、右边让开（styles.css 的 .app-header-bar）。
// 没有胶囊时去掉变量，按默认排。
function applyCapsule(rect: DooTaskTools.Rect): void {
  const root = document.documentElement.style
  for (const name of ['top', 'right', 'width', 'height'] as const) {
    if (rect.width > 0) root.setProperty(`--capsule-${name}`, `${rect[name]}px`)
    else root.removeProperty(`--capsule-${name}`)
  }
  capsuleBottom = rect.width > 0 ? rect.top + rect.height : 0
  applyCapsuleReserve()
}

/**
 * 与主程序握手并取当前用户：
 * - 在 DooTask 里：status=ready；主题、语言、安全区、胶囊位置跟随 DooTask 实时变化，关闭窗口前先关栈顶弹窗。
 * - 直接用浏览器打开：status=standalone。
 */
export function useDooTask(): DooTaskState {
  const [state, setState] = useState<DooTaskState>({
    status: 'loading',
    user: null,
  })

  useEffect(() => {
    let cancelled = false
    const offs: Array<() => void> = []

    async function boot() {
      const tools = await hostedTools()
      if (cancelled) return
      if (!tools) {
        setState({ status: 'standalone', user: null })
        return
      }
      try {
        const [user, theme, language, area, capsule] = await Promise.all([
          tools.getUserInfo(),
          tools.getTheme(),
          tools.getLanguage(),
          tools.getSafeArea(),
          tools.getCapsuleRect(),
        ])
        if (cancelled) return
        applyTheme(theme)
        setLang(language)
        applySafeArea(area)
        applyCapsule(capsule)
        offs.push(
          tools.onThemeChange(applyTheme),
          tools.onLanguageChange(setLang),
          tools.onSafeAreaChange(applySafeArea),
          tools.onCapsuleChange(applyCapsule),
        )
        setState({ status: 'ready', user })
      } catch {
        if (!cancelled) setState({ status: 'error', user: null })
      }
    }

    void boot()
    return () => {
      cancelled = true
      for (const off of offs) off()
    }
  }, [])

  return state
}

// ---- 原生返回：弹窗打开时，移动端返回 / 侧滑先关这个弹窗，不收起应用 ----

/**
 * 弹窗打开时登记原生返回，返回注销函数（弹窗关闭/卸载时调用）。
 * 多弹窗叠加时 SDK 按后进先出交给最上面的；全部注销后恢复默认（收起应用）。
 */
export function pushBackGuard(close: () => void): () => void {
  let off: (() => void) | null = null
  let cancelled = false
  void hostedTools().then((tools) => {
    if (tools && !cancelled) off = tools.onNativeBack(close)
  })
  return () => {
    cancelled = true
    off?.()
  }
}

export type PickUsersResult =
  | { status: 'picked'; ids: Array<number> }
  | { status: 'cancelled' }
  | { status: 'standalone' }

/**
 * 打开 DooTask 选人，返回判别式结果：
 * - picked：选了用户，ids 为所选。
 * - cancelled：关闭/取消选择器，调用方应「不做修改」。
 * - standalone：不在 DooTask 里，调用方应降级为手动输入用户 ID。
 */
async function selectUserIds(
  selected: Array<number>,
  max?: number,
): Promise<PickUsersResult> {
  const tools = await hostedTools()
  if (!tools) return { status: 'standalone' }
  try {
    const { users } = await tools.selectUsers({ selected, max })
    if (users.length === 0) return { status: 'cancelled' }
    return { status: 'picked', ids: users }
  } catch {
    return { status: 'cancelled' }
  }
}

/** 选一个员工。 */
export function pickUser(
  selected: Array<number> = [],
): Promise<PickUsersResult> {
  return selectUserIds(selected, 1)
}

/** 选多个员工（批量发放）。 */
export function pickUsers(
  selected: Array<number> = [],
): Promise<PickUsersResult> {
  return selectUserIds(selected)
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

/**
 * 鉴权下载：path 接口校验身份后返回 60 秒有效的下载链接（服务端 lib/download-link），
 * 在 DooTask 里交给它下载（各端原生下载），直接用浏览器打开时用临时 <a> 下载。
 */
export async function downloadFile(path: string): Promise<void> {
  const { url } = await api<{ url: string }>(path)
  const absolute = new URL(url, window.location.href).href
  const tools = await hostedTools()
  if (tools) {
    await tools.download(absolute)
    return
  }
  const a = document.createElement('a')
  a.href = absolute
  document.body.appendChild(a)
  a.click()
  a.remove()
}

/** 成功提示（轻量 toast）。 */
export async function toastSuccess(text: string): Promise<void> {
  const tools = await hostedTools()
  if (tools) await tools.toast.success(text)
  else toast.success(text)
}

/** 错误提示（轻量 toast）。 */
export async function toastError(text: string): Promise<void> {
  const tools = await hostedTools()
  if (tools) await tools.toast.error(text)
  else toast.error(text)
}

/** 错误弹层（需用户确认的强提示）。独立模式回退为 toast。 */
export async function alertError(opts: {
  title: string
  content?: string
}): Promise<void> {
  const tools = await hostedTools()
  if (tools) {
    await tools.dialog.error(opts)
    return
  }
  toast.error(opts.content ? `${opts.title}：${opts.content}` : opts.title)
}

/** 二次确认对话框，返回是否确认。独立模式回退到 window.confirm。 */
export async function confirm(opts: {
  title: string
  content?: string
}): Promise<boolean> {
  const tools = await hostedTools()
  if (tools) return tools.dialog.confirm(opts)
  return window.confirm(
    opts.content ? `${opts.title}\n${opts.content}` : opts.title,
  )
}
