import { useCallback, useEffect, useState } from 'react'
import {
  Download,
  HardDriveDownload,
  RotateCcw,
  Trash2,
  TriangleAlert,
} from 'lucide-react'
import { api, ApiError, apiBlob } from '#/lib/api'
import { triggerDownload } from '#/lib/download'
import { alertError, confirm, toastSuccess } from '#/lib/dootask'
import { formatDateTime } from '#/lib/format'
import { ResponsiveModal } from '#/components/responsive-modal'
import { Button } from '#/components/ui/button'
import { EmptyState, Loading } from '#/components/ui/misc'
import { Alert, AlertDescription } from '#/components/ui/alert'

interface BackupEntry {
  name: string
  size: number
  createdAt: string
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / (1024 * 1024)).toFixed(1)} MB`
}

/**
 * 数据备份管理（管理员）：一键备份整库（含手写签名/异议/审计/设置）、下载到本地、还原、删除。
 * 备份文件存于数据卷内 data/backups/，每日自动备份保留最近 7 份；
 * 务必定期「下载」到卷外，否则数据卷损坏时备份会一起丢失。
 */
export function BackupModal({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const [items, setItems] = useState<Array<BackupEntry> | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [working, setWorking] = useState<string | null>(null)

  const load = useCallback(async () => {
    setError(null)
    try {
      const res = await api<{ items: Array<BackupEntry> }>('/backups')
      setItems(res.items)
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '加载失败')
      setItems(null)
    }
  }, [])

  useEffect(() => {
    if (!open) return
    setItems(null)
    void load()
  }, [open, load])

  async function handleBackup() {
    setWorking('backup')
    try {
      await api('/backups', { method: 'POST' })
      await load()
      await toastSuccess('备份已生成')
    } catch (e) {
      await alertError({
        title: '备份失败',
        content: e instanceof ApiError ? e.message : '请稍后重试',
      })
    } finally {
      setWorking(null)
    }
  }

  async function handleDownload(name: string) {
    setWorking(`dl:${name}`)
    try {
      const blob = await apiBlob(`/backups/${encodeURIComponent(name)}`)
      triggerDownload(blob, name)
    } catch (e) {
      await alertError({
        title: '下载失败',
        content: e instanceof ApiError ? e.message : '请稍后重试',
      })
    } finally {
      setWorking(null)
    }
  }

  async function handleRestore(name: string) {
    const okGo = await confirm({
      title: '用此备份还原？',
      content: `将用「${name}」覆盖当前数据库，现有工资条 / 签名 / 异议 / 设置会被整体替换为该备份时间点的状态，且不可恢复。确定继续？`,
    })
    if (!okGo) return
    setWorking(`restore:${name}`)
    try {
      await api(`/backups/${encodeURIComponent(name)}`, { method: 'POST' })
      await toastSuccess('已还原，请刷新页面查看还原后的数据')
    } catch (e) {
      await alertError({
        title: '还原失败',
        content: e instanceof ApiError ? e.message : '请稍后重试',
      })
    } finally {
      setWorking(null)
    }
  }

  async function handleDelete(name: string) {
    const okGo = await confirm({
      title: '删除备份？',
      content: `确定删除备份「${name}」？此操作不可恢复。`,
    })
    if (!okGo) return
    setWorking(`del:${name}`)
    try {
      await api(`/backups/${encodeURIComponent(name)}`, { method: 'DELETE' })
      await load()
      await toastSuccess('备份已删除')
    } catch (e) {
      await alertError({
        title: '删除失败',
        content: e instanceof ApiError ? e.message : '请稍后重试',
      })
    } finally {
      setWorking(null)
    }
  }

  return (
    <ResponsiveModal
      open={open}
      onOpenChange={onOpenChange}
      title="数据备份"
      description="备份整库（含手写签名、异议、审计与设置）。每天自动备份一次并保留最近 7 份。"
      className="sm:max-w-2xl"
    >
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-muted-foreground">
            备份存于服务器数据卷内，请定期「下载」到本地——卷损坏时才能据此恢复。
          </p>
          <Button
            size="sm"
            onClick={handleBackup}
            disabled={working === 'backup'}
          >
            <HardDriveDownload className="size-4" />
            {working === 'backup' ? '备份中…' : '立即备份'}
          </Button>
        </div>

        {items === null && !error ? (
          <Loading />
        ) : error ? (
          <Alert variant="destructive">
            <TriangleAlert />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : !items || items.length === 0 ? (
          <EmptyState
            title="暂无备份"
            hint="点击「立即备份」生成第一份，或等每日自动备份。"
          />
        ) : (
          <ul className="max-h-[55vh] divide-y overflow-auto rounded-md border">
            {items.map((b) => {
              const busy =
                working === `restore:${b.name}` ||
                working === `del:${b.name}` ||
                working === `dl:${b.name}`
              return (
                <li
                  key={b.name}
                  className="flex flex-wrap items-center gap-3 px-3 py-2.5"
                >
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-mono text-sm font-medium">
                      {b.name}
                    </p>
                    <p className="text-xs text-muted-foreground tabular-nums">
                      {formatDateTime(b.createdAt)} · {formatBytes(b.size)}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => handleDownload(b.name)}
                      disabled={busy}
                    >
                      <Download className="size-4" />
                      下载
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => handleRestore(b.name)}
                      disabled={busy}
                    >
                      <RotateCcw className="size-4" />
                      还原
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="text-destructive hover:text-destructive"
                      onClick={() => handleDelete(b.name)}
                      disabled={busy}
                    >
                      <Trash2 className="size-4" />
                      删除
                    </Button>
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </div>
    </ResponsiveModal>
  )
}
