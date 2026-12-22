import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type Ref } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { App, Button, Checkbox, Drawer, Input, Radio, Select, Space, theme } from 'antd'
import { barcodeBars, dotsPerMillimeter } from './label-barcode'
import { downloadMobileLabels, type MobileLabelHeaders } from './mobile-label-export'
import { downloadLabelPdf, isAppleMobile, openReservedLabelPdf, prepareIosLabelPdfs, registerNativeLabelPdf, reserveLabelPdfTab, type IosLabelPdf } from './ios-label-print'
import { IosLabelPdfActions, type LabelPdfOptions } from './ios-label-pdf-actions'
import { BluefyLink } from './bluefy-link'
import { bluetoothAvailable, connectDp26, disconnectDp26, prepareDp26, printDp26, useDp26Connection, useDp26Session } from './dp26-bluetooth'
import { labelLayout, type LabelFields } from './label-layout'
import printCss from './label-print.css?inline'
import { orderQr } from './label-qr'

export type { LabelFields } from './label-layout'
type PrintMethod = 'system' | 'bluetooth' | 'ios'
export function labelPrintAction(method: PrintMethod, { batch, reprint }: { batch?: boolean; reprint?: boolean } = {}) {
  if (method === 'ios') return '打开微打 PDF'
  return (method === 'bluetooth' ? '蓝牙' : '系统') + (reprint ? '补打' : batch ? '批量打印' : '打印')
}

type Paper = { width: number | null; height: number | null }
const defaultPaper = { width: 40, height: 30 }
const defaultDevicePaper = { width: 40, height: 40 }
const methodKey = 'muchen-label-print.method'
const paperKey = 'muchen-label-print.dp26.paper'
const paperRange = { width: { min: 30, max: 54 }, height: { min: 20, max: 100 } }
const devicePaperRange = { width: { min: 40, max: 54 }, height: { min: 40, max: 100 } }
export const maxCopies = 9

function validDimension(value: number | null, range: { min: number; max: number }) {
  return value !== null && Number.isFinite(value) && value >= range.min && value <= range.max
}

function validPaper(paper: Paper, range = paperRange): paper is { width: number; height: number } {
  return validDimension(paper.width, range.width) && validDimension(paper.height, range.height)
}

function savedPaper(key: string, range: typeof paperRange, fallback: Paper): Paper {
  try {
    const paper = JSON.parse(localStorage.getItem(key) ?? 'null')
    if (paper && validPaper(paper, range)) return paper
  } catch { /* Storage may be disabled in this browser. */ }
  return fallback
}

export function UnitLabel({ paper, code, model, part, grade, price, wholeDevice }: LabelFields & { paper: Paper }) {
  const { width, height } = validPaper(paper, wholeDevice ? devicePaperRange : paperRange) ? paper : wholeDevice ? defaultDevicePaper : defaultPaper
  const layout = labelLayout({ width, height }, { code, model, part, grade, price, wholeDevice })
  const barcode = layout.barcode
  const barcodeWidth = Math.round((barcode?.width ?? 0) * dotsPerMillimeter)
  const barcodeHeight = Math.round((barcode?.height ?? 0) * dotsPerMillimeter)
  const qr = layout.qr
  const matrix = qr && orderQr(qr.value)
  return <div className="label-preview" style={{ '--label-width': `${width}mm`, '--label-height': `${height}mm` } as CSSProperties}>
    {layout.rows.map(row => <div key={row.key} title={row.text}
      className={`label-text label-${row.key}${row.key === 'code' ? ' data-code' : ''}`}
      data-single-line={row.lines === 1 || undefined}
      style={{
        left: `${row.x}mm`, top: `${row.y}mm`, width: `${row.width}mm`, height: `${row.height}mm`,
        fontSize: `${row.size}mm`, lineHeight: `${row.height / row.lines}mm`, '--label-lines': row.lines,
      } as CSSProperties}>{row.text}</div>)}
    {barcode && <svg xmlns="http://www.w3.org/2000/svg" className="label-barcode" role="img" aria-label={`${wholeDevice ? "设备编号" : "物料码"} ${barcode.value} 条形码`}
      width={barcodeWidth} height={barcodeHeight} viewBox={`0 0 ${barcodeWidth} ${barcodeHeight}`}
      preserveAspectRatio="none" shapeRendering="crispEdges"
      style={{ left: `${barcode.x}mm`, top: `${barcode.y}mm`, width: `${barcode.width}mm`, height: `${barcode.height}mm` }}>
      <rect width={barcodeWidth} height={barcodeHeight} fill="#fff" />
      {barcodeBars(barcode.value, barcodeWidth, barcode.inkAnchor === undefined ? undefined : Math.round(barcode.inkAnchor * dotsPerMillimeter), barcode.format).map(bar =>
        <rect key={bar.x} x={bar.x} width={bar.width} height={barcodeHeight} fill="#000" />)}
    </svg>}
    {qr && matrix && <svg xmlns="http://www.w3.org/2000/svg" className="label-qr" role="img" aria-label={`来件号 ${qr.value} 二维码`}
      viewBox={`0 0 ${matrix.count} ${matrix.count}`} shapeRendering="crispEdges"
      style={{position:'absolute', left:`${qr.x}mm`, top:`${qr.y}mm`, width:`${qr.size}mm`, height:`${qr.size}mm`}}>
      <rect width={matrix.count} height={matrix.count} fill="#fff" />
      <path d={matrix.dark.map(({x,y})=>`M${x} ${y}h1v1h-1z`).join('')} fill="#000" />
    </svg>}
  </div>
}

