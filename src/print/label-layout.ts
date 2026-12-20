import { barcodeBars, dotsPerMillimeter } from './label-barcode'

export type LabelFields = { code: string; model: string; part: string; grade: string; price: string; wholeDevice?: { capacity?: string | null; color?: string | null; conditionMark?: string | null; imei?: string | null; serial?: string | null; idLocked?: boolean | null } }
export type LabelSize = { width: number; height: number }
type LabelRow = { key: string; text: string; x: number; y: number; width: number; height: number; size: number; lines: number }
type LabelLayout = {
  rows: LabelRow[]
  barcode?: { value: string; x: number; y: number; width: number; height: number }
  qr?: { value: string; x: number; y: number; size: number }
}

export function labelLayout({ width, height }: LabelSize, label: LabelFields): LabelLayout {
  if (label.wholeDevice) {
    if (width < 40 || height < 40) throw new Error('整机标签纸至少为 40 × 40 mm。')
    const x = Math.max(1.5, (width - 46) / 2)
    const content = width - 2 * x
    const qrSize = 17.5
    const qrX = x + content - qrSize
    const valueWidth = content - qrSize - 1
    const row = (key: string, text: string, y: number, height: number, size: number, lines = 1, rowWidth = content, left = x) =>
      ({ key, text, x: left, y, width: rowWidth, height, size, lines })
    const { capacity, color, conditionMark, imei, serial, idLocked } = label.wholeDevice
    const validImei = typeof imei === 'string' && /^\d{15}$/.test(imei)
    const identifier = validImei ? imei : serial?.trim()
    const barcode = identifier ? { value: identifier, x: Math.max(.5, x - 1), y: 8, width: content + 2, height: 8.25 } : undefined
    const canEncode = barcode && (() => {
      try { return /^[\x20-\x7e]+$/.test(barcode.value) && barcodeBars(barcode.value, Math.round(barcode.width * dotsPerMillimeter)).length > 0 }
      catch { return false }
    })()
    const identifierText = identifier ? (validImei ? 'IMEI ' : '序列号 ') + identifier : '串号／序列号未登记'
    const field = (name: string, value?: string | null) => name + '：' + (value?.trim() || '未登记')
    return {
      rows: [
        row('model', label.model, 1, 6.5, 2.85, 2),
        ...(canEncode ? [row('imei', identifierText, 16.75, 3, 2.4)] : [
          row('imei', identifierText, 8.8, 6.3, 2.2, 2),
          row('barcode-note', identifier ? '设备编号无法生成条形码' : '未生成条形码', 16.75, 3, 2.1),
        ]),
        row('capacity', field('容量', capacity), 21.35, 3.35, 2.1, 1, valueWidth),
        row('color', field('颜色', color), 25.55, 3.35, 2.1, 1, valueWidth),
        row('grade', field('成色', conditionMark), 29.75, 3.35, 2.1, 1, valueWidth),
        row('id-lock', field('ID锁', idLocked === true ? '开启' : idLocked === false ? '关闭' : null), 33.95, 3.35, 2.1, 1, valueWidth),
        row('code', label.code, 37.1, 2.25, 1.6, 1, qrSize, qrX),
      ],
      barcode: canEncode ? barcode : undefined,
      qr: { value: label.code, x: qrX, y: 19.6, size: qrSize },
    }
  }
  const compact = height < 28
  const edge = 0.65
  const sideMargin = Math.max(1.5, (width - 46) / 2)
  const fullWidth = width - 2 * sideMargin
  const partHeight = compact ? 4 : 5.2
  const modelTop = edge + partHeight + .25
  const modelLines = compact ? 1 : 2
  const modelHeight = (compact ? 3 : 3.55) * modelLines
  const detailsTop = modelTop + modelHeight + .25
  const detailsHeight = compact ? 3 : 3.6
  const codeHeight = compact ? 2.85 : 3.4
  const { grade, price } = label
  const gradeWidth = price ? fullWidth * .6 : fullWidth
  const priceOffset = grade ? gradeWidth + .5 : 0
  const barcodeY = detailsTop + (grade || price ? detailsHeight + .4 : .4)
  const barcodeHeight = Math.min(10, height - edge - codeHeight - .5 - barcodeY)
  const rows = [
    { key: 'part', text: label.part, x: sideMargin, y: edge, width: fullWidth, height: partHeight, size: compact ? 3.5 : 4.5, lines: 1 },
    { key: 'model', text: label.model, x: sideMargin, y: modelTop, width: fullWidth, height: modelHeight, size: compact ? 2.65 : 3.1, lines: modelLines },
    { key: 'code', text: label.code, x: sideMargin, y: barcodeY + barcodeHeight + .3, width: fullWidth,
      height: codeHeight, size: Math.min(compact ? 2.55 : 3, fullWidth / (label.code.length * .57)), lines: 1 },
    ...(grade ? [{ key: 'grade', text: grade, x: sideMargin, y: detailsTop, width: gradeWidth,
      height: detailsHeight, size: compact ? 2.15 : 2.6, lines: 1 }] : []),
    ...(price ? [{ key: 'price', text: price, x: sideMargin + priceOffset, y: detailsTop, width: fullWidth - priceOffset,
      height: detailsHeight, size: Math.min(compact ? 2.7 : 3.2, (fullWidth - priceOffset) / (price.length * .57)), lines: 1 }] : []),
  ]
  return {
    rows,
    barcode: { value: label.code, x: sideMargin, y: barcodeY, width: fullWidth, height: barcodeHeight },
  }
}
