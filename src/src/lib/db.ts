import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import Database from 'better-sqlite3'
import type {
  Payslip,
  PayslipBatch,
  PayslipInput,
  PayslipItem,
  PayslipStatus,
  SalaryTemplate,
  SalaryTemplateInput,
  SalaryTemplateItem,
} from '#/lib/types'

// 数据落在挂载卷上：容器内 WORKDIR=/app，compose 挂 payslip-data 到 /app/data。
// 本地开发默认写到 src/data/（已在 .gitignore 中忽略）。
const DATA_DIR = process.env.PAYSLIP_DATA_DIR || resolve(process.cwd(), 'data')

// 金额一律以「分」整数存储，故所有金额列为 INTEGER。
const CREATE_PAYSLIPS = `
  CREATE TABLE IF NOT EXISTS payslips (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id     INTEGER NOT NULL,                 -- 工资条所属员工（DooTask userid）
    period      TEXT    NOT NULL,                 -- 月份 YYYY-MM
    gross       INTEGER NOT NULL DEFAULT 0,       -- 应发合计（分）
    deduction   INTEGER NOT NULL DEFAULT 0,       -- 扣除合计（分）
    net         INTEGER NOT NULL DEFAULT 0,       -- 实发 = gross - deduction（分）
    items       TEXT,                             -- 明细项 JSON：[{label,amount(分),type}]
    remark      TEXT,
    status      TEXT    NOT NULL DEFAULT 'issued', -- 状态：draft 草稿 / scheduled 定时发放 / issued 已发放 / revoked 已撤回
    issued_at   TEXT,                             -- 发放时间；draft 为 NULL
    scheduled_at TEXT,                            -- 定时发放时间（UTC）；仅 scheduled 状态有值
    batch_id    INTEGER,                          -- 最近一次写入该条的批量发放批次（手动录入为 NULL）
    notify_status TEXT,                           -- 通知状态：NULL 未通知 / sent 已通知 / failed 发送失败
    notified_at TEXT,                             -- 最近一次给员工发送通知的时间
    viewed_at   TEXT,                             -- 员工首次查看该工资条的时间；NULL 表示未查看
    acknowledged_at TEXT,                         -- 员工签收确认时间；NULL 表示未签收
    feedback    TEXT,                             -- 员工签收时留下的反馈意见
    signature   TEXT,                             -- 员工手写签名图（PNG data URL，base64）
    created_by  INTEGER NOT NULL,                 -- 录入人（管理员 userid）
    created_at  TEXT    NOT NULL DEFAULT (datetime('now')),
    updated_at  TEXT    NOT NULL DEFAULT (datetime('now')),
    UNIQUE(user_id, period)
  );
`

// 批量发放批次：管理员一次性给多名员工录入/导入工资条，归为一个批次便于回看结果。
// 批次记录「意图状态」（draft/issued）与目标月份；具体每行的当前状态以 payslips.batch_id 关联实时读取。
const CREATE_BATCHES = `
  CREATE TABLE IF NOT EXISTS payslip_batches (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    period        TEXT    NOT NULL,                 -- 批次目标月份 YYYY-MM
    intent_status TEXT    NOT NULL,                 -- 发放意图：draft 存草稿 / issued 直接发放
    total         INTEGER NOT NULL DEFAULT 0,       -- 本批次成功写入的行数
    created_by    INTEGER NOT NULL,                 -- 操作人（管理员 userid）
    created_at    TEXT    NOT NULL DEFAULT (datetime('now'))
  );
`

// 工资项模板：管理员预置的明细模板，发放时一键套用。
// items JSON：[{label, type:earning|deduction, default_amount(分)|null}]
const CREATE_TEMPLATES = `
  CREATE TABLE IF NOT EXISTS salary_templates (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT    NOT NULL,                 -- 模板名
    items       TEXT,                             -- 明细项 JSON
    created_by  INTEGER NOT NULL,                 -- 创建人（管理员 userid）
    created_at  TEXT    NOT NULL DEFAULT (datetime('now')),
    updated_at  TEXT    NOT NULL DEFAULT (datetime('now'))
  );
`

