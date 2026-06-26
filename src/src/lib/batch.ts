import type { PayslipItem } from '#/lib/types'

// 批量发放的服务端公共校验/规整：把一行的明细项（金额「分」整数）清洗为合法 items 并算出合计。
// validate 与 commit 两个接口共用，确保「预览所见」与「实际入库」口径一致。

export const PERIOD_RE = /^\d{4}-\d{2}$/

/**
 * 校验并规整「定时发放时间」入参。
 * 入参为 ISO 时间字符串（前端把 datetime-local 本地时间经 toISOString 转 UTC）。
 * 返回 { ok:true, iso } 供入库（db 层用 datetime(iso) 规整为 UTC 存储），
 * 或 { ok:false, reason }（无效/已过期）。要求时间晚于当前 60 秒，避免「定时」即刻触发歧义。
 */
export function parseScheduledAt(
  raw: unknown,
): { ok: true; iso: string } | { ok: false; reason: string } {
  if (typeof raw !== 'string' || !raw.trim())
    return { ok: false, reason: '请选择定时发放时间' }
  const t = Date.parse(raw.trim())
  if (!Number.isFinite(t)) return { ok: false, reason: '定时发放时间格式无效' }
  if (t <= Date.now() + 60_000)
    return { ok: false, reason: '定时发放时间需晚于当前时间' }
  return { ok: true, iso: new Date(t).toISOString() }
}

/** 清洗明细项：丢弃空名/非法金额/非法类型的项；金额取整为「分」。 */
export function normalizeItems(raw: unknown): Array<PayslipItem> {
  if (!Array.isArray(raw)) return []
  const out: Array<PayslipItem> = []
  for (const x of raw) {
    if (!x || typeof x !== 'object') continue
    const o = x as Record<string, unknown>
    const label = typeof o.label === 'string' ? o.label.trim() : ''
    const amount = Math.round(Number(o.amount))
    const type = o.type
    if (!label) continue
    if (!Number.isFinite(amount)) continue
    if (type !== 'earning' && type !== 'deduction') continue
    out.push({ label, amount, type })
  }
  return out
}

/** 由清洗后的明细项算出 gross/deduction/net（均为「分」）。 */
export function totalsOf(items: Array<PayslipItem>): {
  gross: number
  deduction: number
  net: number
} {
  let gross = 0
  let deduction = 0
  for (const it of items) {
    if (it.type === 'earning') gross += it.amount
    else deduction += it.amount
  }
  return { gross, deduction, net: gross - deduction }
}