export function FittedLabelPreview(props: LabelFields & { paper: Paper }) {
  const frame = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const viewport = frame.current
    const label = viewport?.firstElementChild
    if (!viewport || !label) return

    const fit = () => {
      const { width, height } = getComputedStyle(label)
      const scale = Math.min(viewport.clientWidth / parseFloat(width), viewport.clientHeight / parseFloat(height))
      if (scale > 0) viewport.style.setProperty('--preview-scale', String(scale))
    }

    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(viewport)
    observer.observe(label)
    return () => observer.disconnect()
  }, [])

  return <div className="label-preview-fit" ref={frame}><UnitLabel {...props} /></div>
}

function openLabelPrint(labels: LabelFields[], paper: { width: number; height: number }, copies: number) {
  const opened = window.open('', '_blank', 'popup,width=560,height=540')
  if (!opened) throw new Error('浏览器拦截了打印窗口，请允许弹出窗口后再试。')
  const preview = opened
  preview.opener = null
  const document = preview.document
  document.title = '德佟 DP26 · 标签打印'
  document.documentElement.lang = 'zh-CN'
  document.body.className = 'label-print-document'
  const style = document.createElement('style')
  style.textContent = `@page { size: ${paper.width}mm ${paper.height}mm; margin: 0; }\n${printCss}`
  document.head.append(style)
  const content = document.createElement('main')
  document.body.append(content)
  const root = createRoot(content)
  let disposed = false
  function close() {
    if (disposed) return
    disposed = true
    preview.removeEventListener('afterprint', close)
    preview.close()
    queueMicrotask(() => root.unmount())
  }
  try {
    flushSync(() => root.render(labels.flatMap(label => Array.from({ length: copies }, (_, index) =>
      <UnitLabel key={label.code + '-' + index} {...label} paper={paper} />))))
    preview.addEventListener('afterprint', close, { once: true })
    preview.print()
    return close
  } catch {
    close()
    throw new Error('无法打开系统打印，请检查浏览器打印设置后重试。')
  }
}