let _db: Database.Database | null = null

/** 种子数据归属的用户：取管理员配置里的第一个，否则 1。 */
function seedOwnerId(): number {
  const ids = (process.env.PAYSLIP_ADMIN_USER_IDS || '')
    .split(',')
    .map((s) => parseInt(s.trim(), 10))
    .filter((n) => Number.isFinite(n))
  return ids[0] ?? 1
}

export function getDb(): Database.Database {
  if (_db) return _db
  mkdirSync(DATA_DIR, { recursive: true })
  const db = new Database(resolve(DATA_DIR, 'payslip.db'))
  db.pragma('journal_mode = WAL')
  migrate(db)
  seed(db)
  _db = db
  return db
}

function migrate(db: Database.Database) {
  // 全新安装：直接建好「分」整数表、模板表与系统设置表。
  db.exec(CREATE_PAYSLIPS)
  db.exec(CREATE_TEMPLATES)
  db.exec(CREATE_BATCHES)
  db.exec(`
    CREATE TABLE IF NOT EXISTS sys_settings (
      key        TEXT PRIMARY KEY,
      value      TEXT,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `)

  // 旧库金额以「元」(REAL) 存储 → 迁移为「分」整数：重建表 + 旧数据 ×100。
  // 用列类型自检触发，迁移后列类型为 INTEGER，天然幂等（不会重复执行）。
  migrateMoneyToCentsIfNeeded(db)

  // 旧库 payslips 无状态机字段 → 补列（幂等）。已有记录视为「已发放」。
  addColumnIfMissing(
    db,
    'payslips',
    'status',
    "status TEXT NOT NULL DEFAULT 'issued'",
  )
  addColumnIfMissing(db, 'payslips', 'issued_at', 'issued_at TEXT')
  // 旧库无定时发放字段 → 补列（幂等）。已有记录无定时发放时间。
  addColumnIfMissing(db, 'payslips', 'scheduled_at', 'scheduled_at TEXT')
  // 旧库无批次字段 → 补列（幂等）。已有记录批次为 NULL（手动录入）。
  addColumnIfMissing(db, 'payslips', 'batch_id', 'batch_id INTEGER')
  // 旧库无通知/查看字段 → 补列（幂等）。已有记录视为未通知、未查看。
  addColumnIfMissing(db, 'payslips', 'notify_status', 'notify_status TEXT')
  addColumnIfMissing(db, 'payslips', 'notified_at', 'notified_at TEXT')
  addColumnIfMissing(db, 'payslips', 'viewed_at', 'viewed_at TEXT')
  // 旧库无签收/反馈/签名字段 → 补列（幂等）。已有记录视为未签收。
  addColumnIfMissing(db, 'payslips', 'acknowledged_at', 'acknowledged_at TEXT')
  addColumnIfMissing(db, 'payslips', 'feedback', 'feedback TEXT')
  addColumnIfMissing(db, 'payslips', 'signature', 'signature TEXT')
  // 已发放但缺发放时间的旧记录回填为创建时间（幂等）。
  db.exec(
    "UPDATE payslips SET issued_at = created_at WHERE status = 'issued' AND issued_at IS NULL",
  )

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_payslips_user   ON payslips(user_id);
    CREATE INDEX IF NOT EXISTS idx_payslips_period ON payslips(period);
    CREATE INDEX IF NOT EXISTS idx_payslips_status ON payslips(status);
    CREATE INDEX IF NOT EXISTS idx_payslips_scheduled ON payslips(scheduled_at);
    CREATE INDEX IF NOT EXISTS idx_payslips_batch  ON payslips(batch_id);
  `)
}

/** 若列不存在则 ALTER TABLE 补上（用于旧库平滑升级，幂等）。 */
function addColumnIfMissing(
  db: Database.Database,
  table: string,
  col: string,
  ddl: string,
) {
  const cols = db.pragma(`table_info(${table})`) as Array<{ name: string }>
  if (!cols.some((c) => c.name === col)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`)
  }
}

