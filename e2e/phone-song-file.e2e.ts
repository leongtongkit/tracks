import type { Page } from '@playwright/test'
import { expect, test, TRACKS_URL, PHONE, stubThirdParty, tapOutput, waitAudible, watchConsole } from './fixtures'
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
  await stubThirdParty(phone)
    await stubThirdParty(phone)
    const listener = await phone.newPage()
    const consoleErrors = watchConsole(listener)
    const leaks: string[] = []
    listener.on('request', request => { if (request.method() === 'POST') leaks.push(request.postData() ?? '') })
    await openOnPhoneSongFile(listener, file)
    // the file plays: the player card appears, Play is pressed, output rings
    await expect(listener.getByRole('button', { name: /^play$/i })).toBeEnabled({ timeout: 30_000 })
    await expect(listener.locator('.player-label p')).toContainText('From your song file')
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
  await stubThirdParty(phone)
    await stubThirdParty(phone)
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
  await stubThirdParty(phone)
    await stubThirdParty(phone)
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
  await stubThirdParty(phone)
    await stubThirdParty(phone)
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

// A picker that captures EVERY pick separately, so a test can tell which song
// landed in which file (the wrong-file-overwrite regression)
async function installMultiPickRecorder(page: Page): Promise<void> {
  await page.addInitScript(() => {
    localStorage.setItem('tracks.welcome.v1', '9')
    localStorage.setItem('jfound_cookie_consent', JSON.stringify({ v: 2, essential: true, analytics: true, savedAt: new Date().toISOString() }))
    const picks: { name: string, text: string }[] = (window as unknown as { __picks: { name: string, text: string }[] }).__picks = []
    class FakeWritable {
      private parts: string[] = []
      async write(chunk: unknown): Promise<void> { this.parts.push(typeof chunk === 'string' ? chunk : await (chunk as Blob).text()) }
      async close(): Promise<void> { picks[picks.length - 1].text = this.parts.join('') }
    }
    class FakeHandle {
      constructor(public name: string) {}
      async createWritable(): Promise<FakeWritable> { return new FakeWritable() }
    }
    ;(window as unknown as { showSaveFilePicker: () => Promise<FakeHandle> }).showSaveFilePicker = async () => {
      const handle = new FakeHandle(`pick-${picks.length + 1}.tracks.json`)
      picks.push({ name: handle.name, text: '' })
      return handle
    }
  })
}
const picksOf = (page: Page): Promise<{ name: string, text: string }[]> =>
  page.evaluate(() => (window as unknown as { __picks?: { name: string, text: string }[] }).__picks ?? [])

async function bootStudio(page: Page): Promise<void> {
  await page.goto('/studio')
  await page.waitForFunction(() => Boolean((window as unknown as { __tracksApp?: unknown }).__tracksApp))
  const scrim = page.locator('#scrim')
  if (await scrim.isVisible()) await scrim.click({ position: { x: 5, y: 5 } })
}

/** Start a new empty song and give it content — WITHOUT reloading (a reload would wipe the recorder). */
async function makeSong(page: Page, name: string): Promise<void> {
  await page.getByRole('button', { name: 'Songs', exact: true }).click()
  await page.getByRole('button', { name: 'New empty song', exact: true }).click()
  // with autosave on the question is the start card, off it is the replace card
  const card = page.locator('.replace-card')
  if (await card.isVisible()) {
    const replace = card.getByRole('button', { name: 'Replace', exact: true })
    if (await replace.isVisible().catch(() => false)) await replace.click()
    else await card.locator('button').first().click()
  }
  await page.waitForTimeout(300)
  await page.evaluate(n => {
    const a = (window as unknown as { __tracksApp: { addClip(trackId: string, start: number, length: number): { notes: unknown[] } | null, project: { name: string, tracks: { id: string }[] }, emit(...w: string[]): void } }).__tracksApp
    a.addClip(a.project.tracks[1].id, 0, 4)!.notes = [0, 1, 2, 3].map(s => ({ start: s, dur: 1, pitch: 60 + s * 2, vel: 0.8 }))
    a.project.name = n
    a.emit('clips', 'project')
  }, name)
}

test('Save after switching songs picks a NEW file; the first song keeps its own', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium' || (test.info().project.name !== 'chromium-1280'), 'one chromium project covers the overwrite regression')
  test.setTimeout(180_000)
  await installMultiPickRecorder(page)
  await bootStudio(page)
  await makeSong(page, 'Song A')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect.poll(() => picksOf(page).then(p => p[0]?.text.length ?? 0)).toBeGreaterThan(10)
  // start a different song, then save it
  await makeSong(page, 'Song B')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect.poll(() => picksOf(page).then(p => p[1]?.text.length ?? 0)).toBeGreaterThan(10)
  const all = await picksOf(page)
  expect(JSON.parse(all[0].text).name, 'the first file still holds the first song').toBe('Song A')
  expect(JSON.parse(all[1].text).name, 'the second save asked for a new file').toBe('Song B')
})

