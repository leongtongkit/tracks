// Studio usage counts for Google Analytics (GA4 through Cloudflare Zaraz).
// Only which features get used is counted, never song content. Nothing is
// sent unless the visitor chose Allow in the privacy notice: until they
// choose, events wait in memory; on Decline they are dropped.

import type { Project } from './project'

const CONSENT_KEY = 'jfound_cookie_consent' // written by public/consent.js
const CONSENT_EVENT = 'jfound:consent' // consent.js fires this in the tab that chose
const MAX_QUEUE = 50
const UI_QUEUE = 30
const UI_EVENTS = new Set(['ui_click', 'feature_use', 'ui_cap_reached'])
const RETRY_MS = 500
const MAX_RETRIES = 120 // give Zaraz up to a minute to load

export type Props = Record<string, string | number>
export type EcommerceProps = Record<string, string | number | Props[]>
export type Consent = boolean | null // null = not chosen yet

interface ZarazLike {
  track(name: string, props?: Props): unknown
  ecommerce?(name: string, props: EcommerceProps): unknown
  consent?: { APIReady?: boolean }
}

export interface AnalyticsEnv {
  storage: Pick<Storage, 'getItem'>
  zaraz: () => ZarazLike | undefined
  onConsent: (cb: (analytics: boolean) => void) => void
  onZarazReady: (cb: () => void) => void
  later: (cb: () => void, ms: number) => void
}

export function readConsent(storage: Pick<Storage, 'getItem'>): Consent {
  try {
    const p = JSON.parse(storage.getItem(CONSENT_KEY) || 'null')
    return p && typeof p.analytics === 'boolean' ? p.analytics : null
  } catch {
    return null
  }
}

export class Analytics {
  private queue: ({ kind: 'track'; name: string; props?: Props } | { kind: 'ecommerce'; name: string; props: EcommerceProps })[] = []
  private consent: Consent
  private retries = 0
  private retrying = false
  private sentOnce = new Set<string>()

  constructor(private readonly env: AnalyticsEnv) {
    this.consent = readConsent(env.storage)
    env.onConsent(analytics => {
      this.consent = analytics
      // consent.js hands the choice to Zaraz right after this event; send after it
      env.later(() => this.flush(), 300)
    })
    env.onZarazReady(() => env.later(() => this.flush(), 0))
  }

  track(name: string, props?: Props): void {
    if (this.consent === false) return
    // button and feature counts may fill at most UI_QUEUE places while the visitor has not chosen
    // yet, so the named events (first_note, export_audio, ...) always keep room
    const ui = UI_EVENTS.has(name)
    if (this.queue.length < (ui ? UI_QUEUE : MAX_QUEUE)) this.queue.push({ kind: 'track', name, props })
    this.flush()
  }

  ecommerce(name: string, props: EcommerceProps): void {
    if (this.consent === false) return
    if (this.queue.length < MAX_QUEUE) this.queue.push({ kind: 'ecommerce', name, props })
    this.flush()
  }

  // once per page load, e.g. the first note placed. Kept in memory only, so
  // nothing new is stored in the browser for analytics.
  once(name: string, props?: Props): void {
    if (this.sentOnce.has(name)) return
    this.sentOnce.add(name)
    this.track(name, props)
  }

  private flush(): void {
    if (this.consent === false) {
      this.queue = []
      return
    }
    if (this.consent !== true || !this.queue.length) return
    const z = this.env.zaraz()
    // Zaraz defines a placeholder zaraz.track before its consent API exists; an event
    // sent through it then goes out before the visitor's choice reaches Zaraz, and
    // GA4 drops it. So wait for the consent API itself (consent.js hands the choice
    // over the moment it is ready).
    if (!z || typeof z.track !== 'function' || !z.consent?.APIReady) {
      this.retry()
      return
    }
    const pending = this.queue
    this.queue = []
    for (const event of pending) {
      try {
        if (event.kind === 'track') z.track(event.name, event.props)
        else if (typeof z.ecommerce === 'function') z.ecommerce(event.name, event.props)
        else {
          const { order_id, value, currency } = event.props
          const props: Props = {}
          if (typeof order_id === 'string' || typeof order_id === 'number') props.transaction_id = order_id
          if (typeof value === 'string' || typeof value === 'number') props.value = value
          if (typeof currency === 'string' || typeof currency === 'number') props.currency = currency
          z.track(event.name === 'Checkout Started' ? 'begin_checkout' : event.name === 'Order Completed' ? 'purchase' : event.name, props)
        }
      } catch {
        // analytics must never break the studio
      }
    }
  }

  private retry(): void {
    if (this.retrying || this.retries >= MAX_RETRIES) return
    this.retrying = true
    this.retries++
    this.env.later(() => {
      this.retrying = false
      this.flush()
    }, RETRY_MS)
  }
}

