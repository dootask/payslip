import { useEffect, useRef } from 'react'
import { useIsDesktop } from '#/hooks/use-media-query'
import { isMicroAppSync, pushBackGuard } from '#/lib/dootask'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '#/components/ui/dialog'
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
} from '#/components/ui/drawer'

/**
 * 响应式弹层：桌面渲染为居中 Dialog，移动端渲染为底部 Drawer。
 * 作为后续各模块「新增/编辑」弹层的统一范式（受控：open + onOpenChange）。
 */
export function ResponsiveModal({
  open,
  onOpenChange,
  title,
  description,
  children,
  className,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: React.ReactNode
  description?: React.ReactNode
  children: React.ReactNode
  className?: string
}) {
  const isDesktop = useIsDesktop()

  // 弹窗打开时拦截 DooTask 返回键：关闭本弹窗而非关闭整个应用。
  // 用 ref 持有最新 onOpenChange，避免其引用变化导致反复注册/注销。
  const onOpenChangeRef = useRef(onOpenChange)
  onOpenChangeRef.current = onOpenChange
  useEffect(() => {
    if (!open) return
    return pushBackGuard(() => onOpenChangeRef.current(false))
  }, [open])

  // 在 DooTask 微前端里：ESC 由主程序转成「返回」事件、经 interceptBack 关闭弹窗即可，
  // 因此要阻止 Radix/Vaul 自身的 ESC 关闭——否则它会同步关掉弹窗并注销拦截器，
  // 等主程序的 BEFORE_CLOSE 异步到达时拦截器已没了，应用被一并关闭（竞态）。
  // 独立模式（无主程序）下不拦截，保留 ESC 关闭弹窗的原生行为。
  const blockNativeEsc = isMicroAppSync()
    ? (e: KeyboardEvent) => e.preventDefault()
    : undefined

  if (isDesktop) {
    return (
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className={className} onEscapeKeyDown={blockNativeEsc}>
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            {description && (
              <DialogDescription>{description}</DialogDescription>
            )}
          </DialogHeader>
          {children}
        </DialogContent>
      </Dialog>
    )
  }

  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent className={className}>
        <DrawerHeader className="text-left">
          <DrawerTitle>{title}</DrawerTitle>
          {description && <DrawerDescription>{description}</DrawerDescription>}
        </DrawerHeader>
        <div className="overflow-y-auto px-4 pb-4">{children}</div>
      </DrawerContent>
    </Drawer>
  )
}
