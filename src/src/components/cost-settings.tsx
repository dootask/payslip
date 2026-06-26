import { useEffect, useState } from 'react'
import { api, ApiError } from '#/lib/api'
import { alertError, toastSuccess } from '#/lib/dootask'
import { centsToYuan, yuanToCents } from '#/lib/format'
import type { CostConfig } from '#/lib/cost'
import { ResponsiveModal } from '#/components/responsive-modal'
import { Button } from '#/components/ui/button'
import { Input } from '#/components/ui/input'
import { Label } from '#/components/ui/label'
import { Loading } from '#/components/ui/misc'

/**
 * 看板与导出设置（管理员）：
 *  - 人力成本预警阈值：月总成本（应发合计）上限、单人月实发上限。留空=停用该项。
 *  - 企业抬头：用于发薪凭证 / 薪资证明的公司名称（留空回落占位「【公司名称】」）。
 * 阈值以「元」录入、提交前转「分」。超阈值会在看板与发放后以红色提示。
 */
export function CostSettingsModal({
  open,
  onOpenChange,
  onSaved,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onSaved?: () => void
}) {
  const [loaded, setLoaded] = useState(false)
  const [total, setTotal] = useState('') // 元
  const [perPerson, setPerPerson] = useState('') // 元
  const [company, setCompany] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!open) return
    setLoaded(false)
    api<CostConfig>('/settings/cost')
      .then((c) => {
        setTotal(c.monthlyTotalCents != null ? String(centsToYuan(c.monthlyTotalCents)) : '')
        setPerPerson(
          c.perPersonNetCents != null ? String(centsToYuan(c.perPersonNetCents)) : '',
        )
        setCompany(c.companyName || '')
      })
      .catch(() => {})
      .finally(() => setLoaded(true))
  }, [open])

  async function save() {
    const t = total.trim()
    const pp = perPerson.trim()
    if (t && !(Number(t) >= 0)) {
      await alertError({ title: '月总成本上限无效' })
      return
    }
    if (pp && !(Number(pp) >= 0)) {
      await alertError({ title: '单人实发上限无效' })
      return
    }
    setSaving(true)
    try {
      await api('/settings/cost', {
        method: 'PUT',
        json: {
          monthlyTotalCents: t ? yuanToCents(t) : null,
          perPersonNetCents: pp ? yuanToCents(pp) : null,
          companyName: company.trim() || null,
        },
      })
      await toastSuccess('已保存')
      onSaved?.()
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
      title="看板与导出设置"
      description="设置人力成本预警阈值与企业抬头。阈值留空表示不启用该项预警。"
    >
      {!loaded ? (
        <Loading />
      ) : (
        <div className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="cs-total">月总成本上限（元）</Label>
            <Input
              id="cs-total"
              type="number"
              min={0}
              step="0.01"
              inputMode="decimal"
              placeholder="留空=不预警，按当月应发合计判断"
              value={total}
              onChange={(e) => setTotal(e.target.value)}
            />
            <p className="text-xs text-muted-foreground">
              口径：当月「应发合计」超过此值即预警。
            </p>
          </div>
          <div className="space-y-2">
            <Label htmlFor="cs-pp">单人月实发上限（元）</Label>
            <Input
              id="cs-pp"
              type="number"
              min={0}
              step="0.01"
              inputMode="decimal"
              placeholder="留空=不预警，按单人当月实发合计判断"
              value={perPerson}
              onChange={(e) => setPerPerson(e.target.value)}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="cs-company">企业抬头</Label>
            <Input
              id="cs-company"
              placeholder="用于发薪凭证 / 薪资证明，留空显示占位"
              maxLength={100}
              value={company}
              onChange={(e) => setCompany(e.target.value)}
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
            <Button type="button" onClick={save} disabled={saving}>
              {saving ? '保存中…' : '保存'}
            </Button>
          </div>
        </div>
      )}
    </ResponsiveModal>
  )
}
