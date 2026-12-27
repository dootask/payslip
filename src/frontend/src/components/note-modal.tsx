import { useEffect, useState } from 'react'
import { api, ApiError } from '#/lib/api'
import { alertError, toastSuccess } from '#/lib/dootask'
import { formatPeriod } from '#/lib/format'
import { useT } from '#/lib/i18n'
import type { Payslip } from '#/lib/types'
import { ResponsiveModal } from '#/components/responsive-modal'
import { Button } from '#/components/ui/button'
import { Textarea } from '#/components/ui/textarea'
import { Checkbox } from '#/components/ui/checkbox'

/**
 * 备注弹层：管理员给某条工资条追加备注，并可选「通知员工」（走机器人私信）。
 * 追加到原备注末尾（保留历史）。
 */
export function RemarkNoteModal({
  payslip,
  onOpenChange,
  onSaved,
}: {
  payslip: Payslip | null
  onOpenChange: (open: boolean) => void
  onSaved: () => void
}) {
  const { t } = useT()
  const [note, setNote] = useState('')
  const [notify, setNotify] = useState(true)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (payslip) {
      setNote('')
      setNotify(true)
    }
  }, [payslip])

  async function save() {
    if (!payslip) return
    const text = note.trim()
    if (!text) {
      await alertError({ title: t('lists.note.required') })
      return
    }
    setSaving(true)
    try {
      const res = await api<{ notified: boolean | null }>(
        `/payslips/${payslip.id}/note`,
        { method: 'POST', json: { remark: text, append: true, notify } },
      )
      await toastSuccess(
        notify
          ? res.notified
            ? t('lists.note.savedNotified')
            : t('lists.note.savedNotifyFailed')
          : t('lists.note.saved'),
      )
      onOpenChange(false)
      onSaved()
    } catch (e) {
      await alertError({
        title: t('lists.note.saveFailed'),
        content: e instanceof ApiError ? e.message : t('lists.retryLater'),
      })
    } finally {
      setSaving(false)
    }
  }

  return (
    <ResponsiveModal
      open={!!payslip}
      onOpenChange={(v) => !v && onOpenChange(false)}
      title={t('lists.note.title')}
      description={
        payslip
          ? t('lists.note.desc', { period: formatPeriod(payslip.period) })
          : ''
      }
    >
      <div className="space-y-4">
        {payslip?.remark && (
          <div className="rounded-md border bg-muted/40 p-2 text-xs whitespace-pre-wrap text-muted-foreground">
            {t('lists.note.existing')}
            {payslip.remark}
          </div>
        )}
        <Textarea
          rows={4}
          placeholder={t('lists.note.placeholder')}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          autoFocus
        />
        <label className="flex items-center gap-2 text-sm select-none">
          <Checkbox
            checked={notify}
            onCheckedChange={(v) => setNotify(v === true)}
          />
          {t('lists.note.notify')}
        </label>
        <div className="flex justify-end gap-2 pt-1">
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={saving}
          >
            {t('common.cancel')}
          </Button>
          <Button type="button" onClick={save} disabled={saving}>
            {saving ? t('common.saving') : t('common.save')}
          </Button>
        </div>
      </div>
    </ResponsiveModal>
  )
}