export function useLabelPrint(active = true, wholeDevice = false, nativePdfWorker?: string) {
  const { message } = App.useApp()
  const range = wholeDevice ? devicePaperRange : paperRange
  const sizeKey = wholeDevice ? paperKey + '-whole-device' : paperKey
  const [paper, setPaper] = useState(() => savedPaper(sizeKey, range, wholeDevice ? defaultDevicePaper : defaultPaper))
  const [copies, changeCopies] = useState<number | null>(1)
  const bluetooth = useDp26Connection()
  const canUseBluetooth = bluetoothAvailable()
  const appleMobile = isAppleMobile()
  const [method, setMethod] = useState<PrintMethod>(() => {
    try {
      const saved = localStorage.getItem(methodKey)
      if (saved === 'system' || (saved === 'ios' && appleMobile) || (saved === 'bluetooth' && canUseBluetooth)) return saved
    } catch { /* Use the browser's default when storage is unavailable. */ }
    return canUseBluetooth ? 'bluetooth' : appleMobile ? 'ios' : 'system'
  })
  const [pdfOptions, setPdfOptions] = useState<LabelPdfOptions>()
  const pdfRegistration = useRef<Promise<ServiceWorkerRegistration | undefined>>(null)
  useEffect(() => {
    pdfRegistration.current = active && method === 'ios' && nativePdfWorker ? registerNativeLabelPdf(nativePdfWorker) : null
  }, [active,method,nativePdfWorker])
  function changeMethod(value: PrintMethod) {
    setMethod(value)
    setPdfOptions(undefined)
    try { localStorage.setItem(methodKey,value) } catch { /* Keep the in-memory setting. */ }
  }
  useDp26Session(active && canUseBluetooth && method === 'bluetooth')
  const [printing, setPrinting] = useState(false)
  const activePrint = useRef(false)
  const [loadError, setLoadError] = useState(false)
  const closePreview = useRef<() => void>(null)
  const hasValidPaper = validPaper(paper, range)
  const bluetoothPaperFits = !bluetooth.device || paper.width === null || paper.width <= bluetooth.device.maxWidth
  const hasValidCopies = copies !== null && Number.isInteger(copies) && copies >= 1 && copies <= maxCopies
  function canPrint(labelCount: number) {
    if (!hasValidPaper || !hasValidCopies || labelCount < 1) return false
    if (method === 'ios') return appleMobile
    return method === 'system' || (!!bluetooth.device && !bluetooth.busy && bluetoothPaperFits)
  }
  useEffect(() => () => closePreview.current?.(), [])
  const loadBluetooth = useCallback(() => {
    setLoadError(false)
    void prepareDp26().catch(() => setLoadError(true))
  }, [])
  useEffect(() => {
    if (active && method === 'bluetooth' && !bluetooth.ready) loadBluetooth()
  }, [active, method, bluetooth.ready, loadBluetooth])

  function changePaper(next: Paper) {
    setPaper(next)
    if (validPaper(next, range)) {
      try { localStorage.setItem(sizeKey, JSON.stringify(next)) } catch { /* Keep the in-memory setting. */ }
    }
  }

  async function connect() {
    try { await connectDp26() }
    catch (error) { message.warning(error instanceof Error ? error.message : '无法连接 DP26。') }
  }

  async function disconnect() {
    try { await disconnectDp26() }
    catch (error) { message.error(error instanceof Error ? error.message : '无法断开蓝牙。') }
  }

  async function openPdfAgain(pdf: IosLabelPdf) {
    const tab = reserveLabelPdfTab()
    if (!tab) { message.warning('浏览器没有打开新标签页。请允许弹出窗口，或保存 PDF。'); return }
    try { await openReservedLabelPdf(tab, pdf.file, pdfRegistration.current ?? undefined, nativePdfWorker) }
    catch { tab.close(); message.warning('无法打开 PDF。请保存后从「文件」打开。') }
  }

  function savePdf(pdf: IosLabelPdf) {
    try { downloadLabelPdf(pdf.file) } catch { message.error('无法保存此 PDF，请重试。') }
  }

  async function open(labels: LabelFields[]): Promise<string[]> {
    if (!canPrint(labels.length) || copies === null || !validPaper(paper, range) || activePrint.current) return []
    // Keep this synchronous, before generating pages or awaiting local browser registration.
    const pdfTab = method === 'ios' ? reserveLabelPdfTab() : undefined
    activePrint.current = true
    setPrinting(true)
    try {
      if (method === 'ios') {
        const entries = labels.map(label => {
          const device = Boolean(label.wholeDevice)
          // Real scopes are separate. A mixed request keeps each kind's own saved paper.
          const fallback = device ? defaultDevicePaper : defaultPaper
          const itemRange = device ? devicePaperRange : paperRange
          if (device === wholeDevice) return { paper, label }
          const saved = savedPaper(device ? paperKey + '-whole-device' : paperKey, itemRange, fallback)
          return { paper: validPaper(saved, itemRange) ? saved : fallback, label }
        })
        setPdfOptions(undefined)
        const files = prepareIosLabelPdfs(entries, copies)
        if (!pdfTab) setPdfOptions({files,reason:'blocked'})
        else {
          let result: Awaited<ReturnType<typeof openReservedLabelPdf>>
          try { result = await openReservedLabelPdf(pdfTab, files[0].file, pdfRegistration.current ?? undefined, nativePdfWorker) }
          catch { pdfTab.close(); result = 'closed' }
          if (result === 'closed') setPdfOptions({files,reason:'blocked'})
          else if (result === 'blob') setPdfOptions({files,reason:'fallback'})
          else if (files.length > 1) setPdfOptions({files:files.slice(1),reason:'more'})
        }
        // Opening, sharing and saving PDFs are not printer receipts.
        return []
      }
      if (method === 'bluetooth') {
        const { accepted, error } = await printDp26(paper, labels, copies)
        if (error) message.warning(`蓝牙打印中断，已发送 ${accepted} 件。
${error}`)
        return labels.slice(0, accepted).map(label => label.code)
      }
      closePreview.current?.()
      closePreview.current = openLabelPrint(labels, paper, copies)
      return labels.map(label => label.code)
    } catch (error) {
      pdfTab?.close()
      if (!(error instanceof Error) || error.name !== 'AbortError') {
        message.error(error instanceof Error ? error.message : '无法打开标签打印。')
      }
      return []
    } finally {
      activePrint.current = false
      setPrinting(false)
    }
  }

  function exportForMobile(labels: LabelFields[], headers?: MobileLabelHeaders) {
    if (wholeDevice || activePrint.current || !labels.length || !hasValidCopies) return
    try {
      downloadMobileLabels(labels, headers)
    } catch {
      message.error('生成微打标签表失败，请重试。')
    }
  }

  return {
    paper, range, wholeDevice, changePaper, hasValidPaper, copies, changeCopies, hasValidCopies, canPrint, open, exportForMobile,
    method, changeMethod, printing, bluetooth, canUseBluetooth, bluetoothPaperFits, appleMobile,
    pdfOptions, closePdfOptions: () => setPdfOptions(undefined), openPdfAgain, savePdf,
    connect, disconnect, loadError, loadBluetooth,
  }
}

