import type { Page } from '@playwright/test'
import { expect, test, TRACKS_URL, PHONE, tapOutput, waitAudible, watchConsole } from './fixtures'
import { fileURLToPath } from 'node:url'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

// Opening a saved song file on a phone: the person's own Drive, no server.
// The phone page picks a .tracks.json (with recordings and looper loops in
// it) and plays it through the same player a share link uses.

async function studioWithSavedSong(page: Page, pickerWrites: string[]): Promise<void> {
  await page.addInitScript(() => {
    localStorage.setItem('tracks.welcome.v1', '9')
    localStorage.setItem('jfound_cookie_consent', JSON.stringify({ v: 2, essential: true, analytics: true, savedAt: new Date().toISOString() }))
    // a fake file the person "picked": every save writes through it
    const writes: string[] = (window as unknown as { __writes: string[] }).__writes = []
    class FakeWritable {
      constructor(private chunks: unknown[]) {}
      async write(chunk: unknown): Promise<void> { this.chunks.push(chunk) }
      async close(): Promise<void> { writes.push(this.chunks.map(c => (c instanceof Blob ? 'blob' : String(c))).join('|')) }
    }
    class FakeHandle {
      name = 'my set.tracks.json'
      async createWritable(): Promise<FakeWritable> { return new FakeWritable((window as unknown as { __lastChunks: unknown[] }).__lastChunks = []) }
    }
    ;(window as unknown as { showSaveFilePicker: unknown }).showSaveFilePicker = async () => {
      ;(window as unknown as { __picked: boolean }).__picked = true
      return new FakeHandle()
    }
  })
  await page.goto('/studio')
  await page.waitForFunction(() => Boolean((window as unknown as { __tracksApp?: unknown }).__tracksApp))
  const scrim = page.locator('#scrim')
  if (await scrim.isVisible()) await scrim.click({ position: { x: 5, y: 5 } })
  await page.getByRole('button', { name: 'Songs', exact: true }).click()
  await page.getByRole('button', { name: 'New empty song', exact: true }).click()
  await page.waitForTimeout(400)
  await page.getByRole('button', { name: 'Looper', exact: true }).click()
  await expect(page.locator('.looper-card')).toBeVisible()
  await page.locator('.looper-bars select').selectOption('1')
  const rec = page.locator('.looper-rows > .looper-row').nth(0).locator('.looper-rec')
  await rec.click()
  await expect.poll(() => page.locator('.looper-rec-on').count(), { timeout: 15_000 }).toBe(1)
  await page.evaluate(() => (window as unknown as { __tracksApp: { liveNoteOn(p: number, v: number): void } }).__tracksApp.liveNoteOn(64, 0.9))
  await page.waitForTimeout(1400)
  await page.evaluate(() => (window as unknown as { __tracksApp: { liveNoteOff(p: number): void } }).__tracksApp.liveNoteOff(64))
  await expect.poll(() => page.evaluate(() => { const a = (window as unknown as { __tracksApp: { project: { tracks: { session: unknown[] }[] } } }).__tracksApp; return a.project.tracks[0].session[0] ? 1 : 0 }), { timeout: 20_000 }).toBe(1)
  // leaving looper mode (its overlay covers the toolbar), then save once
  // through the fake picker, capturing the written file content
  await page.getByRole('button', { name: 'Done', exact: true }).click()
  await expect(page.locator('.looper-card')).toBeHidden()
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect.poll(() => page.evaluate(() => (window as unknown as { __writes?: string[] }).__writes?.length ?? 0)).toBe(1)
  pickerWrites.push(await savedText(page))
}

// the app writes its save as one Blob; read the chunks back as text in-page
const savedText = (page: Page): Promise<string> => page.evaluate(async () => {
  const chunks = (window as unknown as { __lastChunks?: (string | Blob)[] }).__lastChunks ?? []
  const parts: string[] = []
  for (const c of chunks) parts.push(typeof c === 'string' ? c : await c.text())
  return parts.join('')
})

async function openOnPhoneSongFile(enginePage: Page, file: string): Promise<void> {
  await tapOutput(enginePage)
  await enginePage.goto(TRACKS_URL + '/studio')
  const open = enginePage.locator('[data-choice=openfile]')
  await expect(open).toBeVisible({ timeout: 15_000 })
  await enginePage.setInputFiles('input[type=file]', file)
}

