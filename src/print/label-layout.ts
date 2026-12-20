import { barcodeBars, dotsPerMillimeter } from './label-barcode'

export type LabelFields = { code: string; model: string; part: string; grade: string; price: string; wholeDevice?: { capacity?: string | null; color?: string | null; conditionMark?: string | null; imei?: string | null; serial?: string | null; idLocked?: boolean | null } }
export type LabelSize = { width: number; height: number }
type LabelRow = { key: string; text: string; x: number; y: number; width: number; height: number; size: number; lines: number }
type LabelLayout = {
  rows: LabelRow[]
  barcode?: { value: string; x: number; y: number; width: number; height: number; inkAnchor?: number }
  qr?: { value: string; x: number; y: number; size: number }
}

export function labelLayout({ width, height }: LabelSize, label: LabelFields): LabelLayout {
  if (label.wholeDevice) {
    if (width < 40 || height < 40) throw new Error('整机标签纸至少为 40 × 40 mm。')
    // Lay out the square sticker from the physical sample. Large text is aligned
    // to one left edge; the QR's white quiet zone never crosses the details.
    const shift = (width - 40) / 2
    const top = (height - 40) / 2
    const x = shift + 4.9
    const content = 32.6
    const qrSize = 21.75
    const qrX = shift + 18
    const valueWidth = qrX - x - .25
    const row = (key: string, text: string, y: number, rowHeight: number, size: number, lines = 1, rowWidth = content) =>
      ({ key, text, x, y: top + y, width: rowWidth, height: rowHeight, size, lines })
    const { capacity, color, conditionMark, imei, serial, idLocked } = label.wholeDevice
    const validImei = typeof imei === 'string' && /^\d{15}$/.test(imei)
    const identifier = validImei ? imei : serial?.trim()
    const barcode = identifier ? { value: identifier, x: shift + .5, y: top + 9.45, width: 39, height: 5.25, inkAnchor: 4.4 } : undefined
    const canEncode = barcode && (() => {
      try { return /^[\x20-\x7e]+$/.test(barcode.value) && barcodeBars(barcode.value, Math.round(barcode.width * dotsPerMillimeter)).length > 0 }
      catch { return false }
    })()
    const fit = (text: string, maxWidth: number, cap: number) => {
      const units = Array.from(text).reduce((sum,ch)=>sum + (/^[ -~]$/.test(ch) ? .58 : 1),0)
      return Math.min(cap, maxWidth / Math.max(1,units))
    }
    const detail = (key:string,value:string,y:number) => row(key,value,y,4.8,fit(value,valueWidth,3.55),1,valueWidth)
    return {
      rows: [
        row('model', label.model, 4.05, 5.15, fit(label.model,content,3.9)),
        ...(canEncode && identifier ? [row('imei', identifier, 14.8, 4.5, fit(identifier,content,3.65))] : [
          row('imei', identifier || '串号／序列号未登记', 9.45, 5.3, identifier ? fit(identifier,content,3.55) : 2.75),
          row('barcode-note', identifier ? '设备编号无法生成条形码' : '未生成条形码', 15.0, 3.7, 2.1),
        ]),
        detail('capacity',capacity?.trim() || '容量未登记',19.3),
        detail('color',color?.trim() || '颜色未登记',23.85),
        detail('grade',conditionMark?.trim() || '成色未登记',28.65),
        detail('id-lock',idLocked === true ? 'ID:开启' : idLocked === false ? 'ID:关闭' : 'ID:未登记',33.45),
      ],
      barcode: canEncode ? barcode : undefined,
      qr: { value: label.code, x: qrX, y: top + 18, size: qrSize },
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
