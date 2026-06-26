// 人力成本预警阈值 + 企业抬头的服务端读写（存 sys_settings）。
// 阈值类型沿用 lib/stats 的 CostThresholds（纯类型，前后端共用）。本文件链到 db，仅服务端可 import。
import { SETTING_KEYS, getSettings, setSetting } from '#/lib/settings'
import type { CostThresholds } from '#/lib/stats'

export interface CostConfig extends CostThresholds {
  companyName: string | null // 空=未设，导出时回落占位
}

function parseCents(v: string | undefined): number | null {
  if (v == null || v === '') return null
  const n = Math.round(Number(v))
  return Number.isFinite(n) && n >= 0 ? n : null
}

export function getCostConfig(): CostConfig {
  const s = getSettings([
    SETTING_KEYS.costTotalLimit,
    SETTING_KEYS.costPerPersonLimit,
    SETTING_KEYS.companyName,
  ])
  return {
    monthlyTotalCents: parseCents(s[SETTING_KEYS.costTotalLimit]),
    perPersonNetCents: parseCents(s[SETTING_KEYS.costPerPersonLimit]),
    companyName: (s[SETTING_KEYS.companyName] || '').trim() || null,
  }
}

// 写入。字段传 null 表示「清除/停用」该项；undefined 表示「不改动」。
export function setCostConfig(patch: {
  monthlyTotalCents?: number | null
  perPersonNetCents?: number | null
  companyName?: string | null
}): CostConfig {
  if ('monthlyTotalCents' in patch)
    setSetting(
      SETTING_KEYS.costTotalLimit,
      patch.monthlyTotalCents == null ? null : String(patch.monthlyTotalCents),
    )
  if ('perPersonNetCents' in patch)
    setSetting(
      SETTING_KEYS.costPerPersonLimit,
      patch.perPersonNetCents == null ? null : String(patch.perPersonNetCents),
    )
  if ('companyName' in patch)
    setSetting(
      SETTING_KEYS.companyName,
      patch.companyName?.trim() ? patch.companyName.trim() : null,
    )
  return getCostConfig()
}
