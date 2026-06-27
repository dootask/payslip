import { useCallback, useEffect, useState } from 'react'
import { TriangleAlert } from 'lucide-react'
import { api, ApiError } from '#/lib/api'
import { formatDateTime, formatMoney, formatPeriod } from '#/lib/format'
import type { AuditLogEntry, AuditLogPage } from '#/lib/types'
import { ResponsiveModal } from '#/components/responsive-modal'
import { Button } from '#/components/ui/button'
import { Badge } from '#/components/ui/badge'
import { EmptyState, Loading } from '#/components/ui/misc'
import { Alert, AlertDescription } from '#/components/ui/alert'

const PAGE_SIZE = 20

// 审计动作 → 中文标签。未知动作回退原始 action 串。
const ACTION_LABELS: Record<string, string> = {
  'payslip.issue': '发放工资条',
  'payslip.draft': '存为草稿',
  'payslip.schedule': '设置定时发放',
  'payslip.revoke': '撤回工资条',
  'payslip.delete': '删除工资条',
  'payslip.note': '修改备注',
  'payslip.ack-archive': '归档签收凭证',
  'cost.override': '确认超阈值发放',
  'cost.block': '定时超阈值被拦截',
  'batch.commit': '批量发放',
  'batch.revoke': '整批撤回',
  'batch.draft': '整批转草稿',
  'batch.delete': '删除批次',
  'payslip.renotify': '重发通知',
  'dispute.open': '提交异议',
  'dispute.reply': '回复异议',
  'dispute.resolve': '标记异议解决',
  'template.create': '新建模板',
  'template.update': '修改模板',
  'template.delete': '删除模板',
  'settings.cost': '修改成本设置',
  'settings.notify-template': '修改通知模板',
  'settings.view-password': '查看密码设置',
  'backup.create': '生成备份',
  'backup.restore': '还原备份',
  'backup.delete': '删除备份',
}

const TARGET_LABELS: Record<string, string> = {
  payslip: '工资条',
  batch: '批次',
  template: '模板',
  settings: '设置',
  dispute: '异议',
  backup: '备份',
}

// 高危动作标红，便于审计时一眼看到撤回/删除/超阈值放行。
const DESTRUCTIVE = new Set([
  'payslip.delete',
  'payslip.revoke',
  'batch.revoke',
  'batch.delete',
  'cost.override',
  'cost.block',
  'backup.restore',
  'backup.delete',
])

/** 从 detail JSON 提炼一行可读摘要（取关键字段，缺失则不显示）。 */
function summarizeDetail(raw: string | null): string {
  if (!raw) return ''
  let d: Record<string, unknown>
  try {
    d = JSON.parse(raw)
  } catch {
    return ''
  }
  if (!d || typeof d !== 'object') return ''
  const parts: Array<string> = []
  if (typeof d.period === 'string') parts.push(formatPeriod(d.period))
  if (typeof d.net === 'number') parts.push(`实发 ${formatMoney(d.net)}`)
  if (typeof d.fromStatus === 'string' && typeof d.toStatus === 'string')
    parts.push(`${d.fromStatus} → ${d.toStatus}`)
  if (typeof d.name === 'string') parts.push(String(d.name))
  if (typeof d.via === 'string')
    parts.push(
      d.via === 'scheduled' ? '定时自动' : d.via === 'manual' ? '手动' : String(d.via),
    )
  if (typeof d.size === 'number' && d.size > 0)
    parts.push(
      d.size < 1048576
        ? `${(d.size / 1024).toFixed(0)} KB`
        : `${(d.size / 1048576).toFixed(1)} MB`,
    )
  if (typeof d.committed === 'number')
    parts.push(`成功 ${d.committed} 行${d.failed ? `，失败 ${d.failed}` : ''}`)
  if (typeof d.reason === 'string') parts.push(String(d.reason))
  return parts.join(' · ')
}

/**
 * 审计日志查看器（A4 管理界面入口）：管理员可见的工资条管理操作留痕，倒序分页。
 * 后端 GET /api/audit 已附操作人昵称；高危动作标红。
 */
export function AuditLogModal({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const [page, setPage] = useState<AuditLogPage | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [offset, setOffset] = useState(0)

  const load = useCallback(async (off: number) => {
    setError(null)
    try {
      setPage(
        await api<AuditLogPage>(`/audit?limit=${PAGE_SIZE}&offset=${off}`),
      )
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '加载失败')
      setPage(null)
    }
  }, [])

  // 打开时回到首页并加载；关闭时不保留分页状态。
  useEffect(() => {
    if (!open) return
    setOffset(0)
    void load(0)
  }, [open, load])

  const total = page?.total ?? 0
  const from = total === 0 ? 0 : offset + 1
  const to = Math.min(offset + PAGE_SIZE, total)

  function go(nextOffset: number) {
    setOffset(nextOffset)
    void load(nextOffset)
  }

  return (
    <ResponsiveModal
      open={open}
      onOpenChange={onOpenChange}
      title="操作记录"
      description="工资条相关管理操作的审计留痕（仅管理员可见，倒序）。"
      className="sm:max-w-3xl"
    >
      <div className="space-y-3">
        {page === null && !error ? (
          <Loading />
        ) : error ? (
          <Alert variant="destructive">
            <TriangleAlert />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : !page || page.items.length === 0 ? (
          <EmptyState title="暂无操作记录" hint="管理操作发生后会在此留痕。" />
        ) : (
          <>
            <ul className="max-h-[60vh] space-y-2 overflow-auto">
              {page.items.map((e) => (
                <AuditRow key={e.id} entry={e} />
              ))}
            </ul>
            <div className="flex items-center justify-between pt-1 text-sm text-muted-foreground">
              <span className="tabular-nums">
                {from}–{to} / 共 {total} 条
              </span>
              <div className="flex gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={offset <= 0}
                  onClick={() => go(Math.max(offset - PAGE_SIZE, 0))}
                >
                  上一页
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={to >= total}
                  onClick={() => go(offset + PAGE_SIZE)}
                >
                  下一页
                </Button>
              </div>
            </div>
          </>
        )}
      </div>
    </ResponsiveModal>
  )
}

function AuditRow({ entry }: { entry: AuditLogEntry }) {
  const label = ACTION_LABELS[entry.action] ?? entry.action
  const summary = summarizeDetail(entry.detail)
  const target =
    entry.targetType && entry.targetId
      ? `${TARGET_LABELS[entry.targetType] ?? entry.targetType} #${entry.targetId}`
      : ''
  return (
    <li className="rounded-md border p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-2">
          <Badge
            variant={DESTRUCTIVE.has(entry.action) ? 'outline' : 'secondary'}
            className={
              DESTRUCTIVE.has(entry.action)
                ? 'border-destructive text-destructive'
                : undefined
            }
          >
            {label}
          </Badge>
          <span className="font-medium">{entry.actorName || `用户#${entry.actorUserId}`}</span>
          {target && <span className="text-xs text-muted-foreground">{target}</span>}
        </span>
        <span className="text-xs text-muted-foreground tabular-nums">
          {formatDateTime(entry.createdAt)}
        </span>
      </div>
      {summary && (
        <p className="mt-1 whitespace-pre-wrap text-muted-foreground">{summary}</p>
      )}
    </li>
  )
}
