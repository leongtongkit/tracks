// Renders the sheet-scan test pages from their ABC sources:
//   node scripts/render-scan-fixture.mjs            (all pages in src/sheet/scan/fixtures)
//   node scripts/render-scan-fixture.mjs ode-to-joy (one page)
// Each <name>.abc is drawn with abcjs in headless Chromium and saved as a grayscale
// <name>.png (black on white, staff space about 20 px). ode-to-joy also gets
// ode-to-joy-photo.jpg (and the same pixels as ode-to-joy-photo.png for the node tests): slightly rotated, softly blurred, unevenly lit, JPEG quality 80.
import { chromium } from '@playwright/test'
import { readFileSync, writeFileSync, readdirSync } from 'node:fs'
import { deflateSync } from 'node:zlib'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const dir = join(root, 'src/sheet/scan/fixtures')
const abcjsSrc = readFileSync(join(root, 'node_modules/abcjs/dist/abcjs-basic-min.js'), 'utf8')
const only = process.argv[2]
const names = readdirSync(dir).filter(f => f.endsWith('.abc')).map(f => f.slice(0, -4)).filter(n => !only || n === only)

const SCALE = 2.6, PAGE_W = 2000, MARGIN = 100

const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
const crc = buf => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
function chunk(type, data) {
  const t = Buffer.from(type), len = Buffer.alloc(4), sum = Buffer.alloc(4)
  len.writeUInt32BE(data.length); sum.writeUInt32BE(crc(Buffer.concat([t, data])))
  return Buffer.concat([len, t, data, sum])
}
function grayPng(w, h, gray) {
  const raw = Buffer.alloc((w + 1) * h)
  for (let y = 0; y < h; y++) { raw[y * (w + 1)] = 0; Buffer.from(gray.buffer, gray.byteOffset + y * w, w).copy(raw, y * (w + 1) + 1) }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))])
}

// staff space: spacing of the five-line groups, found from the dark rows of the page
function staffSpace(w, h, g) {
  const dark = new Array(h).fill(0)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (g[y * w + x] < 128) dark[y]++
  const rows = []; for (let y = 0; y < h; y++) if (dark[y] > Math.max(...dark) * 0.6) rows.push(y)
  const lines = []; for (const y of rows) { if (lines.length && y - lines[lines.length - 1].end <= 1) lines[lines.length - 1].end = y; else lines.push({ start: y, end: y }) }
  const centres = lines.map(l => (l.start + l.end) / 2)
  const gaps = []; for (let i = 1; i < centres.length; i++) if (centres[i] - centres[i - 1] < 40) gaps.push(centres[i] - centres[i - 1])
  return { space: gaps.reduce((a, b) => a + b, 0) / gaps.length, lines: centres.length }
}

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: PAGE_W, height: 1200 } })
await page.setContent('<html><body style="margin:0;background:#fff"><div id="out" style="background:#fff"></div></body></html>')
await page.addScriptTag({ content: abcjsSrc })

for (const name of names) {
  const abc = readFileSync(join(dir, name + '.abc'), 'utf8')
  const lines = await page.evaluate(({ abc, SCALE, PAGE_W, MARGIN }) => {
    const out = document.getElementById('out'); out.innerHTML = ''
    const staffwidth = PAGE_W - 2 * MARGIN
    // eslint-disable-next-line no-undef
    const [tune] = ABCJS.renderAbc('out', abc, { staffwidth, scale: SCALE, paddingleft: MARGIN / SCALE, paddingright: MARGIN / SCALE, paddingtop: 60 / SCALE, paddingbottom: 60 / SCALE, staffsep: 70, add_classes: true })
    document.querySelectorAll('svg').forEach(s => { s.style.background = '#fff' })
    return tune.lines.length
  }, { abc, SCALE, PAGE_W, MARGIN })
  const box = await page.locator('#out svg').boundingBox()
  const h = Math.ceil(box.height)
  await page.setViewportSize({ width: PAGE_W, height: h })
  const shot = await page.screenshot({ clip: { x: 0, y: 0, width: PAGE_W, height: h } })
  const gray = await page.evaluate(async b64 => {
    const img = new Image(); img.src = 'data:image/png;base64,' + b64; await img.decode()
    const c = document.createElement('canvas'); c.width = img.width; c.height = img.height
    const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(img, 0, 0)
    const d = x.getImageData(0, 0, c.width, c.height).data, g = new Array(c.width * c.height)
    for (let i = 0; i < g.length; i++) g[i] = Math.round(0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2])
    return { w: c.width, h: c.height, g }
  }, shot.toString('base64'))
  let gw = gray.w, gh = gray.h
  { let last = 0; for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) if (gray.g[y * gw + x] < 200) { last = y; break }
    gh = Math.min(gh, last + 100); gray.g.length = gw * gh; gray.h = gh }
  const g = Uint8Array.from(gray.g)
  writeFileSync(join(dir, name + '.png'), grayPng(gray.w, gray.h, g))
  const m = staffSpace(gray.w, gray.h, g)
  console.log(`${name}.png ${gray.w}x${gray.h} systems=${lines} staff-lines-found=${m.lines} staff-space=${m.space.toFixed(1)}px`)

  if (name === 'ode-to-joy') {
    const jpg = await page.evaluate(async ({ b64, w, h }) => {
      const img = new Image(); img.src = 'data:image/png;base64,' + b64; await img.decode()
      const c = document.createElement('canvas'); c.width = w; c.height = h
      const x = c.getContext('2d')
      x.fillStyle = '#fff'; x.fillRect(0, 0, w, h)
      x.filter = 'blur(0.8px)'
      x.translate(w / 2, h / 2); x.rotate(1 * Math.PI / 180); x.translate(-w / 2, -h / 2)
      x.drawImage(img, 0, 0)
      x.setTransform(1, 0, 0, 1, 0, 0); x.filter = 'none'
      // uneven light: white at the top left fading to light grey at the bottom right
      x.globalCompositeOperation = 'multiply'
      const grad = x.createLinearGradient(0, 0, w, h)
      grad.addColorStop(0, '#ffffff'); grad.addColorStop(1, '#c4c4c4')
      x.fillStyle = grad; x.fillRect(0, 0, w, h)
      return c.toDataURL('image/jpeg', 0.8).split(',')[1]
    }, { b64: shot.toString('base64'), w: gray.w, h: gray.h })
    writeFileSync(join(dir, 'ode-to-joy-photo.jpg'), Buffer.from(jpg, 'base64'))
    // the same photo decoded back to pixels, as a lossless PNG for the node tests (no JPEG decoder there)
    const dec = await page.evaluate(async b64 => {
      const img = new Image(); img.src = 'data:image/jpeg;base64,' + b64; await img.decode()
      const c = document.createElement('canvas'); c.width = img.width; c.height = img.height
      const x = c.getContext('2d'); x.drawImage(img, 0, 0)
      const d = x.getImageData(0, 0, c.width, c.height).data, g = new Array(c.width * c.height)
      for (let i = 0; i < g.length; i++) g[i] = Math.round(0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2])
      return g
    }, jpg)
    writeFileSync(join(dir, 'ode-to-joy-photo.png'), grayPng(gray.w, gray.h, Uint8Array.from(dec)))
    console.log(`ode-to-joy-photo.jpg ${gray.w}x${gray.h}`)
  }
}
await browser.close()
