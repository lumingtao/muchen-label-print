import { dotsPerMillimeter as dots, drawBarcodeBars } from './label-barcode'
import { labelLayout, type LabelFields, type LabelSize } from './label-layout'
import { drawOrderQr } from './label-qr'
import { encodeLabelPdf } from './label-pdf'

export function isAppleMobile() {
  return /iPhone|iPad|iPod/i.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
}

function drawText(context: CanvasRenderingContext2D, text: string, x: number, y: number,
  width: number, lineHeight: number, lineCount: number) {
  const characters = Array.from(text)
  for (let line = 0; line < lineCount && characters.length; line += 1) {
    let content = ''
    while (characters.length && context.measureText(content + characters[0]).width <= width) {
      content += characters.shift()
    }
    if (characters.length && line === lineCount - 1) {
      while (content && context.measureText(content + '…').width > width) content = Array.from(content).slice(0, -1).join('')
      content += '…'
    }
    context.fillText(content, x, y + lineHeight * (line + .5), width)
  }
}

function renderLabelCanvas(paper: LabelSize, label: LabelFields) {
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(paper.width * dots)
  canvas.height = Math.round(paper.height * dots)
  const context = canvas.getContext('2d')
  if (!context) throw new Error('无法生成标签 PDF。')

  const layout = labelLayout(paper, label)
  context.fillStyle = '#fff'
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.fillStyle = '#000'
  context.textBaseline = 'middle'
  for (const row of layout.rows) {
    context.font = `${row.size * dots}px Arial, "PingFang SC", sans-serif`
    drawText(context, row.text, row.x * dots, row.y * dots,
      row.width * dots, row.height * dots / row.lines, row.lines)
  }

  if (layout.barcode) {
    const {value, x, y, width, height, inkAnchor, format} = layout.barcode
    drawBarcodeBars(context, value, Math.round(x * dots), Math.round(y * dots), Math.round(width * dots), Math.round(height * dots), inkAnchor === undefined ? undefined : Math.round(inkAnchor * dots), format)
  }
  if (layout.qr) {
    const {value, x, y, size} = layout.qr
    drawOrderQr(context, value, Math.round(x * dots), Math.round(y * dots), Math.round(size * dots))
  }

  return canvas
}

export type IosLabelPdf = { file: File; paper: LabelSize; pages: number }
type PdfEntry = { paper: LabelSize; label: LabelFields }

// Filename counters never participate in the private PDF routing token.
// Only actual duplicate names in the same wall-clock second get a suffix.
let filenameSecond = -1
const filenameCounts = new Map<string, number>()
function shortPdfName(title: string, now: Date) {
  const second = Math.floor(now.getTime()/1000)
  if (second !== filenameSecond) { filenameSecond = second; filenameCounts.clear() }
  const two = (number: number) => String(number).padStart(2, '0')
  const date = two(now.getMonth()+1) + two(now.getDate()) + '-' +
    two(now.getHours()) + two(now.getMinutes()) + two(now.getSeconds())
  const base = title + '-' + date
  const count = (filenameCounts.get(base) ?? 0) + 1
  filenameCounts.set(base, count)
  return base + (count > 1 ? '-' + count : '') + '.pdf'
}

function pdfModelName(value: string) {
  const normalized = value.normalize('NFC')
  const model = /^iPhone(?=\s|\d)/i.test(normalized)
    ? normalized.replace(/^iPhone\s*/i, '').replace(/\s+/g, '')
    : normalized
  return Array.from(model.replace(/[^\p{L}\p{M}\p{N} ._-]/gu, '-')
    .replace(/\s+/g, ' ').replace(/^[ ._-]+|[ ._-]+$/g, '')).slice(0, 42).join('') || '标签'
}

/** Keep unlike paper sizes in separate PDFs; copies become real PDF pages. */
export function prepareIosLabelPdfs(entries: readonly PdfEntry[], copies: number): IosLabelPdf[] {
  if (!Number.isSafeInteger(copies) || copies < 1 || copies > 9) throw new Error('请检查每件份数。')
  const groups = new Map<string, { paper: LabelSize; labels: LabelFields[] }>()
  for (const { paper, label } of entries) {
    const key = paper.width + 'x' + paper.height
    const group = groups.get(key)
    if (group) group.labels.push(label)
    else groups.set(key, { paper, labels: [label] })
  }
  const now = new Date()
  return [...groups.values()].map(group => {
    const pages = group.labels.flatMap(label => Array<HTMLCanvasElement>(copies).fill(renderLabelCanvas(group.paper, label)))
    const models = [...new Set(group.labels.map(label => label.model.trim()).filter(Boolean))]
    const model = pdfModelName(models[0] ?? '标签')
    const title = model + (models.length > 1 ? '等' + models.length + '款' : '')
    const name = shortPdfName(title, now)
    return { file: new File([encodeLabelPdf(group.paper, pages)], name, { type: 'application/pdf' }), paper: group.paper, pages: pages.length }
  })
}