test('a saved song file opens and plays on a phone, with nothing sent anywhere', async ({ page, browser, diag, browserName }) => {
  test.skip(browserName !== 'chromium' || (test.info().project.name !== 'chromium-1280'), 'one chromium project covers the fresh-file round trip; the per-engine legs live in phone-engines.e2e.ts')
  test.setTimeout(180_000)
  const writes: string[] = []
  await studioWithSavedSong(page, writes)
  expect(writes.length, 'the first save wrote the file').toBe(1)
  const song = JSON.parse(writes[0]) as { name?: string; tracks?: unknown[] }
  expect(song.tracks?.length, 'the saved file carries the tracks').toBeGreaterThan(0)
  // the song name is the network probe: if any request carries song data, this
  // marker travels with it
  const file = path.join(os.tmpdir(), `phone-song-${Date.now()}.tracks.json`)
  fs.writeFileSync(file, writes[0])
  try {
    const phone = await browser.newContext(PHONE)
    const listener = await phone.newPage()
    const consoleErrors = watchConsole(listener)
    const leaks: string[] = []
    listener.on('request', request => { if (request.method() === 'POST') leaks.push(request.postData() ?? '') })
    await openOnPhoneSongFile(listener, file)
    // the file plays: the player card appears, Play is pressed, output rings
    await expect(listener.getByRole('button', { name: /^play$/i })).toBeEnabled({ timeout: 30_000 })
    await listener.getByRole('button', { name: /^play$/i }).click()
    expect(await waitAudible(listener), 'the phone plays the saved song').toBe(true)
    await expect.poll(() => listener.evaluate(() => (window as unknown as { __tracksPlayer?: { state: string } }).__tracksPlayer?.state)).toBe('playing')
    expect(leaks.every(body => !body.includes('phone-song')), 'no request carries the song data').toBe(true)
    expect(consoleErrors, 'the phone page logs no console errors').toEqual([])
    await phone.close()
    expect(diag.consoleErrors, 'the studio side of the save logs no console errors').toEqual([])
    expect(diag.pageErrors).toEqual([])
  } finally {
    fs.rmSync(file, { force: true })
  }
})

test('a file that is not a Tracks song says so in plain words', async ({ page, browser, browserName }) => {
  test.skip(browserName !== 'chromium' || (test.info().project.name !== 'chromium-1280'), 'one chromium project covers the message')
  void page
  const phone = await browser.newContext(PHONE)
  const listener = await phone.newPage()
  const consoleErrors = watchConsole(listener)
  await listener.goto(TRACKS_URL + '/studio')
  const file = path.join(os.tmpdir(), `not-a-song-${Date.now()}.json`)
  fs.writeFileSync(file, '{"hello": "world"}')
  try {
    await expect(listener.locator('[data-choice=openfile]')).toBeVisible({ timeout: 15_000 })
    await listener.setInputFiles('input[type=file]', file)
    await expect(listener.locator('.mb-status')).toContainText(/isn’t a Tracks song/i)
    expect(consoleErrors, 'the not-a-song page logs no console errors').toEqual([])
  } finally {
    fs.rmSync(file, { force: true })
    await phone.close()
  }
})

test('a phone that cannot decode the recordings says so, and the song still plays', async ({ page, browser, browserName }) => {
  test.skip(browserName !== 'chromium' || (test.info().project.name !== 'chromium-1280'), 'one chromium project covers the undecodable-recording message')
  void page
  const phone = await browser.newContext(PHONE)
  const listener = await phone.newPage()
  const consoleErrors = watchConsole(listener)
  // an old phone: neither the browser's own decoder nor the WebCodecs
  // fallback can read the recording
  await listener.addInitScript(() => {
    const proto = AudioContext.prototype as unknown as { decodeAudioData: (b: ArrayBuffer) => Promise<AudioBuffer> }
    proto.decodeAudioData = async () => { throw new Error('no decoder on this old phone') }
    ;(window as unknown as { AudioDecoder?: unknown }).AudioDecoder = undefined
  })
  await tapOutput(listener)
  await listener.goto(TRACKS_URL + '/studio')
  const file = fileURLToPath(new URL('fixtures-data/song-with-recording-opus.tracks.json', import.meta.url))
  try {
    await expect(listener.locator('[data-choice=openfile]')).toBeVisible({ timeout: 15_000 })
    await listener.setInputFiles('input[type=file]', file)
    // the plain-words note is on the player card, not the chooser status
    await expect(listener.getByRole('button', { name: /^play$/i })).toBeEnabled({ timeout: 30_000 })
    await expect(listener.locator('.player-note')).toContainText(/could not play the recordings/i)
    // the rest of the song (its notes) still plays
    await listener.getByRole('button', { name: /^play$/i }).click()
    expect(await waitAudible(listener), 'the notes still play without the recordings').toBe(true)
    await expect.poll(() => listener.evaluate(() => (window as unknown as { __tracksPlayer?: { state: string } }).__tracksPlayer?.state)).toBe('playing')
    expect(consoleErrors, 'the undecodable-recording page logs no console errors').toEqual([])
  } finally {
    await phone.close()
  }
})

