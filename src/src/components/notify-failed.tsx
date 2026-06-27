import { useCallback, useEffect, useState } from 'react'
import { RefreshCw, TriangleAlert } from 'lucide-react'
import { api, ApiError } from '#/lib/api'
import { alertError, toastSuccess } from '#/lib/dootask'
import { formatMoney, formatPeriod } from '#/lib/format'
import type { Payslip } from '#/lib/types'
import { ResponsiveModal } from '#/components/responsive-modal'
import { Button } from '#/components/ui/button'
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
 * 通知失败清单（B5）：列出「已发放但通知发送失败」的工资条；可逐条或一键重发。
 * 重发复用发放通知（幂等）：成功后该条从清单消失（notify_status 转 sent）。
 */
export function NotifyFailedModal({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const [rows, setRows] = useState<Array<Payslip> | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<number | 'all' | null>(null)

  const load = useCallback(async () => {
    setError(null)
    try {
      setRows(await api<Array<Payslip>>('/payslips/notify-failed'))
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '加载失败')
      setRows([])
    }
  }, [])

  useEffect(() => {
    if (!open) return
    void load()
  }, [open, load])

  async function renotifyOne(p: Payslip): Promise<boolean> {
    const res = await api<{ sent: boolean }>(`/payslips/${p.id}/renotify`, {
      method: 'POST',
    })
    return res.sent
  }

  async function handleRenotify(p: Payslip) {
    setBusyId(p.id)
    try {
      const sent = await renotifyOne(p)
      await toastSuccess(
        sent ? '通知已重发' : '重发仍未送达（请检查机器人配置）',
      )
      await load()
    } catch (e) {
      await alertError({
        title: '重发失败',
        content: e instanceof ApiError ? e.message : '请稍后重试',
      })
    } finally {
      setBusyId(null)
    }
  }

  async function handleRenotifyAll() {
    if (!rows || rows.length === 0) return
    setBusyId('all')
    let sent = 0
    const total = rows.length
    try {
      for (const p of rows) {
        try {
          if (await renotifyOne(p)) sent++
        } catch {
          /* 单条失败不打断整体重发 */
        }
      }
      await toastSuccess(`已重发 ${total} 条，送达 ${sent} 条`)
      await load()
    } finally {
      setBusyId(null)
    }
  }

  return (
    <ResponsiveModal
      open={open}
      onOpenChange={onOpenChange}
      title="通知失败"
      description="已发放但通知发送失败的工资条；可逐条或一键重发（送达后自动移出清单）。"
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
          title="没有通知失败的工资条"
          hint="所有已发放工资条的通知均已送达。"
        />
      ) : (
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-sm text-muted-foreground">
              共 {rows.length} 条通知失败
            </span>
            <Button
              size="sm"
              onClick={handleRenotifyAll}
              disabled={busyId !== null}
            >
              <RefreshCw className="size-4" />
              {busyId === 'all' ? '重发中…' : '一键重发'}
            </Button>
          </div>
          <div className="max-h-[55vh] overflow-auto rounded-md border">
            <Table>
              <TableHeader className="sticky top-0 bg-background">
                <TableRow>
                  <TableHead>员工</TableHead>
                  <TableHead>月份</TableHead>
                  <TableHead className="text-right">实发</TableHead>
                  <TableHead>通知</TableHead>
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
                    <TableCell className="text-xs text-destructive">
                      发送失败
                    </TableCell>
                    <TableCell className="text-right">
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => handleRenotify(p)}
                        disabled={busyId !== null}
                      >
                        <RefreshCw className="size-4" />
                        {busyId === p.id ? '重发中…' : '重发'}
                      </Button>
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
