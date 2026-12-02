import { readFileSync } from 'node:fs'
import type { Download, Page } from '@playwright/test'
import { expect, openStudio, test } from './fixtures'

// M4A and Opus come from the browser's own encoder (WebCodecs): each button shows only where this
// browser can encode it, the file packer loads only when one is pressed, and the file is as long as
// the WAV of the same song.

const encodes = (page: Page, codec: string, sampleRate: number): Promise<boolean> => page.evaluate(async ([codec, sampleRate]) => {
  if (typeof AudioEncoder === 'undefined') return false
  const res = await AudioEncoder.isConfigSupported({ codec, sampleRate, numberOfChannels: 2, bitrate: 160_000 }).catch(() => ({ supported: false }))
  return res.supported === true
}, [codec, sampleRate] as const)

/** The file's length in seconds, as this browser decodes it. */
const seconds = (page: Page, bytes: Buffer): Promise<number> => page.evaluate(async b64 => {
  const data = Uint8Array.from(atob(b64), c => c.charCodeAt(0)).buffer
  return (await new OfflineAudioContext(2, 1, 48000).decodeAudioData(data)).duration
}, bytes.toString('base64'))

const save = async (page: Page, control: string): Promise<{ name: string; bytes: Buffer }> => {
  const [download]: [Download, void] = await Promise.all([page.waitForEvent('download', { timeout: 180_000 }), page.locator(`[data-track="${control}"]`).click()])
  return { name: download.suggestedFilename(), bytes: readFileSync((await download.path())!) }
}

test('M4A and Opus export where this browser encodes them, as long as the WAV', async ({ page, context }) => {
  test.setTimeout(300_000)
  const packer: string[] = []
  context.on('request', r => { if (/compressed-export-[^/]*\.js/.test(r.url())) packer.push(r.url()) })
  await openStudio(page)
  const m4a = page.locator('[data-track="toolbar.export_m4a"]')
  const opus = page.locator('[data-track="toolbar.export_opus"]')
  const aac = await encodes(page, 'mp4a.40.2', 44100) // none on Linux
  expect(await encodes(page, 'opus', 48000)).toBe(true)
  await expect(opus).toBeVisible()
  await expect(opus).toHaveText('Opus')
  if (aac) await expect(m4a).toBeVisible()
  else await expect(m4a).toBeHidden()
  await page.waitForLoadState('networkidle')
  expect(packer, 'the file packer loads only when an export is pressed').toEqual([])

  const wav = await save(page, 'toolbar.export_wav')
  const wavSeconds = await seconds(page, wav.bytes)

  const ogg = await save(page, 'toolbar.export_opus')
  expect(ogg.name).toMatch(/\.opus$/)
  expect(ogg.bytes.subarray(0, 4).toString('latin1')).toBe('OggS')
  expect(ogg.bytes.subarray(0, 200).toString('latin1')).toContain('OpusHead')
  expect(ogg.bytes.length).toBeLessThan(wav.bytes.length / 4)
  expect(Math.abs((await seconds(page, ogg.bytes)) - wavSeconds)).toBeLessThanOrEqual(0.02) // one Opus frame
  expect(packer.length).toBe(1)
  await expect(opus).toHaveText('Opus')
  await expect(opus).toBeEnabled()

  if (aac) {
    const mp4 = await save(page, 'toolbar.export_m4a')
    expect(mp4.name).toMatch(/\.m4a$/)
    expect(mp4.bytes.subarray(4, 8).toString('latin1')).toBe('ftyp')
    expect(mp4.bytes.length).toBeLessThan(wav.bytes.length / 4)
    expect(Math.abs((await seconds(page, mp4.bytes)) - wavSeconds)).toBeLessThanOrEqual(1024 / 44100) // one AAC frame
  }
})

test('a browser without an audio encoder shows neither M4A nor Opus', async ({ page, context }) => {
  await context.addInitScript(() => { delete (window as { AudioEncoder?: unknown }).AudioEncoder })
  await openStudio(page)
  expect(await page.evaluate(() => typeof (window as { AudioEncoder?: unknown }).AudioEncoder)).toBe('undefined')
  await expect(page.locator('[data-track="toolbar.export_wav"]')).toBeVisible()
  await expect(page.locator('[data-track="toolbar.export_mp3"]')).toBeVisible()
  await page.waitForLoadState('networkidle')
  for (const id of ['toolbar.export_m4a', 'toolbar.export_opus']) {
    await expect(page.locator(`[data-track="${id}"]`)).toHaveCount(1)
    await expect(page.locator(`[data-track="${id}"]`)).toBeHidden()
  }
})
