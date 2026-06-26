import { useCallback, useEffect, useState } from 'react'
import { BellRing, TriangleAlert } from 'lucide-react'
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
 * 未查看清单：列出「已发放但员工尚未查看」的工资条；可逐条或一键催办（再发提醒私信）。
 */
export function UnviewedModal({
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
      setRows(await api<Array<Payslip>>('/payslips/unviewed'))
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '加载失败')
      setRows([])
    }
  }, [])

  useEffect(() => {
    if (!open) return
    void load()
  }, [open, load])

  async function remindOne(p: Payslip): Promise<boolean> {
    const res = await api<{ sent: boolean }>(`/payslips/${p.id}/remind`, {
      method: 'POST',
    })
    return res.sent
  }

  async function handleRemind(p: Payslip) {
    setBusyId(p.id)
    try {
      const sent = await remindOne(p)
      await toastSuccess(sent ? '提醒已发送' : '提醒未送达（请检查机器人配置）')
    } catch (e) {
      await alertError({
        title: '催办失败',
        content: e instanceof ApiError ? e.message : '请稍后重试',
      })
    } finally {
      setBusyId(null)
    }
  }

  async function handleRemindAll() {
    if (!rows || rows.length === 0) return
    setBusyId('all')
    let sent = 0
    try {
      for (const p of rows) {
        try {
          if (await remindOne(p)) sent++
        } catch {
          /* 单条失败不打断整体催办 */
        }
      }
      await toastSuccess(`已催办 ${rows.length} 人，送达 ${sent} 条`)
    } finally {
      setBusyId(null)
    }
  }

  return (
    <ResponsiveModal
      open={open}
      onOpenChange={onOpenChange}
      title="未查看清单"
      description="已发放但员工尚未查看的工资条；可逐条或一键催办。"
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
        <EmptyState title="没有未查看的工资条" hint="所有已发放工资条都已被员工查看。" />
      ) : (
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-sm text-muted-foreground">
              共 {rows.length} 条未查看
            </span>
            <Button
              size="sm"
              onClick={handleRemindAll}
              disabled={busyId !== null}
            >
              <BellRing className="size-4" />
              {busyId === 'all' ? '催办中…' : '一键催办'}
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
                    <TableCell className="text-xs text-muted-foreground">
                      {p.notifyStatus === 'sent'
                        ? '已通知'
                        : p.notifyStatus === 'failed'
                          ? '发送失败'
                          : '未通知'}
                    </TableCell>
                    <TableCell className="text-right">
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => handleRemind(p)}
                        disabled={busyId !== null}
                      >
                        <BellRing className="size-4" />
                        {busyId === p.id ? '发送中…' : '催办'}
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
