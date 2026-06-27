import { useEffect, useMemo, useState } from 'react'
import { useFieldArray, useForm, useWatch } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import {
  CalendarClock,
  Info,
  LayoutTemplate,
  Plus,
  Trash2,
  UserRound,
} from 'lucide-react'
import { api, ApiError, getNeedConfirm } from '#/lib/api'
import { alertError, confirm, pickUser, toastSuccess } from '#/lib/dootask'
import {
  centsToYuan,
  currentPeriod,
  describeLocalSchedule,
  formatMoney,
  localInputToISO,
  localTimeZoneLabel,
  utcToLocalInput,
  yuanToCents,
} from '#/lib/format'
import type { Payslip, SalaryTemplate } from '#/lib/types'
import { ResponsiveModal } from '#/components/responsive-modal'
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '#/components/ui/form'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '#/components/ui/select'
import { Button } from '#/components/ui/button'
import { Input } from '#/components/ui/input'
import { DateTimePicker, MonthPicker } from '#/components/ui/date-picker'
import { Separator } from '#/components/ui/separator'

// 录入工资条表单的校验模型。金额在表单里以「元」字符串录入，提交前统一转「分」整数。
const itemSchema = z.object({
  label: z.string().trim().min(1, '请填写项目名'),
  amount: z
    .string()
    .trim()
    .min(1, '请输入金额')
    .refine((v) => /^\d+(\.\d{1,2})?$/.test(v), '金额需为最多两位小数的数字'),
  type: z.enum(['earning', 'deduction']),
})

const formSchema = z.object({
  employeeId: z.number({ message: '请选择员工' }).int().positive('请选择员工'),
  employeeName: z.string().optional(),
  period: z.string().regex(/^\d{4}-\d{2}$/, '月份格式应为 YYYY-MM'),
  remark: z.string().optional(),
  scheduledAt: z.string().optional(), // 定时发放时间（datetime-local 本地值），仅「定时发放」时校验
  items: z.array(itemSchema).min(1, '至少录入一条明细'),
})

type FormValues = z.input<typeof formSchema>
// 提交意图：保存草稿 / 定时发放 / 正式发放（含「修改后重发」）。
type SubmitStatus = 'draft' | 'scheduled' | 'issued'

const EMPTY_VALUES: FormValues = {
  employeeId: 0,
  employeeName: '',
  period: currentPeriod(),
  remark: '',
  scheduledAt: '',
  items: [
    { label: '基本工资', amount: '', type: 'earning' },
    { label: '个人所得税', amount: '', type: 'deduction' },
  ],
}

// 分 → 「元」输入框字符串。
function centsToInput(cents: number): string {
  return String(centsToYuan(cents))
}

// 编辑模式：把已存工资条回填为表单值（金额分→元）。
function payslipToValues(p: Payslip): FormValues {
  return {
    employeeId: p.userId,
    employeeName: p.employeeName || `用户#${p.userId}`,
    period: p.period,
    remark: p.remark ?? '',
    scheduledAt: utcToLocalInput(p.scheduledAt),
    items: p.items.map((it) => ({
      label: it.label,
      amount: centsToInput(it.amount),
      type: it.type,
    })),
  }
}

/**
 * 发放工资条弹层：桌面 Dialog / 移动 Drawer + react-hook-form + zod。
 * 支持：套用模板一键填充明细、编辑已存记录、保存草稿 / 正式发放（重发）。
 * 作为后续「新增/编辑」类表单的统一范式样板。
 */
