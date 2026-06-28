import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { RotateCcw } from 'lucide-react'
import { api, ApiError } from '#/lib/api'
import { alertError, toastSuccess } from '#/lib/dootask'
import { t as tt, useT } from '#/lib/i18n'
import { formatMoney, formatPeriod } from '#/lib/format'
import { ResponsiveModal } from '#/components/responsive-modal'
import { Button } from '#/components/ui/button'
import { Textarea } from '#/components/ui/textarea'
import { Badge } from '#/components/ui/badge'
import { Loading } from '#/components/ui/misc'

interface Placeholder {
  key: string
  label: string
}
interface TemplateResp {
  template: string
  defaultTemplate: string
  placeholders: Array<Placeholder>
}

// 预览用样例值（口径同服务端 previewTemplate）。渲染期取词，随语言切换。
function sampleValues(): Record<string, string> {
  return {
    nickname: tt('template.sampleNickname'),
    period: formatPeriod('2026-06'),
    gross: formatMoney(1_500_000),
    deduction: formatMoney(230_000),
    net: formatMoney(1_270_000),
    remark: tt('template.sampleRemark'),
  }
}

function render(tpl: string): string {
  // 与服务端 lib/notify 一致的「打开入口」尾注，仅用于预览展示（实际发送由服务端拼接）。
  const sample = sampleValues()
  return (
    tpl.replace(/\{(\w+)\}/g, (m, k: string) =>
      k in sample ? sample[k] : m,
    ) + tt('template.previewEntry')
  )
}

/** 发放通知文案模板编辑弹层：左编辑、右实时预览，可重置为默认。 */
export function NotifyTemplateModal({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const { t } = useT()
  const [data, setData] = useState<TemplateResp | null>(null)
  const [value, setValue] = useState('')
  const [saving, setSaving] = useState(false)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const previewRef = useRef<HTMLDivElement>(null)

  // 让模板输入框与预览卡片随内容自动等高：取两者内容高度的较大值，两边同步。
  useLayoutEffect(() => {
    const ta = textareaRef.current
    const pv = previewRef.current
    if (!ta || !pv) return
    ta.style.height = 'auto'
    pv.style.height = 'auto'
    const h = Math.max(ta.scrollHeight, pv.scrollHeight, 240)
    ta.style.height = `${h}px`
    pv.style.height = `${h}px`
  }, [value, data])

  useEffect(() => {
    if (!open) return
    setData(null)
    api<TemplateResp>('/settings/notify-template')
      .then((res) => {
        setData(res)
        setValue(res.template)
      })
      .catch(async (e) => {
        await alertError({
          title: t('template.notifyLoadFailed'),
          content: e instanceof ApiError ? e.message : t('template.retryLater'),
        })
        onOpenChange(false)
      })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  async function save() {
    setSaving(true)
    try {
      const res = await api<{ template: string }>('/settings/notify-template', {
        method: 'PUT',
        json: { template: value },
      })
      setValue(res.template)
      await toastSuccess(t('template.notifySaved'))
      onOpenChange(false)
    } catch (e) {
      await alertError({
        title: t('template.notifySaveFailed'),
        content: e instanceof ApiError ? e.message : t('template.retryLater'),
      })
    } finally {
      setSaving(false)
    }
  }

  return (
    <ResponsiveModal
      open={open}
      onOpenChange={onOpenChange}
      title={t('template.notifyTitle')}
      description={t('template.notifyDesc')}
      className="sm:max-w-3xl"
    >
      {data === null ? (
        <Loading />
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-1.5">
            {data.placeholders.map((p) => (
              <Badge
                key={p.key}
                variant="secondary"
                className="cursor-pointer font-mono"
                title={t('template.placeholderInsertHint', { label: p.label })}
                onClick={() => setValue((v) => `${v}{${p.key}}`)}
              >
                {`{${p.key}}`}
              </Badge>
            ))}
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <p className="text-sm font-medium">{t('template.tplLabel')}</p>
              <Textarea
                ref={textareaRef}
                value={value}
                onChange={(e) => setValue(e.target.value)}
                className="resize-none overflow-hidden font-mono text-xs"
              />
            </div>
            <div className="space-y-1.5">
              <p className="text-sm font-medium">
                {t('template.previewLabel')}
              </p>
              <div
                ref={previewRef}
                className="overflow-auto rounded-md border bg-muted/40 p-3 text-sm whitespace-pre-wrap"
              >
                {render(value)}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setValue(data.defaultTemplate)}
              disabled={saving}
            >
              <RotateCcw className="size-4" /> {t('template.restoreDefault')}
            </Button>
            <div className="flex gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => onOpenChange(false)}
                disabled={saving}
              >
                {tt('common.cancel')}
              </Button>
              <Button type="button" onClick={save} disabled={saving}>
                {saving ? tt('common.saving') : tt('common.save')}
              </Button>
            </div>
          </div>
        </div>
      )}
    </ResponsiveModal>
  )
}
