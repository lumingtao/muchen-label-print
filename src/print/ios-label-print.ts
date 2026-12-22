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
  const date = new Date().toISOString().slice(0,19).replace(/[-:T]/g, '')
  const suffix = Array.from(crypto.getRandomValues(new Uint8Array(8)), byte => byte.toString(16).padStart(2,'0')).join('')
  return [...groups].map(([size, group], index) => {
    const pages = group.labels.flatMap(label => Array<HTMLCanvasElement>(copies).fill(renderLabelCanvas(group.paper, label)))
    const name = ['DP26', size + 'mm', date, suffix, String(index+1).padStart(2,'0')].join('-') + '.pdf'
    return { file: new File([encodeLabelPdf(group.paper, pages)], name, { type: 'application/pdf' }), paper: group.paper, pages: pages.length }
  })
}

export function canShareLabelPdf(file: File) {
  try {
    return window.isSecureContext && typeof navigator.share === 'function' && navigator.canShare?.({ files: [file] }) === true
  } catch { return false }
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