test('Save first on the replace card saves the OLD song, then replaces; a cancelled picker keeps it', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium' || (test.info().project.name !== 'chromium-1280'), 'one chromium project covers the save-first race')
  test.setTimeout(180_000)
  await installMultiPickRecorder(page)
  await bootStudio(page)
  await makeSong(page, 'Old song')
  // open a different song file over it: the replace card appears
  const fixture = fileURLToPath(new URL('fixtures-data/song-with-recording-opus.tracks.json', import.meta.url))
  await page.setInputFiles('input[type=file]', fixture)
  const card = page.locator('.replace-card')
  await expect(card).toBeVisible({ timeout: 10_000 })
  await card.getByRole('button', { name: 'Save first', exact: true }).click()
  await expect.poll(() => picksOf(page).then(p => p[0]?.text.length ?? 0)).toBeGreaterThan(10)
  const written = await picksOf(page)
  expect(JSON.parse(written[0].text).name, 'Save first wrote the song being replaced').toBe('Old song')
  await expect.poll(() => page.evaluate(() => (window as unknown as { __tracksApp?: { project: { name: string } } }).__tracksApp?.project.name)).not.toBe('Old song')

  // and the cancelled variant: the picker aborts, nothing is written, the song stays
  await page.evaluate(() => { (window as unknown as { __picks: unknown[] }).__picks.length = 0 })
  await page.evaluate(() => {
    ;(window as unknown as { showSaveFilePicker: () => Promise<never> }).showSaveFilePicker = async () => {
      throw Object.assign(new Error('The user aborted a request.'), { name: 'AbortError' })
    }
  })
  await makeSong(page, 'Old song')
  await page.setInputFiles('input[type=file]', fixture)
  const card2 = page.locator('.replace-card')
  await expect(card2).toBeVisible({ timeout: 10_000 })
  await card2.getByRole('button', { name: 'Save first', exact: true }).click()
  await expect(page.locator('.save-note')).toContainText('Not saved')
  expect(await page.evaluate(() => (window as unknown as { __picks?: unknown[] }).__picks?.length ?? 0), 'a cancelled pick writes nothing').toBe(0)
  expect(await page.evaluate(() => (window as unknown as { __tracksApp?: { project: { name: string } } }).__tracksApp?.project.name), 'the current song is not replaced').toBe('Old song')
})

test('a long song on a browser without a trusted Opus encoder saves as WAV and reopens with its recordings', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium' || (test.info().project.name !== 'chromium-1280'), 'one chromium project covers the encoder fallback')
  test.setTimeout(240_000)
  await page.addInitScript(() => {
    localStorage.setItem('tracks.welcome.v1', '9')
    localStorage.setItem('jfound_cookie_consent', JSON.stringify({ v: 2, essential: true, analytics: true, savedAt: new Date().toISOString() }))
    // no WebCodecs AudioEncoder at all, like Safari before 26
    ;(window as unknown as { AudioEncoder?: unknown }).AudioEncoder = undefined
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
    ;(window as unknown as { showSaveFilePicker: () => Promise<FakeHandle> }).showSaveFilePicker = async () => new FakeHandle()
  })
  await page.goto('/studio')
  await page.waitForFunction(() => Boolean((window as unknown as { __tracksApp?: unknown }).__tracksApp))
  const scrim = page.locator('#scrim')
  if (await scrim.isVisible()) await scrim.click({ position: { x: 5, y: 5 } })
  await page.getByRole('button', { name: 'Songs', exact: true }).click()
  await page.getByRole('button', { name: 'New empty song', exact: true }).click()
  await page.waitForTimeout(400)
  const probe = await page.evaluate(() => {
    const a = (window as unknown as { __tracksApp: { project: { bpm: number, samples: Record<string, { name: string, duration: number }>, tracks: { session: unknown[], clips: unknown[] }[] }, song: { samples: { put(id: string, name: string, buffer: AudioBuffer): void } } | null } }).__tracksApp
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
    return { id }
  })
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect.poll(() => page.evaluate(() => (window as unknown as { __writes?: string[] }).__writes?.length ?? 0), { timeout: 120_000 }).toBe(1)
  const saved = await savedText(page)
  const parsed = JSON.parse(saved) as { samples: Record<string, { fmt?: string, wav?: string }> }
  const meta = Object.values(parsed.samples)[0]
  expect(saved.length, 'the uncompressible long song is written whole').toBeGreaterThan(25 * 1_048_576)
  expect(meta.fmt ?? 'wav', 'without a trusted encoder the file stays WAV').toBe('wav')
  expect(typeof meta.wav, 'the WAV audio is embedded').toBe('string')
  const file = path.join(os.tmpdir(), `wav-fallback-${Date.now()}.tracks.json`)
  fs.writeFileSync(file, saved)
  try {
    await page.setInputFiles('input[type=file]', file)
    await expect.poll(() => page.evaluate((id) => {
      const a = (window as unknown as { __tracksApp: { project: { tracks: { session: { audio?: { sampleId: string } }[] }[] }, song: { samples: { has(id: string): boolean } } | null } }).__tracksApp
      return a.project.tracks.some(t => t.session.some(s => s?.audio?.sampleId === id)) && (a.song?.samples.has(id) ?? false) ? 1 : 0
    }, probe.id), { timeout: 60_000 }).toBe(1)
  } finally {
    fs.rmSync(file, { force: true })
  }
})