/** 把旧版「元」金额（REAL 列）整体迁移为「分」整数（INTEGER 列）。 */
function migrateMoneyToCentsIfNeeded(db: Database.Database) {
  const cols = db.pragma('table_info(payslips)') as Array<{
    name: string
    type: string
  }>
  const grossCol = cols.find((c) => c.name === 'gross')
  // 已是 INTEGER（全新安装或迁移过）则跳过。
  if (!grossCol || grossCol.type.toUpperCase().includes('INT')) return

  const scaleItems = (raw: string | null): string => {
    const arr = parseItems(raw)
    return JSON.stringify(
      arr.map((it) => ({ ...it, amount: Math.round(it.amount * 100) })),
    )
  }

  const tx = db.transaction(() => {
    db.exec('ALTER TABLE payslips RENAME TO payslips_legacy')
    db.exec(CREATE_PAYSLIPS)
    const legacy = db
      .prepare('SELECT * FROM payslips_legacy')
      .all() as Array<PayslipRow>
    const ins = db.prepare(
      `INSERT INTO payslips
         (id, user_id, period, gross, deduction, net, items, remark, created_by, created_at, updated_at)
       VALUES
         (@id, @user_id, @period, @gross, @deduction, @net, @items, @remark, @created_by, @created_at, @updated_at)`,
    )
    for (const r of legacy) {
      ins.run({
        id: r.id,
        user_id: r.user_id,
        period: r.period,
        gross: Math.round(r.gross * 100),
        deduction: Math.round(r.deduction * 100),
        net: Math.round(r.net * 100),
        items: scaleItems(r.items),
        remark: r.remark,
        created_by: r.created_by,
        created_at: r.created_at,
        updated_at: r.updated_at,
      })
    }
    db.exec('DROP TABLE payslips_legacy')
  })
  tx()
}

interface PayslipRow {
  id: number
  user_id: number
  period: string
  gross: number
  deduction: number
  net: number
  items: string | null
  remark: string | null
  status: PayslipStatus
  issued_at: string | null
  scheduled_at: string | null
  batch_id: number | null
  notify_status: 'sent' | 'failed' | null
  notified_at: string | null
  viewed_at: string | null
  acknowledged_at: string | null
  feedback: string | null
  signature: string | null
  created_by: number
  created_at: string
  updated_at: string
}

function parseItems(raw: string | null): Array<PayslipItem> {
  if (!raw) return []
  try {
    const arr = JSON.parse(raw)
    if (!Array.isArray(arr)) return []
    return arr
      .filter(
        (x): x is PayslipItem =>
          !!x &&
          typeof x.label === 'string' &&
          typeof x.amount === 'number' &&
          (x.type === 'earning' || x.type === 'deduction'),
      )
      .map((x) => ({ label: x.label, amount: x.amount, type: x.type }))
  } catch {
    return []
  }
}

function rowToPayslip(r: PayslipRow): Payslip {
  return {
    id: r.id,
    userId: r.user_id,
    period: r.period,
    gross: r.gross,
    deduction: r.deduction,
    net: r.net,
    items: parseItems(r.items),
    remark: r.remark,
    status: r.status,
    issuedAt: r.issued_at,
    scheduledAt: r.scheduled_at,
    batchId: r.batch_id,
    notifyStatus: r.notify_status,
    notifiedAt: r.notified_at,
    viewedAt: r.viewed_at,
    acknowledgedAt: r.acknowledged_at,
    feedback: r.feedback,
    // 仅暴露「是否已有签名」布尔，签名图本身按需经 getPayslipSignature 单独取，避免列表里塞大 base64。
    hasSignature: !!r.signature,
    createdBy: r.created_by,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }
}

/**
 * 列出工资条。
 * - 传 userId 则只看该员工（普通用户=自己），并仅返回 issued（员工看不到 draft/revoked）。
 * - 不传 userId 为管理员视图，返回全部状态。
 */
