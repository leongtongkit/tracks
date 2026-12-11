import { test as base, expect, type Page } from '@playwright/test'

export const TRACKS_URL = (process.env.TRACKS_URL ?? 'http://localhost:8787').replace(/\/+$/, '')
export const SYNTH_URL = (process.env.SYNTH_URL ?? 'http://localhost:8788').replace(/\/+$/, '')

const FIRST_PARTY = new Set([new URL(TRACKS_URL).origin, new URL(SYNTH_URL).origin])

// 1x1 transparent GIF, so a stubbed image request still decodes
const GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64')

export interface Diagnostics {
  /** console messages of type "error" */
  consoleErrors: string[]
  /** uncaught exceptions */
  pageErrors: string[]
  /** every request whose origin is not the site under test (all answered with an empty 200) */
  thirdParty: string[]
}

interface Fixtures {
  diag: Diagnostics
}

export const test = base.extend<Fixtures>({
  // Consent and the first-visit tip are preset once per browser context, so
  // every page a test opens is covered.
  context: async ({ context }, use) => {
    await context.addInitScript(() => {
      try {
        // "decline" is a stored choice, so the privacy panel never covers a control
        if (!localStorage.getItem('jfound_cookie_consent')) {
          localStorage.setItem(
            'jfound_cookie_consent',
            JSON.stringify({ v: 2, essential: true, analytics: false, savedAt: new Date().toISOString() }),
          )
        }
        localStorage.setItem('tracks.tip.v1', 'dismissed')
      } catch { /* storage unavailable */ }
      // Headless chromium ships the File System Access API but its picker
      // rejects with AbortError — the same name as a person cancelling — so
      // Save would silently do nothing instead of downloading. Tests see the
      // Safari/Firefox download path by default; the keep-writing picker path
      // has its own FakeHandle tests (phone-song-file) that redefine this.
      Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, writable: true, value: undefined })
    })
    await use(context)
  },

  // Third-party isolation: every request outside the site under test is
  // answered with an empty 200 (never aborted, which would log console errors)
  // and recorded, so the live analytics and ad hosts are never reached.
  diag: async ({ context }, use) => {
    const diag: Diagnostics = { consoleErrors: [], pageErrors: [], thirdParty: [] }

    await context.route(
      url => (url.protocol === 'http:' || url.protocol === 'https:') && !FIRST_PARTY.has(url.origin),
      route => {
        const req = route.request()
        diag.thirdParty.push(req.url())
        const type = req.resourceType()
        const headers = { 'access-control-allow-origin': '*', 'cache-control': 'no-store' }
        if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
        if (type === 'script') return route.fulfill({ status: 200, headers, contentType: 'application/javascript', body: '' })
        if (type === 'stylesheet') return route.fulfill({ status: 200, headers, contentType: 'text/css', body: '' })
        if (type === 'image') return route.fulfill({ status: 200, headers, contentType: 'image/gif', body: GIF })
        return route.fulfill({ status: 200, headers, contentType: 'text/plain', body: '' })
      },
    )

    const watch = (page: Page): void => {
      page.on('console', m => {
        if (m.type() === 'error') diag.consoleErrors.push(`${m.text()} (${m.location().url})`)
      })
      page.on('pageerror', e => diag.pageErrors.push(String(e)))
    }
    context.pages().forEach(watch)
    context.on('page', watch)
    await use(diag)
  },

  // every test gets isolation and diagnostics wired before its page navigates
  page: async ({ page, diag }, use) => {
    void diag
    await use(page)
  },
})

export { expect }

interface AppShape {
  project: { name: string; bpm: number; tracks: { name: string; clips: { notes?: unknown[] }[] }[] }
  transport: { playing: boolean; positionBeat(): number }
}

/** Open the studio, wait until the app is booted, and unlock audio the way a visitor does. */
export async function openStudio(page: Page, path = '/studio'): Promise<void> {
  await page.goto(TRACKS_URL + path)
  await waitForStudio(page)
}

