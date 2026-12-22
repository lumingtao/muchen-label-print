import JsBarcode from 'jsbarcode'
import { code93, type DrawingContext } from '@bwip-js/generic'

// The DP26 prints at 203 dpi, approximately eight dots per millimetre.
export const dotsPerMillimeter = 8
export type BarcodeFormat = 'CODE128' | 'CODE93'
const quietModules = 10

function code128Modules(code: string) {
  const barcode: { encodings: { data: string }[] } = { encodings: [] }
  JsBarcode(barcode, code, { format: 'CODE128' })
  return barcode.encodings[0].data
}

function barcodeModules(code: string, format: BarcodeFormat): string {
  if (format === 'CODE128') return code128Modules(code)
  // The encoder supplies one vertical stroke per bar. Read its native one-dot
  // widths without rasterizing, resampling or applying any print scaling.
  const strokes: Array<{ x: number; width: number }> = []
  const drawing: DrawingContext<string> = {
    scale: () => [1, 1], init: () => {}, fill: () => {},
    line: (x, _y, _x1, _y1, width) => strokes.push({ x: x - Math.ceil(width / 2), width }),
    measure: () => ({ width: 0, ascent: 0, descent: 0 }),
    polygon: () => {}, hexagon: () => {}, ellipse: () => {}, text: () => {},
    end() {
      let modules = ''
      for (const {x, width} of strokes) {
        modules += '0'.repeat(x - modules.length) + '1'.repeat(width)
      }
      return modules
    },
  }
  return code93({ bcid: 'code93', text: code, includecheck: true, scale: 1 }, drawing)
}

export function deviceBarcodeFormat(code: string, width: number): BarcodeFormat | undefined {
  if (!/^[ -~]+$/.test(code) || code.length > 80) return
  // Keep legacy Code 128 wherever two complete printer dots fit, especially IMEI.
  // Code 93 preserves the same identifier and fits mixed 10-character serials.
  try {
    if (2 * (code128Modules(code).length + 2 * quietModules) <= width) return 'CODE128'
    if (/^[0-9A-Z .$/+%-]+$/.test(code) && 2 * (barcodeModules(code, 'CODE93').length + 2 * quietModules) <= width) return 'CODE93'
  } catch { /* Retain the printed identifier and order QR when no safe bar pattern exists. */ }
}

export function barcodeBars(code: string, width: number, inkAnchorDots?: number, format: BarcodeFormat = 'CODE128') {
  const modules = barcodeModules(code, format)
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
  x: number, y: number, width: number, height: number, inkAnchorDots?: number, format?: BarcodeFormat) {
  context.fillStyle = '#000'
  for (const bar of barcodeBars(code, width, inkAnchorDots, format)) context.fillRect(x + bar.x, y, bar.width, height)
}