type LabelPrintPanelProps = {
  job: ReturnType<typeof useLabelPrint>
  labels: LabelFields[]
  disabled?: boolean
  exportDisabled?: boolean
  bluefyUrl?: string
  bluefyHint?: string
  mobileHeaders?: MobileLabelHeaders
  previewPrompt?: string
  previewLabel?: LabelFields
  previewRef?: Ref<HTMLElement>
  controlsOnly?: boolean
}

export function LabelPrintPanel({ job, labels, disabled, exportDisabled, bluefyUrl, bluefyHint, mobileHeaders, previewPrompt, previewLabel, previewRef, controlsOnly }: LabelPrintPanelProps) {
  const { token } = theme.useToken()
  const paperHintId = useId()
  const [previewCode, setPreviewCode] = useState('')
  const preview = previewLabel ?? labels.find(label => label.code === previewCode) ?? labels[0]
  const count = labels.length
  const locked = job.printing || disabled

  return <div className={controlsOnly ? "label-workbench label-workbench-settings" : "label-workbench"} style={{
    '--layout': token.colorBgLayout, '--line': token.colorBorderSecondary, '--ink': token.colorText,
    '--muted': token.colorTextSecondary, '--label-surface': token.colorBgContainer,
  } as CSSProperties}>
    {!controlsOnly && <section ref={previewRef} className="label-workbench-card label-workbench-preview">
      <div className="label-workbench-heading"><h3>标签预览</h3>
        {count > 0 && <span className="muted">{count} 件{job.hasValidCopies && job.copies !== null && ` · ${count * job.copies} 张`}</span>}
      </div>
      <div className="label-preview-stage">
        {preview ? <FittedLabelPreview {...preview} paper={job.paper} /> : <p className="muted">{previewPrompt ?? '勾选单件码后预览标签'}</p>}
      </div>
      {!previewLabel && count > 1 && <Select aria-label="选择预览标签" value={preview?.code} onChange={setPreviewCode}
        options={labels.map(label => ({ value: label.code, label: `${label.part} · ${label.code}` }))} />}
    </section>}
    <div className="label-workbench-controls">
      <section className="label-workbench-card">
        <h3>打印机连接</h3>
        <Radio.Group aria-label="打印方式" value={job.method} disabled={locked}
          onChange={event => job.changeMethod(event.target.value)} options={[
            ...(job.appleMobile ? [{ label: 'iOS 微打 PDF', value: 'ios' }] : []),
            ...(!job.appleMobile || job.canUseBluetooth
              ? [{ label: 'DP26 蓝牙', value: 'bluetooth', disabled: !job.canUseBluetooth }] : []),
            { label: '系统打印', value: 'system' },
          ]} />
        {!job.appleMobile && !job.canUseBluetooth && <p className="muted">当前页面无法使用网页蓝牙。请用电脑或安卓 Chrome 打开 localhost 或受信任的 HTTPS 地址，连接 DP26。</p>}
        {job.appleMobile && !job.canUseBluetooth && window.isSecureContext && <>
          <BluefyLink targetUrl={bluefyUrl} disabled={locked} />
          {bluefyHint && <p className="muted">{bluefyHint}</p>}
        </>}
        {job.method === 'ios' && <p className="label-device-status">
          打印或补打直接打开 PDF。在浏览器的 PDF 页面分享至微打，或保存后导入。
        </p>}
        {job.method === 'bluetooth' && <>
          <p className="label-device-status" role="status">{job.bluetooth.busy === 'connect' ? '正在连接 DP26…' : job.bluetooth.device
            ? `已连接 ${job.bluetooth.device.name} · 打印宽度 ${job.bluetooth.device.maxWidth} mm`
            : job.loadError ? '蓝牙模块加载失败。' : job.bluetooth.ready ? '点「连接 DP26」选择打印机。' : '正在加载蓝牙模块…'}</p>
          <Space wrap>
            {job.bluetooth.device ? <Button disabled={locked || !!job.bluetooth.busy}
              onClick={() => void job.disconnect()}>断开连接</Button>
              : <Button disabled={locked || !job.bluetooth.ready || !!job.bluetooth.busy}
                loading={job.bluetooth.busy === 'connect'} onClick={() => void job.connect()}>连接 DP26</Button>}
            {job.loadError && <Button disabled={locked} onClick={job.loadBluetooth}>重新加载</Button>}
          </Space>
        </>}
        {job.canUseBluetooth && job.method === 'system' && <p className="label-device-status">打印时在系统窗口选择已安装的 DP26 队列。</p>}
      </section>
      <section className="label-workbench-card">
        <h3>标签参数</h3>
        <div role="group" aria-label="标签尺寸与份数" className="label-paper-fields">
          {(['width', 'height'] as const).map(key => <label key={key}>
            <span>{key === 'width' ? '纸宽（mm）' : '纸高（mm）'}</span>
            <Input {...job.range[key]} type="number" step="any" inputMode="decimal"
              aria-invalid={!validDimension(job.paper[key], job.range[key])} aria-describedby={paperHintId}
              value={job.paper[key] ?? ''} disabled={locked} onChange={event =>
                job.changePaper({ ...job.paper, [key]: event.target.valueAsNumber || null })} />
          </label>)}
          <label><span>每件份数</span>
            <Input type="number" min={1} max={maxCopies} step={1} inputMode="numeric" value={job.copies ?? ''}
              aria-invalid={!job.hasValidCopies} aria-describedby={paperHintId} disabled={locked}
              onChange={event => job.changeCopies(Number.isNaN(event.target.valueAsNumber) ? null : event.target.valueAsNumber)} />
          </label>
        </div>
        <p id={paperHintId} className="muted">{!job.hasValidPaper ? (job.wholeDevice ? '整机标签纸至少为 40 × 40 mm；请输入 40–54 mm 的纸宽和 40–100 mm 的纸高。预览使用 40 × 40 mm。' : '请输入 30–54 mm 的纸宽和 20–100 mm 的纸高。')
          : !job.hasValidCopies ? `每件份数为 1–${maxCopies} 的整数。`
          : !job.bluetoothPaperFits && job.method === 'bluetooth' ? '纸宽超出当前 DP26 的打印宽度。'
          : job.method === 'ios' ? 'PDF 已含所选份数。请在微打中核对纸型，打印份数选 1 避免重复。'
          : job.method === 'bluetooth' ? '填写单张标签尺寸，纸型沿用打印机设置。'
          : '系统打印时选择匹配的纸型，缩放 100%，关闭页眉页脚。'}</p>
        {job.wholeDevice
          ? <p className="muted">整机标签可用系统打印或 DP26 蓝牙，也可打开 PDF 后从浏览器分享至微打，再在微打首页点「打印 PDF」并选择该文件。微打 Excel 无法保留完整字段。</p>
          : <Button disabled={locked || exportDisabled || !labels.length || !job.hasValidCopies}
              onClick={() => job.exportForMobile(labels, mobileHeaders)}>导出微打 Excel</Button>}
      </section>
    </div>
    {!controlsOnly && <IosLabelPdfActions options={job.pdfOptions} onOpen={job.openPdfAgain} onSave={job.savePdf} onClose={job.closePdfOptions} />}
  </div>
}