// A saved session that is not just the untouched demo song is a song in
// progress. Ids differ on every load, so compare the musical content only.
export function isSongInProgress(saved: Project | null, demo: Project): boolean {
  if (!saved) return false
  const shape = (p: Project): string =>
    JSON.stringify([
      p.name,
      p.bpm,
      p.tracks.map(t => [t.name, t.clips.map(c => [c.start, c.length, !!c.audio, (c.notes ?? []).map(n => [n.start, n.dur, n.pitch])])]),
    ])
  return shape(saved) !== shape(demo)
}

function browserEnv(): AnalyticsEnv {
  const w = window as unknown as { zaraz?: ZarazLike }
  return {
    storage: localStorage,
    zaraz: () => w.zaraz,
    onConsent: cb =>
      window.addEventListener(CONSENT_EVENT, e => {
        const a = (e as CustomEvent<{ analytics?: unknown }>).detail?.analytics
        if (typeof a === 'boolean') cb(a)
      }),
    onZarazReady: cb => document.addEventListener('zarazConsentAPIReady', cb),
    later: (cb, ms) => void setTimeout(cb, ms),
  }
}

let shared: Analytics | null = null
function instance(): Analytics | null {
  if (shared) return shared
  try {
    shared = new Analytics(browserEnv())
  } catch {
    return null
  }
  return shared
}

export function track(name: string, props?: Props): void {
  instance()?.track(name, props)
}

export function trackOnce(name: string, props?: Props): void {
  instance()?.once(name, props)
}

export function ecommerce(name: string, props: EcommerceProps): void {
  instance()?.ecommerce(name, props)
}

export const UI_AREAS = ['toolbar', 'track', 'mixer', 'clip', 'instrument', 'voice', 'sheet', 'help', 'phone', 'feedback', 'settings', 'menu', 'scrim', 'looper'] as const
export const UI_METHODS = ['click', 'key', 'menu', 'drag', 'touch', 'wheel', 'midi'] as const

export function isControlId(s: string): boolean {
  if (typeof s !== 'string' || s.length > 60 || !/^[a-z0-9_]+(?:\.[a-z0-9_]+){1,3}$/.test(s)) return false
  return (UI_AREAS as readonly string[]).includes(s.split('.')[0])
}

export type UiExtra = { control?: string; count?: number }

export class UiTracker {
  private readonly last = new Map<string, number>()
  private count = 0
  private capped = false

  // cap: a busy session sends a few hundred clicks; 600 keeps the month under 20% of the free Zaraz pool
  constructor(private readonly send: (name: string, props: Props) => void, private readonly now: () => number, private readonly cap = 600, private readonly dedupeMs = 1000) {}

  private emit(key: string, name: string, props: Props): void {
    if (this.capped) return
    const time = this.now()
    const previous = this.last.get(key)
    if (previous !== undefined && time - previous < this.dedupeMs) return
    if (this.count >= this.cap) {
      this.capped = true
      this.send('ui_cap_reached', { cap: this.cap })
      return
    }
    this.last.set(key, time)
    this.count++
    this.send(name, props)
  }

  click(control: string, method: string): void {
    if (!isControlId(control) || !(UI_METHODS as readonly string[]).includes(method)) return
    this.emit('c:' + control, 'ui_click', { control, area: control.split('.')[0], method })
  }

  feature(feature: string, action: string, method: string, extra?: UiExtra): void {
    const word = /^[a-z][a-z0-9_]{0,39}$/
    if (typeof feature !== 'string' || typeof action !== 'string' || !word.test(feature) || !word.test(action) || !(UI_METHODS as readonly string[]).includes(method)) return
    if (extra !== undefined && (extra === null || typeof extra !== 'object' || Reflect.ownKeys(extra).some(k => k !== 'control' && k !== 'count'))) return
    if (extra && (('control' in extra && !isControlId(extra.control as string)) || ('count' in extra && (!Number.isInteger(extra.count) || extra.count! < 0 || extra.count! > 100000)))) return
    const props: Props = { feature, action, method }
    if (extra?.control !== undefined) props.control = extra.control
    if (extra?.count !== undefined) props.count = extra.count
    this.emit('f:' + feature + ':' + action + ':' + method + ':' + (extra?.control ?? ''), 'feature_use', props)
  }
}

let sharedUi: UiTracker | undefined
function uiTracker(): UiTracker {
  return sharedUi ??= new UiTracker(track, () => typeof performance !== 'undefined' ? performance.now() : Date.now())
}

export function uiClick(control: string, method: string): void {
  try { uiTracker().click(control, method) } catch { /* analytics must never break the studio */ }
}

export function featureUse(feature: string, action: string, method: string, extra?: UiExtra): void {
  try { uiTracker().feature(feature, action, method, extra) } catch { /* analytics must never break the studio */ }
}
