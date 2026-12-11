import { fileURLToPath } from 'node:url'
import { expect, test, TRACKS_URL, PHONE, tapOutput, waitAudible, watchConsole } from './fixtures'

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
  await enginePage.getByRole('button', { name: /^play$/i }).click()
}

for (const [engine, project] of [['chromium', 'chromium-1280'], ['firefox', 'firefox-live'], ['webkit', 'webkit-live']] as const) {
  test(`a saved song with an opus recording opens and plays on a ${engine} phone`, async ({ browser, browserName }) => {
    test.skip(browserName !== engine || test.info().project.name !== project, `this leg runs only in the ${project} project`)
    test.setTimeout(120_000)
    const phone = await browser.newContext(PHONE)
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
