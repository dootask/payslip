import { useEffect, useMemo, useRef, useState } from 'react'
import {
  CalendarClock,
  CheckCircle2,
  CircleAlert,
  Download,
  FileUp,
  Info,
  Loader2,
  Trash2,
  UsersRound,
} from 'lucide-react'
import { api, ApiError, getNeedConfirm } from '#/lib/api'
import { useT } from '#/lib/i18n'
import {
  alertError,
  confirm,
  pickUsers,
  resolveUserNames,
  toastError,
  toastSuccess,
} from '#/lib/dootask'
import {
  centsToYuan,
  currentPeriod,
  describeLocalSchedule,
  formatMoney,
  localInputToISO,
  localTimeZoneLabel,
  yuanToCents,
} from '#/lib/format'
import {
  downloadTemplate,
  parseSpreadsheet
  
} from '#/lib/import'
import type {ImportColumn} from '#/lib/import';
import type {
  BatchValidatedRow,
  PayslipItem,
  SalaryTemplate,
} from '#/lib/types'
import { ResponsiveModal } from '#/components/responsive-modal'
import { Button } from '#/components/ui/button'
import { Input } from '#/components/ui/input'
import { DateTimePicker, MonthPicker } from '#/components/ui/date-picker'
import { Badge } from '#/components/ui/badge'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '#/components/ui/table'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '#/components/ui/dropdown-menu'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '#/components/ui/select'

// 批量发放弹层：先用「导入文件 / 选择员工 + 套用模板」凑齐多行，再「校验」（解析员工、标红错误行），
// 最后「保存草稿 / 发放」逐行 upsert 到一个批次。金额按「元」录入、提交转「分」。

const AMOUNT_RE = /^\d+(\.\d{1,2})?$/

interface RowState {
  rid: number
  userId: number | null
  email: string | null
  name: string | null
  period: string
  amounts: Record<string, string> // 列名 → 「元」字符串
  remark: string
  status: 'idle' | 'ok' | 'error'
  resolvedName: string | null
  errors: Array<string>
}

function centsToInput(cents: number): string {
  return String(centsToYuan(cents))
}

// 并入新列：已有列在前，文件中新出现的列追加在后（按列名去重）。
function unionColumns(
  existing: Array<ImportColumn>,
  incoming: Array<ImportColumn>,
): Array<ImportColumn> {
  const seen = new Set(existing.map((c) => c.label))
  const out = [...existing]
  for (const c of incoming) {
    if (!seen.has(c.label)) {
      seen.add(c.label)
      out.push(c)
    }
  }
  return out
}

