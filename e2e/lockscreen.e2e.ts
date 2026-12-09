import { expect, openStudio, test, TRACKS_URL } from './fixtures'
import { songToHash } from '../src/daw/share-link'
import { emptySong } from '../src/daw/templates'
import { defaultProject } from '../src/daw/project'

// Lock-screen and headphone controls: the song's name reaches the OS once it plays, the play/pause/stop
// keys drive the real transport (state read back, never assumed), the screen wake lock is held while a
// song runs and asked for again when the tab returns, and a browser without the APIs stays quiet.

interface Probe {
  handlers: Record<string, () => void>
  locks: { type: string; sentinel: { released: boolean; release(): Promise<void> } }[]
  events: { n: string; p?: Record<string, unknown> }[]
  media: { started: number; stopped: number }
  positions: { duration: number; playbackRate: number; position: number }[]
}

type Win = Window & { __lockProbe: Probe; __tracksApp: { transport: { playing: boolean; positionBeat(): number } }; __tracksPlayer: { state: string } }

/** Consent allowed (so the media_key / wake_lock counts send), the registered media-key handlers
 *  captured, the wake lock replaced by a deterministic fake the test can release, and zaraz spied. */
function probe(context: import('@playwright/test').BrowserContext): Promise<void> {
  return context.addInitScript(() => {
    try {
      localStorage.setItem('jfound_cookie_consent', JSON.stringify({ v: 2, essential: true, analytics: true, savedAt: new Date().toISOString() }))
      localStorage.setItem('tracks.welcome.v1', '9')
    } catch { /* storage unavailable */ }
    const probe: Probe = { handlers: {}, locks: [], events: [], media: { started: 0, stopped: 0 }, positions: [] }
    ;(window as unknown as Win).__lockProbe = probe
    // the silent element that makes iOS show lock-screen controls: watched, not heard
    const mediaPlay = HTMLMediaElement.prototype.play
    const mediaPause = HTMLMediaElement.prototype.pause
    HTMLMediaElement.prototype.play = function (...args: Parameters<typeof mediaPlay>) { probe.media.started++; return mediaPlay.apply(this, args) }
    HTMLMediaElement.prototype.pause = function (...args: Parameters<typeof mediaPause>) { probe.media.stopped++; return mediaPause.apply(this, args) }
    ;(window as unknown as { zaraz: unknown }).zaraz = { track: (n: string, p?: Record<string, unknown>) => probe.events.push({ n, p }), consent: { APIReady: true } }
    const proto = Navigator.prototype
    const real = Object.getOwnPropertyDescriptor(proto, 'mediaSession')
    if (real?.get) {
      Object.defineProperty(proto, 'mediaSession', {
        configurable: true,
        get() {
          const session = real.get!.call(navigator)
          if (session && !(session as { __captured?: boolean }).__captured) {
            ;(session as { __captured?: boolean }).__captured = true
            const orig = session.setActionHandler.bind(session)
            session.setActionHandler = (action: string, handler: (() => void) | null) => {
              if (handler) probe.handlers[action] = handler
              else delete probe.handlers[action]
              return orig(action as never, handler as never)
            }
            if (typeof session.setPositionState === 'function') {
              const origPos = session.setPositionState.bind(session)
              session.setPositionState = (state: { duration: number; playbackRate: number; position: number }) => {
                probe.positions.push({ duration: state.duration, playbackRate: state.playbackRate, position: state.position })
                return origPos(state)
              }
            }
          }
          return session
        },
      })
    }
    const fakeLock = {
      request(type: string) {
        const listeners: (() => void)[] = []
        const sentinel = {
          released: false,
          release() {
            if (sentinel.released) return Promise.resolve()
            sentinel.released = true
            for (const fn of listeners) fn()
            return Promise.resolve()
          },
          addEventListener(_type: string, fn: () => void) { listeners.push(fn) },
        }
        probe.locks.push({ type, sentinel })
        return Promise.resolve(sentinel)
      },
    }
    Object.defineProperty(proto, 'wakeLock', { configurable: true, get: () => fakeLock })
  })
}

