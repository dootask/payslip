import type { Payslip } from '#/lib/types'
import type { UiLang } from '#/lib/i18n-server'
import { markNotified } from '#/lib/db'
import { notifyUser, resolveUsers } from '#/lib/dootask-server'
import { formatMoney, formatPeriod } from '#/lib/format'
import { resolveTemplate } from '#/lib/notify-templates'

// 服务端：渲染并通过机器人私信发送工资条相关通知（发放/重发、备注、催办、异议提交/处理）。
// 所有发送都走 dootask-server.notifyUser，连不上主程序（独立模式）时优雅降级返回 false，绝不抛错。
//
// 语言策略：发送语言不再跟随操作者/接收者界面语言，而由「通知模板中心」每类通知的模式(mode)决定
//（zh / en 内置，或 custom 自定义）——见 lib/notify-templates。绕开「后端拿不到接收者语言」的平台约束。

// 通知里附带的「打开入口」：引导员工/管理员在站内打开本插件。
// 参照审批系统：不发外链，而是内嵌 open-micro-app 卡片——在 DooTask 聊天里点击，主程序即以 iframe 微应用方式站内打开。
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

/**
 * 发放/重发：给员工私信「工资条已发放」并在该条留痕通知状态。
 * 失败（独立模式/连不上主程序）仅记 failed，不抛错、不阻断发放主流程。返回是否成功送达。
 */
export async function notifyPayslipIssued(
  p: Payslip,
  nickname: string,
  operatorToken: string | null,
): Promise<boolean> {
  const { text, lang } = resolveTemplate('issued')
  const body = renderTemplate(text, buildVars(p, nickname, lang)) + APP_ENTRY[lang]
  const ok = await notifyUser(p.userId, body, operatorToken)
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
  const { text, lang } = resolveTemplate('remark')
  const vars = buildVars({ ...p, remark }, nickname, lang)
  const body = renderTemplate(text, vars) + APP_ENTRY[lang]
  const ok = await notifyUser(p.userId, body, operatorToken)
  markNotified(p.id, ok ? 'sent' : 'failed')
  return ok
}

/** 催办提醒：对「已发放但未查看」的员工再发一条提醒私信。 */
export async function notifyPayslipReminder(
  p: Payslip,
  nickname: string,
  operatorToken: string | null,
): Promise<boolean> {
  const { text, lang } = resolveTemplate('reminder')
  const body = renderTemplate(text, buildVars(p, nickname, lang)) + APP_ENTRY[lang]
  const ok = await notifyUser(p.userId, body, operatorToken)
  markNotified(p.id, ok ? 'sent' : 'failed')
  return ok
}

/**
 * 员工提交异议 → 私信全体管理员。adminIds 为空（无配置名单 = 所有人皆管理员）时不发，避免群发炸群。
 * 异议类通知不写 markNotified（那是工资条「发放」通知状态，与异议无关）。返回是否至少送达一人。
 */
export async function notifyDisputeRaised(
  p: Pick<Payslip, 'period' | 'net'>,
  employeeName: string,
  message: string,
  adminIds: Array<number>,
  operatorToken: string | null,
): Promise<boolean> {
  if (adminIds.length === 0) return false
  const { text, lang } = resolveTemplate('disputeRaised')
  const vars: Record<string, string> = {
    employee: employeeName,
    period: formatPeriod(p.period, lang),
    net: formatMoney(p.net, lang),
    message,
  }
  const body = renderTemplate(text, vars) + APP_ENTRY[lang]
  let any = false
  for (const adminId of adminIds) {
    if (await notifyUser(adminId, body, operatorToken)) any = true
  }
  return any
}

/**
 * 管理员处理异议 → 私信提交异议的员工。仅标记解决而无回复时，reply 用默认句兜底。
 * 异议类通知不写 markNotified。返回是否成功送达。
 */
export async function notifyDisputeReplied(
  p: Pick<Payslip, 'userId' | 'period'>,
  nickname: string,
  reply: string | null,
  resolved: boolean,
  operatorToken: string | null,
): Promise<boolean> {
  const { text, lang } = resolveTemplate('disputeReplied')
  const fallback =
    lang === 'zh'
      ? '管理员已将该异议标记为已解决。'
      : 'The admin marked this dispute as resolved.'
  const replyText = reply && reply.trim() ? reply : resolved ? fallback : ''
  const vars: Record<string, string> = {
    nickname,
    period: formatPeriod(p.period, lang),
    reply: replyText,
  }
  const body = renderTemplate(text, vars) + APP_ENTRY[lang]
  return notifyUser(p.userId, body, operatorToken)
}

/**
 * 批量解析昵称的小助手：返回 id→昵称（独立模式为占位名）。
 * 供批量发放通知 / 异议通知时一次性取员工昵称。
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
