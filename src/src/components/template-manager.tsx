import { useEffect, useState } from 'react'
import { useFieldArray, useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { ArrowLeft, Pencil, Plus, Trash2 } from 'lucide-react'
import { api, ApiError } from '#/lib/api'
import { alertError, confirm, toastSuccess } from '#/lib/dootask'
import { centsToYuan, yuanToCents } from '#/lib/format'
import type { SalaryTemplate } from '#/lib/types'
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '#/components/ui/table'
import { EmptyState, Loading } from '#/components/ui/misc'

// 模板表单校验：金额（元）可空 → null 表示套用时由录入人手填。
const itemSchema = z.object({
  label: z.string().trim().min(1, '请填写项目名'),
  amount: z
    .string()
    .trim()
    .refine(
      (v) => v === '' || /^\d+(\.\d{1,2})?$/.test(v),
      '金额需为最多两位小数的数字',
    ),
  type: z.enum(['earning', 'deduction']),
})

const formSchema = z.object({
  name: z.string().trim().min(1, '请填写模板名'),
  items: z.array(itemSchema).min(1, '至少添加一条明细'),
})

type FormValues = z.input<typeof formSchema>

const EMPTY_VALUES: FormValues = {
  name: '',
  items: [
    { label: '基本工资', amount: '', type: 'earning' },
    { label: '个人所得税', amount: '', type: 'deduction' },
  ],
}

/** 工资项模板管理弹层：列表 ↔ 编辑两态切换（避免弹层嵌套）。 */
export function TemplateManagerModal({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const [list, setList] = useState<Array<SalaryTemplate> | null>(null)
  // null = 列表态；undefined = 新建；SalaryTemplate = 编辑该模板。
  const [editing, setEditing] = useState<SalaryTemplate | null | undefined>(
    null,
  )

  async function load() {
    try {
      setList(await api<Array<SalaryTemplate>>('/salary-templates'))
    } catch (e) {
      setList([])
      await alertError({
        title: '加载模板失败',
        content: e instanceof ApiError ? e.message : '请稍后重试',
      })
    }
  }

  useEffect(() => {
    if (!open) return
    setEditing(null)
    void load()
     
  }, [open])

  async function handleDelete(t: SalaryTemplate) {
    const yes = await confirm({
      title: '删除模板',
      content: `确定删除模板「${t.name}」吗？`,
    })
    if (!yes) return
    try {
      await api(`/salary-templates/${t.id}`, { method: 'DELETE' })
      await toastSuccess('已删除')
      void load()
    } catch (e) {
      await alertError({
        title: '删除失败',
        content: e instanceof ApiError ? e.message : '请稍后重试',
      })
    }
  }

  const inEditor = editing !== null

  return (
    <ResponsiveModal
      open={open}
      onOpenChange={onOpenChange}
      title={inEditor ? (editing ? '编辑模板' : '新增模板') : '工资项模板'}
      description={
        inEditor
          ? '预设的明细行；金额可留空，套用时再逐行填写。'
          : '管理可一键套用到发放表单的工资项模板。'
      }
    >
      {inEditor ? (
        <TemplateEditor
          template={editing}
          onBack={() => setEditing(null)}
          onSaved={() => {
            setEditing(null)
            void load()
          }}
        />
      ) : list === null ? (
        <Loading />
      ) : (
        <div className="space-y-3">
          <div className="flex justify-end">
            <Button size="sm" onClick={() => setEditing(undefined)}>
              <Plus className="size-4" /> 新增模板
            </Button>
          </div>
          {list.length === 0 ? (
            <EmptyState title="暂无模板" hint="点击「新增模板」创建第一个。" />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>模板名</TableHead>
                  <TableHead>明细</TableHead>
                  <TableHead className="text-right">操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {list.map((t) => (
                  <TableRow key={t.id}>
                    <TableCell className="font-medium">{t.name}</TableCell>
                    <TableCell className="text-muted-foreground">
                      {t.items.length} 项
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="flex justify-end gap-1">
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          aria-label="编辑"
                          onClick={() => setEditing(t)}
                        >
                          <Pencil className="size-4" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          aria-label="删除"
                          onClick={() => handleDelete(t)}
                        >
                          <Trash2 className="size-4 text-destructive" />
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </div>
      )}
    </ResponsiveModal>
  )
}

function TemplateEditor({
  template,
  onBack,
  onSaved,
}: {
  template?: SalaryTemplate
  onBack: () => void
  onSaved: () => void
}) {
  const form = useForm<FormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: template
      ? {
          name: template.name,
          items: template.items.map((it) => ({
            label: it.label,
            amount:
              it.defaultAmount != null ? String(centsToYuan(it.defaultAmount)) : '',
            type: it.type,
          })),
        }
      : EMPTY_VALUES,
    mode: 'onSubmit',
  })
  const { control, handleSubmit, formState } = form
  const { fields, append, remove } = useFieldArray({ control, name: 'items' })

  const onSubmit = handleSubmit(async (values) => {
    const payload = {
      name: values.name.trim(),
      items: values.items.map((it) => ({
        label: it.label.trim(),
        type: it.type,
        defaultAmount: it.amount.trim() === '' ? null : yuanToCents(it.amount),
      })),
    }
    try {
      if (template) {
        await api(`/salary-templates/${template.id}`, {
          method: 'PUT',
          json: payload,
        })
      } else {
        await api('/salary-templates', { method: 'POST', json: payload })
      }
      await toastSuccess('模板已保存')
      onSaved()
    } catch (e) {
      await alertError({
        title: '保存失败',
        content: e instanceof ApiError ? e.message : '请稍后重试',
      })
    }
  })

  return (
    <Form {...form}>
      <form onSubmit={onSubmit} className="space-y-4">
        <FormField
          control={control}
          name="name"
          render={({ field }) => (
            <FormItem>
              <FormLabel>模板名</FormLabel>
              <FormControl>
                <Input placeholder="如 标准月薪" {...field} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />

        <div className="space-y-2">
          <p className="text-sm leading-none font-medium select-none">
            明细项{' '}
            <span className="text-muted-foreground font-normal">
              （金额可留空）
            </span>
          </p>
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
                    <Select value={field.value} onValueChange={field.onChange}>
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

        <div className="flex justify-between gap-2 pt-1">
          <Button
            type="button"
            variant="outline"
            onClick={onBack}
            disabled={formState.isSubmitting}
          >
            <ArrowLeft className="size-4" /> 返回
          </Button>
          <Button type="submit" disabled={formState.isSubmitting}>
            {formState.isSubmitting ? '保存中…' : '保存'}
          </Button>
        </div>
      </form>
    </Form>
  )
}