export function listPayslips(userId?: number): Array<Payslip> {
  const db = getDb()
  const rows = (
    userId != null
      ? db
          .prepare(
            "SELECT * FROM payslips WHERE user_id = ? AND status = 'issued' ORDER BY period DESC, id DESC",
          )
          .all(userId)
      : db
          .prepare('SELECT * FROM payslips ORDER BY period DESC, id DESC')
          .all()
  ) as Array<PayslipRow>
  return rows.map(rowToPayslip)
}

/**
 * 录入/覆盖一条工资条（同 user_id + period 唯一）。返回保存后的记录。
 * 入参金额均为「分」整数；这里只做取整兜底，net 由服务端按分计算。
 * status：draft 草稿 / scheduled 定时发放 / issued 已发放。
 * - issued 时刷新 issued_at（含「修改后重发」）。
 * - scheduled 时写入 scheduled_at（UTC，由 datetime() 规整 ISO 入参），暂不发放；到期由调度任务转 issued。
 *   scheduledAt 传 ISO 字符串（如 '2026-06-26T10:00:00.000Z'）；status≠scheduled 时该值被忽略并清空。
 */
export function upsertPayslip(
  input: PayslipInput,
  createdBy: number,
  status: Exclude<PayslipStatus, 'revoked'> = 'issued',
  batchId: number | null = null,
  scheduledAt: string | null = null,
): Payslip {
  const db = getDb()
  const gross = Math.round(Number(input.gross) || 0)
  const deduction = Math.round(Number(input.deduction) || 0)
  const net = gross - deduction
  const items = JSON.stringify(
    (input.items ?? []).map((it) => ({
      label: it.label,
      amount: Math.round(Number(it.amount) || 0),
      type: it.type,
    })),
  )
  const remark = input.remark?.trim() || null
  const row = db
    .prepare(
      `INSERT INTO payslips (user_id, period, gross, deduction, net, items, remark, status, issued_at, scheduled_at, batch_id, created_by)
       VALUES (
         @user_id, @period, @gross, @deduction, @net, @items, @remark, @status,
         CASE WHEN @status = 'issued' THEN datetime('now') ELSE NULL END,
         CASE WHEN @status = 'scheduled' THEN datetime(@scheduled_at) ELSE NULL END,
         @batch_id,
         @created_by
       )
       ON CONFLICT(user_id, period) DO UPDATE SET
         gross = excluded.gross,
         deduction = excluded.deduction,
         net = excluded.net,
         items = excluded.items,
         remark = excluded.remark,
         status = excluded.status,
         issued_at = CASE
           WHEN excluded.status = 'issued' THEN datetime('now')
           ELSE payslips.issued_at
         END,
         -- 仅 scheduled 时保留定时时间；转为其他状态（含发放）即清空。
         scheduled_at = excluded.scheduled_at,
         -- 发放或重新定时视为新版本：清掉「已查看」标记，员工需重新查看。
         viewed_at = CASE
           WHEN excluded.status IN ('issued', 'scheduled') THEN NULL
           ELSE payslips.viewed_at
         END,
         -- 同理：新版本需员工重新签收，清掉旧的签收/反馈/签名。
         acknowledged_at = CASE
           WHEN excluded.status IN ('issued', 'scheduled') THEN NULL
           ELSE payslips.acknowledged_at
         END,
         feedback = CASE
           WHEN excluded.status IN ('issued', 'scheduled') THEN NULL
           ELSE payslips.feedback
         END,
         signature = CASE
           WHEN excluded.status IN ('issued', 'scheduled') THEN NULL
           ELSE payslips.signature
         END,
         batch_id = excluded.batch_id,
         updated_at = datetime('now')
       RETURNING *`,
    )
    .get({
      user_id: input.userId,
      period: input.period,
      gross,
      deduction,
      net,
      items,
      remark,
      status,
      scheduled_at: scheduledAt,
      batch_id: batchId,
      created_by: createdBy,
    }) as PayslipRow
  return rowToPayslip(row)
}

