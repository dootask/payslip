import { HeadContent, Scripts, createRootRoute } from '@tanstack/react-router'
import { AppShell } from '#/components/app-shell'
import { pick } from '#/lib/i18n'

import appCss from '../styles.css?url'

// 首屏渲染前同步定主题，避免黑色背景闪烁。优先级：URL ?theme=（主程序 iframe 传入的权威值）> localStorage > 系统配色。
const THEME_INIT_SCRIPT = `(function(){try{var qp=new URLSearchParams(window.location.search).get('theme');var stored=window.localStorage.getItem('theme');var mode=(qp==='light'||qp==='dark'||qp==='auto')?qp:((stored==='light'||stored==='dark'||stored==='auto')?stored:'auto');var prefersDark=window.matchMedia('(prefers-color-scheme: dark)').matches;var resolved=mode==='auto'?(prefersDark?'dark':'light'):mode;var root=document.documentElement;root.classList.remove('light','dark');root.classList.add(resolved);root.style.colorScheme=resolved;}catch(e){}})();`

// 首屏渲染前同步定界面语言：URL ?lang 写入 <html data-lang> 并标记来源=url（优先级最高，握手不再覆盖）。
// 菜单 URL 始终带 lang={system_lang}，故首屏即有语言。判定 zh/en 折叠在 lib/i18n.ts 的 uiLang()。
const LANG_INIT_SCRIPT = `(function(){try{var qp=new URLSearchParams(window.location.search).get('lang');if(qp){var root=document.documentElement;root.setAttribute('data-lang',qp);root.setAttribute('data-lang-src','url');}}catch(e){}})();`

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: 'utf-8' },
      {
        name: 'viewport',
        content: 'width=device-width, initial-scale=1, viewport-fit=cover',
      },
      { title: pick('工资条', 'Payslip') },
    ],
    links: [{ rel: 'stylesheet', href: appCss }],
  }),
  shellComponent: RootDocument,
})

function RootDocument({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-CN" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
        <script dangerouslySetInnerHTML={{ __html: LANG_INIT_SCRIPT }} />
        <HeadContent />
      </head>
      <body className="font-sans antialiased">
        <AppShell>{children}</AppShell>
        <Scripts />
      </body>
    </html>
  )
}