export async function waitForStudio(page: Page): Promise<void> {
  // a loaded CI runner can take well past the 10s default to boot the studio
  // once; the bar is "the studio appears", not "within 10 seconds"
  await expect(page.locator('.transport-bar')).toBeVisible({ timeout: 30_000 })
  await page.waitForFunction(() => Boolean((window as unknown as { __tracksApp?: unknown }).__tracksApp))
  const scrim = page.locator('#scrim')
  if (await scrim.isVisible()) {
    await scrim.click({ position: { x: 5, y: 5 } })
    await expect(scrim).toBeHidden()
  }
}

/** Phone-context presets the song-file pages are driven at. */
export const PHONE = { viewport: { width: 390, height: 844 }, screen: { width: 390, height: 844 }, hasTouch: true, isMobile: true }

/**
 * Tap the page's audio output (an analyser patched onto every connection to
 * the destination) so a test can READ that sound came out, not assume it.
 * Returns the rms-max reader; `waitAudible` below is the polling form.
 */
export function tapOutput(page: Page): Promise<void> {
  return page.addInitScript(() => {
    const w = window as unknown as { __win: [number, number][], __out: AnalyserNode | null, __rms: (sinceMs: number) => number }
    w.__win = []; w.__out = null
    const connect = AudioNode.prototype.connect
    AudioNode.prototype.connect = function (this: AudioNode, node: AudioNode, ...rest: unknown[]) {
      try {
        if (node instanceof AudioDestinationNode) {
          if (!w.__out) { w.__out = this.context.createAnalyser(); w.__out.fftSize = 2048 }
          connect.call(this, w.__out)
        }
      } catch { /* tap only */ }
      return connect.call(this, node, ...(rest as []))
    }
    setInterval(() => {
      const an = w.__out
      if (an) {
        const b = new Float32Array(an.fftSize); an.getFloatTimeDomainData(b)
        let s = 0; for (const v of b) s += v * v
        w.__win.push([Date.now(), Math.sqrt(s / b.length)])
        if (w.__win.length > 2400) w.__win.splice(0, w.__win.length - 2400)
      }
    }, 25)
    w.__rms = (sinceMs: number) => {
      const cut = Date.now() - sinceMs
      let max = 0
      for (const [t, v] of w.__win) if (t >= cut) max = Math.max(max, v)
      return max
    }
  })
}

/** True when the tapped output rang above the floor within `ms`. */
export async function waitAudible(page: Page, ms = 15_000): Promise<boolean> {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (await page.evaluate(() => (window as unknown as { __rms?: (s: number) => number }).__rms?.(2000) ?? 0) > 0.003) return true
    await page.waitForTimeout(250)
  }
  return false
}

/**
 * Console/page-error collector for pages driven OUTSIDE the fixtures' watched
 * context (own engines, own contexts).
 */
export function watchConsole(page: Page): string[] {
  const errors: string[] = []
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
  page.on('pageerror', e => errors.push(String(e)))
  return errors
}

/** Snapshot of the open song, read from app state. */
export interface SongState {
  name: string
  bpm: number
  tracks: string[]
  noteCount: number
}

export async function songState(page: Page): Promise<SongState> {
  return page.evaluate(() => {
    const app = (window as unknown as { __tracksApp: AppShape }).__tracksApp
    const p = app.project
    return {
      name: p.name,
      bpm: p.bpm,
      tracks: p.tracks.map(t => t.name),
      noteCount: p.tracks.reduce((n, t) => n + t.clips.reduce((m, c) => m + (c.notes?.length ?? 0), 0), 0),
    }
  })
}

export async function transportState(page: Page): Promise<{ playing: boolean; beat: number }> {
  return page.evaluate(() => {
    const t = (window as unknown as { __tracksApp: AppShape }).__tracksApp.transport
    return { playing: t.playing, beat: t.positionBeat() }
  })
}

/** Open the Songs panel from the file bar and return its dialog. */
export async function openSongsPanel(page: Page) {
  await page.getByRole('button', { name: 'Songs', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Songs' })
  await expect(dialog).toBeVisible()
  return dialog
}