/**
 * 变更工资条状态（管理员发放/撤回/转草稿）。返回更新后的记录，不存在则 null。
 * 转 issued 时刷新 issued_at。
 */
export function setPayslipStatus(
  id: number,
  status: PayslipStatus,
): Payslip | null {
  const db = getDb()
  const row = db
    .prepare(
      `UPDATE payslips SET
         status = @status,
         issued_at = CASE
           WHEN @status = 'issued' THEN datetime('now')
           ELSE issued_at
         END,
         -- 离开 scheduled（取消定时→草稿 / 立即发放→已发放等）一律清空定时时间。
         scheduled_at = NULL,
         -- 转为已发放（含撤回后重发）时清掉「已查看」标记，员工需重新查看。
         viewed_at = CASE
           WHEN @status = 'issued' THEN NULL
           ELSE viewed_at
         END,
         -- 重发即新版本：清掉旧的签收/反馈/签名，员工需重新签收。
         acknowledged_at = CASE WHEN @status = 'issued' THEN NULL ELSE acknowledged_at END,
         feedback = CASE WHEN @status = 'issued' THEN NULL ELSE feedback END,
         signature = CASE WHEN @status = 'issued' THEN NULL ELSE signature END,
         updated_at = datetime('now')
       WHERE id = @id
       RETURNING *`,
    )
    .get({ id, status }) as PayslipRow | undefined
  return row ? rowToPayslip(row) : null
}

/** 删除一条工资条，返回是否删到。 */
export function deletePayslip(id: number): boolean {
  const db = getDb()
  const info = db.prepare('DELETE FROM payslips WHERE id = ?').run(id)
  return info.changes > 0
}

/** 取单条（用于权限校验）。 */
export function getPayslip(id: number): Payslip | null {
  const db = getDb()
  const row = db.prepare('SELECT * FROM payslips WHERE id = ?').get(id) as
    | PayslipRow
    | undefined
  return row ? rowToPayslip(row) : null
}

/**
 * 记录某条工资条的通知发送结果（sent/failed），并刷新 notified_at。
 * 通知失败不影响发放主流程，仅用于状态留痕。
 */
export function markNotified(id: number, status: 'sent' | 'failed'): void {
  getDb()
    .prepare(
      `UPDATE payslips SET notify_status = @status, notified_at = datetime('now')
       WHERE id = @id`,
    )
    .run({ id, status })
}

/**
 * 员工首次查看工资条时回写 viewed_at（仅 issued、归属本人、且尚未查看过时写入一次）。
 * 返回该条当前的 viewedAt（非本人/不存在返回 null）。
 */
export function markViewed(
  id: number,
  userId: number,
): { viewedAt: string | null } | null {
  const db = getDb()
  db.prepare(
    `UPDATE payslips SET viewed_at = datetime('now')
     WHERE id = @id AND user_id = @userId AND status = 'issued' AND viewed_at IS NULL`,
  ).run({ id, userId })
  const row = db
    .prepare('SELECT viewed_at, user_id FROM payslips WHERE id = ?')
    .get(id) as { viewed_at: string | null; user_id: number } | undefined
  if (!row || row.user_id !== userId) return null
  return { viewedAt: row.viewed_at }
}

/**
 * 员工签收确认：记录 acknowledged_at + 反馈 + 手写签名（仅 issued、归属本人、且尚未签收过时写入一次）。
 * 返回更新后的记录（hasSignature 反映是否带签名）；非本人/不存在/状态不符/已签收过则返回 null（调用方据此提示）。
 */
export function acknowledgePayslip(
  id: number,
  userId: number,
  feedback: string | null,
  signature: string | null,
): Payslip | null {
  const db = getDb()
  const row = db
    .prepare(
      `UPDATE payslips SET
         acknowledged_at = datetime('now'),
         feedback = @feedback,
         signature = @signature,
         updated_at = datetime('now')
       WHERE id = @id AND user_id = @userId AND status = 'issued'
         AND acknowledged_at IS NULL
       RETURNING *`,
    )
    .get({
      id,
      userId,
      feedback: feedback?.trim() || null,
      signature: signature || null,
    }) as PayslipRow | undefined
  return row ? rowToPayslip(row) : null
}

