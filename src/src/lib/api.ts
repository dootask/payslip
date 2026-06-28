// 前端 API 封装：统一前缀 /apps/payslip/api，自动带上 DooTask 用户身份头。
// auth 由 useDooTask 在握手成功后通过 setAuth 写入。

import { pick } from '#/lib/i18n'

const API_BASE = '/apps/payslip/api'

let _auth: { userId: number | null; token: string | null } = {
  userId: null,
  token: null,
}

export function setAuth(auth: { userId: number | null; token: string | null }) {
  _auth = auth
}

export function getAuthUserId(): number | null {
  return _auth.userId
}

// 「查看密码」解锁口令：员工输入校验通过后缓存于 sessionStorage（仅当前会话），
// 随后续请求头 x-view-password 透传，服务端逐请求复核才返回真实金额。
const VIEW_PW_KEY = 'payslip:view-password'

/** 设置/清除已解锁的查看密码（null 清除）。仅浏览器侧调用。 */
export function setViewPassword(pw: string | null): void {
  try {
    if (pw) sessionStorage.setItem(VIEW_PW_KEY, pw)
    else sessionStorage.removeItem(VIEW_PW_KEY)
  } catch {
    /* SSR / 隐私模式无 sessionStorage，忽略 */
  }
}

/** 取已缓存的查看密码（无则 null）。 */
export function getViewPassword(): string | null {
  try {
    return sessionStorage.getItem(VIEW_PW_KEY)
  } catch {
    return null
  }
}

function authHeaders(): Record<string, string> {
  const h: Record<string, string> = {}
  if (_auth.userId != null) h['x-user-id'] = String(_auth.userId)
  if (_auth.token) h['x-user-token'] = _auth.token
  const pw = getViewPassword()
  if (pw) h['x-view-password'] = pw
  // 透传当前界面语言，供服务端按语言返回错误消息 / 通知模板（详见 lib/i18n-server.ts）。
  try {
    const l = document.documentElement.getAttribute('data-lang')
    if (l) h['x-lang'] = l
  } catch {
    /* SSR 无 document，忽略 */
  }
  return h
}

export class ApiError extends Error {
  status: number
  // 服务端返回的完整响应体（含 error 外的附加字段，如 needConfirm/breaches），供前端做二次确认重试。
  payload: unknown
  constructor(message: string, status: number, payload?: unknown) {
    super(message)
    this.status = status
    this.payload = payload
  }
}

/** 服务端要求二次确认时的响应体（成本超阈值 / 已签收重发等）。 */
export function getNeedConfirm(
  e: unknown,
): { error: string; needConfirm: true } | null {
  if (
    e instanceof ApiError &&
    e.payload &&
    typeof e.payload === 'object' &&
    (e.payload as { needConfirm?: unknown }).needConfirm === true
  ) {
    return e.payload as { error: string; needConfirm: true }
  }
  return null
}

/** 发起请求，自动解析 { data } / { error }。GET 用 api(path)；写操作传 method+json。 */
export async function api<T = unknown>(
  path: string,
  init?: RequestInit & { json?: unknown },
): Promise<T> {
  const headers: Record<string, string> = {
    ...authHeaders(),
    ...(init?.headers as Record<string, string> | undefined),
  }
  let body = init?.body
  if (init?.json !== undefined) {
    headers['content-type'] = 'application/json'
    body = JSON.stringify(init.json)
  }
  const res = await fetch(`${API_BASE}${path}`, { ...init, headers, body })
  let payload: unknown = null
  try {
    payload = await res.json()
  } catch {
    /* 无 body */
  }
  if (!res.ok) {
    const msg =
      (payload as { error?: string } | null)?.error ||
      pick(`请求失败 (${res.status})`, `Request failed (${res.status})`)
    throw new ApiError(msg, res.status, payload)
  }
  return (payload as { data?: T } | null)?.data as T
}

/**
 * 鉴权拉取二进制（下载备份等）：带上身份头，返回 Blob。
 * 非 2xx 时尽力解析 { error } 抛 ApiError。仅浏览器事件回调里调用。
 */
export async function apiBlob(path: string): Promise<Blob> {
  const res = await fetch(`${API_BASE}${path}`, { headers: authHeaders() })
  if (!res.ok) {
    let msg = pick(`请求失败 (${res.status})`, `Request failed (${res.status})`)
    try {
      const p = (await res.json()) as { error?: string } | null
      if (p?.error) msg = p.error
    } catch {
      /* 无 body */
    }
    throw new ApiError(msg, res.status)
  }
  return res.blob()
}
