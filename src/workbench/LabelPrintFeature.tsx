import { useCallback, useEffect, useRef, useState } from 'react'
import { Alert, Button, Modal, Spin } from 'antd'
import { FittedLabelPreview, LabelPrintPanel, labelPrintAction, maxCopies, useLabelPrint, type LabelFields } from '../print/label-print'
import { LabelHttpError, newRequestId, type LabelConfirmation, type LabelJobItem, type LabelPage, type LabelPrintApi, type LabelScope } from './client'

import { acceptDp26HostSelection } from '../print/dp26-bluetooth'
import { IosLabelPdfActions } from '../print/ios-label-pdf-actions'
import { ItemThumb, usePreviewSwipe, WorkbenchIcon } from './label-workbench-icon'
import './label-workbench-light.css'

type Props = {
  api: LabelPrintApi
  scope?: LabelScope
  onClose?: () => void
  bluefyUrl?: string
  title?: string
  refreshKey?: number
  pendingStorageKey?: string
  nativePdfWorker?: string
  onSearchChange?: (query: string) => void
  paginated?: boolean
  formatPrice?: (price: number) => string
}

type PendingConfirmation = { body: LabelConfirmation; batch: boolean }

function readPending(key?: string): PendingConfirmation | null {
  if (!key) return null
  try {
    const pending = JSON.parse(sessionStorage.getItem(key) ?? 'null')
    if (!pending || typeof pending.body?.requestId !== 'string' || typeof pending.batch !== 'boolean') return null
    const { body } = pending
    if (body.kind === 'device') return typeof body.intakeId === 'string' && /^RX-\d+$/.test(body.intakeId) &&
      body.code === body.intakeId && !pending.batch ? pending : null
    return Array.isArray(body.ids) && body.ids.length > 0 && body.codes ? pending : null
  } catch { return null }
}

const confirmationIds = (body: LabelConfirmation) => body.kind === 'device' ? [body.intakeId] : body.ids
const itemPart = (item: LabelJobItem) => item.kind === 'device' ? '整机' : item.part
const formatDemoPrice = (price: number) => `¥${price.toFixed(2)}`

function readSelection(key: string | undefined) {
  if (key) {
    try {
      const data: unknown = JSON.parse(sessionStorage.getItem(key) ?? '[]')
      if (Array.isArray(data)) return new Map<string, boolean>(data.filter(entry =>
        Array.isArray(entry) && typeof entry[0] === 'string' && typeof entry[1] === 'boolean'))
    } catch { /* Keep the selection in this component when storage is unavailable. */ }
  }
  return new Map<string, boolean>()
}

export function LabelPrintFeature(props: Props) {
  const {orderId,unitId,intakeId} = props.scope ?? {}
  const scopeKey = JSON.stringify([orderId,unitId,intakeId])
  return <ScopedLabelPrintFeature key={scopeKey} {...props} scopeKey={scopeKey} />
}

