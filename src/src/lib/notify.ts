import type { Payslip } from '#/lib/types'
import type { UiLang } from '#/lib/i18n-server'
import { SETTING_KEYS, getSetting, setSetting } from '#/lib/settings'
import { markNotified } from '#/lib/db'
import { notifyUser, resolveUsers } from '#/lib/dootask-server'
import { formatMoney, formatPeriod } from '#/lib/format'

// 服务端：渲染并通过机器人私信发送工资条相关通知（发放/重发、备注、催办）。
// 所有发送都走 dootask-server.notifyUser，连不上主程序（独立模式）时优雅降级返回 false，绝不抛错。
//
// 通知语言策略（假设，见任务报告）：人工发放/重发/备注/催办 — 取操作者界面语言（x-lang，由路由的 reqLang 传入）；
// 定时自动发放（schedule-job，无请求上下文）— 取系统默认中文（'zh'）。
// 管理员自定义模板（sys_settings 单条字符串）按管理员书写语言原样使用，与上面的默认模板互斥。

// 通知里附带的「打开入口」：引导员工查看完整工资条。
// 参照审批系统：不发外链，而是内嵌 open-micro-app 卡片——员工在 DooTask 聊天里点击，
// 主程序即以 iframe 微应用方式在站内直接打开本插件（appid=payslip），而非跳转浏览器链接。
// {system_theme}/{system_lang} 由主程序运行时替换；脱离 DooTask 的环境下这段仅作普通文本，不影响阅读。
const APP_LABEL: Record<UiLang, string> = {
  zh: '查看工资条',
  en: 'View payslip',
}
function buildAppEntry(label: string): string {
  const appConfig = JSON.stringify({
    id: 'payslip',
    name: 'payslip-detail',
    immersive: true,
    keep_alive: false,
    url_type: 'iframe',
    // 尾斜杠不可省：无斜杠会被服务端 301 到带斜杠版本，且该重定向 Location 为绝对 http://，
    // 在 https 主程序里会触发 Mixed Content 被拦截、iframe 一直 loading。带斜杠直达 200。
    url: '/apps/payslip/?theme={system_theme}&lang={system_lang}',
  })
  return `\n\n> <div class="open-micro-app" data-app-config='${appConfig}'>👉 ${label}</div>`
}
const APP_ENTRY: Record<UiLang, string> = {
  zh: buildAppEntry(APP_LABEL.zh),
  en: buildAppEntry(APP_LABEL.en),
}

// 发放/重发通知的默认文案模板（双语）。管理员可在「通知模板」里改写；变量占位见 PLACEHOLDERS。
export const DEFAULT_NOTIFY_TEMPLATE: Record<UiLang, string> = {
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
}

/** 取某语言的默认发放模板。 */
export function defaultNotifyTemplate(lang: UiLang = 'zh'): string {
  return DEFAULT_NOTIFY_TEMPLATE[lang]
}

// 模板可用变量（用于前端预览/帮助展示）。label 双语。
const PLACEHOLDER_DEFS: ReadonlyArray<{
  key: string
  label: Record<UiLang, string>
}> = [
  { key: 'nickname', label: { zh: '员工昵称', en: 'Employee name' } },
  {
    key: 'period',
    label: {
      zh: '工资月份（如 2026 年 6 月）',
      en: 'Pay period (e.g. June 2026)',
    },
  },
  { key: 'gross', label: { zh: '应发合计（¥）', en: 'Gross total (¥)' } },
  { key: 'deduction', label: { zh: '扣除合计（¥）', en: 'Total deductions (¥)' } },
  { key: 'net', label: { zh: '实发（¥）', en: 'Net pay (¥)' } },
  { key: 'remark', label: { zh: '备注', en: 'Remark' } },
]

/** 占位变量列表（按语言取 label）。 */
export function getPlaceholders(
  lang: UiLang = 'zh',
): Array<{ key: string; label: string }> {
  return PLACEHOLDER_DEFS.map((p) => ({ key: p.key, label: p.label[lang] }))
}

/** 取当前发放通知模板（管理员自定义优先，否则按语言取默认）。 */
export function getNotifyTemplate(lang: UiLang = 'zh'): string {
  const v = getSetting(SETTING_KEYS.notifyTemplate)
  return v && v.trim() ? v : defaultNotifyTemplate(lang)
}

/** 保存发放通知模板；传空/与任一语言默认相同则清除自定义（回落默认）。 */
export function setNotifyTemplate(template: string | null): void {
  const t = (template ?? '').trim()
  const isDefault =
    !t ||
    t === DEFAULT_NOTIFY_TEMPLATE.zh ||
    t === DEFAULT_NOTIFY_TEMPLATE.en
  setSetting(SETTING_KEYS.notifyTemplate, isDefault ? null : t)
}

