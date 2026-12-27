import { useCallback, useEffect, useState } from 'react'
import { CheckCircle2, MessageCircleWarning, TriangleAlert } from 'lucide-react'
import { api, ApiError } from '#/lib/api'
import { alertError, toastSuccess } from '#/lib/dootask'
import { formatDateTime, formatPeriod } from '#/lib/format'
import type { Payslip, PayslipDispute } from '#/lib/types'
import { ResponsiveModal } from '#/components/responsive-modal'
import { Button } from '#/components/ui/button'
import { Badge } from '#/components/ui/badge'
import { Textarea } from '#/components/ui/textarea'
import { Loading } from '#/components/ui/misc'
import { Alert, AlertDescription } from '#/components/ui/alert'
import { useT } from '#/lib/i18n'

/**
 * 员工异议弹层（B4）：员工对自己「已发放」的工资条提出疑问（个税/社保算错等），独立于一次性签收，可多次提交。
 * 能看到自己历次异议及管理员回复 / 解决状态。
 */
export function DisputeModal({
  payslip,
  onOpenChange,
}: {
  payslip: Payslip | null
  onOpenChange: (open: boolean) => void
}) {
  const { t } = useT()
  const [list, setList] = useState<Array<PayslipDispute> | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState('')
  const [saving, setSaving] = useState(false)

  const load = useCallback(async (id: number) => {
    setError(null)
    try {
      setList(await api<Array<PayslipDispute>>(`/payslips/${id}/disputes`))
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t('dispute.loadFailed'))
      setList([])
    }
  }, [t])

  useEffect(() => {
    if (!payslip) return
    setMessage('')
    setList(null)
    void load(payslip.id)
  }, [payslip, load])

  async function submit() {
    if (!payslip) return
    const text = message.trim()
    if (!text) {
      await alertError({ title: t('dispute.modal.needMessage') })
      return
    }
    setSaving(true)
    try {
      await api(`/payslips/${payslip.id}/disputes`, {
        method: 'POST',
        json: { message: text },
      })
      await toastSuccess(t('dispute.modal.submitted'))
      setMessage('')
      await load(payslip.id)
    } catch (e) {
      await alertError({
        title: t('dispute.modal.submitFailed'),
        content: e instanceof ApiError ? e.message : t('dispute.tryAgainLater'),
      })
    } finally {
      setSaving(false)
    }
  }

  return (
    <ResponsiveModal
      open={!!payslip}
      onOpenChange={(v) => !v && onOpenChange(false)}
      title={t('dispute.modal.title')}
      description={
        payslip
          ? t('dispute.modal.description', {
              period: formatPeriod(payslip.period),
            })
          : ''
      }
    >
      <div className="space-y-4">
        <div className="space-y-2">
          <Textarea
            rows={3}
            placeholder={t('dispute.modal.placeholder')}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
          />
          <div className="flex justify-end">
            <Button type="button" onClick={submit} disabled={saving}>
              <MessageCircleWarning className="size-4" />
              {saving ? t('common.submitting') : t('dispute.modal.submit')}
            </Button>
          </div>
        </div>

        <div className="border-t pt-3">
          <p className="mb-2 text-sm font-medium">
            {t('dispute.modal.historyTitle')}
          </p>
          {list === null ? (
            <Loading />
          ) : error ? (
            <Alert variant="destructive">
              <TriangleAlert />
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : list.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {t('dispute.modal.empty')}
            </p>
          ) : (
            <ul className="max-h-[40vh] space-y-3 overflow-auto">
              {list.map((d) => (
                <li key={d.id} className="rounded-md border p-3 text-sm">
                  <div className="mb-1 flex items-center justify-between gap-2">
                    <span className="text-xs text-muted-foreground">
                      {formatDateTime(d.createdAt)}
                    </span>
                    {d.status === 'resolved' ? (
                      <Badge variant="success" className="gap-1">
                        <CheckCircle2 className="size-3" />{' '}
                        {t('dispute.status.resolved')}
                      </Badge>
                    ) : (
                      <Badge variant="outline">{t('dispute.status.open')}</Badge>
                    )}
                  </div>
                  <p className="whitespace-pre-wrap">{d.message}</p>
                  {d.adminReply && (
                    <div className="mt-2 rounded-md bg-muted/50 p-2 text-muted-foreground">
                      <span className="font-medium text-foreground">
                        {t('dispute.modal.adminReplyLabel')}
                      </span>
                      <span className="whitespace-pre-wrap">{d.adminReply}</span>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </ResponsiveModal>
  )
}
