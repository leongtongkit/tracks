import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, openSongsPanel, openStudio, test } from './fixtures'
import { teleBytes, wavBytes } from '../src/show/testdata'

// Phase 12 of the CHIMERA parity plan: importing a show folder gives a song with the
// show's voices and audio plus a Show tab whose heads sing the syllables in sync, and
// the panel records that view as a 9:16 video with sound.

const BPM = 100

function makeShow(dir: string): string {
  mkdirSync(dir, { recursive: true })
  const tele = teleBytes(Array.from({ length: 500 }, (_, i) => ({ f0: 180 + 60 * Math.sin(i / 7), rms: i % 25 < 12 ? 0.06 : 0.01, clock: i })))
  writeFileSync(join(dir, 'lower.tele'), tele)
  writeFileSync(join(dir, 'mix.wav'), wavBytes(8000, 10))
  writeFileSync(join(dir, 'show.json'), JSON.stringify({
    title: 'E2E show', audio: 'mix.wav', bpm: BPM,
    voices: [
      { name: 'Lower', tele: 'lower.tele', melody: 'lower.melody.json' },
      { name: 'Upper', melody: 'upper.melody.json' },
    ],
  }))
  writeFileSync(join(dir, 'lower.melody.json'), JSON.stringify({
    bpm: BPM, t0: 0.3, lyrics: 'do re mi fa',
    notes: [[60, 1], [62, 1], [64, 1], [65, 1]],
    syllables: [{ text: 'do', wordEnd: true }, { text: 're', wordEnd: true }, { text: 'mi', wordEnd: true }, { text: 'fa', wordEnd: true }],
  }))
  writeFileSync(join(dir, 'upper.melody.json'), JSON.stringify({
    bpm: BPM, t0: 0.3, lyrics: 'so la',
    notes: [[67, 2], [69, 2]],
    syllables: [{ text: 'so', wordEnd: true }, { text: 'la', wordEnd: true }],
  }))
  return dir
}

async function importShow(page: import('@playwright/test').Page, dir: string): Promise<void> {
  await openSongsPanel(page)
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: /duet show/i }).click()
  const fc = await chooser
  await fc.setFiles(dir)
}

test('a show folder becomes a song with synced syllables, and seeking keeps them aligned', async ({ page }) => {
  test.setTimeout(120_000)
  const dir = makeShow(mkdtempSync(join(tmpdir(), 'show-')))
  await openStudio(page)
  await importShow(page, dir)
  await expect(page.locator('[data-track="clip.panel.show"]')).toBeVisible({ timeout: 15_000 })
  const state = await page.evaluate(() => ({
    bpm: (window as unknown as { __tracksApp: { project: { bpm: number } } }).__tracksApp.project.bpm,
    tracks: (window as unknown as { __tracksApp: { project: { tracks: { kind: string; name: string }[] } } }).__tracksApp.project.tracks.map(t => `${t.kind}:${t.name}`),
  }))
  expect(state.bpm).toBe(BPM)
  expect(state.tracks).toEqual(['synth:Bass', 'synth:Keys', 'synth:Lead', 'synth:Pad', 'voice:Lower', 'voice:Upper', 'audio:E2E show'])
  await page.locator('[data-track="clip.panel.show"]').click()
  await expect(page.locator('.duet-head')).toHaveCount(2)
  // the Record video button and the head cards start where the hint's text starts, not at the panel's edge
  const lefts = await page.evaluate(() => {
    const hint = document.querySelector('.duet-hint')!
    const text = hint.getBoundingClientRect().left + parseFloat(getComputedStyle(hint).paddingLeft)
    const left = (sel: string) => document.querySelector(sel)!.getBoundingClientRect().left
    return { text, button: left('.duet-record-bar .seg-btn'), head: left('.duet-head') }
  })
  expect(Math.abs(lefts.button - lefts.text)).toBeLessThan(1)
  expect(Math.abs(lefts.head - lefts.text)).toBeLessThan(1)
  const syllables = page.locator('.duet-head-syllable')
  // Spans start at t0 = 0.3 s: note i sounds from 0.3 + i*0.6 s to 0.3 + (i+1)*0.6 s, so beats
  // 2, 3 and 4 land inside re/mi/fa (Lower) — three seek points, each checked the moment the
  // transport lands, which is exactly the offset sync the row asks for.
  for (const [beat, lower, upper] of [[2, 're', 'so'], [3, 'mi', 'la'], [4, 'fa', 'la']] as const) {
    await page.evaluate(b => { (window as unknown as { __tracksApp: { transport: { setPosition(n: number): void } } }).__tracksApp.transport.setPosition(b) }, beat)
    await expect(syllables.nth(0)).toHaveText(lower, { timeout: 5_000 })
    await expect(syllables.nth(1)).toHaveText(upper)
  }
})

