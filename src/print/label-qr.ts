import qrcode from 'qrcode-generator'

export function orderQr(value: string) {
  const qr = qrcode(0, 'M')
  qr.addData(value, 'Alphanumeric')
  qr.make()
  const count = qr.getModuleCount()
  const margin = 4
  const dark: { x: number; y: number }[] = []
  for (let y = 0; y < count; y++) {
    for (let x = 0; x < count; x++) {
      if (qr.isDark(y, x)) dark.push({ x: x + margin, y: y + margin })
    }
  }
  return { count: count + margin * 2, dark }
}

export function drawOrderQr(context: CanvasRenderingContext2D, value: string,
  x: number, y: number, size: number) {
  const qr = orderQr(value)
  const unit = Math.floor(size / qr.count)
  if (unit < 1) throw new Error('来件号二维码放不下，请增大标签纸。')
  const inset = Math.floor((size - qr.count * unit) / 2)
  context.fillStyle = '#fff'
  context.fillRect(x, y, size, size)
  context.fillStyle = '#000'
  for (const cell of qr.dark) context.fillRect(x + inset + cell.x * unit, y + inset + cell.y * unit, unit, unit)
}
