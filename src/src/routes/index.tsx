import { createFileRoute } from '@tanstack/react-router'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  BarChart3,
  BellRing,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleHelp,
  Eye,
  EyeOff,
  FileBadge,
  FileSignature,
  FileText,
  History,
  DatabaseBackup,
  KeyRound,
  LayoutTemplate,
  MailWarning,
  MessageSquarePlus,
  MessageSquareWarning,
  MoreVertical,
  Pencil,
  PenLine,
  Plus,
  Printer,
  RotateCcw,
  ScrollText,
  Search,
  Send,
  Settings2,
  ShieldCheck,
  Trash2,
  Undo2,
  UploadCloud,
  UserRound,
  X,
} from 'lucide-react'
import { api, ApiError, getNeedConfirm } from '#/lib/api'
import { useDooTaskState } from '#/components/app-shell'
import { alertError, confirm, toastSuccess } from '#/lib/dootask'
import { formatDateTime, formatMoney, formatPeriod } from '#/lib/format'
import type {
  AuthUser,
  Payslip,
  PayslipDispute,
  PayslipPage,
  PayslipStatus,
} from '#/lib/types'
import { evaluateAllBreaches } from '#/lib/stats'
import type { CostBreach } from '#/lib/stats'
import type { CostConfig } from '#/lib/cost'
import { exportPayslipPdf, printPayslip } from '#/lib/exporters'
import { useT, t } from '#/lib/i18n'
import { PayslipFormModal } from '#/components/payslip-form'
import { TemplateManagerModal } from '#/components/template-manager'
import { BatchIssueModal } from '#/components/batch-modal'
import { BatchListModal } from '#/components/batch-list'
import { NotifyTemplateModal } from '#/components/notify-template'
import { RemarkNoteModal } from '#/components/note-modal'
import { UnviewedModal } from '#/components/unviewed-list'
import { NotifyFailedModal } from '#/components/notify-failed'
import { DisputeListModal } from '#/components/dispute-list'
import { DisputeModal } from '#/components/dispute-modal'
import { AuditLogModal } from '#/components/audit-log'
import { BackupModal } from '#/components/backup'
import { HelpModal } from '#/components/help-modal'
import { ScheduledModal } from '#/components/scheduled-list'
import { AckModal } from '#/components/ack-modal'
import { SignatureViewModal } from '#/components/signature-view'
import { ViewPasswordModal } from '#/components/view-password-modal'
import { ViewPasswordGate } from '#/components/view-password-gate'
import { StatsDashboardModal } from '#/components/stats-dashboard'
import { CostSettingsModal } from '#/components/cost-settings'
import { SalaryCertModal } from '#/components/salary-cert'
import { Watermark } from '#/components/watermark'
import { Card, CardContent, CardHeader, CardTitle } from '#/components/ui/card'
import { Alert, AlertDescription, AlertTitle } from '#/components/ui/alert'
import { Button } from '#/components/ui/button'
import { Badge } from '#/components/ui/badge'
import { Input } from '#/components/ui/input'
import { MonthPicker } from '#/components/ui/date-picker'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '#/components/ui/select'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '#/components/ui/dropdown-menu'
import { EmptyState, Loading, PageHeader } from '#/components/ui/misc'

export const Route = createFileRoute('/')({ component: PayslipPage })

// 列表分页每页条数（B2）。
const PAGE_SIZE = 10

// 状态 → 徽章变体（展示文案在渲染时用 t('status.*') 取，避免模块加载期固定语言）。
const STATUS_VARIANT: Record<
  PayslipStatus,
  'success' | 'muted' | 'outline' | 'secondary'
> = {
  draft: 'outline',
  scheduled: 'secondary',
  issued: 'success',
  revoked: 'muted',
}

// 状态展示文案：复用公共词条 status.*（客户端运行，安全直接用 t）。
function statusLabel(status: PayslipStatus): string {
  return t(`status.${status}`)
}

// 按钮右上角的待办/异常数量角标：count<=0 不渲染；>99 显示 99+。tone 传配色 class。
function CountBadge({ count, tone }: { count: number; tone: string }) {
  if (count <= 0) return null
  return (
    <span
      className={`absolute -right-1.5 -top-1.5 z-10 inline-flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-semibold leading-none tabular-nums shadow-sm ${tone}`}
    >
      {count > 99 ? '99+' : count}
    </span>
  )
}

