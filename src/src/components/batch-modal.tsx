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
import {
  alertError,
  confirm,
  pickUsers,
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
  const [month, setMonth] = useState(currentPeriod())
  const [columns, setColumns] = useState<Array<ImportColumn>>([])
  const [rows, setRows] = useState<Array<RowState>>([])
  const [templates, setTemplates] = useState<Array<SalaryTemplate>>([])
  const [seed, setSeed] = useState<Record<string, string>>({})
  const [scheduledAt, setScheduledAt] = useState('')
  const [validating, setValidating] = useState(false)
  const [submitting, setSubmitting] = useState<
    'draft' | 'scheduled' | 'issued' | null
  >(null)
  const ridRef = useRef(1)
  const fileRef = useRef<HTMLInputElement>(null)

  // 打开时重置并拉模板。
  useEffect(() => {
    if (!open) return
    setMonth(currentPeriod())
    setColumns([])
    setRows([])
    setSeed({})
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
    const cols = tpl.items.map((it) => ({ label: it.label, type: it.type }))
    setColumns((prev) => unionColumns(cols, prev))
    const s: Record<string, string> = {}
    for (const it of tpl.items) {
      if (it.defaultAmount != null) s[it.label] = centsToInput(it.defaultAmount)
    }
    setSeed(s)
    // 给已有行补默认金额（仅填空列），方便选模板后批量预填。
    setRows((rs) =>
      rs.map((r) => {
        const amounts = { ...r.amounts }
        for (const [k, v] of Object.entries(s)) {
          if (!amounts[k]) amounts[k] = v
        }
        return { ...r, amounts, status: 'idle', errors: [] }
      }),
    )
  }

  async function addEmployees() {
    // 没有列时给一组默认列，保证有可填项。
    if (columns.length === 0) {
      setColumns([
        { label: '基本工资', type: 'earning' },
        { label: '个人所得税', type: 'deduction' },
      ])
    }
    const res = await pickUsers([])
    let ids: Array<number> = []
    if (res.status === 'picked') {
      ids = res.ids
    } else if (res.status === 'standalone') {
      const raw = window.prompt('输入员工用户ID，多个用逗号分隔（独立模式）')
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
  }

  async function onPickFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = '' // 允许重复选同一文件
    if (!file) return
    try {
      const parsed = await parseSpreadsheet(file)
      if (parsed.rows.length === 0) {
        await toastError('未从文件中解析到数据行')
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
      await toastSuccess(`已导入 ${parsed.rows.length} 行`)
    } catch (err) {
      await alertError({
        title: '文件解析失败',
        content:
          err instanceof Error ? err.message : '请确认文件为 .xlsx 或 .csv',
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
        errs.push(`「${c.label}」金额无效`)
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
      await toastError('请先导入文件或添加员工')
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
        const errors = [...(res?.errors ?? ['校验失败']), ...local[i].errs]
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
        title: '校验失败',
        content: e instanceof ApiError ? e.message : '请稍后重试',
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
        await toastError('请选择晚于当前时间的定时发放时间')
        return
      }
    }
    const validated = await runValidate()
    const okRows = validated.filter((r) => r.status === 'ok' && r.userId)
    if (okRows.length === 0) {
      await toastError('没有可提交的有效行，请先修正标红的行')
      return
    }
    const bad = validated.length - okRows.length
    if (bad > 0) {
      const yes = await confirm({
        title: '部分行存在错误',
        content: `有 ${bad} 行无效将被跳过，仅提交 ${okRows.length} 行，是否继续？`,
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
        const yes = await confirm({ title: '超出成本阈值', content: nc.error })
        if (!yes) return
        res = await submitOnce(true)
      }
      await toastSuccess(
        `已${
          status === 'draft'
            ? '保存草稿'
            : status === 'scheduled'
              ? '设为定时发放'
              : '发放'
        } ${res.total} 条`,
      )
      onSaved()
      onOpenChange(false)
    } catch (e) {
      await alertError({
        title: '提交失败',
        content: e instanceof ApiError ? e.message : '请稍后重试',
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
    return row.email || row.name || '（未指定）'
  }

  return (
    <ResponsiveModal
      open={open}
      onOpenChange={onOpenChange}
      title="批量发放工资条"
      description="导入 Excel/CSV 或选择员工凑齐多行，校验无误后保存草稿或发放。"
      className="sm:max-w-5xl"
    >
      <div className="space-y-4">
        {/* B1：明确本插件不代算个税/社保，导入金额需自行算好。 */}
        <p className="flex items-start gap-1.5 rounded-md bg-muted px-3 py-2 text-xs text-muted-foreground">
          <Info className="mt-0.5 size-3.5 shrink-0" />
          <span>
            表格内金额需自行算好后填写：本插件仅用于工资条发放 / 展示 / 签收，
            <b className="font-medium text-foreground">
              不代算个税、社保及累计预扣
            </b>
            。
          </span>
        </p>
        {/* 工具条 */}
        <div className="flex flex-wrap items-end gap-2">
          <div className="flex flex-col gap-1 text-sm">
            <span className="text-muted-foreground">默认月份</span>
            <MonthPicker
              value={month}
              onChange={setMonth}
              className="w-36"
            />
          </div>
          <div className="flex flex-col gap-1 text-sm">
            <span className="text-muted-foreground">
              定时发放时间（选填）· 按你当前时区（{localTimeZoneLabel()}）
            </span>
            <DateTimePicker value={scheduledAt} onChange={setScheduledAt} />
            {describeLocalSchedule(scheduledAt) && (
              <span className="text-xs text-muted-foreground">
                将于本地时间 {describeLocalSchedule(scheduledAt)} 发放
              </span>
            )}
          </div>
          {templates.length > 0 && (
            <div className="flex flex-col gap-1 text-sm">
              <span className="text-muted-foreground">套用模板</span>
              <Select onValueChange={applyTemplate}>
                <SelectTrigger className="w-40">
                  <SelectValue placeholder="选择模板" />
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
          <Button
            type="button"
            variant="outline"
            onClick={addEmployees}
            disabled={busy}
          >
            <UsersRound className="size-4" /> 选择员工
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={() => fileRef.current?.click()}
            disabled={busy}
          >
            <FileUp className="size-4" /> 导入文件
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
                <Download className="size-4" /> 下载导入模板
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

        {rows.length === 0 ? (
          <div className="rounded-md border border-dashed py-10 text-center text-sm text-muted-foreground">
            还没有数据。点「选择员工」手动添加，或「导入文件」上传 Excel/CSV。
            <br />
            不确定列格式？先「下载导入模板」。
          </div>
        ) : (
          <>
            {/* 预览校验表：错误行标红，原因见「校验」列 */}
            <div className="max-h-[48vh] overflow-auto rounded-md border">
              <Table>
                <TableHeader className="sticky top-0 bg-background">
                  <TableRow>
                    <TableHead className="min-w-32">员工</TableHead>
                    <TableHead className="w-28">月份</TableHead>
                    {columns.map((c) => (
                      <TableHead key={c.label} className="min-w-24">
                        <span className="flex items-center gap-1">
                          {c.label}
                          <Badge
                            variant={c.type === 'earning' ? 'success' : 'muted'}
                            className="px-1 py-0 text-[10px]"
                          >
                            {c.type === 'earning' ? '收' : '扣'}
                          </Badge>
                        </span>
                      </TableHead>
                    ))}
                    <TableHead className="w-24 text-right">实发</TableHead>
                    <TableHead className="min-w-28">校验</TableHead>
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
                            待校验
                          </span>
                        )}
                        {row.status === 'ok' && (
                          <span className="inline-flex items-center gap-1 text-xs text-green-600 dark:text-green-400">
                            <CheckCircle2 className="size-3.5" /> 有效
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
                          aria-label="删除行"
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
              <span>共 {rows.length} 行</span>
              {okCount > 0 && (
                <span className="text-green-600 dark:text-green-400">
                  有效 {okCount}
                </span>
              )}
              {errCount > 0 && (
                <span className="text-destructive">错误 {errCount}</span>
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
            取消
          </Button>
          <Button
            type="button"
            variant="secondary"
            onClick={runValidate}
            disabled={busy || rows.length === 0}
          >
            {validating && <Loader2 className="size-4 animate-spin" />}
            校验
          </Button>
          <Button
            type="button"
            variant="secondary"
            onClick={() => commit('draft')}
            disabled={busy || rows.length === 0}
          >
            {submitting === 'draft' ? '保存中…' : '保存草稿'}
          </Button>
          <Button
            type="button"
            variant="secondary"
            onClick={() => commit('scheduled')}
            disabled={busy || rows.length === 0 || !scheduledAt.trim()}
          >
            <CalendarClock className="size-4" />
            {submitting === 'scheduled' ? '设置中…' : '定时发放'}
          </Button>
          <Button
            type="button"
            onClick={() => commit('issued')}
            disabled={busy || rows.length === 0}
          >
            {submitting === 'issued' ? '发放中…' : '发放'}
          </Button>
        </div>
      </div>
    </ResponsiveModal>
  )
}
