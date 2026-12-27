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
import { useT } from '#/lib/i18n'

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
  const { t } = useT()
  const [rows, setRows] = useState<Array<PayslipDispute> | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [filter, setFilter] = useState<Filter>('open')

  const load = useCallback(async (f: Filter) => {
    setError(null)
    try {
      const qs = f === 'all' ? '' : `?status=${f}`
      setRows(await api<Array<PayslipDispute>>(`/disputes${qs}`))
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t('dispute.loadFailed'))
      setRows([])
    }
  }, [t])

  useEffect(() => {
    if (!open) return
    void load(filter)
  }, [open, filter, load])

  return (
    <ResponsiveModal
      open={open}
      onOpenChange={onOpenChange}
      title={t('dispute.admin.title')}
      description={t('dispute.admin.description')}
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
              {f === 'open'
                ? t('dispute.status.open')
                : f === 'resolved'
                  ? t('dispute.status.resolved')
                  : t('common.all')}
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
            title={t('dispute.admin.empty.title')}
            hint={
              filter === 'open'
                ? t('dispute.admin.empty.openHint')
                : t('dispute.admin.empty.filterHint')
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
  const { t } = useT()
  const [reply, setReply] = useState('')
  const [busy, setBusy] = useState(false)

  async function handle(resolve: boolean) {
    const text = reply.trim()
    if (!text && !resolve) {
      await alertError({ title: t('dispute.admin.needReply') })
      return
    }
    setBusy(true)
    try {
      await api(`/disputes/${dispute.id}`, {
        method: 'PATCH',
        json: { reply: text || undefined, resolve },
      })
      await toastSuccess(
        resolve
          ? t('dispute.admin.repliedAndResolved')
          : t('dispute.admin.replySaved'),
      )
      setReply('')
      onChanged()
    } catch (e) {
      await alertError({
        title: t('dispute.admin.actionFailed'),
        content: e instanceof ApiError ? e.message : t('dispute.tryAgainLater'),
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
              {t('dispute.netLabel', { n: formatMoney(dispute.net) })}
            </span>
          )}
        </span>
        {dispute.status === 'resolved' ? (
          <Badge variant="success" className="gap-1">
            <CheckCircle2 className="size-3" /> {t('dispute.status.resolved')}
          </Badge>
        ) : (
          <Badge variant="outline">{t('dispute.status.open')}</Badge>
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        {formatDateTime(dispute.createdAt)}
      </p>
      <p className="mt-1 whitespace-pre-wrap">{dispute.message}</p>
      {dispute.adminReply && (
        <div className="mt-2 rounded-md bg-muted/50 p-2 text-muted-foreground">
          <span className="font-medium text-foreground">
            {t('dispute.admin.repliedLabel')}
          </span>
          <span className="whitespace-pre-wrap">{dispute.adminReply}</span>
        </div>
      )}

      <div className="mt-3 space-y-2 border-t pt-3">
        <Textarea
          rows={2}
          placeholder={
            dispute.adminReply
              ? t('dispute.admin.replyEditPlaceholder')
              : t('dispute.admin.replyPlaceholder')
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
            {busy ? t('common.processing') : t('dispute.admin.reply')}
          </Button>
          {dispute.status !== 'resolved' && (
            <Button size="sm" onClick={() => handle(true)} disabled={busy}>
              <CheckCircle2 className="size-4" />{' '}
              {t('dispute.admin.replyAndResolve')}
            </Button>
          )}
        </div>
      </div>
    </li>
  )
}
