//  @ts-check

import { tanstackConfig } from '@tanstack/eslint-config'
import reactHooks from 'eslint-plugin-react-hooks'

export default [
  // 构建产物 / 生成目录不参与 lint。
  {
    ignores: [
      'eslint.config.js',
      'prettier.config.js',
      '.output/**',
      '.nitro/**',
      '.tanstack/**',
      'dist/**',
    ],
  },
  ...tanstackConfig,
  {
    plugins: { 'react-hooks': reactHooks },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
    },
  },
  {
    rules: {
      'import/no-cycle': 'off',
      'import/order': 'off',
      'sort-imports': 'off',
      '@typescript-eslint/array-type': 'off',
      '@typescript-eslint/require-await': 'off',
      'pnpm/json-enforce-catalog': 'off',
      // 本插件大量对「运行时不可信数据」做防御式校验：解析请求 JSON、按 key 取
      // Record/数组（如 counts.draft、wb.Sheets[name]、aoa[0]）。TS 未开
      // noUncheckedIndexedAccess 时把这些索引访问当作「必有值」，导致该规则把真正
      // 需要的运行时守卫误报为「多余条件」（删掉反而会引入 NaN/undefined bug）。
      // 故整库关闭此风格规则，保留防御式守卫。详见 NOTES.md 阶段7。
      '@typescript-eslint/no-unnecessary-condition': 'off',
    },
  },
]