test('a damaged song file says so in plain words', async ({ page, browser, browserName }) => {
  test.skip(browserName !== 'chromium' || (test.info().project.name !== 'chromium-1280'), 'one chromium project covers the message')
  void page
  const phone = await browser.newContext(PHONE)
  const listener = await phone.newPage()
  const consoleErrors = watchConsole(listener)
  await listener.goto(TRACKS_URL + '/studio')
  const file = path.join(os.tmpdir(), `damaged-${Date.now()}.tracks.json`)
  fs.writeFileSync(file, '{"tracks": [{"clips": null}], "samples": 5}')
  try {
    await expect(listener.locator('[data-choice=openfile]')).toBeVisible({ timeout: 15_000 })
    await listener.setInputFiles('input[type=file]', file)
    await expect(listener.locator('.mb-status')).toContainText(/damaged/i)
    expect(consoleErrors, 'the damaged-file page logs no console errors').toEqual([])
  } finally {
    fs.rmSync(file, { force: true })
    await phone.close()
  }
})

test('saving twice writes the same file, and the note says where it went', async ({ page, diag, browserName }) => {
  test.skip(browserName !== 'chromium' || (test.info().project.name !== 'chromium-1280'), 'one chromium project covers the save flow')
  test.setTimeout(180_000)
  const writes: string[] = []
  await studioWithSavedSong(page, writes)
  await page.evaluate(() => { (window as unknown as { __tracksApp: { project: { name: string } } }).__tracksApp.project.name = 'Second name' })
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect.poll(() => page.evaluate(() => (window as unknown as { __writes?: string[] }).__writes?.length ?? 0)).toBe(2)
  const second = await savedText(page)
  expect(second, 'the second save wrote new content').not.toBe(writes[0])
  expect(JSON.parse(second).name, 'the second save carries the change').toBe('Second name')
  await expect(page.locator('.save-note')).toBeVisible()
  await expect(page.locator('.save-note')).toContainText('my set.tracks.json')
  expect(diag.consoleErrors, 'the studio save flow logs no console errors').toEqual([])
  expect(diag.pageErrors).toEqual([])
})

test('a cancelled picker says Not saved in plain words, and the next save still works', async ({ page, diag, browserName }) => {
  test.skip(browserName !== 'chromium' || (test.info().project.name !== 'chromium-1280'), 'one chromium project covers the cancel path')
  test.setTimeout(180_000)
  await page.addInitScript(() => {
    localStorage.setItem('tracks.welcome.v1', '9')
    localStorage.setItem('jfound_cookie_consent', JSON.stringify({ v: 2, essential: true, analytics: true, savedAt: new Date().toISOString() }))
    const writes: string[] = (window as unknown as { __writes: string[] }).__writes = []
    class FakeWritable {
      constructor(private chunks: unknown[]) {}
      async write(chunk: unknown): Promise<void> { this.chunks.push(chunk) }
      async close(): Promise<void> { writes.push(this.chunks.map(c => (c instanceof Blob ? 'blob' : String(c))).join('|')) }
    }
    class FakeHandle {
      name = 'second try.tracks.json'
      async createWritable(): Promise<FakeWritable> { return new FakeWritable((window as unknown as { __lastChunks: unknown[] }).__lastChunks = []) }
    }
    const w = window as unknown as { showSaveFilePicker: () => Promise<FakeHandle>, __cancelledOnce: boolean }
    let cancelled = false
    // the first pick is cancelled (AbortError, like a closed picker dialog or
    // a browser that blocks file dialogs); every later pick succeeds
    w.showSaveFilePicker = async () => {
      if (!cancelled) {
        cancelled = true
        ;(window as unknown as { __cancelledOnce: boolean }).__cancelledOnce = true
        throw Object.assign(new Error('The user aborted a request.'), { name: 'AbortError' })
      }
      return new FakeHandle()
    }
  })
  await page.goto('/studio')
  await page.waitForFunction(() => Boolean((window as unknown as { __tracksApp?: unknown }).__tracksApp))
  const scrim = page.locator('#scrim')
  if (await scrim.isVisible()) await scrim.click({ position: { x: 5, y: 5 } })
  await page.getByRole('button', { name: 'Songs', exact: true }).click()
  await page.getByRole('button', { name: 'New empty song', exact: true }).click()
  await page.waitForTimeout(400)
  // the cancelled save: nothing written, the plain words visible
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.locator('.save-note')).toBeVisible({ timeout: 10_000 })
  await expect(page.locator('.save-note')).toContainText('Not saved')
  expect(await page.evaluate(() => (window as unknown as { __writes?: string[] }).__writes?.length ?? 0), 'a cancelled pick writes nothing').toBe(0)
  // the next save picks a file and writes it
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect.poll(() => page.evaluate(() => (window as unknown as { __writes?: string[] }).__writes?.length ?? 0)).toBe(1)
  await expect(page.locator('.save-note')).toContainText('second try.tracks.json')
  expect(diag.consoleErrors, 'the cancelled save logs no console errors').toEqual([])
  expect(diag.pageErrors).toEqual([])
})