function PayslipPage() {
  const { t } = useT()
  const { status, user } = useDooTaskState()
  const [me, setMe] = useState<AuthUser | null>(null)
  // allRows：全量数据，喂给「依赖全量」的聚合功能（成本预警横幅 / 看板 / 薪资证明 / 查看密码门）。
  // list：当前筛选 + 分页后的页数据，仅用于卡片列表渲染（B2，避免 50×12 全量平铺）。
  const [allRows, setAllRows] = useState<Array<Payslip> | null>(null)
  const [list, setList] = useState<PayslipPage | null>(null)
  // 列表筛选/分页状态。
  const [filterPeriod, setFilterPeriod] = useState('')
  const [filterStatus, setFilterStatus] = useState<'' | PayslipStatus>('')
  const [searchInput, setSearchInput] = useState('') // 输入框即时值
  const [searchQuery, setSearchQuery] = useState('') // 防抖后真正用于请求的值
  const [page, setPage] = useState(1)
  const [error, setError] = useState<string | null>(null)
  const [showForm, setShowForm] = useState(false)
  const [editing, setEditing] = useState<Payslip | null>(null)
  const [showTemplates, setShowTemplates] = useState(false)
  const [showBatch, setShowBatch] = useState(false)
  const [showBatchList, setShowBatchList] = useState(false)
  const [showNotifyTpl, setShowNotifyTpl] = useState(false)
  const [showUnviewed, setShowUnviewed] = useState(false)
  const [showNotifyFailed, setShowNotifyFailed] = useState(false)
  const [showDisputeList, setShowDisputeList] = useState(false)
  const [showAudit, setShowAudit] = useState(false)
  const [showBackup, setShowBackup] = useState(false)
  const [showHelp, setShowHelp] = useState(false)
  const [disputing, setDisputing] = useState<Payslip | null>(null)
  const [showScheduled, setShowScheduled] = useState(false)
  const [showViewPw, setShowViewPw] = useState(false)
  const [showStats, setShowStats] = useState(false)
  const [showCostSettings, setShowCostSettings] = useState(false)
  const [showCert, setShowCert] = useState(false)
  const [noting, setNoting] = useState<Payslip | null>(null)
  const [acking, setAcking] = useState<Payslip | null>(null)
  const [viewingSig, setViewingSig] = useState<number | null>(null)
  const [breaches, setBreaches] = useState<Array<CostBreach>>([])
  // 未处理(open)异议数，供「异议」按钮角标；非管理员接口 403 → 计 0。
  const [openDisputeCount, setOpenDisputeCount] = useState(0)
  // 全局「员工视角」开关：仅管理员可切；开启后管理员入口与全量数据全部按员工渲染。
  // 仅前端展示层，会话级（刷新即恢复管理员）；后端鉴权与菜单角标推送均不受影响。
  const [asEmployeeGlobal, setAsEmployeeGlobal] = useState(false)
  // 记录上一轮已提示过的超阈值月份，发放后只对「新出现」的超阈值弹一次 modalError。
  const prevBreachKeys = useRef<Set<string>>(new Set())

  // 聚合全量：身份 + 全量工资条（不分页，管理员=全部 / 员工=本人 issued）+ 成本阈值，
  // 供成本预警横幅、看板、薪资证明、查看密码门使用（这些功能本就需要全量数据）。
  const loadAll = useCallback(async () => {
    setError(null)
    try {
      // 先拉身份，再决定是否请求管理员独有的 /disputes（员工调会 403，控制台报错噪声）。
      const meRes = await api<AuthUser>('/me')
      const [full, cost, disputes] = await Promise.all([
        api<PayslipPage>('/payslips'),
        api<CostConfig>('/settings/cost').catch(() => null),
        // 异议角标用：仅管理员有权；非管理员直接跳过，避免控制台 403 噪声。catch 保留作为权限/网络兜底。
        meRes.isAdmin
          ? api<Array<PayslipDispute>>('/disputes?status=open').catch(() => null)
          : Promise.resolve(null),
      ])
      setMe(meRes)
      setAllRows(full.items)
      setOpenDisputeCount(disputes?.length ?? 0)
      // 人力成本预警：管理员侧据阈值即时评估（员工拿到的阈值为 null，结果恒为空）。
      const bs = cost ? evaluateAllBreaches(full.items, cost) : []
      setBreaches(bs)
      const keys = new Set(bs.map((b) => b.period))
      const fresh = bs.filter((b) => !prevBreachKeys.current.has(b.period))
      if (meRes.isAdmin && prevBreachKeys.current.size > 0 && fresh.length > 0) {
        // 本次发放/变更后新增的超阈值月份 → 强提示。
        void alertError({
          title: t('index.costBreachTitle'),
          content: fresh
            .map((b) =>
              t('index.costBreachTriggered', { period: formatPeriod(b.period) }),
            )
            .join('；'),
        })
      }
      prevBreachKeys.current = keys
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t('index.loadFailed'))
      setAllRows([])
    }
  }, [t])

  // 列表页：按当前筛选 + 分页拉取一页（DB LIMIT/OFFSET），仅用于卡片渲染。
  const loadList = useCallback(async () => {
    try {
      const params = new URLSearchParams()
      if (filterPeriod) params.set('period', filterPeriod)
      if (filterStatus) params.set('status', filterStatus)
      if (searchQuery) params.set('search', searchQuery)
      params.set('page', String(page))
      params.set('pageSize', String(PAGE_SIZE))
      const res = await api<PayslipPage>(`/payslips?${params.toString()}`)
      setList(res)
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t('index.loadFailed'))
      setList({ items: [], total: 0, page: 1, pageSize: PAGE_SIZE })
    }
  }, [filterPeriod, filterStatus, searchQuery, page, t])

  // 发放/撤回/删除等改动后整体刷新（聚合 + 当前列表页）。
  const reload = useCallback(() => {
    void loadAll()
    void loadList()
  }, [loadAll, loadList])

  // 管理员按钮角标计数（基于全量 allRows，仅统计已发放）：未查看 / 通知失败。
  const unviewedCount = useMemo(
    () =>
      (allRows ?? []).filter((p) => p.status === 'issued' && !p.viewedAt).length,
    [allRows],
  )
  const notifyFailedCount = useMemo(
    () =>
      (allRows ?? []).filter(
        (p) => p.status === 'issued' && p.notifyStatus === 'failed',
      ).length,
    [allRows],
  )
  // 「员工视角」切换按钮上的角标 = 当前用户本人未查看的已发放（与后端 countUnviewedForUser 同口径）。
  const myUnviewedCount = useMemo(
    () =>
      (allRows ?? []).filter(
        (p) =>
          p.userId === me?.userId &&
          p.status === 'issued' &&
          !p.viewedAt,
      ).length,
    [allRows, me?.userId],
  )

  useEffect(() => {
    // 握手完成（微前端 ready 或独立模式）后才带得上身份头，再拉聚合数据。
    if (status === 'ready' || status === 'standalone') void loadAll()
  }, [status, loadAll])

  useEffect(() => {
    // 筛选/分页变化时重拉列表页（首次握手完成也会触发）。
    if (status === 'ready' || status === 'standalone') void loadList()
  }, [status, loadList])

  // 搜索输入防抖：停止输入 300ms 后应用，并回到第 1 页。
  useEffect(() => {
    const t = setTimeout(() => {
      setSearchQuery(searchInput.trim())
      setPage(1)
    }, 300)
    return () => clearTimeout(t)
  }, [searchInput])

  // 当前页超出范围（如删除后总数减少）→ 收敛到最后一页。
  useEffect(() => {
    if (!list) return
    const totalPages = Math.max(1, Math.ceil(list.total / (list.pageSize || PAGE_SIZE)))
    if (page > totalPages) setPage(totalPages)
  }, [list, page])

  if (status === 'loading' || me === null || list === null || allRows === null)
    return <Loading />

  const greeting =
    user?.nickname || (user ? `用户#${user.userid}` : t('index.guest'))

  // 生效身份：开启「员工视角」后管理员临时按员工渲染（仅前端展示，不影响后端鉴权与角标推送）。
  const effectiveAdmin = me.isAdmin && !asEmployeeGlobal

  function openCreate() {
    setEditing(null)
    setShowForm(true)
  }
  function openEdit(p: Payslip) {
    setEditing(p)
    setShowForm(true)
  }
  // 切换「员工视角」：重置分页与管理员独有筛选（员工 ListFilters 不渲染状态/搜索）。
  function toggleAsEmployee() {
    setPage(1)
    setFilterStatus('')
    setSearchInput('')
    setSearchQuery('')
    setAsEmployeeGlobal((v) => !v)
  }

  // 员工视角下列表数据：基于 allRows 自筛本人 issued + 月份，本地切片分页（数据量小，不打扰服务端分页）。
  const employeeFiltered = asEmployeeGlobal
    ? allRows.filter(
        (p) =>
          p.userId === me.userId &&
          p.status === 'issued' &&
          (!filterPeriod || p.period === filterPeriod),
      )
    : null
  const displayItems = employeeFiltered
    ? employeeFiltered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)
    : list.items
  const displayTotal = employeeFiltered ? employeeFiltered.length : list.total
  const displayPageSize = employeeFiltered ? PAGE_SIZE : list.pageSize || PAGE_SIZE

  return (
    <div>
      <PageHeader
        title={t('index.title')}
        description={
          <span className="inline-flex flex-wrap items-center gap-2">
            <span>{t('index.greeting', { name: greeting })}</span>
            {effectiveAdmin ? (
              <>
                <Badge variant="default" className="gap-1">
                  <ShieldCheck className="size-3" /> {t('index.roleAdmin')}
                </Badge>
                {/* 切换到「员工视角」（仅前端展示）。角标显示本人未查看的已发放工资条数。 */}
                <Button
                  size="sm"
                  variant="outline"
                  className="relative h-6 gap-1 px-2 text-xs"
                  onClick={toggleAsEmployee}
                >
                  <UserRound className="size-3" /> {t('index.viewAsEmployee')}
                  <CountBadge
                    count={myUnviewedCount}
                    tone="bg-foreground text-background"
                  />
                </Button>
              </>
            ) : (
              <>
                <Badge variant="muted" className="gap-1">
                  <UserRound className="size-3" /> {t('index.roleEmployee')}
                </Badge>
                {asEmployeeGlobal && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-6 gap-1 px-2 text-xs"
                    onClick={toggleAsEmployee}
                  >
                    <ShieldCheck className="size-3" /> {t('index.backToAdminView')}
                  </Button>
                )}
              </>
            )}
          </span>
        }
        action={
          <div className="flex flex-wrap gap-2">
            {/* 薪资证明：员工可开本人、管理员可开任意员工（有已发放记录才显示） */}
            {allRows.some((p) => p.status === 'issued') && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => setShowCert(true)}
              >
                <FileBadge className="size-4" /> {t('index.cert')}
              </Button>
            )}
            {effectiveAdmin && (
              <>
              <Button
                size="sm"
                variant="outline"
                onClick={() => setShowStats(true)}
              >
                <BarChart3 className="size-4" /> {t('index.dashboard')}
              </Button>
              <Button
                size="sm"
                variant="outline"
                className="relative"
                onClick={() => setShowUnviewed(true)}
              >
                <EyeOff className="size-4" /> {t('index.unviewed')}
                <CountBadge
                  count={unviewedCount}
                  tone="bg-foreground text-background"
                />
              </Button>
              <Button
                size="sm"
                variant="outline"
                className="relative"
                onClick={() => setShowNotifyFailed(true)}
              >
                <MailWarning className="size-4" /> {t('index.notifyFailed')}
                <CountBadge
                  count={notifyFailedCount}
                  tone="bg-destructive text-white"
                />
              </Button>
              <Button
                size="sm"
                variant="outline"
                className="relative"
                onClick={() => setShowDisputeList(true)}
              >
                <MessageSquareWarning className="size-4" /> {t('index.disputes')}
                <CountBadge
                  count={openDisputeCount}
                  tone="bg-amber-500 text-white"
                />
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => setShowAudit(true)}
              >
                <ScrollText className="size-4" /> {t('index.auditLog')}
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => setShowBackup(true)}
              >
                <DatabaseBackup className="size-4" /> {t('index.backup')}
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => setShowHelp(true)}
              >
                <CircleHelp className="size-4" /> {t('index.help')}
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => setShowScheduled(true)}
              >
                <CalendarClock className="size-4" /> {t('index.scheduled')}
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => setShowBatchList(true)}
              >
                <History className="size-4" /> {t('index.batches')}
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => setShowTemplates(true)}
              >
                <LayoutTemplate className="size-4" /> {t('index.templates')}
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => setShowNotifyTpl(true)}
              >
                <Send className="size-4" /> {t('index.notifyTemplate')}
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => setShowViewPw(true)}
              >
                <KeyRound className="size-4" /> {t('index.viewPassword')}
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => setShowCostSettings(true)}
              >
                <Settings2 className="size-4" /> {t('index.dashboardSettings')}
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => setShowBatch(true)}
              >
                <UploadCloud className="size-4" /> {t('index.batchIssue')}
              </Button>
              <Button size="sm" onClick={openCreate}>
                <Plus className="size-4" /> {t('index.issuePayslip')}
              </Button>
              </>
            )}
          </div>
        }
      />

      {/* 人力成本预警横幅（管理员，超阈值时常驻标红） */}
      {effectiveAdmin && breaches.length > 0 && (
        <Alert variant="destructive" className="mb-4">
          <AlertTriangle />
          <AlertTitle>
            {t('index.costAlertTitle', { n: breaches.length })}
          </AlertTitle>
          <AlertDescription>
            <ul className="list-disc pl-4">
              {breaches.map((b) => (
                <li key={b.period}>
                  {formatPeriod(b.period)}：
                  {b.totalBreach
                    ? t('index.costGrossBreach', {
                        amount: formatMoney(b.totalCents),
                      })
                    : ''}
                  {b.totalBreach && b.perPerson.length > 0 ? '；' : ''}
                  {b.perPerson.length > 0
                    ? t('index.costPerPersonBreach', { n: b.perPerson.length })
                    : ''}
                </li>
              ))}
            </ul>
            <Button
              variant="link"
              className="h-auto justify-start p-0 text-xs text-destructive"
              onClick={() => setShowStats(true)}
            >
              {t('index.openDashboardDetail')}
            </Button>
          </AlertDescription>
        </Alert>
      )}

      {error && (
        <Alert variant="destructive" className="mb-4">
          <AlertTriangle />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      {effectiveAdmin && (
        <>
          <PayslipFormModal
            open={showForm}
            onOpenChange={setShowForm}
            payslip={editing}
            onSaved={reload}
          />
          <TemplateManagerModal
            open={showTemplates}
            onOpenChange={setShowTemplates}
          />
          <BatchIssueModal
            open={showBatch}
            onOpenChange={setShowBatch}
            onSaved={reload}
          />
          <BatchListModal
            open={showBatchList}
            onOpenChange={setShowBatchList}
            onChanged={reload}
          />
          <NotifyTemplateModal
            open={showNotifyTpl}
            onOpenChange={setShowNotifyTpl}
          />
          <UnviewedModal open={showUnviewed} onOpenChange={setShowUnviewed} />
          <NotifyFailedModal
            open={showNotifyFailed}
            onOpenChange={(v) => {
              setShowNotifyFailed(v)
              if (!v) reload() // 关闭后同步「通知失败」角标（重发成功会减少）
            }}
          />
          <DisputeListModal
            open={showDisputeList}
            onOpenChange={(v) => {
              setShowDisputeList(v)
              if (!v) reload() // 关闭后同步「异议」角标（处理后会减少）
            }}
          />
          <AuditLogModal open={showAudit} onOpenChange={setShowAudit} />
          <BackupModal open={showBackup} onOpenChange={setShowBackup} />
          <HelpModal open={showHelp} onOpenChange={setShowHelp} />
          <ScheduledModal
            open={showScheduled}
            onOpenChange={setShowScheduled}
            onChanged={reload}
          />
          <RemarkNoteModal
            payslip={noting}
            onOpenChange={(v) => !v && setNoting(null)}
            onSaved={reload}
          />
          <ViewPasswordModal open={showViewPw} onOpenChange={setShowViewPw} />
          <StatsDashboardModal
            open={showStats}
            onOpenChange={setShowStats}
            rows={allRows}
            watermarkName={greeting}
          />
          <CostSettingsModal
            open={showCostSettings}
            onOpenChange={setShowCostSettings}
            onSaved={reload}
          />
        </>
      )}

      {/* 签收弹层（员工）/ 签名查看弹层（本人或管理员），两侧通用，统一挂在这里。 */}
      <AckModal
        payslip={acking}
        onOpenChange={(v) => !v && setAcking(null)}
        onAcked={reload}
      />
      <SignatureViewModal
        payslipId={viewingSig}
        onOpenChange={(v) => !v && setViewingSig(null)}
      />
      {/* 异议弹层（员工对自己已发放工资条提疑问；管理员看本人工资条时同样可用）。 */}
      <DisputeModal
        payslip={disputing}
        onOpenChange={(v) => !v && setDisputing(null)}
      />
      {/* 薪资证明弹层：员工开本人 / 管理员选员工，两侧通用。 */}
      <SalaryCertModal
        open={showCert}
        onOpenChange={setShowCert}
        rows={allRows}
        isAdmin={effectiveAdmin}
        selfName={greeting}
      />

      {allRows.some((p) => p.locked) ? (
        // 员工侧启用了查看密码且未解锁：整体显示密码门，解锁后重新拉取真实数据。
        <ViewPasswordGate onUnlocked={reload} />
      ) : (
        <>
          {/* 列表筛选：月份（两侧）+ 状态/员工搜索（管理员）。B2。 */}
          <ListFilters
            isAdmin={effectiveAdmin}
            period={filterPeriod}
            statusFilter={filterStatus}
            search={searchInput}
            onPeriod={(v) => {
              setFilterPeriod(v)
              setPage(1)
            }}
            onStatus={(v) => {
              setFilterStatus(v)
              setPage(1)
            }}
            onSearch={setSearchInput}
          />

          {displayItems.length === 0 ? (
            <EmptyState
              title={
                filterPeriod || filterStatus || searchQuery
                  ? t('index.emptyFilteredTitle')
                  : t('index.emptyTitle')
              }
              hint={
                filterPeriod || filterStatus || searchQuery
                  ? t('index.emptyFilteredHint')
                  : effectiveAdmin
                    ? t('index.emptyAdminHint')
                    : t('index.emptyEmployeeHint')
              }
            />
          ) : (
            <div className="space-y-3">
              {displayItems.map((p) => (
                <PayslipCard
                  key={p.id}
                  payslip={p}
                  isAdmin={effectiveAdmin}
                  currentUserId={me.userId}
                  watermarkName={greeting}
                  onEdit={() => openEdit(p)}
                  onNote={() => setNoting(p)}
                  onAck={() => setAcking(p)}
                  onDispute={() => setDisputing(p)}
                  onViewSignature={() => setViewingSig(p.id)}
                  onChanged={reload}
                />
              ))}
            </div>
          )}

          <Pagination
            total={displayTotal}
            page={page}
            pageSize={displayPageSize}
            onPage={setPage}
          />
        </>
      )}
    </div>
  )
}