test('the Show panel records a 9:16 video with audio, and Cancel leaves no file', async ({ page }) => {
  test.setTimeout(180_000)
  const dir = makeShow(mkdtempSync(join(tmpdir(), 'show-')))
  await openStudio(page)
  await importShow(page, dir)
  await expect(page.locator('[data-track="clip.panel.show"]')).toBeVisible({ timeout: 15_000 })
  await page.locator('[data-track="clip.panel.show"]').click()
  await expect(page.locator('.duet-head')).toHaveCount(2)
  // cancel first: a second of recording, then Cancel — no download may arrive
  await page.locator('[data-track="clip.show_record"]').click()
  await expect(page.locator('[data-track="clip.show_cancel"]')).toBeVisible()
  await page.waitForTimeout(1_200)
  let cancelled = false
  const none = page.waitForEvent('download', { timeout: 3_000 }).then(() => { cancelled = true }).catch(() => {})
  await page.locator('[data-track="clip.show_cancel"]').click()
  await none
  expect(cancelled).toBe(false)
  await expect(page.locator('[data-track="clip.show_record"]')).toBeVisible()
  // then a real take: record, let it sing for a moment, save
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    (async () => {
      await page.locator('[data-track="clip.show_record"]').click()
      await page.waitForTimeout(2_600)
      await page.locator('[data-track="clip.show_save"]').click()
    })(),
  ])
  expect(download.suggestedFilename()).toMatch(/-show\.(webm|mp4)$/)
  const out = join(mkdtempSync(join(tmpdir(), 'vid-')), download.suggestedFilename())
  await download.saveAs(out)
  const probe = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=width,height,codec_type,duration', '-show_entries', 'format=duration', '-of', 'json', out]).toString()
  const info = JSON.parse(probe)
  const video = info.streams.find((s: { codec_type: string }) => s.codec_type === 'video')
  const audio = info.streams.find((s: { codec_type: string }) => s.codec_type === 'audio')
  expect([video.width, video.height]).toEqual([720, 1280])
  expect(Math.abs(video.width / video.height - 9 / 16)).toBeLessThan(0.01)
  expect(audio).toBeTruthy()
  // a MediaRecorder webm often carries no duration in its header: read the streams'
  // durations, and fall back to a remux, which computes one
  let duration = Math.max(...info.streams.map((s: { duration?: string }) => parseFloat(s.duration ?? '')).filter(Number.isFinite))
  if (!Number.isFinite(duration)) {
    const remuxed = out.replace(/\.\w+$/, '-probed.mkv')
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', out, '-c', 'copy', remuxed])
    duration = parseFloat(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', remuxed]).toString())
  }
  expect(duration).toBeGreaterThan(1)
})

test('a broken show folder gives a plain message, not a crash', async ({ page }) => {
  test.setTimeout(60_000)
  const dir = mkdtempSync(join(tmpdir(), 'badshow-'))
  writeFileSync(join(dir, 'show.json'), '{"title":"broken","audio":"x","voices":[]}')
  writeFileSync(join(dir, 'x'), wavBytes(8000, 1))
  await openStudio(page)
  const before = await page.evaluate(() => (window as unknown as { __tracksApp: { project: { name: string } } }).__tracksApp.project.name)
  const dialogs: string[] = []
  page.on('dialog', d => { dialogs.push(d.message()); void d.accept() })
  await importShow(page, dir)
  await expect.poll(() => dialogs.length).toBeGreaterThan(0)
  expect(dialogs[0]).toMatch(/voices/)
  // the broken folder left the open song alone, and no Show tab appeared
  expect(await page.locator('[data-track="clip.panel.show"]')).toHaveCount(0)
  expect(await page.evaluate(() => (window as unknown as { __tracksApp: { project: { name: string } } }).__tracksApp.project.name)).toBe(before)
})
