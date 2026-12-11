import { fileURLToPath } from 'node:url'
import * as fs from 'node:fs'
import { expect, test, TRACKS_URL, PHONE, stubThirdParty, tapOutput, waitAudible, watchConsole } from './fixtures'

// The phone song-file player, per engine, on a file with a compressed (Ogg
// Opus) recording — the format a long saved song actually carries. The firefox
// and webkit legs run in the engines shard (their projects match this file);
// the chromium leg runs with the bulk suite. Each leg opens the SAME committed
// fixture, presses Play and reads the output level.

const SONG = fileURLToPath(new URL('fixtures-data/song-with-recording-opus.tracks.json', import.meta.url))

async function openAndPlay(enginePage: import('@playwright/test').Page): Promise<void> {
  await tapOutput(enginePage)
  await enginePage.goto(TRACKS_URL + '/studio')
  const open = enginePage.locator('[data-choice=openfile]')
  await expect(open).toBeVisible({ timeout: 15_000 })
  await enginePage.setInputFiles('input[type=file]', SONG)
  await expect(enginePage.getByRole('button', { name: /^play$/i })).toBeEnabled({ timeout: 30_000 })
  await expect(enginePage.locator('.player-label p')).toContainText('From your song file')
  await enginePage.getByRole('button', { name: /^play$/i }).click()
}

for (const [engine, project] of [['chromium', 'chromium-1280'], ['firefox', 'firefox-live'], ['webkit', 'webkit-live']] as const) {
  test(`a saved song with an opus recording opens and plays on a ${engine} phone`, async ({ browser, browserName }) => {
    test.skip(browserName !== engine || test.info().project.name !== project, `this leg runs only in the ${project} project`)
    test.setTimeout(120_000)
    const phone = await browser.newContext(PHONE)
    await stubThirdParty(phone)
    const listener = await phone.newPage()
    const consoleErrors = watchConsole(listener)
    const leaks: string[] = []
    listener.on('request', request => { if (request.method() === 'POST') leaks.push(request.postData() ?? '') })
    try {
      await openAndPlay(listener)
      expect(await waitAudible(listener), `[${engine}] the phone plays the opus song`).toBe(true)
      await expect.poll(() => listener.evaluate(() => (window as unknown as { __tracksPlayer?: { state: string } }).__tracksPlayer?.state)).toBe('playing')
      expect(leaks.every(body => !body.includes('fixture-take')), `[${engine}] no request carries the song data`).toBe(true)
      expect(consoleErrors, `[${engine}] the phone page logs no console errors`).toEqual([])
    } finally {
      await phone.close()
    }
  })
}

// The save side of song files on the engines that never see a picker: Safari
// and Firefox save through the download branch (the fixtures leave
// showSaveFilePicker undefined there, exactly as those browsers do). Each leg
// runs only in its own engine's project.

test('a long song saves and reopens with its recordings, per engine (download branch)', async ({ page, browserName }) => {
  test.skip(browserName === 'chromium' || test.info().project.name === 'chromium-1280' || test.info().project.name === 'chromium-1024', 'the download-branch legs run in the engines projects')
  test.setTimeout(300_000)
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
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 180_000 }),
    page.getByRole('button', { name: 'Save', exact: true }).click(),
  ])
  expect(download.suggestedFilename()).toMatch(/\.tracks\.json$/)
  const path = await download.path()
  const saved = fs.readFileSync(path!, 'utf8')
  const parsed = JSON.parse(saved) as { samples: Record<string, { fmt?: string, wav?: string, b64?: string }> }
  const meta = Object.values(parsed.samples)[0]
  const engine = browserName
  const wrote = meta.fmt ?? 'wav'
  console.log(`ENGINE-SAVE ${engine}: 3-minute song saved ${Math.round(saved.length / 1_048_576)}MB, format ${wrote}`)
  // webkit's Opus encoder is not trusted (it cuts bass) and Safari before 26
  // has none at all, so WebKit must write the WAV whole; firefox writes
  // whatever its own encoder check picks (opus there, named in the log above)
  if (engine === 'webkit') {
    expect(wrote, 'webkit keeps the WAV whole').toBe('wav')
    expect(saved.length, 'the WAV song is written whole').toBeGreaterThan(25 * 1_048_576)
  } else if (wrote === 'wav') {
    expect(saved.length, 'an uncompressible song is written whole').toBeGreaterThan(25 * 1_048_576)
  } else {
    expect(saved.length, 'a compressed song is well under the cap').toBeLessThan(25 * 1_048_576)
  }
  // and it reopens with the recording
  await page.setInputFiles('input[type=file]', path!)
  await expect.poll(() => page.evaluate((id) => {
    const a = (window as unknown as { __tracksApp: { project: { tracks: { session: { audio?: { sampleId: string } }[] }[] }, song: { samples: { has(id: string): boolean } } | null } }).__tracksApp
    return a.project.tracks.some(t => t.session.some(s => s?.audio?.sampleId === id)) && (a.song?.samples.has(id) ?? false) ? 1 : 0
  }, probe.id), { timeout: 120_000 }).toBe(1)
})

