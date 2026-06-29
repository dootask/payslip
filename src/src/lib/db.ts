import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import Database from 'better-sqlite3'
import type {
  Payslip,
  PayslipBatch,
  PayslipDispute,
  PayslipInput,
  PayslipItem,
  PayslipPage,
  PayslipStatus,
  SalaryTemplate,
  SalaryTemplateInput,
  SalaryTemplateItem,
} from '#/lib/types'

// 数据落在挂载卷上：容器内 WORKDIR=/app，compose 挂 payslip-data 到 /app/data。
// 本地开发默认写到 src/data/（已在 .gitignore 中忽略）。
const DATA_DIR = process.env.PAYSLIP_DATA_DIR || resolve(process.cwd(), 'data')

/** 数据目录绝对路径（容器内挂载卷 /app/data；本地开发为 src/data）。备份模块据此定位 backups/ 子目录。 */
export function dataDir(): string {
  return DATA_DIR
}

/** 主数据库文件绝对路径。备份/还原直接操作此文件。 */
export function dbFilePath(): string {
  return resolve(DATA_DIR, 'payslip.db')
}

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

// 审计日志：管理写操作（发放/撤回/删除/改备注/批量/模板/设置等）的操作留痕，供追溯。
// detail 存 JSON 字符串（含关键 before/after 或金额变化）。仅追加、不更新。
const CREATE_AUDIT_LOG = `
  CREATE TABLE IF NOT EXISTS audit_log (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    actor_user_id INTEGER NOT NULL,                 -- 操作人（经 token 校验的真实 userid；系统/调度为 0）
    action        TEXT    NOT NULL,                 -- 动作：payslip.issue / payslip.revoke / payslip.delete / template.create / settings.cost ...
    target_type   TEXT,                             -- 目标类型：payslip / batch / template / settings
    target_id     TEXT,                             -- 目标标识（id 或设置键），存文本以兼容非数值键
    detail        TEXT,                             -- 关键上下文 JSON（before/after、金额变化等）
    created_at    TEXT    NOT NULL DEFAULT (datetime('now'))
  );
`

// 已签收凭证归档（A3）：撤回/重发已签收（acknowledged_at 非空）的工资条会清空 ack/反馈/签名；
// 清空前先把当时的签收快照（含金额/period/手写签名 base64）落到此表，保证法律性签收凭证可追溯、不被静默销毁。
// 仅追加、不更新。reason 记归档诱因（reissue/overwrite/reschedule…），archived_by 为操作人（调度=0）。
const CREATE_ACK_ARCHIVE = `
  CREATE TABLE IF NOT EXISTS payslip_ack_archive (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    payslip_id      INTEGER NOT NULL,                 -- 原工资条 id
    user_id         INTEGER NOT NULL,                 -- 工资条所属员工
    period          TEXT    NOT NULL,                 -- 月份 YYYY-MM
    gross           INTEGER NOT NULL,                 -- 归档时的应发合计（分）
    deduction       INTEGER NOT NULL,                 -- 归档时的扣除合计（分）
    net             INTEGER NOT NULL,                 -- 归档时的实发（分）
    items           TEXT,                             -- 归档时的明细 JSON
    acknowledged_at TEXT    NOT NULL,                 -- 原签收确认时间
    feedback        TEXT,                             -- 原签收反馈
    signature       TEXT,                             -- 原手写签名（PNG data URL，base64）—— 凭证本体
    reason          TEXT,                             -- 归档诱因：reissue / overwrite / reschedule
    archived_by     INTEGER NOT NULL DEFAULT 0,       -- 触发归档的操作人（调度无操作人为 0）
    archived_at     TEXT    NOT NULL DEFAULT (datetime('now'))
  );
`

// 员工异议/申诉（B4）：员工对自己「已发放」的工资条提出疑问（个税/社保算错等），独立于一次性签收，可多次提交。
// 管理员可查看全部、回复、标记解决，形成「异议→处理」闭环。仅追加 + 管理员回复/解决时更新 admin_reply/status。
const CREATE_DISPUTES = `
  CREATE TABLE IF NOT EXISTS payslip_disputes (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    payslip_id  INTEGER NOT NULL,                 -- 关联工资条 id
    user_id     INTEGER NOT NULL,                 -- 提交异议的员工（必为该工资条所属人）
    message     TEXT    NOT NULL,                 -- 异议内容
    status      TEXT    NOT NULL DEFAULT 'open',  -- 处理状态：open 待处理 / resolved 已解决
    admin_reply TEXT,                             -- 管理员回复
    created_at  TEXT    NOT NULL DEFAULT (datetime('now')),
    resolved_at TEXT                              -- 标记解决时间；open 时为 NULL
  );
`