/** The same probe, but with both APIs absent — the studio must play on without a word. */
function noApis(context: import('@playwright/test').BrowserContext): Promise<void> {
  return context.addInitScript(() => {
    try {
      localStorage.setItem('jfound_cookie_consent', JSON.stringify({ v: 2, essential: true, analytics: false, savedAt: new Date().toISOString() }))
      localStorage.setItem('tracks.welcome.v1', '9')
    } catch { /* storage unavailable */ }
    Object.defineProperty(Navigator.prototype, 'mediaSession', { configurable: true, get: () => undefined })
    Object.defineProperty(Navigator.prototype, 'wakeLock', { configurable: true, get: () => undefined })
  })
}

const playerState = (page: import('@playwright/test').Page): Promise<string> =>
  page.evaluate(() => (window as unknown as Win).__tracksPlayer?.state ?? 'not loaded yet')

const studioPlaying = (page: import('@playwright/test').Page): Promise<boolean> =>
  page.evaluate(() => (window as unknown as Win).__tracksApp.transport.playing)

const studioBeat = (page: import('@playwright/test').Page): Promise<number> =>
  page.evaluate(() => (window as unknown as Win).__tracksApp.transport.positionBeat())

/** Press a headphone / lock-screen key: run the very handler the browser received. */
const key = (page: import('@playwright/test').Page, action: string): Promise<void> =>
  page.evaluate(a => (window as unknown as Win).__lockProbe.handlers[a]!(), action)

const mediaState = (page: import('@playwright/test').Page): Promise<{ title: string | null; state: string | null }> =>
  page.evaluate(() => {
    const ms = navigator.mediaSession
    return { title: ms?.metadata?.title ?? null, state: ms?.playbackState ?? null }
  })

const locks = (page: import('@playwright/test').Page): Promise<{ type: string; released: boolean }[]> =>
  page.evaluate(() => (window as unknown as Win).__lockProbe.locks.map(l => ({ type: l.type, released: l.sentinel.released })))

const events = (page: import('@playwright/test').Page): Promise<{ n: string; p?: Record<string, unknown> }[]> =>
  page.evaluate(() => (window as unknown as Win).__lockProbe.events)

const mediaCounts = (page: import('@playwright/test').Page): Promise<{ started: number; stopped: number }> =>
  page.evaluate(() => (window as unknown as Win).__lockProbe.media)

const positions = (page: import('@playwright/test').Page): Promise<{ duration: number; playbackRate: number; position: number }[]> =>
  page.evaluate(() => (window as unknown as Win).__lockProbe.positions)

