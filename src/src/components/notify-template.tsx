import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { RotateCcw } from 'lucide-react'
import { api, ApiError } from '#/lib/api'
import { alertError, toastSuccess } from '#/lib/dootask'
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

// 与服务端 lib/notify 一致的「打开入口」尾注，仅用于预览展示（实际发送由服务端拼接）。
const APP_ENTRY = '\n\n👉 [点此查看工资条](/apps/payslip)'

// 预览用样例值（口径同服务端 previewTemplate）。
const SAMPLE: Record<string, string> = {
  nickname: '张三',
  period: formatPeriod('2026-06'),
  gross: formatMoney(1_500_000),
  deduction: formatMoney(230_000),
  net: formatMoney(1_270_000),
  remark: '示例备注',
}

function render(tpl: string): string {
  return (
    tpl.replace(/\{(\w+)\}/g, (m, k: string) => (k in SAMPLE ? SAMPLE[k] : m)) +
    APP_ENTRY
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
          title: '加载模板失败',
          content: e instanceof ApiError ? e.message : '请稍后重试',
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
      await toastSuccess('通知模板已保存')
      onOpenChange(false)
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
      open={open}
      onOpenChange={onOpenChange}
      title="发放通知模板"
      description="工资条发放/重发时私信给员工的文案。支持下方变量占位，发送时自动替换。"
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
                title={`${p.label}（点击插入）`}
                onClick={() => setValue((v) => `${v}{${p.key}}`)}
              >
                {`{${p.key}}`}
              </Badge>
            ))}
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <p className="text-sm font-medium">模板</p>
              <Textarea
                ref={textareaRef}
                value={value}
                onChange={(e) => setValue(e.target.value)}
                className="resize-none overflow-hidden font-mono text-xs"
              />
            </div>
            <div className="space-y-1.5">
              <p className="text-sm font-medium">预览（样例数据）</p>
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
              <RotateCcw className="size-4" /> 恢复默认
            </Button>
            <div className="flex gap-2">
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
        </div>
      )}
    </ResponsiveModal>
  )
}