export function BatchIssueModal({
  open,
  onOpenChange,
  onSaved,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onSaved: () => void
}) {
  const { t } = useT()
  const [month, setMonth] = useState(currentPeriod())
  const [columns, setColumns] = useState<Array<ImportColumn>>([])
  const [rows, setRows] = useState<Array<RowState>>([])
  const [templates, setTemplates] = useState<Array<SalaryTemplate>>([])
  const [templateId, setTemplateId] = useState('') // 当前套用的模板（受控，便于回显与重新套用）
  const [seed, setSeed] = useState<Record<string, string>>({})
  const [scheduledAt, setScheduledAt] = useState('')
  const [validating, setValidating] = useState(false)
  const [submitting, setSubmitting] = useState<
    'draft' | 'scheduled' | 'issued' | null
  >(null)
  const ridRef = useRef(1)
  const fileRef = useRef<HTMLInputElement>(null)
  // 当前由「套用模板」贡献的列集合，用于切换模板时移除上个模板独有的列（保留导入/手动来源的列）。
  const templateColsRef = useRef<Set<string>>(new Set())

  // 打开时重置并拉模板。
  useEffect(() => {
    if (!open) return
    setMonth(currentPeriod())
    setColumns([])
    setRows([])
    setSeed({})
    setTemplateId('')
    templateColsRef.current = new Set()
    setScheduledAt('')
    ridRef.current = 1
    let cancelled = false
    api<Array<SalaryTemplate>>('/salary-templates')
      .then((list) => {
        if (!cancelled) setTemplates(list)
      })
      .catch(() => {
        /* 拉模板失败不阻塞 */
      })
    return () => {
      cancelled = true
    }
  }, [open])

  const busy = validating || submitting !== null

  // 任意编辑后该行回到「待校验」。
  function patchRow(rid: number, patch: Partial<RowState>) {
    setRows((rs) =>
      rs.map((r) =>
        r.rid === rid
          ? { ...r, ...patch, status: 'idle', errors: [] }
          : r,
      ),
    )
  }

  function removeRow(rid: number) {
    setRows((rs) => rs.filter((r) => r.rid !== rid))
  }

  function applyTemplate(id: string) {
    const tpl = templates.find((t) => String(t.id) === id)
    if (!tpl) return
    setTemplateId(id)
    const cols = tpl.items.map((it) => ({ label: it.label, type: it.type }))
    const newLabels = new Set(cols.map((c) => c.label))
    const prevTemplateCols = templateColsRef.current
    // 切换模板时：先移除「上个模板引入、且新模板不含」的列，保留导入/手动来源的列与新模板列，
    // 再并入新模板列（模板列在前）。这样高级工(2项)→标准月薪(3项)→切回高级工(2项)项目会正确增减。
    setColumns((prev) => {
      const kept = prev.filter(
        (c) => !prevTemplateCols.has(c.label) || newLabels.has(c.label),
      )
      return unionColumns(cols, kept)
    })
    templateColsRef.current = newLabels
    const s: Record<string, string> = {}
    for (const it of tpl.items) {
      if (it.defaultAmount != null) s[it.label] = centsToInput(it.defaultAmount)
    }
    setSeed(s)
    // 套用模板＝以该模板的默认金额覆盖其涉及的列（含已填值），这样在多个模板间来回切换都能重新生效；
    // 模板未涉及的列（如导入文件带来的其它列）保持不动。
    setRows((rs) =>
      rs.map((r) => {
        const amounts = { ...r.amounts }
        for (const [k, v] of Object.entries(s)) {
          amounts[k] = v
        }
        return { ...r, amounts, status: 'idle', errors: [] }
      }),
    )
  }

  async function addEmployees() {
    // 没有列时给一组默认列，保证有可填项。
    if (columns.length === 0) {
      setColumns([
        { label: t('batch.col.baseSalary'), type: 'earning' },
        { label: t('batch.col.incomeTax'), type: 'deduction' },
      ])
    }
    const res = await pickUsers([])
    let ids: Array<number> = []
    if (res.status === 'picked') {
      ids = res.ids
    } else if (res.status === 'standalone') {
      const raw = window.prompt(t('batch.standalonePrompt'))
      ids = (raw ?? '')
        .split(/[,，\s]+/)
        .map((s) => parseInt(s.trim(), 10))
        .filter((n) => Number.isFinite(n) && n > 0)
    }
    if (ids.length === 0) return
    setRows((rs) => {
      const existing = new Set(rs.map((r) => r.userId))
      const add: Array<RowState> = []
      for (const id of ids) {
        if (existing.has(id)) continue
        add.push({
          rid: ridRef.current++,
          userId: id,
          email: null,
          name: null,
          period: month,
          amounts: { ...seed },
          remark: '',
          status: 'idle',
          resolvedName: null,
          errors: [],
        })
      }
      return [...rs, ...add]
    })
    // 选完员工后解析真实昵称用于展示（selectUsers 只返回 userid），校验前即显示真实姓名。
    const names = await resolveUserNames(ids)
    const idSet = new Set(ids)
    setRows((rs) =>
      rs.map((r) =>
        r.userId && idSet.has(r.userId)
          ? { ...r, resolvedName: names[r.userId] ?? r.resolvedName }
          : r,
      ),
    )
  }

  async function onPickFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = '' // 允许重复选同一文件
    if (!file) return
    try {
      const parsed = await parseSpreadsheet(file)
      if (parsed.rows.length === 0) {
        await toastError(t('batch.import.noRows'))
        return
      }
      setColumns((prev) => unionColumns(prev, parsed.columns))
      setRows((rs) => [
        ...rs,
        ...parsed.rows.map((p) => ({
          rid: ridRef.current++,
          userId: p.userId,
          email: p.email,
          name: p.name,
          period: p.period || month,
          amounts: { ...p.amounts },
          remark: p.remark ?? '',
          status: 'idle' as const,
          resolvedName: null,
          errors: [] as Array<string>,
        })),
      ])
      await toastSuccess(t('batch.import.done', { n: parsed.rows.length }))
    } catch (err) {
      await alertError({
        title: t('batch.import.parseFailTitle'),
        content:
          err instanceof Error ? err.message : t('batch.import.parseFailHint'),
      })
    }
  }

  // 由行 + 列算出明细项与本地金额格式错误。
  function buildItems(row: RowState): {
    items: Array<PayslipItem>
    errs: Array<string>
  } {
    const items: Array<PayslipItem> = []
    const errs: Array<string> = []
    for (const c of columns) {
      const raw = (row.amounts[c.label] ?? '').trim()
      if (!raw) continue
      if (!AMOUNT_RE.test(raw)) {
        errs.push(t('batch.err.amountInvalid', { label: c.label }))
        continue
      }
      items.push({ label: c.label, amount: yuanToCents(raw), type: c.type })
    }
    return { items, errs }
  }

  function netOf(row: RowState): number {
    const { items } = buildItems(row)
    let net = 0
    for (const it of items) net += it.type === 'earning' ? it.amount : -it.amount
    return net
  }

  // 调后端校验（解析员工 + 合计 + 错误），回写每行状态；返回最新行用于提交。
  async function runValidate(): Promise<Array<RowState>> {
    if (rows.length === 0) {
      await toastError(t('batch.toast.noRows'))
      return rows
    }
    setValidating(true)
    try {
      const local = rows.map((row, i) => ({ i, ...buildItems(row) }))
      const payload = {
        rows: rows.map((row, i) => ({
          idx: i,
          userId: row.userId ?? undefined,
          email: row.email ?? undefined,
          name: row.name ?? undefined,
          period: row.period || month,
          items: local[i].items,
          remark: row.remark,
        })),
      }
      const results = await api<Array<BatchValidatedRow>>(
        '/payslips/batch/validate',
        { method: 'POST', json: payload },
      )
      const byIdx = new Map(results.map((r) => [r.idx, r]))
      const next = rows.map((row, i) => {
        const res = byIdx.get(i)
        const errors = [
          ...(res?.errors ?? [t('batch.err.validateFailed')]),
          ...local[i].errs,
        ]
        return {
          ...row,
          userId: res?.userId ?? row.userId,
          resolvedName: res?.employeeName ?? row.resolvedName,
          status: errors.length ? ('error' as const) : ('ok' as const),
          errors,
        }
      })
      setRows(next)
      return next
    } catch (e) {
      await alertError({
        title: t('batch.validate.failTitle'),
        content: e instanceof ApiError ? e.message : t('common.networkError'),
      })
      return rows
    } finally {
      setValidating(false)
    }
  }

  async function commit(status: 'draft' | 'scheduled' | 'issued') {
    // 定时发放：先校验整批共用的定时时间。
    let scheduledIso: string | null = null
    if (status === 'scheduled') {
      scheduledIso = localInputToISO(scheduledAt)
      if (!scheduledIso || new Date(scheduledIso).getTime() <= Date.now()) {
        await toastError(t('batch.schedule.invalid'))
        return
      }
    }
    const validated = await runValidate()
    const okRows = validated.filter((r) => r.status === 'ok' && r.userId)
    if (okRows.length === 0) {
      await toastError(t('batch.commit.noValidRows'))
      return
    }
    const bad = validated.length - okRows.length
    if (bad > 0) {
      const yes = await confirm({
        title: t('batch.commit.partialTitle'),
        content: t('batch.commit.partialContent', {
          bad,
          ok: okRows.length,
        }),
      })
      if (!yes) return
    }
    const submitOnce = (confirmFlag: boolean) =>
      api<{ total: number }>('/payslips/batch', {
        method: 'POST',
        json: {
          period: month,
          status,
          scheduledAt: scheduledIso,
          confirm: confirmFlag,
          rows: okRows.map((r) => ({
            idx: r.rid,
            userId: r.userId,
            period: r.period || month,
            items: buildItems(r).items,
            remark: r.remark,
          })),
        },
      })
    setSubmitting(status)
    try {
      let res: { total: number }
      try {
        res = await submitOnce(false)
      } catch (e) {
        // 整批成本超阈值 → 服务端要求二次确认；管理员确认后带 confirm=true 重试。
        const nc = getNeedConfirm(e)
        if (!nc) throw e
        const yes = await confirm({
          title: t('batch.commit.costTitle'),
          content: nc.error,
        })
        if (!yes) return
        res = await submitOnce(true)
      }
      await toastSuccess(
        status === 'draft'
          ? t('batch.commit.doneDraft', { n: res.total })
          : status === 'scheduled'
            ? t('batch.commit.doneScheduled', { n: res.total })
            : t('batch.commit.doneIssued', { n: res.total }),
      )
      onSaved()
      onOpenChange(false)
    } catch (e) {
      await alertError({
        title: t('batch.commit.submitFailTitle'),
        content: e instanceof ApiError ? e.message : t('common.networkError'),
      })
    } finally {
      setSubmitting(null)
    }
  }

  const okCount = useMemo(
    () => rows.filter((r) => r.status === 'ok').length,
    [rows],
  )
  const errCount = useMemo(
    () => rows.filter((r) => r.status === 'error').length,
    [rows],
  )

  function empLabel(row: RowState): string {
    if (row.resolvedName) return row.resolvedName
    if (row.userId) return `用户#${row.userId}`
    return row.email || row.name || t('batch.row.unspecified')
  }

  return (
    <ResponsiveModal
      open={open}
      onOpenChange={onOpenChange}
      title={t('batch.modal.title')}
      description={t('batch.modal.desc')}
      className="sm:max-w-5xl"
    >
      <div className="space-y-4">
        {/* B1：明确本插件不代算个税/社保，导入金额需自行算好。 */}
        <p className="flex items-start gap-1.5 rounded-md bg-muted px-3 py-2 text-xs text-muted-foreground">
          <Info className="mt-0.5 size-3.5 shrink-0" />
          <span>
            {t('batch.disclaimer')}
            <b className="font-medium text-foreground">
              {t('batch.disclaimer.bold')}
            </b>
            {t('batch.disclaimer.tail')}
          </span>
        </p>
        {/* 工具条：上排=表单字段（带标签，统一底对齐），下排=数据来源操作按钮，分排避免高低不齐。 */}
        <div className="space-y-3 rounded-md border bg-muted/30 p-3">
          {/* 字段区 */}
          <div className="flex flex-wrap items-end gap-x-4 gap-y-3">
            <div className="flex flex-col gap-1 text-sm">
              <span className="text-muted-foreground">{t('batch.defaultMonth')}</span>
              <MonthPicker value={month} onChange={setMonth} className="w-36" />
            </div>
            <div className="flex flex-col gap-1 text-sm">
              <span className="flex items-center gap-1.5 text-muted-foreground">
                {t('batch.scheduleTime', { tz: localTimeZoneLabel() })}
                {scheduledAt.trim() && (
                  <button
                    type="button"
                    className="underline hover:text-foreground"
                    onClick={() => setScheduledAt('')}
                  >
                    {t('common.cancel')}
                  </button>
                )}
              </span>
              <DateTimePicker value={scheduledAt} onChange={setScheduledAt} />
            </div>
            {templates.length > 0 && (
              <div className="flex flex-col gap-1 text-sm">
                <span className="text-muted-foreground">{t('batch.applyTemplate')}</span>
                <Select value={templateId} onValueChange={applyTemplate}>
                  <SelectTrigger className="w-40">
                    <SelectValue placeholder={t('batch.selectTemplate')} />
                  </SelectTrigger>
                  <SelectContent>
                    {templates.map((t) => (
                      <SelectItem key={t.id} value={String(t.id)}>
                        {t.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
          </div>
          {/* 操作区：数据来源 */}
          <div className="flex flex-wrap items-center gap-2 border-t pt-3">
            <Button
              type="button"
              variant="outline"
              onClick={addEmployees}
              disabled={busy}
            >
              <UsersRound className="size-4" /> {t('batch.selectEmployees')}
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => fileRef.current?.click()}
              disabled={busy}
            >
              <FileUp className="size-4" /> {t('batch.importFile')}
            </Button>
            <input
              ref={fileRef}
              type="file"
              accept=".xlsx,.csv"
              className="hidden"
              onChange={onPickFile}
            />
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button type="button" variant="ghost" disabled={busy}>
                  <Download className="size-4" /> {t('batch.downloadTemplate')}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => downloadTemplate(columns, 'xlsx')}>
                  Excel (.xlsx)
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => downloadTemplate(columns, 'csv')}>
                  CSV (.csv)
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>

        {/* 定时回显独占一行，避免插在工具条里把顶部各列挤得不水平。 */}
        {describeLocalSchedule(scheduledAt) && (
          <p className="text-xs text-muted-foreground">
            {t('batch.willIssueAt', {
              time: describeLocalSchedule(scheduledAt) ?? '',
            })}
          </p>
        )}

        {rows.length === 0 ? (
          <div className="rounded-md border border-dashed py-10 text-center text-sm text-muted-foreground">
            {t('batch.empty.line1')}
            <br />
            {t('batch.empty.line2')}
          </div>
        ) : (
          <>
            {/* 预览校验表：错误行标红，原因见「校验」列 */}
            <div className="max-h-[48vh] overflow-auto rounded-md border">
              <Table>
                <TableHeader className="sticky top-0 bg-background">
                  <TableRow>
                    <TableHead className="min-w-32">{t('common.employee')}</TableHead>
                    <TableHead className="w-28">{t('common.period')}</TableHead>
                    {columns.map((c) => (
                      <TableHead key={c.label} className="min-w-24">
                        <span className="flex items-center gap-1">
                          {c.label}
                          <Badge
                            variant={c.type === 'earning' ? 'success' : 'muted'}
                            className="px-1 py-0 text-[10px]"
                          >
                            {c.type === 'earning'
                              ? t('batch.tag.earning')
                              : t('batch.tag.deduction')}
                          </Badge>
                        </span>
                      </TableHead>
                    ))}
                    <TableHead className="w-24 text-right">{t('common.net')}</TableHead>
                    <TableHead className="min-w-28">{t('batch.col.validate')}</TableHead>
                    <TableHead className="w-10" />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((row) => (
                    <TableRow
                      key={row.rid}
                      className={
                        row.status === 'error'
                          ? 'bg-destructive/5 hover:bg-destructive/10'
                          : undefined
                      }
                    >
                      <TableCell className="font-medium">
                        {empLabel(row)}
                      </TableCell>
                      <TableCell>
                        <Input
                          value={row.period}
                          onChange={(e) =>
                            patchRow(row.rid, { period: e.target.value })
                          }
                          placeholder={month}
                          className="h-8 w-24"
                        />
                      </TableCell>
                      {columns.map((c) => (
                        <TableCell key={c.label}>
                          <Input
                            inputMode="decimal"
                            value={row.amounts[c.label] ?? ''}
                            onChange={(e) =>
                              patchRow(row.rid, {
                                amounts: {
                                  ...row.amounts,
                                  [c.label]: e.target.value,
                                },
                              })
                            }
                            className="h-8 w-20"
                          />
                        </TableCell>
                      ))}
                      <TableCell className="text-right tabular-nums">
                        {formatMoney(netOf(row))}
                      </TableCell>
                      <TableCell>
                        {row.status === 'idle' && (
                          <span className="text-xs text-muted-foreground">
                            {t('batch.row.pending')}
                          </span>
                        )}
                        {row.status === 'ok' && (
                          <span className="inline-flex items-center gap-1 text-xs text-green-600 dark:text-green-400">
                            <CheckCircle2 className="size-3.5" /> {t('batch.row.valid')}
                          </span>
                        )}
                        {row.status === 'error' && (
                          <span
                            className="inline-flex items-center gap-1 text-xs text-destructive"
                            title={row.errors.join('；')}
                          >
                            <CircleAlert className="size-3.5 shrink-0" />
                            {row.errors[0]}
                          </span>
                        )}
                      </TableCell>
                      <TableCell>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          onClick={() => removeRow(row.rid)}
                          aria-label={t('batch.row.deleteRow')}
                        >
                          <Trash2 className="size-4 text-muted-foreground" />
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>

            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
              <span>{t('batch.summary.total', { n: rows.length })}</span>
              {okCount > 0 && (
                <span className="text-green-600 dark:text-green-400">
                  {t('batch.summary.valid', { n: okCount })}
                </span>
              )}
              {errCount > 0 && (
                <span className="text-destructive">
                  {t('batch.summary.error', { n: errCount })}
                </span>
              )}
            </div>
          </>
        )}

        {/* 操作区 */}
        <div className="flex flex-wrap justify-end gap-2 pt-1">
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={busy}
          >
            {t('common.cancel')}
          </Button>
          <Button
            type="button"
            variant="secondary"
            onClick={runValidate}
            disabled={busy || rows.length === 0}
          >
            {validating && <Loader2 className="size-4 animate-spin" />}
            {t('batch.action.validate')}
          </Button>
          <Button
            type="button"
            variant="secondary"
            onClick={() => commit('draft')}
            disabled={busy || rows.length === 0}
          >
            {submitting === 'draft'
              ? t('batch.action.savingDraft')
              : t('batch.action.saveDraft')}
          </Button>
          {/* 填了定时时间 → 只显示「定时发放」；未填 → 只显示「发放」。 */}
          {scheduledAt.trim() ? (
            <Button
              type="button"
              onClick={() => commit('scheduled')}
              disabled={busy || rows.length === 0}
            >
              <CalendarClock className="size-4" />
              {submitting === 'scheduled'
                ? t('batch.action.scheduling')
                : t('batch.action.scheduleIssue')}
            </Button>
          ) : (
            <Button
              type="button"
              onClick={() => commit('issued')}
              disabled={busy || rows.length === 0}
            >
              {submitting === 'issued'
                ? t('batch.action.issuing')
                : t('batch.action.issue')}
            </Button>
          )}
        </div>
      </div>
    </ResponsiveModal>
  )
}
