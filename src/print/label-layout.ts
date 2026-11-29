export type LabelFields = { code: string; model: string; part: string; grade: string; price: string }
export type LabelSize = { width: number; height: number }

export function labelLayout({ width, height }: LabelSize, label: LabelFields) {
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