export function downloadLabelPdf(file: File) {
  const url = URL.createObjectURL(file)
  const link = document.createElement('a')
  link.href = url
  link.download = file.name
  document.body.append(link)
  try { link.click() }
  finally {
    link.remove()
    // Keep the file available until the browser's download has read the URL.
    window.setTimeout(() => URL.revokeObjectURL(url), 30000)
  }
}

function randomHex(bytes: number) {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), byte => byte.toString(16).padStart(2,'0')).join('')
}

/** Reserve synchronously, while the print click still has native user activation. */
export function reserveLabelPdfTab() {
  try {
    const tab = window.open('about:blank', '_blank')
    if (!tab) return
    tab.opener = null
    return tab
  } catch { return }
}

export async function registerNativeLabelPdf(workerUrl: string): Promise<ServiceWorkerRegistration | undefined> {
  if (!window.isSecureContext || !navigator.serviceWorker) return
  try {
    const url = new URL(workerUrl)
    const scope = new URL('.', url)
    const workbench = new URL('../', scope)
    if (url.origin !== location.origin || !scope.pathname.endsWith('/assets/') ||
      ![workbench.pathname, workbench.pathname + 'index.html'].includes(location.pathname)) return
    // Do not replace an unrelated SW if this business app's assets scope is already taken.
    const existing = await navigator.serviceWorker.getRegistration(scope.href)
    const scripts = [existing?.active, existing?.installing, existing?.waiting].filter(worker => !!worker)
    if (existing && existing.scope === scope.href && scripts.some(worker =>
      !/^label-pdf-native-worker(?:-[\w-]+)?\.js$/.test(new URL(worker.scriptURL).pathname.split('/').pop() ?? ''))) return
    return await navigator.serviceWorker.register(url.href, { scope:scope.href, updateViaCache:'none' })
  } catch { return }
}

async function activeWorker(registration: ServiceWorkerRegistration | undefined, workerUrl: string | undefined, deadline: number) {
  // A browser may still be installing the first time the user taps print.
  while (registration && Date.now() < deadline) {
    const active = registration.active
    if (active?.state === 'activated' && active.scriptURL === workerUrl) return active
    await new Promise<void>(resolve => window.setTimeout(resolve, 35))
  }
}

async function nativeLabelPdfUrl(file: File, registration: Promise<ServiceWorkerRegistration | undefined> | undefined,
  workerUrl: string | undefined) {
  if (!registration || !workerUrl) return
  const budget = 1600
  const deadline = Date.now() + budget
  try {
    let timer = 0
    const ready = await Promise.race([registration, new Promise<undefined>(resolve => {
      timer = window.setTimeout(resolve, budget)
    })]).finally(() => window.clearTimeout(timer))
    const worker = await activeWorker(ready, workerUrl, deadline)
    if (!worker || !ready) return
    const id = randomHex(16)
    const channel = new MessageChannel()
    const ok = await new Promise<boolean>(resolve => {
      const timeout = window.setTimeout(() => resolve(false), Math.max(50, deadline - Date.now()))
      channel.port1.onmessage = event => { window.clearTimeout(timeout); resolve(event.data?.ok === true) }
      try { worker.postMessage({ type:'muchen:native-label-pdf', id, file }, [channel.port2]) }
      catch { window.clearTimeout(timeout); resolve(false) }
    }).finally(() => channel.port1.close())
    if (ok) return new URL('_local-label-pdf/' + id + '/' + encodeURIComponent(file.name), ready.scope).href
  } catch { /* A native Blob PDF is still available when a named document cannot be served locally. */ }
}

export async function openReservedLabelPdf(tab: Window, file: File,
  registration?: Promise<ServiceWorkerRegistration | undefined>, workerUrl?: string): Promise<'named' | 'blob' | 'closed'> {
  const nameUrl = await nativeLabelPdfUrl(file, registration, workerUrl)
  if (tab.closed) return 'closed'
  if (nameUrl) {
    tab.location.replace(nameUrl)
    return 'named'
  }
  const blob = URL.createObjectURL(file)
  try { tab.location.replace(blob) }
  catch (error) { URL.revokeObjectURL(blob); throw error }
  window.setTimeout(() => URL.revokeObjectURL(blob), 5 * 60 * 1000)
  return 'blob'
}
