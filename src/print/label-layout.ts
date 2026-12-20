import { barcodeBars, dotsPerMillimeter } from './label-barcode'

export type LabelFields = { code: string; model: string; part: string; grade: string; price: string; wholeDevice?: { conditionMark?: string | null; imei?: string | null; serial?: string | null; idLocked?: boolean | null } }
export type LabelSize = { width: number; height: number }

export function labelLayout({ width, height }: LabelSize, label: LabelFields) {
  if (label.wholeDevice) {
    if (width < 40 || height < 30) throw new Error('整机标签纸至少为 40 × 30 mm。')
    const x = Math.max(1.5, (width - 46) / 2)
    const content = width - 2 * x
    const row = (key: string, text: string, y: number, height: number, size: number, lines = 1) =>
      ({ key, text, x, y, width: content, height, size, lines })
    const { conditionMark, imei, serial, idLocked } = label.wholeDevice
    const validImei = typeof imei === 'string' && /^\d{15}$/.test(imei)
    const recordedSerial = typeof serial === 'string' && serial.trim()
    const identifier = validImei ? 'IMEI ' + imei : recordedSerial ? '序列号 ' + recordedSerial : 'IMEI 未登记'
    const identifierSize = !validImei && recordedSerial ? Math.min(2.35, content / (3.5 + recordedSerial.length * .65)) : 2.35
    const barcodeDots = Math.round(content * dotsPerMillimeter)
    const firstInk = barcodeBars(label.code, barcodeDots)[0].x
    const inkInset = firstInk * content / barcodeDots
    const codeRow = row('code', label.code, 26.1, 3.15, Math.min(2.6, (content - inkInset) / (label.code.length * .57)))
    return {
      rows: [
        row('part', conditionMark?.trim() || '成色未登记', .7, 2.8, 2.45),
        row('model', label.model, 3.7, 6, 2.5, 2),
        ...(label.grade ? [row('grade', label.grade, 9.85, 2.6, 2.2)] : []),
        row('imei', identifier, 12.6, 2.75, identifierSize),
        row('id-lock', idLocked === true ? 'ID锁开启' : idLocked === false ? 'ID锁关闭' : 'ID锁未登记', 15.5, 2.75, 2.4),
        { ...codeRow, x: x + inkInset, width: content - inkInset },
      ],
      barcode: { x, y: 18.65, width: content, height: 7.1 },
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
    barcode: { x: sideMargin, y: barcodeY, width: fullWidth, height: barcodeHeight },
  }
}
