import type { UiLang } from '#/lib/i18n-server'
import { SETTING_KEYS, getSetting, getSettings, setSetting } from '#/lib/settings'

// 通知模板中心：把「发放/备注/催办/异议提交/异议处理」五类机器人消息统一为「内置双语 + 可自定义」模型。
//
// 每类通知有一个「模式」(mode)：
//   - 'zh'     用系统内置中文模板（只读，随版本更新）
//   - 'en'     用系统内置英文模板（只读，随版本更新）
//   - 'custom' 用管理员自定义文本（单一语言，固定快照）
// 发送语言由该模式决定（绕开「拿不到接收者语言」的平台约束，改由管理员对每类通知显式钦定）。
// 默认 mode = 'zh'。
//
// 存储：sys_settings，每类两个键 `notify_mode_<type>` 与 `notify_custom_<type>`。
// 兼容迁移：旧版仅「发放」可自定义，存于 SETTING_KEYS.notifyTemplate；首次读取 issued 时若新键未设而旧键存在，
// 视为 issued 的 mode='custom'、custom=旧值（不破坏旧数据，见 getNotifyConfig）。

export type NotifyType =
  | 'issued' // 发放/重发 → 员工
  | 'remark' // 备注更新 → 员工
  | 'reminder' // 催办未查看 → 员工
  | 'disputeRaised' // 员工提交异议 → 管理员
  | 'disputeReplied' // 管理员处理异议 → 员工

export type NotifyMode = 'zh' | 'en' | 'custom'

/** 接收对象：决定发给员工本人还是全体管理员。 */
export type Audience = 'employee' | 'admins'

export const NOTIFY_TYPES: ReadonlyArray<NotifyType> = [
  'issued',
  'remark',
  'reminder',
  'disputeRaised',
  'disputeReplied',
]

// 模板可用占位变量的双语标签（供设置界面展示/插入）。
const PLACEHOLDER_LABELS: Record<string, Record<UiLang, string>> = {
  nickname: { zh: '员工昵称', en: 'Employee name' },
  employee: { zh: '员工昵称', en: 'Employee name' },
  period: { zh: '工资月份（如 2026 年 6 月）', en: 'Pay period (e.g. June 2026)' },
  gross: { zh: '应发合计（¥）', en: 'Gross total (¥)' },
  deduction: { zh: '扣除合计（¥）', en: 'Total deductions (¥)' },
  net: { zh: '实发（¥）', en: 'Net pay (¥)' },
  remark: { zh: '备注', en: 'Remark' },
  message: { zh: '异议内容', en: 'Dispute content' },
  reply: { zh: '管理员回复', en: 'Admin reply' },
}

interface NotifyTypeDef {
  type: NotifyType
  audience: Audience
  /** 该类通知的名称/说明（双语，供设置界面）。 */
  label: Record<UiLang, string>
  desc: Record<UiLang, string>
  /** 模板内置双语文案（不含「打开入口」卡片，卡片在 lib/notify 发送时统一拼接）。 */
  builtin: Record<UiLang, string>
  /** 该类模板可用的占位变量 key（按出现顺序）。 */
  placeholders: ReadonlyArray<string>
}

export const NOTIFY_DEFS: Record<NotifyType, NotifyTypeDef> = {
  issued: {
    type: 'issued',
    audience: 'employee',
    label: { zh: '工资条发放/重发', en: 'Payslip issued / resent' },
    desc: {
      zh: '发放工资条或重发通知时，私信给员工。',
      en: 'Sent to the employee when a payslip is issued or the notice is resent.',
    },
    placeholders: ['nickname', 'period', 'gross', 'deduction', 'net', 'remark'],
    builtin: {
      zh: `📄 **{period} 工资条已发放**

{nickname} 你好，你的 {period} 工资条已发放：
- 应发合计：{gross}
- 扣除合计：{deduction}
- **实发：{net}**

如有疑问请联系管理员。`,
      en: `📄 **Payslip for {period} issued**

Hi {nickname}, your payslip for {period} has been issued:
- Gross total: {gross}
- Total deductions: {deduction}
- **Net pay: {net}**

Please contact the administrator if you have any questions.`,
    },
  },
  remark: {
    type: 'remark',
    audience: 'employee',
    label: { zh: '备注更新', en: 'Remark updated' },
    desc: {
      zh: '管理员追加备注并勾选「通知员工」时，私信给员工。',
      en: 'Sent to the employee when an admin adds a remark and opts to notify.',
    },
    placeholders: ['nickname', 'period', 'remark'],
    builtin: {
      zh: `📌 **{period} 工资条备注更新**

{nickname} 你好，你的 {period} 工资条有新的备注：
> {remark}`,
      en: `📌 **Remark updated on your {period} payslip**

Hi {nickname}, your payslip for {period} has a new remark:
> {remark}`,
    },
  },
  reminder: {
    type: 'reminder',
    audience: 'employee',
    label: { zh: '催办未查看', en: 'Unviewed reminder' },
    desc: {
      zh: '管理员对「已发放但未查看」的员工点催阅时，私信给员工。',
      en: 'Sent to the employee when an admin nudges an issued-but-unviewed payslip.',
    },
    placeholders: ['nickname', 'period'],
    builtin: {
      zh: `🔔 **{period} 工资条待查看**

{nickname} 你好，你的 {period} 工资条已发放但还未查看，请及时打开确认。`,
      en: `🔔 **Payslip for {period} awaiting your review**

Hi {nickname}, your payslip for {period} has been issued but not yet viewed. Please open and confirm it soon.`,
    },
  },
  disputeRaised: {
    type: 'disputeRaised',
    audience: 'admins',
    label: { zh: '员工提交异议', en: 'Dispute raised' },
    desc: {
      zh: '员工对工资条提交异议时，私信给全体管理员。',
      en: 'Sent to all admins when an employee raises a dispute on a payslip.',
    },
    placeholders: ['employee', 'period', 'net', 'message'],
    builtin: {
      zh: `⚠️ **{employee} 对 {period} 工资条提出异议**

{employee} 对 {period} 工资条（实发 {net}）提交了异议：
> {message}

请及时在工资条应用中处理。`,
      en: `⚠️ **{employee} raised a dispute on the {period} payslip**

{employee} submitted a dispute on the {period} payslip (net {net}):
> {message}

Please handle it in the Payslip app soon.`,
    },
  },
  disputeReplied: {
    type: 'disputeReplied',
    audience: 'employee',
    label: { zh: '异议处理回复', en: 'Dispute handled' },
    desc: {
      zh: '管理员回复或标记解决异议时，私信给提交异议的员工。',
      en: 'Sent to the employee when an admin replies to or resolves their dispute.',
    },
    placeholders: ['nickname', 'period', 'reply'],
    builtin: {
      zh: `💬 **你的 {period} 工资条异议有回复**

{nickname} 你好，管理员处理了你对 {period} 工资条的异议：
> {reply}`,
      en: `💬 **Update on your {period} payslip dispute**

Hi {nickname}, the admin has handled your dispute on the {period} payslip:
> {reply}`,
    },
  },
}