/** 取某条工资条的签名图（PNG data URL）与归属，用于本人/管理员查看签名。不存在返回 null。 */
export function getPayslipSignature(
  id: number,
): { userId: number; signature: string | null } | null {
  const db = getDb()
  const row = db
    .prepare('SELECT user_id, signature FROM payslips WHERE id = ?')
    .get(id) as { user_id: number; signature: string | null } | undefined
  if (!row) return null
  return { userId: row.user_id, signature: row.signature }
}

/** 更新某条工资条的备注（管理员追加备注用），返回更新后的记录，不存在则 null。 */
export function updatePayslipRemark(
  id: number,
  remark: string | null,
): Payslip | null {
  const db = getDb()
  const row = db
    .prepare(
      `UPDATE payslips SET remark = @remark, updated_at = datetime('now')
       WHERE id = @id
       RETURNING *`,
    )
    .get({ id, remark: remark?.trim() || null }) as PayslipRow | undefined
  return row ? rowToPayslip(row) : null
}

/** 已发放但员工尚未查看的工资条（管理员催办清单）。 */
export function listUnviewedPayslips(): Array<Payslip> {
  const db = getDb()
  const rows = db
    .prepare(
      "SELECT * FROM payslips WHERE status = 'issued' AND viewed_at IS NULL ORDER BY period DESC, id DESC",
    )
    .all() as Array<PayslipRow>
  return rows.map(rowToPayslip)
}

// ---- 定时发放 ----

/** 已到期（scheduled_at <= now）且仍是 scheduled 的工资条，供调度任务发放。按定时时间升序。 */
export function listDueScheduledPayslips(): Array<Payslip> {
  const db = getDb()
  const rows = db
    .prepare(
      `SELECT * FROM payslips
        WHERE status = 'scheduled' AND scheduled_at IS NOT NULL
          AND scheduled_at <= datetime('now')
        ORDER BY scheduled_at ASC, id ASC`,
    )
    .all() as Array<PayslipRow>
  return rows.map(rowToPayslip)
}

/** 全部定时发放工资条（管理员清单，含未到期），按定时时间升序。 */
export function listScheduledPayslips(): Array<Payslip> {
  const db = getDb()
  const rows = db
    .prepare(
      "SELECT * FROM payslips WHERE status = 'scheduled' ORDER BY scheduled_at ASC, id ASC",
    )
    .all() as Array<PayslipRow>
  return rows.map(rowToPayslip)
}

/**
 * 把一条到期的定时工资条转为已发放（仅当仍是 scheduled 时生效，借此防止并发/重复发放）。
 * 置 issued_at=now、清空 scheduled_at 与 viewed_at（视为全新发放）。返回更新后的记录或 null（已被改动/不存在）。
 */
export function issueScheduledPayslip(id: number): Payslip | null {
  const db = getDb()
  const row = db
    .prepare(
      `UPDATE payslips SET
         status = 'issued',
         issued_at = datetime('now'),
         scheduled_at = NULL,
         viewed_at = NULL,
         acknowledged_at = NULL,
         feedback = NULL,
         signature = NULL,
         updated_at = datetime('now')
       WHERE id = @id AND status = 'scheduled'
       RETURNING *`,
    )
    .get({ id }) as PayslipRow | undefined
  return row ? rowToPayslip(row) : null
}

// ---- 批量发放批次 ----

interface BatchRow {
  id: number
  period: string
  intent_status: PayslipStatus
  total: number
  created_by: number
  created_at: string
}