/** 用 {key} 占位替换；未知占位原样保留。 */
export function renderTemplate(
  tpl: string,
  vars: Record<string, string>,
): string {
  return tpl.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? vars[k] : m))
}

/** 据一条工资条 + 员工昵称构造模板变量值（金额/月份按语言格式化）。 */
export function buildVars(
  p: Pick<Payslip, 'period' | 'gross' | 'deduction' | 'net' | 'remark'>,
  nickname: string,
  lang: UiLang = 'zh',
): Record<string, string> {
  return {
    nickname,
    period: formatPeriod(p.period, lang),
    gross: formatMoney(p.gross, lang),
    deduction: formatMoney(p.deduction, lang),
    net: formatMoney(p.net, lang),
    remark: p.remark ?? '',
  }
}

/** 用样例数据渲染模板（前端预览用，不发送）。预览以友好文案代替内嵌卡片 HTML。 */
export function previewTemplate(tpl: string, lang: UiLang = 'zh'): string {
  const sampleRemark = lang === 'zh' ? '示例备注' : 'Sample remark'
  const sampleName = lang === 'zh' ? '张三' : 'John Doe'
  const hint =
    lang === 'zh'
      ? `（消息中会附带可点击卡片，在 DooTask 内打开工资条）`
      : `(the message includes a clickable card to open the payslip inside DooTask)`
  return (
    renderTemplate(
      tpl,
      buildVars(
        { period: '2026-06', gross: 1_500_000, deduction: 230_000, net: 1_270_000, remark: sampleRemark },
        sampleName,
        lang,
      ),
    ) + `\n\n👉 ${APP_LABEL[lang]}${hint}`
  )
}

/**
 * 发放/重发：给员工私信「工资条已发放」并在该条留痕通知状态。
 * 失败（独立模式/连不上主程序）仅记 failed，不抛错、不阻断发放主流程。
 * 返回是否成功送达。
 */
export async function notifyPayslipIssued(
  p: Payslip,
  nickname: string,
  operatorToken: string | null,
  lang: UiLang = 'zh',
): Promise<boolean> {
  const text =
    renderTemplate(getNotifyTemplate(lang), buildVars(p, nickname, lang)) +
    APP_ENTRY[lang]
  const ok = await notifyUser(p.userId, text, operatorToken)
  markNotified(p.id, ok ? 'sent' : 'failed')
  return ok
}

/** 备注更新通知：管理员追加备注并勾选「通知员工」时发送。 */
export async function notifyPayslipRemark(
  p: Payslip,
  nickname: string,
  remark: string,
  operatorToken: string | null,
  lang: UiLang = 'zh',
): Promise<boolean> {
  const vars = buildVars({ ...p, remark }, nickname, lang)
  const tpl =
    lang === 'zh'
      ? `📌 **{period} 工资条备注更新**

{nickname} 你好，你的 {period} 工资条有新的备注：
> {remark}`
      : `📌 **Remark updated on your {period} payslip**

Hi {nickname}, your payslip for {period} has a new remark:
> {remark}`
  const text = renderTemplate(tpl, vars) + APP_ENTRY[lang]
  const ok = await notifyUser(p.userId, text, operatorToken)
  markNotified(p.id, ok ? 'sent' : 'failed')
  return ok
}

/** 催办提醒：对「已发放但未查看」的员工再发一条提醒私信。 */
export async function notifyPayslipReminder(
  p: Payslip,
  nickname: string,
  operatorToken: string | null,
  lang: UiLang = 'zh',
): Promise<boolean> {
  const tpl =
    lang === 'zh'
      ? `🔔 **{period} 工资条待查看**

{nickname} 你好，你的 {period} 工资条已发放但还未查看，请及时打开确认。`
      : `🔔 **Payslip for {period} awaiting your review**

Hi {nickname}, your payslip for {period} has been issued but not yet viewed. Please open and confirm it soon.`
  const text = renderTemplate(tpl, buildVars(p, nickname, lang)) + APP_ENTRY[lang]
  const ok = await notifyUser(p.userId, text, operatorToken)
  markNotified(p.id, ok ? 'sent' : 'failed')
  return ok
}

/**
 * 批量解析昵称的小助手：返回 id→昵称（独立模式为占位名）。
 * 供批量发放通知时一次性取多名员工昵称。
 */
export async function nicknamesOf(
  ids: Array<number>,
  token: string | null,
): Promise<Record<number, string>> {
  const map = await resolveUsers(ids, token)
  const out: Record<number, string> = {}
  for (const id of ids) out[id] = map[id]?.nickname || `用户#${id}`
  return out
}