// 连接挂到进程级 globalThis（全局注册 Symbol），而非模块级变量。
// 原因：生产构建会把 db.ts 分别打进「路由」(_ssr/router) 与「定时任务」(_chunks) 两个 chunk，
// 各持一份模块实例。若用模块级 let _db，两份各开一条到 payslip.db 的连接；还原时路由侧 closeDb()
// 关不掉任务侧那条，重叠导致覆盖后重开短读（SQLITE_IOERR_SHORT_READ）。用 Symbol.for 共享
// 同一持有者，保证「全进程只有一条连接」，还原才能干净地关→覆盖→重开。
const DB_HOLDER_KEY = Symbol.for('payslip.db.singleton')
type DbHolder = { db: Database.Database | null }
function dbHolder(): DbHolder {
  const g = globalThis as unknown as Record<symbol, DbHolder | undefined>
  return (g[DB_HOLDER_KEY] ??= { db: null })
}

/** 种子数据归属的用户：取管理员配置里的第一个，否则 1。 */
function seedOwnerId(): number {
  const ids = (process.env.PAYSLIP_ADMIN_USER_IDS || '')
    .split(',')
    .map((s) => parseInt(s.trim(), 10))
    .filter((n) => Number.isFinite(n))
  return ids[0] ?? 1
}

export function getDb(): Database.Database {
  const h = dbHolder()
  if (h.db) return h.db
  mkdirSync(DATA_DIR, { recursive: true })
  const db = new Database(dbFilePath())
  try {
    db.pragma('journal_mode = WAL')
    migrate(db)
    seed(db)
  } catch (e) {
    // 打开后初始化失败（如还原瞬间短读）：关掉本次句柄避免泄漏，抛给调用方。
    db.close()
    throw e
  }
  h.db = db
  return db
}

