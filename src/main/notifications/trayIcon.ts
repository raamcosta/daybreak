/**
 * Draws the menu bar icon: a half sun on the horizon with three rays.
 * Returns a BGRA bitmap for nativeImage.createFromBitmap. Only alpha matters,
 * because macOS colours template images itself.
 */
export function drawTrayIcon(size: number): Buffer {
  const buffer = Buffer.alloc(size * size * 4)
  const unit = size / 16
  const cx = size / 2
  const horizon = 11 * unit
  const radius = 4.5 * unit
  const stroke = 1.2 * unit

  const rays: Array<[number, number]> = [
    [0, -1],
    [-Math.SQRT1_2, -Math.SQRT1_2],
    [Math.SQRT1_2, -Math.SQRT1_2]
  ]

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = x + 0.5 - cx
      const dy = y + 0.5 - horizon

      const sun = dy <= 0 && Math.hypot(dx, dy) <= radius
      const line = Math.abs(dy - stroke) <= stroke / 2 && Math.abs(dx) <= 7 * unit
      const ray = rays.some(([rx, ry]) => {
        const along = dx * rx + dy * ry
        const across = Math.abs(dx * ry - dy * rx)
        return along >= radius + 1.2 * unit && along <= radius + 3 * unit && across <= stroke / 2
      })

      if (sun || line || ray) buffer.writeUInt32LE(0xff000000, (y * size + x) * 4)
    }
  }
  return buffer
}