test('lock screen follows the studio transport, and its keys drive it back', async ({ page, context }, testInfo) => {
  test.skip(test.info().project.name.includes('phone'), 'phones get the song player, not the studio')
  await probe(context)
  await openStudio(page)
  expect(await page.evaluate(() => Object.keys((window as unknown as Win).__lockProbe.handlers).sort())).toEqual(['pause', 'play', 'stop'])

  await page.locator('.transport-play').click()
  await expect.poll(() => studioPlaying(page)).toBe(true)
  const shown = (await page.locator('.song-name').textContent())!.trim()
  expect(shown).not.toBe('')
  await expect.poll(() => mediaState(page)).toEqual({ title: shown, state: 'playing' })
  await testInfo.attach('studio-playing', { body: await page.screenshot(), contentType: 'image/png' })
  expect(await locks(page)).toEqual([{ type: 'screen', released: false }])
  expect((await mediaCounts(page)).started).toBe(1) // the silent element iOS needs is rolling

  await key(page, 'pause')
  await expect.poll(() => studioPlaying(page)).toBe(false)
  expect((await mediaCounts(page)).stopped).toBeGreaterThanOrEqual(1) // and it stops with the song (a late start may be killed once more)
  await expect.poll(() => mediaState(page)).toEqual({ title: shown, state: 'paused' })
  expect(await locks(page)).toEqual([{ type: 'screen', released: true }]) // stopped: the lock went back

  await key(page, 'play')
  await expect.poll(() => studioPlaying(page)).toBe(true)
  await key(page, 'play') // a second play key never toggles the song off
  expect(await studioPlaying(page)).toBe(true)
  expect(await locks(page)).toEqual([{ type: 'screen', released: true }, { type: 'screen', released: false }])

  // the transport anchors slightly ahead, so the playhead can read negative
  // for a moment (longer under load): wait for it to actually move
  await expect.poll(() => studioBeat(page), { timeout: 10_000 }).toBeGreaterThan(0)
  await key(page, 'stop')
  await expect.poll(() => studioPlaying(page)).toBe(false)
  expect(await studioBeat(page)).toBe(0) // stop rewinds, pause did not
  if (test.info().project.name.startsWith('chromium')) {
    await expect.poll(() => mediaState(page), { timeout: 30_000 }).toEqual({ title: shown, state: 'paused' })
  }

  const keys = await events(page)
  expect(keys.filter(e => e.n === 'media_key').map(e => e.p?.action)).toEqual(['pause', 'play', 'play', 'stop'])
  expect(keys).toContainEqual({ n: 'wake_lock', p: { ok: 1 } })
})

test('a lock lost while the tab was away is asked for again on return', async ({ page, context }) => {
  test.skip(test.info().project.name.includes('phone'), 'phones get the song player, not the studio')
  await probe(context)
  await openStudio(page)
  await page.locator('.transport-play').click()
  await expect.poll(() => studioPlaying(page)).toBe(true)
  expect(await locks(page)).toHaveLength(1)

  // the browser hides the tab and takes the lock back: no re-request while away
  await page.evaluate(() => Object.defineProperty(Document.prototype, 'visibilityState', { configurable: true, get: () => 'hidden' }))
  await page.evaluate(() => (window as unknown as Win).__lockProbe.locks[0].sentinel.release())
  await page.waitForTimeout(100)
  expect(await locks(page)).toEqual([{ type: 'screen', released: true }])

  // back at the front: the lock is asked for again, playback never stopped
  await page.evaluate(() => Object.defineProperty(Document.prototype, 'visibilityState', { configurable: true, get: () => 'visible' }))
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await expect.poll(() => locks(page)).toEqual([{ type: 'screen', released: true }, { type: 'screen', released: false }])
  expect(await studioPlaying(page)).toBe(true)
})

test('a browser without the APIs plays on without a word', async ({ page, context, diag }) => {
  test.skip(test.info().project.name.includes('phone'), 'phones get the song player, not the studio')
  await noApis(context)
  await openStudio(page)
  await page.locator('.transport-play').click()
  await expect.poll(() => studioPlaying(page)).toBe(true)
  await page.locator('.transport-play').click()
  await expect.poll(() => studioPlaying(page)).toBe(false)
  expect(await page.evaluate(() => navigator.mediaSession)).toBeUndefined()
  expect(diag.consoleErrors).toEqual([])
  expect(diag.pageErrors).toEqual([])
})

/** A shared song opened on whatever surface this project gives (phone runs get
 *  the player card; desktops the same player with remix actions). The song
 *  carries a real melody: an empty one renders to a ~50 ms buffer, and its
 *  instant auto-end races every later assertion under load. */
