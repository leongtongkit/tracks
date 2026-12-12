// Test helper: an 8-bit PNG as 8-bit grayscale (Pillow's convert("L") weights), with node:zlib only.
import { inflateSync } from 'node:zlib'
import { readFileSync } from 'node:fs'

export function readPngGray(path: string): { gray: Uint8Array; width: number; height: number } {
  const b = readFileSync(path)
  let p = 8, width = 0, height = 0, type = 0, depth = 0
  const idat: Buffer[] = []
  let plte: Buffer | null = null
  while (p < b.length) {
    const len = b.readUInt32BE(p), name = b.toString('latin1', p + 4, p + 8), data = b.subarray(p + 8, p + 8 + len)
    if (name === 'IHDR') { width = data.readUInt32BE(0); height = data.readUInt32BE(4); depth = data[8]; type = data[9]; if (data[12]) throw new Error('interlaced PNG') }
    else if (name === 'PLTE') plte = data
    else if (name === 'IDAT') idat.push(data)
    p += 12 + len
  }
  if (depth !== 8) throw new Error('only 8-bit PNG')
  const ch = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type as 0 | 2 | 3 | 4 | 6]
  const raw = inflateSync(Buffer.concat(idat)), stride = width * ch
  const px = new Uint8Array(stride * height)
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)], o = y * (stride + 1) + 1, q = y * stride
    for (let x = 0; x < stride; x++) {
      const a = x >= ch ? px[q + x - ch] : 0, up = y ? px[q - stride + x] : 0, c = x >= ch && y ? px[q - stride + x - ch] : 0
      let v = raw[o + x]
      if (f === 1) v += a; else if (f === 2) v += up; else if (f === 3) v += (a + up) >> 1
      else if (f === 4) { const pa = Math.abs(up - c), pb = Math.abs(a - c), pc = Math.abs(a + up - 2 * c); v += pa <= pb && pa <= pc ? a : pb <= pc ? up : c }
      px[q + x] = v & 255
    }
  }
  const gray = new Uint8Array(width * height)
  for (let i = 0; i < gray.length; i++) {
    let r: number, g: number, bl: number
    if (type === 0 || type === 4) r = g = bl = px[i * ch]
    else if (type === 3) { const k = px[i] * 3; r = plte![k]; g = plte![k + 1]; bl = plte![k + 2] }
    else { r = px[i * ch]; g = px[i * ch + 1]; bl = px[i * ch + 2] }
    gray[i] = (r * 19595 + g * 38470 + bl * 7471 + 0x8000) >> 16
  }
  return { gray, width, height }
}
