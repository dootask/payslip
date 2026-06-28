import type { BatchRowInput, PayslipItem } from '#/lib/types'
import { st, type UiLang } from '#/lib/i18n-server'

// 批量发放的服务端公共校验/规整：把一行的明细项（金额「分」整数）清洗为合法 items 并算出合计。
// validate 与 commit 两个接口共用，确保「预览所见」与「实际入库」口径一致。

export const PERIOD_RE = /^\d{4}-\d{2}$/

// 金额合理上限（分）：单项金额与 gross/deduction 合计均不得超过此值。
// 1e10 分 = 1 亿元。用于防止天文数字溢出 Number.MAX_SAFE_INTEGER、破坏 net=gross-deduction 不变式。
// 单条录入（payslips.ts POST）与批量提交（batch.ts）复用同一上限，口径一致。
export const AMOUNT_MAX_CENTS = 10_000_000_000

/** 校验单笔金额（分）：须为有限整数、≥0、≤上限。合法返回 null，否则返回错误信息。 */
export function checkAmount(amount: number, lang: UiLang = 'zh'): string | null {
  if (!Number.isFinite(amount))
    return st(lang, { zh: '金额无效', en: 'Invalid amount' })
  if (amount < 0)
    return st(lang, { zh: '金额不能为负', en: 'Amount cannot be negative' })
  if (amount > AMOUNT_MAX_CENTS)
    return st(lang, {
      zh: '金额超出上限（最多 1 亿元）',
      en: 'Amount exceeds the limit (max 100 million yuan)',
    })
  return null
}

/**
 * 校验并规整「定时发放时间」入参。
 * 入参为 ISO 时间字符串（前端把 datetime-local 本地时间经 toISOString 转 UTC）。
 * 返回 { ok:true, iso } 供入库（db 层用 datetime(iso) 规整为 UTC 存储），
 * 或 { ok:false, reason }（无效/已过期）。要求时间晚于当前 60 秒，避免「定时」即刻触发歧义。
 */
export function parseScheduledAt(
  raw: unknown,
  lang: UiLang = 'zh',
): { ok: true; iso: string } | { ok: false; reason: string } {
  if (typeof raw !== 'string' || !raw.trim())
    return {
      ok: false,
      reason: st(lang, {
        zh: '请选择定时发放时间',
        en: 'Please choose a scheduled issue time',
      }),
    }
  const t = Date.parse(raw.trim())
  if (!Number.isFinite(t))
    return {
      ok: false,
      reason: st(lang, {
        zh: '定时发放时间格式无效',
        en: 'Invalid scheduled issue time format',
      }),
    }
  if (t <= Date.now() + 60_000)
    return {
      ok: false,
      reason: st(lang, {
        zh: '定时发放时间需晚于当前时间',
        en: 'Scheduled issue time must be later than the current time',
      }),
    }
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

// 批量提交逐行解析结果：ok=true 时携带可入库的 userId/period/items/合计；ok=false 时携带逐行错误（标红回报）。
export interface ParsedBatchRow {
  idx: number
  ok: boolean
  error?: string
  userId: number
  period: string
  items: Array<PayslipItem>
  gross: number
  deduction: number
  net: number
  remark: string | null
}

/**
 * 解析并校验批量提交的一行（不信任前端）。
 * 与单条录入对齐的校验（B7）：员工/月份合法、明细非空、每笔金额 ≥0 且 ≤ 上限、gross/deduction 合计不溢出。
 * 任一项不合法即整行标错（ok=false + error），由调用方用既有逐行回报机制标红，不整批失败。
 */
export function parseBatchRow(
  row: BatchRowInput | undefined,
  i: number,
  batchPeriod: string,
  lang: UiLang = 'zh',
): ParsedBatchRow {
  const idx = Number.isFinite(row?.idx) ? row!.idx : i
  const userIdNum = Number(row?.userId)
  const userId = Number.isFinite(userIdNum) ? userIdNum : 0
  const period = String(row?.period ?? batchPeriod).trim()
  const remark = typeof row?.remark === 'string' ? row.remark : null
  const base = {
    idx,
    userId,
    period,
    items: [] as Array<PayslipItem>,
    gross: 0,
    deduction: 0,
    net: 0,
    remark,
  }

  if (!Number.isFinite(userIdNum) || userIdNum <= 0)
    return {
      ...base,
      ok: false,
      error: st(lang, { zh: '员工无效', en: 'Invalid employee' }),
    }
  if (!PERIOD_RE.test(period))
    return {
      ...base,
      ok: false,
      error: st(lang, { zh: '月份无效', en: 'Invalid month' }),
    }

  const items = normalizeItems(row?.items)
  if (items.length === 0)
    return {
      ...base,
      ok: false,
      error: st(lang, { zh: '无有效明细', en: 'No valid line items' }),
    }

  // 与单条一致：每笔明细金额 ≥0 且 ≤ 上限。
  for (const it of items) {
    const err = checkAmount(it.amount, lang)
    if (err) return { ...base, ok: false, error: `${it.label}：${err}` }
  }

  const { gross, deduction, net } = totalsOf(items)
  // 合计也设上限，避免多笔小额累加溢出。
  if (gross > AMOUNT_MAX_CENTS || deduction > AMOUNT_MAX_CENTS)
    return {
      ...base,
      ok: false,
      error: st(lang, {
        zh: '金额合计超出上限（最多 1 亿元）',
        en: 'Total amount exceeds the limit (max 100 million yuan)',
      }),
    }

  return { ...base, ok: true, items, gross, deduction, net }
}