/** 关闭当前数据库连接（还原备份前调用：释放文件句柄使覆盖安全）。下次 getDb() 会重开并触发迁移。 */
export function closeDb(): void {
  const h = dbHolder()
  if (h.db) {
    h.db.close()
    h.db = null
  }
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
  db.exec(CREATE_AUDIT_LOG)
  db.exec(CREATE_ACK_ARCHIVE)
  db.exec(CREATE_DISPUTES)
  db.exec(
    'CREATE INDEX IF NOT EXISTS idx_ack_archive_payslip ON payslip_ack_archive(payslip_id);',
  )
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_disputes_payslip ON payslip_disputes(payslip_id);
    CREATE INDEX IF NOT EXISTS idx_disputes_user    ON payslip_disputes(user_id);
    CREATE INDEX IF NOT EXISTS idx_disputes_status  ON payslip_disputes(status);
  `)
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_audit_target ON audit_log(target_type, target_id);
    CREATE INDEX IF NOT EXISTS idx_audit_actor  ON audit_log(actor_user_id);
    CREATE INDEX IF NOT EXISTS idx_audit_action ON audit_log(action);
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

/** listPayslips 的过滤 + 分页入参（B2）。 */
export interface ListPayslipsOpts {
  // 传 userId → 员工视角：只看本人且仅 issued（硬过滤，不受 status/userIds/search 影响，杜绝越权）。
  userId?: number
  period?: string | null
  status?: PayslipStatus | null // 仅管理员视角生效（员工恒为 issued）
  // 限定在这批 user_id（管理员「按昵称搜索」时由 API 解析后传入）；空数组 → 直接返回无结果。
  userIds?: Array<number> | null
  // 按员工 ID 文本子串搜索（数字搜索）；昵称搜索由 API 解析为 userIds 后走上面那条。
  search?: string | null
  page?: number // 1 起；<=0 或缺省 → 不分页（返回全部，供聚合：看板/预警/证明）
  pageSize?: number
}

/**
 * 列出工资条（带过滤 + 分页，B2）。
 * - 传 userId 则只看该员工（普通用户=自己）且仅 issued；status/userIds/search 一律忽略（防绕过看到 draft/revoked/他人）。
 * - 不传 userId 为管理员视图：可选 status / userIds / search(按员工ID文本) 过滤。
 * - period 两侧通用。page+pageSize 给正整数时走 LIMIT/OFFSET，否则返回全部（聚合用）。
 */
export function listPayslips(opts: ListPayslipsOpts = {}): PayslipPage {
  const db = getDb()
  const where: Array<string> = []
  const params: Record<string, unknown> = {}

  if (opts.userId != null) {
    // 员工视角硬过滤：只本人 + 仅已发放。
    where.push('user_id = @userId')
    where.push("status = 'issued'")
    params.userId = opts.userId
  } else {
    // 管理员视角：可选状态过滤。
    if (opts.status) {
      where.push('status = @status')
      params.status = opts.status
    }
    // 昵称搜索解析出的 user_id 集合；空集合直接判定为「无匹配」。
    if (opts.userIds != null) {
      if (opts.userIds.length === 0) {
        return { items: [], total: 0, page: 1, pageSize: 0 }
      }
      const ph = opts.userIds.map((_, i) => `@uid${i}`)
      where.push(`user_id IN (${ph.join(', ')})`)
      opts.userIds.forEach((id, i) => {
        params[`uid${i}`] = id
      })
    }
    // 员工 ID 文本子串搜索（数字搜索）。
    const search = opts.search?.trim()
    if (search) {
      where.push('CAST(user_id AS TEXT) LIKE @search')
      params.search = `%${search}%`
    }
  }

  // 月份过滤（两侧通用）。
  if (opts.period) {
    where.push('period = @period')
    params.period = opts.period
  }

  const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
  const total = (
    db.prepare(`SELECT COUNT(*) AS c FROM payslips ${clause}`).get(params) as {
      c: number
    }
  ).c

  const pageNum = Number(opts.page)
  const sizeNum = Number(opts.pageSize)
  const paged = Number.isInteger(pageNum) && pageNum > 0 && sizeNum > 0
  let sql = `SELECT * FROM payslips ${clause} ORDER BY period DESC, id DESC`
  if (paged) {
    sql += ' LIMIT @limit OFFSET @offset'
    params.limit = sizeNum
    params.offset = (pageNum - 1) * sizeNum
  }
  const rows = db.prepare(sql).all(params) as Array<PayslipRow>
  return {
    items: rows.map(rowToPayslip),
    total,
    page: paged ? pageNum : 1,
    pageSize: paged ? sizeNum : total,
  }
}

/**
 * 取符合 period/status 过滤范围内、去重后的 user_id 列表（管理员「按昵称搜索」用）。
 * API 据此解析昵称、匹配出 user_id 集合，再回传给 listPayslips 做 IN 过滤 + 分页。
 */
export function distinctPayslipUserIds(
  opts: { period?: string | null; status?: PayslipStatus | null } = {},
): Array<number> {
  const db = getDb()
  const where: Array<string> = []
  const params: Record<string, unknown> = {}
  if (opts.status) {
    where.push('status = @status')
    params.status = opts.status
  }
  if (opts.period) {
    where.push('period = @period')
    params.period = opts.period
  }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
  const rows = db
    .prepare(`SELECT DISTINCT user_id FROM payslips ${clause}`)
    .all(params) as Array<{ user_id: number }>
  return rows.map((r) => r.user_id)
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

/** 取某员工某月的工资条（用于发放前判断是否覆盖已签收记录）。不存在返回 null。 */
export function getPayslipByUserPeriod(
  userId: number,
  period: string,
): Payslip | null {
  const db = getDb()
  const row = db
    .prepare('SELECT * FROM payslips WHERE user_id = ? AND period = ?')
    .get(userId, period) as PayslipRow | undefined
  return row ? rowToPayslip(row) : null
}

/**
 * A3：若该工资条已签收（acknowledged_at 非空），先把签收快照（金额/period/反馈/手写签名）落到归档表，
 * 再由调用方走原清空逻辑。未签收则不归档、返回 null。返回归档元信息供审计（不含巨大的签名 base64）。
 * 必须在任何会清空 ack/feedback/signature 的状态变更（重发/撤回重发/覆盖/重新定时）之前调用。
 */
export function archiveAckById(
  id: number,
  reason: string,
  actorUserId: number,
): {
  archiveId: number
  payslipId: number
  userId: number
  period: string
  net: number
  acknowledgedAt: string
  hadSignature: boolean
  reason: string
} | null {
  const db = getDb()
  const r = db.prepare('SELECT * FROM payslips WHERE id = ?').get(id) as
    | PayslipRow
    | undefined
  if (!r || !r.acknowledged_at) return null
  const info = db
    .prepare(
      `INSERT INTO payslip_ack_archive
         (payslip_id, user_id, period, gross, deduction, net, items,
          acknowledged_at, feedback, signature, reason, archived_by)
       VALUES
         (@payslip_id, @user_id, @period, @gross, @deduction, @net, @items,
          @acknowledged_at, @feedback, @signature, @reason, @archived_by)`,
    )
    .run({
      payslip_id: r.id,
      user_id: r.user_id,
      period: r.period,
      gross: r.gross,
      deduction: r.deduction,
      net: r.net,
      items: r.items,
      acknowledged_at: r.acknowledged_at,
      feedback: r.feedback,
      signature: r.signature,
      reason,
      archived_by: actorUserId,
    })
  return {
    archiveId: Number(info.lastInsertRowid),
    payslipId: r.id,
    userId: r.user_id,
    period: r.period,
    net: r.net,
    acknowledgedAt: r.acknowledged_at,
    hadSignature: !!r.signature,
    reason,
  }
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

/** B5：已发放但通知发送失败（notify_status='failed'）的工资条，供管理员重发。 */
export function listFailedNotifyPayslips(): Array<Payslip> {
  const db = getDb()
  const rows = db
    .prepare(
      "SELECT * FROM payslips WHERE status = 'issued' AND notify_status = 'failed' ORDER BY period DESC, id DESC",
    )
    .all() as Array<PayslipRow>
  return rows.map(rowToPayslip)
}

// ---- 菜单角标计数（lib/badge 用，COUNT 而非取行，省内存）----

/** 某员工本人「已发放但未查看」的工资条数。 */
export function countUnviewedForUser(userId: number): number {
  const row = getDb()
    .prepare(
      "SELECT COUNT(*) AS n FROM payslips WHERE user_id = ? AND status = 'issued' AND viewed_at IS NULL",
    )
    .get(userId) as { n: number }
  return row.n
}

/** 全局「已发放但通知失败」的工资条数（管理员待办）。 */
export function countFailedNotify(): number {
  const row = getDb()
    .prepare(
      "SELECT COUNT(*) AS n FROM payslips WHERE status = 'issued' AND notify_status = 'failed'",
    )
    .get() as { n: number }
  return row.n
}

/** 全局未处理(open)异议数（管理员待办）。 */
export function countOpenDisputes(): number {
  const row = getDb()
    .prepare(
      "SELECT COUNT(*) AS n FROM payslip_disputes WHERE status = 'open'",
    )
    .get() as { n: number }
  return row.n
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

/**
 * A2：标记一条到期但因超成本阈值被拦截、未发放的定时工资条。
 * 保持 status='scheduled'（管理员仍可见、可改），仅把 notify_status 置 'failed' 留痕；
 * 仅当当前为 scheduled 且尚未标记 failed 时生效（去重，避免每分钟重复告警）。
 * 返回是否本次新标记（true 时调用方写一次审计告警）。
 */
export function markScheduledBlocked(id: number): boolean {
  const info = getDb()
    .prepare(
      `UPDATE payslips SET notify_status = 'failed', updated_at = datetime('now')
       WHERE id = @id AND status = 'scheduled'
         AND (notify_status IS NULL OR notify_status <> 'failed')`,
    )
    .run({ id })
  return info.changes > 0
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

/**
 * B3：把某批次下处于 fromStatuses 的工资条整批转为 toStatus（整批撤回 / 整批转草稿）。
 * 复用单条 archiveAckById + setPayslipStatus 的归档/清空语义，绝不绕过：转 issued 前对已签收条目先归档（A3）；
 * 撤回 / 转草稿不清空 ack/签名，故无需归档。整批在一个事务内完成，返回每条受影响明细供审计。
 */
export function setBatchPayslipsStatus(
  batchId: number,
  toStatus: PayslipStatus,
  fromStatuses: Array<PayslipStatus>,
  actorUserId: number,
): Array<{
  id: number
  userId: number
  period: string
  net: number
  fromStatus: PayslipStatus
  archiveId: number | null
}> {
  const db = getDb()
  const tx = db.transaction(() => {
    const targets = (
      db
        .prepare('SELECT * FROM payslips WHERE batch_id = ? ORDER BY id ASC')
        .all(batchId) as Array<PayslipRow>
    ).filter((r) => fromStatuses.includes(r.status))
    const out: Array<{
      id: number
      userId: number
      period: string
      net: number
      fromStatus: PayslipStatus
      archiveId: number | null
    }> = []
    for (const r of targets) {
      let archiveId: number | null = null
      if (r.acknowledged_at && toStatus === 'issued') {
        archiveId = archiveAckById(r.id, 'reissue', actorUserId)?.archiveId ?? null
      }
      setPayslipStatus(r.id, toStatus)
      out.push({
        id: r.id,
        userId: r.user_id,
        period: r.period,
        net: r.net,
        fromStatus: r.status,
        archiveId,
      })
    }
    return out
  })
  return tx()
}

/**
 * B3：删除一个「仅含草稿」的批次及其全部草稿行。
 * 批次内若存在 issued/scheduled/revoked 行（已发放/定时/撤回有留痕价值），拒绝删除并返回 null，
 * 避免误删凭证或留下孤儿引用。成功返回删除的草稿行数。
 */
export function deleteDraftOnlyBatch(
  batchId: number,
): { deletedDrafts: number } | null {
  const db = getDb()
  const tx = db.transaction(() => {
    const counts = countsByBatch([batchId])[batchId] ?? {}
    if (
      (counts.issued ?? 0) > 0 ||
      (counts.scheduled ?? 0) > 0 ||
      (counts.revoked ?? 0) > 0
    )
      return null
    const info = db
      .prepare("DELETE FROM payslips WHERE batch_id = ? AND status = 'draft'")
      .run(batchId)
    db.prepare('DELETE FROM payslip_batches WHERE id = ?').run(batchId)
    return { deletedDrafts: info.changes }
  })
  return tx()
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

// ---- 审计日志 ----

export interface AuditLogRow {
  id: number
  actorUserId: number
  action: string
  targetType: string | null
  targetId: string | null
  detail: string | null
  createdAt: string
}

interface AuditDbRow {
  id: number
  actor_user_id: number
  action: string
  target_type: string | null
  target_id: string | null
  detail: string | null
  created_at: string
}

function rowToAudit(r: AuditDbRow): AuditLogRow {
  return {
    id: r.id,
    actorUserId: r.actor_user_id,
    action: r.action,
    targetType: r.target_type,
    targetId: r.target_id,
    detail: r.detail,
    createdAt: r.created_at,
  }
}

/** 写一条审计日志（仅追加）。供 lib/audit.ts 包裹调用（失败由其吞掉，不阻断主流程）。 */
export function insertAuditLog(entry: {
  actorUserId: number
  action: string
  targetType?: string | null
  targetId?: string | number | null
  detail?: string | null
}): void {
  getDb()
    .prepare(
      `INSERT INTO audit_log (actor_user_id, action, target_type, target_id, detail)
       VALUES (@actor_user_id, @action, @target_type, @target_id, @detail)`,
    )
    .run({
      actor_user_id: entry.actorUserId,
      action: entry.action,
      target_type: entry.targetType ?? null,
      target_id: entry.targetId == null ? null : String(entry.targetId),
      detail: entry.detail ?? null,
    })
}

/**
 * 查询审计日志（管理员）。支持按 target_type/target_id 过滤、分页（倒序）。
 * 返回 { items, total }，total 为符合过滤条件的总条数。
 */
export function listAuditLogs(opts?: {
  targetType?: string | null
  targetId?: string | null
  action?: string | null
  limit?: number
  offset?: number
}): { items: Array<AuditLogRow>; total: number } {
  const db = getDb()
  const where: Array<string> = []
  const params: Record<string, unknown> = {}
  if (opts?.targetType) {
    where.push('target_type = @targetType')
    params.targetType = opts.targetType
  }
  if (opts?.targetId) {
    where.push('target_id = @targetId')
    params.targetId = opts.targetId
  }
  if (opts?.action) {
    where.push('action = @action')
    params.action = opts.action
  }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
  const total = (
    db
      .prepare(`SELECT COUNT(*) AS c FROM audit_log ${clause}`)
      .get(params) as { c: number }
  ).c
  const limit = Math.min(Math.max(Number(opts?.limit) || 50, 1), 200)
  const offset = Math.max(Number(opts?.offset) || 0, 0)
  const rows = db
    .prepare(
      `SELECT * FROM audit_log ${clause} ORDER BY id DESC LIMIT @limit OFFSET @offset`,
    )
    .all({ ...params, limit, offset }) as Array<AuditDbRow>
  return { items: rows.map(rowToAudit), total }
}

// ---- 员工异议 / 申诉（B4）----

interface DisputeRow {
  id: number
  payslip_id: number
  user_id: number
  message: string
  status: 'open' | 'resolved'
  admin_reply: string | null
  created_at: string
  resolved_at: string | null
  // JOIN payslips 时附带（管理员清单用）
  period?: string
  net?: number
}

function rowToDispute(r: DisputeRow): PayslipDispute {
  return {
    id: r.id,
    payslipId: r.payslip_id,
    userId: r.user_id,
    message: r.message,
    status: r.status,
    adminReply: r.admin_reply,
    createdAt: r.created_at,
    resolvedAt: r.resolved_at,
    period: r.period,
    net: r.net,
  }
}

/** 员工对某条工资条提交一条异议。返回新建记录。 */
export function createDispute(
  payslipId: number,
  userId: number,
  message: string,
): PayslipDispute {
  const db = getDb()
  const row = db
    .prepare(
      `INSERT INTO payslip_disputes (payslip_id, user_id, message)
       VALUES (@payslip_id, @user_id, @message)
       RETURNING *`,
    )
    .get({ payslip_id: payslipId, user_id: userId, message }) as DisputeRow
  return rowToDispute(row)
}

/** 某条工资条下、归属某员工的异议（员工只看自己的）。按时间倒序。 */
export function listDisputesForPayslip(
  payslipId: number,
  userId: number,
): Array<PayslipDispute> {
  const db = getDb()
  const rows = db
    .prepare(
      'SELECT * FROM payslip_disputes WHERE payslip_id = ? AND user_id = ? ORDER BY id DESC',
    )
    .all(payslipId, userId) as Array<DisputeRow>
  return rows.map(rowToDispute)
}

/** 全部异议（管理员清单，可按状态过滤），附工资条月份/实发。按时间倒序。 */
export function listAllDisputes(
  status?: 'open' | 'resolved' | null,
): Array<PayslipDispute> {
  const db = getDb()
  const clause = status ? 'WHERE d.status = @status' : ''
  const rows = db
    .prepare(
      `SELECT d.*, p.period AS period, p.net AS net
         FROM payslip_disputes d
         LEFT JOIN payslips p ON p.id = d.payslip_id
        ${clause}
        ORDER BY d.id DESC`,
    )
    .all(status ? { status } : {}) as Array<DisputeRow>
  return rows.map(rowToDispute)
}

/** 取单条异议（用于权限/存在性校验）。 */
export function getDispute(id: number): PayslipDispute | null {
  const db = getDb()
  const row = db
    .prepare('SELECT * FROM payslip_disputes WHERE id = ?')
    .get(id) as DisputeRow | undefined
  return row ? rowToDispute(row) : null
}

/**
 * 管理员处理异议：写回复（可空则保留原回复）并可标记解决。
 * resolve=true 置 status='resolved' + resolved_at；否则保持原状态。返回更新后的记录或 null。
 */
export function replyDispute(
  id: number,
  adminReply: string | null,
  markResolved: boolean,
): PayslipDispute | null {
  const db = getDb()
  const row = db
    .prepare(
      `UPDATE payslip_disputes SET
         admin_reply = COALESCE(@admin_reply, admin_reply),
         status = CASE WHEN @resolve = 1 THEN 'resolved' ELSE status END,
         resolved_at = CASE WHEN @resolve = 1 THEN datetime('now') ELSE resolved_at END
       WHERE id = @id
       RETURNING *`,
    )
    .get({
      id,
      admin_reply: adminReply?.trim() || null,
      resolve: markResolved ? 1 : 0,
    }) as DisputeRow | undefined
  return row ? rowToDispute(row) : null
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
