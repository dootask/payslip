import { useEffect, useMemo, useState } from 'react'
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  Banknote,
  FileText,
  Minus,
  Printer,
  TrendingUp,
} from 'lucide-react'
import { api } from '#/lib/api'
import { alertError, toastSuccess } from '#/lib/dootask'
import { formatMoney, formatPeriod } from '#/lib/format'
import { t, useT } from '#/lib/i18n'
import type { Payslip } from '#/lib/types'
import type { CostConfig } from '#/lib/cost'
import {
  deltaForPeriod,
  evaluateBreach,
  summarizeByPeriod,
} from '#/lib/stats'
import { exportMonthPayslipsPdf, exportVoucherPdf } from '#/lib/exporters'
import { exportBankCsv } from '#/lib/export-bank'
import { ResponsiveModal } from '#/components/responsive-modal'
import { Button } from '#/components/ui/button'
import { Badge } from '#/components/ui/badge'
import { EmptyState } from '#/components/ui/misc'
import { Alert, AlertDescription, AlertTitle } from '#/components/ui/alert'

// 环比百分比 → 带箭头的小徽章。
function DeltaBadge({ pct }: { pct: number | null }) {
  if (pct == null)
    return (
      <span className="text-xs text-muted-foreground">{t('stats.noDelta')}</span>
    )
  const up = pct > 0
  const flat = Math.abs(pct) < 0.05
  const Icon = flat ? Minus : up ? ArrowUpRight : ArrowDownRight
  const cls = flat
    ? 'text-muted-foreground'
    : up
      ? 'text-orange-600 dark:text-orange-400'
      : 'text-green-600 dark:text-green-400'
  return (
    <span className={`inline-flex items-center gap-0.5 text-xs ${cls}`}>
      <Icon className="size-3" />
      {flat ? t('stats.flat') : `${up ? '+' : ''}${pct.toFixed(1)}%`}
    </span>
  )
}

function Kpi({
  label,
  value,
  delta,
}: {
  label: string
  value: string
  delta?: number | null
}) {
  return (
    <div className="rounded-lg border bg-card p-3">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-1 text-lg font-semibold tabular-nums">{value}</div>
      {delta !== undefined && (
        <div className="mt-0.5">
          <DeltaBadge pct={delta} />
        </div>
      )}
    </div>
  )
}

/**
 * 统计看板（管理员）：从已取回的全量工资条客户端聚合（无需统计端点）。
 * 月度发放总额 / 人数 / 应发·扣除·实发汇总 / 明细项分布 / 环比上月；
 * 顶部按月份切换；超阈值红色预警；并提供整月工资条 PDF、银行报盘 CSV、发薪凭证 PDF 导出。
 */