/** 统计某些批次下各状态的工资条数量（实时反映撤回/删除后的最新分布）。 */
function countsByBatch(
  ids: Array<number>,
): Record<number, Record<string, number>> {
  const out: Record<number, Record<string, number>> = {}
  if (ids.length === 0) return out
  const db = getDb()
  const placeholders = ids.map(() => '?').join(', ')
  const rows = db
    .prepare(
      `SELECT batch_id, status, COUNT(*) AS c
         FROM payslips
        WHERE batch_id IN (${placeholders})
        GROUP BY batch_id, status`,
    )
    .all(...ids) as Array<{ batch_id: number; status: string; c: number }>
  for (const r of rows) {
    ;(out[r.batch_id] ??= {})[r.status] = r.c
  }
  return out
}

function rowToBatch(r: BatchRow, counts: Record<string, number>): PayslipBatch {
  return {
    id: r.id,
    period: r.period,
    intentStatus: r.intent_status,
    total: r.total,
    createdBy: r.created_by,
    createdAt: r.created_at,
    counts: {
      draft: counts.draft ?? 0,
      scheduled: counts.scheduled ?? 0,
      issued: counts.issued ?? 0,
      revoked: counts.revoked ?? 0,
    },
  }
}

/** 新建一个批次记录，返回其 id 等信息（在逐行 upsert 前调用，用其 id 标记每行 batch_id）。 */
export function createBatch(
  period: string,
  intentStatus: Exclude<PayslipStatus, 'revoked'>,
  total: number,
  createdBy: number,
): PayslipBatch {
  const db = getDb()
  const row = db
    .prepare(
      `INSERT INTO payslip_batches (period, intent_status, total, created_by)
       VALUES (@period, @intent_status, @total, @created_by)
       RETURNING *`,
    )
    .get({
      period,
      intent_status: intentStatus,
      total,
      created_by: createdBy,
    }) as BatchRow
  return rowToBatch(row, {})
}

/** 更新批次成功行数（commit 完成后回填实际写入数）。 */
export function setBatchTotal(id: number, total: number): void {
  getDb()
    .prepare('UPDATE payslip_batches SET total = ? WHERE id = ?')
    .run(total, id)
}

/** 列出全部批次（按时间倒序），附各状态计数。 */
export function listBatches(): Array<PayslipBatch> {
  const db = getDb()
  const rows = db
    .prepare('SELECT * FROM payslip_batches ORDER BY id DESC')
    .all() as Array<BatchRow>
  const counts = countsByBatch(rows.map((r) => r.id))
  return rows.map((r) => rowToBatch(r, counts[r.id] ?? {}))
}

export function getBatch(id: number): PayslipBatch | null {
  const db = getDb()
  const row = db
    .prepare('SELECT * FROM payslip_batches WHERE id = ?')
    .get(id) as BatchRow | undefined
  if (!row) return null
  return rowToBatch(row, countsByBatch([id])[id] ?? {})
}

/** 某批次下的全部工资条（管理员视图，含各状态），用于批次明细页。 */
export function getBatchRows(batchId: number): Array<Payslip> {
  const db = getDb()
  const rows = db
    .prepare(
      'SELECT * FROM payslips WHERE batch_id = ? ORDER BY id ASC',
    )
    .all(batchId) as Array<PayslipRow>
  return rows.map(rowToPayslip)
}

// ---- 工资项模板 ----

interface TemplateRow {
  id: number
  name: string
  items: string | null
  created_by: number
  created_at: string
  updated_at: string
}

function parseTemplateItems(raw: string | null): Array<SalaryTemplateItem> {
  if (!raw) return []
  try {
    const arr = JSON.parse(raw)
    if (!Array.isArray(arr)) return []
    return arr
      .filter(
        (x): x is { label: string; type: 'earning' | 'deduction' } =>
          !!x &&
          typeof x.label === 'string' &&
          (x.type === 'earning' || x.type === 'deduction'),
      )
      .map((x) => {
        const da = (x as { default_amount?: unknown }).default_amount
        return {
          label: x.label,
          type: x.type,
          defaultAmount: typeof da === 'number' ? Math.round(da) : null,
        }
      })
  } catch {
    return []
  }
}

function rowToTemplate(r: TemplateRow): SalaryTemplate {
  return {
    id: r.id,
    name: r.name,
    items: parseTemplateItems(r.items),
    createdBy: r.created_by,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }
}

