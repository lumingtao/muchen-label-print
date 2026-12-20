import JsBarcode from 'jsbarcode'

// The DP26 prints at 203 dpi, approximately eight dots per millimetre.
export const dotsPerMillimeter = 8

export function barcodeBars(code: string, width: number, inkAnchorDots?: number) {
  const barcode: { encodings: { data: string }[] } = { encodings: [] }
  JsBarcode(barcode, code, { format: 'CODE128' })
  const modules = barcode.encodings[0].data
  const quietModules = 10
  // Keep each module at a whole number of printer dots, including on narrow stock.
  const moduleWidth = Math.floor(width / (modules.length + 2 * quietModules))
  if (moduleWidth < 1) throw new Error('条形码放不下，请增大标签纸宽。')
  const extra = width - modules.length * moduleWidth
  const quiet = quietModules * moduleWidth
  const start = inkAnchorDots == null ? Math.floor(extra / 2) : Math.min(extra - quiet, Math.max(quiet, inkAnchorDots))
  return Array.from(modules.matchAll(/1+/g), ({ 0: bar, index }) =>
    ({ x: start + index * moduleWidth, width: bar.length * moduleWidth }))
}

export function drawBarcodeBars(context: CanvasRenderingContext2D, code: string,
  x: number, y: number, width: number, height: number, inkAnchorDots?: number) {
  context.fillStyle = '#000'
  for (const bar of barcodeBars(code, width, inkAnchorDots)) context.fillRect(x + bar.x, y, bar.width, height)
}
