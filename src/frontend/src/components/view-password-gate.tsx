import { useState } from 'react'
import { Lock } from 'lucide-react'
import { api, ApiError, setViewPassword } from '#/lib/api'
import { alertError } from '#/lib/dootask'
import { useT } from '#/lib/i18n'
import { Button } from '#/components/ui/button'
import { Input } from '#/components/ui/input'
import { Card, CardContent } from '#/components/ui/card'

/**
 * 查看密码门：员工的工资条被脱敏（locked）时展示，输入正确密码后解锁。
 * 校验通过 → 缓存密码（sessionStorage，随请求头透传）→ 回调上层重新拉取真实数据。
 */
export function ViewPasswordGate({ onUnlocked }: { onUnlocked: () => void }) {
  const { t } = useT()
  const [pw, setPw] = useState('')
  const [checking, setChecking] = useState(false)

  async function unlock() {
    const password = pw.trim()
    if (!password) return
    setChecking(true)
    try {
      const res = await api<{ ok: boolean }>('/view-password/verify', {
        method: 'POST',
        json: { password },
      })
      if (!res.ok) {
        await alertError({ title: t('viewpw.gate.wrongTitle'), content: t('viewpw.gate.wrongContent') })
        return
      }
      setViewPassword(password)
      onUnlocked()
    } catch (e) {
      await alertError({
        title: t('viewpw.gate.verifyFailTitle'),
        content: e instanceof ApiError ? e.message : t('viewpw.retryLater'),
      })
    } finally {
      setChecking(false)
    }
  }

  return (
    <Card className="mx-auto max-w-md">
      <CardContent className="flex flex-col items-center gap-4 py-10 text-center">
        <div className="flex size-12 items-center justify-center rounded-full bg-muted">
          <Lock className="size-6 text-muted-foreground" />
        </div>
        <div className="space-y-1">
          <p className="font-medium">{t('viewpw.gate.title')}</p>
          <p className="text-sm text-muted-foreground">
            {t('viewpw.gate.desc')}
          </p>
        </div>
        <div className="flex w-full max-w-xs gap-2">
          <Input
            type="password"
            autoFocus
            placeholder={t('viewpw.gate.placeholder')}
            value={pw}
            onChange={(e) => setPw(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void unlock()
            }}
          />
          <Button onClick={unlock} disabled={checking || !pw.trim()}>
            {checking ? t('viewpw.gate.checking') : t('viewpw.gate.unlock')}
          </Button>
        </div>
      </CardContent>
    </Card>
  )
}
