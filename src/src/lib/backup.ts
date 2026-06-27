// 数据备份/还原：备份产物是数据库一致性快照（单个 .db 文件）。
// 工资条的全部数据——含员工手写签名（payslips.signature / payslip_ack_archive.signature 的 base64 PNG）、
// 异议、审计日志、系统设置——都存在这一个 SQLite 库里，故备份这个文件即覆盖全部，无独立附件目录。
// （CRM 样板还要打包 uploads 目录；本插件没有上传文件，据此裁剪为纯 .db 快照、不引 zip 依赖。）
// 仅管理员可用（鉴权在 API 层做）。手动与每日自动备份共用此目录，保留最近 KEEP 份、超出删旧。

import {
  closeSync,
  copyFileSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  rmSync,
  statSync,
} from 'node:fs'
import { resolve } from 'node:path'
import { audit } from '#/lib/audit'
import { closeDb, dataDir, dbFilePath, getDb } from '#/lib/db'

export interface BackupEntry {
  name: string
  size: number
  createdAt: string // ISO，取文件修改时间
}

// 保留份数：每次生成备份后只留最近 N 份，更旧的按时间删除（手动 + 每日自动共用此上限）。
const KEEP = 7

// 仅允许我们自己生成的备份文件名，杜绝路径穿越：payslip-YYYYMMDD-HHMMSS[-N].db
// 末尾可选 -N 是同一秒撞名时补的后缀。
const NAME_RE = /^payslip-\d{8}-\d{6}(-\d+)?\.db$/

function backupDir(): string {
  return resolve(dataDir(), 'backups')
}

/** 校验并解析备份文件绝对路径；非法文件名或不存在返回 null。 */
export function resolveBackupPath(name: string): string | null {
  // NAME_RE 已限定为无斜杠、无 .. 的固定格式，不存在路径穿越风险。
  if (!NAME_RE.test(name)) return null
  const full = resolve(backupDir(), name)
  if (!existsSync(full)) return null
  return full
}

/** 列出备份，按时间倒序。 */
export function listBackups(): Array<BackupEntry> {
  const dir = backupDir()
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .filter((f) => NAME_RE.test(f))
    .map((name) => {
      const st = statSync(resolve(dir, name))
      return { name, size: st.size, createdAt: st.mtime.toISOString() }
    })
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
}

/** 形如 20260627-143022 的时间戳，用于文件名。 */
function tsSuffix(): string {
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  return (
    `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-` +
    `${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
  )
}

/**
 * 生成一份数据库一致性快照（.db）并返回元信息。
 * 用 better-sqlite3 在线 backup API，WAL 模式下安全（不会读到半个事务）。
 * 同一秒重复触发会撞名，循环补 -N 后缀避免覆盖。
 */
export async function createBackup(): Promise<BackupEntry> {
  const dir = backupDir()
  mkdirSync(dir, { recursive: true })
  let name = `payslip-${tsSuffix()}.db`
  if (existsSync(resolve(dir, name))) {
    let i = 1
    const base = name.replace(/\.db$/, '')
    while (existsSync(resolve(dir, `${base}-${i}.db`))) i++
    name = `${base}-${i}.db`
  }
  const target = resolve(dir, name)
  await getDb().backup(target)
  const st = statSync(target)
  return { name, size: st.size, createdAt: st.mtime.toISOString() }
}

/** 只保留最近 keep 份备份，删除更旧的；返回被删的文件名。 */
export function pruneBackups(keep = KEEP): Array<string> {
  const stale = listBackups().slice(keep) // listBackups 已按时间倒序
  for (const b of stale) {
    const full = resolve(backupDir(), b.name)
    if (existsSync(full)) rmSync(full, { force: true })
  }
  return stale.map((b) => b.name)
}

/**
 * 生成备份 + 裁剪到保留份数 + 写审计。手动（actor=操作人）与每日自动（actor=0）共用此入口。
 * 备份失败会抛出，由调用方决定如何提示/记录。
 */
export async function performBackup(
  actorUserId: number,
  via: 'manual' | 'scheduled',
): Promise<BackupEntry> {
  const entry = await createBackup()
  const pruned = pruneBackups()
  audit({
    actorUserId,
    action: 'backup.create',
    targetType: 'backup',
    targetId: entry.name,
    detail: { size: entry.size, pruned: pruned.length, via },
  })
  return entry
}

/** 删除指定备份文件。 */
export function deleteBackup(name: string): boolean {
  const full = resolveBackupPath(name)
  if (!full) return false
  rmSync(full)
  return true
}

/**
 * 用指定备份覆盖当前数据库（不可逆）。
 * 关闭现有连接 → copyFileSync 覆盖主库 → 清掉 WAL/SHM 残留 → 重开（触发缺失迁移）。
 * 单进程 node-server 下没有并发写库，覆盖安全；备份不存在返回 false。
 */
const delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

export async function restoreBackup(name: string): Promise<boolean> {
  const src = resolveBackupPath(name)
  if (!src) return false
  closeDb() // 关掉进程内唯一连接（globalThis 单例，路由与定时任务共用），覆盖才安全
  const target = dbFilePath()
  clearWalShm(target) // 先清掉旧库残留日志，确保干净落点
  copyFileSync(src, target)
  // 复制后强制刷盘：减少 Docker 卷上「文件未 settle」导致的重开短读。
  const fd = openSync(target, 'r+')
  try {
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
  clearWalShm(target) // 复制进来的快照是单文件，无附带 -wal/-shm；再清一次防御
  // 重开重试：单例已消除「连接重叠」这一主因，这里再对偶发的卷 settle 延迟兜底。
  // getDb 初始化失败会自关句柄、不写单例，故可安全重试（首次成功则不产生任何延迟）。
  let lastErr: unknown
  for (let attempt = 1; attempt <= 6; attempt++) {
    try {
      getDb() // 重开并触发缺失迁移
      return true
    } catch (e) {
      lastErr = e
      clearWalShm(target)
      await delay(attempt * 50)
    }
  }
  throw lastErr
}

/** 清掉数据库的 WAL/SHM 副本，避免还原后旧日志污染。 */
function clearWalShm(dbPath: string): void {
  for (const ext of ['-wal', '-shm']) {
    const f = `${dbPath}${ext}`
    if (existsSync(f)) rmSync(f)
  }
}
