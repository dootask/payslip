import { useMemo } from 'react'
import { cn } from '#/lib/utils'
import { watermarkSvgDataUrl, watermarkText } from '#/lib/watermark'
import type { WatermarkOptions } from '#/lib/watermark'

/**
 * 平铺水印覆盖层：覆盖在 `relative` 父容器之上，不拦截点击（pointer-events:none）。
 * 内容为「机密 · 姓名 · 日期」，CSS 平铺。与 PDF 导出共享 lib/watermark 的瓦片生成。
 */
export function Watermark({
  name,
  date,
  className,
  options,
}: {
  name: string
  date?: string
  className?: string
  options?: WatermarkOptions
}) {
  const url = useMemo(
    () => watermarkSvgDataUrl(watermarkText(name, date), options),
    [name, date, options],
  )
  return (
    <div
      aria-hidden
      className={cn(
        'pointer-events-none absolute inset-0 z-10 select-none',
        className,
      )}
      style={{
        backgroundImage: `url("${url}")`,
        backgroundRepeat: 'repeat',
      }}
    />
  )
}
