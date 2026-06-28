// 服务端 i18n：据请求头 x-lang 折叠为中/英两套，给「返回用户的错误消息 / 通知模板」取词。
// 前端 api 客户端统一带 x-lang（见 lib/api.ts）。判定规则同前端：含 "zh" → zh，否则 en；缺省 zh。

export type UiLang = 'zh' | 'en'

/** 据请求头 x-lang 判定语言（含 "zh" → zh，否则 en）；无头时默认 zh（系统默认语言）。 */
export function reqLang(request: Request): UiLang {
  const l = request.headers.get('x-lang') || 'zh'
  return l.startsWith('zh') ? 'zh' : 'en'
}

/** 按语言二选一取词。 */
export function st(lang: UiLang, m: { zh: string; en: string }): string {
  return lang === 'zh' ? m.zh : m.en
}