/** 占位变量列表（按某类型 + 语言取 label），供设置界面展示。 */
export function placeholdersOf(
  type: NotifyType,
  lang: UiLang = 'zh',
): Array<{ key: string; label: string }> {
  return NOTIFY_DEFS[type].placeholders.map((k) => ({
    key: k,
    label: PLACEHOLDER_LABELS[k]?.[lang] ?? k,
  }))
}

function modeKey(type: NotifyType): string {
  return `notify_mode_${type}`
}
function customKey(type: NotifyType): string {
  return `notify_custom_${type}`
}

/** 读取某类通知的模式与自定义文本（含旧版「发放」自定义的迁移兜底）。 */
export function getNotifyConfig(type: NotifyType): {
  mode: NotifyMode
  custom: string | null
} {
  const s = getSettings([modeKey(type), customKey(type)])
  const rawMode = s[modeKey(type)]
  let mode: NotifyMode =
    rawMode === 'en' || rawMode === 'custom' || rawMode === 'zh'
      ? rawMode
      : 'zh'
  let custom = s[customKey(type)] ?? null

  // 迁移：旧版仅「发放」可自定义（SETTING_KEYS.notifyTemplate）。新键未设时按 custom 处理。
  if (type === 'issued' && rawMode == null) {
    const legacy = getSetting(SETTING_KEYS.notifyTemplate)
    if (legacy && legacy.trim()) {
      mode = 'custom'
      custom = legacy
    }
  }
  return { mode, custom }
}

/** 保存某类通知的模式与自定义文本。custom 模式要求 custom 非空（调用方应已校验）。 */
export function setNotifyConfig(
  type: NotifyType,
  mode: NotifyMode,
  custom: string | null,
): void {
  setSetting(modeKey(type), mode)
  setSetting(customKey(type), mode === 'custom' ? (custom ?? '').trim() : null)
  // 迁移后清理旧键，避免双写歧义。
  if (type === 'issued') setSetting(SETTING_KEYS.notifyTemplate, null)
}

/**
 * 解析某类通知最终要发送的模板文本与「用于变量格式化 / 打开入口卡片」的语言。
 * custom 模式按中文格式化金额/日期（自定义文案语言未知，中文格式通用）。
 */
export function resolveTemplate(type: NotifyType): {
  text: string
  lang: UiLang
} {
  const { mode, custom } = getNotifyConfig(type)
  if (mode === 'custom' && custom && custom.trim()) {
    return { text: custom, lang: 'zh' }
  }
  const lang: UiLang = mode === 'en' ? 'en' : 'zh'
  return { text: NOTIFY_DEFS[type].builtin[lang], lang }
}

/** 列出所有类型的配置（供设置界面：含内置双语、当前模式/自定义、变量、标签）。 */
export function listNotifyConfigs(lang: UiLang = 'zh'): Array<{
  type: NotifyType
  audience: Audience
  label: string
  desc: string
  mode: NotifyMode
  custom: string | null
  builtinZh: string
  builtinEn: string
  placeholders: Array<{ key: string; label: string }>
}> {
  return NOTIFY_TYPES.map((type) => {
    const def = NOTIFY_DEFS[type]
    const cfg = getNotifyConfig(type)
    return {
      type,
      audience: def.audience,
      label: def.label[lang],
      desc: def.desc[lang],
      mode: cfg.mode,
      custom: cfg.custom,
      builtinZh: def.builtin.zh,
      builtinEn: def.builtin.en,
      placeholders: placeholdersOf(type, lang),
    }
  })
}
