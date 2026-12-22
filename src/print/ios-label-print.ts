import { dotsPerMillimeter as dots, drawBarcodeBars } from './label-barcode'
import { labelLayout, type LabelFields, type LabelSize } from './label-layout'
import { drawOrderQr } from './label-qr'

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

export function shareIosLabel(paper: LabelSize, label: LabelFields) {
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(paper.width * dots)
  canvas.height = Math.round(paper.height * dots)
  const context = canvas.getContext('2d')
  if (!context) throw new Error('无法生成标签图片。')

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

  // Keep the share call in the tap handler so Safari retains user activation.
  const png = atob(canvas.toDataURL('image/png').split(',')[1])
  const file = new File([Uint8Array.from(png, byte => byte.charCodeAt(0))],
    `DP26-${label.code}.png`, { type: 'image/png' })
  const data = { files: [file] }
  if (!navigator.canShare?.(data)) throw new Error(label.wholeDevice ? '请用 Safari 打开标签工作台后重试，或改用系统打印。' : '请用 Safari 打开标签工作台后重试，或导出微打 Excel。')
  return navigator.share(data)
}
