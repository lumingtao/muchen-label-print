import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import { Alert, Button, Checkbox, Empty, Input, Space, Spin, Tag, theme } from 'antd'
import { LabelPrintPanel, labelPrintAction, useLabelPrint, type LabelFields } from '../print/label-print'
import { LabelHttpError, newRequestId, type LabelConfirmation, type LabelItem, type LabelPage, type LabelPrintApi, type LabelScope } from './client'

type Props = {
  api: LabelPrintApi
  scope?: LabelScope
  onClose?: () => void
  bluefyUrl?: string
  title?: string
  refreshKey?: number
  pendingStorageKey?: string
  onSearchChange?: (query: string) => void
  paginated?: boolean
  formatPrice?: (price: number) => string
}

type PendingConfirmation = { body: LabelConfirmation; batch: boolean }

function readPending(key?: string): PendingConfirmation | null {
  if (!key) return null
  try {
    const pending = JSON.parse(sessionStorage.getItem(key) ?? 'null')
    return pending && typeof pending.body?.requestId === 'string' && Array.isArray(pending.body.ids) &&
      pending.body.ids.length > 0 && pending.body.codes && typeof pending.batch === 'boolean' ? pending : null
  } catch { return null }
}

const formatDemoPrice = (price: number) => `¥${price.toFixed(2)}`

