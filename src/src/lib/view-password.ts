import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'
import { SETTING_KEYS, getSetting, setSetting } from '#/lib/settings'
import type { Payslip } from '#/lib/types'

// 「查看密码」策略：**全局单一查看密码**（管理员设置一个，全员通用），而非按员工。
// 取舍：全局密码只需一处设置/重置、零按员工维护成本，足以满足「随手瞥屏看不到金额、需主动输入」的目标；
// 按员工密码维护成本高、收益有限，故二选一选全局（详见 NOTES 阶段5）。
//
// 存储：密码**哈希**存 sys_settings（key=view_password_hash），格式 'saltHex:hashHex'（scrypt N=16384）。
// 明文绝不落库；校验用 timingSafeEqual 防计时侧信道。
// 服务端在「员工拉取自己工资条」时据此脱敏（金额清零、locked=true），员工输入正确密码后随请求头
// x-view-password 透传，服务端逐请求校验通过才返回真实金额（详见各 payslips GET 路由）。

const KEYLEN = 32

/** 是否已设置全局查看密码（启用了密码保护）。 */
export function isViewPasswordSet(): boolean {
  const v = getSetting(SETTING_KEYS.viewPassword)
  return !!(v && v.includes(':'))
}

/**
 * 设置/重置/清除全局查看密码。
 * - 传非空字符串 → 生成新盐 + scrypt 哈希后存储。
 * - 传 null 或空字符串 → 清除（停用密码保护）。
 */
export function setViewPassword(plain: string | null): void {
  const pw = (plain ?? '').trim()
  if (!pw) {
    setSetting(SETTING_KEYS.viewPassword, null)
    return
  }
  const salt = randomBytes(16)
  const hash = scryptSync(pw, salt, KEYLEN)
  setSetting(
    SETTING_KEYS.viewPassword,
    `${salt.toString('hex')}:${hash.toString('hex')}`,
  )
}

/** 校验明文是否匹配已设置的查看密码。未设置密码时一律返回 true（无保护＝放行）。 */
export function verifyViewPassword(plain: string | null): boolean {
  const stored = getSetting(SETTING_KEYS.viewPassword)
  if (!stored || !stored.includes(':')) return true // 未启用密码 → 放行
  const pw = (plain ?? '').trim()
  if (!pw) return false
  const [saltHex, hashHex] = stored.split(':')
  try {
    const salt = Buffer.from(saltHex, 'hex')
    const expected = Buffer.from(hashHex, 'hex')
    const actual = scryptSync(pw, salt, expected.length)
    return expected.length === actual.length && timingSafeEqual(expected, actual)
  } catch {
    return false
  }
}

/**
 * 脱敏一条工资条供「未解锁的员工」查看：金额清零、明细/备注/反馈清空、locked=true。
 * 保留 period/status/各时间字段，使前端仍能列出并弹出密码门。
 */
export function redactPayslip(p: Payslip): Payslip {
  return {
    ...p,
    gross: 0,
    deduction: 0,
    net: 0,
    items: [],
    remark: null,
    feedback: null,
    locked: true,
  }
}
