import type { Locale } from 'date-fns'
import {
  de,
  enUS,
  fr,
  id,
  ja,
  ko,
  ru,
  zhCN,
  zhTW,
} from 'date-fns/locale'

// 轻量界面语言支持（当前主要服务于日期/月份选择器的本地化）。
// 语言由握手时 @dootask/tools 的 getLanguageName() 写入 <html data-lang>；脱离宿主默认中文。
// DooTask 语言码见 @dootask/tools 的 DooTaskLanguage：zh | zh-CHT | en | ko | ja | de | fr | id | ru。

export type Lang =
  | 'zh'
  | 'zh-CHT'
  | 'en'
  | 'ko'
  | 'ja'
  | 'de'
  | 'fr'
  | 'id'
  | 'ru'

const DEFAULT_LANG: Lang = 'zh'

// DooTask 语言码 → date-fns Locale（用于 react-day-picker 日历的月/星期名本地化）。
const DATE_FNS: Record<Lang, Locale> = {
  zh: zhCN,
  'zh-CHT': zhTW,
  en: enUS,
  ko,
  ja,
  de,
  fr,
  id,
  ru,
}

// DooTask 语言码 → BCP-47（用于 Intl.DateTimeFormat 生成月份名/年份等）。
const INTL: Record<Lang, string> = {
  zh: 'zh-CN',
  'zh-CHT': 'zh-TW',
  en: 'en-US',
  ko: 'ko',
  ja: 'ja',
  de: 'de',
  fr: 'fr',
  id: 'id',
  ru: 'ru',
}

/** 当前界面语言：读握手写入的 <html data-lang>，缺省中文。 */
export function currentLang(): Lang {
  if (typeof document !== 'undefined') {
    const l = document.documentElement.getAttribute('data-lang')
    if (l && l in DATE_FNS) return l as Lang
  }
  return DEFAULT_LANG
}

/** 握手成功后写入界面语言（来自主程序 getLanguageName）。 */
export function setLang(lang: string): void {
  if (typeof document === 'undefined') return
  if (lang in DATE_FNS) {
    document.documentElement.setAttribute('data-lang', lang)
  }
}

/** 当前语言对应的 date-fns Locale（供 react-day-picker 的 locale 属性）。 */
export function dateFnsLocale(): Locale {
  return DATE_FNS[currentLang()]
}

/** 当前语言对应的 BCP-47（供 Intl.DateTimeFormat）。 */
export function intlLocale(): string {
  return INTL[currentLang()]
}

// 日期/时间选择器内的少量 UI 文案。未覆盖语言回退英文；中文（简/繁）走 zh。
const DICT = {
  pickDate: { zh: '选择日期', en: 'Pick a date' },
  pickMonth: { zh: '选择月份', en: 'Pick a month' },
  time: { zh: '时间', en: 'Time' },
  confirm: { zh: '确定', en: 'OK' },
} as const

export function dt(key: keyof typeof DICT): string {
  const lang = currentLang()
  const entry = DICT[key]
  return lang === 'zh' || lang === 'zh-CHT' ? entry.zh : entry.en
}
