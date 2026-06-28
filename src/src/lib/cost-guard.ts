// A2 成本阈值护栏（服务端，链到 DB）：在「发放」落库前评估是否会突破成本上限，用于真正拦截发放
// （而非 stats.ts 那套「发放后给管理员看红横幅」）。阈值口径与 lib/stats.ts 一致：
//   - 月总成本上限：按 period 比「应发合计 gross」；
//   - 单人月实发上限：比该员工当月「实发 net」。
// 投影口径（关键）：以库内该 period 现有 issued 为底，对本次将发放的 (user,period) 做「覆盖」而非「累加」
//   —— upsert 同一 (user_id, period) 是替换原记录，故同人当月只算最新一份，避免重复计入。

import { getCostConfig } from '#/lib/cost'
import { getDb } from '#/lib/db'
import type { UiLang } from '#/lib/i18n-server'

// 一笔「即将发放」的工资条（金额均为分）。name 仅用于错误信息展示，可空。
export interface IssueEntry {
  userId: number
  period: string
  gross: number
  net: number
  name?: string | null
}

export interface CostBreachResult {
  period: string
  totalExceeded: boolean
  projectedTotalCents: number // 投影后的当期应发合计
  limitTotalCents: number | null
  overByCents: number // 超出月总上限的金额（未超为 0）
  perPerson: Array<{
    userId: number
    name: string
    netCents: number
    limitCents: number
    overByCents: number
  }>
}

/**
 * 评估一组「即将发放」的工资条是否突破成本阈值。未配置任何阈值 → 返回空数组（不拦截）。
 * 按 period 分组：每个 period 以库内现有 issued 为底、对本次条目做覆盖投影后比月总上限；
 * 单人上限只校验「本次新发放」涉及的员工（这些人才是本操作可能造成超限的对象）。
 * 返回所有发生突破的 period（含具体超出额），空数组表示未超限、可放行。
 */
export function evaluateIssueBreaches(
  entries: Array<IssueEntry>,
): Array<CostBreachResult> {
  const cfg = getCostConfig()
  if (cfg.monthlyTotalCents == null && cfg.perPersonNetCents == null) return []
  if (entries.length === 0) return []

  const byPeriod = new Map<string, Array<IssueEntry>>()
  for (const e of entries) {
    const arr = byPeriod.get(e.period) ?? []
    arr.push(e)
    byPeriod.set(e.period, arr)
  }

  const db = getDb()
  const out: Array<CostBreachResult> = []
  for (const [period, list] of byPeriod) {
    // 库内该 period 现有 issued（作投影底数）。
    const existing = db
      .prepare(
        "SELECT user_id, gross, net FROM payslips WHERE period = ? AND status = 'issued'",
      )
      .all(period) as Array<{ user_id: number; gross: number; net: number }>

    const grossByUser = new Map<number, number>()
    const netByUser = new Map<number, number>()
    for (const r of existing) {
      grossByUser.set(r.user_id, r.gross)
      netByUser.set(r.user_id, r.net)
    }
    // 本次发放覆盖同 (user,period)（含多行同人时后者覆盖前者，与 upsert 最终态一致）。
    const nameByUser = new Map<number, string>()
    for (const e of list) {
      grossByUser.set(e.userId, e.gross)
      netByUser.set(e.userId, e.net)
      if (e.name) nameByUser.set(e.userId, e.name)
    }

    let projectedTotal = 0
    for (const g of grossByUser.values()) projectedTotal += g

    const totalExceeded =
      cfg.monthlyTotalCents != null && projectedTotal > cfg.monthlyTotalCents

    const perPerson: CostBreachResult['perPerson'] = []
    if (cfg.perPersonNetCents != null) {
      const seen = new Set<number>()
      for (const e of list) {
        if (seen.has(e.userId)) continue
        seen.add(e.userId)
        const net = netByUser.get(e.userId) ?? 0
        if (net > cfg.perPersonNetCents) {
          perPerson.push({
            userId: e.userId,
            name: nameByUser.get(e.userId) || `用户#${e.userId}`,
            netCents: net,
            limitCents: cfg.perPersonNetCents,
            overByCents: net - cfg.perPersonNetCents,
          })
        }
      }
    }

    if (totalExceeded || perPerson.length > 0) {
      out.push({
        period,
        totalExceeded,
        projectedTotalCents: projectedTotal,
        limitTotalCents: cfg.monthlyTotalCents,
        overByCents:
          totalExceeded && cfg.monthlyTotalCents != null
            ? projectedTotal - cfg.monthlyTotalCents
            : 0,
        perPerson,
      })
    }
  }
  return out
}

const yuan = (cents: number): string => (cents / 100).toFixed(2)

/** 把突破结果汇成给管理员看的提示（哪个月份、哪个阈值、超多少）。 */
export function formatBreachMessage(
  breaches: Array<CostBreachResult>,
  lang: UiLang = 'zh',
): string {
  const parts: Array<string> = []
  for (const b of breaches) {
    if (b.totalExceeded) {
      parts.push(
        lang === 'zh'
          ? `${b.period} 月度应发合计将达 ¥${yuan(b.projectedTotalCents)}，超月总上限 ¥${yuan(
              b.limitTotalCents ?? 0,
            )}（超 ¥${yuan(b.overByCents)}）`
          : `${b.period} monthly gross total will reach ¥${yuan(b.projectedTotalCents)}, exceeding the monthly cap of ¥${yuan(
              b.limitTotalCents ?? 0,
            )} (over by ¥${yuan(b.overByCents)})`,
      )
    }
    for (const p of b.perPerson) {
      parts.push(
        lang === 'zh'
          ? `${b.period} ${p.name} 实发 ¥${yuan(p.netCents)}，超单人上限 ¥${yuan(
              p.limitCents,
            )}（超 ¥${yuan(p.overByCents)}）`
          : `${b.period} ${p.name} net pay ¥${yuan(p.netCents)}, exceeding the per-person cap of ¥${yuan(
              p.limitCents,
            )} (over by ¥${yuan(p.overByCents)})`,
      )
    }
  }
  return lang === 'zh'
    ? `本次发放将突破成本阈值：${parts.join('；')}`
    : `This issuance will breach the cost threshold: ${parts.join('; ')}`
}