function ScopedLabelPrintFeature({ api, scope = {}, onClose, bluefyUrl, title = '标签打印', refreshKey, pendingStorageKey,
  nativePdfWorker, scopeKey, formatPrice = formatDemoPrice, onSearchChange, paginated = false }: Props & {scopeKey: string}) {
  const job = useLabelPrint(true, !!scope.intakeId, nativePdfWorker)
  const scoped = Boolean(scope.orderId || scope.unitId || scope.intakeId)
  const selectionKey = scoped && pendingStorageKey ? 'muchen-label-selection:' + pendingStorageKey + ':' + scopeKey : undefined
  const [selection, setSelection] = useState(() => readSelection(selectionKey))
  function choose(ids: string[], checked: boolean) {
    setSelection(previous => {
      const next = new Map(previous)
      for (const id of ids) {
        if (checked === scoped) next.delete(id)
        else next.set(id,checked)
      }
      return next
    })
  }
  useEffect(() => {
    if (!selectionKey) return
    try {
      if (selection.size) sessionStorage.setItem(selectionKey, JSON.stringify([...selection]))
      else sessionStorage.removeItem(selectionKey)
    } catch { /* The working selection is still in memory. */ }
  }, [selectionKey,selection])
  const [loaded, setLoaded] = useState<LabelJobItem[]>()
  const items = loaded ?? []
  const [previewId, setPreviewId] = useState<string>()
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
  const { orderId, unitId, intakeId } = scope
  const exactItem = !!(unitId || intakeId)
  const q = query ?? scope.q
  const working = saving || job.printing

  const list = useCallback(async () => {
    if (intakeId && (!/^RX-\d+$/.test(intakeId) || orderId || unitId || q)) throw new Error('整机打印需要一个有效来件号。')
    const result = await api.list({ orderId, unitId, intakeId, q: intakeId ? undefined : q }, paginated && !exactItem ? page : undefined)
    if (intakeId && (result.items.length > 1 || result.items.some(item => item.kind !== 'device' || item.id !== intakeId || item.code !== intakeId))) {
      throw new Error('标签服务返回的来件号不匹配，已停止打印。')
    }
    if (intakeId && result.items.some(item => item.kind === 'device' &&
      (!Object.hasOwn(item, 'conditionMark') || (item.conditionMark !== null && typeof item.conditionMark !== 'string') ||
        !Object.hasOwn(item, 'imei') || !Object.hasOwn(item, 'idLocked') ||
        (item.imei !== null && (typeof item.imei !== 'string' || !/^\d{15}$/.test(item.imei))) ||
        (item.serial != null && (typeof item.serial !== 'string' || !item.serial.trim() || item.serial.length > 40)) ||
        [item.capacity, item.color, item.country].some(value => value != null && typeof value !== 'string') ||
        (item.idLocked !== null && typeof item.idLocked !== 'boolean')))) {
      throw new Error('拆机件管理与整机标签工作台版本不匹配，请同时更新后再打印。')
    }
    if (!intakeId && result.items.some(item => item.kind === 'device')) throw new Error('当前不是整机打印范围。')
    return result
  }, [api, orderId, unitId, intakeId, q, paginated, exactItem, page])
  useEffect(() => {
    if (working) return
    let current = true
    setLoading(true)
    setListError('')
    void list().then(({ items: next, page: currentPage, pageSize, total }) => {
      if (!current) return
      setPageInfo(paginated && !exactItem && currentPage && pageSize && total !== undefined
        ? { page: currentPage, pageSize, total } : undefined)
      setLoaded(next)
    }).catch(error => {
      if (current) {
        setPageInfo(undefined)
        setLoaded(undefined)
        setListError(error instanceof Error ? error.message : '无法读取标签。')
      }
    }).finally(() => { if (current) setLoading(false) })
    return () => { current = false }
  }, [api, list, revision, working, refreshKey, paginated, exactItem])

  const chosen = items.filter(item => selection.get(item.id) ?? scoped)
  const checked = new Set(chosen.map(item => item.id))
  const fields = (item: LabelJobItem): LabelFields => ({
    code: item.code, model: item.model, part: itemPart(item), grade: item.kind === 'device' ? item.spec : item.grade,
    price: item.kind === 'device' ? '' : formatPrice(item.price),
    ...(item.kind === 'device' ? { wholeDevice: { imei: item.imei, serial: item.serial, capacity: item.capacity, country: item.country, idLocked: item.idLocked, conditionMark: item.conditionMark } } : {}),
  })
  const labels = chosen.map(fields)
  const preview = items.find(item => item.id === previewId) ?? chosen[0] ?? items[0]
  const locked = loading || working
  const printLocked = locked || !!pending
  const pages = pageInfo ? Math.max(1, Math.ceil(pageInfo.total / pageInfo.pageSize)) : 1
  const pendingIds = new Set(pending ? confirmationIds(pending.body) : [])

  function changePage(next: number) {
    setPreviewId(undefined)
    setPage(next)
  }

  function showPreview(item: LabelJobItem) {
    setPreviewId(item.id)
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
    if (task.batch) choose(confirmationIds(task.body),false)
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

  async function startPrint(item?: LabelJobItem) {
    if (!loaded || printLocked || submitting.current) return
    const targets = item ? [item] : chosen
    if (!job.canPrint(targets.length)) return

    submitting.current = true
    setSaving(true)
    setSaveError('')
    setCanClearPending(false)
    if (item) showPreview(item)
    try {
      const sent = new Set(await job.open(targets.map(fields)))
      const recorded = targets.filter(target => sent.has(target.code))
      if (!recorded.length) return

      const requestId = newRequestId()
      const task: PendingConfirmation = intakeId
        ? { batch: false, body: { kind: 'device', requestId, intakeId, code: recorded[0].code } }
        : { batch: !item, body: { requestId, ids: recorded.map(target => target.id),
          codes: Object.fromEntries(recorded.map(target => [target.id, target.code])) } }
      rememberPending(task)
      await confirmPrint(task, true)
    } catch (failure) {
      reportFailure(failure)
    } finally {
      submitting.current = false
      setSaving(false)
    }
  }

  const scopeIndex = intakeId ? 2 : unitId ? 1 : orderId ? 3 : 0
  const [keyword, setKeyword] = useState(scope.q ?? '')
  const [searchOpen, setSearchOpen] = useState(!!scope.q)
  const [settings, setSettings] = useState(false)
  const [connectPrompt, setConnectPrompt] = useState(() => {
    try { return localStorage.getItem('muchen-label-print.method') === 'bluetooth' } catch { return false }
  })
  const dp26Active = job.method === 'bluetooth' && job.canUseBluetooth
  const dp26Allowed = dp26Active && !loading && !listError && items.length > 0
  useEffect(() => {
    if (job.bluetooth.device) setConnectPrompt(false)
  }, [job.bluetooth.device])
  useEffect(() => {
    if (!dp26Allowed || window.parent === window) return
    function receive(event: MessageEvent) {
      if (event.origin !== window.location.origin || event.source !== window.parent ||
          event.data?.type !== 'muchen-label-print:dp26-selected') return
      if (typeof event.data.deviceId === 'string') acceptDp26HostSelection(event.data.deviceId)
    }
    window.addEventListener('message', receive)
    window.parent.postMessage({type:'muchen-label-print:dp26-ready'}, window.location.origin)
    return () => window.removeEventListener('message', receive)
  }, [dp26Allowed])
  const [zoom, setZoom] = useState(false)
  const [intent, setIntent] = useState<{ signature: string; items: LabelJobItem[]; rowId?: string }>()
  const previewBoard = useRef<HTMLElement>(null)
  const searchPending = !intakeId && keyword.trim() !== (q ?? '')
  const listLocked = locked || searchPending
  const blocked = printLocked || searchPending
  const search = useCallback((value: string) => {
    const next = value.trim()
    if (next === (q ?? '')) return
    if (paginated && page !== 1) setPage(1)
    setPreviewId(undefined)
    setLoading(true)
    setQuery(next)
    onSearchChange?.(next)
  }, [q, paginated, page, onSearchChange])
  useEffect(() => {
    if (!searchPending || working) return
    const timer = window.setTimeout(() => search(keyword), 240)
    return () => window.clearTimeout(timer)
  }, [keyword, search, searchPending, working])

  const visiblePreview = !listLocked ? preview : undefined
  const previewIndex = visiblePreview ? items.indexOf(visiblePreview) : -1
  function stepPreview(offset: number) {
    if (listLocked || items.length < 2) return
    showPreview(items[(previewIndex + offset + items.length) % items.length])
  }
  const swipe = usePreviewSwipe(stepPreview)
  const paperLabel = job.hasValidPaper ? [job.paper.width, job.paper.height].join(' × ') + ' mm' : '检查纸型'
  const printCaption = job.hasValidPaper && job.hasValidCopies
    ? (job.method === 'ios' ? '打开 PDF · ' : '打印 ') + (chosen.length * (job.copies ?? 0)) + ' 张' : '检查打印设置'
  const describe = (item: LabelJobItem) => item.kind === 'device' ? item.model : item.part + ' · ' + item.model
  const detail = (item: LabelJobItem) => item.kind === 'device' ? [item.spec, item.conditionMark].filter(Boolean).join(' · ')
    : [item.grade, formatPrice(item.price)].filter(Boolean).join(' · ')
  const signature = (targets: LabelJobItem[]) => JSON.stringify([
    orderId, unitId, intakeId, q, page, job.method, job.paper.width, job.paper.height, job.copies, targets.map(item => [item.id, fields(item)]),
  ])
  const confirmTargets = intent?.rowId ? items.filter(item => item.id === intent.rowId) : chosen
  const canConfirm = !!intent && !blocked && intent.signature === signature(confirmTargets) && job.canPrint(confirmTargets.length)
  const outputAction = (targets: LabelJobItem[]) => labelPrintAction(job.method,
    { batch: targets.length > 1, reprint: targets.length > 0 && targets.every(item => item.prints > 0) })
  const summaryCount = intent?.items.length ?? 0
  function requestOutput(item?: LabelJobItem) {
    const targets = item ? [item] : chosen
    if (blocked || !job.canPrint(targets.length)) return
    if (job.method === 'ios') { void startPrint(item); return }
    if (item) showPreview(item)
    setIntent({ signature:signature(targets), items:[...targets], rowId:item?.id })
  }
  function confirmOutput() {
    if (!canConfirm) return
    const row = intent?.rowId ? confirmTargets[0] : undefined
    setIntent(undefined)
    void startPrint(row)
  }
  function selectItem(item: LabelJobItem) {
    showPreview(item)
    if (window.matchMedia('(max-width: 759px)').matches) {
      const box = previewBoard.current
      if (box && box.getBoundingClientRect().top > window.innerHeight - 148) {
        box.scrollIntoView({block:'center', behavior:window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth'})
      }
    }
  }
  const pager = () => items.length > 1 ? <div className="xPager" role="group" aria-label="预览标签切换">
    <button className="ll-icon" type="button" aria-label="上一张" disabled={listLocked} onClick={() => stepPreview(-1)}><WorkbenchIcon name="prev" size={17} /></button>
    <span aria-live="polite">{previewIndex + 1} / {items.length}</span>
    <button className="ll-icon" type="button" aria-label="下一张" disabled={listLocked} onClick={() => stepPreview(1)}><WorkbenchIcon name="next" size={17} /></button>
  </div> : null

  return <section className="label-feature xDesk">
    <header className="xTop"><h1>{title}</h1>
      <button className="xSettings" type="button" disabled={working} onClick={() => setSettings(true)} aria-label="打印设置">
        <WorkbenchIcon name="settings" />设置
      </button>
      {dp26Allowed && !job.bluetooth.device && !settings && !connectPrompt && <button className="xSettings" type="button"
        disabled={!!job.bluetooth.busy}
        onClick={() => job.bluetooth.ready ? void job.connect() : setConnectPrompt(true)}>
        {job.bluetooth.busy === 'connect' ? '正在连接 DP26…' : '连接 DP26'}
      </button>}
      {onClose && <button type="button" disabled={working} onClick={onClose}>返回系统</button>}
    </header>
    <div className="xTabs" aria-label="打印入口，当前范围由原系统决定" role="group">
      {['全部配件', '单件', '整机', '当前单据'].map((label, i) =>
        <span key={label} aria-current={i === scopeIndex ? 'true' : undefined}>{label}</span>)}
    </div>
    {listError && <Alert className="ll-notice" type="error" showIcon title={listError}
      action={<Button onClick={() => setRevision(value => value + 1)}>刷新标签</Button>} />}
    {pending && <Alert className="ll-notice" type={saveError ? 'error' : 'info'} showIcon
      title={'有 ' + confirmationIds(pending.body).length + ' 件已提交打印，等待登记'}
      description={saveError || '重试登记会使用原请求，不会再次发送标签。'}
      action={<div style={{display:'flex',flexWrap:'wrap',gap:8}}>
        <Button loading={saving} onClick={() => void retryConfirmation()}>重试登记</Button>
        {canClearPending && <Button disabled={saving} onClick={() => {
          rememberPending(null)
          setSaveError('')
          setCanClearPending(false)
        }}>结束登记重试</Button>}
      </div>} />}
    {!pending && saveError && <Alert className="ll-notice" type="error" showIcon title={saveError} />}
    <div className="xGrid">
      <section className="xLeft" aria-label="打印范围">
        {!intakeId && (scopeIndex === 0 || searchOpen) &&
          <form className="xFind" role="search" onSubmit={event => { event.preventDefault(); search(keyword) }}>
            <WorkbenchIcon name="search" size={19} />
            <input type="search" aria-label="搜索物料码、机型或配件" placeholder="搜机型、配件或单件码" autoComplete="off"
              value={keyword} disabled={working} onChange={event => setKeyword(event.currentTarget.value)} />
            {keyword && <button type="button" aria-label="清空搜索" onClick={() => {setKeyword(''); search('')}} disabled={working}>
              <WorkbenchIcon name="close" size={17} />
            </button>}
          </form>}
        <div className="xLine">
          <h2>{intakeId ? '整机标签 · ' + intakeId : unitId ? '当前配件' : orderId ? '当前单据 · ' + orderId : (pageInfo?.total ?? items.length) + ' 件配件'}</h2>
          {!intakeId && scopeIndex !== 0 && !searchOpen && <button type="button" aria-label="搜索当前范围" onClick={() => setSearchOpen(true)}>
            <WorkbenchIcon name="search" size={17} />
          </button>}
          {items.length > 1 && !searchPending && <button type="button" disabled={listLocked}
            onClick={() => choose(items.map(item => item.id),checked.size < items.length)}>
            {checked.size === items.length ? '取消全选' : pages > 1 ? '全选本页' : '全选'}
          </button>}
        </div>
        {loading || searchPending ? <div className="xEmpty" role="status"><Spin size="small" /> 正在读取标签</div>
          : items.length ? <ul className="xList" aria-label={intakeId ? '可打印整机' : '可打印单件'}>
            {items.map(item => <li className="xRow" key={item.id}>
              <label className="ll-check">
                <input type="checkbox" aria-label={'选择 ' + itemPart(item) + ' ' + item.code}
                  checked={checked.has(item.id)} disabled={listLocked}
                  onChange={event => choose([item.id],event.currentTarget.checked)} />
                <i aria-hidden="true"><WorkbenchIcon name="check" size={16} /></i>
              </label>
              <button type="button" className="xItem" aria-label={'预览 ' + itemPart(item) + ' ' + item.code}
                aria-pressed={visiblePreview?.id === item.id} disabled={listLocked} onClick={() => selectItem(item)}>
                <ItemThumb part={itemPart(item)} device={item.kind === 'device'} />
                <div className="xText"><strong>{describe(item)}</strong><code>{item.code}</code><span>{detail(item)}</span>
                  {pendingIds.has(item.id) ? <span className="ll-pending">待登记</span>
                    : item.prints > 0 ? <em>已提交打印</em> : null}
                </div>
              </button>
              <button type="button" className="xPrintOne" aria-label={(item.prints ? '补打 ' : '打印 ') + itemPart(item) + ' ' + item.code}
                disabled={blocked || !job.canPrint(1)} onClick={() => requestOutput(item)}>
                {item.prints ? '补打' : <WorkbenchIcon name="print" />}
              </button>
            </li>)}
          </ul>
            : <div className="xEmpty">{keyword ? '没有找到相关配件' : '当前范围没有可打印的标签'}
              {keyword && <button type="button" onClick={() => {setKeyword('');search('')}}>清空搜索</button>}
            </div>}
        {pageInfo && pages > 1 && <div className="ll-pages" role="group" aria-label="标签分页">
          <button type="button" disabled={blocked || pageInfo.page <= 1} onClick={() => changePage(pageInfo.page - 1)}>上一页</button>
          <span role="status">第 {pageInfo.page} / {pages} 页</span>
          <button type="button" disabled={blocked || pageInfo.page >= pages} onClick={() => changePage(pageInfo.page + 1)}>下一页</button>
        </div>}
      </section>
      {visiblePreview && <section className="xRight" ref={previewBoard} aria-label="标签预览">
        <div className="xLine"><h2>标签预览</h2>
          <button className="xPaper" type="button" aria-label="设置纸张尺寸" disabled={working} onClick={() => setSettings(true)}>
            {paperLabel}<WorkbenchIcon name="next" size={14} />
          </button>
        </div>
        <div className="xBoard">
          <button className="xStage" type="button" aria-label="放大预览" onPointerDown={swipe.start} onPointerUp={swipe.end} onPointerCancel={swipe.cancel}
            onClick={() => {if (swipe.clicked()) setZoom(true)}}>
            <FittedLabelPreview {...fields(visiblePreview)} paper={job.paper} /><i><WorkbenchIcon name="zoom" size={16} /></i>
          </button>
          <div className="xCaption"><strong>{describe(visiblePreview)}</strong>{pager()}</div>
        </div>
      </section>}
    </div>
    <footer className="xFooter">
      <div className="xBar">
        <div className="xCopies"><span>每件份数</span><div className="xSteps">
          <button type="button" aria-label="减少份数" disabled={working || !job.hasValidCopies || (job.copies ?? 0) <= 1}
            onClick={() => job.changeCopies((job.copies ?? 1)-1)}><WorkbenchIcon name="minus" size={17} /></button>
          <button type="button" aria-label="编辑份数" disabled={working} onClick={() => setSettings(true)}>{job.copies ?? '—'}</button>
          <button type="button" aria-label="增加份数" disabled={working || !job.hasValidCopies || (job.copies ?? 0) >= maxCopies}
            onClick={() => job.changeCopies((job.copies ?? 1)+1)}><WorkbenchIcon name="plus" size={17} /></button>
        </div></div>
        <button className="xMain" type="button" disabled={blocked || !job.canPrint(chosen.length)} onClick={() => requestOutput()}>
          <WorkbenchIcon name="print" /><strong>{printCaption}</strong><span>已选 {chosen.length} 件</span>
        </button>
      </div>
    </footer>
    <Modal title="连接 DP26" rootClassName="ll-overlay" centered open={dp26Allowed && connectPrompt && !settings && !job.bluetooth.device}
      onCancel={() => setConnectPrompt(false)} footer={null} width={360} destroyOnHidden>
      <p role="status">{job.bluetooth.busy === 'connect' ? '正在连接 DP26…' : job.loadError
        ? '蓝牙模块加载失败。' : job.bluetooth.ready ? '尚未连接打印机。' : '正在准备蓝牙连接…'}</p>
      <Button type="primary" block disabled={(!job.bluetooth.ready && !job.loadError) || !!job.bluetooth.busy}
        onClick={() => job.loadError ? job.loadBluetooth() : void job.connect()}>{job.loadError ? '重试准备' : '连接 DP26'}</Button>
      <Button type="text" block onClick={() => setConnectPrompt(false)}>稍后连接</Button>
    </Modal>
    <Modal title="打印设置" rootClassName="ll-overlay" open={settings} onCancel={() => setSettings(false)} footer={null}
      destroyOnHidden width={500}>
      <LabelPrintPanel controlsOnly job={job} labels={labels} disabled={saving || !!pending} bluefyUrl={bluefyUrl} />
      <Button disabled={locked} onClick={() => {setSettings(false);setRevision(value => value+1)}}>刷新标签</Button>
    </Modal>
    <Modal title="标签放大预览" rootClassName="ll-overlay" open={zoom} onCancel={() => setZoom(false)} footer={null}
      destroyOnHidden width={500}>
      {visiblePreview && <>
        <div className="xStage large" onPointerDown={swipe.start} onPointerUp={swipe.end} onPointerCancel={swipe.cancel}>
          <FittedLabelPreview {...fields(visiblePreview)} paper={job.paper} />
        </div>
        <div className="xCaption"><span>{paperLabel}</span>{pager()}</div>
      </>}
    </Modal>
    <Modal title="确认打印" rootClassName="ll-overlay" open={!!intent}
      width={460} destroyOnHidden okText={intent ? outputAction(intent.items) : '确认打印'} cancelText="取消"
      okButtonProps={{disabled:!canConfirm}} onOk={confirmOutput} onCancel={() => setIntent(undefined)}>
      {intent && <>
        <div className="ll-summary"><strong>{summaryCount} 件{'，共 ' + summaryCount*(job.copies ?? 0) + ' 张'}</strong>
          <span>{paperLabel}{' · 每件 ' + job.copies + ' 张'}</span>
        </div>
        {intent.items.map(item => <div className="ll-proof" key={item.id}>
          <strong>{describe(item)}</strong><span>{item.code}</span>
        </div>)}
        {!canConfirm && <p className="ll-output-note" role="alert">打印范围或设置已变化。请取消后重新选择。</p>}
      </>}
    </Modal>
    {!listError && <IosLabelPdfActions options={job.pdfOptions} onOpen={job.openPdfAgain} onSave={job.savePdf} onClose={job.closePdfOptions} />}
  </section>
}
