import { zlibSync } from 'fflate'

/**
 * Turn the existing print canvases into a PDF, one physical label per page.
 * Rasters are flattened on white and encoded losslessly (no JPEG or downsampling).
 */
export function encodeLabelPdf(
  paper: { width: number; height: number },
  pages: readonly HTMLCanvasElement[],
): Uint8Array<ArrayBuffer> {
  const toPt = (value: number) => {
    if (!Number.isFinite(value) || value <= 0) throw new Error('请检查标签纸尺寸。')
    const pt = (value * (72 / 25.4)).toFixed(9).replace(/\.?0+$/, '')
    if (!Number.isFinite(Number(pt)) || Number(pt) <= 0) throw new Error('请检查标签纸尺寸。')
    return pt
  }
  const w = toPt(paper.width)
  const h = toPt(paper.height)
  if (!pages.length) throw new Error('请选择要导出的标签。')

  const encoder = new TextEncoder()
  const pieces: Uint8Array[] = []
  const offsets: number[] = [0]
  let length = 0
  const write = (piece: Uint8Array | string) => {
    const bytes = typeof piece === 'string' ? encoder.encode(piece) : piece
    pieces.push(bytes)
    length += bytes.byteLength
  }
  const begin = (id: number) => {
    offsets[id] = length
    write(id + ' 0 obj\n')
  }
  const end = () => write('\nendobj\n')
  write('%PDF-1.4\n')
  write(new Uint8Array([37, 226, 227, 207, 211, 10]))
  begin(1)
  write('<< /Type /Catalog /Pages 2 0 R >>')
  end()
  begin(2)
  write('<< /Type /Pages /Count ' + pages.length + ' /Kids [')
  for (let i = 0; i < pages.length; i++) write((3 + i * 2) + ' 0 R ')
  write('] >>')
  end()

  const images = new Map<HTMLCanvasElement, number>()
  function addImage(canvas: HTMLCanvasElement): number {
    const existing = images.get(canvas)
    if (existing !== undefined) return existing
    const image = 3 + pages.length * 2 + images.size
    const { width, height } = canvas
    const context = canvas.getContext('2d')
    if (!context || !width || !height) throw new Error('标签图像无法生成。')
    const rgba = context.getImageData(0, 0, width, height).data
    let gray = true
    for (let p = 0; p < rgba.length; p += 4) {
      if (rgba[p + 3] && (rgba[p] !== rgba[p + 1] || rgba[p] !== rgba[p + 2])) {
        gray = false
        break
      }
    }
    const channels = gray ? 1 : 3
    const pixels = new Uint8Array(width * height * channels)
    for (let p = 0, q = 0; p < rgba.length; p += 4) {
      const alpha = rgba[p + 3]
      for (let c = 0; c < channels; c++) {
        pixels[q++] = alpha === 255 ? rgba[p + c] : Math.round(255 - (255 - rgba[p + c]) * alpha / 255)
      }
    }
    const compressed = zlibSync(pixels)
    begin(image)
    write(`<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace ${gray ? '/DeviceGray' : '/DeviceRGB'} /BitsPerComponent 8 /Interpolate false /Filter /FlateDecode /Length ${compressed.byteLength} >>\nstream\n`)
    write(compressed)
    write('\nendstream')
    end()
    images.set(canvas, image)
    return image
  }

  for (let i = 0; i < pages.length; i++) {
    const page = 3 + i * 2, content = page + 1
    const image = addImage(pages[i])
    begin(page)
    write(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << /XObject << /Label ${image} 0 R >> >> /Contents ${content} 0 R >>`)
    end()
    begin(content)
    const commands = encoder.encode(`q\n${w} 0 0 ${h} 0 0 cm\n/Label Do\nQ\n`)
    write('<< /Length ' + commands.byteLength + ' >>\nstream\n')
    write(commands)
    write('endstream')
    end()
  }
  const xref = length
  if (xref > 9_999_999_999) throw new Error('标签文件过大，请分批导出。')
  write('xref\n0 ' + offsets.length + '\n0000000000 65535 f \n')
  for (const offset of offsets.slice(1)) write(String(offset).padStart(10, '0') + ' 00000 n \n')
  write('trailer\n<< /Size ' + offsets.length + ' /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n')

  const result = new Uint8Array(length)
  let position = 0
  for (const piece of pieces) {
    result.set(piece, position)
    position += piece.byteLength
  }
  return result
}
