import { useEffect, useState } from 'react'
import { api, ApiError } from '#/lib/api'
import { alertError, toastSuccess } from '#/lib/dootask'
import { formatPeriod } from '#/lib/format'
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
      await alertError({ title: '请填写备注内容' })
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
            ? '备注已保存并通知员工'
            : '备注已保存（通知未送达，请检查机器人配置）'
          : '备注已保存',
      )
      onOpenChange(false)
      onSaved()
    } catch (e) {
      await alertError({
        title: '保存失败',
        content: e instanceof ApiError ? e.message : '请稍后重试',
      })
    } finally {
      setSaving(false)
    }
  }

  return (
    <ResponsiveModal
      open={!!payslip}
      onOpenChange={(v) => !v && onOpenChange(false)}
      title="追加备注"
      description={
        payslip
          ? `为「${formatPeriod(payslip.period)}」工资条追加备注，可选择同时通知员工。`
          : ''
      }
    >
      <div className="space-y-4">
        {payslip?.remark && (
          <div className="rounded-md border bg-muted/40 p-2 text-xs whitespace-pre-wrap text-muted-foreground">
            现有备注：{payslip.remark}
          </div>
        )}
        <Textarea
          rows={4}
          placeholder="输入要追加的备注…"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          autoFocus
        />
        <label className="flex items-center gap-2 text-sm select-none">
          <Checkbox
            checked={notify}
            onCheckedChange={(v) => setNotify(v === true)}
          />
          通知员工（机器人私信）
        </label>
        <div className="flex justify-end gap-2 pt-1">
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={saving}
          >
            取消
          </Button>
          <Button type="button" onClick={save} disabled={saving}>
            {saving ? '保存中…' : '保存'}
          </Button>
        </div>
      </div>
    </ResponsiveModal>
  )
}