// 列表筛选条：月份（两侧通用）+ 状态下拉 + 员工搜索（仅管理员）。
function ListFilters({
  isAdmin,
  period,
  statusFilter,
  search,
  onPeriod,
  onStatus,
  onSearch,
}: {
  isAdmin: boolean
  period: string
  statusFilter: '' | PayslipStatus
  search: string
  onPeriod: (v: string) => void
  onStatus: (v: '' | PayslipStatus) => void
  onSearch: (v: string) => void
}) {
  const { t } = useT()
  return (
    <div className="mb-3 flex flex-wrap items-center gap-2">
      <div className="flex items-center gap-1">
        <MonthPicker
          value={period}
          onChange={onPeriod}
          placeholder={t('index.allPeriods')}
          className="w-36"
        />
        {period && (
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={() => onPeriod('')}
            aria-label={t('index.clearPeriod')}
          >
            <X className="size-4" />
          </Button>
        )}
      </div>
      {isAdmin && (
        <Select
          value={statusFilter || 'all'}
          onValueChange={(v) => onStatus(v === 'all' ? '' : (v as PayslipStatus))}
        >
          <SelectTrigger className="w-32">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{t('index.allStatus')}</SelectItem>
            <SelectItem value="draft">{t('status.draft')}</SelectItem>
            <SelectItem value="scheduled">{t('status.scheduled')}</SelectItem>
            <SelectItem value="issued">{t('status.issued')}</SelectItem>
            <SelectItem value="revoked">{t('status.revoked')}</SelectItem>
          </SelectContent>
        </Select>
      )}
      {isAdmin && (
        <div className="relative">
          <Search className="absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search}
            onChange={(e) => onSearch(e.target.value)}
            placeholder={t('index.searchPlaceholder')}
            className="h-9 w-52 pl-8"
          />
        </div>
      )}
    </div>
  )
}

