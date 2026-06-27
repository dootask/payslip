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
  const [list, setList] = useState<Array<PayslipDispute> | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState('')
  const [saving, setSaving] = useState(false)

  const load = useCallback(async (id: number) => {
    setError(null)
    try {
      setList(await api<Array<PayslipDispute>>(`/payslips/${id}/disputes`))
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '加载失败')
      setList([])
    }
  }, [])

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
      await alertError({ title: '请填写异议内容' })
      return
    }
    setSaving(true)
    try {
      await api(`/payslips/${payslip.id}/disputes`, {
        method: 'POST',
        json: { message: text },
      })
      await toastSuccess('异议已提交，管理员处理后可在此查看回复')
      setMessage('')
      await load(payslip.id)
    } catch (e) {
      await alertError({
        title: '提交失败',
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
      title="有疑问 / 提异议"
      description={
        payslip
          ? `对「${formatPeriod(payslip.period)}」工资条有疑问？在此提交，管理员会回复处理。`
          : ''
      }
    >
      <div className="space-y-4">
        <div className="space-y-2">
          <Textarea
            rows={3}
            placeholder="例如：个税扣除金额与实际不符，请核对…"
            value={message}
            onChange={(e) => setMessage(e.target.value)}
          />
          <div className="flex justify-end">
            <Button type="button" onClick={submit} disabled={saving}>
              <MessageCircleWarning className="size-4" />
              {saving ? '提交中…' : '提交异议'}
            </Button>
          </div>
        </div>

        <div className="border-t pt-3">
          <p className="mb-2 text-sm font-medium">我的异议记录</p>
          {list === null ? (
            <Loading />
          ) : error ? (
            <Alert variant="destructive">
              <TriangleAlert />
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : list.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              暂无异议记录。提交后会显示在这里。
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
                        <CheckCircle2 className="size-3" /> 已解决
                      </Badge>
                    ) : (
                      <Badge variant="outline">待处理</Badge>
                    )}
                  </div>
                  <p className="whitespace-pre-wrap">{d.message}</p>
                  {d.adminReply && (
                    <div className="mt-2 rounded-md bg-muted/50 p-2 text-muted-foreground">
                      <span className="font-medium text-foreground">
                        管理员回复：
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