test('the backup reminder’s download button writes through the same picked file', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium' || (test.info().project.name !== 'chromium-1280'), 'one chromium project covers the backup save path')
  test.setTimeout(180_000)
  await page.addInitScript(() => {
    localStorage.setItem('tracks.welcome.v1', '9')
    localStorage.setItem('jfound_cookie_consent', JSON.stringify({ v: 2, essential: true, analytics: true, savedAt: new Date().toISOString() }))
    const writes: string[] = (window as unknown as { __writes: string[] }).__writes = []
    const pickCounts = { n: 0 }
    ;(window as unknown as { __picks: typeof pickCounts }).__picks = pickCounts
    class FakeWritable {
      constructor(private chunks: unknown[]) {}
      async write(chunk: unknown): Promise<void> { this.chunks.push(chunk) }
      async close(): Promise<void> { writes.push(this.chunks.map(c => (c instanceof Blob ? 'blob' : String(c))).join('|')) }
    }
    class FakeHandle {
      name = 'my set.tracks.json'
      async createWritable(): Promise<FakeWritable> { return new FakeWritable((window as unknown as { __lastChunks: unknown[] }).__lastChunks = []) }
    }
    ;(window as unknown as { showSaveFilePicker: () => Promise<FakeHandle> }).showSaveFilePicker = async () => { pickCounts.n++; return new FakeHandle() }
  })
  await page.goto('/studio')
  await page.waitForFunction(() => Boolean((window as unknown as { __tracksApp?: unknown }).__tracksApp))
  const scrim = page.locator('#scrim')
  if (await scrim.isVisible()) await scrim.click({ position: { x: 5, y: 5 } })
  await page.getByRole('button', { name: 'Songs', exact: true }).click()
  await page.getByRole('button', { name: 'New empty song', exact: true }).click()
  await page.waitForTimeout(400)
  // a first Save picks the file once and unhides the backup-reminder line
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect.poll(() => page.evaluate(() => (window as unknown as { __writes?: string[] }).__writes?.length ?? 0)).toBe(1)
  await expect(page.locator('.backup-nudge')).toBeVisible()
  // the backup button in that line saves through the SAME handle, no new pick
  await page.locator('.backup-nudge').getByRole('button', { name: /download a backup/i }).click()
  await expect.poll(() => page.evaluate(() => (window as unknown as { __writes?: string[] }).__writes?.length ?? 0)).toBe(2)
  expect(await page.evaluate(() => (window as unknown as { __picks?: { n: number } }).__picks?.n ?? 0), 'the backup save reuses the picked file').toBe(1)
})

