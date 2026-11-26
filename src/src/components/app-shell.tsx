import { createContext, useContext } from 'react'
import { Wallet } from 'lucide-react'
import { useDooTask } from '#/lib/dootask'
import type { DooTaskState } from '#/lib/dootask'
import { Toaster } from '#/components/ui/sonner'
import { useT } from '#/lib/i18n'

// 握手状态通过 context 下发，避免页面重复握手。
const DooTaskContext = createContext<DooTaskState>({
  status: 'loading',
  user: null,
})

export function useDooTaskState(): DooTaskState {
  return useContext(DooTaskContext)
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const state = useDooTask()
  const { t } = useT()

  return (
    <DooTaskContext.Provider value={state}>
      <div className="min-h-screen">
        {/* 顶栏和胶囊同一条中线，上下留白相等；左右边距跟着胶囊走（styles.css 的 .app-header-bar）。 */}
        <header className="sticky top-0 z-40 bg-canvas pt-[var(--capsule-top)] pb-[calc(var(--capsule-top)_-_var(--safe-area-top))]">
          <div className="app-header-bar mx-auto flex min-h-[var(--capsule-height)] max-w-3xl items-center gap-2">
            <Wallet className="size-5 shrink-0 text-primary" />
            <span className="shrink-0 text-sm font-semibold">
              {t('common.appName')}
            </span>
          </div>
        </header>
        {/* 正文左右边距 = 胶囊离右边的距离；底部让出安全区 */}
        <main className="mx-auto max-w-3xl px-[var(--capsule-right)] pt-2 pb-[calc(1.5rem+var(--safe-area-bottom))]">
          {children}
        </main>
        {/* 全局 toast 出口：lib/dootask 在独立模式下回退到 sonner。 */}
        <Toaster />
      </div>
    </DooTaskContext.Provider>
  )
}