// 分页控件：仅在总数超过一页时显示。
function Pagination({
  total,
  page,
  pageSize,
  onPage,
}: {
  total: number
  page: number
  pageSize: number
  onPage: (p: number) => void
}) {
  const { t } = useT()
  const totalPages = Math.max(1, Math.ceil(total / pageSize))
  if (totalPages <= 1) return null
  return (
    <div className="mt-4 flex items-center justify-between gap-2 text-sm text-muted-foreground">
      <span>
        {t('index.pageSummary', { total, page, totalPages })}
      </span>
      <div className="flex items-center gap-1">
        <Button
          variant="outline"
          size="sm"
          disabled={page <= 1}
          onClick={() => onPage(page - 1)}
        >
          <ChevronLeft className="size-4" /> {t('index.prevPage')}
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={page >= totalPages}
          onClick={() => onPage(page + 1)}
        >
          {t('index.nextPage')} <ChevronRight className="size-4" />
        </Button>
      </div>
    </div>
  )
}

function PayslipCard({
  payslip,
  isAdmin,
  currentUserId,
  watermarkName,
  onEdit,
  onNote,
  onAck,
  onDispute,
  onViewSignature,
  onChanged,
}: {
  payslip: Payslip
  isAdmin: boolean
  currentUserId?: number
  watermarkName: string
  onEdit: () => void
  onNote: () => void
  onAck: () => void
  onDispute: () => void
  onViewSignature: () => void
  onChanged: () => void
}) {
  const { t } = useT()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [exporting, setExporting] = useState<'pdf' | 'print' | null>(null)
  // 员工首次展开（查看）→ 回写 viewed_at，每条仅触发一次。
  const [viewReported, setViewReported] = useState(false)
  // 管理员查看「自己的」工资条时，可切换到员工视角（看水印 / 签收，与员工所见一致）。
  const isOwn = currentUserId != null && payslip.userId === currentUserId
  const [asEmployee, setAsEmployee] = useState(false)
  // 生效视角：管理员开启「员工视角」查看本人工资条时按员工渲染。
  const viewAdmin = isAdmin && !(isOwn && asEmployee)

  // 导出/打印单条工资条（纯客户端，复用当前已取回的数据；管理员导出他人则水印用其姓名）。
  async function exportOne(kind: 'pdf' | 'print') {
    const wmName = payslip.employeeName || watermarkName
    setExporting(kind)
    try {
      if (kind === 'pdf') await exportPayslipPdf(payslip, wmName)
      else await printPayslip(payslip, wmName)
    } catch (e) {
      await alertError({
        title: kind === 'pdf' ? t('index.exportFailed') : t('index.printFailed'),
        content: e instanceof Error ? e.message : t('index.tryAgainLater'),
      })
    } finally {
      setExporting(null)
    }
  }

  function toggleOpen() {
    setOpen((v) => !v)
  }

  // 员工查看（含管理员对本人工资条切到「员工视角」）→ 首次满足即回写 viewed_at，每条仅一次，
  // 并刷新列表让「已查看」徽章/未查看清单即时更新。
  // 必须用 effect 而非写在 toggleOpen 里：管理员是「先展开（管理视角）后再切员工视角」，
  // 切视角不经过 toggleOpen，否则永远不上报、记录一直停在「未查看」。
  useEffect(() => {
    if (
      open &&
      !viewAdmin &&
      !viewReported &&
      payslip.status === 'issued' &&
      !payslip.viewedAt
    ) {
      setViewReported(true)
      // 回写查看时间，成功后刷新列表；失败不影响浏览。
      api(`/payslips/${payslip.id}/view`, { method: 'POST' })
        .then(() => onChanged())
        .catch(() => {})
    }
  }, [
    open,
    viewAdmin,
    viewReported,
    payslip.status,
    payslip.viewedAt,
    payslip.id,
    onChanged,
  ])

  async function handleRemind() {
    setBusy(true)
    try {
      const res = await api<{ sent: boolean }>(
        `/payslips/${payslip.id}/remind`,
        { method: 'POST' },
      )
      await toastSuccess(
        res.sent ? t('index.remindSent') : t('index.remindNotDelivered'),
      )
      onChanged()
    } catch (e) {
      await alertError({
        title: t('index.remindFailed'),
        content: e instanceof ApiError ? e.message : t('index.tryAgainLater'),
      })
    } finally {
      setBusy(false)
    }
  }

  async function changeStatus(status: PayslipStatus, successText: string) {
    const patchOnce = (force: boolean) =>
      api(`/payslips/${payslip.id}`, {
        method: 'PATCH',
        json: { status, force },
      })
    setBusy(true)
    try {
      try {
        await patchOnce(false)
      } catch (e) {
        // 已签收重发/撤回 或 成本超阈值 → 服务端要求二次确认；管理员确认后带 force=true 重试。
        const nc = getNeedConfirm(e)
        if (!nc) throw e
        const yes = await confirm({ title: t('index.needConfirm'), content: nc.error })
        if (!yes) return
        await patchOnce(true)
      }
      await toastSuccess(successText)
      onChanged()
    } catch (e) {
      await alertError({
        title: t('index.opFailed'),
        content: e instanceof ApiError ? e.message : t('index.tryAgainLater'),
      })
    } finally {
      setBusy(false)
    }
  }

  async function handleDelete() {
    const yes = await confirm({
      title: t('index.deleteTitle'),
      content: t('index.deleteConfirm', { period: formatPeriod(payslip.period) }),
    })
    if (!yes) return
    setBusy(true)
    try {
      await api(`/payslips/${payslip.id}`, { method: 'DELETE' })
      await toastSuccess(t('index.deleted'))
      onChanged()
    } catch (e) {
      await alertError({
        title: t('index.deleteFailed'),
        content: e instanceof ApiError ? e.message : t('index.tryAgainLater'),
      })
    } finally {
      setBusy(false)
    }
  }

  const statusVariant = STATUS_VARIANT[payslip.status]

  return (
    <Card className="gap-0 py-0">
      <CardHeader className="cursor-pointer py-4" onClick={toggleOpen}>
        {/* 头部两栏：左栏年月+徽章（可伸缩、徽章自动换行），右栏实发+菜单（不被挤压、不溢出卡片）。 */}
        <CardTitle className="flex items-start gap-2">
          <span className="mt-1 shrink-0 text-muted-foreground">
            {open ? (
              <ChevronDown className="size-4" />
            ) : (
              <ChevronRight className="size-4" />
            )}
          </span>
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <span className="font-semibold leading-6">{formatPeriod(payslip.period)}</span>
            <div className="flex flex-wrap items-center gap-1.5">
              {viewAdmin && payslip.employeeName && (
                <Badge variant="secondary">{payslip.employeeName}</Badge>
              )}
              {viewAdmin && (
                <Badge variant={statusVariant}>{statusLabel(payslip.status)}</Badge>
              )}
              {viewAdmin && payslip.status === 'scheduled' && payslip.scheduledAt && (
                <Badge variant="outline" className="gap-1 font-normal">
                  <CalendarClock className="size-3" />
                  {formatDateTime(payslip.scheduledAt)}
                </Badge>
              )}
              {/* 查看状态：员工/员工视角下同样需要看到「未查看」标识，便于快速定位未读。 */}
              {payslip.status === 'issued' && (
                <Badge
                  variant={payslip.viewedAt ? 'success' : 'outline'}
                  className="gap-1"
                >
                  {payslip.viewedAt ? (
                    <Eye className="size-3" />
                  ) : (
                    <EyeOff className="size-3" />
                  )}
                  {payslip.viewedAt ? t('index.viewed') : t('index.notViewed')}
                </Badge>
              )}
              {payslip.status === 'issued' && payslip.acknowledgedAt && (
                <Badge variant="success" className="gap-1">
                  <CheckCircle2 className="size-3" /> {t('index.acked')}
                </Badge>
              )}
            </div>
          </div>
          <span className="flex shrink-0 items-center gap-1">
            <span className="whitespace-nowrap text-base font-semibold text-green-600 dark:text-green-400">
              {t('common.net')} {formatMoney(payslip.net)}
            </span>
            {viewAdmin && (
              <AdminMenu
                payslip={payslip}
                busy={busy}
                onEdit={onEdit}
                onNote={onNote}
                onRemind={handleRemind}
                onChangeStatus={changeStatus}
                onDelete={handleDelete}
              />
            )}
          </span>
        </CardTitle>
      </CardHeader>
      {open && (
        <CardContent className="relative border-t py-4 text-sm">
          {/* 员工查看详情叠加水印（机密 · 姓名 · 日期）；管理员视图不加。 */}
          {!viewAdmin && <Watermark name={watermarkName} />}
          {/* 管理员查看本人工资条：切换「管理 / 员工」视角。 */}
          {isAdmin && isOwn && (
            <div className="relative z-10 mb-3 flex justify-end">
              <Button
                variant="outline"
                size="sm"
                onClick={() => setAsEmployee((v) => !v)}
              >
                {asEmployee ? (
                  <>
                    <ShieldCheck className="size-4" /> {t('index.backToAdminView')}
                  </>
                ) : (
                  <>
                    <Eye className="size-4" /> {t('index.viewAsEmployee')}
                  </>
                )}
              </Button>
            </div>
          )}
          <div className="mb-3 flex gap-6">
            <span>
              {t('common.gross')}{' '}
              <b className="text-foreground">{formatMoney(payslip.gross)}</b>
            </span>
            <span>
              {t('common.deduction')}{' '}
              <b className="text-foreground">{formatMoney(payslip.deduction)}</b>
            </span>
          </div>
          {payslip.items.length > 0 && (
            <ul className="divide-y rounded-md border">
              {payslip.items.map((it, i) => (
                <li
                  key={i}
                  className="flex items-center justify-between px-3 py-2"
                >
                  <span className="flex items-center gap-2">
                    <Badge variant={it.type === 'earning' ? 'success' : 'muted'}>
                      {it.type === 'earning' ? t('index.itemEarning') : t('index.itemDeduction')}
                    </Badge>
                    {it.label}
                  </span>
                  <span
                    className={
                      it.type === 'earning'
                        ? 'text-foreground'
                        : 'text-muted-foreground'
                    }
                  >
                    {it.type === 'earning' ? '+' : '-'}
                    {formatMoney(it.amount)}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {payslip.remark && (
            <p className="mt-3 text-muted-foreground">{t('index.remarkLabel', { text: payslip.remark })}</p>
          )}
          {payslip.status === 'issued' && (
            <AckSection
              payslip={payslip}
              isAdmin={viewAdmin}
              busy={busy}
              onAck={onAck}
              onDispute={onDispute}
              onViewSignature={onViewSignature}
            />
          )}
          {/* 导出：单条工资条 PDF / 浏览器打印视图（员工本人 + 管理员均可，已发放才显示） */}
          {(payslip.status === 'issued' || viewAdmin) && (
            <div className="relative z-0 mt-3 flex flex-wrap gap-2 border-t pt-3">
              <Button
                size="sm"
                variant="outline"
                disabled={exporting !== null}
                onClick={() => exportOne('pdf')}
              >
                <FileText className="size-4" />
                {exporting === 'pdf' ? t('index.exportGenerating') : t('index.exportPdf')}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={exporting !== null}
                onClick={() => exportOne('print')}
              >
                <Printer className="size-4" />
                {exporting === 'print' ? t('index.printPreparing') : t('common.print')}
              </Button>
            </div>
          )}
        </CardContent>
      )}
    </Card>
  )
}

// 签收/反馈区：员工侧给「确认签收」入口或展示自己的签收回执；管理员侧展示员工签收状态/时间/反馈。
function AckSection({
  payslip,
  isAdmin,
  busy,
  onAck,
  onDispute,
  onViewSignature,
}: {
  payslip: Payslip
  isAdmin: boolean
  busy: boolean
  onAck: () => void
  onDispute: () => void
  onViewSignature: () => void
}) {
  const { t } = useT()
  const acked = !!payslip.acknowledgedAt

  // 管理员视角：只读展示签收情况。
  if (isAdmin) {
    return (
      <div className="mt-3 border-t pt-3">
        {acked ? (
          <div className="space-y-1">
            <p className="flex items-center gap-2 text-green-600 dark:text-green-400">
              <CheckCircle2 className="size-4" />
              {t('index.ackedByEmployeeAt', {
                time: formatDateTime(payslip.acknowledgedAt),
              })}
              {payslip.hasSignature && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7"
                  onClick={onViewSignature}
                >
                  <FileSignature className="size-4" /> {t('index.viewSignature')}
                </Button>
              )}
            </p>
            {payslip.feedback && (
              <p className="text-muted-foreground">
                {t('index.feedbackLabel', { text: payslip.feedback })}
              </p>
            )}
          </div>
        ) : (
          <p className="text-muted-foreground">{t('index.notAckedYet')}</p>
        )}
      </div>
    )
  }

  // 员工视角：未签收给入口，已签收展示回执；无论是否签收，都提供「提异议」通道（B4）。
  return (
    <div className="relative z-0 mt-3 space-y-2 border-t pt-3">
      {acked ? (
        <div className="space-y-1">
          <p className="flex items-center gap-2 text-green-600 dark:text-green-400">
            <CheckCircle2 className="size-4" />
            {t('index.ackedBySelfAt', {
              time: formatDateTime(payslip.acknowledgedAt),
            })}
            {payslip.hasSignature && (
              <Button
                variant="ghost"
                size="sm"
                className="h-7"
                onClick={onViewSignature}
              >
                <FileSignature className="size-4" /> {t('index.viewSignature')}
              </Button>
            )}
          </p>
          {payslip.feedback && (
            <p className="text-muted-foreground">{t('index.yourFeedbackLabel', { text: payslip.feedback })}</p>
          )}
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-muted-foreground">
            {t('index.ackPrompt')}
          </span>
          <Button size="sm" onClick={onAck} disabled={busy}>
            <PenLine className="size-4" /> {t('index.ackButton')}
          </Button>
        </div>
      )}
      {/* 异议入口：独立于签收状态，签收前后均可对金额提出疑问。 */}
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground">
          {t('index.disputePrompt')}
        </span>
        <Button variant="ghost" size="sm" className="h-7" onClick={onDispute}>
          <MessageSquareWarning className="size-4" /> {t('index.disputeButton')}
        </Button>
      </div>
    </div>
  )
}

// 管理员操作菜单：按状态给出可用动作（发放/撤回/重发/编辑/删除）。
function AdminMenu({
  payslip,
  busy,
  onEdit,
  onNote,
  onRemind,
  onChangeStatus,
  onDelete,
}: {
  payslip: Payslip
  busy: boolean
  onEdit: () => void
  onNote: () => void
  onRemind: () => void
  onChangeStatus: (status: PayslipStatus, successText: string) => void
  onDelete: () => void
}) {
  const { t } = useT()
  const stop = (e: Event | React.SyntheticEvent) => e.stopPropagation()
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          disabled={busy}
          aria-label={t('index.moreActions')}
          onClick={(e) => e.stopPropagation()}
        >
          <MoreVertical className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" onClick={(e) => e.stopPropagation()}>
        {payslip.status !== 'issued' && (
          <DropdownMenuItem
            onSelect={(e) => {
              stop(e)
              onChangeStatus('issued', payslip.status === 'scheduled' ? t('index.issuedNow') : t('index.issuedOk'))
            }}
          >
            <Send className="size-4" />
            {payslip.status === 'revoked'
              ? t('index.reissue')
              : payslip.status === 'scheduled'
                ? t('index.issueNow')
                : t('index.issue')}
          </DropdownMenuItem>
        )}
        {payslip.status === 'scheduled' && (
          <DropdownMenuItem
            onSelect={(e) => {
              stop(e)
              onChangeStatus('draft', t('index.scheduledCanceled'))
            }}
          >
            <X className="size-4" /> {t('index.cancelSchedule')}
          </DropdownMenuItem>
        )}
        {payslip.status === 'issued' && (
          <DropdownMenuItem
            onSelect={(e) => {
              stop(e)
              onChangeStatus('revoked', t('index.revokedOk'))
            }}
          >
            <Undo2 className="size-4" /> {t('index.revoke')}
          </DropdownMenuItem>
        )}
        {payslip.status === 'issued' && (
          <DropdownMenuItem
            onSelect={(e) => {
              stop(e)
              onChangeStatus('draft', t('index.toDraftOk'))
            }}
          >
            <RotateCcw className="size-4" /> {t('index.toDraft')}
          </DropdownMenuItem>
        )}
        {payslip.status === 'issued' && !payslip.viewedAt && (
          <DropdownMenuItem
            onSelect={(e) => {
              stop(e)
              onRemind()
            }}
          >
            <BellRing className="size-4" /> {t('index.remindUnviewed')}
          </DropdownMenuItem>
        )}
        <DropdownMenuItem
          onSelect={(e) => {
            stop(e)
            onNote()
          }}
        >
          <MessageSquarePlus className="size-4" /> {t('index.noteNotify')}
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={(e) => {
            stop(e)
            onEdit()
          }}
        >
          <Pencil className="size-4" /> {t('common.edit')}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          variant="destructive"
          onSelect={(e) => {
            stop(e)
            onDelete()
          }}
        >
          <Trash2 className="size-4" /> {t('common.delete')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
