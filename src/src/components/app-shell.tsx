import { createContext, useContext } from 'react'
import { Wallet } from 'lucide-react'
import { useDooTask } from '#/lib/dootask'
import type { DooTaskState } from '#/lib/dootask'
import { Toaster } from '#/components/ui/sonner'
import { useT } from '#/lib/i18n'

// 握手状态通过 context 下发，避免页面再次重复 appReady()。
const DooTaskContext = createContext<DooTaskState>({
  status: 'loading',
  user: null,
  token: null,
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
        {/* 顶栏：pt 让出顶部安全区（刘海/状态栏）。右上角不放内容，天然留给主程序的悬浮胶囊
            （返回/更多，固定在 iframe 右上角）。 */}
        <header className="sticky top-0 z-40 border-b bg-background/80 pt-[var(--safe-top)] backdrop-blur">
          <div className="mx-auto flex h-14 max-w-3xl items-center gap-2 px-4">
            <Wallet className="size-5 shrink-0 text-sky-500" />
            <span className="shrink-0 text-sm font-semibold">
              {t('common.appName')}
            </span>
          </div>
        </header>
        <main className="mx-auto max-w-3xl px-4 pt-6 pb-[calc(1.5rem+var(--safe-bottom))]">
          {children}
        </main>
        {/* 全局 toast 出口：lib/dootask 在独立模式下回退到 sonner。 */}
        <Toaster />
      </div>
    </DooTaskContext.Provider>
  )
}
