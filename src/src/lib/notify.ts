import type { Payslip } from '#/lib/types'
import { SETTING_KEYS, getSetting, setSetting } from '#/lib/settings'
import { markNotified } from '#/lib/db'
import { notifyUser, resolveUsers } from '#/lib/dootask-server'
import { formatMoney, formatPeriod } from '#/lib/format'

// 服务端：渲染并通过机器人私信发送工资条相关通知（发放/重发、备注、催办）。
// 所有发送都走 dootask-server.notifyUser，连不上主程序（独立模式）时优雅降级返回 false，绝不抛错。

// 通知里附带的「打开入口」：引导员工查看完整工资条。
// 参照审批系统：不发外链，而是内嵌 open-micro-app 卡片——员工在 DooTask 聊天里点击，
// 主程序即以 iframe 微应用方式在站内直接打开本插件（appid=payslip），而非跳转浏览器链接。
// {system_theme}/{system_lang} 由主程序运行时替换；脱离 DooTask 的环境下这段仅作普通文本，不影响阅读。
const APP_LABEL = '查看工资条'
function buildAppEntry(label: string = APP_LABEL): string {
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
const APP_ENTRY = buildAppEntry()

// 发放/重发通知的默认文案模板。管理员可在「通知模板」里改写；支持的变量占位见 PLACEHOLDERS。
export const DEFAULT_NOTIFY_TEMPLATE = `📄 **{period} 工资条已发放**

{nickname} 你好，你的 {period} 工资条已发放：
- 应发合计：{gross}
- 扣除合计：{deduction}
- **实发：{net}**

如有疑问请联系管理员。`

// 模板可用变量（用于前端预览/帮助展示）。
export const PLACEHOLDERS = [
  { key: 'nickname', label: '员工昵称' },
  { key: 'period', label: '工资月份（如 2026 年 6 月）' },
  { key: 'gross', label: '应发合计（¥）' },
  { key: 'deduction', label: '扣除合计（¥）' },
  { key: 'net', label: '实发（¥）' },
  { key: 'remark', label: '备注' },
] as const

/** 取当前发放通知模板（管理员自定义优先，否则默认）。 */
export function getNotifyTemplate(): string {
  const v = getSetting(SETTING_KEYS.notifyTemplate)
  return v && v.trim() ? v : DEFAULT_NOTIFY_TEMPLATE
}

/** 保存发放通知模板；传空/与默认相同则清除自定义（回落默认）。 */
export function setNotifyTemplate(template: string | null): void {
  const t = (template ?? '').trim()
  setSetting(SETTING_KEYS.notifyTemplate, !t || t === DEFAULT_NOTIFY_TEMPLATE ? null : t)
}

/** 用 {key} 占位替换；未知占位原样保留。 */
export function renderTemplate(
  tpl: string,
  vars: Record<string, string>,
): string {
  return tpl.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? vars[k] : m))
}

/** 据一条工资条 + 员工昵称构造模板变量值（金额格式化为 ¥元）。 */
export function buildVars(
  p: Pick<Payslip, 'period' | 'gross' | 'deduction' | 'net' | 'remark'>,
  nickname: string,
): Record<string, string> {
  return {
    nickname,
    period: formatPeriod(p.period),
    gross: formatMoney(p.gross),
    deduction: formatMoney(p.deduction),
    net: formatMoney(p.net),
    remark: p.remark ?? '',
  }
}

/** 用样例数据渲染模板（前端预览用，不发送）。预览以友好文案代替内嵌卡片 HTML。 */
export function previewTemplate(tpl: string): string {
  return (
    renderTemplate(
      tpl,
      buildVars(
        { period: '2026-06', gross: 1_500_000, deduction: 230_000, net: 1_270_000, remark: '示例备注' },
        '张三',
      ),
    ) + `\n\n👉 ${APP_LABEL}（消息中会附带可点击卡片，在 DooTask 内打开工资条）`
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
): Promise<boolean> {
  const text = renderTemplate(getNotifyTemplate(), buildVars(p, nickname)) + APP_ENTRY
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
): Promise<boolean> {
  const vars = buildVars({ ...p, remark }, nickname)
  const text =
    renderTemplate(
      `📌 **{period} 工资条备注更新**

{nickname} 你好，你的 {period} 工资条有新的备注：
> {remark}`,
      vars,
    ) + APP_ENTRY
  const ok = await notifyUser(p.userId, text, operatorToken)
  markNotified(p.id, ok ? 'sent' : 'failed')
  return ok
}

/** 催办提醒：对「已发放但未查看」的员工再发一条提醒私信。 */
export async function notifyPayslipReminder(
  p: Payslip,
  nickname: string,
  operatorToken: string | null,
): Promise<boolean> {
  const text =
    renderTemplate(
      `🔔 **{period} 工资条待查看**

{nickname} 你好，你的 {period} 工资条已发放但还未查看，请及时打开确认。`,
      buildVars(p, nickname),
    ) + APP_ENTRY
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
