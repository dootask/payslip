import { useCallback, useEffect, useState } from 'react'
import { ChevronLeft, TriangleAlert } from 'lucide-react'
import { api, ApiError } from '#/lib/api'
import { formatMoney, formatPeriod } from '#/lib/format'
import type { Payslip, PayslipBatch, PayslipStatus } from '#/lib/types'
import { ResponsiveModal } from '#/components/responsive-modal'
import { Button } from '#/components/ui/button'
import { Badge } from '#/components/ui/badge'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '#/components/ui/table'
import { EmptyState, Loading } from '#/components/ui/misc'
import { Alert, AlertDescription } from '#/components/ui/alert'

const STATUS_META: Record<
  PayslipStatus,
  { label: string; variant: 'success' | 'muted' | 'outline' | 'secondary' }
> = {
  draft: { label: '草稿', variant: 'outline' },
  scheduled: { label: '定时', variant: 'secondary' },
  issued: { label: '已发放', variant: 'success' },
  revoked: { label: '已撤回', variant: 'muted' },
}

// 批次视图：列出历次批量发放（按月），点开看某批次各行工资条的当前状态。
export function BatchListModal({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const [list, setList] = useState<Array<PayslipBatch> | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [selected, setSelected] = useState<PayslipBatch | null>(null)

  const load = useCallback(async () => {
    setError(null)
    try {
      setList(await api<Array<PayslipBatch>>('/payslips/batch'))
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '加载失败')
      setList([])
    }
  }, [])

  useEffect(() => {
    if (!open) return
    setSelected(null)
    void load()
  }, [open, load])

  return (
    <ResponsiveModal
      open={open}
      onOpenChange={onOpenChange}
      title={
        selected ? (
          <span className="flex items-center gap-2">
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={() => setSelected(null)}
              aria-label="返回"
            >
              <ChevronLeft className="size-4" />
            </Button>
            {formatPeriod(selected.period)} 批次
          </span>
        ) : (
          '批量发放记录'
        )
      }
      description={
        selected
          ? '该批次各行工资条的当前状态（撤回/删除会实时反映）。'
          : '历次批量发放批次，点开查看明细。'
      }
      className="sm:max-w-3xl"
    >
      {selected ? (
        <BatchDetail batch={selected} />
      ) : list === null ? (
        <Loading />
      ) : error ? (
        <Alert variant="destructive">
          <TriangleAlert />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : list.length === 0 ? (
        <EmptyState
          title="暂无批量发放记录"
          hint="在首页点「批量发放」导入或录入多名员工后，记录会出现在这里。"
        />
      ) : (
        <div className="max-h-[60vh] overflow-auto rounded-md border">
          <Table>
            <TableHeader className="sticky top-0 bg-background">
              <TableRow>
                <TableHead>月份</TableHead>
                <TableHead>意图</TableHead>
                <TableHead className="text-right">行数</TableHead>
                <TableHead>状态分布</TableHead>
                <TableHead>时间</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {list.map((b) => (
                <TableRow
                  key={b.id}
                  className="cursor-pointer"
                  onClick={() => setSelected(b)}
                >
                  <TableCell className="font-medium">
                    {formatPeriod(b.period)}
                  </TableCell>
                  <TableCell>
                    <Badge variant={STATUS_META[b.intentStatus].variant}>
                      {b.intentStatus === 'issued'
                        ? '发放'
                        : b.intentStatus === 'scheduled'
                          ? '定时'
                          : '草稿'}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {b.total}
                  </TableCell>
                  <TableCell className="text-xs text-muted-foreground">
                    {b.counts.issued > 0 && `已发 ${b.counts.issued} `}
                    {b.counts.scheduled > 0 && `定时 ${b.counts.scheduled} `}
                    {b.counts.draft > 0 && `草稿 ${b.counts.draft} `}
                    {b.counts.revoked > 0 && `撤回 ${b.counts.revoked}`}
                  </TableCell>
                  <TableCell className="text-xs text-muted-foreground">
                    {b.createdAt}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </ResponsiveModal>
  )
}

function BatchDetail({ batch }: { batch: PayslipBatch }) {
  const [rows, setRows] = useState<Array<Payslip> | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    api<{ batch: PayslipBatch; rows: Array<Payslip> }>(
      `/payslips/batch/${batch.id}`,
    )
      .then((res) => {
        if (!cancelled) setRows(res.rows)
      })
      .catch((e) => {
        if (!cancelled) {
          setError(e instanceof ApiError ? e.message : '加载失败')
          setRows([])
        }
      })
    return () => {
      cancelled = true
    }
  }, [batch.id])

  if (rows === null) return <Loading />
  if (error)
    return (
      <Alert variant="destructive">
        <TriangleAlert />
        <AlertDescription>{error}</AlertDescription>
      </Alert>
    )
  if (rows.length === 0)
    return (
      <EmptyState
        title="该批次没有工资条"
        hint="可能均已被删除或被后续操作改写到其他批次。"
      />
    )

  return (
    <div className="max-h-[60vh] overflow-auto rounded-md border">
      <Table>
        <TableHeader className="sticky top-0 bg-background">
          <TableRow>
            <TableHead>员工</TableHead>
            <TableHead>月份</TableHead>
            <TableHead className="text-right">实发</TableHead>
            <TableHead>状态</TableHead>
            <TableHead>签收</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((p) => {
            const meta = STATUS_META[p.status]
            return (
              <TableRow key={p.id}>
                <TableCell className="font-medium">
                  {p.employeeName || `用户#${p.userId}`}
                </TableCell>
                <TableCell>{formatPeriod(p.period)}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {formatMoney(p.net)}
                </TableCell>
                <TableCell>
                  <Badge variant={meta.variant}>{meta.label}</Badge>
                </TableCell>
                <TableCell>
                  {p.status !== 'issued' ? (
                    <span className="text-xs text-muted-foreground">—</span>
                  ) : p.acknowledgedAt ? (
                    <div className="space-y-0.5">
                      <Badge variant="success">已签收</Badge>
                      {p.feedback && (
                        <div className="max-w-40 truncate text-xs text-muted-foreground">
                          {p.feedback}
                        </div>
                      )}
                    </div>
                  ) : (
                    <Badge variant="outline">未签收</Badge>
                  )}
                </TableCell>
              </TableRow>
            )
          })}
        </TableBody>
      </Table>
    </div>
  )
}