export function PayslipFormModal({
  open,
  onOpenChange,
  onSaved,
  payslip,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onSaved: () => void
  payslip?: Payslip | null
}) {
  const editing = !!payslip
  const form = useForm<FormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: EMPTY_VALUES,
    mode: 'onSubmit',
  })
  const { control, handleSubmit, reset, watch, setValue, setError, formState } =
    form
  const { fields, append, remove, replace } = useFieldArray({
    control,
    name: 'items',
  })

  const [templates, setTemplates] = useState<Array<SalaryTemplate>>([])
  const [submitting, setSubmitting] = useState<SubmitStatus | null>(null)

  // 打开时：按编辑/新增初始化表单，并拉取模板供套用。
  useEffect(() => {
    if (!open) return
    reset(payslip ? payslipToValues(payslip) : EMPTY_VALUES)
    let cancelled = false
    api<Array<SalaryTemplate>>('/salary-templates')
      .then((list) => {
        if (!cancelled) setTemplates(list)
      })
      .catch(() => {
        /* 模板拉取失败不阻塞发放 */
      })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, payslip])

  // 用 useWatch 订阅明细数组：watch('items') 在 useFieldArray 场景下对嵌套字段（金额/类型）
  // 改动不会可靠触发重渲染，导致底部合计预览不联动；useWatch 会随每次输入实时更新。
  const items = useWatch({ control, name: 'items' })
  const employeeName = watch('employeeName')

  // 实时合计（分），仅展示用；提交时后端会按同样口径重算。
  const totals = useMemo(() => {
    let gross = 0
    let deduction = 0
    for (const it of items ?? []) {
      const cents = /^\d+(\.\d{1,2})?$/.test((it.amount ?? '').trim())
        ? yuanToCents(it.amount)
        : 0
      if (it.type === 'earning') gross += cents
      else deduction += cents
    }
    return { gross, deduction, net: gross - deduction }
  }, [items])

  function applyTemplate(id: string) {
    const tpl = templates.find((t) => String(t.id) === id)
    if (!tpl) return
    replace(
      tpl.items.map((it) => ({
        label: it.label,
        amount: it.defaultAmount != null ? centsToInput(it.defaultAmount) : '',
        type: it.type,
      })),
    )
  }

  async function choose() {
    const employeeId = watch('employeeId')
    const res = await pickUser(employeeId ? [employeeId] : [])
    if (res.status === 'picked') {
      setValue('employeeId', res.ids[0], { shouldValidate: true })
      setValue('employeeName', `用户#${res.ids[0]}`)
    } else if (res.status === 'standalone') {
      // 独立模式（脱离 DooTask 宿主）降级为手动输入用户 ID。
      const raw = window.prompt('输入员工的用户 ID（独立模式）')
      const id = raw ? parseInt(raw, 10) : NaN
      if (Number.isFinite(id) && id > 0) {
        setValue('employeeId', id, { shouldValidate: true })
        setValue('employeeName', `用户#${id}`)
      }
    }
  }

  function close() {
    reset(EMPTY_VALUES)
    onOpenChange(false)
  }

  const submitWith = (status: SubmitStatus) =>
    handleSubmit(async (values) => {
      // 定时发放：校验并把本地时间转 ISO（UTC）提交。
      let scheduledIso: string | null = null
      if (status === 'scheduled') {
        scheduledIso = localInputToISO(values.scheduledAt ?? '')
        if (!scheduledIso || new Date(scheduledIso).getTime() <= Date.now()) {
          setError('scheduledAt', {
            message: '请选择晚于当前时间的定时发放时间',
          })
          return
        }
      }
      const cleanItems = values.items.map((it) => ({
        label: it.label.trim(),
        amount: yuanToCents(it.amount),
        type: it.type,
      }))
      let gross = 0
      let deduction = 0
      for (const it of cleanItems) {
        if (it.type === 'earning') gross += it.amount
        else deduction += it.amount
      }
      const postOnce = (confirmFlag: boolean) =>
        api('/payslips', {
          method: 'POST',
          json: {
            userId: values.employeeId,
            period: values.period,
            gross,
            deduction,
            items: cleanItems,
            remark: values.remark ?? '',
            status,
            scheduledAt: scheduledIso,
            confirm: confirmFlag,
          },
        })
      setSubmitting(status)
      try {
        try {
          await postOnce(false)
        } catch (e) {
          // 成本超阈值 → 服务端要求二次确认；管理员确认后带 confirm=true 重试（知情超发，服务端写审计）。
          const nc = getNeedConfirm(e)
          if (!nc) throw e
          const yes = await confirm({ title: '超出成本阈值', content: nc.error })
          if (!yes) return
          await postOnce(true)
        }
        await toastSuccess(
          status === 'draft'
            ? '草稿已保存'
            : status === 'scheduled'
              ? '已设为定时发放'
              : '工资条已发放',
        )
        close()
        onSaved()
      } catch (e) {
        await alertError({
          title: '保存失败',
          content: e instanceof ApiError ? e.message : '请稍后重试',
        })
      } finally {
        setSubmitting(null)
      }
    })

  const busy = submitting !== null

  return (
    <ResponsiveModal
      open={open}
      onOpenChange={(v) => (v ? onOpenChange(true) : close())}
      title={editing ? '编辑工资条' : '发放工资条'}
      description={
        editing
          ? '修改后可保存草稿或重新发放；相同员工 + 月份将覆盖原记录。'
          : '为员工录入某月工资明细，相同员工 + 月份将覆盖原记录。'
      }
    >
      <Form {...form}>
        <form className="space-y-4" onSubmit={(e) => e.preventDefault()}>
          {/* B1：明确本插件不代算个税/社保，金额需自行算好后录入。 */}
          <p className="flex items-start gap-1.5 rounded-md bg-muted px-3 py-2 text-xs text-muted-foreground">
            <Info className="mt-0.5 size-3.5 shrink-0" />
            <span>
              金额需自行算好后录入：本插件仅用于工资条发放 / 展示 / 签收，
              <b className="font-medium text-foreground">
                不代算个税、社保及累计预扣
              </b>
              。
            </span>
          </p>
          <div className="grid grid-cols-2 gap-4 max-sm:grid-cols-1">
            <FormField
              control={control}
              name="employeeId"
              render={() => (
                <FormItem>
                  <FormLabel>员工</FormLabel>
                  <FormControl>
                    <Button
                      type="button"
                      variant="outline"
                      className="w-full justify-start font-normal"
                      onClick={choose}
                    >
                      <UserRound className="size-4" />
                      {employeeName || '选择员工'}
                    </Button>
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={control}
              name="period"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>月份</FormLabel>
                  <FormControl>
                    <MonthPicker
                      value={field.value}
                      onChange={field.onChange}
                      className="w-full"
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <FormLabelStatic>明细项</FormLabelStatic>
              {templates.length > 0 && (
                <Select onValueChange={applyTemplate}>
                  <SelectTrigger
                    size="sm"
                    className="w-auto gap-1 text-muted-foreground"
                  >
                    <LayoutTemplate className="size-4" />
                    <SelectValue placeholder="套用模板" />
                  </SelectTrigger>
                  <SelectContent>
                    {templates.map((t) => (
                      <SelectItem key={t.id} value={String(t.id)}>
                        {t.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </div>
            {fields.map((f, i) => (
              <div key={f.id} className="flex items-start gap-2">
                <FormField
                  control={control}
                  name={`items.${i}.label`}
                  render={({ field }) => (
                    <FormItem className="flex-1">
                      <FormControl>
                        <Input placeholder="项目名（如 基本工资）" {...field} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={control}
                  name={`items.${i}.amount`}
                  render={({ field }) => (
                    <FormItem className="w-24 shrink-0">
                      <FormControl>
                        <Input
                          inputMode="decimal"
                          placeholder="金额(元)"
                          {...field}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={control}
                  name={`items.${i}.type`}
                  render={({ field }) => (
                    <FormItem className="w-24 shrink-0">
                      <Select
                        value={field.value}
                        onValueChange={field.onChange}
                      >
                        <FormControl>
                          <SelectTrigger className="w-full">
                            <SelectValue />
                          </SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          <SelectItem value="earning">收入</SelectItem>
                          <SelectItem value="deduction">扣除</SelectItem>
                        </SelectContent>
                      </Select>
                    </FormItem>
                  )}
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="mt-0.5"
                  disabled={fields.length <= 1}
                  onClick={() => remove(i)}
                  aria-label="删除明细"
                >
                  <Trash2 className="size-4 text-muted-foreground" />
                </Button>
              </div>
            ))}
            {typeof formState.errors.items?.message === 'string' && (
              <p className="text-sm text-destructive">
                {formState.errors.items.message}
              </p>
            )}
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => append({ label: '', amount: '', type: 'earning' })}
            >
              <Plus className="size-4" /> 添加明细
            </Button>
          </div>

          <FormField
            control={control}
            name="remark"
            render={({ field }) => (
              <FormItem>
                <FormLabel>备注（可选）</FormLabel>
                <FormControl>
                  <Input {...field} />
                </FormControl>
              </FormItem>
            )}
          />

          <FormField
            control={control}
            name="scheduledAt"
            render={({ field }) => {
              const echo = describeLocalSchedule(field.value ?? '')
              return (
                <FormItem>
                  <FormLabel className="flex items-center gap-1.5">
                    <CalendarClock className="size-4 text-muted-foreground" />
                    定时发放时间（选填）
                  </FormLabel>
                  <FormControl>
                    <DateTimePicker
                      value={field.value}
                      onChange={field.onChange}
                    />
                  </FormControl>
                  <p className="text-xs text-muted-foreground">
                    时间按你当前时区（{localTimeZoneLabel()}）。填写后点「定时发放」，
                    到时间自动发放并通知员工；留空则用「保存草稿 / 发放」。
                  </p>
                  {echo && (
                    <p className="text-xs text-muted-foreground">
                      将于本地时间 <b className="text-foreground">{echo}</b> 发放。
                    </p>
                  )}
                  <FormMessage />
                </FormItem>
              )
            }}
          />

          <Separator />

          <div className="flex flex-wrap items-center gap-x-6 gap-y-1 rounded-md bg-muted px-3 py-2 text-sm">
            <span>应发 {formatMoney(totals.gross)}</span>
            <span>扣除 {formatMoney(totals.deduction)}</span>
            <span className="font-semibold text-green-600 dark:text-green-400">
              实发 {formatMoney(totals.net)}
            </span>
          </div>

          <div className="flex flex-wrap justify-end gap-2 pt-1">
            <Button
              type="button"
              variant="outline"
              onClick={close}
              disabled={busy}
            >
              取消
            </Button>
            <Button
              type="button"
              variant="secondary"
              onClick={submitWith('draft')}
              disabled={busy}
            >
              {submitting === 'draft' ? '保存中…' : '保存草稿'}
            </Button>
            <Button
              type="button"
              variant="secondary"
              onClick={submitWith('scheduled')}
              disabled={busy || !(watch('scheduledAt') ?? '').trim()}
            >
              <CalendarClock className="size-4" />
              {submitting === 'scheduled' ? '设置中…' : '定时发放'}
            </Button>
            <Button
              type="button"
              onClick={submitWith('issued')}
              disabled={busy}
            >
              {submitting === 'issued'
                ? '发放中…'
                : editing
                  ? '重新发放'
                  : '发放'}
            </Button>
          </div>
        </form>
      </Form>
    </ResponsiveModal>
  )
}

// 明细区整体标题：不绑定单个字段，故用普通 Label 风格。
function FormLabelStatic({ children }: { children: React.ReactNode }) {
  return (
    <p className="text-sm leading-none font-medium select-none">{children}</p>
  )
}