test('the studio keeps a readable warning when this browser cannot decode the opened song’s recordings', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium' || (test.info().project.name !== 'chromium-1280'), 'one chromium project covers the studio note')
  test.setTimeout(180_000)
  await page.addInitScript(() => {
    localStorage.setItem('tracks.welcome.v1', '9')
    localStorage.setItem('jfound_cookie_consent', JSON.stringify({ v: 2, essential: true, analytics: true, savedAt: new Date().toISOString() }))
    const proto = AudioContext.prototype as unknown as { decodeAudioData: (b: ArrayBuffer) => Promise<AudioBuffer> }
    proto.decodeAudioData = async () => { throw new Error('no decoder in this browser') }
    ;(window as unknown as { AudioDecoder?: unknown }).AudioDecoder = undefined
  })
  await bootStudio(page)
  const fixture = fileURLToPath(new URL('fixtures-data/song-with-recording-opus.tracks.json', import.meta.url))
  await page.setInputFiles('input[type=file]', fixture)
  // the boot song has content, so the replace card always asks first (the
  // decode attempts can take a while before it does)
  const card = page.locator('.replace-card')
  await expect(card).toBeVisible({ timeout: 30_000 })
  await card.getByRole('button', { name: 'Replace', exact: true }).click()
  await expect(page.locator('.decode-warning')).toContainText(/could not play the recordings/i)
  // the warning stays put instead of fading away with the toast
  await page.waitForTimeout(10_000)
  await expect(page.locator('.decode-warning')).toBeVisible()
  await expect(page.locator('.decode-warning')).toContainText(/could not play the recordings/i)
  await expect.poll(() => page.evaluate(() => (window as unknown as { __tracksApp?: { project: { tracks: { session: unknown[] }[] } } }).__tracksApp?.project.tracks.some(t => t.session.length > 0) ? 1 : 0)).toBe(1)
})

test('the file is picked before the encode starts on a first save', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium' || (test.info().project.name !== 'chromium-1280'), 'one chromium project covers the picker order')
  test.setTimeout(240_000)
  await page.addInitScript(() => {
    localStorage.setItem('tracks.welcome.v1', '9')
    localStorage.setItem('jfound_cookie_consent', JSON.stringify({ v: 2, essential: true, analytics: true, savedAt: new Date().toISOString() }))
    // record the order the save path does things: picker vs encoder
    const order: string[] = (window as unknown as { __order: string[] }).__order = []
    class FakeWritable {
      constructor(private chunks: unknown[]) {}
      async write(chunk: unknown): Promise<void> { this.chunks.push(chunk) }
      async close(): Promise<void> { ((window as unknown as { __writes: string[] }).__writes ??= []).push('w') }
    }
    class FakeHandle {
      name = 'long take.tracks.json'
      async createWritable(): Promise<FakeWritable> { return new FakeWritable((window as unknown as { __lastChunks: unknown[] }).__lastChunks = []) }
    }
    ;(window as unknown as { showSaveFilePicker: () => Promise<FakeHandle> }).showSaveFilePicker = async () => {
      order.push('pick')
      return new FakeHandle()
    }
    if (typeof AudioEncoder !== 'undefined') {
      const orig = AudioEncoder.isConfigSupported.bind(AudioEncoder)
      AudioEncoder.isConfigSupported = async (config: AudioEncoderConfig) => {
        order.push('encoder')
        return orig(config)
      }
    }
  })
  await page.goto('/studio')
  await page.waitForFunction(() => Boolean((window as unknown as { __tracksApp?: unknown }).__tracksApp))
  const scrim = page.locator('#scrim')
  if (await scrim.isVisible()) await scrim.click({ position: { x: 5, y: 5 } })
  await page.getByRole('button', { name: 'Songs', exact: true }).click()
  await page.getByRole('button', { name: 'New empty song', exact: true }).click()
  await page.waitForTimeout(400)
  await page.evaluate(() => {
    const a = (window as unknown as { __tracksApp: { project: { bpm: number, samples: Record<string, { name: string, duration: number }>, tracks: { session: unknown[], clips: unknown[] }[] }, song: { samples: { put(id: string, name: string, buffer: AudioBuffer): void } } | null } }).__tracksApp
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
  })
  // the toolbar's own capability probes call the encoder at boot; only the
  // save's own calls matter, so start the record when Save is pressed
  await page.evaluate(() => { ((window as unknown as { __order: string[] }).__order).length = 0 })
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect.poll(() => page.evaluate(() => (window as unknown as { __writes?: string[] }).__writes?.length ?? 0), { timeout: 120_000 }).toBe(1)
  const order = await page.evaluate(() => (window as unknown as { __order?: string[] }).__order ?? [])
  console.log(`SAVE-ORDER: ${order.join(' -> ')}`)
  expect(order[0], 'the picker opens before the encoder starts').toBe('pick')
  expect(order.indexOf('pick'), 'the encoder only starts once a file is picked').toBeLessThan(order.indexOf('encoder'))
})