type LabelPrintRow = {
  id: string
  code: string
  name: string
  photo?: ReactNode
  status?: ReactNode
  disabled?: boolean
}

export function BatchLabelPrintDrawer({
  open, onClose, afterClose, title, rows, checkedIds, onSelectionChange, onPrint, reprint,
  batch = true, selectionLocked, rangeControls, rangeHint, ...panel
}: LabelPrintPanelProps & {
  open: boolean
  onClose: () => void
  afterClose: () => void
  title: string
  rows: LabelPrintRow[]
  checkedIds: string[]
  onSelectionChange: (ids: string[]) => void
  onPrint: () => void
  reprint?: boolean
  batch?: boolean
  selectionLocked?: boolean
  rangeControls?: ReactNode
  rangeHint?: string
}) {
  const headingId = useId()
  const { token } = theme.useToken()
  const { job, labels, disabled, exportDisabled } = panel
  const working = job.printing || disabled
  const selected = new Set(checkedIds)
  const selectable = rows.filter(row => !row.disabled)
  const count = selectable.filter(row => selected.has(row.id)).length
  const printAction = labelPrintAction(job.method, { batch, reprint })
  return <Drawer rootClassName="batch-label-drawer" size="min(720px, 100vw)" title={title}
    open={open} closable={!working} keyboard={!working} onClose={() => { if (!working) onClose() }}
    afterOpenChange={visible => { if (!visible) afterClose() }}
    style={{ '--batch-border': token.colorBorderSecondary, '--batch-muted': token.colorTextSecondary } as CSSProperties}
    footer={<div className="batch-label-footer">
      <span>已选 {count} 件</span>
      <Button disabled={working} onClick={onClose}>取消</Button>
      <Button type="primary" loading={working} aria-label={printAction}
        disabled={working || !count || exportDisabled || !job.canPrint(labels.length)} onClick={onPrint}>
        {printAction}
      </Button>
    </div>}>
    <LabelPrintPanel {...panel} />
    <section className="batch-label-range" role="group" aria-labelledby={headingId}>
      <div className="batch-label-range-heading">
        <h3 id={headingId}>打印范围</h3>
        <span>共 {rows.length} 件</span>
      </div>
      {rangeControls}
      {rangeHint && <p>{rangeHint}</p>}
      <Checkbox disabled={working || selectionLocked || !selectable.length}
        checked={selectable.length > 0 && count === selectable.length} indeterminate={count > 0 && count < selectable.length}
        onChange={event => onSelectionChange(event.target.checked ? selectable.map(row => row.id) : [])}>
        全选 · 已选 {count} 件
      </Checkbox>
      <ul className="batch-label-rows" role="list">
        {rows.map(row => <li key={row.id} className="batch-label-row">
          <Checkbox aria-label={`选择 ${row.name} ${row.code}`.trim()} disabled={working || selectionLocked || row.disabled}
            checked={!row.disabled && selected.has(row.id)}
            onChange={event => onSelectionChange(event.target.checked ? [...checkedIds, row.id] : checkedIds.filter(id => id !== row.id))} />
          {row.photo}
          <div className="batch-label-row-text"><strong>{row.name}</strong><code>{row.code || '未生成物料码'}</code></div>
          {row.status}
        </li>)}
      </ul>
    </section>
  </Drawer>
}
