import { useEffect, useState } from 'react'
import { Info } from 'lucide-react'
import { api, ApiError } from '#/lib/api'
import { alertError, confirm, toastSuccess } from '#/lib/dootask'
import { ResponsiveModal } from '#/components/responsive-modal'
import { Button } from '#/components/ui/button'
import { Input } from '#/components/ui/input'
import { Label } from '#/components/ui/label'
import { Loading } from '#/components/ui/misc'
import { Alert, AlertDescription } from '#/components/ui/alert'

/**
 * 查看密码设置弹层（管理员）：设置/重置/清除「全局查看密码」。
 * 员工首次查看金额前需输入该密码校验通过。密码以哈希存储，这里只显示「是否已启用」。
 */
export function ViewPasswordModal({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const [configured, setConfigured] = useState<boolean | null>(null)
  const [pw, setPw] = useState('')
  const [pw2, setPw2] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!open) return
    setPw('')
    setPw2('')
    setConfigured(null)
    api<{ configured: boolean }>('/view-password')
      .then((r) => setConfigured(r.configured))
      .catch(() => setConfigured(false))
  }, [open])

  async function save() {
    const a = pw.trim()
    if (a.length < 4) {
      await alertError({ title: '密码至少 4 位' })
      return
    }
    if (a !== pw2.trim()) {
      await alertError({ title: '两次输入的密码不一致' })
      return
    }
    setSaving(true)
    try {
      const r = await api<{ configured: boolean }>('/view-password', {
        method: 'PUT',
        json: { password: a },
      })
      setConfigured(r.configured)
      await toastSuccess(configured ? '查看密码已重置' : '查看密码已启用')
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

  async function disable() {
    const yes = await confirm({
      title: '停用查看密码',
      content: '停用后所有员工无需密码即可查看工资条金额，确定吗？',
    })
    if (!yes) return
    setSaving(true)
    try {
      await api('/view-password', { method: 'PUT', json: { password: '' } })
      setConfigured(false)
      await toastSuccess('已停用查看密码')
      onOpenChange(false)
    } catch (e) {
      await alertError({
        title: '操作失败',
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
      title="查看密码"
      description="设置全局查看密码后，员工首次查看工资条金额需先输入密码。密码以哈希存储，不可找回，忘记请直接重置。"
    >
      {configured === null ? (
        <Loading />
      ) : (
        <div className="space-y-4">
          <Alert>
            <Info />
            <AlertDescription>
              当前状态：
              {configured ? (
                <span className="font-medium text-foreground">已启用</span>
              ) : (
                <span className="font-medium text-foreground">未启用</span>
              )}
            </AlertDescription>
          </Alert>
          <div className="space-y-2">
            <Label htmlFor="vp-pw">
              {configured ? '设置新密码' : '查看密码'}
            </Label>
            <Input
              id="vp-pw"
              type="password"
              autoComplete="new-password"
              placeholder="至少 4 位"
              value={pw}
              onChange={(e) => setPw(e.target.value)}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="vp-pw2">确认密码</Label>
            <Input
              id="vp-pw2"
              type="password"
              autoComplete="new-password"
              placeholder="再次输入"
              value={pw2}
              onChange={(e) => setPw2(e.target.value)}
            />
          </div>
          <div className="flex justify-between gap-2 pt-1">
            {configured ? (
              <Button
                type="button"
                variant="ghost"
                className="text-destructive hover:text-destructive"
                onClick={disable}
                disabled={saving}
              >
                停用密码
              </Button>
            ) : (
              <span />
            )}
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
                {saving ? '保存中…' : configured ? '重置密码' : '启用密码'}
              </Button>
            </div>
          </div>
        </div>
      )}
    </ResponsiveModal>
  )
}