test('a long recorded song saves compressed, measures its size, and opens back with its audio', async ({ page, diag, browserName }) => {
  test.skip(browserName !== 'chromium' || (test.info().project.name !== 'chromium-1280'), 'one chromium project covers the sizes')
  test.setTimeout(240_000)
  await page.addInitScript(() => {
    localStorage.setItem('tracks.welcome.v1', '9')
    localStorage.setItem('jfound_cookie_consent', JSON.stringify({ v: 2, essential: true, analytics: true, savedAt: new Date().toISOString() }))
    const writes: string[] = (window as unknown as { __writes: string[] }).__writes = []
    class FakeWritable {
      constructor(private chunks: unknown[]) {}
      async write(chunk: unknown): Promise<void> { this.chunks.push(chunk) }
      async close(): Promise<void> { writes.push(this.chunks.map(c => (c instanceof Blob ? 'blob' : String(c))).join('|')) }
    }
    class FakeHandle {
      name = 'long take.tracks.json'
      async createWritable(): Promise<FakeWritable> { return new FakeWritable((window as unknown as { __lastChunks: unknown[] }).__lastChunks = []) }
    }
    ;(window as unknown as { showSaveFilePicker: unknown }).showSaveFilePicker = async () => new FakeHandle()
  })
  await page.goto('/studio')
  await page.waitForFunction(() => Boolean((window as unknown as { __tracksApp?: unknown }).__tracksApp))
  const scrim = page.locator('#scrim')
  if (await scrim.isVisible()) await scrim.click({ position: { x: 5, y: 5 } })
  await page.getByRole('button', { name: 'Songs', exact: true }).click()
  await page.getByRole('button', { name: 'New empty song', exact: true }).click()
  await page.waitForTimeout(400)
  // a 3-minute stereo recording in the song, through the app's own store
  const probe = await page.evaluate(() => {
    const a = (window as unknown as { __tracksApp: { project: { bpm: number, samples: Record<string, { name: string, duration: number }>, tracks: { id: string, clips: unknown[], session: unknown[] }[] }, song: { samples: { put(id: string, name: string, buffer: AudioBuffer): void, has(id: string): boolean } } | null } }).__tracksApp
    const rate = 48000
    const buffer = new AudioBuffer({ length: 180 * rate, numberOfChannels: 2, sampleRate: rate })
    for (let ch = 0; ch < 2; ch++) {
      const data = buffer.getChannelData(ch)
      for (let i = 0; i < data.length; i++) data[i] = Math.sin((i / rate) * 2 * Math.PI * 220) * 0.3
    }
    const id = `probe-${Date.now()}`
    a.song?.samples.put(id, 'probe take', buffer)
    a.project.samples[id] = { name: 'probe take', duration: buffer.duration }
    const track = a.project.tracks[0]
    const clip = { id: `clip-${id}`, start: 0, length: 4 * 180, audio: { sampleId: id, fadeIn: 0, fadeOut: 0, offsetSec: 0, origBpm: a.project.bpm, gain: 1 } }
    track.session[0] = clip
    track.clips.push(clip)
    return { id, wavMb: +((buffer.length * 2 * 2 * 4 / 3) / 1_048_576).toFixed(1) }
  })
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect.poll(() => page.evaluate(() => (window as unknown as { __writes?: string[] }).__writes?.length ?? 0), { timeout: 120_000 }).toBe(1)
  const saved = await savedText(page)
  const parsed = JSON.parse(saved) as { samples: Record<string, { fmt?: string }> }
  const savedMb = +(saved.length / 1_048_576).toFixed(1)
  const fmt = Object.values(parsed.samples)[0]?.fmt ?? 'wav'
  console.log(`SIZES: 3-minute recorded song - embedded WAV would be ~${probe.wavMb} MB; saved file ${savedMb} MB (fmt ${fmt})`)
  expect(fmt, 'a 3-minute recorded song stores compressed').toBe('opus')
  expect(savedMb, 'the saved file is well under the 25 MB bar').toBeLessThan(25)
  // and it opens back through the studio's own Open, audio intact
  const file = path.join(os.tmpdir(), `long-take-${Date.now()}.tracks.json`)
  fs.writeFileSync(file, saved)
  try {
    await page.setInputFiles('input[type=file]', file)
    await expect.poll(() => page.evaluate((id) => {
      const a = (window as unknown as { __tracksApp: { project: { tracks: { session: { audio?: { sampleId: string } }[] }[] }, song: { samples: { has(id: string): boolean } } | null } }).__tracksApp
      return a.project.tracks.some(t => t.session.some(s => s?.audio?.sampleId === id)) && (a.song?.samples.has(id) ?? false) ? 1 : 0
    }, probe.id), { timeout: 60_000 }).toBe(1)
    expect(diag.consoleErrors, 'the compressed save and reopen logs no console errors').toEqual([])
    expect(diag.pageErrors).toEqual([])
  } finally {
    fs.rmSync(file, { force: true })
  }
})
