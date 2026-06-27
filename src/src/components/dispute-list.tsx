import { useCallback, useEffect, useState } from 'react'
import { CheckCircle2, TriangleAlert } from 'lucide-react'
import { api, ApiError } from '#/lib/api'
import { alertError, toastSuccess } from '#/lib/dootask'
import { formatDateTime, formatMoney, formatPeriod } from '#/lib/format'
import type { PayslipDispute } from '#/lib/types'
import { ResponsiveModal } from '#/components/responsive-modal'
import { Button } from '#/components/ui/button'
import { Badge } from '#/components/ui/badge'
import { Textarea } from '#/components/ui/textarea'
import { EmptyState, Loading } from '#/components/ui/misc'
import { Alert, AlertDescription } from '#/components/ui/alert'

type Filter = 'open' | 'resolved' | 'all'

/**
 * 管理员异议清单（B4）：查看全部员工异议，按状态过滤，回复并标记解决，形成「异议→处理」闭环。
 */
export function DisputeListModal({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const [rows, setRows] = useState<Array<PayslipDispute> | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [filter, setFilter] = useState<Filter>('open')

  const load = useCallback(async (f: Filter) => {
    setError(null)
    try {
      const qs = f === 'all' ? '' : `?status=${f}`
      setRows(await api<Array<PayslipDispute>>(`/disputes${qs}`))
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '加载失败')
      setRows([])
    }
  }, [])

  useEffect(() => {
    if (!open) return
    void load(filter)
  }, [open, filter, load])

  return (
    <ResponsiveModal
      open={open}
      onOpenChange={onOpenChange}
      title="员工异议"
      description="员工对已发放工资条提出的疑问；回复并标记解决以形成闭环。"
      className="sm:max-w-3xl"
    >
      <div className="space-y-3">
        <div className="flex gap-2">
          {(['open', 'resolved', 'all'] as const).map((f) => (
            <Button
              key={f}
              size="sm"
              variant={filter === f ? 'default' : 'outline'}
              onClick={() => setFilter(f)}
            >
              {f === 'open' ? '待处理' : f === 'resolved' ? '已解决' : '全部'}
            </Button>
          ))}
        </div>

        {rows === null ? (
          <Loading />
        ) : error ? (
          <Alert variant="destructive">
            <TriangleAlert />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : rows.length === 0 ? (
          <EmptyState
            title="没有异议"
            hint={
              filter === 'open'
                ? '当前没有待处理的异议。'
                : '此筛选下暂无记录。'
            }
          />
        ) : (
          <ul className="max-h-[60vh] space-y-3 overflow-auto">
            {rows.map((d) => (
              <DisputeItem
                key={d.id}
                dispute={d}
                onChanged={() => void load(filter)}
              />
            ))}
          </ul>
        )}
      </div>
    </ResponsiveModal>
  )
}

function DisputeItem({
  dispute,
  onChanged,
}: {
  dispute: PayslipDispute
  onChanged: () => void
}) {
  const [reply, setReply] = useState('')
  const [busy, setBusy] = useState(false)

  async function handle(resolve: boolean) {
    const text = reply.trim()
    if (!text && !resolve) {
      await alertError({ title: '请填写回复内容' })
      return
    }
    setBusy(true)
    try {
      await api(`/disputes/${dispute.id}`, {
        method: 'PATCH',
        json: { reply: text || undefined, resolve },
      })
      await toastSuccess(resolve ? '已回复并标记解决' : '回复已保存')
      setReply('')
      onChanged()
    } catch (e) {
      await alertError({
        title: '操作失败',
        content: e instanceof ApiError ? e.message : '请稍后重试',
      })
    } finally {
      setBusy(false)
    }
  }

  return (
    <li className="rounded-md border p-3 text-sm">
      <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-2">
          <span className="font-medium">
            {dispute.employeeName || `用户#${dispute.userId}`}
          </span>
          {dispute.period && (
            <Badge variant="secondary">{formatPeriod(dispute.period)}</Badge>
          )}
          {dispute.net != null && (
            <span className="text-xs text-muted-foreground tabular-nums">
              实发 {formatMoney(dispute.net)}
            </span>
          )}
        </span>
        {dispute.status === 'resolved' ? (
          <Badge variant="success" className="gap-1">
            <CheckCircle2 className="size-3" /> 已解决
          </Badge>
        ) : (
          <Badge variant="outline">待处理</Badge>
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        {formatDateTime(dispute.createdAt)}
      </p>
      <p className="mt-1 whitespace-pre-wrap">{dispute.message}</p>
      {dispute.adminReply && (
        <div className="mt-2 rounded-md bg-muted/50 p-2 text-muted-foreground">
          <span className="font-medium text-foreground">已回复：</span>
          <span className="whitespace-pre-wrap">{dispute.adminReply}</span>
        </div>
      )}

      <div className="mt-3 space-y-2 border-t pt-3">
        <Textarea
          rows={2}
          placeholder={
            dispute.adminReply ? '补充/修改回复…' : '输入回复内容…'
          }
          value={reply}
          onChange={(e) => setReply(e.target.value)}
        />
        <div className="flex justify-end gap-2">
          <Button
            size="sm"
            variant="outline"
            onClick={() => handle(false)}
            disabled={busy}
          >
            {busy ? '处理中…' : '回复'}
          </Button>
          {dispute.status !== 'resolved' && (
            <Button size="sm" onClick={() => handle(true)} disabled={busy}>
              <CheckCircle2 className="size-4" /> 回复并标记解决
            </Button>
          )}
        </div>
      </div>
    </li>
  )
}
