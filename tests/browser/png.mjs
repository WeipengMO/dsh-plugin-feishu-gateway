/**
 * Minimal PNG statistics for screenshot assertions (no image dependency).
 *
 * The acceptance machine cannot install `pngjs`/`sharp`, but a regression
 * baseline still needs to prove a screenshot is not blank and that a dark
 * theme really rendered dark. Only the 8-bit RGB/RGBA, non-interlaced output
 * of Chrome's Page.captureScreenshot is supported.
 */
import { inflateSync } from 'node:zlib'

function paeth(a, b, c) {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  if (pa <= pb && pa <= pc) return a
  return pb <= pc ? b : c
}

export function decodePng(buffer) {
  if (buffer.readUInt32BE(0) !== 0x89504e47) throw new Error('not a PNG')
  let offset = 8
  let width = 0
  let height = 0
  let bitDepth = 0
  let colorType = 0
  let interlace = 0
  const idat = []
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset)
    const type = buffer.toString('ascii', offset + 4, offset + 8)
    const data = buffer.subarray(offset + 8, offset + 8 + length)
    if (type === 'IHDR') {
      width = data.readUInt32BE(0)
      height = data.readUInt32BE(4)
      bitDepth = data[8]
      colorType = data[9]
      interlace = data[12]
    } else if (type === 'IDAT') idat.push(data)
    else if (type === 'IEND') break
    offset += 12 + length
  }
  if (bitDepth !== 8 || interlace !== 0 || (colorType !== 2 && colorType !== 6)) {
    throw new Error(`unsupported PNG: depth=${bitDepth} color=${colorType} interlace=${interlace}`)
  }
  const channels = colorType === 6 ? 4 : 3
  const stride = width * channels
  const raw = inflateSync(Buffer.concat(idat))
  const out = Buffer.alloc(height * stride)
  let prev = Buffer.alloc(stride)
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)]
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1))
    const row = Buffer.alloc(stride)
    for (let x = 0; x < stride; x += 1) {
      const a = x >= channels ? row[x - channels] : 0
      const b = prev[x]
      const c = x >= channels ? prev[x - channels] : 0
      let value = line[x]
      if (filter === 1) value += a
      else if (filter === 2) value += b
      else if (filter === 3) value += Math.floor((a + b) / 2)
      else if (filter === 4) value += paeth(a, b, c)
      row[x] = value & 0xff
    }
    row.copy(out, y * stride)
    prev = row
  }
  return { width, height, channels, data: out }
}

/** Aggregate statistics used by the visual baseline assertions. */
export function imageStats(buffer) {
  const { width, height, channels, data } = decodePng(buffer)
  let sum = 0
  let min = 255
  let max = 0
  const colors = new Set()
  let samples = 0
  for (let y = 0; y < height; y += 2) {
    for (let x = 0; x < width; x += 2) {
      const i = (y * width + x) * channels
      const r = data[i]
      const g = data[i + 1]
      const b = data[i + 2]
      const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b
      sum += luma
      if (luma < min) min = luma
      if (luma > max) max = luma
      colors.add((r >> 3) << 10 | (g >> 3) << 5 | (b >> 3))
      samples += 1
    }
  }
  return {
    width, height,
    meanLuma: sum / samples,
    minLuma: min,
    maxLuma: max,
    distinctColors: colors.size,
  }
}