async function openSharedSong(page: import('@playwright/test').Page, name: string): Promise<void> {
  const song = emptySong()
  song.name = name
  const base = defaultProject()
  song.tracks = [base.tracks[0]]
  song.tracks[0].clips = [{
    id: 'probe',
    start: 0,
    length: 16,
    notes: [
      { start: 0, dur: 2, pitch: 72, vel: 0.9 },
      { start: 2, dur: 2, pitch: 76, vel: 0.9 },
      { start: 4, dur: 2, pitch: 79, vel: 0.9 },
      { start: 6, dur: 2, pitch: 84, vel: 0.9 },
    ],
  }]
  await page.goto(TRACKS_URL + '/studio' + (await songToHash(song)))
  await expect.poll(() => playerState(page), { timeout: 30_000 }).toBe('ready')
}

test('a shared song tells its name and takes the keys too', async ({ page, context }) => {
  await probe(context)
  await openSharedSong(page, 'Pocket demo')

  await expect.poll(() => mediaState(page)).toEqual({ title: 'Pocket demo', state: 'paused' })
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  await expect.poll(() => playerState(page)).toBe('playing')
  await expect.poll(() => mediaState(page)).toEqual({ title: 'Pocket demo', state: 'playing' })
  expect(await locks(page)).toEqual([{ type: 'screen', released: false }])
  expect((await mediaCounts(page)).started).toBe(1)
  await expect.poll(() => positions(page)).toContainEqual(expect.objectContaining({ duration: expect.any(Number) }))

  await key(page, 'pause')
  await expect.poll(() => playerState(page)).toBe('ready')
  await expect.poll(() => mediaState(page), { timeout: 30_000 }).toEqual({ title: 'Pocket demo', state: 'paused' })
  expect(await locks(page)).toEqual([{ type: 'screen', released: true }])
  const keys = await events(page)
  expect(keys).toContainEqual({ n: 'media_key', p: { action: 'pause' } })
})

test('the play key starts a shared song (the phone path runs this too)', async ({ page, context }) => {
  await probe(context)
  await openSharedSong(page, 'Key start song')
  await expect.poll(() => mediaState(page)).toEqual({ title: 'Key start song', state: 'paused' })

  await key(page, 'play')
  await expect.poll(() => playerState(page)).toBe('playing')
  await expect.poll(() => mediaState(page)).toEqual({ title: 'Key start song', state: 'playing' })
  expect(await locks(page)).toEqual([{ type: 'screen', released: false }])

  await key(page, 'pause')
  await expect.poll(() => playerState(page)).toBe('ready')
  await expect.poll(() => mediaState(page), { timeout: 30_000 }).toEqual({ title: 'Key start song', state: 'paused' })
})

test('after the pause key, the play key wakes the song and time moves again', async ({ page, context }) => {
  await probe(context)
  await openSharedSong(page, 'Key replay song')

  const progress = (): Promise<number> => page.evaluate(() => (document.querySelector('progress') as HTMLProgressElement | null)?.value ?? -1)
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  await expect.poll(() => playerState(page)).toBe('playing')
  await expect.poll(() => progress()).toBeGreaterThan(0.02) // the song's clock is running
  const before = await progress()

  // the pause key stops the song and sleeps its audio context; the play key
  // must wake that same context — a sleep that outlives the stop would leave
  // the replay silent with its scrubber pinned at the top
  await key(page, 'pause')
  await expect.poll(() => playerState(page)).toBe('ready')
  await key(page, 'play')
  await expect.poll(() => playerState(page)).toBe('playing')
  await expect.poll(() => progress(), { timeout: 10_000 }).toBeGreaterThan(before)
})

test('a browser without the APIs plays a shared song without a word', async ({ page, context, diag }) => {
  await noApis(context)
  await openSharedSong(page, 'Quiet browser song')
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  await expect.poll(() => playerState(page)).toBe('playing')
  await page.getByRole('button', { name: 'Stop', exact: true }).click()
  await expect.poll(() => playerState(page)).toBe('ready')
  expect(await page.evaluate(() => navigator.mediaSession)).toBeUndefined()
  expect(diag.consoleErrors).toEqual([])
  expect(diag.pageErrors).toEqual([])
})
