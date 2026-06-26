import { useCallback, useEffect, useState } from 'react'
import { CalendarClock, Send, TriangleAlert, X } from 'lucide-react'
import { api, ApiError } from '#/lib/api'
import { alertError, confirm, toastSuccess } from '#/lib/dootask'
import { formatDateTime, formatMoney, formatPeriod } from '#/lib/format'
import type { Payslip } from '#/lib/types'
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

/**
 * 定时发放清单：列出待发放（scheduled）的工资条，按发放时间升序。
 * 管理员可「立即发放」（转 issued 并即时通知）或「取消」（回到草稿）。
 * 到期发放由服务端调度任务自动完成，无需此处操作。
 */
export function ScheduledModal({
  open,
  onOpenChange,
  onChanged,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onChanged: () => void
}) {
  const [rows, setRows] = useState<Array<Payslip> | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<number | null>(null)

  const load = useCallback(async () => {
    setError(null)
    try {
      setRows(await api<Array<Payslip>>('/payslips/scheduled'))
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '加载失败')
      setRows([])
    }
  }, [])

  useEffect(() => {
    if (!open) return
    void load()
  }, [open, load])

  // 立即发放 / 取消都复用 PATCH 状态接口：issued 即时发放并通知，draft 即取消定时回草稿。
  async function patchStatus(p: Payslip, status: 'issued' | 'draft') {
    setBusyId(p.id)
    try {
      await api(`/payslips/${p.id}`, { method: 'PATCH', json: { status } })
      await toastSuccess(status === 'issued' ? '已立即发放' : '已取消定时')
      await load()
      onChanged()
    } catch (e) {
      await alertError({
        title: '操作失败',
        content: e instanceof ApiError ? e.message : '请稍后重试',
      })
    } finally {
      setBusyId(null)
    }
  }

  async function handleCancel(p: Payslip) {
    const yes = await confirm({
      title: '取消定时发放',
      content: `「${formatPeriod(p.period)}」将转为草稿、不再自动发放，确定取消吗？`,
    })
    if (yes) await patchStatus(p, 'draft')
  }

  return (
    <ResponsiveModal
      open={open}
      onOpenChange={onOpenChange}
      title="定时发放"
      description="到点自动发放并通知员工；也可在此立即发放或取消。"
      className="sm:max-w-3xl"
    >
      {rows === null ? (
        <Loading />
      ) : error ? (
        <Alert variant="destructive">
          <TriangleAlert />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : rows.length === 0 ? (
        <EmptyState
          title="没有定时发放的工资条"
          hint="在「发放工资条」或「批量发放」里填写定时发放时间即可创建。"
        />
      ) : (
        <div className="space-y-3">
          <span className="text-sm text-muted-foreground">
            共 {rows.length} 条待发放
          </span>
          <div className="max-h-[55vh] overflow-auto rounded-md border">
            <Table>
              <TableHeader className="sticky top-0 bg-background">
                <TableRow>
                  <TableHead>员工</TableHead>
                  <TableHead>月份</TableHead>
                  <TableHead className="text-right">实发</TableHead>
                  <TableHead>发放时间</TableHead>
                  <TableHead className="text-right">操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((p) => (
                  <TableRow key={p.id}>
                    <TableCell className="font-medium">
                      {p.employeeName || `用户#${p.userId}`}
                    </TableCell>
                    <TableCell>{formatPeriod(p.period)}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {formatMoney(p.net)}
                    </TableCell>
                    <TableCell>
                      <Badge variant="secondary" className="gap-1 font-normal">
                        <CalendarClock className="size-3" />
                        {formatDateTime(p.scheduledAt)}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="flex justify-end gap-2">
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => patchStatus(p, 'issued')}
                          disabled={busyId !== null}
                        >
                          <Send className="size-4" />
                          {busyId === p.id ? '处理中…' : '立即发放'}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => handleCancel(p)}
                          disabled={busyId !== null}
                        >
                          <X className="size-4" /> 取消
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </div>
      )}
    </ResponsiveModal>
  )
}
