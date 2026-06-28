import { useEffect, useState } from 'react'
import { api, ApiError } from '#/lib/api'
import { useT } from '#/lib/i18n'
import { ResponsiveModal } from '#/components/responsive-modal'
import { Loading } from '#/components/ui/misc'

/**
 * 签名查看弹层：按 payslipId 拉取并展示手写签名图（本人/管理员）。
 * 受控于 payslipId（非空即打开）。
 */
export function SignatureViewModal({
  payslipId,
  onOpenChange,
}: {
  payslipId: number | null
  onOpenChange: (open: boolean) => void
}) {
  const { t } = useT()
  const [signature, setSignature] = useState<string | null | undefined>(
    undefined,
  )
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (payslipId == null) return
    setSignature(undefined)
    setError(null)
    let cancelled = false
    api<{ signature: string | null }>(`/payslips/${payslipId}/signature`)
      .then((res) => {
        if (!cancelled) setSignature(res.signature)
      })
      .catch((e) => {
        if (!cancelled)
          setError(e instanceof ApiError ? e.message : t('ack.loadFailed'))
      })
    return () => {
      cancelled = true
    }
  }, [payslipId])

  return (
    <ResponsiveModal
      open={payslipId != null}
      onOpenChange={(v) => !v && onOpenChange(false)}
      title={t('ack.view.title')}
      description={t('ack.view.desc')}
    >
      <div className="flex min-h-32 items-center justify-center rounded-md border bg-white p-3">
        {error ? (
          <span className="text-sm text-destructive">{error}</span>
        ) : signature === undefined ? (
          <Loading />
        ) : signature ? (
          <img
            src={signature}
            alt={t('ack.view.title')}
            className="max-h-64 w-auto object-contain"
          />
        ) : (
          <span className="text-sm text-muted-foreground">{t('ack.view.empty')}</span>
        )}
      </div>
    </ResponsiveModal>
  )
}
