import { test as base, expect, type Page } from '@playwright/test'
import { watchHangs } from './hang-watch'

export const TRACKS_URL = (process.env.TRACKS_URL ?? 'http://localhost:8787').replace(/\/+$/, '')
export const SYNTH_URL = (process.env.SYNTH_URL ?? 'http://localhost:8788').replace(/\/+$/, '')

const FIRST_PARTY = new Set([new URL(TRACKS_URL).origin, new URL(SYNTH_URL).origin])

/**
 * A network-level failure for THIRD-PARTY URLs: on the live site the edge
 * injects Cloudflare's beacon (whose integrity attribute the isolation stub's
 * empty body cannot satisfy) and analytics XHRs get CORS-blocked by the same
 * stub — harness artifacts, not the app. Every URL named in the message must
 * be third-party for the message to be dropped; app-origin failures count.
 */
// the app's own bundle ships no integrity attributes, so webkit's bare
// integrity-mismatch TypeError can only be the edge-injected beacon's
const isBeaconIntegrityError = (text: string): boolean => /integrity mismatch/i.test(text)

const isThirdPartyResourceFailure = (text: string, location?: string): boolean => {
  if (isBeaconIntegrityError(text)) return true
  if (!/(Failed to (load resource|find a valid digest)|hashes in the integrity attribute|has been blocked by CORS policy|Cannot load script)/.test(text)) return false
  // the failing target is the first URL in the message ("at 'URL'", "resource
  // 'URL'"); later URLs are the requesting page's own origin. Plain load
  // failures name no URL in the text at all — that one lives in the message's
  // own location (the resource), so fall back to it.
  const target = text.match(/https?:\/\/[^\s'”')]+/)?.[0]?.replace(/[.,;:]+$/, '') ?? location
  try {
    return target !== undefined && !FIRST_PARTY.has(new URL(target).origin)
  } catch {
    return false
  }
}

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
  hangWatch: void
}

export const test = base.extend<Fixtures>({
  hangWatch: [watchHangs, { auto: true }],

  // Consent and the first-visit tip are preset once per browser context, so
  // every page a test opens is covered.
  context: async ({ context }, use) => {
    await context.addInitScript(() => {
      // Cloudflare's edge injects its beacon with an integrity attribute on the
      // live site; the isolation stub's empty body cannot satisfy it, and the
      // SRI failure (plus webkit's companion TypeError) is not the app's. The
      // app's own bundle ships no integrity attributes, so stripping them is a
      // no-op for everything the site itself serves.
      const strip = (): void => { document.querySelectorAll('script[integrity]').forEach(el => el.removeAttribute('integrity')) }
      const startObserver = (): void => {
        if (!document.documentElement) return
        new MutationObserver(strip).observe(document.documentElement, { childList: true, subtree: true })
        strip()
      }
      startObserver()
      if (!document.documentElement) document.addEventListener('DOMContentLoaded', startObserver, { once: true })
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
        if (m.type() === 'error' && !isThirdPartyResourceFailure(m.text(), m.location()?.url)) diag.consoleErrors.push(`${m.text()} (${m.location().url})`)
      })
      // only the beacon's own TypeError is dropped (webkit on the live site); every other page error counts
      page.on('pageerror', e => { if (!isBeaconIntegrityError(String(e))) diag.pageErrors.push(String(e)) })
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

/**
 * Route-stub every third-party request to an empty 200 for a context the test
 * creates itself (the fixtures wire this only into their own context). Without
 * it, a page on the LIVE site loads its analytics and ad hosts, which not
 * every machine can resolve — and those fetch failures are not the app's.
 */
export async function stubThirdParty(context: import('@playwright/test').BrowserContext): Promise<void> {
  const firstParty = new Set([new URL(TRACKS_URL).origin, new URL(SYNTH_URL).origin])
  await context.addInitScript(() => {
    const strip = (): void => { document.querySelectorAll('script[integrity]').forEach(el => el.removeAttribute('integrity')) }
    const startObserver = (): void => {
      if (!document.documentElement) return
      new MutationObserver(strip).observe(document.documentElement, { childList: true, subtree: true })
      strip()
    }
    startObserver()
    if (!document.documentElement) document.addEventListener('DOMContentLoaded', startObserver, { once: true })
  })
  await context.route(
    url => (url.protocol === 'http:' || url.protocol === 'https:') && !firstParty.has(url.origin),
    route => {
      const req = route.request()
      const type = req.resourceType()
      const headers = { 'access-control-allow-origin': '*', 'cache-control': 'no-store' }
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
      if (type === 'script') return route.fulfill({ status: 200, headers, contentType: 'application/javascript', body: '' })
      if (type === 'stylesheet') return route.fulfill({ status: 200, headers, contentType: 'text/css', body: '' })
      if (type === 'image') return route.fulfill({ status: 200, headers, contentType: 'image/gif', body: GIF })
      return route.fulfill({ status: 200, headers, contentType: 'text/plain', body: '' })
    },
  )
}

export { expect }

interface AppShape {
  project: { name: string; bpm: number; tracks: { name: string; clips: { notes?: unknown[] }[] }[] }
  transport: { playing: boolean; positionBeat(): number }
}

/** Open the studio, wait until the app is booted, and unlock audio the way a visitor does. */
export async function openStudio(page: Page, path = '/studio'): Promise<void> {
  const errors: string[] = []
  bootErrors.set(page, errors)
  page.on('pageerror', e => errors.push(String(e)))
  await page.goto(TRACKS_URL + path)
  await waitForStudio(page)
}

// page errors seen while openStudio loaded the page, so a boot that never finishes can say why
const bootErrors = new WeakMap<Page, string[]>()

export async function waitForStudio(page: Page): Promise<void> {
  // a loaded CI runner can take well past the 10s default to boot the studio
  // once; the bar is "the studio appears", not "within 10 seconds"
  await expect(page.locator('.transport-bar')).toBeVisible({ timeout: 30_000 })
  // the app hook is set in the same pass that draws the toolbar, so it should already be there.
  // Check on a timer rather than on animation frames, and if it never comes, fail with what the
  // page knew instead of running out the whole test timeout with no reason
  try {
    await page.waitForFunction(() => Boolean((window as unknown as { __tracksApp?: unknown }).__tracksApp), undefined, { polling: 250, timeout: 60_000 })
  } catch (e) {
    const state = await page.evaluate(() => ({ url: location.href, readyState: document.readyState, hidden: document.hidden }))
      .catch(err => String(err))
    const errors = bootErrors.get(page) ?? ['(page opened outside openStudio: errors not recorded)']
    throw new Error(`the studio drew its toolbar but never finished booting. page: ${JSON.stringify(state)}. page errors: ${JSON.stringify(errors)}. ${String(e)}`)
  }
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
  page.on('console', m => { if (m.type() === 'error' && !isThirdPartyResourceFailure(m.text(), m.location()?.url)) errors.push(m.text()) })
  // webkit also surfaces the beacon's integrity failure as an uncaught
  // TypeError; the same artifact rule applies
  page.on('pageerror', e => { if (!isThirdPartyResourceFailure(String(e))) errors.push(String(e)) })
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
