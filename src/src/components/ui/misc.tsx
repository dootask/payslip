import { Loader2 } from 'lucide-react'
import { cn } from '#/lib/utils'
import { useT } from '#/lib/i18n'

export function PageHeader({
  title,
  description,
  action,
}: {
  title: React.ReactNode
  description?: React.ReactNode
  action?: React.ReactNode
}) {
  return (
    <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
      <div>
        <h1 className="text-lg font-semibold">{title}</h1>
        {description && (
          <p className="mt-0.5 text-sm text-text-2">{description}</p>
        )}
      </div>
      {action}
    </div>
  )
}

export function Spinner({ className }: { className?: string }) {
  return (
    <Loader2 className={cn('size-4 animate-spin text-text-3', className)} />
  )
}

export function Loading({ label }: { label?: string }) {
  const { t } = useT()
  return (
    <div className="flex items-center gap-2 py-10 text-sm text-text-3">
      <Spinner /> {label ?? t('common.loading')}
    </div>
  )
}

export function EmptyState({
  title,
  hint,
  action,
}: {
  title: string
  hint?: string
  action?: React.ReactNode
}) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 rounded-2xl bg-card py-12 text-center">
      <p className="text-sm font-medium text-text-2">{title}</p>
      {hint && <p className="text-xs text-text-3">{hint}</p>}
      {action}
    </div>
  )
}
