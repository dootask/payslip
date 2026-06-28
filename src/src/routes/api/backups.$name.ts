import { readFileSync } from 'node:fs'
import { createFileRoute } from '@tanstack/react-router'
import { forbidden, notFound, ok, resolveUser } from '#/lib/auth'
import { audit } from '#/lib/audit'
import { deleteBackup, resolveBackupPath, restoreBackup } from '#/lib/backup'
import { reqLang, st } from '#/lib/i18n-server'

// /apps/payslip/api/backups/$name
// GET    → 下载备份文件（仅管理员）。前端走鉴权过的 fetch→Blob（不用 ?uid= 直链，A1 后不信任它）。
// POST   → 用该备份还原数据库（仅管理员，不可逆：覆盖当前库）。
// DELETE → 删除该备份文件（仅管理员）。
export const Route = createFileRoute('/api/backups/$name')({
  server: {
    handlers: {
      GET: async ({
        request,
        params,
      }: {
        request: Request
        params: { name: string }
      }) => {
        const lang = reqLang(request)
        const user = await resolveUser(request)
        if (!user.isAdmin)
          return forbidden(
            st(lang, {
              zh: '仅管理员可下载备份',
              en: 'Only admins can download backups',
            }),
          )
        const full = resolveBackupPath(params.name)
        if (!full)
          return notFound(
            st(lang, { zh: '备份不存在', en: 'Backup not found' }),
          )
        const buf = readFileSync(full)
        return new Response(new Uint8Array(buf), {
          headers: {
            'content-type': 'application/octet-stream',
            'content-disposition': `attachment; filename="${params.name}"`,
            'content-length': String(buf.length),
          },
        })
      },

      POST: async ({
        request,
        params,
      }: {
        request: Request
        params: { name: string }
      }) => {
        const lang = reqLang(request)
        const user = await resolveUser(request)
        if (!user.isAdmin)
          return forbidden(
            st(lang, {
              zh: '仅管理员可还原备份',
              en: 'Only admins can restore backups',
            }),
          )
        if (!(await restoreBackup(params.name)))
          return notFound(
            st(lang, { zh: '备份不存在', en: 'Backup not found' }),
          )
        // 还原已重开库，审计写入还原后的（即当前）库——准确记录「此库于何时被哪个备份覆盖」。
        audit({
          actorUserId: user.userId,
          action: 'backup.restore',
          targetType: 'backup',
          targetId: params.name,
          detail: { via: 'manual' },
        })
        return ok({ restored: true })
      },

      DELETE: async ({
        request,
        params,
      }: {
        request: Request
        params: { name: string }
      }) => {
        const lang = reqLang(request)
        const user = await resolveUser(request)
        if (!user.isAdmin)
          return forbidden(
            st(lang, {
              zh: '仅管理员可删除备份',
              en: 'Only admins can delete backups',
            }),
          )
        if (!deleteBackup(params.name))
          return notFound(
            st(lang, { zh: '备份不存在', en: 'Backup not found' }),
          )
        audit({
          actorUserId: user.userId,
          action: 'backup.delete',
          targetType: 'backup',
          targetId: params.name,
          detail: {},
        })
        return ok({ deleted: true })
      },
    },
  },
})
