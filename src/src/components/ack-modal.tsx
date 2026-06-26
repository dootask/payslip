import { useEffect, useRef, useState } from 'react'
import { api, ApiError } from '#/lib/api'
import { alertError, toastSuccess } from '#/lib/dootask'
import { formatPeriod } from '#/lib/format'
import type { Payslip } from '#/lib/types'
import { ResponsiveModal } from '#/components/responsive-modal'
import { SignaturePad } from '#/components/signature-pad'
import type { SignaturePadHandle } from '#/components/signature-pad'
import { Button } from '#/components/ui/button'
import { Textarea } from '#/components/ui/textarea'
import { Label } from '#/components/ui/label'

/**
 * 签收确认弹层：员工手写签名 + 可选反馈，提交后记录签收时间/反馈/签名。
 * 签名为必填（「手动签字确认」），反馈选填。受控于 payslip（非空即打开）。
 */
export function AckModal({
  payslip,
  onOpenChange,
  onAcked,
}: {
  payslip: Payslip | null
  onOpenChange: (open: boolean) => void
  onAcked: () => void
}) {
  const [feedback, setFeedback] = useState('')
  const [saving, setSaving] = useState(false)
  const padRef = useRef<SignaturePadHandle | null>(null)

  useEffect(() => {
    if (payslip) {
      setFeedback('')
      padRef.current?.clear()
    }
  }, [payslip])

  async function submit() {
    if (!payslip) return
    const signature = padRef.current?.toDataURL() ?? null
    if (!signature) {
      await alertError({ title: '请先手写签名后再确认签收' })
      return
    }
    setSaving(true)
    try {
      await api(`/payslips/${payslip.id}/ack`, {
        method: 'POST',
        json: { feedback: feedback.trim() || null, signature },
      })
      await toastSuccess('已签收')
      onOpenChange(false)
      onAcked()
    } catch (e) {
      await alertError({
        title: '签收失败',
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
      title="确认签收"
      description={
        payslip
          ? `请手写签名确认已收到「${formatPeriod(payslip.period)}」工资条，可一并留下反馈意见。`
          : ''
      }
    >
      <div className="space-y-4">
        <div className="space-y-2">
          <Label>手写签名</Label>
          <SignaturePad ref={padRef} />
        </div>
        <div className="space-y-2">
          <Label htmlFor="ack-feedback">反馈意见（选填）</Label>
          <Textarea
            id="ack-feedback"
            rows={3}
            placeholder="对本月工资条如有疑问或意见，可在此填写…"
            value={feedback}
            onChange={(e) => setFeedback(e.target.value)}
          />
        </div>
        <div className="flex justify-end gap-2 pt-1">
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={saving}
          >
            取消
          </Button>
          <Button type="button" onClick={submit} disabled={saving}>
            {saving ? '提交中…' : '确认签收'}
          </Button>
        </div>
      </div>
    </ResponsiveModal>
  )
}