export function LabelPrintFeature({ api, scope = {}, onClose, bluefyUrl, title = '标签打印', refreshKey, pendingStorageKey,
  formatPrice = formatDemoPrice, onSearchChange, paginated = false }: Props) {
  const { token } = theme.useToken()
  const job = useLabelPrint()
  const [loaded, setLoaded] = useState<LabelItem[]>()
  const items = loaded ?? []
  const [batchSelection, setSelected] = useState<string[] | null>(null)
  const [previewId, setPreviewId] = useState<string>()
  const previewRef = useRef<HTMLElement>(null)
  const [loading, setLoading] = useState(true)
  const [query, setQuery] = useState<string>()
  const [page, setPage] = useState(1)
  const [pageInfo, setPageInfo] = useState<LabelPage>()
  const [revision, setRevision] = useState(0)
  const [saving, setSaving] = useState(false)
  const [listError, setListError] = useState('')
  const [saveError, setSaveError] = useState('')
  const [canClearPending, setCanClearPending] = useState(false)
  const [pending, setPending] = useState(() => readPending(pendingStorageKey))
  const submitting = useRef(false)
  const { orderId, unitId } = scope
  const q = query ?? scope.q
  const working = saving || job.printing

  const list = useCallback(() => api.list({ orderId, unitId, q }, paginated && !unitId ? page : undefined),
    [api, orderId, unitId, q, paginated, page])
  useEffect(() => {
    if (working) return
    let current = true
    setLoading(true)
    setListError('')
    void list().then(({ items: next, page: currentPage, pageSize, total }) => {
      if (!current) return
      setPageInfo(paginated && !unitId && currentPage && pageSize && total !== undefined
        ? { page: currentPage, pageSize, total } : undefined)
      setLoaded(next)
      setSelected(previous => !next.length ? null : previous ? previous.filter(id => next.some(item => item.id === id)) :
        next.filter(item => item.prints === 0).map(item => item.id))
    }).catch(error => {
      if (current) {
        setPageInfo(undefined)
        setLoaded(undefined)
        setSelected(null)
        setListError(error instanceof Error ? error.message : '无法读取标签。')
      }
    }).finally(() => { if (current) setLoading(false) })
    return () => { current = false }
  }, [api, list, revision, working, refreshKey])

  const checked = batchSelection ?? []
  const chosen = items.filter(item => checked.includes(item.id))
  const fields = (item: LabelItem): LabelFields => ({
    code: item.code, model: item.model, part: item.part, grade: item.grade, price: formatPrice(item.price),
  })
  const labels = chosen.map(fields)
  const preview = items.find(item => item.id === previewId) ?? chosen[0] ?? items[0]
  const locked = loading || working
  const printLocked = locked || !!pending
  const pages = pageInfo ? Math.max(1, Math.ceil(pageInfo.total / pageInfo.pageSize)) : 1
  const pendingIds = new Set(pending?.body.ids)

  function changePage(next: number) {
    setSelected(null)
    setPreviewId(undefined)
    setPage(next)
  }

  function showPreview(item: LabelItem, scroll: boolean) {
    setPreviewId(item.id)
    if (scroll) previewRef.current?.scrollIntoView({ block: 'nearest' })
  }

  function rememberPending(task: PendingConfirmation | null) {
    setPending(task)
    if (!pendingStorageKey) return
    try {
      if (task) sessionStorage.setItem(pendingStorageKey, JSON.stringify(task))
      else sessionStorage.removeItem(pendingStorageKey)
    } catch { /* The current page still retains the receipt. */ }
  }

  function reportFailure(failure: unknown) {
    setCanClearPending(failure instanceof LabelHttpError && [400, 409].includes(failure.status) &&
      failure.code !== 'PRINT_ACTOR_CHANGED')
    const detail = failure instanceof Error ? failure.message : '无法获取服务响应。'
    setSaveError(detail)
  }

  async function confirmPrint(task: PendingConfirmation, retryTransient = false) {
    try {
      await api.confirm(task.body)
    } catch (failure) {
      if (!retryTransient || (failure instanceof LabelHttpError && failure.status >= 400 && failure.status < 500)) throw failure
      await api.confirm(task.body)
    }
    rememberPending(null)
    if (task.batch) setSelected(current => current?.filter(id => !task.body.ids.includes(id)) ?? null)
    setRevision(value => value + 1)
  }

  async function retryConfirmation() {
    if (!pending || submitting.current) return
    submitting.current = true
    setSaving(true)
    setSaveError('')
    setCanClearPending(false)
    try { await confirmPrint(pending) }
    catch (failure) { reportFailure(failure) }
    finally { submitting.current = false; setSaving(false) }
  }

  async function startPrint(item?: LabelItem) {
    if (!loaded || printLocked || submitting.current) return
    const targets = item ? [item] : chosen
    if (!job.canPrint(targets.length)) return

    submitting.current = true
    setSaving(true)
    setSaveError('')
    setCanClearPending(false)
    if (item) showPreview(item, false)
    try {
      const sent = new Set(await job.open(targets.map(fields)))
      const recorded = targets.filter(target => sent.has(target.code))
      if (!recorded.length) return

      const task = { batch: !item, body: {
        requestId: newRequestId(),
        ids: recorded.map(target => target.id),
        codes: Object.fromEntries(recorded.map(target => [target.id, target.code])),
      } }
      rememberPending(task)
      await confirmPrint(task, true)
    } catch (failure) {
      reportFailure(failure)
    } finally {
      submitting.current = false
      setSaving(false)
    }
  }

  return <section className="label-feature" style={{ maxWidth: 960, margin: '0 auto', padding: 16,
    '--batch-border': token.colorBorderSecondary, '--batch-muted': token.colorTextSecondary,
    '--row-preview-border': token.colorPrimaryBorder, '--row-preview-background': token.colorPrimaryBg,
  } as CSSProperties}>
    <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
      <h1 style={{ margin: '0 0 12px' }}>{title}</h1>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
        <Button disabled={locked} onClick={() => setRevision(value => value + 1)}>刷新标签</Button>
        {onClose && <Button disabled={locked} onClick={onClose}>返回系统</Button>}
      </div>
    </header>
    <Input.Search key={scope.q} aria-label="搜索物料码、机型或配件" placeholder="搜索物料码、机型或配件" allowClear
      defaultValue={scope.q} disabled={locked} onSearch={value => {
        const keyword = value.trim()
        if (paginated && (keyword !== (q ?? '') || page !== 1)) changePage(1)
        setQuery(keyword)
        onSearchChange?.(keyword)
      }}
      style={{ maxWidth: 420, marginBottom: 12 }} />
    {listError && <Alert type="error" showIcon title={listError} style={{ marginBottom: 12 }} />}
    {pending && <Alert type={saveError ? 'error' : 'info'} showIcon
      title={`有 ${pending.body.ids.length} 件已提交打印，等待登记`}
      description={saveError || '重试登记会使用原请求，不会再次发送标签。'}
      action={<div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
        <Button loading={saving} onClick={() => void retryConfirmation()}>重试登记</Button>
        {canClearPending && <Button disabled={saving} onClick={() => {
          rememberPending(null)
          setSaveError('')
          setCanClearPending(false)
        }}>结束登记重试</Button>}
      </div>} />}
    {!pending && saveError && <Alert type="error" showIcon title={saveError} />}
    {loading ? <Spin tip="正在读取标签"><div style={{ minHeight: 120 }} /></Spin> : <>
      <LabelPrintPanel job={job} labels={labels} disabled={saving || !!pending} bluefyUrl={bluefyUrl}
        mobileHeaders={['物料码', '机型及配件', '成色', '售价']}
        previewLabel={preview && fields(preview)} previewRef={previewRef} />
      <section className="batch-label-range" aria-label="打印范围">
        <h2 style={{ fontSize: 18 }}>打印范围 · 已选 {checked.length} 件</h2>
        {pageInfo && <p role="status">共 {pageInfo.total} 件 · 第 {pageInfo.page} / {pages} 页</p>}
        {items.length ? <>
          <Checkbox disabled={locked} checked={checked.length === items.length}
            indeterminate={checked.length > 0 && checked.length < items.length}
            onChange={event => setSelected(event.target.checked ? items.map(item => item.id) : [])}>
            {pages > 1 ? '全选本页' : '全选'}
          </Checkbox>
          <ul className="batch-label-rows">
            {items.map(item => <li className="batch-label-row" key={item.id}>
                <Checkbox aria-label={`选择 ${item.part} ${item.code}`} checked={checked.includes(item.id)}
                  disabled={locked}
                  onChange={event => setSelected(event.target.checked ? [...checked, item.id] : checked.filter(id => id !== item.id))} />
                <button type="button" className="batch-label-row-text label-row-preview"
                  aria-label={`预览 ${item.part} ${item.code}`} aria-pressed={preview?.id === item.id}
                  disabled={locked} onClick={() => showPreview(item, true)}>
                  <strong>{item.part} · {item.model}</strong><code>{item.code}</code>
                </button>
                <div className="label-row-actions">
                  <Tag>{pendingIds.has(item.id) ? '待登记' : item.prints > 0 ? '已提交打印' : '未提交打印'}</Tag>
                  <Button aria-label={`${item.prints ? '补打' : '打印'} ${item.part} ${item.code}`}
                    disabled={printLocked || !job.canPrint(1)} onClick={() => void startPrint(item)}>
                    {item.prints ? '补打' : '打印'}
                  </Button>
                </div>
              </li>)}
          </ul>
        </> : <Empty description="当前范围没有可打印的标签" />}
      </section>
      {pageInfo && pages > 1 && <Space role="group" aria-label="标签分页">
        <Button disabled={printLocked || pageInfo.page <= 1} onClick={() => changePage(pageInfo.page - 1)}>上一页</Button>
        <Button disabled={printLocked || pageInfo.page >= pages} onClick={() => changePage(pageInfo.page + 1)}>下一页</Button>
      </Space>}
      <div className="batch-label-footer" style={{ marginTop: 16 }}>
        <Button type="primary" loading={working} disabled={printLocked || !job.canPrint(labels.length)}
          onClick={() => void startPrint()}>
          {labelPrintAction(job.method, { batch: chosen.length > 1, reprint: chosen.every(item => item.prints > 0) })}
        </Button>
      </div>
    </>}
  </section>
}