test('Save first on the replace card downloads the OLD song, then replaces, per engine', async ({ page, browserName }) => {
  test.skip(browserName === 'chromium' || test.info().project.name === 'chromium-1280' || test.info().project.name === 'chromium-1024', 'the download-branch legs run in the engines projects')
  test.setTimeout(240_000)
  await page.goto('/studio')
  await page.waitForFunction(() => Boolean((window as unknown as { __tracksApp?: unknown }).__tracksApp))
  const scrim = page.locator('#scrim')
  if (await scrim.isVisible()) await scrim.click({ position: { x: 5, y: 5 } })
  await page.getByRole('button', { name: 'Songs', exact: true }).click()
  await page.getByRole('button', { name: 'New empty song', exact: true }).click()
  await page.waitForTimeout(300)
  await page.evaluate(() => {
    const a = (window as unknown as { __tracksApp: { addClip(trackId: string, start: number, length: number): { notes: unknown[] } | null, project: { name: string, tracks: { id: string }[] }, emit(...w: string[]): void } }).__tracksApp
    a.addClip(a.project.tracks[1].id, 0, 4)!.notes = [0, 1, 2, 3].map(s => ({ start: s, dur: 1, pitch: 60 + s * 2, vel: 0.8 }))
    a.project.name = 'Old song'
    a.emit('clips', 'project')
  })
  const fixture = fileURLToPath(new URL('fixtures-data/song-with-recording-opus.tracks.json', import.meta.url))
  await page.setInputFiles('input[type=file]', fixture)
  const card = page.locator('.replace-card')
  await expect(card).toBeVisible({ timeout: 30_000 })
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 120_000 }),
    card.getByRole('button', { name: 'Save first', exact: true }).click(),
  ])
  const path = await download.path()
  const savedName = (JSON.parse(fs.readFileSync(path!, 'utf8')) as { name?: string }).name
  expect(savedName, `${browserName}: Save first downloaded the song being replaced`).toBe('Old song')
  await expect.poll(() => page.evaluate(() => (window as unknown as { __tracksApp?: { project: { name: string } } }).__tracksApp?.project.name)).not.toBe('Old song')
})

// The studio's recording-decode warning, per engine at desktop width: the
// browsers that will actually show it are mostly Safari and Firefox, and its
// layout leans on :has(), so each engine runs the leg in its own project.
for (const [engine, project] of [['chromium', 'chromium-1280'], ['firefox', 'firefox-live'], ['webkit', 'webkit-live']] as const) {
  test(`the studio keeps a readable decode warning on ${engine}`, async ({ page, browserName }) => {
    test.skip(browserName !== engine || test.info().project.name !== project, `this leg runs only in the ${project} project`)
    test.setTimeout(120_000)
    await page.addInitScript(() => {
      localStorage.setItem('tracks.welcome.v1', '9')
      const proto = AudioContext.prototype as unknown as { decodeAudioData: (b: ArrayBuffer) => Promise<AudioBuffer> }
      proto.decodeAudioData = async () => { throw new Error('no decoder in this browser') }
      ;(window as unknown as { AudioDecoder?: unknown }).AudioDecoder = undefined
    })
    await page.goto('/studio')
    await page.waitForFunction(() => Boolean((window as unknown as { __tracksApp?: unknown }).__tracksApp))
    const scrim = page.locator('#scrim')
    if (await scrim.isVisible()) await scrim.click({ position: { x: 5, y: 5 } })
    const fixture = fileURLToPath(new URL('fixtures-data/song-with-recording-opus.tracks.json', import.meta.url))
    await page.setInputFiles('input[type=file]', fixture)
    // the boot song has content, so the replace card always asks first (the
    // decode attempts can take a while before it does)
    const card = page.locator('.replace-card')
    await expect(card).toBeVisible({ timeout: 30_000 })
    await card.getByRole('button', { name: 'Replace', exact: true }).click()
    await expect(page.locator('.decode-warning')).toContainText(/could not play the recordings/i)
    // the warning stays put instead of fading away with the old toast
    await page.waitForTimeout(10_000)
    await expect(page.locator('.decode-warning')).toBeVisible()
    await expect(page.locator('.decode-warning')).toContainText(/could not play the recordings/i)
    // the data-loss guard: even undecodable, the song KEEPS its recordings
    // (the clip is there, silent, not dropped from the project)
    await expect.poll(() => page.evaluate(() => (window as unknown as { __tracksApp?: { project: { tracks: { session: unknown[] }[] } } }).__tracksApp?.project.tracks.some(t => t.session.length > 0) ? 1 : 0)).toBe(1)
  })
}