/** 模板入参 items → 入库 JSON（落库键 default_amount，分，可空）。 */
function serializeTemplateItems(items: Array<SalaryTemplateItem>): string {
  return JSON.stringify(
    items.map((it) => ({
      label: it.label.trim(),
      type: it.type,
      default_amount:
        it.defaultAmount == null || !Number.isFinite(Number(it.defaultAmount))
          ? null
          : Math.round(Number(it.defaultAmount)),
    })),
  )
}

export function listTemplates(): Array<SalaryTemplate> {
  const db = getDb()
  const rows = db
    .prepare('SELECT * FROM salary_templates ORDER BY id DESC')
    .all() as Array<TemplateRow>
  return rows.map(rowToTemplate)
}

export function getTemplate(id: number): SalaryTemplate | null {
  const db = getDb()
  const row = db
    .prepare('SELECT * FROM salary_templates WHERE id = ?')
    .get(id) as TemplateRow | undefined
  return row ? rowToTemplate(row) : null
}

export function createTemplate(
  input: SalaryTemplateInput,
  createdBy: number,
): SalaryTemplate {
  const db = getDb()
  const row = db
    .prepare(
      `INSERT INTO salary_templates (name, items, created_by)
       VALUES (@name, @items, @created_by)
       RETURNING *`,
    )
    .get({
      name: input.name.trim(),
      items: serializeTemplateItems(input.items ?? []),
      created_by: createdBy,
    }) as TemplateRow
  return rowToTemplate(row)
}

export function updateTemplate(
  id: number,
  input: SalaryTemplateInput,
): SalaryTemplate | null {
  const db = getDb()
  const row = db
    .prepare(
      `UPDATE salary_templates SET
         name = @name,
         items = @items,
         updated_at = datetime('now')
       WHERE id = @id
       RETURNING *`,
    )
    .get({
      id,
      name: input.name.trim(),
      items: serializeTemplateItems(input.items ?? []),
    }) as TemplateRow | undefined
  return row ? rowToTemplate(row) : null
}

export function deleteTemplate(id: number): boolean {
  const db = getDb()
  const info = db.prepare('DELETE FROM salary_templates WHERE id = ?').run(id)
  return info.changes > 0
}

/** 仅在工资条表为空时塞入演示数据，方便安装后立刻看到效果。金额均为「分」。 */
function seed(db: Database.Database) {
  const count = (
    db.prepare('SELECT COUNT(*) AS c FROM payslips').get() as { c: number }
  ).c
  if (count > 0) return

  const owner = seedOwnerId()
  // 借数据库计算最近两个月份，避免在种子里碰 Date API。
  const period = (offset: number): string =>
    (
      db
        .prepare(`SELECT strftime('%Y-%m', 'now', ? || ' months') AS p`)
        .get(String(offset)) as { p: string }
    ).p

  const ins = db.prepare(
    `INSERT INTO payslips (user_id, period, gross, deduction, net, items, remark, status, issued_at, created_by)
     VALUES (@user_id, @period, @gross, @deduction, @net, @items, @remark, 'issued', datetime('now'), @created_by)`,
  )
  // 金额以「分」存：12000 元 = 1_200_000 分。
  const items: Array<PayslipItem> = [
    { label: '基本工资', amount: 1_200_000, type: 'earning' },
    { label: '绩效奖金', amount: 300_000, type: 'earning' },
    { label: '社保个人部分', amount: 150_000, type: 'deduction' },
    { label: '个人所得税', amount: 80_000, type: 'deduction' },
  ]
  const gross = 1_500_000
  const deduction = 230_000
  for (const off of [0, -1]) {
    ins.run({
      user_id: owner,
      period: period(off),
      gross,
      deduction,
      net: gross - deduction,
      items: JSON.stringify(items),
      remark: off === 0 ? '示例工资条，可在管理界面删除或覆盖' : null,
      created_by: owner,
    })
  }
}
