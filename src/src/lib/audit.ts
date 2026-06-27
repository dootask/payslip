import { insertAuditLog } from '#/lib/db'

// 审计日志写入助手：把管理写操作的操作留痕落到 audit_log 表。
// 设计原则：审计是「旁路」，写入失败绝不阻断主业务——所有写入都在 try/catch 内吞掉异常。

export type AuditAction =
  | 'payslip.issue' // 录入/覆盖并直接发放，或状态转发放（含撤回后重发）
  | 'payslip.draft' // 录入/覆盖为草稿，或状态转草稿
  | 'payslip.schedule' // 录入/覆盖为定时发放
  | 'payslip.revoke' // 撤回
  | 'payslip.delete' // 删除
  | 'payslip.note' // 追加/更新备注
  | 'payslip.ack-archive' // 撤回/重发前归档已签收凭证（A3：签名/反馈快照入 payslip_ack_archive）
  | 'cost.override' // 管理员显式确认（confirm/force）后知情超阈值放行发放（A2）
  | 'cost.block' // 定时发放因超阈值被拦截、未发放（A2，无人值守告警留痕）
  | 'batch.commit' // 批量提交
  | 'batch.revoke' // 整批撤回（B3）
  | 'batch.draft' // 整批转草稿（B3）
  | 'batch.delete' // 删除仅含草稿的批次及其草稿行（B3）
  | 'payslip.renotify' // 通知失败后手动重发（B5）
  | 'dispute.open' // 员工提交异议（B4）
  | 'dispute.reply' // 管理员回复异议（B4）
  | 'dispute.resolve' // 管理员标记异议已解决（B4）
  | 'template.create'
  | 'template.update'
  | 'template.delete'
  | 'settings.cost' // 成本阈值 / 企业抬头
  | 'settings.notify-template' // 发放通知模板
  | 'settings.view-password' // 查看密码设置/清除
  | 'backup.create' // 生成数据备份（手动或每日自动）
  | 'backup.restore' // 用备份还原数据库（不可逆，覆盖当前库）
  | 'backup.delete' // 删除备份文件

export interface AuditEntry {
  actorUserId: number
  action: AuditAction
  targetType?:
    | 'payslip'
    | 'batch'
    | 'template'
    | 'settings'
    | 'dispute'
    | 'backup'
    | null
  targetId?: string | number | null
  /** 关键上下文：会被 JSON.stringify 落库（含 before/after、金额变化等）。 */
  detail?: unknown
}

/**
 * 记录一条审计日志。写入失败仅记日志、绝不抛错（不阻断主业务）。
 * detail 任意对象 → JSON 字符串；序列化失败则置空。
 */
export function audit(entry: AuditEntry): void {
  try {
    let detail: string | null = null
    if (entry.detail !== undefined && entry.detail !== null) {
      try {
        detail = JSON.stringify(entry.detail)
      } catch {
        detail = null
      }
    }
    insertAuditLog({
      actorUserId: entry.actorUserId,
      action: entry.action,
      targetType: entry.targetType ?? null,
      targetId: entry.targetId ?? null,
      detail,
    })
  } catch (e) {
    console.error('[payslip] audit write failed:', (e as Error).message)
  }
}