export function StatsDashboardModal({
  open,
  onOpenChange,
  rows,
  watermarkName,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  rows: Array<Payslip>
  watermarkName: string
}) {
  const { t } = useT()
  const stats = useMemo(() => summarizeByPeriod(rows), [rows])
  const [period, setPeriod] = useState<string | null>(null)
  const [cost, setCost] = useState<CostConfig | null>(null)
  const [busy, setBusy] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    // 默认选最近有数据的月份。
    setPeriod((prev) => prev ?? (stats.length > 0 ? stats[0].period : null))
    api<CostConfig>('/settings/cost')
      .then(setCost)
      .catch(() => setCost(null))
  }, [open, stats])

  const current = stats.find((s) => s.period === period) ?? null
  const delta = current ? deltaForPeriod(stats, current.period) : null
  const breach =
    current && cost
      ? evaluateBreach(rows, current.period, cost)
      : null

  async function run(key: string, fn: () => Promise<unknown>, ok: string) {
    setBusy(key)
    try {
      await fn()
      await toastSuccess(ok)
    } catch (e) {
      await alertError({
        title: t('stats.export.failTitle'),
        content: e instanceof Error ? e.message : t('stats.export.failRetry'),
      })
    } finally {
      setBusy(null)
    }
  }

  const maxItem = current
    ? Math.max(1, ...current.items.map((i) => i.total))
    : 1

  return (
    <ResponsiveModal
      open={open}
      onOpenChange={onOpenChange}
      title={t('stats.title')}
      description={t('stats.description')}
      className="sm:max-w-4xl"
    >
      {stats.length === 0 ? (
        <EmptyState
          title={t('stats.empty.title')}
          hint={t('stats.empty.hint')}
        />
      ) : (
        <div className="space-y-4">
          {/* 月份切换 */}
          <div className="flex flex-wrap gap-2">
            {stats.map((s) => (
              <Button
                key={s.period}
                size="sm"
                variant={s.period === period ? 'default' : 'outline'}
                onClick={() => setPeriod(s.period)}
              >
                {formatPeriod(s.period)}
              </Button>
            ))}
          </div>

          {current && (
            <>
              {/* 预警横幅 */}
              {breach && (
                <Alert variant="destructive">
                  <AlertTriangle />
                  <AlertTitle>{t('stats.breach.title')}</AlertTitle>
                  <AlertDescription>
                    <ul className="list-disc pl-6">
                      {breach.totalBreach && (
                        <li>
                          {t('stats.breach.total', {
                            amount: formatMoney(breach.totalCents),
                            limit:
                              breach.limitTotalCents != null
                                ? ` ${formatMoney(breach.limitTotalCents)}`
                                : '',
                          })}
                        </li>
                      )}
                      {breach.perPerson.map((b) => (
                        <li key={b.userId}>
                          {t('stats.breach.perPerson', {
                            name: b.name,
                            amount: formatMoney(b.netCents),
                          })}
                        </li>
                      ))}
                    </ul>
                  </AlertDescription>
                </Alert>
              )}

              {/* KPI 卡片 */}
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                <Kpi
                  label={t('stats.kpi.headcount')}
                  value={
                    delta?.headcountDelta
                      ? t('stats.kpi.headcountValueDelta', {
                          n: current.headcount,
                          delta: `${delta.headcountDelta > 0 ? '+' : ''}${delta.headcountDelta}`,
                        })
                      : t('stats.kpi.headcountValue', { n: current.headcount })
                  }
                />
                <Kpi
                  label={t('stats.kpi.count')}
                  value={t('stats.kpi.countValue', { n: current.count })}
                />
                <Kpi
                  label={t('stats.kpi.gross')}
                  value={formatMoney(current.grossTotal)}
                  delta={delta?.grossPct ?? null}
                />
                <Kpi
                  label={t('stats.kpi.deduction')}
                  value={formatMoney(current.deductionTotal)}
                  delta={delta?.deductionPct ?? null}
                />
                <Kpi
                  label={t('stats.kpi.net')}
                  value={formatMoney(current.netTotal)}
                  delta={delta?.netPct ?? null}
                />
                <Kpi
                  label={t('stats.kpi.avgNet')}
                  value={formatMoney(
                    current.headcount > 0
                      ? Math.round(current.netTotal / current.headcount)
                      : 0,
                  )}
                />
              </div>

              {delta?.prevPeriod && (
                <p className="flex items-center gap-1 text-xs text-muted-foreground">
                  <TrendingUp className="size-3" />{' '}
                  {t('stats.comparedTo', {
                    period: formatPeriod(delta.prevPeriod),
                  })}
                </p>
              )}

              {/* 明细项分布 */}
              <div>
                <div className="mb-2 text-sm font-medium">
                  {t('stats.items.title')}
                </div>
                {current.items.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    {t('stats.items.empty')}
                  </p>
                ) : (
                  <div className="space-y-1.5">
                    {current.items.map((it) => (
                      <div key={it.key} className="flex items-center gap-2">
                        <div className="w-28 shrink-0 truncate text-xs" title={it.label}>
                          <Badge
                            variant={it.type === 'earning' ? 'success' : 'muted'}
                            className="mr-1 px-1 py-0 text-[10px]"
                          >
                            {it.type === 'earning'
                              ? t('stats.items.earning')
                              : t('stats.items.deduction')}
                          </Badge>
                          {it.label}
                        </div>
                        <div className="relative h-4 flex-1 overflow-hidden rounded bg-muted">
                          <div
                            className={
                              it.type === 'earning'
                                ? 'h-full rounded bg-green-500/70'
                                : 'h-full rounded bg-orange-400/70'
                            }
                            style={{ width: `${(it.total / maxItem) * 100}%` }}
                          />
                        </div>
                        <div className="w-24 shrink-0 text-right text-xs tabular-nums">
                          {formatMoney(it.total)}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* 导出 */}
              <div className="flex flex-wrap gap-2 border-t pt-3">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy !== null}
                  onClick={() =>
                    run(
                      'month',
                      () =>
                        exportMonthPayslipsPdf(
                          rows,
                          current.period,
                          watermarkName,
                        ),
                      t('stats.export.monthOk'),
                    )
                  }
                >
                  <FileText className="size-4" />
                  {busy === 'month'
                    ? t('stats.export.monthBusy')
                    : t('stats.export.month')}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy !== null}
                  onClick={() =>
                    run(
                      'bank',
                      async () => {
                        const n = await exportBankCsv(rows, current.period)
                        if (n === 0)
                          throw new Error(t('stats.export.bankEmpty'))
                      },
                      t('stats.export.bankOk'),
                    )
                  }
                >
                  <Banknote className="size-4" />
                  {busy === 'bank'
                    ? t('stats.export.bankBusy')
                    : t('stats.export.bank')}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy !== null}
                  onClick={() =>
                    run(
                      'voucher',
                      () => exportVoucherPdf(current, cost?.companyName ?? null),
                      t('stats.export.voucherOk'),
                    )
                  }
                >
                  <Printer className="size-4" />
                  {busy === 'voucher'
                    ? t('stats.export.voucherBusy')
                    : t('stats.export.voucher')}
                </Button>
              </div>
            </>
          )}
        </div>
      )}
    </ResponsiveModal>
  )
}
